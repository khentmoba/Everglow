# Everglow TV Mode (VIDAA / Smart TV)

Reference for working on Everglow's Smart TV experience (Cinema & Anime), D-pad spatial navigation, and Toshiba/Hisense VIDAA OS verification.

## Target Hardware & Constraints

- **Primary target:** Toshiba `58C350NS` running **VIDAA OS** (`V0000.09.01W.P0617`, `MTK9603` SoC, **Odin** Chromium-based TV browser).
- **Locked Linux OS:** No ADB, no SSH, no Chrome DevTools Protocol (CDP), and firmware reports `"screen_capture_supported": 0`.
- **Local TV control (dev machine only):** Paired VIDAA MQTT-over-mTLS companion service on TCP port `36669` (configured locally via `$TV_HOST` and a local-only pairing state file).
  - **Public-repo guardrail:** Never commit LAN IPs, `pairing.json`, UUIDs/MACs, client certs/keys, personal TV names, or account credentials. Always use placeholders (`<TV_HOST>`, `$TV_HOST`, `$TV_USERNAME`, `$TV_PASSWORD`).
- **App installation:** Custom web tiles are registered via VIDAA `ui_service` `uievent` (`type: "app_install"`, `StoreType: 99`) pointing at `https://everglow-1c6db.web.app/?tv=1`. VIDAA does not expose a documented safe MQTT command to reorder/pin tiles.

## Architecture & Key Files

- **Activation:** `?tv=1` (persisted in `Prefs`) or Smart TV user-agent detection (VIDAA, Toshiba, Hisense, Vewd, Seraphic, Opera TV, Fire TV, Tizen, webOS). Syncs `html[data-tv-mode="1"]`.
- **Scope:** TV mode strictly exposes **Cinema** and **Anime** only (no couple-only modules, Books, Novels, MangaCelestia, Global Chat, Watch Party, or Dashboard).
- **Direct TV sign-in:** `/?tv=1&account=1` opens directly on Account Sign In with the username input auto-focused.
- **Core files:**
  - `react/src/core/system/tvMode.ts` — TV UA/query detection, `isBackEvent`, `isSelectEvent`, `arrowDirection`.
  - `react/src/core/system/tvSpatialNav.ts` — 2D edge-based D-pad spatial navigation (`useTvSpatialNav`), modal focus scoping, sidebar/rail transitions, and lazy-tab autofocus recovery.
  - `react/src/core/system/tvDebugBridge.ts` — Opt-in, lazy-loaded self-vision telemetry bridge (`?tv=1&debug=1` or `?tv_debug=<id>`).
  - `react/src/features/cinema/CinemaTvRail.tsx` — Collapsible Netflix-style left rail for Cinema & Anime.
  - `react/src/features/cinema/TvPlayerOverlay.tsx` — Compact top-anchored TV Quick Bar (opened only on `↓`/`↑` so it never overlaps the embedded player's bottom seek bar) + lightweight seek/action toast pill.
  - `react/src/features/cinema/VideoPlayerPage.tsx` — 100% fullscreen Cinema playback with remote `←`/`→` seeking (`cinesrc:command` for Celestia/CineSrc, `everglow-key` for Everglow HLS, direct `<video>` for offline) and `OK` Play/Pause.
  - `react/src/features/anime/AnimePage.tsx` & `AnimeXWatchPage.tsx` — Anime TV left rail, D-pad poster browsing, on-screen search keyboard, and 100% fullscreen Anime playback.
  - `react/src/shared/widgets/shelf/TvMediaNavHeader.tsx` — Legacy shared header restricted to Cinema & Anime in TV mode.

## Verification & Self-Vision Debug Workflow

1. **Automated Playwright CI test:**
   ```bash
   node --test react/tools/tv_cinema.test.mjs
   ```
   Verifies D-pad navigation, TV on-screen keyboard, fullscreen playback without duplicate player overlays on seek, top Quick Bar geometry, Cinema/Anime-only rail, opt-in debug bridge gating, and production `firebase.json` CSP (`connect-src` allowing `https://graphql.anilist.co`).

2. **Repeatable 1920x1080 VIDAA E2E & screenshot harness (`tool/verify_tv.mjs`):**
   ```bash
   # Against local react/dist build (under production firebase.json CSP)
   node tool/verify_tv.mjs --mode local --out ./tv-proof

   # Against live deployment (credentials via env vars only)
   TV_USERNAME="$TV_USERNAME" TV_PASSWORD="$TV_PASSWORD" \
     node tool/verify_tv.mjs --mode live --out ./tv-proof-live
   ```

3. **Live physical TV "self-vision" bridge (`tvDebugBridge.ts` + `tool/tv_inspect.mjs`):**
   - Disabled by default (0 KB loaded on normal sessions). Activated only when launched with `?tv=1&debug=1` or `?tv_debug=<sessionId>` (cleared with `?debug=0` or closing the TV app).
   - **Safe transport:** Uses the signed-in user's own Firestore document (`users/{uid}/progress/tv_debug_telemetry`, protected by `ownerOf(userId)` in `firestore.rules`). Never sends data to arbitrary external hosts, redacts URL tokens, and masks printable keys typed into editable inputs.
   - **Inspecting the live TV from your dev machine:**
     ```bash
     # Launch Everglow on <TV_HOST> with ?tv=1&debug=1 via your local VIDAA MQTT script, then:
     TV_USERNAME="$TV_USERNAME" TV_PASSWORD="$TV_PASSWORD" node tool/tv_inspect.mjs read
     TV_USERNAME="$TV_USERNAME" TV_PASSWORD="$TV_PASSWORD" node tool/tv_inspect.mjs watch
     TV_USERNAME="$TV_USERNAME" TV_PASSWORD="$TV_PASSWORD" node tool/tv_inspect.mjs ping
     TV_USERNAME="$TV_USERNAME" TV_PASSWORD="$TV_PASSWORD" node tool/tv_inspect.mjs render --out ./tv-wireframe.html
     ```

## Known VIDAA / Odin Gotchas

- **Hardware remote Back keyCodes:** VIDAA / CE-HTML remotes emit `keyCode 461` (`VK_BACK`), Tizen `10009`, `166` (`BrowserBack`), `27` (`Escape`), `GoBack`, or `BrowserBack` — always handle Back through `TvMode.isBackEvent(event)`.
- **No OS screen capture:** Rely on `tool/verify_tv.mjs` (1920x1080 VIDAA UA + real CSP screenshots) for pixel checks and `tool/tv_inspect.mjs` for real-device Odin focus/bounds/keyCode/error inspection.
- **No duplicate player overlays:** Embedded players (`cinesrc.st`, `functions/hls_player.js`) already render a bottom seek bar. Never wake a second bottom player overlay on `←`/`→`/`OK` or on playback start.
- **Mixed content & CSP on Odin:** `https://everglow-1c6db.web.app` enforces `upgrade-insecure-requests` and strict `connect-src`. Do not attempt LAN HTTP/self-signed-HTTPS callbacks from the TV browser; use existing HTTPS/Firestore channels instead.
- **Animation opacity on focus lookup:** Avoid `checkOpacity: true` in spatial-nav visibility checks — newly mounted views using `.eg-view-enter` start at `opacity: 0`, which can drop initial TV autofocus.
