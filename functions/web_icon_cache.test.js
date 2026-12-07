"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const origin = "https://demo.everglow.test";

function workerFromViteConfig() {
  const viteSrc = readFileSync(path.join(root, "react/vite.config.ts"), "utf8");
  const match = viteSrc.match(/return `(\/\/ BUILD=\$\{buildStamp\}[\s\S]*?)`;/);
  assert.ok(match, "missing buildServiceWorkerSource template in react/vite.config.ts");
  const source = match[1]
    .replaceAll("${buildStamp}", "test-build")
    .replaceAll("${precacheList}", '["/index.html","/manifest.json","/assets/index-test.js"]')
    .replaceAll("\\$", "$")
    .replaceAll("\\`", "`");

  const stores = new Map();
  const handlers = {};
  let offline = false;
  const key = (req) => (typeof req === "string" ? req : req.url);
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const data = stores.get(name);
      return {
        async keys() { return [...data.keys()].map((url) => ({ url })); },
        async match(req) { return data.get(key(req))?.clone(); },
        async put(req, response) { data.set(key(req), response.clone()); },
        async delete(req) { return data.delete(key(req)); },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req, options = {}) {
      const names = options.cacheName ? [options.cacheName] : [...stores.keys()];
      for (const name of names) {
        const hit = stores.get(name)?.get(key(req));
        if (hit) return hit.clone();
      }
    },
  };
  let fetchCount = 0;
  const context = vm.createContext({
    URL,
    Response,
    caches,
    importScripts() {},
    self: {
      location: { origin },
      skipWaiting() {},
      clients: { async claim() {}, async matchAll() { return []; }, async openWindow() {} },
      addEventListener: (event, handler) => { handlers[event] = handler; },
    },
    async fetch() {
      fetchCount += 1;
      if (offline) throw new Error("offline");
      return new Response("fresh-asset", { status: 200, headers: { "content-type": "image/webp" } });
    },
  });
  vm.runInContext(source, context);
  return {
    stores,
    caches,
    getFetchCount() { return fetchCount; },
    offline() { offline = true; },
    async seed(name, url, body) {
      await (await caches.open(name)).put(origin + url, new Response(body));
    },
    async activate() {
      let done;
      handlers.activate({ waitUntil(promise) { done = promise; } });
      await done;
    },
    async request(url) {
      const fullUrl = /^https?:\/\//.test(url) ? url : origin + url;
      let response;
      handlers.fetch({
        request: {
          method: "GET",
          url: fullUrl,
          mode: url === "/" ? "navigate" : "cors",
          headers: new Headers(),
        },
        respondWith(promise) { response = promise; },
      });
      return response;
    },
  };
}

test("activation preserves offline photo/media/manga caches while evicting stale shell caches", async () => {
  const w = workerFromViteConfig();
  await w.seed("everglow-offline-photos-v1", "/photo/1.jpg", "photo-bytes");
  await w.seed("everglow-offline-media-v1", "/video/1.mp4", "video-bytes");
  await w.seed("everglow-offline-manga-v1", "/manga/1.webp", "manga-bytes");
  await w.seed("0.0.0-old-SHELL-v1", "/assets/index-old.js", "old-core");
  await w.activate();
  assert.ok(w.stores.has("everglow-offline-photos-v1"));
  assert.ok(w.stores.has("everglow-offline-media-v1"));
  assert.ok(w.stores.has("everglow-offline-manga-v1"));
  assert.equal(w.stores.has("0.0.0-old-SHELL-v1"), false);
});

test("cached hashed font/bundle assets remain readable offline", async () => {
  const w = workerFromViteConfig();
  const asset = "/assets/material-icons-test.woff2";
  const res = await w.request(asset);
  assert.equal(await res.text(), "fresh-asset");
  w.offline();
  const cached = await w.request(asset);
  assert.equal(await cached.text(), "fresh-asset");
});

