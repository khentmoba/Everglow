import assert from 'node:assert/strict';
import test from 'node:test';
import { findMechanicalViolations, functionsVersionMatches, hasStreamLimit } from './run_checks.mjs';

test('functions APP_VERSION must carry the app version', () => {
  assert.equal(functionsVersionMatches("const APP_VERSION = '6.3.0+1';", '6.3.0'), true);
  assert.equal(functionsVersionMatches("const APP_VERSION = '6.2.9+1';", '6.3.0'), false);
  assert.equal(functionsVersionMatches('const OTHER = 1;', '6.3.0'), false);
});

test('stream limit check accepts plain, aliased, and limitToLast calls', () => {
  assert.equal(hasStreamLimit('query(col, orderBy("t"), limit(50))'), true);
  assert.equal(hasStreamLimit("import { limit as fbLimit } from 'firebase/firestore';\nquery(col, fbLimit(50))"), true);
  assert.equal(hasStreamLimit('query(col, limitToLast(20))'), true);
  assert.equal(hasStreamLimit('query(col, orderBy("t"))'), false);
});

test('mechanical guards flag banned rules, proxy, React, and Playwright patterns', () => {
  assert.equal(findMechanicalViolations({ rules: 'allow create: if request.resource.data.size() < 200;' }).length, 1);
  assert.equal(
    findMechanicalViolations({
      mediaProxyFiles: [{ path: 'functions/media_proxy_x.js', content: "res.set('Access-Control-Allow-Origin', '*'); fetch(u);" }],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      mediaProxyFiles: [{ path: 'functions/media_proxy_gallery.js', content: '// ci:raw-fetch-allow\nfetch(u);' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/a.ts', content: "parent.postMessage('hi', '*'); AbortSignal.any([a, b]);" }],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        { path: 'react/src/a.tsx', content: "style={{ outline: 'none' }}" },
        { path: 'react/src/b.tsx', content: "style={{ outline: 'none' }}" },
      ],
      outlineNoneMax: 1,
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      testToolFiles: [{ path: 'react/tools/a.test.mjs', content: 'await page.waitForFunction(() => true, { timeout: 5000 });' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      testToolFiles: [{ path: 'react/tools/a.test.mjs', content: 'await page.waitForFunction(() => true, null, { timeout: 5000 });' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/a.js', content: 'await auth().verifyIdToken(token);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/a.js', content: 'await auth().verifyIdToken(token, false);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/a.js', content: 'await auth().verifyIdToken(token, true);' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/private_route.js', content: 'const u = await requireAuth(req, res); res.json({ ok: true });' }],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        {
          path: 'functions/private_route.js',
          content: "res.set('Cache-Control', 'private, no-store');\nres.set('Vary', 'Origin, Authorization');\nconst u = await requireAuth(req, res);",
        },
      ],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        {
          path: 'functions/multi_route.js',
          content:
            "res.set('Cache-Control', 'private, no-store');\nres.set('Vary', 'Origin, Authorization');\nconst a = await requireAuth(req, res);\n" +
            "async function second(req, res) {\n  const b = await requireAuth(req, res);\n}",
        },
      ],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/public_route.js', content: 'const u = await requireAuth(req, res); // ci:public-cache-ok' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        { path: 'react/src/features/books/booksService.ts', content: "import { authService } from '../../core/services/auth';" },
      ],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        { path: 'react/src/features/books/BooksPage.tsx', content: "import { useAuth } from '../../core/services/auth';" },
      ],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        { path: 'react/src/features/cinema/tmdb.ts', content: "fetch('https://api.themoviedb.org/3/trending/all/week');" },
        { path: 'react/src/features/books/booksService.ts', content: "fetch('https://openlibrary.org/search.json?q=a');" },
      ],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        { path: 'react/src/features/books/booksService.ts', content: "const cover = 'https://covers.openlibrary.org/b/id/1-M.jpg';" },
      ],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/x.ts', content: 'const detailCache = new Map<string, string>();' }],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/x.ts', content: 'const detailCache = new Map<string, string>();\nsetBoundedCache(detailCache, k, v, 50);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/x.ts', content: 'const detailCache = new Map<string, string>();\nsetBoundedCache(detailCache, k, v, 50);\nclearOnLogout(detailCache);' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/x.ts', content: 'const detailCache = new Map<string, string>();\nsetBoundedCache(detailCache, k, v, 50); // ci:logout-safe-cache' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      cinemaAnimeJs: 'const CINEMA_BUDGET_MS = 20_000;\nconst CINEMA_PICK_BUDGET_MS = 9_500;',
      cinemaPlayerTsx: 'const LOAD_TIMEOUT = 15_000;',
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      cinemaAnimeJs: 'const CINEMA_BUDGET_MS = 14500;\nconst CINEMA_PICK_BUDGET_MS = 14500;',
      cinemaPlayerTsx: 'const LOAD_TIMEOUT_MS = 15000;',
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      cinemaAnimeJs: 'const CINEMA_BUDGET_MS = 14500;\nconst CINEMA_PICK_BUDGET_MS = 14500;',
      cinemaPlayerTsx: 'const LOAD_TIMEOUT = 20000;',
    }).length,
    0,
  );
  // Budget within 5s of the load timer still fails: the margin must leave
  // room for the player HTML to arrive and signal ready after the resolve.
  assert.equal(
    findMechanicalViolations({
      cinemaAnimeJs: 'const CINEMA_BUDGET_MS = 14500;\nconst CINEMA_PICK_BUDGET_MS = 14500;',
      cinemaPlayerTsx: 'const LOAD_TIMEOUT = 16000;',
    }).length,
    2,
  );
});

