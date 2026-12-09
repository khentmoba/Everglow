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
