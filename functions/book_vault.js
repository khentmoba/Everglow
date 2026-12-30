'use strict';

const crypto = require('node:crypto');
const { getAdmin } = require('./common.js');

const VAULT_PREFIX = 'books/';
const VAULT_MAX_TEXT_BYTES = 5 * 1024 * 1024;
const VAULT_READ_TIMEOUT_MS = 8000;
const VAULT_WRITE_TIMEOUT_MS = 12000;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function vaultPathForKey(key) {
  return `${VAULT_PREFIX}key-${sha256(key)}.txt`;
}

function vaultPathForUrl(url) {
  return `${VAULT_PREFIX}url-${sha256(url)}.txt`;
}

function vaultConfigured() {
  if (process.env.FIREBASE_STORAGE_EMULATOR_HOST) return true;
  if (!process.env.FIREBASE_CONFIG) return false;
  try {
    return Boolean(JSON.parse(process.env.FIREBASE_CONFIG).storageBucket);
  } catch {
    return false;
  }
}

function vaultBucket() {
  if (!vaultConfigured()) return null;
  try {
    return getAdmin().storage().bucket();
  } catch (e) {
    console.warn('book vault bucket unavailable:', e?.message || e);
    return null;
  }
}

function withVaultTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isMissingObjectError(error) {
  return error?.code === 404 || /no such object|not found/i.test(String(error?.message || ''));
}

async function downloadVaultText(bucket, path) {
  const [buf] = await withVaultTimeout(
    bucket.file(path).download(),
    VAULT_READ_TIMEOUT_MS,
    'vault download',
  );
  if (!buf || buf.length === 0 || buf.length > VAULT_MAX_TEXT_BYTES) return null;
  const text = buf.toString('utf8');
  return text.trim() ? text : null;
}

/**
 * Look up a book in Everglow's private Storage vault. New callers pass a
 * stable workKey (`pg:84`); URL hashes remain as a fallback for older clients.
 * Vault failures never block a read — callers fall through to the upstream
 * text source.
 */
async function readBookFromVault(candidates, key) {
  const bucket = vaultBucket();
  if (!bucket) return null;
  const cleanKey = typeof key === 'string' ? key.trim() : '';
  const urls = Array.isArray(candidates)
    ? candidates.filter((url) => typeof url === 'string' && url.length > 0)
    : [];

  if (cleanKey) {
    try {
      const text = await downloadVaultText(bucket, vaultPathForKey(cleanKey));
      if (text) return { text, usedUrl: urls[0] || cleanKey, vault: true };
    } catch (e) {
      if (!isMissingObjectError(e)) console.warn('book vault read failed:', e?.message || e);
    }
    return null;
  }

  for (const url of urls) {
    try {
      const text = await downloadVaultText(bucket, vaultPathForUrl(url));
      if (text) return { text, usedUrl: url, vault: true };
    } catch (e) {
      if (isMissingObjectError(e)) continue;
      console.warn('book vault read failed:', e?.message || e);
      break;
    }
  }
  return null;
}

/** Save downloaded public-domain text to the private vault. Best effort. */
async function saveBookToVault(key, usedUrl, text) {
  const bucket = vaultBucket();
  if (!bucket) return false;
  const cleanKey = typeof key === 'string' ? key.trim() : '';
  const path = cleanKey
    ? vaultPathForKey(cleanKey)
    : typeof usedUrl === 'string' && usedUrl
      ? vaultPathForUrl(usedUrl)
      : '';
  if (!path || typeof text !== 'string' || text.trim() === '') return false;
  const buf = Buffer.from(text, 'utf8');
  if (buf.length > VAULT_MAX_TEXT_BYTES) return false;
  try {
    await withVaultTimeout(
      bucket.file(path).save(buf, {
        resumable: false,
        contentType: 'text/plain; charset=utf-8',
        metadata: { cacheControl: 'private, max-age=0, no-store' },
      }),
      VAULT_WRITE_TIMEOUT_MS,
      'vault upload',
    );
    return true;
  } catch (e) {
    console.warn('book vault write failed:', e?.message || e);
    return false;
  }
}

module.exports = {
  VAULT_MAX_TEXT_BYTES,
  readBookFromVault,
  saveBookToVault,
  vaultPathForKey,
  vaultPathForUrl,
};
