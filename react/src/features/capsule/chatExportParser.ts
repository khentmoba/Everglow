// Pure client-side chat export parser for Messenger, Instagram, Discord, and WhatsApp.
// Extracts ONLY aggregate stats (counts, monthly rhythm, peak hours, active days).
// Raw message text is never stored or uploaded.
import type { ChatPlatform } from './capsuleTypes';

type ParsedMessage = {
  sender: string;
  timestamp: Date;
};

export type ChatExportInspection = {
  platform: ChatPlatform;
  senders: Array<{ name: string; count: number }>;
  years: number[];
  totalParsed: number;
};

export type ChatExportAggregate = {
  platform: ChatPlatform;
  year: number;
  totalMessages: number;
  khentCount: number;
  clairCount: number;
  monthlyCounts: number[];
  hourCounts: number[];
  activeDays: number;
  activeDayKeys: string[];
};

// Meta exports (Messenger/Instagram) encode UTF-8 bytes as Latin-1 escape sequences.
function decodeMetaString(raw: string): string {
  if (!raw || !/[\u0080-\u00ff]/.test(raw)) return raw;
  try {
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i) & 0xff;
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return raw;
  }
}

function parseWhatsAppLineDate(datePart: string, timePart: string): Date | null {
  const cleanDate = datePart.trim().replace(/[[\]]/g, '');
  const parts = cleanDate.split(/[/-]/).map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  let [a, b, year] = parts;
  if (year < 100) year += 2000;
  // Disambiguate MM/DD vs DD/MM: if first > 12 it's DD/MM, else default MM/DD.
  const month = a > 12 ? b : a;
  const day = a > 12 ? a : b;

  const tm = timePart.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|am|pm)?$/);
  if (!tm) return null;
  let hour = Number.parseInt(tm[1], 10);
  const minute = Number.parseInt(tm[2], 10);
  const second = tm[3] ? Number.parseInt(tm[3], 10) : 0;
  const ampm = tm[4]?.toUpperCase();
  if (ampm === 'PM' && hour < 12) hour += 12;
  if (ampm === 'AM' && hour === 12) hour = 0;

  const dt = new Date(year, month - 1, day, hour, minute, second);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function parseWhatsAppText(text: string): ParsedMessage[] {
  const out: ParsedMessage[] = [];
  // Supports both `[12/30/26, 9:15:00 PM] Name: msg` and `12/30/2026, 21:15 - Name: msg`.
  const bracketRe = /^\[(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}),\s*([\d:]+(?:\s*[APap][Mm])?)\]\s+([^:]{1,80}):\s/;
  const dashRe = /^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}),\s*([\d:]+(?:\s*[APap][Mm])?)\s+-\s+([^:]{1,80}):\s/;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^\u200e+/, '').trim();
    if (!line) continue;
    const m = line.match(bracketRe) ?? line.match(dashRe);
    if (!m) continue;
    const dt = parseWhatsAppLineDate(m[1], m[2]);
    const sender = m[3].trim();
    if (dt && sender) out.push({ sender, timestamp: dt });
  }
  return out;
}

function parseJsonExport(text: string, fileName: string): { platform: ChatPlatform; messages: ParsedMessage[] } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  const rawList = Array.isArray(obj.messages) ? obj.messages : Array.isArray(parsed) ? parsed : null;
  if (!rawList || rawList.length === 0) return null;

  const first = rawList[0] as Record<string, unknown> | undefined;
  // Messenger / Instagram shape: { sender_name, timestamp_ms }
  if (first && ('sender_name' in first || 'timestamp_ms' in first)) {
    const threadPath = String(obj.thread_path ?? '').toLowerCase();
    const isInstagram =
      /\binstagram\b/i.test(fileName) ||
      threadPath.startsWith('inbox/') && !('magic_words' in obj);
    const platform: ChatPlatform = isInstagram ? 'instagram' : 'messenger';
    const messages: ParsedMessage[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const sender = decodeMetaString(String(rec.sender_name ?? '').trim());
      const ms = Number(rec.timestamp_ms ?? 0);
      if (!sender || !Number.isFinite(ms) || ms <= 0) continue;
      messages.push({ sender, timestamp: new Date(ms) });
    }
    return { platform, messages };
  }

  // DiscordChatExporter shape: { author: { name, nickname }, timestamp }
  if (first && ('author' in first || 'timestamp' in first)) {
    const messages: ParsedMessage[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const author = rec.author as Record<string, unknown> | undefined;
      const sender = String(author?.nickname ?? author?.name ?? rec.sender ?? '').trim();
      const ts = new Date(String(rec.timestamp ?? ''));
      if (!sender || Number.isNaN(ts.getTime())) continue;
      messages.push({ sender, timestamp: ts });
    }
    if (messages.length > 0) return { platform: 'discord', messages };
  }

  return null;
}

function parseAnyChatExport(text: string, fileName = ''): { platform: ChatPlatform; messages: ParsedMessage[] } {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const jsonResult = parseJsonExport(trimmed, fileName);
    if (jsonResult && jsonResult.messages.length > 0) return jsonResult;
  }
  const wa = parseWhatsAppText(trimmed);
  if (wa.length > 0) return { platform: 'whatsapp', messages: wa };
  throw new Error('Unsupported chat export format. Use Messenger/Instagram JSON, Discord JSON, or WhatsApp .txt.');
}

export function inspectChatExport(text: string, fileName = ''): ChatExportInspection {
  const { platform, messages } = parseAnyChatExport(text, fileName);
  const senderCounts = new Map<string, number>();
  const yearSet = new Set<number>();
  for (const m of messages) {
    senderCounts.set(m.sender, (senderCounts.get(m.sender) ?? 0) + 1);
    const y = m.timestamp.getFullYear();
    if (y >= 2020 && y <= 2035) yearSet.add(y);
  }
  const senders = [...senderCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);
  const years = [...yearSet].sort((a, b) => b - a);
  return { platform, senders, years, totalParsed: messages.length };
}

export function aggregateChatExport(
  text: string,
  fileName: string,
  opts: { year: number; khentSender: string; clairSender: string; platformOverride?: ChatPlatform },
): ChatExportAggregate {
  const { platform: detectedPlatform, messages } = parseAnyChatExport(text, fileName);
  const platform = opts.platformOverride ?? detectedPlatform;
  const kKey = opts.khentSender.trim().toLowerCase();
  const cKey = opts.clairSender.trim().toLowerCase();

  const monthlyCounts = new Array<number>(12).fill(0);
  const hourCounts = new Array<number>(24).fill(0);
  const dayKeys = new Set<string>();
  let totalMessages = 0;
  let khentCount = 0;
  let clairCount = 0;

  for (const m of messages) {
    if (m.timestamp.getFullYear() !== opts.year) continue;
    totalMessages += 1;
    const sKey = m.sender.trim().toLowerCase();
    if (kKey && sKey === kKey) khentCount += 1;
    else if (cKey && sKey === cKey) clairCount += 1;
    monthlyCounts[m.timestamp.getMonth()] += 1;
    hourCounts[m.timestamp.getHours()] += 1;
    dayKeys.add(`${m.timestamp.getMonth()}-${m.timestamp.getDate()}`);
  }

  return {
    platform,
    year: opts.year,
    totalMessages,
    khentCount,
    clairCount,
    monthlyCounts,
    hourCounts,
    activeDays: dayKeys.size,
    activeDayKeys: [...dayKeys],
  };
}
