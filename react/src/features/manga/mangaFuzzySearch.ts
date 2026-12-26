/**
 * Typo-tolerant, multilingual title matching for Manga Celestia search.
 * Pure helpers (no catalog state): normalization with diacritic + romaji
 * folding, token similarity (Damerau-Levenshtein + subsequence + phonetic
 * skeleton), and a best-across-alt-names fuzzy title score. Split out of
 * mangaSearchAndTrust.ts to keep that file under the repo lint line budget;
 * re-exported from there so existing imports keep working.
 */
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';

const COMBINING_MARKS_RE = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g;

// Search runs these helpers over every cached title on every keystroke, so
// the same strings and token pairs repeat hundreds of times. Bounded caches
// keep the pure results without retaining unbounded catalog text.
const NORMALIZE_CACHE_MAX = 4096;
const TOKENIZE_CACHE_MAX = 4096;
const SKELETON_CACHE_MAX = 4096;
const CHARS_CACHE_MAX = 4096;
const MASK_CACHE_MAX = 4096;
const PAIR_CACHE_MAX = 8192;
const normalizeCache = new Map<string, string>();
const tokenizeCache = new Map<string, string[]>();
const skeletonCache = new Map<string, string>();
const charsCache = new Map<string, string[]>();
const maskCache = new Map<string, number>();
const pairCache = new Map<string, number>();
clearOnLogout(normalizeCache, tokenizeCache, skeletonCache, charsCache, maskCache, pairCache);

/** NFKD + combining-mark strip (so `Pokémon` -> `pokemon`), recomposed and lowercased. */
function stripDiacritics(raw: string): string {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(COMBINING_MARKS_RE, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/ß/g, 'ss')
    .replace(/ø/g, 'o')
    .replace(/ł/g, 'l')
    .replace(/đ/g, 'd')
    .replace(/ð/g, 'd')
    .replace(/þ/g, 'th')
    .replace(/ı/g, 'i');
}

/** Long-vowel and palatal romaji variants folded to one spelling (latin tokens only). */
function foldRomajiToken(token: string): string {
  if (!/^[a-z0-9]+$/.test(token)) return token;
  return token
    .replace(/ou/g, 'o')
    .replace(/oo/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/ei/g, 'e')
    .replace(/ee/g, 'e')
    .replace(/sya/g, 'sha')
    .replace(/syu/g, 'shu')
    .replace(/syo/g, 'sho')
    .replace(/tya/g, 'cha')
    .replace(/tyu/g, 'chu')
    .replace(/tyo/g, 'cho')
    .replace(/zya/g, 'ja')
    .replace(/zyu/g, 'ju')
    .replace(/zyo/g, 'jo')
    .replace(/dya/g, 'ja')
    .replace(/dyu/g, 'ju')
    .replace(/dyo/g, 'jo');
}

/**
 * Search-text normalization: NFKD, diacritics stripped, lowercased, common romaji variants
 * folded (`Toukyou`/`Tōkyō` -> `tokyo`), punctuation/space collapsed to single spaces.
 * CJK (kanji/kana/Hangul) characters are preserved. `normalizeSearchText('Pokémon') === 'pokemon'`.
 */
export function normalizeSearchText(s: string): string {
  if (!s) return '';
  const cached = normalizeCache.get(s);
  if (cached !== undefined) return cached;
  const collapsed = stripDiacritics(s)
    .replace(/[^a-z0-9\u3040-\u30ff\u31f0-\u31ff\u4e00-\u9fff\uac00-\ud7af]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  const result = collapsed ? collapsed.split(' ').map(foldRomajiToken).join(' ') : '';
  setBoundedCache(normalizeCache, s, result, NORMALIZE_CACHE_MAX);
  return result;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function charsOf(s: string): string[] {
  const cached = charsCache.get(s);
  if (cached !== undefined) return cached;
  const chars = Array.from(s);
  setBoundedCache(charsCache, s, chars, CHARS_CACHE_MAX);
  return chars;
}

function letterMaskOf(s: string): number {
  const cached = maskCache.get(s);
  if (cached !== undefined) return cached;
  let mask = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 97 && code <= 122) mask |= 1 << (code - 97);
    else if (code >= 48 && code <= 57) mask |= 1 << (26 + code - 48);
    else if (code > 127) mask |= 1 << 31;
  }
  setBoundedCache(maskCache, s, mask, MASK_CACHE_MAX);
  return mask;
}

