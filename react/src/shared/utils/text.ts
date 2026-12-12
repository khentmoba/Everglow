// Port of lib/shared/utils/text_utils.dart (formatPeso).
const whole = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₱1,234 — or ₱1,234.50 when the amount has cents. */
export function formatPeso(amount: number): string {
  const hasCents = Math.abs(amount - Math.trunc(amount)) > 0.004;
  return `₱${(hasCents ? cents : whole).format(amount)}`;
}

/** text_utils.dart displayNameFor: the couple and family usernames as people say them. */
export function displayNameFor(username: string | null | undefined): string {
  switch (username) {
    case 'khentsgdz':
      return 'Khent';
    case 'clairjassen':
      return 'Clair';
    case 'breyan':
      return 'Breyan';
    case 'octagram':
      return 'Octagram';
    default:
      if (!username) return 'Love';
      return username[0].toUpperCase() + username.slice(1);
  }
}

/** MM-DD key for "on this day" lookups. */
export function monthDay(d: Date): string {
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Local YYYY-MM-DD (never UTC: `toISOString()` flips 8h early for PHT). */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 12-hour clock time like "9:05 PM". */
export function jm(d: Date): string {
  const h = d.getHours() % 12 || 12;
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** In-place Fisher-Yates shuffle. */
export function shuffle<T>(list: T[]): T[] {
  for (let n = list.length; n > 1;) {
    const pos = Math.floor(Math.random() * n);
    n -= 1;
    [list[n], list[pos]] = [list[pos], list[n]];
  }
  return list;
}

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
