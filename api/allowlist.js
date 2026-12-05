import {
  ADMIN_EMAILS, checkAccess, isAdminEmail, isValidEmail, json, normalizeEmail,
  readAllowlist, readBody, verifyGoogleToken, writeAllowlist
} from './_lib.js';

function getBearer(req) {
  const h = req.headers?.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

export default async function handler(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'DELETE', 'PATCH'].includes(method)) {
    return json(res, 405, { error: 'Method not allowed' });
  }

  // Always verify the Google token before touching Vercel Blob so unauthenticated
  // traffic cannot consume Blob read/write quota.
  const token = getBearer(req);
  if (!token) return json(res, 401, { error: 'Missing Authorization token' });

  const email = await verifyGoogleToken(token);
  if (!email) return json(res, 401, { error: 'Invalid or expired Google token' });

  const isAdmin = isAdminEmail(email);

  try {
    if (method === 'GET') {
      const url = new URL(req.url, 'http://localhost');
      const fresh = isAdmin && url.searchParams.get('fresh') === '1';
      const data = await readAllowlist({ fresh });
      const { allowed } = checkAccess(email, data);
      if (isAdmin) {
        return json(res, 200, {
          allowed: true,
          isAdmin: true,
          email,
          adminEmails: ADMIN_EMAILS,
          enabled: data.enabled,
          users: data.users,
          envDisabled: data.envDisabled,
          storageConfigured: data.storageConfigured
        });
      }
      return json(res, 200, { allowed, isAdmin: false, email, enabled: data.enabled });
    }

    if (!isAdmin) return json(res, 403, { error: 'Admin access required' });

    const body = await readBody(req);
    const current = await readAllowlist({ fresh: true });
    if (current.envDisabled) {
      return json(res, 409, { error: 'Allowlist is disabled via ALLOWLIST_DISABLED env var in Vercel.' });
    }
    if (!current.storageConfigured) {
      return json(res, 503, { error: 'Connect a Vercel Private Blob store in Vercel Storage first.' });
    }

    if (method === 'PATCH') {
      if (typeof body.enabled !== 'boolean') return json(res, 400, { error: 'enabled (boolean) is required' });
      const saved = await writeAllowlist({ ...current, enabled: body.enabled });
      return json(res, 200, { ok: true, enabled: saved.enabled, users: saved.users });
    }

    if (method === 'POST') {
      const target = normalizeEmail(body.email);
      if (!isValidEmail(target)) return json(res, 400, { error: 'Enter a valid email address.' });
      const users = current.users.includes(target) ? current.users : [...current.users, target];
      const saved = await writeAllowlist({ ...current, users });
      return json(res, 200, { ok: true, enabled: saved.enabled, users: saved.users });
    }

    if (method === 'DELETE') {
      const url = new URL(req.url, 'http://localhost');
      const target = normalizeEmail(body.email || url.searchParams.get('email'));
      if (!target) return json(res, 400, { error: 'Email is required.' });
      if (isAdminEmail(target)) return json(res, 400, { error: 'Cannot remove an admin account.' });
      const users = current.users.filter(u => u !== target);
      const saved = await writeAllowlist({ ...current, users });
      return json(res, 200, { ok: true, enabled: saved.enabled, users: saved.users });
    }
  } catch (err) {
    return json(res, 500, { error: err?.message || 'Allowlist error' });
  }
}
