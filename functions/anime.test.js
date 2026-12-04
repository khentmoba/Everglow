'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const {
  normTitle,
  pickBestMatch,
  validateAnimeParams,
  failHtml,
  hlsPlayerHtml,
  firstM3u8,
  resolvePlaylistUrl,
  playlistUris,
  verifyMegavidStream,
  assertPlayableHead,
  playlistDuration,
  MIN_MEGAVID_SECONDS,
  NO_SOURCE_MARKER,
  isMegavidHost,
  isMegaPlayHost,
  isAnimeCdnHost,
  megavidProxyUrl,
  rewriteMegavidPlaylist,
  rewritePlaylistWithHosts,
  megaplayProxyUrl,
  cdnStamp,
  validCdnStamp,
  megavidHeaders,
  megaplayHeaders,
  MEGAVID_ORIGIN,
  MEGAPLAY_ORIGIN,
  decryptMegaPlayPayload,
  makeMegaPlayToken,
  verifyMegaPlayStream,
} = require('./anime');

test('normTitle strips punctuation for fuzzy matching', () => {
  assert.equal(normTitle('Attack on Titan!'), normTitle('attack-on-titan'));
  assert.equal(normTitle('  Solo   Leveling 2 '), 'sololeveling2');
});

test('pickBestMatch prefers exact titles, bonuses matching year', () => {
  const cands = [
    { key: 'a', title: 'Naruto Shippuden' },
    { key: 'b', title: 'Naruto', year: 2002 },
  ];
  const exact = pickBestMatch(cands, ['Naruto'], 2002);
  assert.equal(exact.key, 'b');
  const none = pickBestMatch(cands, ['One Piece'], null);
  assert.equal(none, null);
});

test('validateAnimeParams rejects bad source, ids, episodes', () => {
  assert.ok(validateAnimeParams({ source: 'nope', ep: 1 }).error);
  assert.ok(
    validateAnimeParams({ source: 'hianime', ep: 1 }).error,
    'hianime was removed',
  );
  assert.ok(
    validateAnimeParams({ source: 'megavid', malId: 21, ep: 0 }).error,
  );
  const okMegavid = validateAnimeParams({
    source: 'megavid',
    anilistId: 21,
    malId: 0,
    ep: 1,
    audio: 'sub',
  });
  assert.equal(okMegavid.error, undefined);
  assert.equal(okMegavid.source, 'megavid');
});

test('validateAnimeParams rejects unknown sources', () => {
  const bad = validateAnimeParams({
    source: 'anivexa',
    anilistId: 20,
    malId: 20,
    ep: 1,
    audio: 'dub',
  });
  assert.ok(bad.error);
});


test('failHtml keeps the failover marker hidden and shows one sentence', () => {
  const html = failHtml('Episode unavailable', 'No stream found');
  assert.ok(html.includes(NO_SOURCE_MARKER));
  assert.ok(html.includes('display:none'));
  // The marker must not become a third visible paragraph aimed at the user.
  assert.ok(!html.includes(NO_SOURCE_MARKER + ' — try another server'));
});

test('hlsPlayerHtml escapes titles and includes subs', () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: '<b>Hi</b>',
    token: '</script><script>alert(1)</script>',
    tracks: [{ file: 'https://x/en.vtt', label: 'English' }],
  });
  assert.ok(!html.includes('<b>Hi</b>'));
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.ok(html.includes('\\u003c/script\\u003e'));
  assert.ok(html.includes('https://x/y.m3u8'));
  assert.ok(html.includes('en.vtt'));
});

test('hlsPlayerHtml recovers instead of spinning forever', () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Ep 1',
    tracks: [],
  });
  assert.ok(html.includes('MANIFEST_PARSED'));
  assert.ok(html.includes('recoverMediaError'));
  assert.ok(html.includes('startLoad'));
  assert.ok(html.includes('location.reload'));
  assert.ok(html.includes('animex-content-error'));
  assert.ok(!html.includes(NO_SOURCE_MARKER));
});

test('hlsPlayerHtml hidden overlays stay hidden', () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Ep 1',
    tracks: [],
  });
  assert.ok(html.includes('.ov[hidden]{display:none'));
});

test('hlsPlayerHtml inline script parses', () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Ep 1',
    tracks: [],
  });
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1],
  );
  assert.ok(blocks.length >= 1);
  for (const code of blocks) new vm.Script(code);
});

