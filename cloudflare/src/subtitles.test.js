import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetSubtitleCachesForTests,
  fetchEverglowSubtitles,
  rankOpenSubtitles,
  resolveTmdbToImdb,
} from './subtitles.js';

test('rankOpenSubtitles prefers standard English by downloads, keeps an HI track, and skips non-srt/vtt', () => {
  const ranked = rankOpenSubtitles([
    { IDSubtitleFile: '1001', SubFormat: 'ass', SubLanguageID: 'eng', SubDownloadsCnt: '999999', SubFileName: 'bad.ass' },
    { IDSubtitleFile: '1002', SubFormat: 'srt', SubLanguageID: 'eng', SubHearingImpaired: '1', SubDownloadsCnt: '500000', SubFileName: 'hi.srt' },
    { IDSubtitleFile: '1003', SubFormat: 'srt', SubLanguageID: 'eng', SubHearingImpaired: '0', SubDownloadsCnt: '200000', SubFileName: 'a.srt' },
    { IDSubtitleFile: '1004', SubFormat: 'srt', SubLanguageID: 'eng', SubHearingImpaired: '0', SubDownloadsCnt: '100000', SubFileName: 'b.srt' },
    { IDSubtitleFile: '1005', SubFormat: 'srt', SubLanguageID: 'eng', SubHearingImpaired: '0', SubDownloadsCnt: '50000', SubFileName: 'c.srt' },
    { IDSubtitleFile: '1006', SubFormat: 'srt', SubLanguageID: 'eng', SubHearingImpaired: '0', SubDownloadsCnt: '10000', SubFileName: 'd.srt' },
  ]);
  assert.deepEqual(
    ranked.map((r) => [r.label, r.file.split('/').pop()]),
    [
      ['Everglow • English', '1003'],
      ['Everglow • English 2', '1004'],
      ['Everglow • English 3', '1005'],
      ['Everglow • English (CC)', '1002'],
    ],
  );
  assert.ok(ranked.every((r) => r.provider === 'everglow-subs'));
});

test('fetchEverglowSubtitles maps TMDB -> IMDb -> OpenSubtitles and caches the result', async () => {
  __resetSubtitleCachesForTests();
  const realFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url) => {
      const s = String(url);
      calls.push(s);
      if (s.includes('/movie/1003596/external_ids')) {
        return new Response(JSON.stringify({ imdb_id: 'tt21357150' }), { status: 200 });
      }
      if (s.includes('rest.opensubtitles.org/search/imdbid-21357150/sublanguageid-eng')) {
        return new Response(
          JSON.stringify([
            {
              IDSubtitleFile: '1962833515',
              SubFormat: 'srt',
              SubLanguageID: 'eng',
              SubHearingImpaired: '0',
              SubDownloadsCnt: '68940',
              SubFileName: 'Avengers.Doomsday.2026.srt',
            },
          ]),
          { status: 200 },
        );
      }
      throw new Error(`unexpected fetch ${s}`);
    };

    const first = await fetchEverglowSubtitles('movie', 1003596, 1, 1, { tmdbApiKey: 'test-key' });
    assert.equal(first.length, 1);
    assert.equal(first[0].label, 'Everglow • English');
    assert.equal(
      first[0].file,
      'https://subs5.strem.io/en/download/subencoding-utf8/src-api/file/1962833515',
    );
    assert.equal(calls.length, 2);

    const second = await fetchEverglowSubtitles('movie', 1003596, 1, 1, { tmdbApiKey: 'test-key' });
    assert.deepEqual(second, first);
    assert.equal(calls.length, 2, 'second call hits cache');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('fetchEverglowSubtitles builds TV episode URLs and fails softly when upstream is down', async () => {
  __resetSubtitleCachesForTests();
  const realFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return new Response('down', { status: 503 });
    };
    const out = await fetchEverglowSubtitles('tv', 1399, 1, 1, { imdbId: 'tt0944947' });
    assert.deepEqual(out, []);
    assert.equal(
      calls[0],
      'https://rest.opensubtitles.org/search/episode-1/imdbid-0944947/season-1/sublanguageid-eng',
    );
    assert.equal(await resolveTmdbToImdb('movie', 603, ''), '');
  } finally {
    globalThis.fetch = realFetch;
  }
});
