export function looksLikeTableStart(lines: string[], index: number): boolean {
  const first = lines[index].trim();
  if (first === '' || !first.includes('|')) return false;
  if (first.startsWith('|')) return true;
  if (index + 1 >= lines.length) return false;
  const second = lines[index + 1].trim();
  if (!second.includes('|') && !second.includes('-')) return false;
  const cells = second
    .split('|')
    .map((c) => c.trim())
    .filter((c) => c !== '');
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{1,}:?$/.test(c));
}

const MARKERS = '💡🧠✨📌🔑⭐🌙💭🎯📝📚❤️💖🔥✅❌⚠️👉🏷️📦🔹🔸🟣🟢🔵🟡🟠🔴💬🗺️🧭🎓📖📎';

export function startsWithEmoji(text: string): boolean {
  const t = text.trimStart();
  if (t === '') return false;
  const first = t.codePointAt(0)!;
  if (MARKERS.includes(String.fromCodePoint(first))) return true;
  return (
    (first >= 0x1f300 && first <= 0x1faff) ||
    (first >= 0x2600 && first <= 0x27bf) ||
    (first >= 0x2b00 && first <= 0x2bff) ||
    (first >= 0x1f1e6 && first <= 0x1f1ff) ||
    (first >= 0xfe00 && first <= 0xfe0f)
  );
}

export function isSectionLabel(text: string): boolean {
  const t = text.trim();
  if (t === '' || t.length > 80) return false;
  if (t.includes('|') || t.startsWith('>') || t.startsWith('#')) return false;
  if (startsWithEmoji(t)) {
    const withoutEmoji = t.replace(/^\S+\s*/, '').trim();
    if (withoutEmoji === '') return false;
    const letters = withoutEmoji.replace(/[^A-Za-z]/g, '');
    if (letters.length < 4) return false;
    const upper = letters.replace(/[^A-Z]/g, '').length;
    if (withoutEmoji.length <= 56 && (upper / letters.length > 0.45 || withoutEmoji.length <= 34)) return true;
  }
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 5 && letters.length <= 48) {
    const upper = letters.replace(/[^A-Z]/g, '').length;
    if (upper / letters.length > 0.8) return true;
  }
  return false;
}

export function isTipLead(text: string): boolean {
  const t = text.trimStart();
  if (t === '') return false;
  return '💡✨📌🔑⭐🎯📝✅⚠️👉💬🧠📚'.includes(String.fromCodePoint(t.codePointAt(0)!));
}

// One Segmenter for the module: constructing it per list item during a
// parse is pure overhead (locale resolution + segmenter setup each call).
let graphemeSegmenter: Intl.Segmenter | null = null;
function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (graphemeSegmenter) return graphemeSegmenter;
  try {
    graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  } catch {
    return null;
  }
  return graphemeSegmenter;
}

export function splitLeadingEmoji(text: string): [string, string] | null {
  const t = text.trimStart();
  if (t === '' || !startsWithEmoji(t)) return null;
  const seg = getGraphemeSegmenter();
  if (!seg) {
    const first = String.fromCodePoint(t.codePointAt(0)!);
    const rest = t.slice(first.length).trimStart();
    if (rest === '') return null;
    return [first, rest];
  }
  const first = seg.segment(t)[Symbol.iterator]().next().value?.segment ?? '';
  const rest = t.slice(first.length).trimStart();
  if (rest === '') return null;
  return [first, rest];
}

/** `stripMarkdown` from lib/shared/utils/text_utils.dart. */
export function stripMarkdown(text: string): string {
  return text
    .replaceAll('**', '')
    .replaceAll('__', '')
    .replaceAll('*', '')
    .replaceAll('_', '')
    .replaceAll('`', '')
    .replaceAll('~~', '')
    .replaceAll('### ', '')
    .replaceAll('## ', '')
    .replaceAll('# ', '');
}