function playerScriptContext(calls, { search = '', native = false, hls = true } = {}) {
  const element = () => ({
    style: {},
    hidden: true,
    src: '',
    currentTime: 0,
    duration: NaN,
    listeners: {},
    addEventListener(event, handler) {
      (this.listeners[event] ||= []).push(handler);
    },
    dispatch(event, data) {
      for (const handler of this.listeners[event] || []) handler(data);
    },
    play() {},
  });
  const els = {
    v: element(),
    boot: element(),
    dead: element(),
    'play-p': { attrs: {}, setAttribute(k, val) { this.attrs[k] = val; } },
    'cplay-p': { attrs: {}, setAttribute(k, val) { this.attrs[k] = val; } },
    'btn-skip': element(),
    'btn-next': element(),
    'hud-title': element(),
    'skip-time': element(),
    'skip-fill': element(),
    'next-lbl': element(),
    'next-tok': element(),
    'next-fill': element(),
    'btn-sv': {
      textContent: '',
      attrs: {},
      listeners: {},
      setAttribute(k, val) {
        this.attrs[k] = val;
      },
      removeAttribute(k) {
        delete this.attrs[k];
      },
      addEventListener(event, handler) {
        (this.listeners[event] ||= []).push(handler);
      },
    },
    'sv-menu': {
      hidden: true,
      children: [],
      appendChild(child) {
        this.children.push(child);
      },
      set innerHTML(_) {
        this.children = [];
      },
      get innerHTML() {
        return '';
      },
      scrollIntoView() {},
    },
  };
  function Hls() {}
  Hls.isSupported = () => true;
  Hls.Events = { ERROR: 'error', MANIFEST_PARSED: 'manifestParsed' };
  Hls.ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
  Hls.prototype.on = function (event, handler) {
    calls.handlers[event] = handler;
  };
  Hls.prototype.loadSource = (url) => calls.loadSource.push(url);
  Hls.prototype.attachMedia = (media) => calls.attachMedia.push(media);
  Hls.prototype.destroy = () => {};
  Hls.prototype.startLoad = () => {};
  Hls.prototype.recoverMediaError = () => {};
  calls.postMessages = [];
  calls.nativeMessages = [];
  calls.now = 0;
  const window = element();
  window.Hls = hls ? Hls : null;
  window.location = {
    search,
    origin: 'https://us-central1-everglow-1c6db.cloudfunctions.net',
    pathname: '/proxyAnime',
  };
  window.parent = native ? window : {};
  window.parent.postMessage = (data) => calls.postMessages.push(data);
  if (native) window.EverglowPlayer = {
    postMessage: (data) => calls.nativeMessages.push(data),
  };
  const bodyClasses = new Set();
  const context = {
    window,
    Hls,
    URLSearchParams,
    Date: { now: () => calls.now },
    document: {
      body: {
        classList: {
          add: (c) => bodyClasses.add(c),
          remove: (c) => bodyClasses.delete(c),
          toggle: (c, force) => (force === undefined ? (bodyClasses.has(c) ? bodyClasses.delete(c) : bodyClasses.add(c)) : (force ? bodyClasses.add(c) : bodyClasses.delete(c))),
          contains: (c) => bodyClasses.has(c),
        },
      },
      getElementById: (id) => els[id] || null,
      createElement: () => ({
        className: '',
        textContent: '',
        type: '',
        setAttribute() {},
      }),
    },
  };
  context.elements = els;
  context.bodyClasses = bodyClasses;
  return context;
}

test('hlsPlayerHtml inline script actually runs and starts the stream', () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Ep 1',
    tracks: [],
  });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const calls = { loadSource: [], attachMedia: [], handlers: {} };
  const context = playerScriptContext(calls);
  vm.createContext(context);
  new vm.Script(code, { filename: 'player.js' }).runInContext(context);
  assert.deepEqual(calls.loadSource, ['https://x/y.m3u8']);
  assert.equal(calls.attachMedia.length, 1);
  assert.ok(calls.handlers.manifestParsed, 'manifest handler registered');
  assert.ok(!html.includes('id="tapw"'), 'pre-play splash overlay removed');
  assert.ok(!html.includes('Ready to Watch'), 'Ready to Watch copy removed');
  assert.ok(!html.includes('Tap to play'), 'Tap to play copy removed');
});

test('a server pick reports the row that actually played', async () => {
  const calls = { loadSource: [], attachMedia: [], handlers: {} };
  const context = playerScriptContext(calls);
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Movie',
    kind: 'cinema',
    servers: [
      { id: 'cine-3', label: 'Encore', url: 'https://api.example/3' },
      { id: 'cine-1', label: 'Reel', url: 'https://api.example/1' },
    ],
    current: 'cine-3',
  });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const created = [];
  context.document.createElement = () => {
    const el = { className: '', textContent: '', type: '', setAttribute() {} };
    created.push(el);
    return el;
  };
  context.fetch = async () => ({
    ok: true,
    json: async () => ({ src: 'https://x/z.m3u8', current: 'cine-1', tracks: [] }),
  });
  vm.createContext(context);
  new vm.Script(code, { filename: 'player.js' }).runInContext(context);
  context.elements['btn-sv'].listeners.click[0]();
  const encore = created.find((el) => el.textContent === 'Encore');
  assert.ok(encore, 'the server menu lists the tapped row');
  encore.onclick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    context.elements['btn-sv'].attrs['data-sv'],
    'Reel',
    'the Worker-reported row wins over the tapped id',
  );
});

test('autoplay rejection reveals paused player HUD instead of a tap splash', async () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'JoJo · Episode 25',
    tracks: [],
  });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const calls = { loadSource: [], attachMedia: [], handlers: {} };
  const context = playerScriptContext(calls);
  const err = Object.assign(new Error('Autoplay blocked'), { name: 'NotAllowedError' });
  context.elements.v.play = () => Promise.reject(err);
  vm.createContext(context);
  new vm.Script(code, { filename: 'player.js' }).runInContext(context);
  calls.handlers.manifestParsed();
  await new Promise((r) => setImmediate(r));
  assert.equal(context.elements.boot.style.display, 'none');
  assert.ok(context.bodyClasses.has('is-paused'));
  assert.equal(context.elements['play-p'].attrs.d, 'M5 3.5l12 6.5-12 6.5V3.5z');
  assert.equal(context.elements['cplay-p'].attrs.d, 'M5 3.5l12 6.5-12 6.5V3.5z');
});

function runPlayer(options = {}) {
  const calls = { loadSource: [], attachMedia: [], handlers: {} };
  const context = playerScriptContext(calls, options);
  const html = hlsPlayerHtml({ src: 'https://x/y.m3u8', ep: 3 });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  new vm.Script(code).runInNewContext(context);
  return {
    calls,
    window: context.window,
    video: context.elements.v,
    els: context.elements,
  };
}

function sendState(window, state) {
  window.dispatch('message', {
    source: window.parent,
    origin: 'https://everglow-1c6db.web.app',
    data: { type: 'animex-player-state', ...state },
  });
}

