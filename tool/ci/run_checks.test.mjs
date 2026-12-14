import assert from 'node:assert/strict';
import test from 'node:test';
import { blankStringContents, bundleBudgetViolations, findMechanicalViolations, findUnboundedGetDocs, findUnboundedStreamsInFiles, functionsVersionMatches, hasStreamLimit } from './run_checks.mjs';

test('blankStringContents blanks string bodies but keeps code and interpolations', () => {
  const src = "const a = 'hello world'; const b = \"fetch(x)\"; const c = `plain fetch( here ${fetch(u)} end`; fetch(real);";
  const out = blankStringContents(src);
  assert.equal(out.includes('hello'), false, 'single-quoted body blanked');
  assert.equal(out.includes('fetch(x)'), false, 'double-quoted body blanked');
  assert.equal(out.includes('plain fetch('), false, 'template literal part blanked');
  assert.equal(out.includes('fetch(u)'), true, 'interpolation code kept');
  assert.equal(out.includes('fetch(real)'), true, 'real call kept');
  assert.equal(out.length, src.length, 'length preserved');
  assert.equal(blankStringContents('const s = "a\\"b fetch(" ; fetch(after)').includes('fetch(after)'), true, 'escaped quote does not end the string');
  // D1: object literals inside ${} must not close the interpolation early;
  // a nested template inside an object arg must not desync the rest of the file.
  assert.equal(blankStringContents('const u = `${f({a:1})} ${fetch(v)}`; fetch(after)').includes('fetch(after)'), true, 'object arg inside interpolation does not desync');
  assert.equal(blankStringContents('const b = 1; const u = `${f({p: `${q}tail`})} ${fetch(v)}`; fetch(after)').includes('fetch(after)'), true, 'nested template inside object arg does not desync');
  assert.equal(blankStringContents('const u = `${base}?${new URLSearchParams({ base, path: `${p}${q}` }).toString()}`; fetch(after)').includes('fetch(after)'), true, 'catalogProxy URL pattern does not desync');
  assert.equal(blankStringContents('const u = `${f({a:1})} fetch(`; fetch(after)').includes('fetch(`'), false, 'string after object interpolation still blanked');
  assert.equal(blankStringContents('const u = `${f({a: {b: 2})}x`} ${fetch(v)}`; fetch(after)').includes('fetch(after)'), true, 'nested object depth tracked');
});

test('functions APP_VERSION must carry the app version', () => {
  assert.equal(functionsVersionMatches("const APP_VERSION = '6.3.0+1';", '6.3.0'), true);
  assert.equal(functionsVersionMatches("const APP_VERSION = '6.2.9+1';", '6.3.0'), false);
  assert.equal(functionsVersionMatches('const OTHER = 1;', '6.3.0'), false);
});

test('bundle budget flags oversized chunks and entry totals, allows small builds', () => {
  assert.deepEqual(bundleBudgetViolations([{ name: 'index-x.js', bytes: 100 * 1024 }]), []);
  assert.equal(bundleBudgetViolations([{ name: 'MangaPage-a.js', bytes: 700 * 1024 }]).length, 1);
  const fatEntry = [
    { name: 'index-a.js', bytes: 400 * 1024 },
    { name: 'react-vendor-a.js', bytes: 400 * 1024 },
    { name: 'firebase-core-a.js', bytes: 300 * 1024 },
    { name: 'firebase-firestore-a.js', bytes: 200 * 1024 },
  ];
  assert.equal(bundleBudgetViolations(fatEntry).length, 1, 'entry total over budget must flag once');
  const okEntry = [
    { name: 'index-a.js', bytes: 200 * 1024 },
    { name: 'react-vendor-a.js', bytes: 200 * 1024 },
    { name: 'firebase-core-a.js', bytes: 100 * 1024 },
  ];
  assert.deepEqual(bundleBudgetViolations(okEntry), []);
});

