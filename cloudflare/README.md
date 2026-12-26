# Everglow streaming Worker

Cloudflare replacement for the Firebase `proxyAnime` and `proxyMegavidHls`
functions. Same paths and same player page — the app only changed its origin,
and it has already been flipped.

**Why:** Workers are not billed for bandwidth. A 1080p film is ~6.4 GB of
egress; on Firebase that is ~$0.76 per movie, here it is $0.

## What it serves

| Path | Does |
| --- | --- |
| `/proxyAnime?source=cinema\|megaplay\|everglow\|megavid\|yumezone&…` | Resolves the title and serves our HLS player page |
| `/proxyMegavidHls?t=<sealed token>[&r=\|&rr=&rq=]` | Streams playlists (rewritten), segments, keys, subtitles |
| `/health` | `ok` |
| `/health?deep=1` | Auth-gated JSON: provider health, Framextv statuses, last canary result |

`format=json` on `/proxyAnime` answers `{src, tracks, title, ep, servers, current}`
instead of the page. `servers` is the player's own picker list; an empty list is
what hides the picker. Cinema fills it from its four fixed rows, so the row
count does not move between films.

## Everglow (`source=everglow`)

Everglow is the whole shelf: MegaPlay, Megavid, and YumeZone's nine streams,
behind one app row and one in-page picker.

| Label | Upstream | Picker id |
| --- | --- | --- |
| Nova | MegaPlay | `megaplay` |
| Iris | Megavid | `megavid` |
| Dawn … Solstice | YumeZone (nine) | `yume-1` … `yume-9` |

`label` is what Clair reads, so it is short, warm and light-themed to match
Everglow, and says nothing about the upstream — the provider name is ours to
know, not something the browser needs.

`resolveEverglow` walks that list in order under one 12 s budget, so a dead
upstream costs a couple of seconds instead of the episode. `server=<id>` pins
one upstream and nothing else is tried: the picker must never quietly play
something other than what she tapped.

YumeZone keys on AniList ids only, so a MAL-only title lists Nova and Iris and
leaves the nine out — a row that can never play is worse than no row.

Every resolver-backed source (`everglow`, `megaplay`, `megavid`, `yumezone`)
returns the same picker list with its own `current`, so the chip is consistent
whichever entry opened the page. A pick can cross providers, and each ships its
own captions (or none), so the player swaps the `<track>` elements with the
source instead of leaving MegaPlay's subtitles attached to a Yume stream.

## How the sealed transport works (read before touching it)

Every upstream URL the browser ever sees is a token: AES-GCM over
`{p: provider, s: folder, r: relay endpoint}`, base64url in `?t=`. The GCM tag
is the MAC, so a token cannot be forged or re-scoped, and **no host or path is
printed into a playlist at all**. A Worker with no `CDN_STAMP_KEY` mints
nothing and accepts nothing — it fails closed.

A token covers a folder, not a single URL, so a 1,043-segment film costs one
seal. One upstream runs an open "fetch anything" relay (`fmov.my/api/proxy?url=…`).
A token over a relay's own folder would
vouch for every URL on the internet — that shipped once as an HMAC bug and was
caught in review. So:

- Relay URLs are sealed over the relay's exact endpoint plus the folder of the
  URL it fetches. Exactly one `url=`; only `referer`/`origin` may carry other URLs.
- Relay hosts never get a plain folder seal.
- The Worker re-derives and checks every target itself (`scopedTarget` +
  `stampParts`), then requires the rebuilt URL to still sit under the sealed
  folder and — in relay mode — to still name the sealed endpoint. Both are
  positive checks, so no encoding trick widens the scope.
- The remainder (`r` / `rr`) is decoded and rejected if it can climb out with
  `..`, a leading `/`, or a nested `://`.

The player page is `functions/hls_player.js`, shared with Firebase. Change it
there, never copy it.

## YumeZone (`source=yumezone`)

`cloudflare/src/yumezone.js` holds only the wire protocol (signature, response
cipher, server table, headers); `resolveYumeZone` in `anime.js` does the
orchestration. YumeZone keys on AniList ids, so there is no TMDB or MAL path.

It runs nine upstreams, and the player shows them inside the same in-page
picker as Everglow's own two streams, rather than as nine rows in the app's
server list. The picker is lazy: each entry is a URL back to
`/proxyAnime?source=yumezone&format=json&server=<id>`, fetched only when it is
tapped, and the playhead is kept across the swap.

Server order depends on audio. Our player renders `<track>` captions only as
WebVTT and YumeZone ships ASS/SRT, so **subbed** audio leads with the hardsub
servers (Dawn, Celestia, Aurora) — a softsub server would play with no subtitles at all.
**Dubbed** audio leads with the softsub servers, because burned-in English over
English audio is noise. YumeZone subtitle tracks are therefore not served.

## Deliberately not ported

- **AnimePahe** and `proxyAnimeSegment` — they need a self-hosted API base the
  app no longer offers.
- **Firebase ID-token verification** — optional before, and the app never sends
  a token to these routes.
- **DNS-based SSRF checks** — Workers have no resolver. The sealed tokens and
  host allowlists already pin every URL to one we handed out.