test('start seeks on metadata, clamps to duration and never reapplies', () => {
  for (const hls of [true, false]) {
    for (const [start, expected] of [['95', 95], ['0', 0], ['9999', 100], ['12.5', 12.5]]) {
      const { video } = runPlayer({ search: `?start=${start}`, hls });
      assert.equal(video.currentTime, 0, 'waits for metadata');
      video.duration = 100;
      video.dispatch('durationchange');
      assert.equal(video.currentTime, 0, 'start waits for loadedmetadata');
      video.dispatch('loadedmetadata');
      assert.equal(video.currentTime, expected);
      video.currentTime = 17;
      video.dispatch('loadedmetadata');
      video.dispatch('durationchange');
      assert.equal(video.currentTime, 17, 'does not rewind on a later metadata event');
    }
  }
  for (const start of ['', '-5', 'NaN', 'Infinity', '1e309', '0x10', '12oops', ' ', '9'.repeat(400)]) {
    const { video } = runPlayer({ search: `?start=${encodeURIComponent(start)}` });
    video.currentTime = 8;
    video.duration = 100;
    video.dispatch('loadedmetadata');
    assert.equal(video.currentTime, 8, `invalid start ${start}`);
  }
});

test('seek requires trusted parent source AND exact app origin, queues until metadata', () => {
  const { calls, window, video } = runPlayer({ search: '?start=5' });
  const seek = (seconds, source = window.parent, origin = 'https://everglow-1c6db.web.app') =>
    window.dispatch('message', { source, origin, data: { type: 'animex-seek', seconds } });
  seek(40);
  assert.equal(video.currentTime, 0);
  video.duration = 100;
  video.dispatch('loadedmetadata');
  assert.equal(video.currentTime, 40, 'pending seek overrides start');
  for (const origin of ['https://evil.example', 'null', 'https://everglow-1c6db.web.app.evil.com',
    'https://everglow-1c6db.web.app:443', 'https://another-project--pr-1.web.app',
    'https://everglow-1c6db--pr-1.web.app.evil.com', 'http://192.168.1.1:5000']) {
    seek(70, window.parent, origin);
    assert.equal(video.currentTime, 40, origin);
  }
  seek(70, {}, 'https://everglow-1c6db.web.app');
  assert.equal(video.currentTime, 40, 'same-origin foreign frame is ignored');
  for (const seconds of [NaN, Infinity, -1, '20', null, {}, true]) {
    seek(seconds);
    assert.equal(video.currentTime, 40, `invalid seek ${seconds}`);
  }
  for (const origin of ['https://everglow-1c6db.firebaseapp.com',
    'https://everglow-1c6db--pr-123-abc.web.app', 'http://localhost:5000',
    'http://127.0.0.1:8080', 'http://[::1]:8080']) {
    seek(150, window.parent, origin);
    assert.equal(video.currentTime, 100, origin);
    seek(40);
  }
  seek(0);
  assert.equal(video.currentTime, 0);
  assert.equal(calls.loadSource.length, 1, 'seek does not reload the stream');
});

test('progress has strict finite seconds, throttled timeupdates and forced pause/end', () => {
  const { calls, video } = runPlayer();
  video.duration = 100;
  video.currentTime = 12.5;
  video.dispatch('timeupdate');
  assert.deepEqual(JSON.parse(JSON.stringify(calls.postMessages[0])), {
    type: 'animex-progress', position: 12.5, duration: 100, episode: 3,
  });
  calls.now = 500;
  video.currentTime = 13;
  video.dispatch('timeupdate');
  assert.equal(calls.postMessages.length, 1);
  calls.now = 1000;
  video.dispatch('timeupdate');
  video.dispatch('pause');
  video.currentTime = 100;
  video.dispatch('ended');
  assert.equal(calls.postMessages.length, 4);
  assert.equal(calls.postMessages[3].position, 100);
  for (const [position, duration] of [[NaN, 100], [Infinity, 100], [-1, 100], [101, 100],
    ['10', 100], [1, '100'], [1, Infinity], [1, NaN], [0, 0]]) {
    video.currentTime = position;
    video.duration = duration;
    video.dispatch('pause');
  }
  assert.equal(calls.postMessages.length, 4);
});

test('native owned top-level EverglowPlayer bridges progress, seek and playback errors', () => {
  const { calls, window, video } = runPlayer({ native: true });
  video.duration = 100;
  video.dispatch('loadedmetadata');
  window.dispatch('message', {
    source: window, origin: window.location.origin, data: { type: 'animex-seek', seconds: 60 },
  });
  assert.equal(video.currentTime, 60);
  window.dispatch('message', {
    source: {}, origin: window.location.origin, data: { type: 'animex-seek', seconds: 80 },
  });
  assert.equal(video.currentTime, 60);
  video.dispatch('pause');
  assert.deepEqual(JSON.parse(calls.nativeMessages[0]), {
    type: 'animex-progress', position: 60, duration: 100, episode: 3,
  });
  for (let i = 0; i < 4; i++) calls.handlers.error(null, { fatal: true, type: 'networkError' });
  assert.equal(calls.nativeMessages.at(-1), 'animex-content-error');
  window.location.pathname = '/unrelated';
  window.dispatch('message', {
    source: window, origin: window.location.origin, data: { type: 'animex-seek', seconds: 80 },
  });
  assert.equal(video.currentTime, 60, 'native self exception is confined to proxyAnime');
});

test('browser top-level cannot masquerade as a native player', () => {
  const { window, video } = runPlayer();
  window.parent = window;
  video.duration = 100;
  window.dispatch('message', {
    source: window, origin: window.location.origin, data: { type: 'animex-seek', seconds: 80 },
  });
  assert.equal(video.currentTime, 0);
});

