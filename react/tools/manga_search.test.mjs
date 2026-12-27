import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./ai_chat_ts_loader.mjs', import.meta.url);

const {
  normalizeSearchText,
  normalizeCanonicalTitle,
  tokenSimilarity,
  fuzzyTitleScore,
  computeMangaSearchRelevance,
  rankAndMergeMultiSourceCatalog,
} = await import('../src/features/manga/mangaSearchAndTrust.ts');
const { fetchKatanaCatalog } = await import('../src/features/manga/katanaService.ts');

const makeManga = (slug, title, altNames = [], extra = {}) => ({
  slug,
  id: slug,
  title,
  coverUrl: '',
  status: 'ongoing',
  updateText: '',
  summary: '',
  genres: [],
  recentChapters: [],
  altNames,
  authors: [],
  artists: [],
  chapters: [],
  ...extra,
});

// Synthetic catalog shared by the ordering tests. All items have identical
// metadata signals (no rating/follows/cover/external links) so score
// differences come only from title matching.
const soloLeveling = makeManga('solo-leveling', 'Solo Leveling', [
  'Ore dake Level Up na Ken',
  '俺だけレベルアップな件',
  'Na Honjaman Level Up',
]);
const attackOnTitan = makeManga('attack-on-titan', 'Attack on Titan', ['Shingeki no Kyojin']);
const myHeroAcademia = makeManga('my-hero-academia', 'My Hero Academia', ['Boku no Hero Academia']);
const onePiece = makeManga('one-piece', 'One Piece', []);
const onePunchMan = makeManga('one-punch-man', 'One Punch Man', []);
const monster = makeManga('monster', 'Monster', []);
const swordArtOnline = makeManga('sword-art-online', 'Sword Art Online', []);

const catalog = [soloLeveling, attackOnTitan, myHeroAcademia, onePiece, onePunchMan, monster, swordArtOnline];

const rankedSlugs = (query) =>
  [...catalog]
    .sort((a, b) => computeMangaSearchRelevance(b, query) - computeMangaSearchRelevance(a, query))
    .map((m) => m.slug);

test('normalizeSearchText folds diacritics, case, punctuation, and romaji', () => {
  assert.equal(normalizeSearchText('Pokémon'), 'pokemon');
  assert.equal(normalizeSearchText('Pokémon'), normalizeSearchText('pokemon'));
  assert.equal(normalizeSearchText('  Solo   Leveling! '), 'solo leveling');
  assert.equal(normalizeSearchText('Tōkyō'), 'tokyo');
  assert.equal(normalizeSearchText('Toukyou'), 'tokyo');
  assert.equal(normalizeSearchText('Shingeki no Kyojin'), 'shingeki no kyojin');
  // CJK is preserved, not stripped
  assert.equal(normalizeSearchText('俺だけレベルアップな件'), '俺だけレベルアップな件');
});

test('normalizeCanonicalTitle keeps its existing contract (plus diacritic folding)', () => {
  assert.equal(normalizeCanonicalTitle('The Solo Leveling'), 'sololeveling');
  assert.equal(normalizeCanonicalTitle('Pokémon'), 'pokemon');
  assert.equal(normalizeCanonicalTitle('Shingeki no Kyojin'), 'shingekinokyojin');
});

test('tokenSimilarity is typo-tolerant for the acceptance pairs', () => {
  assert.ok(tokenSimilarity('sulu', 'solo') > 0.7, `sulu~solo ${tokenSimilarity('sulu', 'solo')}`);
  assert.ok(tokenSimilarity('pice', 'piece') > 0.7, `pice~piece ${tokenSimilarity('pice', 'piece')}`);
  assert.ok(
    tokenSimilarity('levelling', 'leveling') > 0.85,
    `levelling~leveling ${tokenSimilarity('levelling', 'leveling')}`,
  );
  assert.equal(tokenSimilarity('pokemon', 'Pokémon'), 1);
  assert.equal(tokenSimilarity('solo', 'solo'), 1);
});

