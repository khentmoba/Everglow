'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildLastfmUpstream,
  buildTmdbUpstream,
  resolveGalleryDeletePath,
  resolveKatanaServerCookie,
  safeUrlPath,
} = require('./media_proxy_core');

test('TMDB proxy strips client credentials and appends server key', () => {
  const url = buildTmdbUpstream(
    '/trending/all/week',
    { api_key: 'browser-leak', page: '1', __auth: 'jwt' },
    'server-key',
  );
  assert.equal(url.pathname, '/3/trending/all/week');
  assert.equal(url.searchParams.get('page'), '1');
  assert.equal(url.searchParams.get('__auth'), null);
  assert.equal(url.searchParams.get('api_key'), 'server-key');
});

test('TMDB proxy rejects traversal paths', () => {
  assert.throws(() => buildTmdbUpstream('/../secret', {}, 'server-key'));
  assert.throws(() => buildTmdbUpstream('/%2e%2e/4/list', {}, 'server-key'));
});

test('Last.fm proxy allows only read-only lookup methods', () => {
  const url = buildLastfmUpstream(
    { method: 'user.getrecenttracks', api_key: 'browser-leak' },
    'server-key',
  );
  assert.equal(url.searchParams.get('method'), 'user.getrecenttracks');
  assert.equal(url.searchParams.get('api_key'), 'server-key');
  const artistTracks = buildLastfmUpstream(
    { method: 'user.getartisttracks', user: 'khentsgdz', artist: 'Ethel Cain' },
    'server-key',
  );
  assert.equal(artistTracks.searchParams.get('method'), 'user.getartisttracks');
  assert.equal(artistTracks.searchParams.get('artist'), 'Ethel Cain');
  const artistSearch = buildLastfmUpstream(
    { method: 'artist.search', artist: 'lana del' },
    'server-key',
  );
  assert.equal(artistSearch.searchParams.get('method'), 'artist.search');
  assert.equal(artistSearch.searchParams.get('artist'), 'lana del');
  const trackScrobbles = buildLastfmUpstream(
    {
      method: 'user.getTrackScrobbles',
      user: 'khentsgdz',
      artist: 'Ethel Cain',
      track: 'American Teenager',
    },
    'server-key',
  );
  assert.equal(
    trackScrobbles.searchParams.get('method'),
    'user.getTrackScrobbles',
  );
  assert.equal(trackScrobbles.searchParams.get('track'), 'American Teenager');
  assert.equal(trackScrobbles.searchParams.get('artist'), 'Ethel Cain');
  const artistInfo = buildLastfmUpstream(
    { method: 'artist.getInfo', artist: 'Ethel Cain', username: 'clair' },
    'server-key',
  );
  assert.equal(artistInfo.searchParams.get('method'), 'artist.getInfo');
  assert.equal(artistInfo.searchParams.get('username'), 'clair');
  const artistTop = buildLastfmUpstream(
    { method: 'artist.getTopTracks', artist: 'Ethel Cain' },
    'server-key',
  );
  assert.equal(artistTop.searchParams.get('method'), 'artist.getTopTracks');
  assert.equal(artistTop.searchParams.get('artist'), 'Ethel Cain');
  assert.throws(() => buildLastfmUpstream({ method: 'artist.addtags' }, 'server-key'));
});

test('safeUrlPath drops signed query strings for log lines', () => {
  assert.equal(
    safeUrlPath('https://firebasestorage.googleapis.com/v0/b/x/o/gallery%2Fa.jpg?alt=media&token=secret'),
    'https://firebasestorage.googleapis.com/v0/b/x/o/gallery%2Fa.jpg',
  );
  assert.equal(safeUrlPath('not a url'), '<invalid-url>');
  assert.equal(safeUrlPath(null), '<invalid-url>');
});

test('Gallery delete resolves the bucket path from a download URL', () => {
  const path = resolveGalleryDeletePath(
'https://firebasestorage.googleapis.com/v0/b/everglow-1c6db.firebasestorage.app/o/gallery%2Fabc%2F1700000000_photo.jpg?alt=media&token=abc123',
  );
  assert.equal(path, 'gallery/abc/1700000000_photo.jpg');
});

test('Gallery delete rejects non-bucket hosts', () => {
  assert.throws(() =>
    resolveGalleryDeletePath('https://evil.example.com/o/gallery%2Fx.jpg'),
    /project Storage bucket/,
  );
});

test('Gallery delete rejects other-bucket project URLs and non-gallery paths', () => {
  assert.throws(() =>
    resolveGalleryDeletePath('https://firebasestorage.googleapis.com/v0/b/other-proj.appspot.com/o/gallery%2Fx.jpg?alt=media'),
    /project Storage bucket/,
  );
  assert.throws(() =>
    resolveGalleryDeletePath('https://firebasestorage.googleapis.com/v0/b/everglow-1c6db.firebasestorage.app/o/vault%2Fsecret.jpg?alt=media'),
    /Only gallery files/,
  );
});

test('Gallery delete rejects garbage input and malformed percent encoding', () => {
  assert.throws(() => resolveGalleryDeletePath(''));
  assert.throws(() => resolveGalleryDeletePath(null));
  assert.throws(() => resolveGalleryDeletePath('not a url'));
  assert.throws(
    () => resolveGalleryDeletePath('https://firebasestorage.googleapis.com/v0/b/everglow-1c6db.firebasestorage.app/o/gallery%E0%A4%A'),
    /Invalid imageUrl/,
  );
});

test('Katana server cookie forwards only s_r=sv2/sv3 to mangakatana', () => {
  assert.equal(
    resolveKatanaServerCookie('mangakatana.com', 's_r=sv2'),
    's_r=sv2',
  );
  assert.equal(
    resolveKatanaServerCookie('mangakatana.com', 's_r=sv3'),
    's_r=sv3',
  );
  assert.equal(resolveKatanaServerCookie('mangakatana.com', ''), '');
  assert.equal(
    resolveKatanaServerCookie('mangakatana.com', 's_r=sv2; admin=1'),
    '',
  );
  assert.equal(
    resolveKatanaServerCookie('evil.com', 's_r=sv2'),
    '',
  );
  assert.equal(
    resolveKatanaServerCookie('mangakatana.com.evil.com', 's_r=sv2'),
    '',
  );
});
