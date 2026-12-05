import crypto from 'node:crypto';
import { get, put } from '@vercel/blob';

export const ADMIN_EMAILS = String(process.env.ADMIN_EMAIL || '')
  .split(',')
  .map(s => s.trim().toLowerCase())
  .filter(Boolean);
export const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '1026725236797-99j0iic4tts1ucr3d00g9j4j9g0dgg6s.apps.googleusercontent.com';
export const SESSION_COOKIE = 'et_sess';
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // 30 days in seconds

const BLOB_PATH = 'allowlist.json';
const CACHE_TTL_MS = 60_000; // reduces Blob reads under traffic spikes
let cache = null;
let cacheExp = 0;

export const isEnvDisabled = () => ['1', 'true', 'yes'].includes(String(process.env.ALLOWLIST_DISABLED || '').toLowerCase());
export const isStorageConfigured = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
export const isPersistentAuthConfigured = () => Boolean(process.env.GOOGLE_CLIENT_SECRET);
export const isGeminiConfigured = () => Boolean(String(process.env.GEMINI_API_KEY || '').trim());
export const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemma-4-31b-it',
  'gemma-4-26b-a4b-it',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-3.6-flash'
];
export function getGeminiModels() {
  const custom = String(process.env.GEMINI_MODEL || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return custom.length ? [...new Set(custom)] : [...DEFAULT_GEMINI_MODELS];
}
export const getGeminiModel = () => getGeminiModels()[0];
export const isAdminEmail = email => Boolean(email) && ADMIN_EMAILS.includes(normalizeEmail(email));

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

export function normalizeEmail(s) {
  return String(s || '').trim().toLowerCase();
}
export function isValidEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;
}

/** Verifies a Google OAuth access token directly with Google userinfo. */
export async function verifyGoogleToken(token) {
  if (!token || typeof token !== 'string') return null;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: 'Bearer ' + token }
  });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u?.email || u.email_verified === false) return null;
  return normalizeEmail(u.email);
}

function normalizeList(raw) {
  const set = new Set(ADMIN_EMAILS.filter(isValidEmail));
  for (const e of (raw?.users || [])) {
    const n = normalizeEmail(e);
    if (isValidEmail(n)) set.add(n);
  }
  const users = [...set].sort();
  const hasUsers = users.length > 0;
  const rawGem = raw?.gemini;
  const gemSet = new Set();
  if (rawGem && Array.isArray(rawGem.users)) {
    for (const e of rawGem.users) {
      const n = normalizeEmail(e);
      if (isValidEmail(n) && set.has(n)) gemSet.add(n);
    }
  } else {
    // First-time migration for existing blobs: pre-authorize admin accounts individually
    // while keeping the global Gemini switch off until explicitly enabled by an admin.
    for (const e of ADMIN_EMAILS) if (isValidEmail(e)) gemSet.add(e);
  }
  return {
    enabled: hasUsers && raw?.enabled !== false,
    users,
    gemini: {
      enabled: Boolean(rawGem?.enabled),
      users: [...gemSet].sort()
    },
    updatedAt: raw?.updatedAt || null
  };
}

/** Reads the allowlist from private Vercel Blob (cached in memory for 60s). */
export async function readAllowlist({ fresh = false } = {}) {
  const envDisabled = isEnvDisabled();
  const storageConfigured = isStorageConfigured();
  const emptyGem = { enabled: false, users: [] };
  if (envDisabled) return { enabled: false, users: [...ADMIN_EMAILS], gemini: emptyGem, envDisabled: true, storageConfigured };
  if (!storageConfigured) return { enabled: false, users: [...ADMIN_EMAILS], gemini: emptyGem, envDisabled: false, storageConfigured: false };

  if (!fresh && cache && Date.now() < cacheExp) {
    return { ...cache, envDisabled: false, storageConfigured: true };
  }

  let raw = null;
  try {
    const result = await get(BLOB_PATH, { access: 'private', useCache: false });
    if (result && result.stream) {
      raw = await new Response(result.stream).json();
    }
  } catch (err) {
    // Missing blob on first run falls back to default (admins only, enabled if ADMIN_EMAIL is set).
    if (!/not.?found|404/i.test(String(err?.message || err?.name || ''))) throw err;
  }

  cache = normalizeList(raw);
  cacheExp = Date.now() + CACHE_TTL_MS;
  return { ...cache, envDisabled: false, storageConfigured: true };
}

/** Writes the allowlist to private Vercel Blob and refreshes the in-memory cache. */
export async function writeAllowlist(data) {
  if (!isStorageConfigured()) throw new Error('Vercel Private Blob store is not connected yet.');
  const normalized = normalizeList({ ...data, updatedAt: new Date().toISOString() });
  await put(BLOB_PATH, JSON.stringify(normalized), {
    access: 'private',
    allowOverwrite: true,
    addRandomSuffix: false,
    contentType: 'application/json'
  });
  cache = normalized;
  cacheExp = Date.now() + CACHE_TTL_MS;
  return { ...cache, envDisabled: isEnvDisabled(), storageConfigured: true };
}

export function checkAccess(email, allowlist) {
  const isAdmin = isAdminEmail(email);
  const allowed = isAdmin || !allowlist.enabled || allowlist.users.includes(email);
  return { allowed, isAdmin };
}

export function checkGeminiAccess(email, allowlist) {
  const norm = normalizeEmail(email);
  const { allowed } = checkAccess(norm, allowlist);
  const geminiConfigured = isGeminiConfigured();
  const geminiAllowed = Boolean(
    allowed &&
    geminiConfigured &&
    allowlist?.storageConfigured &&
    !allowlist?.envDisabled &&
    allowlist?.gemini?.enabled &&
    Array.isArray(allowlist?.gemini?.users) &&
    allowlist.gemini.users.includes(norm)
  );
  return { geminiAllowed, geminiConfigured };
}

/* ---------- Encrypted HttpOnly session cookie (AES-256-GCM) ---------- */
function sessionKey() {
  const secret = process.env.SESSION_SECRET || process.env.GOOGLE_CLIENT_SECRET;
  if (!secret) throw new Error('SESSION_SECRET or GOOGLE_CLIENT_SECRET is required.');
  return crypto.createHash('sha256').update('et-sess-v1:' + secret).digest();
}

export function sealSession(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

export function openSession(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    const buf = Buffer.from(token, 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', sessionKey(), iv);
    decipher.setAuthTag(tag);
    const data = JSON.parse(Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8'));
    if (!data?.rt || !data?.email || !data?.exp || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCookie(req, name) {
  const raw = req.headers?.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function setSessionCookie(req, res, value, maxAge = SESSION_MAX_AGE) {
  const secure = req.headers?.['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  const parts = [
    `${SESSION_COOKIE}=${value ? encodeURIComponent(value) : ''}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/api',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req, res) {
  setSessionCookie(req, res, '', 0);
}

/** For unit/integration tests only. */
export function _resetCache() { cache = null; cacheExp = 0; }