test('tokenSimilarity stays guarded for very short tokens', () => {
  // <=2 chars: never fuzzy-merges unless identical
  assert.ok(tokenSimilarity('ab', 'ac') <= 0.49, `ab~ac ${tokenSimilarity('ab', 'ac')}`);
  assert.equal(tokenSimilarity('ab', 'ab'), 1);
  // 3 chars capped below identity
  assert.ok(tokenSimilarity('sol', 'solo') < 1);
});

test('fuzzy scoring keeps exact scores after the fast-path caches', () => {
  assert.equal(tokenSimilarity('sulu', 'solo'), 0.7625);
  assert.equal(tokenSimilarity('pice', 'piece'), 0.7833333333333334);
  assert.equal(tokenSimilarity('levelling', 'leveling'), 0.919281045751634);
  assert.equal(tokenSimilarity('piece garden sword', 'academy one punch'), 0.2604761904761904);
  assert.equal(fuzzyTitleScore('solo leveling', 'Solo Leveling', []), 1);
  assert.equal(fuzzyTitleScore('leveling solo', 'Solo Leveling', []), 1);
  assert.equal(fuzzyTitleScore('solo solo', 'Solo Leveling', []), 0.5);
  assert.equal(fuzzyTitleScore('solo levling', 'Solo Leveling', ['Ore dake Level Up na Ken']), 0.9343750000000001);
  assert.equal(fuzzyTitleScore('aaa', 'aao', []), 0.63125);
  assert.equal(fuzzyTitleScore('zzzz', 'Solo Leveling', []), 0);
  // foldRomajiToken is not idempotent: repeated vowels still match after the
  // second normalization pass the old tokenSimilarity performed.
  assert.equal(fuzzyTitleScore('oneee piece', 'One Piece', []), 1);
  assert.equal(fuzzyTitleScore('cooool', 'Cool', []), 1);
  assert.equal(fuzzyTitleScore('sooolo', 'Solo', []), 1);
  assert.equal(tokenSimilarity('oneee', 'one'), 0.7232142857142857);
});

test('fuzzyTitleScore: typo, order-free, alt-name, and Japanese matches', () => {
  assert.ok(
    fuzzyTitleScore('SULU', soloLeveling.title, soloLeveling.altNames) >= 0.6,
    `SULU ${fuzzyTitleScore('SULU', soloLeveling.title, soloLeveling.altNames)}`,
  );
  assert.ok(
    fuzzyTitleScore('solo levelling', soloLeveling.title, soloLeveling.altNames) > 0.9,
    `solo levelling ${fuzzyTitleScore('solo levelling', soloLeveling.title, soloLeveling.altNames)}`,
  );
  // order-free token matching
  assert.equal(fuzzyTitleScore('leveling solo', soloLeveling.title, []), 1);
  // Korean romanization held in altNames
  assert.equal(
    fuzzyTitleScore('Ore dake Level Up na Ken', soloLeveling.title, soloLeveling.altNames),
    1,
  );
  // native Japanese held in altNames
  assert.equal(
    fuzzyTitleScore('俺だけレベルアップな件', soloLeveling.title, soloLeveling.altNames),
    1,
  );
  // Japanese / English alt names
  assert.equal(fuzzyTitleScore('Shingeki no Kyojin', attackOnTitan.title, attackOnTitan.altNames), 1);
  assert.equal(fuzzyTitleScore('Boku no Hero Academia', myHeroAcademia.title, myHeroAcademia.altNames), 1);
  // typo: One Pice beats the near-duplicate One Punch Man
  const pieceScore = fuzzyTitleScore('One Pice', onePiece.title, onePiece.altNames);
  const punchScore = fuzzyTitleScore('One Pice', onePunchMan.title, onePunchMan.altNames);
  assert.ok(pieceScore > punchScore, `One Pice: piece=${pieceScore} punch=${punchScore}`);
  // unrelated title scores (near) zero
  assert.ok(fuzzyTitleScore('SULU', monster.title, monster.altNames) < 0.55);
});

