'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { hlsPlayerHtml } = require('./hls_player');

function playerScript(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1, 'player page must embed a script');
  return scripts.join('\n');
}

test('generated player script parses (vm compile, no execution)', () => {
  const html = hlsPlayerHtml({
    src: 'https://cdn.example/movie.m3u8',
    title: 'Test Title',
    tracks: [{ file: 'https://cdn.example/subs.vtt', label: 'English' }],
    token: 'test-token',
    kind: 'cinema',
    servers: [{ id: 's1', label: 'Server One', url: 'https://cdn.example/pick' }],
    current: 's1',
  });
  // Compile only: the script needs a DOM to run, which is covered by the
  // live slow-body proof. This guards the generated-string syntax.
  new vm.Script(playerScript(html));
  assert.ok(html.length > 5000, 'player page renders a full document');
});

test('picker and VTT fetches bound headers separately from the body', () => {
  const html = hlsPlayerHtml({
    src: 'https://cdn.example/movie.m3u8',
    title: 'Test Title',
    tracks: [{ file: 'https://cdn.example/subs.vtt', label: 'English' }],
    token: 'test-token',
    kind: 'cinema',
    servers: [{ id: 's1', label: 'Server One', url: 'https://cdn.example/pick' }],
    current: 's1',
  });
  const src = playerScript(html);
  // Headers timer (ft) clears when fetch resolves, before the body read.
  assert.match(src, /fetch\(s\.url,fo\)\.then\(function\(r\)\{if\(ft&&typeof clearTimeout==="function"\)clearTimeout\(ft\);/);
  // Picker body is read with a per-chunk idle deadline via a stream reader.
  assert.match(src, /function readBodyIdle\(r\)\{/);
  assert.match(src, /"body idle timeout"/);
  // VTT headers timer (vft) clears on resolve; body uses the idle reader too.
  assert.match(src, /if\(vft&&typeof clearTimeout==="function"\)clearTimeout\(vft\);return r&&r\.ok\?readTextIdle\(r\)/);
  assert.match(src, /function readTextIdle\(r\)\{/);
  // The old body-spanning patterns must be gone: the picker fetch chain must
  // route through the idle reader (the r.json() inside readBodyIdle is only
  // the no-reader fallback), and so must the VTT chain.
  assert.ok(!src.includes('return r.json();}).then(function(d)'), 'picker must not read the body with a bare r.json() in the fetch chain');
  assert.ok(!src.includes('return r&&r.ok?r.text():""'), 'VTT must not read the body with a bare r.text()');
  assert.match(src, /return readBodyIdle\(r\);/);
  assert.match(src, /return r&&r\.ok\?readTextIdle\(r\)/);
});

test('player pins hls.js 1.7.5 so Chrome PTS-overlap video freezes stay fixed', () => {
  const html = hlsPlayerHtml({
    src: 'https://cdn.example/movie.m3u8',
    title: 'Test Title',
    tracks: [],
    token: 'test-token',
    kind: 'anime',
  });
  assert.equal((html.match(/hls\.js@1\.7\.5\/dist\/hls\.min\.js/g) || []).length, 2, 'preload and script both use 1.7.5');
  assert.ok(!html.includes('hls.js@1.6.15'), 'stale 1.6.15 pin must not come back');
});

test('player caps MSE buffers on Smart TVs and breaks mediaSourceRequiresReset loops without 00:00 flicker', () => {
  const html = hlsPlayerHtml({
    src: 'https://cdn.example/movie.m3u8',
    title: 'Test Title',
    tracks: [],
    token: '',
    kind: 'cinema',
  });
  const src = playerScript(html);
  new vm.Script(src);
  assert.match(src, /isConstrainedTv=\/vidaa\|odin\|toshiba/);
  assert.match(src, /maxBufferLength:isConstrainedTv\?12:30/);
  assert.match(src, /backBufferLength:isConstrainedTv\?5:30/);
  assert.match(src, /det==="bufferAppendNoProgress"/);
  assert.match(src, /det==="mediaSourceRequiresReset"/);
  assert.match(src, /resetHoldUntil=Date\.now\(\)\+4000/);
  assert.match(src, /function autoFailoverServer\(\)/);
  assert.match(src, /if\(autoFailoverServer\(\)\)return;/);
  assert.match(src, /resetHits\.length>=\(isConstrainedTv\?1:2\)/);
  assert.match(src, /if\(typeof autoFailoverServer==="function"&&autoFailoverServer\(\)\)return;/);
});
