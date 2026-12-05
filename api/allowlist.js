import {
  ADMIN_EMAILS, checkAccess, checkGeminiAccess, isAdminEmail, isValidEmail,
  json, normalizeEmail, readAllowlist, readBody, verifyGoogleToken, writeAllowlist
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
      const { geminiAllowed, geminiConfigured } = checkGeminiAccess(email, data);
      if (isAdmin) {
        return json(res, 200, {
          allowed: true,
          isAdmin: true,
          email,
          adminEmails: ADMIN_EMAILS,
          enabled: data.enabled,
          users: data.users,
          gemini: data.gemini,
          geminiAllowed,
          geminiConfigured,
          envDisabled: data.envDisabled,
          storageConfigured: data.storageConfigured
        });
      }
      return json(res, 200, {
        allowed,
        isAdmin: false,
        email,
        enabled: data.enabled,
        geminiAllowed,
        geminiConfigured
      });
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

    const adminPayload = saved => {
      const { geminiAllowed, geminiConfigured } = checkGeminiAccess(email, saved);
      return {
        ok: true,
        enabled: saved.enabled,
        users: saved.users,
        gemini: saved.gemini,
        geminiAllowed,
        geminiConfigured
      };
    };

    if (method === 'PATCH') {
      const next = {
        ...current,
        gemini: { enabled: Boolean(current.gemini?.enabled), users: [...(current.gemini?.users || [])] }
      };
      let changed = false;

      if (typeof body.enabled === 'boolean') {
        next.enabled = body.enabled;
        changed = true;
      }
      if (typeof body.geminiEnabled === 'boolean') {
        next.gemini.enabled = body.geminiEnabled;
        changed = true;
      }
      if (typeof body.geminiAllUsers === 'boolean') {
        next.gemini.users = body.geminiAllUsers ? [...current.users] : [];
        changed = true;
      }
      if (body.geminiUser !== undefined) {
        const target = normalizeEmail(body.geminiUser);
        if (!isValidEmail(target)) return json(res, 400, { error: 'Enter a valid email address.' });
        if (typeof body.geminiUserEnabled !== 'boolean') {
          return json(res, 400, { error: 'geminiUserEnabled (boolean) is required.' });
        }
        if (!current.users.includes(target)) {
          return json(res, 404, { error: 'User is not in the allowlist.' });
        }
        if (body.geminiUserEnabled) {
          if (!next.gemini.users.includes(target)) next.gemini.users.push(target);
        } else {
          next.gemini.users = next.gemini.users.filter(u => u !== target);
        }
        changed = true;
      }
      if (!changed) return json(res, 400, { error: 'No valid update fields provided.' });

      const saved = await writeAllowlist(next);
      return json(res, 200, adminPayload(saved));
    }

    if (method === 'POST') {
      const target = normalizeEmail(body.email);
      if (!isValidEmail(target)) return json(res, 400, { error: 'Enter a valid email address.' });
      const users = current.users.includes(target) ? current.users : [...current.users, target];
      const saved = await writeAllowlist({ ...current, users });
      return json(res, 200, adminPayload(saved));
    }

    if (method === 'DELETE') {
      const url = new URL(req.url, 'http://localhost');
      const target = normalizeEmail(body.email || url.searchParams.get('email'));
      if (!target) return json(res, 400, { error: 'Email is required.' });
      if (isAdminEmail(target)) return json(res, 400, { error: 'Cannot remove an admin account.' });
      const users = current.users.filter(u => u !== target);
      const saved = await writeAllowlist({ ...current, users });
      return json(res, 200, adminPayload(saved));
    }
  } catch (err) {
    return json(res, 500, { error: err?.message || 'Allowlist error' });
  }
}