test('computeMangaSearchRelevance ranks the right title first for every acceptance query', () => {
  assert.equal(rankedSlugs('SULU')[0], 'solo-leveling', `SULU -> ${rankedSlugs('SULU').slice(0, 3)}`);
  assert.equal(rankedSlugs('solo levelling')[0], 'solo-leveling', `solo levelling -> ${rankedSlugs('solo levelling').slice(0, 3)}`);
  assert.equal(
    rankedSlugs('Ore dake Level Up na Ken')[0],
    'solo-leveling',
    `Ore dake -> ${rankedSlugs('Ore dake Level Up na Ken').slice(0, 3)}`,
  );
  assert.equal(
    rankedSlugs('俺だけレベルアップな件')[0],
    'solo-leveling',
    `Japanese -> ${rankedSlugs('俺だけレベルアップな件').slice(0, 3)}`,
  );
  assert.equal(rankedSlugs('Shingeki no Kyojin')[0], 'attack-on-titan');
  assert.equal(rankedSlugs('Boku no Hero Academia')[0], 'my-hero-academia');
  assert.equal(rankedSlugs('One Pice')[0], 'one-piece', `One Pice -> ${rankedSlugs('One Pice').slice(0, 3)}`);
});

test('exact matches still beat fuzzy near-duplicates (exact >> fuzzy)', () => {
  // Query "One Piece": exact One Piece must beat One Punch Man by a wide margin —
  // the fuzzy cap (280) sits below the weakest exact band (+310).
  const exactScore = computeMangaSearchRelevance(onePiece, 'One Piece');
  const punchScore = computeMangaSearchRelevance(onePunchMan, 'One Piece');
  assert.ok(exactScore > punchScore + 400, `exact=${exactScore} punch=${punchScore}`);

  // Query "One Pice" (typo): One Piece wins, but only within the fuzzy band —
  // its score must stay below what the same item earns on the exact query.
  const typoScore = computeMangaSearchRelevance(onePiece, 'One Pice');
  assert.ok(typoScore < exactScore, `typo=${typoScore} exact=${exactScore}`);
  assert.ok(typoScore > punchScore, `typo One Piece (${typoScore}) should beat One Punch Man (${punchScore})`);
});

test('live-empty Katana search rescues typos from the home cache via the alt_theme branch', async (t) => {
  // Regression (review D1): the live empty-search rescue hardcodes
  // matchesSearch(..., 'alt_theme'); without a fuzzy clause in that branch,
  // SULU/One Pice never matched the cached pool on the main search path.
  const store = new Map();
  const prevLocal = globalThis.localStorage;
  globalThis.localStorage = {
    get length() { return store.size; },
    key(i) { return [...store.keys()][i] ?? null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
  };
  try {
    store.set(
      'everglow_katana_home_cache_v1',
      JSON.stringify({
        savedAt: Date.now(),
        data: {
          hotUpdates: [],
          hot: [],
          genres: [],
          fetchedAt: Date.now(),
          sourceLabel: 'MangaKatana',
          latest: [
            makeManga('solo-leveling', 'Solo Leveling', []),
            makeManga('one-piece', 'One Piece', []),
          ],
        },
      }),
    );
    // Live HTML with an empty search section: upstream returns no items, so
    // the only possible hit is the home-cache rescue.
    t.mock.method(globalThis, 'fetch', async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><body>Search results <div class="widget-title">x</div></body></html>',
      json: async () => ({}),
    }));
    const sulu = await fetchKatanaCatalog({ mode: 'search', query: 'SULU', force: true });
    assert.ok(
      sulu.items.some((m) => m.title === 'Solo Leveling'),
      `SULU rescue -> ${sulu.items.map((m) => m.title)}`,
    );
    const pice = await fetchKatanaCatalog({ mode: 'search', query: 'One Pice', force: true });
    assert.ok(
      pice.items.some((m) => m.title === 'One Piece'),
      `One Pice rescue -> ${pice.items.map((m) => m.title)}`,
    );
    // Regression (review D7): a punctuation-only query folds to '' and
    // includes('') would vacuously match the whole pool via alt_theme.
    const punct = await fetchKatanaCatalog({ mode: 'search', query: '!!!', force: true });
    assert.equal(punct.items.length, 0, `!!! must match nothing, got ${punct.items.map((m) => m.title)}`);
  } finally {
    globalThis.localStorage = prevLocal;
  }
});