test('mid-playback waiting does not false-trigger failover when timeupdate advances, and retries HLS before giving up', () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Ep 23',
    tracks: [],
  });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const calls = { loadSource: [], attachMedia: [], handlers: {} };
  const context = playerScriptContext(calls);
  let startLoadCount = 0;
  context.Hls.prototype.startLoad = () => {
    startLoadCount += 1;
  };
  const timers = [];
  context.setTimeout = (fn, ms) => {
    timers.push({ fn, ms, cleared: false });
    return timers.length;
  };
  context.clearTimeout = (id) => {
    if (timers[id - 1]) timers[id - 1].cleared = true;
  };
  vm.createContext(context);
  new vm.Script(code, { filename: 'player.js' }).runInContext(context);
  const video = context.elements.v;
  video.paused = false;
  video.ended = false;
  video.duration = 1440;
  video.currentTime = 275;

  // Case 1: playback started, waiting fires, then timeupdate advances to 290s -> timer cleared, no failover.
  video.dispatch('playing');
  video.dispatch('waiting');
  assert.equal(timers.at(-1).ms, 25000, 'mid-playback stall timeout must exceed fragLoadingTimeOut (20s)');
  video.currentTime = 290;
  video.dispatch('timeupdate');
  assert.equal(timers.at(-1).cleared, true, 'advancing timeupdate clears armed stall timer');
  assert.ok(!calls.postMessages.includes('animex-content-error'));

  // Case 2: real mid-playback stall (currentTime stays frozen) retries startLoad once before failing over.
  video.dispatch('waiting');
  const firstStall = timers.at(-1);
  assert.equal(firstStall.cleared, false);
  firstStall.fn();
  assert.equal(startLoadCount, 1, 'first mid-playback stall retries hls.startLoad()');
  assert.ok(!calls.postMessages.includes('animex-content-error'), 'does not fail over before recovery retry');

  const secondStall = timers.at(-1);
  assert.notEqual(secondStall, firstStall, 're-arms stall timer after startLoad recovery');
  secondStall.fn();
  assert.equal(calls.postMessages.at(-1), 'animex-content-error', 'fails over only if playback stays frozen after recovery');
});

test('playlistUris resolves variants and skips comments', () => {
  const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn/x/480p/video.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=2\n/vid/720p/video.m3u8\n';
  assert.deepEqual(
    playlistUris(master, 'https://cdn/x/playlist.m3u8', { variantsOnly: true }),
    ['https://cdn/x/480p/video.m3u8', 'https://cdn/vid/720p/video.m3u8'],
  );
  const media =
    '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n' +
    '#EXTINF:4,\nhttps://cdn/y/seg1.ts\n';
  assert.deepEqual(playlistUris(media, 'https://cdn/x/v/video.m3u8'), [
    'https://cdn/x/v/seg0.ts',
    'https://cdn/y/seg1.ts',
  ]);
  assert.equal(resolvePlaylistUrl('s.ts', 'https://h/a/b.m3u8'), 'https://h/a/s.ts');
  assert.equal(resolvePlaylistUrl('javascript:alert(1)', 'https://h/a.m3u8'), null);
});