- **Per-IP rate limiting** — two viewers. Add Durable Objects if that changes.

## Cinema reliability

- **Framextv first, vidnest fallback.** Framextv requests carry browser fetch metadata (without `Sec-Fetch-Mode` it serves a 15-second bumper placeholder, which is also rejected explicitly). If Framextv has no playable source, the Worker resolves HLS through vidnest (`promox.vidnest.fun`) and keeps playlists/segments on the Framextv proxy because Cloudflare egress IPs are rate-limited directly.
- **Provider health.** A Durable Object (`STREAM_HEALTH`) stores per-provider success/failure counts, latency, and a 5-minute circuit after 2 consecutive failures. Rows marked `down` or `unavailable` by Framextv and rows with an open circuit are skipped in fallback ordering; recently successful rows go first. `resolveCinema` emits structured `cinema.attempt` JSON logs.
- **Canary and alerting.** A 30-minute Cron Trigger asks the Durable Object to resolve Doomsday, The Matrix, a TV episode, and an anime episode, refresh Framextv provider statuses, and store the result. `DISCORD_WEBHOOK_URL` shows one alarm-panel embed (red when failing, green when all clear, with a zone grid and fault details): alarm triggers and recovery post a new message so Discord notifies, while quiet sweeps edit that panel in place. Failure alerts repeat at most every 6 hours, and failures also notify `T3_CANARY_WEBHOOK_URL` when configured. `deploy_worker.yml` syncs those Worker secrets from the repo `DISCORD_STATUS_WEBHOOK_URL` (falling back to `DISCORD_WEBHOOK_URL`) and `T3_CANARY_WEBHOOK_URL` secrets on deploy; locally, `wrangler secret put` also works.
- **Stale cache.** Resolution cache entries stay fresh for 90 seconds (30 for MegaPlay) and remain as last-known-good for 15 minutes. If a fresh resolve fails, the Worker serves the stale result instead of returning 502.
- **Everglow subtitles.** When `TMDB_API_KEY` is configured (synced from the repo secret in `deploy_worker.yml`), `resolveCinema` fetches top-ranked English OpenSubtitles tracks in parallel (via `TMDB external_ids` → `rest.opensubtitles.org` → `subs5.strem.io`, sealed and converted to VTT with ad-stripping by the Worker) and prepends them ahead of host tracks. The player's CC menu also supports loading a local `.srt`/`.vtt` file and adjusting subtitle delay up to ±30s.

## Deploy

A merge to `main` that touches `cloudflare/` (or `functions/hls_player.js`,
which the Worker bundles) deploys it: `.github/workflows/deploy_worker.yml`
runs the tests, smokes the live Worker, runs `wrangler deploy`, then smokes it
again and compares the two runs.
Don't run `wrangler deploy` by hand.

One-time setup, done by Khent:

- Repository secrets `CLOUDFLARE_API_TOKEN` (a token from the "Edit Cloudflare
  Workers" template) and `CLOUDFLARE_ACCOUNT_ID`.
- The AES-GCM key for every sealed URL, already set on the live Worker:
  `openssl rand -hex 32 | npx wrangler secret put CDN_STAMP_KEY`

## Smoke test on the edge

```bash
cd cloudflare
npm run smoke        # live Worker, then your branch on the edge, compared
```

It plays three films/episodes and two anime through `/proxyAnime`, fetches each
playlist back, and tries every server row the picker lists.

Upstreams go down and some answer differently by region (YumeZone fails from
GitHub's US runners but plays from Asia, where Clair is). So the smoke compares
two runs from the same place a minute apart. It fails when something that
played before stops playing, or when a new row plays nothing (Vidrock, #595).
What fails in both runs is printed as an outage warning.
`--remote` needs `wrangler login`. `--url <origin>` alone gives the absolute
result; `--save` / `--compare <file>` is what the deploy uses.

## Local development

```bash
cd cloudflare
npm ci
npx wrangler dev --var CDN_STAMP_KEY:local-proof-key
```

Then open a player page directly:

```text
http://127.0.0.1:8787/proxyAnime?source=cinema&type=movie&tmdbId=550&start=600
```

## Tests

```bash
cd cloudflare
npm test
```

The tests cover parameter validation, host allowlists, seal binding and scope
enforcement, playlist rewriting, stream verification, the Cinema race and its
budget, the MegaPlay AES/HMAC port (pinned against the Firebase ciphertext),
the YumeZone wire protocol (signature, cipher, server order) and its resolver,
the in-page server picker, and the two Worker handlers — including that a real
token lifted from a public player page can not point fmov's relay anywhere else,
and that a keyless Worker is closed rather than open.

## After deploying

The app already points here: `animex_watch_page_config.dart` (`proxyAnimeBase`)
and `cinema_video_sources.dart` (`proxyCinemaOrigin` / `proxyCinemaBase`).
Changing those is a separate, deliberate change — they are what makes Cinema and
Anime work for Clair.

Once the Worker is verified live, delete `proxyAnime` / `proxyMegavidHls` from
`functions/` so there is one implementation, not two.