test('rankAndMergeMultiSourceCatalog keeps the fuzzy winner on top and dedupes', () => {
  const mdSolo = makeManga('md-solo-leveling', 'Solo Leveling', ['Ore dake Level Up na Ken']);
  const merged = rankAndMergeMultiSourceCatalog({
    query: 'SULU',
    katanaItems: [soloLeveling, monster],
    mangadexItems: [mdSolo],
    comickItems: [onePunchMan],
    batoItems: [],
  });
  assert.equal(merged[0].title, 'Solo Leveling');
  // the two Solo Leveling source hits collapse into one canonical entry
  assert.equal(merged.filter((m) => m.title === 'Solo Leveling').length, 1);
});

test('rankAndMergeMultiSourceCatalog picks the source with complete chapters instead of a truncated MangaDex card', () => {
  const mdOnePiece = makeManga('md-a2c1d849', 'One Piece', ['ONE PIECE'], {
    source: 'mangadex',
    latestChapter: { id: 'c763', num: '763', title: 'Chapter 763' },
    authors: ['Eiichiro Oda'],
    genres: [{ slug: 'action', name: 'Action', count: 0, description: '' }],
    externalLinks: { officialEnglishUrl: 'https://mangaplus.shueisha.co.jp/', anilistId: '30013' },
  });
  const mkOnePiece = makeManga('one-piece.49', 'One Piece', [], {
    source: 'mangakatana',
    latestChapter: { id: 'c1202', num: '1202', title: 'Chapter 1202' },
    chapterCount: 1202,
  });
  const merged = rankAndMergeMultiSourceCatalog({
    query: 'One Piece',
    katanaItems: [mkOnePiece],
    mangadexItems: [mdOnePiece],
    comickItems: [],
    batoItems: [],
  });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].slug, 'one-piece.49');
  assert.equal(merged[0].source, 'mangakatana');
  assert.equal(merged[0].latestChapter?.num, '1202');
  assert.equal(merged[0].externalLinks?.officialEnglishUrl, 'https://mangaplus.shueisha.co.jp/');
  assert.deepEqual(merged[0].authors, ['Eiichiro Oda']);
});

test('rankAndMergeMultiSourceCatalog prefers MangaKatana over ComicK/Bato even with a minor .5 chapter edge', () => {
  const ckSolo = makeManga('ck-71gMd0vF', 'Solo Leveling', [], {
    source: 'comick',
    latestChapter: { id: 'c200.5', num: '200.5', title: 'Chapter 200.5' },
    chapterCount: 200.5,
  });
  const mdSolo = makeManga('md-ade0306c', 'Solo Leveling', ['Na Honjaman Level Up'], {
    source: 'mangadex',
    externalLinks: { anilistId: '105398' },
  });
  const mkSolo = makeManga('solo-leveling.21708', 'Solo Leveling', [], {
    source: 'mangakatana',
    latestChapter: { id: 'c200', num: '200', title: 'Chapter 200' },
    chapterCount: 200,
  });
  const merged = rankAndMergeMultiSourceCatalog({
    query: 'Solo Leveling',
    katanaItems: [mkSolo],
    mangadexItems: [mdSolo],
    comickItems: [ckSolo],
    batoItems: [],
  });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].slug, 'solo-leveling.21708');
  assert.equal(merged[0].source, 'mangakatana');
});