test('verifyMegavidStream accepts a healthy stream end to end', async () => {
  const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn/v.m3u8\n';
  const variant =
    '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:200,\nhttps://cdn/s0.ts\n';
  const seen = [];
  const referers = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(String(url));
    referers.push(opts && opts.headers ? opts.headers.Referer : null);
    if (String(url).endsWith('.m3u8')) {
      const text = String(url).includes('/v.m3u8') ? variant : master;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => text,
      };
    }
    return {
      ok: true,
      status: 206,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: new Uint8Array([0x47, 2]) }),
          cancel: async () => {},
        }),
      },
    };
  };
  try {
    const out = await verifyMegavidStream('https://cdn/master.m3u8');
    assert.equal(out.variantUrl, 'https://cdn/v.m3u8');
    assert.equal(out.segmentUrl, 'https://cdn/s0.ts');
    assert.ok(seen.includes('https://cdn/master.m3u8'));
    assert.ok(seen.includes('https://cdn/v.m3u8'));
    assert.ok(seen.includes('https://cdn/s0.ts'));
    assert.ok(
      referers.length > 0 &&
        referers.every((r) => r === 'https://megavid.buzz/'),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('verifyMegavidStream rejects dead playlists, segments, and key failures', async () => {
  const realFetch = globalThis.fetch;
  const playlist = (text) => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => text,
  });
  const segOk = {
    ok: true,
    status: 206,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => ({ done: false, value: new Uint8Array([0x47]) }),
        cancel: async () => {},
      }),
    },
  };
  const cases = [
    {
      name: 'master 404',
      fetch: async () => ({ ok: false, status: 404 }),
    },
    {
      name: 'master is not a playlist',
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => 'not a playlist',
      }),
    },
    {
      name: 'variant 404',
      fetch: async (url) =>
        String(url).includes('master')
          ? playlist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn/v.m3u8\n')
          : { ok: false, status: 404 },
    },
    {
      name: 'first segment 403',
      fetch: async (url) =>
        String(url).endsWith('.m3u8')
          ? playlist('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:200,\nhttps://cdn/s0.ts\n')
          : { ok: false, status: 403 },
    },
    {
      name: 'no segments listed',
      fetch: async (url) =>
        String(url).endsWith('.m3u8')
          ? playlist('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:200,\n')
          : segOk,
    },
    {
      name: 'segment is an HTML error page',
      fetch: async (url) =>
        String(url).endsWith('.m3u8')
          ? playlist('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:200,\nhttps://cdn/s0.ts\n')
          : {
              ok: true,
              status: 200,
              headers: { get: () => '*' },
              body: {
                getReader: () => ({
                  read: async () => ({
                    done: false,
                    value: new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]),
                  }),
                  cancel: async () => {},
                }),
              },
            },
    },
    {
      name: 'second variant dead',
      fetch: async (url) => {
        const u = String(url);
        if (u.endsWith('master.m3u8')) {
          return playlist(
            '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn/a.m3u8\n' +
              '#EXT-X-STREAM-INF:BANDWIDTH=2\nhttps://cdn/b.m3u8\n',
          );
        }
        if (u.endsWith('.m3u8')) {
          const seg = u.includes('/b.m3u8') ? 'https://cdn/b0.ts' : 'https://cdn/a0.ts';
          return playlist(`#EXTM3U\n#EXTINF:200,\n${seg}\n`);
        }
        if (String(url).endsWith('b0.ts')) return { ok: false, status: 404 };
        return segOk;
      },
    },
    {
      name: 'truncated 72s playlist',
      fetch: async (url) => {
        if (String(url).endsWith('.m3u8')) {
          const segs = Array.from(
            { length: 18 },
            (_, i) => `#EXTINF:4.004,\nhttps://cdn/s${i}.ts\n`,
          ).join('');
          return playlist(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n${segs}`);
        }
        return segOk;
      },
    },
    {
      name: 'encryption key 404',
      fetch: async (url) => {
        if (String(url).endsWith('.m3u8')) {
          return playlist(
            '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://cdn/k.key"\n' +
              '#EXTINF:200,\nhttps://cdn/s0.ts\n',
          );
        }
        if (String(url).endsWith('.key')) return { ok: false, status: 404 };
        return segOk;
      },
    },
  ];
  for (const c of cases) {
    globalThis.fetch = c.fetch;
    await assert.rejects(
      verifyMegavidStream('https://cdn/master.m3u8'),
      /megavid/,
      c.name,
    );
  }
  globalThis.fetch = realFetch;
});

test('assertPlayableHead only accepts real TS bytes for .ts files', () => {
  assert.doesNotThrow(() =>
    assertPlayableHead(new Uint8Array([0x47, 0, 0]), 'https://cdn/s0.ts', 'segment'),
  );
  assert.throws(
    () => assertPlayableHead(new Uint8Array([0x3c, 0x21]), 'https://cdn/s0.ts', 'segment'),
    /not video data/,
  );
  assert.doesNotThrow(() =>
    assertPlayableHead(new Uint8Array([0x00, 0x00]), 'https://cdn/s0.m4s', 'segment'),
  );
});

test('playlistDuration sums EXTINF durations', () => {
  assert.equal(
    playlistDuration('#EXTM3U\n#EXTINF:4,\na.ts\n#EXTINF:3.5,\nb.ts\n'),
    7.5,
  );
  assert.equal(playlistDuration('#EXTM3U\n#EXT-X-TARGETDURATION:4\n'), 0);
  assert.ok(MIN_MEGAVID_SECONDS >= 60);
});

test('firstM3u8 digs nested urls out of API payloads', () => {
  const found = firstM3u8({ a: [{ url: 'https://cdn/x/master.m3u8?k=1' }] });
  assert.deepEqual(found, ['https://cdn/x/master.m3u8?k=1']);
  assert.deepEqual(firstM3u8({ a: 1 }), []);
});

test('isMegavidHost only allows trusted Megavid hosts', () => {
  assert.equal(isMegavidHost('megavid.buzz'), true);
  assert.equal(isMegavidHost('a.megavid.buzz'), true);
  assert.equal(isMegavidHost('MEGAVID.buzz'), true);
  assert.equal(isMegavidHost('cdn.api-webs.com'), true);
  assert.equal(isMegavidHost('cdnx.aniwatchtv.site'), true);
  assert.equal(isMegavidHost('aniwatchtv.site'), false);
  assert.equal(isMegavidHost('edge.cdnx.aniwatchtv.site'), false);
  assert.equal(isMegavidHost('unverified-cdn.aniwatchtv.site'), false);
  assert.equal(isMegavidHost('evil.com'), false);
  assert.equal(isMegavidHost('megavid.buzz.evil.com'), false);
  assert.equal(isMegavidHost('cdn.api-webs.com.evil.com'), false);
  assert.equal(isMegavidHost('aniwatchtv.site.evil.com'), false);
});

test('isMegavidHost allows the rotating megavid.se CDN apex', () => {
  assert.equal(isMegavidHost('s-90.megavid.se'), true);
  assert.equal(isMegavidHost('s-91.megavid.se'), true);
  assert.equal(isMegavidHost('megavid.se'), true);
  assert.equal(isMegavidHost('MEGAVID.SE'), true);
  assert.equal(isMegavidHost('megavid.se.evil.com'), false);
  assert.equal(isMegavidHost('notmegavid.se'), false);
});

test('megavidHeaders sends the origin the CDN demands', () => {
  const headers = megavidHeaders();
  assert.equal(headers.Origin, 'https://megavid.buzz');
  assert.equal(headers.Referer, 'https://megavid.buzz/');
  assert.ok(headers['User-Agent']);
  const ranged = megavidHeaders({ Range: 'bytes=0-1023' });
  assert.equal(ranged.Range, 'bytes=0-1023');
  assert.equal(ranged.Origin, 'https://megavid.buzz');
  assert.equal(MEGAVID_ORIGIN, 'https://megavid.buzz');
});

test('rewriteMegavidPlaylist proxies relative URIs on the megavid.se CDN', () => {
  const base = 'https://host/proxyMegavidHls';
  const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/uwu/v1/abc/playlist.txt\n';
  const out = rewriteMegavidPlaylist(
    master,
    'https://s-90.megavid.se/uwu/v1/abc/master.txt',
    base,
  );
  assert.ok(
    out.includes(
      `${base}?u=${encodeURIComponent('https://s-90.megavid.se/uwu/v1/abc/playlist.txt')}`,
    ),
  );
  assert.ok(!out.includes('/uwu/v1/abc/playlist.txt\n'));
});

test('rewriteMegavidPlaylist proxies nested URIs and keys', () => {
  const base = 'https://host/proxyMegavidHls';
  const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' +
    'https://megavid.buzz/vid/a/v.m3u8\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,URI="https://megavid.buzz/vid/a/audio.m3u8"\n';
  const out = rewriteMegavidPlaylist(
    master,
    'https://megavid.buzz/vid/a/master.m3u8',
    base,
  );
  assert.ok(out.includes(`${base}?u=${encodeURIComponent('https://megavid.buzz/vid/a/v.m3u8')}`));
  assert.ok(out.includes('URI="' + base));
  assert.ok(!out.includes('token='));
  const mixed = '#EXTM3U\nhttps://evil.com/x.ts\n';
  assert.equal(
    rewriteMegavidPlaylist(mixed, 'https://megavid.buzz/a.m3u8', base),
    mixed,
  );
});

test('rewriteMegavidPlaylist proxies CDN segment hosts', () => {
  const base = 'https://host/proxyMegavidHls';
  const variant =
    '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.004,\n' +
    'https://cdn.api-webs.com/abc/480p/video0.ts\n';
  const out = rewriteMegavidPlaylist(
    variant,
    'https://cp.megavid.buzz/hls/abc/480p/video.m3u8',
    base,
  );
  assert.ok(
    out.includes(
      `${base}?u=${encodeURIComponent('https://cdn.api-webs.com/abc/480p/video0.ts')}`,
    ),
  );
  assert.ok(!out.includes('https://cdn.api-webs.com/abc/480p/video0.ts\n'));
});

test('rewriteMegavidPlaylist proxies the active ani.watch CDN', () => {
  const base = 'https://host/proxyMegavidHls';
  const segment = 'https://cdnx.aniwatchtv.site/uwu/episode/segment.ts';
  const playlist = `#EXTM3U\n#EXTINF:4.0,\n${segment}\n`;

  const out = rewriteMegavidPlaylist(
    playlist,
    'https://cdnx.aniwatchtv.site/uwu/episode/master.m3u8',
    base,
  );

  assert.ok(out.includes(`${base}?u=${encodeURIComponent(segment)}`));
  assert.ok(!out.includes(segment));
});

test('MegaPlay playlists stamp segments on rotating CDN hosts', () => {
  const base = 'https://host/proxyMegavidHls';
  const key = 'a'.repeat(64);
  const segment = 'https://ywh4n.wintergrove.space/anime/x/y/seg-1-f1-v1-a1.jpg';
  const playlist = `#EXTM3U\n#EXTINF:9.04,\n${segment}\n`;

  const out = rewritePlaylistWithHosts(
    playlist,
    'https://fetch.nexabloom.top/anime/x/y/index-f1-v1-a1.m3u8',
    base,
    isMegaPlayHost,
    key,
  );

  const line = out.split('\n').find((l) => l.startsWith(base));
  const url = new URL(line);
  assert.equal(url.searchParams.get('u'), segment);
  assert.ok(validCdnStamp(key, segment, url.searchParams.get('s')));
  assert.ok(
    rewritePlaylistWithHosts(playlist, 'https://fetch.nexabloom.top/a.m3u8', base, isMegaPlayHost)
      .includes(`\n${segment}\n`),
  );
});

test('CDN stamps only vouch for the exact URL they were made for', () => {
  const key = 'b'.repeat(64);
  const url = 'https://n7ho4.phantomharbor.space/anime/x/y/seg-1.jpg';
  const stamp = cdnStamp(key, url);
  assert.ok(validCdnStamp(key, url, stamp));
  assert.ok(!validCdnStamp(key, 'https://evil.example/seg-1.jpg', stamp));
  assert.ok(!validCdnStamp('c'.repeat(64), url, stamp));
  assert.ok(!validCdnStamp(key, url, 'nope'));
  assert.ok(!validCdnStamp(null, url, stamp));
});

test('megaplayProxyUrl leaves listed hosts unstamped', () => {
  const base = 'https://h/proxyMegavidHls';
  const listed = 'https://de3bv.eclipseharbor.world/sub.vtt';
  assert.equal(megaplayProxyUrl(base, listed, 'k'), megavidProxyUrl(base, listed));
  assert.ok(megaplayProxyUrl(base, 'https://x.goldenanchor.space/s.vtt', 'k').includes('&s='));
});

test('megavidProxyUrl carries the upstream URL, never a token', () => {
  const u = megavidProxyUrl('https://h/proxyMegavidHls', 'https://megavid.buzz/v.m3u8');
  assert.ok(u.startsWith('https://h/proxyMegavidHls?u='));
  assert.ok(u.includes(encodeURIComponent('https://megavid.buzz/v.m3u8')));
  assert.ok(!u.includes('token='));
});

test('validateAnimeParams accepts megaplay and everglow sources', () => {
  const okMegaPlay = validateAnimeParams({
    source: 'megaplay',
    anilistId: 21,
    malId: 0,
    ep: 1,
    audio: 'sub',
  });
  assert.equal(okMegaPlay.error, undefined);
  assert.equal(okMegaPlay.source, 'megaplay');

  const okEverglow = validateAnimeParams({
    source: 'everglow',
    anilistId: 0,
    malId: 21,
    ep: 1,
    audio: 'dub',
  });
  assert.equal(okEverglow.error, undefined);
  assert.equal(okEverglow.source, 'everglow');
});

test('isMegaPlayHost and isAnimeCdnHost recognize trusted hosts', () => {
  assert.equal(isMegaPlayHost('megaplay.buzz'), true);
  assert.equal(isMegaPlayHost('fetch.nexabloom.top'), true);
  assert.equal(isMegaPlayHost('7v8gl.eclipseharbor.space'), true);
  assert.equal(isMegaPlayHost('de3bv.eclipseharbor.world'), true);
  assert.equal(isMegaPlayHost('yaf6t.emeralddrift.world'), true);
  assert.equal(isMegaPlayHost('xdw5v.qeltrix.top'), true);
  assert.equal(isMegaPlayHost('evil.com'), false);
  assert.equal(isMegaPlayHost('nexabloom.top.evil.com'), false);

  assert.equal(isAnimeCdnHost('megavid.buzz'), true);
  assert.equal(isAnimeCdnHost('s-90.megavid.se'), true);
  assert.equal(isAnimeCdnHost('fetch.nexabloom.top'), true);
  assert.equal(isAnimeCdnHost('evil.com'), false);
});

test('megaplayHeaders sends the Origin and Referer required by MegaPlay CDN', () => {
  const h = megaplayHeaders();
  assert.equal(h.Origin, MEGAPLAY_ORIGIN);
  assert.equal(h.Referer, `${MEGAPLAY_ORIGIN}/`);
  assert.ok(h['User-Agent']);
});

test('decryptMegaPlayPayload and makeMegaPlayToken decrypt and sign correctly', () => {
  const enc =
    'wdeBruh3qqn_i5wUNnyaPcXqidp1UWP84FfPHzGyKXA2hDZBfMCmZ4FLvs7_pQuH549Eptax8UOjAJyRIZfrRhUGUKy9OBeGh2yB_-m_JLAlLnWTLzYZC3_C5I4ltveYoiaU66Do9RgI9bCetmk_o87-sd66brXnWV1MbjhLnjw';
  const dec = decryptMegaPlayPayload(enc);
  assert.equal(
    dec.file,
    'https://fetch.nexabloom.top/anime/f899139df5e1059396431415e770c6dd/61b87186ab260d05003427e16ccf5657/master.m3u8',
  );

  const path = 'f899139df5e1059396431415e770c6dd/61b87186ab260d05003427e16ccf5657';
  const token = makeMegaPlayToken(path);
  assert.ok(token.includes('.'));
  const [b64Payload, b64Sig] = token.split('.');
  assert.ok(b64Payload);
  assert.ok(b64Sig);
  const rawPayload = Buffer.from(b64Payload, 'base64url').toString('utf8');
  assert.ok(rawPayload.endsWith(`|${path}`));
});

test('verifyMegaPlayStream accepts healthy stream and rejects dead playlists', async () => {
  const realFetch = globalThis.fetch;
  const segOk = {
    ok: true,
    status: 200,
    headers: new Map(),
    arrayBuffer: async () => new Uint8Array([0x47, 0, 0, 0]).buffer,
  };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('master.m3u8')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nhttps://fetch.nexabloom.top/v.m3u8\n',
      };
    }
    if (u.includes('v.m3u8')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          '#EXTM3U\n#EXTINF:200,\nhttps://7v8gl.eclipseharbor.space/seg.jpg\n',
      };
    }
    return segOk;
  };

  await assert.doesNotReject(
    verifyMegaPlayStream('https://fetch.nexabloom.top/master.m3u8'),
  );

  globalThis.fetch = async () => ({ ok: false, status: 404 });
  await assert.rejects(
    verifyMegaPlayStream('https://fetch.nexabloom.top/master.m3u8'),
    /megaplay/,
  );

  globalThis.fetch = realFetch;
});

