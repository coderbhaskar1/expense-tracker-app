import {
  ADMIN_EMAILS, CLIENT_ID, SESSION_COOKIE, SESSION_MAX_AGE,
  checkAccess, checkGeminiAccess, clearSessionCookie, isEnvDisabled,
  isGeminiConfigured, isPersistentAuthConfigured, isStorageConfigured,
  json, openSession, parseCookie, readAllowlist, readBody, sealSession,
  setSessionCookie, verifyGoogleToken
} from './_lib.js';

async function exchangeGoogleToken(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) {
    const err = new Error(data.error_description || data.error || 'Google token request failed');
    err.code = data.error || 'token_error';
    throw err;
  }
  return data;
}

export default async function handler(req, res) {
  const method = (req.method || 'GET').toUpperCase();

  // Lightweight capability probe (0 Google calls, 0 Blob reads).
  if (method === 'GET') {
    return json(res, 200, {
      persistent: isPersistentAuthConfigured(),
      allowlistConfigured: isStorageConfigured(),
      allowlistEnvDisabled: isEnvDisabled(),
      geminiConfigured: isGeminiConfigured()
    });
  }

  if (method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  const body = await readBody(req);
  const action = body.action || '';

  if (action === 'logout') {
    clearSessionCookie(req, res);
    return json(res, 200, { ok: true });
  }

  if (!isPersistentAuthConfigured()) {
    return json(res, 501, { error: 'Persistent login is not configured (set GOOGLE_CLIENT_SECRET in Vercel).' });
  }

  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  try {
    if (action === 'exchange') {
      const code = String(body.code || '').trim();
      const remember = body.remember !== false;
      if (!code) return json(res, 400, { error: 'Missing authorization code' });

      const tok = await exchangeGoogleToken({
        code,
        client_id: CLIENT_ID,
        client_secret: clientSecret,
        redirect_uri: 'postmessage',
        grant_type: 'authorization_code'
      });

      const email = await verifyGoogleToken(tok.access_token);
      if (!email) return json(res, 401, { error: 'Could not verify Google account' });

      const allowlist = await readAllowlist();
      const { allowed, isAdmin } = checkAccess(email, allowlist);
      if (!allowed) {
        clearSessionCookie(req, res);
        // Best-effort revoke so non-allowlisted user does not keep an active token.
        fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(tok.access_token), { method: 'POST' }).catch(() => {});
        return json(res, 403, { error: 'not_allowed', email });
      }
      const { geminiAllowed, geminiConfigured } = checkGeminiAccess(email, allowlist);

      const exp = Date.now() + SESSION_MAX_AGE * 1000;
      const persisted = Boolean(remember && tok.refresh_token);
      if (persisted) {
        setSessionCookie(req, res, sealSession({ rt: tok.refresh_token, email, exp }), SESSION_MAX_AGE);
      } else {
        clearSessionCookie(req, res);
      }

      return json(res, 200, {
        access_token: tok.access_token,
        expires_in: tok.expires_in || 3600,
        email,
        allowed: true,
        isAdmin,
        geminiAllowed,
        geminiConfigured,
        persisted,
        sessionExp: persisted ? exp : null,
        allowlist: isAdmin ? {
          enabled: allowlist.enabled,
          users: allowlist.users,
          gemini: allowlist.gemini,
          geminiAllowed,
          geminiConfigured,
          envDisabled: allowlist.envDisabled,
          storageConfigured: allowlist.storageConfigured,
          adminEmails: ADMIN_EMAILS
        } : { enabled: allowlist.enabled, geminiAllowed, geminiConfigured }
      });
    }

    if (action === 'refresh') {
      const sess = openSession(parseCookie(req, SESSION_COOKIE));
      if (!sess) {
        clearSessionCookie(req, res);
        return json(res, 401, { error: 'no_session' });
      }

      let tok;
      try {
        tok = await exchangeGoogleToken({
          refresh_token: sess.rt,
          client_id: CLIENT_ID,
          client_secret: clientSecret,
          grant_type: 'refresh_token'
        });
      } catch (err) {
        clearSessionCookie(req, res);
        return json(res, 401, { error: 'session_expired', detail: err.message });
      }

      const email = await verifyGoogleToken(tok.access_token) || sess.email;
      const allowlist = await readAllowlist();
      const { allowed, isAdmin } = checkAccess(email, allowlist);
      if (!allowed) {
        clearSessionCookie(req, res);
        return json(res, 403, { error: 'not_allowed', email });
      }
      const { geminiAllowed, geminiConfigured } = checkGeminiAccess(email, allowlist);

      // If Google rotated the refresh token, keep the original 30-day session deadline.
      if (tok.refresh_token && tok.refresh_token !== sess.rt) {
        const remainingSec = Math.max(60, Math.floor((sess.exp - Date.now()) / 1000));
        setSessionCookie(req, res, sealSession({ rt: tok.refresh_token, email, exp: sess.exp }), remainingSec);
      }

      return json(res, 200, {
        access_token: tok.access_token,
        expires_in: tok.expires_in || 3600,
        email,
        allowed: true,
        isAdmin,
        geminiAllowed,
        geminiConfigured,
        persisted: true,
        sessionExp: sess.exp,
        allowlist: isAdmin ? {
          enabled: allowlist.enabled,
          users: allowlist.users,
          gemini: allowlist.gemini,
          geminiAllowed,
          geminiConfigured,
          envDisabled: allowlist.envDisabled,
          storageConfigured: allowlist.storageConfigured,
          adminEmails: ADMIN_EMAILS
        } : { enabled: allowlist.enabled, geminiAllowed, geminiConfigured }
      });
    }

    return json(res, 400, { error: 'Unknown action' });
  } catch (err) {
    return json(res, 500, { error: err?.message || 'Auth error' });
  }
}