test('stream limit check accepts plain, aliased, and limitToLast calls', () => {
  assert.equal(hasStreamLimit('query(col, orderBy("t"), limit(50))'), true);
  assert.equal(hasStreamLimit("import { limit as fbLimit } from 'firebase/firestore';\nquery(col, fbLimit(50))"), true);
  assert.equal(hasStreamLimit('query(col, limitToLast(20))'), true);
  assert.equal(hasStreamLimit('query(col, orderBy("t"))'), false);
});

test('unbounded getDocs guard flags collection-wide one-off reads only', () => {
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collection(db, 'x')));"), [1]);
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collection(db, 'x'), limit(50)));"), []);
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); await getDocs(q);"), []);
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x')); await getDocs(q);"), [1]);
  // startAfter WITHOUT limit reads the whole tail — must flag.
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collection(db, 'x'), startAfter(cursor)));"), [1]);
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collection(db, 'x'), startAfter(cursor), limit(250)));"), []);
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collectionGroup(db, 'x')));"), [1]);
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(doc(db, 'x', 'y')));"), [1]);
  // 'in' without a slice cap must flag; with .slice(0, N) it passes.
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collection(db, 'x'), where(documentId(), 'in', ids)));"), [1]);
  assert.deepEqual(findUnboundedGetDocs("await getDocs(query(collection(db, 'x'), where(documentId(), 'in', ids.slice(0, 10))));"), []);
  // A reassigned unbounded definition must flag even if an earlier one was bounded.
  assert.deepEqual(findUnboundedGetDocs("let q = query(collection(db, 'x'), limit(10)); q = query(collection(db, 'x')); await getDocs(q);"), [1]);
  // Comparisons and property writes are not assignments: bounded code must not false-flag.
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); if (q === null) {} await getDocs(q);"), []);
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); obj.q = other; await getDocs(q);"), []);
  // A definition in another function (or a bare parameter) must not vouch.
  assert.deepEqual(findUnboundedGetDocs("function a(){ return query(collection(db, 'x'), limit(10)); } function b(q){ return getDocs(q); }"), [1]);
  assert.deepEqual(findUnboundedGetDocs("function a(){ const q = query(collection(db, 'x'), limit(10)); } function b(){ const q2 = query(collection(db, 'x')); return getDocs(q2); }"), [1]);
  // Brace-aware scoping: plain blocks and helper functions between def and
  // call must not reset the enclosing function.
  assert.deepEqual(findUnboundedGetDocs("function f(){ const q = query(collection(db, 'x'), limit(10)); if (a) { if (b) {} await getDocs(q); } }"), []);
  assert.deepEqual(findUnboundedGetDocs("function f(){ const q = query(collection(db, 'x'), limit(10)); if (a) {} if (b) {} await getDocs(q); }"), []);
  assert.deepEqual(findUnboundedGetDocs("function f(){ const q = query(collection(db, 'x'), limit(10)); function inner(){} await getDocs(q); }"), []);
  assert.deepEqual(findUnboundedGetDocs("function f(){ const q = query(collection(db, 'x'), limit(10)); const inner = () => {}; await getDocs(q); }"), []);
  // A forEach arrow param is not an assignment of the outer query var.
  assert.deepEqual(findUnboundedGetDocs("function f(){ const q = query(collection(db, 'x'), limit(10)); arr.forEach(q => use(q)); await getDocs(q); }"), []);
  // A closed function must not vouch for a later top-level call.
  assert.deepEqual(findUnboundedGetDocs("function a(){ const q = query(collection(db, 'x'), limit(10)); } await getDocs(q);"), [1]);
  assert.deepEqual(findUnboundedGetDocs("function a(){ const chunk = ids.slice(i, i + 10); } await getDocs(query(collection(db, 'x'), where(documentId(), 'in', chunk)));"), [1]);
  // A default parameter is not a vouched definition either.
  assert.deepEqual(findUnboundedGetDocs("function h(q = query(collection(db, 'x'), limit(10))) { return getDocs(q); }"), [1]);
  // R4: callback paren arrows, paren-less arrows, modifier methods.
  assert.deepEqual(findUnboundedGetDocs("arr.forEach((x) => { const q = query(collection(db, 'x'), limit(10)); }); arr.forEach((y) => getDocs(q));"), [1]);
  assert.deepEqual(findUnboundedGetDocs("const h = x => { const q = query(collection(db, 'x'), limit(10)); }; await getDocs(q);"), [1]);
  assert.deepEqual(findUnboundedGetDocs("class C {\n  static f() { const q = query(collection(db, 'x'), limit(10)); }\n  g() { return getDocs(q); }\n}"), [3]);
  assert.deepEqual(findUnboundedGetDocs("const h = (q = query(collection(db, 'x'), limit(10))) => getDocs(q);"), [1]);
  // R5: nested calls see outer bounded defs.
  assert.deepEqual(findUnboundedGetDocs("function f(){ const q = query(collection(db, 'x'), limit(10)); function g(){ return getDocs(q); } }"), []);
  assert.deepEqual(findUnboundedGetDocs("function f(){ const chunk = ids.slice(i, i + 10); function g(){ return getDocs(query(collection(db, 'x'), where(documentId(), 'in', chunk))); } }"), []);
  // R6: plain reassignment in a nested body beats the outer bounded def.
  assert.deepEqual(findUnboundedGetDocs("let q = query(collection(db, 'x'), limit(10)); function g(){ q = query(collection(db, 'x')); } await getDocs(q);"), [1]);
  assert.deepEqual(findUnboundedGetDocs("let q = query(collection(db, 'x'), limit(10)); const g = () => { q = query(collection(db, 'x')); }; await getDocs(q);"), [1]);
  // R5: module-level defs vouch inside functions (and deeper nesting).
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); function g(){ return getDocs(q); }"), []);
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); function f(){ function g(){ return getDocs(q); } }"), []);
  assert.deepEqual(findUnboundedGetDocs("const chunk = ids.slice(i, i + 10); function g(){ return getDocs(query(collection(db, 'x'), where(documentId(), 'in', chunk))); }"), []);
  // R8a: enclosing default param shadows — never vouches, even nested.
  assert.deepEqual(findUnboundedGetDocs("function f(){ function g(q = query(collection(db, 'x'), limit(10))) { return getDocs(q); } }"), [1]);
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); function g(q = query(collection(db, 'x'))) {} await getDocs(q);"), []);
  // R8b: sibling-header plain default is not a reassignment (outer def stands).
  assert.deepEqual(findUnboundedGetDocs("let q = query(collection(db, 'x'), limit(10)); function h(q2 = query(collection(db, 'x'))) {} await getDocs(q);"), []);
  // R10: long expr-body arrow scopes its default correctly.
  const longExpr = 'const h = (q = query(collection(db, \'x\'), limit(10))) => getDocs(q) && ' + 'x'.repeat(300) + ';';
  assert.deepEqual(findUnboundedGetDocs(longExpr), [1]);
  // R11: paren-less arrow header must not reach back across statements.
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10)); if (q = query(collection(db, 'x'))) {} const h = x => {}; await getDocs(q);"), [1]);
  assert.deepEqual(findUnboundedGetDocs("if (q = query(collection(db, 'x'), limit(10))) {} const h = x => { return getDocs(q); };"), []);
  // R12: depth-2 defaults in methods keep their candidate (forward balance).
  assert.deepEqual(findUnboundedGetDocs("class C {\n  m(q = query(collection(db, 'x'), limit(10))) { return getDocs(q); }\n}"), [2]);
  assert.deepEqual(findUnboundedGetDocs("const q = query(collection(db, 'x'), limit(10));\nclass C {\n  m(q2 = query(collection(db, 'x'))) {}\n}\nawait getDocs(q);"), []);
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
  // Raw fetch(): bare call flagged; managed patterns in abortTimeout.ts and
  // waiver lines stay clean (each call is checked independently).
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/x.ts', content: 'const r = await fetch(url);' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/core/utils/abortTimeout.ts', content: 'const resp = await fetch(url, init);' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [
        {
          path: 'react/src/x.ts',
          content:
            '// ci:raw-fetch-allow managed stream\nconst a = await fetch(url);\n\n\n\n\nconst b = await fetch(url2);',
        },
      ],
    }).length,
    1,
  );
  // <img> hints: plain lazy or decoding passes; bare img flags; comment
  // mentions (no real tag after comment blanking) never flag.
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/x.tsx', content: '<img src={u} loading="lazy" />' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/x.tsx', content: '<img src={u} decoding="async" />' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/x.tsx', content: '<img src={u} />' }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/x.ts', content: '// <img> mentions in comments are not tags' }],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      reactFiles: [{ path: 'react/src/x.ts', content: 'const re = /<img[^>]*src="(https?:\\/\\/[^"]+)"/;' }],
    }).length,
    0,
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
  // httpRoute Vary guard: nested rateLimit {} must not hide auth: later in spec.
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        {
          path: 'functions/media_x.js',
          content: "const r = httpRoute({ maxInstances: 30, methods: ['GET'], rateLimit: { endpoint: 'x', limit: 240, windowMs: 60000 }, auth: 'media' }, async (req, res) => { res.json({}); });",
        },
      ],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        {
          path: 'functions/media_x.js',
          content: "const r = httpRoute({ maxInstances: 30, methods: ['GET'], rateLimit: { endpoint: 'x', limit: 240, windowMs: 60000 }, auth: 'media', varyAuth: true }, async (req, res) => { res.json({}); });",
        },
      ],
    }).length,
    0,
  );
  assert.equal(
    findMechanicalViolations({
      functionsFiles: [
        {
          path: 'functions/media_x.js',
          content: "const r = httpRoute({ auth: 'media', cache: 'public, max-age=600' }, async (req, res) => { res.json({}); });",
        },
      ],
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
    4,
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

test('unbounded-read waivers must sit on the call line or directly above it', () => {
  // A waiver 8 lines above an unrelated getDocs must not cover it.
  const filler = Array(8).fill('// filler').join('\n');
  assert.deepEqual(findUnboundedGetDocs(`// ci:unbounded-getdocs\n${filler}\nawait getDocs(query(collection(db, 'x')));`), [10]);
  // Directly above the call (the legitimate placement) still waives it.
  assert.deepEqual(findUnboundedGetDocs(`// ci:unbounded-getdocs\nawait getDocs(query(collection(db, 'x')));`), []);
});

test('stream guard checks injected-query files and resolves the construction site', () => {
  const page2 = {
    path: 'react/src/features/calendar/calendarPage2.ts',
    content: "export function createCalendarPage2(deps: any) {\n  fs.onSnapshot(deps.datedPage2Query(cursor), () => {});\n}",
  };
  const boundedCaller = {
    path: 'react/src/features/calendar/calendarService.ts',
    content: "const datedPage2Query = (cursor: any) => fs.query(fs.collection(db, 'calendar_events'), fs.startAfter(cursor), fs.limit(100));\ncreateCalendarPage2({ datedPage2Query });",
  };
  const unboundedCaller = {
    path: 'react/src/features/calendar/calendarService.ts',
    content: "const datedPage2Query = (cursor: any) => fs.query(fs.collection(db, 'calendar_events'), fs.startAfter(cursor));\ncreateCalendarPage2({ datedPage2Query });",
  };
  assert.deepEqual(findUnboundedStreamsInFiles([page2, boundedCaller]), []);
  const flagged = findUnboundedStreamsInFiles([page2, unboundedCaller]);
  assert.equal(flagged.length, 1);
  assert.match(flagged[0], /calendarPage2\.ts:2/);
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
    2,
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
  assert.equal(
    findMechanicalViolations({
      cloudflareFiles: [{ path: 'cloudflare/src/worker.js', content: "window.parent.postMessage(data, '*');" }],
    }).length,
    1,
  );
  assert.equal(
    findMechanicalViolations({
      cloudflareFiles: [{ path: 'cloudflare/src/worker.js', content: "window.parent.postMessage(data, 'https://everglow-1c6db.web.app');" }],
    }).length,
    0,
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