test('hlsPlayerHtml sends the token as a header, not in URLs', () => {
  const html = hlsPlayerHtml({
    src: 'https://h/proxyMegavidHls?u=https%3A%2F%2Fcdn%2Fv.m3u8',
    title: 'Ep 1',
    tracks: [],
    token: 'tok123',
  });
  assert.ok(html.includes('xhrSetup'));
  assert.ok(html.includes('Authorization'));
  assert.ok(!html.includes('token='));
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  new vm.Script(code);
});

test('hlsPlayerHtml renders Sakura Broadcast UI with dark rose, wave loading, and Netflix subtitles', () => {
  const html = hlsPlayerHtml({
    src: 'https://h/proxyMegavidHls?u=https%3A%2F%2Fcdn%2Fv.m3u8',
    title: 'Episode 12',
    tracks: [{ file: 'https://h/en.vtt', label: 'English' }],
    ep: 12,
    audio: 'sub',
  });
  assert.ok(html.includes('#c2185b'), 'uses Everglow Anime dark rose');
  assert.ok(!html.includes('#ff6f91'), 'does not use light pastel pink');
  assert.ok(html.includes('class="eg-wave"'), 'wave-animated EVERGLOW loading text');
  assert.ok(html.includes('https://everglow-1c6db.web.app/favicon.png'), 'actual Everglow logo in HUD');
  assert.ok(html.includes('video::cue{background:transparent!important'), 'Netflix transparent subtitle cue box');
  assert.ok(html.includes('id="sub-txt"'), 'Netflix subtitle overlay');
  assert.ok(!html.includes('Opening Theme'), 'no Opening Theme badge clutter');
  assert.ok(!html.includes('Gold segments mark'), 'no timeline explanation text clutter');
});


