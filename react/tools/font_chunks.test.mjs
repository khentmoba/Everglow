import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const css = readFileSync(join(ROOT, 'src/styles.css'), 'utf8');

function parseRanges(value) {
  const cps = new Set();
  for (const part of value.split(',')) {
    const token = part.trim().replace(/^U\+/i, '');
    if (token.includes('-')) {
      const [a, b] = token.split('-');
      for (let cp = parseInt(a, 16); cp <= parseInt(b, 16); cp++) cps.add(cp);
    } else {
      cps.add(parseInt(token, 16));
    }
  }
  return cps;
}

const rules = [...css.matchAll(
  /@font-face \{ font-family: 'Everglow Emoji'; src: url\('\.\/assets\/fonts\/(EverglowEmoji-[a-z0-9]+)\.woff2'\) format\('woff2'\) tech\(color-COLRv1\); unicode-range: ([^;]+); font-display: swap; \}/g,
)].map((m) => ({ file: m[1], ranges: parseRanges(m[2]) }));

test('Everglow Emoji is split into disjoint COLRv1 chunks that exist on disk', () => {
  assert.equal(rules.length, 8, 'expected eight emoji chunks');
  const seen = new Map();
  for (const rule of rules) {
    assert.ok(existsSync(join(ROOT, 'src/assets/fonts', `${rule.file}.woff2`)), `missing ${rule.file}.woff2`);
    for (const cp of rule.ranges) {
      assert.equal(seen.has(cp), false, `U+${cp.toString(16)} appears in ${seen.get(cp)} and ${rule.file}`);
      seen.set(cp, rule.file);
    }
  }
});

test('GSUB ligature components stay in the same emoji chunk', () => {
  const chunkOf = (cp) => rules.find((rule) => rule.ranges.has(cp))?.file;
  const skin = [0x270d, 0x1f3fb, 0x1f3fc, 0x1f3fd, 0x1f3fe, 0x1f3ff, 0x1f449, 0x1f491, 0x1f64f];
  const heart = [0x200d, 0x2764, 0x1f525];
  for (const group of [skin, heart]) {
    const chunks = new Set(group.map((cp) => {
      const chunk = chunkOf(cp);
      assert.ok(chunk, `U+${cp.toString(16)} is missing from every emoji chunk`);
      return chunk;
    }));
    assert.equal(chunks.size, 1, `ligature components split across ${[...chunks].join(', ')}`);
  }
});