test('rankAndMergeMultiSourceCatalog keeps MangaDex when it genuinely has substantially more chapters', () => {
  const mdRare = makeManga('md-rare-uuid', 'Rare Series', [], {
    source: 'mangadex',
    latestChapter: { id: 'c120', num: '120', title: 'Chapter 120' },
    chapterCount: 120,
  });
  const mkRare = makeManga('rare-series.1', 'Rare Series', [], {
    source: 'mangakatana',
    latestChapter: { id: 'c10', num: '10', title: 'Chapter 10' },
    chapterCount: 10,
  });
  const merged = rankAndMergeMultiSourceCatalog({
    query: 'Rare Series',
    katanaItems: [mkRare],
    mangadexItems: [mdRare],
    comickItems: [],
    batoItems: [],
  });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].slug, 'md-rare-uuid');
  assert.equal(merged[0].source, 'mangadex');
  assert.equal(merged[0].latestChapter?.num, '120');
});

test('fetchKatanaCatalog preserves exact-match MangaKatana search redirects to series detail pages', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    text: async () => `
      <html>
        <head><link rel="canonical" href="https://mangakatana.com/manga/martial-peak.20405" /></head>
        <body>
          <div data-id="20405"></div>
          <h1 class="heading">Martial Peak</h1>
          <div class="d-cell-small value status completed">completed</div>
          <div class="d-cell-small label">Genres:</div>
          <div><a href="https://mangakatana.com/genre/manhua">Manhua</a></div>
          <table>
            <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/martial-peak.20405/c3846">Chapter 3846 [END]</a></div></td><td><div class="update_time">Sep-05-2025</div></td></tr>
            <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/martial-peak.20405/c1">Chapter 1</a></div></td><td><div class="update_time">Jan-01-2019</div></td></tr>
          </table>
        </body>
      </html>`,
  }));
  const res = await fetchKatanaCatalog({ mode: 'search', query: 'Martial Peak', force: true });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].slug, 'martial-peak.20405');
  assert.equal(res.items[0].source, 'mangakatana');
  assert.equal(res.items[0].title, 'Martial Peak');
  assert.equal(res.items[0].latestChapter?.num, '3846');
  assert.equal(res.items[0].chapterCount, 3846);
  assert.equal(res.items[0].chapters.length, 2);
});

test('fetchKatanaCatalog ignores the First Chapter (fc) link when setting latestChapter and chapterCount', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    text: async () => `
      <html><body>
        Search results
        <div class="item">
          <div class="media"><a href="https://mangakatana.com/manga/one-piece.49"><img src="https://i1.mangakatana.com/token/op/cover.jpg"></a><div class="status ongoing">Ongoing</div></div>
          <div class="text">
            <h3 class="title"><a href="https://mangakatana.com/manga/one-piece.49">One Piece</a><span> - Update chapter 1202</span></h3>
            <div class="date">Dec-18-2026</div>
            <a href="https://mangakatana.com/manga/one-piece.49/fc">First Chapter</a>
            <div class="chapters">
              <div class="uk-grid"><div class="uk-width-8-10"><div class="chapter"><a href="https://mangakatana.com/manga/one-piece.49/c1202">Chapter 1202: I Want to Live</a></div></div><div class="uk-width-2-10"><div class="update_time">Dec-18-2026</div></div></div>
              <div class="uk-grid"><div class="uk-width-8-10"><div class="chapter"><a href="https://mangakatana.com/manga/one-piece.49/c1201">Chapter 1201: Shuri</a></div></div><div class="uk-width-2-10"><div class="update_time">Dec-05-2026</div></div></div>
            </div>
          </div>
        </div>
        <div class="widget-title">End</div>
      </body></html>`,
  }));
  const res = await fetchKatanaCatalog({ mode: 'search', query: 'One Piece', force: true });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].latestChapter?.id, 'c1202');
  assert.equal(res.items[0].latestChapter?.num, '1202');
  assert.equal(res.items[0].chapterCount, 1202);
});