test('stream limit ignores comments and non-Firestore Limiter names', () => {
  assert.equal(hasStreamLimit('// TODO use limit(50) later\nquery(col, orderBy("t"))'), false);
  assert.equal(hasStreamLimit('query(col, myPaginationLimit(10))'), false);
  assert.equal(hasStreamLimit("import { limit as fbLimit } from 'firebase/firestore';\nquery(col, fbLimit(50))"), true);
});

test('waivers cover nearby calls only, not the whole file', () => {
  const far = Array(10).fill('// filler').join('\n');
  assert.equal(
    findMechanicalViolations({
      mediaProxyFiles: [{ path: 'functions/media_proxy_x.js', content: `// ci:raw-fetch-allow\nfetch(a);\n${far}\nfetch(b);` }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/a.js', content: `// ci:skip-revocation-check\nawait auth().verifyIdToken(a);\n${far}\nawait auth().verifyIdToken(b);` }],
    }).length,
    1,
  );
});

test('cinema guard fails when a guarded file is missing instead of skipping', () => {
  const errors = findMechanicalViolations({ cinemaAnimeJs: 'const CINEMA_BUDGET_MS = 999999;', cinemaPlayerTsx: '' });
  assert.ok(errors.some((e) => e.includes('missing or empty')), errors.join('\n'));
});

test('guards catch split hosts, variable postMessage targets, and exported caches', () => {
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/cinema/tmdb.ts', content: "fetch('https://api.themoviedb' + '.org/3/x');" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/a.ts', content: "const TARGET = '*'; parent.postMessage('hi', TARGET);" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/a.ts', content: "const TARGET = '*'; parent.postMessage('hi', '*');" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/x.ts', content: 'export const detailCache = new Map<string, string>();' }],
    }).length,
    2,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/hls_player.js', content: "window.parent.postMessage(data, '*');" }],
    }).length,
    1,
  );
});

test('audit guards flag resurrecting bookmarks, client reader timestamps, blocking migration, logged token bodies, and missing logout clear', () => {
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/BookReaderPage.tsx', content: 'if (synced.bookmarks.length) replaceBookmarks(k, synced.bookmarks);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/BookReaderPage.tsx', content: 'replaceBookmarks(k, synced.bookmarks);' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/booksService.ts', content: 'setDoc(ref, { updatedAt: Date.now() });' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/booksService.ts', content: 'setDoc(ref, { updatedAt: fs.serverTimestamp() });' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/cinema/tmdbService.ts', content: 'await migrateWatchListOwnership().catch(() => 0);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/cinema/tmdbService.ts', content: 'void migrateWatchListOwnership().catch(() => 0);' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/spotify.js', content: "console.warn('[spotifyRefresh]', r.status, text);" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/spotify.js', content: "if (!res.ok) { console.warn('[spotify] token error', res.status, await res.text()); }" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [{ path: 'functions/spotify.js', content: "console.warn('[spotifyRefresh]', r.status);" }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/core/services/auth.ts', content: 'async logout() {}' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/core/services/auth.ts', content: "const prefixes = ['reader_progress::', 'reader_bookmarks::'];" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        {
          path: 'react/src/core/services/auth.ts',
          content:
            "const prefixes = ['reader_progress::', 'reader_bookmarks::', 'reader_highlights::', 'katana_reader_resume_v1_', 'katana_reader_page_bm_v1_', 'katana_reader_series_v3_', 'katana_reader_aspects_v1_', 'katana_reader_ch_filter_v1_']; Prefs.remove('recent_book_searches'); Prefs.remove('katana_reader_settings_v3'); Prefs.remove('reader_settings'); Prefs.remove('katana_reader_hint_seen_v1'); localStorage.removeItem('everglow_katana_recent_searches_v1');",
        },
      ],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/books/BookReaderPage.tsx', content: 'if (synced.highlights.length > 0) replaceHighlights(k, synced.highlights);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/features/manga/katanaService.ts', content: 'setDoc(ref, { updatedAt: Date.now() });' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        { path: 'functions/spotify.js', content: "console.warn('[spotifyExchange]',\n  r.status,\n  text);" },
      ],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        { path: 'functions/spotify.js', content: "console.warn('[spotifyRefresh]', r.status, bodyText);" },
      ],
    }).length,
    1,
  );
});