/** Substitution cost: non-initial vowel<->vowel swaps cost 0.5 (the `sulu`~`solo` typo class). */
function substitutionCost(a: string, b: string, i: number, j: number): number {
  if (a === b) return 0;
  if (i > 0 && j > 0 && 'aeiou'.includes(a) && 'aeiou'.includes(b)) return 0.5;
  return 1;
}

/** Optimal-string-alignment Damerau-Levenshtein distance over Unicode code points. */
function damerauLevenshtein(a: string, b: string): number {
  const aChars = charsOf(a);
  const bChars = charsOf(b);
  const aLen = aChars.length;
  const bLen = bChars.length;
  if (aLen === 0) return bLen;
  if (bLen === 0) return aLen;
  let prevPrev: Float64Array | null = null;
  let prev = new Float64Array(bLen + 1);
  for (let j = 0; j <= bLen; j++) prev[j] = j;
  for (let i = 1; i <= aLen; i++) {
    const cur = new Float64Array(bLen + 1);
    cur[0] = i;
    for (let j = 1; j <= bLen; j++) {
      const cost = substitutionCost(aChars[i - 1], bChars[j - 1], i - 1, j - 1);
      let best = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (
        i > 1 &&
        j > 1 &&
        aChars[i - 1] === bChars[j - 2] &&
        aChars[i - 2] === bChars[j - 1]
      ) {
        best = Math.min(best, prevPrev![j - 2] + 1);
      }
      cur[j] = best;
    }
    prevPrev = prev;
    prev = cur;
  }
  return prev[bLen];
}

function ratioFromDistance(distance: number, lenA: number, lenB: number): number {
  const denom = (lenA + lenB) / 2;
  if (denom <= 0) return 1;
  return clamp01(1 - distance / denom);
}