test('rankAndMergeMultiSourceCatalog deduplicates romaji MangaDex titles against English MangaKatana titles via altNames', () => {
  const mdOrv = makeManga('md-9a414441', 'Jeonjijeok Dokja Sijeom', ["Omniscient Reader's Viewpoint", 'ORV'], {
    source: 'mangadex',
    latestChapter: { id: 'c262', num: '262', title: 'Chapter 262' },
    chapterCount: 262,
  });
  const mkOrv = makeManga('omniscient-readers-viewpoint.24674', "Omniscient Reader's Viewpoint", [], {
    source: 'mangakatana',
    latestChapter: { id: 'c321', num: '321', title: 'Chapter 321' },
    chapterCount: 321,
  });
  const mdMartial = makeManga('md-b1461071', 'Wǔ Liàn Diānfēng', ['Martial Peak'], {
    source: 'mangadex',
  });
  const mkMartial = makeManga('martial-peak.20405', 'Martial Peak', [], {
    source: 'mangakatana',
    latestChapter: { id: 'c3846', num: '3846', title: 'Chapter 3846' },
    chapterCount: 3846,
  });

  const mergedOrv = rankAndMergeMultiSourceCatalog({
    query: 'Omniscient Reader',
    katanaItems: [mkOrv],
    mangadexItems: [mdOrv],
    comickItems: [],
    batoItems: [],
  });
  assert.equal(mergedOrv.length, 1);
  assert.equal(mergedOrv[0].slug, 'omniscient-readers-viewpoint.24674');
  assert.equal(mergedOrv[0].source, 'mangakatana');

  const mergedMartial = rankAndMergeMultiSourceCatalog({
    query: 'Martial Peak',
    katanaItems: [mkMartial],
    mangadexItems: [mdMartial],
    comickItems: [],
    batoItems: [],
  });
  assert.equal(mergedMartial.length, 1);
  assert.equal(mergedMartial[0].slug, 'martial-peak.20405');
  assert.equal(mergedMartial[0].source, 'mangakatana');
});

test('rankAndMergeMultiSourceCatalog merges hits that share any creator across authors and artists regardless of order', () => {
  const mdOrv = makeManga('md-9a414441', "Omniscient Reader's Viewpoint", ['Jeonjijeok Dokja Sijeom'], {
    source: 'mangadex',
    authors: ['singNsong', 'UMI'],
    artists: ['Sleepy-C'],
    latestChapter: { id: 'c262', num: '262', title: 'Chapter 262' },
    chapterCount: 262,
  });
  const mkOrv = makeManga('omniscient-readers-viewpoint.24674', "Omniscient Reader's Viewpoint", [], {
    source: 'mangakatana',
    authors: ['Sleepy-C (REDICE STUDIO)', 'Sing N Song (싱숑)'],
    latestChapter: { id: 'c321', num: '321', title: 'Chapter 321' },
    chapterCount: 321,
  });
  const merged = rankAndMergeMultiSourceCatalog({
    query: "Omniscient Reader's Viewpoint",
    katanaItems: [mkOrv],
    mangadexItems: [mdOrv],
    comickItems: [],
    batoItems: [],
  });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].slug, 'omniscient-readers-viewpoint.24674');
  assert.equal(merged[0].source, 'mangakatana');

  // Short 2-char creator names (e.g. "Li") must not substring-match unrelated creators (e.g. "Alice").
  const aLi = makeManga('md-short-a', 'Same Title', [], { source: 'mangadex', authors: ['Li'] });
  const bAlice = makeManga('same-title.1', 'Same Title', [], { source: 'mangakatana', authors: ['Alice'] });
  const separate = rankAndMergeMultiSourceCatalog({
    query: 'Same Title',
    katanaItems: [bAlice],
    mangadexItems: [aLi],
    comickItems: [],
    batoItems: [],
  });
  assert.equal(separate.length, 2);
});
