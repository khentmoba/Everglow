export function bytesToBase64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(str) {
  let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function httpsUrlValue(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

export function headerValue(headers, ...names) {
  if (!headers || typeof headers !== 'object') return '';
  for (const name of names) {
    const v = headers[name];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

export function hasCustomHeaders(headers) {
  if (!headers || typeof headers !== 'object') return false;
  return Boolean(
    headerValue(headers, 'Referer', 'referer') ||
      headerValue(headers, 'Origin', 'origin') ||
      headerValue(headers, 'User-Agent', 'user-agent'),
  );
}