function longestCommonSubsequenceLength(a: string, b: string): number {
  const aChars = charsOf(a);
  const bChars = charsOf(b);
  let prev = new Uint16Array(bChars.length + 1);
  for (let i = 1; i <= aChars.length; i++) {
    const cur = new Uint16Array(bChars.length + 1);
    for (let j = 1; j <= bChars.length; j++) {
      cur[j] =
        aChars[i - 1] === bChars[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[bChars.length];
}

function commonPrefixLength(a: string, b: string): number {
  const aChars = charsOf(a);
  const bChars = charsOf(b);
  let n = 0;
  while (n < aChars.length && n < bChars.length && aChars[n] === bChars[n]) n += 1;
  return n;
}

/**
 * Phonetic-ish skeleton: romaji Kunrei->Hepburn and English digraph/consonant-class folds,
 * subsequent vowels collapsed to a `V` placeholder (position/count kept, quality dropped),
 * doubled consonants collapsed. So `sulu`/`solo` -> `sVlV`, `pice` -> `pVkV` vs
 * `piece` -> `pVVkV`, and `levelling`/`leveling` -> identical skeletons.
 * Non-latin tokens (CJK) keep themselves; their similarity is distance-based.
 */
function phoneticSkeleton(normalized: string): string {
  const cached = skeletonCache.get(normalized);
  if (cached !== undefined) return cached;
  const token = normalized.replace(/\s+/g, '');
  if (!token) return '';
  if (!/^[a-z0-9]+$/.test(token)) {
    setBoundedCache(skeletonCache, normalized, token, SKELETON_CACHE_MAX);
    return token;
  }
  let s = token
    .replace(/tchi/g, 'chi')
    .replace(/sya/g, 'sha')
    .replace(/syu/g, 'shu')
    .replace(/syo/g, 'sho')
    .replace(/tya/g, 'cha')
    .replace(/tyu/g, 'chu')
    .replace(/tyo/g, 'cho')
    .replace(/zya/g, 'ja')
    .replace(/zyu/g, 'ju')
    .replace(/zyo/g, 'jo')
    .replace(/dya/g, 'ja')
    .replace(/dyu/g, 'ju')
    .replace(/dyo/g, 'jo')
    .replace(/si/g, 'shi')
    .replace(/ti/g, 'chi')
    .replace(/tu/g, 'tsu')
    .replace(/hu/g, 'fu')
    .replace(/zi/g, 'ji')
    .replace(/di/g, 'ji')
    .replace(/du/g, 'ju')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/x/g, 'ks')
    .replace(/ch/g, 'c')
    .replace(/sh/g, 's')
    .replace(/zh/g, 's')
    .replace(/z/g, 's')
    .replace(/v/g, 'f')
    .replace(/j/g, 'y')
    .replace(/q/g, 'k')
    .replace(/c/g, 'k');
  let out = '';
  const chars = charsOf(s);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const mapped = i > 0 && 'aeiou'.includes(ch) ? 'V' : ch;
    if (mapped !== 'V' && out.endsWith(mapped)) continue;
    out += mapped;
  }
  setBoundedCache(skeletonCache, normalized, out, SKELETON_CACHE_MAX);
  return out;
}

/** `tokenSimilarity` for tokens that are already normalized (skips re-normalizing). */
function tokenSimilarityNormalized(na: string, nb: string): number {
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const pairKey = na < nb ? `${na}\u0000${nb}` : `${nb}\u0000${na}`;
  const cached = pairCache.get(pairKey);
  if (cached !== undefined) return cached;
  const aLen = charsOf(na).length;
  const bLen = charsOf(nb).length;
  const dlRatio = ratioFromDistance(damerauLevenshtein(na, nb), aLen, bLen);
  const maxLen = Math.max(aLen, bLen);
  const subseqPrefix = Math.max(
    longestCommonSubsequenceLength(na, nb) / maxLen,
    commonPrefixLength(na, nb) / maxLen,
  );
  const aSkel = phoneticSkeleton(na);
  const bSkel = phoneticSkeleton(nb);
  let skeletonSim: number;
  if (!aSkel || !bSkel) {
    skeletonSim = 0;
  } else if (!/^[a-z0-9\s]+$/.test(na) || !/^[a-z0-9\s]+$/.test(nb)) {
    skeletonSim = dlRatio;
  } else if (aSkel === bSkel) {
    skeletonSim = charsOf(aSkel).length <= 1 ? 0.55 : 1;
  } else {
    skeletonSim = ratioFromDistance(
      damerauLevenshtein(aSkel, bSkel),
      charsOf(aSkel).length,
      charsOf(bSkel).length,
    );
  }
  let score = 0.45 * dlRatio + 0.25 * subseqPrefix + 0.3 * skeletonSim;
  const minLen = Math.min(aLen, bLen);
  if (minLen <= 2) score = Math.min(score, 0.49);
  else if (minLen === 3) score = Math.min(score, 0.92);
  const result = clamp01(score);
  setBoundedCache(pairCache, pairKey, result, PAIR_CACHE_MAX);
  return result;
}

/**
 * Typo-tolerant token similarity in [0, 1]: blend of Damerau-Levenshtein ratio (0.45),
 * subsequence/prefix score (0.25), and phonetic-skeleton similarity (0.30).
 * Inputs are run through `normalizeSearchText` first, so diacritic/romaji variants of the
 * same token score 1. Non-initial vowel<->vowel swaps cost half an edit (the `sulu`~`solo`
 * typo class). Tokens of <=2 chars never score above 0.49 unless identical.
 */
export function tokenSimilarity(a: string, b: string): number {
  const na = normalizeSearchText(a);
  const nb = normalizeSearchText(b);
  return tokenSimilarityNormalized(na, nb);
}

function tokenizeForFuzzySearch(raw: string): string[] {
  const cached = tokenizeCache.get(raw);
  if (cached !== undefined) return cached;
  const normalized = normalizeSearchText(raw);
  if (!normalized) {
    setBoundedCache(tokenizeCache, raw, [], TOKENIZE_CACHE_MAX);
    return [];
  }
  const tokens = normalized.split(' ').filter(Boolean);
  const meaningful = tokens.filter((t) => t !== 'the' && t !== 'a' && t !== 'an');
  const result = meaningful.length > 0 ? meaningful : tokens;
  setBoundedCache(tokenizeCache, raw, result, TOKENIZE_CACHE_MAX);
  return result;
}

/** Per-token acceptance bar: exact for <=2 chars, strong for 3, standard otherwise. */
function fuzzyTokenAcceptThreshold(minLen: number): number {
  if (minLen <= 2) return 0.99;
  if (minLen === 3) return 0.78;
  return 0.55;
}

function fuzzyCandidateScore(qTokens: string[], cTokens: string[]): number {
  if (qTokens.length === 0 || cTokens.length === 0) return 0;
  // Exact token matches always score 1 (the highest possible), so the greedy
  // assignment takes them first; matching them up front avoids all DP work.
  const cUsed = new Array<boolean>(cTokens.length).fill(false);
  let matched = 0;
  const qRemaining: string[] = [];
  for (const qt of qTokens) {
    let found = -1;
    for (let ci = 0; ci < cTokens.length; ci++) {
      if (!cUsed[ci] && cTokens[ci] === qt) {
        found = ci;
        break;
      }
    }
    if (found >= 0) {
      cUsed[found] = true;
      matched += 1;
    } else {
      qRemaining.push(qt);
    }
  }
  if (qRemaining.length === 0) {
    return clamp01(0.8 * (matched / qTokens.length) + 0.2 * (matched / cTokens.length));
  }
  const cRemaining: string[] = [];
  for (let ci = 0; ci < cTokens.length; ci++) if (!cUsed[ci]) cRemaining.push(cTokens[ci]);

  const pairs: Array<{ q: number; c: number; sim: number; lenDiff: number }> = [];
  for (let qi = 0; qi < qRemaining.length; qi++) {
    const qLen = charsOf(qRemaining[qi]).length;
    for (let ci = 0; ci < cRemaining.length; ci++) {
      const cLen = charsOf(cRemaining[ci]).length;
      const minLen = Math.min(qLen, cLen);
      const threshold = fuzzyTokenAcceptThreshold(minLen);
      // <=2-char tokens only pass when identical (already handled above).
      if (minLen <= 2) continue;
      const lenDiff = Math.abs(qLen - cLen);
      // Upper bound: DL ratio <= 1 - lenDiff/avg, other terms <= 1.
      if (1 - (0.45 * lenDiff) / ((qLen + cLen) / 2) < threshold) continue;
      // Zero shared letters caps the score at 0.525 (vowel swaps + skeleton), below every bar.
      if ((letterMaskOf(qRemaining[qi]) & letterMaskOf(cRemaining[ci])) === 0) continue;
      pairs.push({
        q: qi,
        c: ci,
        sim: tokenSimilarityNormalized(qRemaining[qi], cRemaining[ci]),
        lenDiff,
      });
    }
  }
  pairs.sort((x, y) => y.sim - x.sim || x.lenDiff - y.lenDiff || x.q - y.q || x.c - y.c);
  const usedQ = new Array<boolean>(qRemaining.length).fill(false);
  const usedC = new Array<boolean>(cRemaining.length).fill(false);
  for (const pair of pairs) {
    if (usedQ[pair.q] || usedC[pair.c]) continue;
    if (pair.sim < fuzzyTokenAcceptThreshold(Math.min(charsOf(qRemaining[pair.q]).length, charsOf(cRemaining[pair.c]).length))) continue;
    usedQ[pair.q] = true;
    usedC[pair.c] = true;
    matched += pair.sim;
  }
  const recall = matched / qTokens.length;
  const precision = matched / cTokens.length;
  // Recall-heavy: what the user typed matters most; extra candidate tokens penalize lightly.
  return clamp01(0.8 * recall + 0.2 * precision);
}

/**
 * Best fuzzy title score in [0, 1] across `title` + `altNames`, token-level and order-free
 * (greedy best assignment, so `Leveling Solo` scores like `Solo Leveling`).
 * Exact normalized / token-set matches score 1. Partial fuzzy matches on queries shorter
 * than 4 chars are scaled down — short queries need stronger evidence.
 * Bounded: at most the title + 12 alt names, 12 query tokens, 16 tokens per candidate.
 */
export function fuzzyTitleScore(
  query: string,
  title: string,
  altNames: readonly string[] = [],
): number {
  const qTokens = tokenizeForFuzzySearch(query).slice(0, 12);
  if (qTokens.length === 0) return 0;
  const candidates = [title, ...(altNames ?? [])]
    .filter((c) => typeof c === 'string' && c.trim().length > 0)
    .slice(0, 13);
  let best = 0;
  for (const candidate of candidates) {
    const cTokens = tokenizeForFuzzySearch(candidate).slice(0, 16);
    const score = fuzzyCandidateScore(qTokens, cTokens);
    if (score > best) best = score;
    if (best >= 1) return 1;
  }
  const queryChars = qTokens.reduce((n, t) => n + charsOf(t).length, 0);
  if (queryChars < 4 && best < 1) best *= 0.75;
  return clamp01(best);
}

export function tokenizeQuery(raw: string): string[] {
  return raw
    .toLowerCase()
    .split(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}