test("hosting marks Vite assets immutable and revalidates shell metadata", () => {
  const { hosting } = JSON.parse(readFileSync(path.join(root, "firebase.json"), "utf8"));
  assert.equal(hosting.public, "react/dist");
  const hasCache = (src, pred) =>
    hosting.headers.some((e) => e.source === src && e.headers.some((h) => h.key === "Cache-Control" && pred(h.value)));
  assert.ok(hasCache("/assets/**", (v) => v.includes("immutable")));
  for (const src of ["/", "/index.html", "/sw.js", "/version.json", "/manifest{,_screen}.json"]) {
    assert.ok(hasCache(src, (v) => v.includes("no-cache")), `missing no-cache on ${src}`);
  }
  assert.ok(existsSync(path.join(root, "react/vite.config.ts")));
});

test("manga image SW cache survives rotated ?t= tokens and skips network on unauthenticated cache miss", async () => {
  const w = workerFromViteConfig();
  const base = "https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=https%3A%2F%2Fi1.mangakatana.com%2Fcover.webp";

  // Unauthenticated cold miss must not hit the network (prevents 401 storms before auth hydrates)
  const coldNoToken = await w.request(base);
  assert.equal(coldNoToken.status, 401);
  assert.equal(w.getFetchCount(), 0);

  // First authenticated fetch caches under the token-stripped key
  const first = await w.request(`${base}&t=token-hour-1`);
  assert.equal(first.status, 200);
  assert.equal(await first.text(), "fresh-asset");
  assert.equal(w.getFetchCount(), 1);

  // Rotated token 1 hour later AND tokenless cold-boot paint both hit cache with 0 network fetches
  w.offline();
  const rotated = await w.request(`${base}&t=token-hour-2`);
  assert.equal(rotated.status, 200);
  assert.equal(await rotated.text(), "fresh-asset");

  const warmNoToken = await w.request(base);
  assert.equal(warmNoToken.status, 200);
  assert.equal(await warmNoToken.text(), "fresh-asset");
  assert.equal(w.getFetchCount(), 1);
});

test("gallery SW caches survive rotated ?t= tokens for kept and private-media photos", async () => {
  const w = workerFromViteConfig();
  const base = "https://us-central1-everglow-1c6db.cloudfunctions.net/proxyGalleryImage?url=https%3A%2F%2Ffirebasestorage.googleapis.com%2Fphoto.jpg";
  await (await w.caches.open("everglow-offline-photos-v1")).put(base, new Response("kept-photo"));

  // Kept photo saved under the token-stripped key hits with a rotated token, offline
  w.offline();
  const kept = await w.request(`${base}&t=token-hour-2`);
  assert.equal(kept.status, 200);
  assert.equal(await kept.text(), "kept-photo");
  assert.equal(w.getFetchCount(), 0);

  // Private-media cache also keys by the canonical URL across rotations
  const w2 = workerFromViteConfig();
  const first = await w2.request(`${base}&t=token-hour-1`);
  assert.equal(first.status, 200);
  assert.equal(await first.text(), "fresh-asset");
  assert.equal(w2.getFetchCount(), 1);
  w2.offline();
  const rotated = await w2.request(`${base}&t=token-hour-2`);
  assert.equal(rotated.status, 200);
  assert.equal(await rotated.text(), "fresh-asset");
  const warmNoToken = await w2.request(base);
  assert.equal(warmNoToken.status, 200);
  assert.equal(w2.getFetchCount(), 1);
});

test("manga image SW cache never serves an opaque response to a CORS-mode request", async () => {
  const w = workerFromViteConfig();
  const base = "https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=https%3A%2F%2Fi1.mangakatana.com%2Fcors-cover.webp";
  // Simulate a pre-existing opaque entry in MANGA_IMG_CACHE
  const fakeOpaque = {
    type: "opaque",
    ok: false,
    status: 0,
    headers: new Headers(),
    clone() { return fakeOpaque; },
  };
  await (await w.caches.open("everglow-manga-img-v1")).put(base, fakeOpaque);

  // CORS-mode request must bypass the opaque entry and fetch a real CORS response
  const res = await w.request(`${base}&t=token-cors`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "fresh-asset");
  assert.equal(w.getFetchCount(), 1);
});