test('skip action belongs to the opening, next belongs to the ending', () => {
  const { window, video, els } = runPlayer();
  video.duration = 1423;
  video.dispatch('loadedmetadata');
  const at = (t) => {
    video.currentTime = t;
    video.dispatch('timeupdate');
  };
  const width = (id) => Number.parseFloat(els[id].style.width);
  at(60);
  assert.equal(els['btn-skip'].hidden, true);
  assert.equal(els['btn-next'].hidden, true);

  sendState(window, {
    op: [45, 135],
    ed: [1330, 1423],
    next: 'EP 20',
    nextKind: 'episode',
  });

  at(10);
  assert.equal(els['btn-skip'].hidden, true, 'before the opening');
  assert.equal(els['btn-next'].hidden, true);

  at(60);
  assert.equal(els['btn-skip'].hidden, false, 'inside the opening');
  assert.equal(els['skip-time'].textContent, '01:15', 'time left in the opening');
  const early = width('skip-fill');
  assert.ok(early > 0 && early < 100, `underline shows progress, got ${early}`);
  assert.equal(els['btn-next'].hidden, true, 'next waits for the ending');

  at(120);
  assert.ok(
    width('skip-fill') < early,
    'the underline drains as the opening plays',
  );

  at(600);
  assert.equal(els['btn-skip'].hidden, true, 'mid episode');
  assert.equal(els['btn-next'].hidden, true);

  at(1340);
  assert.equal(els['btn-skip'].hidden, true, 'no second skip in the ending');
  assert.equal(els['btn-next'].hidden, false);
  assert.equal(els['next-lbl'].textContent, 'Next episode');
  assert.equal(els['next-tok'].textContent, 'EP 20');
  const endingEarly = width('next-fill');
  assert.ok(
    endingEarly > 0 && endingEarly < 100,
    `ending underline shows progress, got ${endingEarly}`,
  );

  at(1400);
  assert.ok(
    width('next-fill') < endingEarly,
    'the ending underline drains too',
  );

  at(1423);
  assert.equal(els['btn-next'].hidden, false, 'still offered on the last frame');
});

test('a next season says so instead of naming an episode', () => {
  const { window, video, els } = runPlayer();
  video.duration = 1423;
  video.dispatch('loadedmetadata');
  sendState(window, { ed: [1330, 1423], next: '', nextKind: 'season' });
  video.currentTime = 1400;
  video.dispatch('timeupdate');
  assert.equal(els['btn-next'].hidden, false);
  assert.equal(els['next-lbl'].textContent, 'Next season');
  assert.equal(els['next-tok'].textContent, '');
});

test('next appears in the last 90s when nobody marked the ending', () => {
  const { window, video, els } = runPlayer();
  video.duration = 1423;
  video.dispatch('loadedmetadata');
  sendState(window, { next: 'EP 20', nextKind: 'episode' });
  const at = (t) => {
    video.currentTime = t;
    video.dispatch('timeupdate');
  };
  at(1423 - 120);
  assert.equal(els['btn-next'].hidden, true, 'two minutes left is too early');
  at(1423 - 80);
  assert.equal(els['btn-next'].hidden, false, 'last 90s offers the next episode');
  at(0);
  assert.equal(els['btn-next'].hidden, true, 'rewinding hides it again');
});

test('no next label means no next button, and a later state clears it', () => {
  const { window, video, els } = runPlayer();
  video.duration = 1423;
  video.dispatch('loadedmetadata');
  sendState(window, { ed: [1330, 1423], next: null });
  video.currentTime = 1400;
  video.dispatch('timeupdate');
  assert.equal(els['btn-next'].hidden, true, 'a film or last episode offers nothing');

  sendState(window, { ed: [1330, 1423], next: 'EP 20', nextKind: 'episode' });
  assert.equal(els['btn-next'].hidden, false, 'announcing a next episode shows it');

  sendState(window, { ed: [1330, 1423], next: null });
  assert.equal(els['btn-next'].hidden, true, 'clearing the label hides it again');
});

test('the legacy skip-times message still drives the buttons', () => {
  const { window, video, els } = runPlayer();
  video.duration = 1423;
  video.dispatch('loadedmetadata');
  window.dispatch('message', {
    source: window.parent,
    origin: 'https://everglow-1c6db.web.app',
    data: { type: 'animex-skip-times', op: [45, 135], ed: [1330, 1423] },
  });
  video.currentTime = 60;
  video.dispatch('timeupdate');
  assert.equal(els['btn-skip'].hidden, false);
  assert.equal(els['btn-next'].hidden, true, 'no label, so no next button');
});

test('subtitle VTT fetch fallback renders cues and strips ASS tags when textTracks cues are empty', async () => {
  const html = hlsPlayerHtml({
    src: 'https://x/y.m3u8',
    title: 'Ep 1',
    tracks: [{ file: 'https://x/en.vtt', label: 'English' }],
  });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const calls = { loadSource: [], attachMedia: [], handlers: {} };
  const context = playerScriptContext(calls);
  context.elements['sub-txt'] = { textContent: '', style: {} };
  context.elements.v.querySelectorAll = () => [{ src: 'https://x/en.vtt', label: 'English' }];
  context.elements.v.textTracks = [{ label: 'English', mode: 'hidden', cues: [] }];
  context.fetch = async () => ({
    ok: true,
    text: async () => 'WEBVTT\n\n00:02:44.456 --> 00:02:46.708\n{\\an8}A long, long time ago,\n',
  });
  vm.createContext(context);
  new vm.Script(code, { filename: 'player.js' }).runInContext(context);
  context.elements.v.currentTime = 165;
  context.elements.v.dispatch('loadedmetadata');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(context.elements['sub-txt'].textContent, 'A long, long time ago,');
});

test('proxyAnime passes checkRevoked=true to verifyIdToken', async (t) => {
  const { getAdmin } = require('./common');
  const { proxyAnime } = require('./anime');
  const seen = [];
  t.mock.method(getAdmin().auth(), 'verifyIdToken', async (token, checkRevoked) => {
    seen.push({ token, checkRevoked });
    throw new Error('revoked');
  });
  const res = {
    set() { return this; },
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; return this; },
    json(body) { this.body = body; return this; },
  };
  await proxyAnime(
    {
      method: 'GET',
      headers: { authorization: 'Bearer test-token-123' },
      query: { source: 'megavid', anilistId: '1', ep: '1' },
      get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer test-token-123' : ''),
    },
    res,
  );
  assert.deepEqual(seen, [{ token: 'test-token-123', checkRevoked: true }]);
  assert.equal(res.code, 401);
});

test('fetchJson cancels unconsumed error response body on non-OK status', async (t) => {
  const { fetchJson } = require('./anime');
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: false,
    status: 503,
    body: {
      cancel: async () => {
        cancelled = true;
      },
    },
  }));
  await assert.rejects(() => fetchJson('https://example.com/api'), /upstream 503/);
  assert.equal(cancelled, true);
});
