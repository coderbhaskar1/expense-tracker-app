'use strict';
/* Daily Expense Tracker — static app. Data is stored in the user's own Google Sheet. */

const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TITLE = 'Daily Expense Tracker Data';
const S = 'https://sheets.googleapis.com/v4/spreadsheets/';
const PALETTE = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#06b6d4', '#a855f7', '#ec4899', '#84cc16', '#f97316', '#14b8a6', '#3b82f6', '#eab308', '#8b5cf6', '#22c55e', '#f43f5e'];
const ICON = {
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>'
};

const $ = id => document.getElementById(id);
const today = () => { const d = new Date(); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); };
const p2 = n => String(n).padStart(2, '0');
const ym = d => d.getFullYear() + '-' + p2(d.getMonth() + 1);
const shiftMonth = (m, n) => { const [y, mo] = m.split('-').map(Number); return ym(new Date(y, mo - 1 + n, 1)); };
const monthName = (m, short) => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleString(undefined, { month: short ? 'short' : 'long', year: 'numeric' }); };
const fmt = n => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const compact = n => Number(n).toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validMonth = m => /^\d{4}-\d{2}$/.test(m || '');

const isPWA = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const TOKEN_KEY = 'et_tok';
const ALLOW_KEY = 'et_allow_ok';

const state = {
  token: null, exp: 0, sheetId: null, gids: {}, email: localStorage.lastEmail || '',
  cats: [], txs: [], month: ym(new Date()), view: 'overview', pieType: 'output',
  cmpA: null, cmpB: null, selecting: false, sel: new Set(),
  isAdmin: false, persisted: false, sessionExp: 0, admin: null,
  serverCaps: { persistent: false, allowlistConfigured: false, allowlistEnvDisabled: false }
};
let tokenClient, codeClient, deferredInstall, refreshPromise = null;

/* ---------- UI helpers ---------- */
function toast(t, err) {
  const el = $('toast'); el.textContent = t; el.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.className = '', err ? 4000 : 2200);
}
const loading = on => document.body.classList.toggle('loading', on);
function colorFor(name) {
  let i = state.cats.findIndex(c => c.name === name);
  if (i < 0) i = [...name].reduce((a, c) => a + c.charCodeAt(0), 0);
  return PALETTE[i % PALETTE.length];
}
function applyTheme(t) {
  document.documentElement.dataset.theme = t; localStorage.theme = t;
  $('themeBtn').innerHTML = t === 'dark' ? ICON.sun : ICON.moon;
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#0b0f19' : '#f6f7fb';
}

/* ---------- Local session & data cache (instant PWA startup) ---------- */
function saveTokenCache() {
  const rec = JSON.stringify({
    token: state.token, exp: state.exp, email: state.email,
    isAdmin: state.isAdmin, persisted: state.persisted, sessionExp: state.sessionExp
  });
  try {
    if (state.persisted || isPWA()) { localStorage.setItem(TOKEN_KEY, rec); sessionStorage.removeItem(TOKEN_KEY); }
    else { sessionStorage.setItem(TOKEN_KEY, rec); localStorage.removeItem(TOKEN_KEY); }
    if (state.persisted) localStorage.setItem('et_persist', '1');
    else localStorage.removeItem('et_persist');
  } catch { }
}
function readTokenCache() {
  try {
    const raw = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function clearTokenCache() {
  try {
    localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem('et_persist'); sessionStorage.removeItem(ALLOW_KEY);
  } catch { }
}
function saveDataCache() {
  if (!state.email || !state.sheetId) return;
  try {
    localStorage.setItem('et_cache:' + state.email, JSON.stringify({
      sheetId: state.sheetId, gids: state.gids, cats: state.cats, txs: state.txs
    }));
  } catch { }
}
function loadDataCache(email) {
  if (!email) return false;
  try {
    const raw = localStorage.getItem('et_cache:' + email);
    if (!raw) return false;
    const d = JSON.parse(raw);
    if (!d?.sheetId) return false;
    state.sheetId = d.sheetId; state.gids = d.gids || {};
    state.cats = Array.isArray(d.cats) ? d.cats : [];
    state.txs = Array.isArray(d.txs) ? d.txs : [];
    $('sheetlink').href = 'https://docs.google.com/spreadsheets/d/' + state.sheetId;
    return true;
  } catch { return false; }
}

/* ---------- Allowlist & Admin API ---------- */
async function verifyAllowlist(token, { fresh = false } = {}) {
  if (window.ALLOWLIST_ENABLED === false) {
    return { allowed: true, isAdmin: false, bypass: true };
  }
  if (!fresh && state.email) {
    try {
      const c = JSON.parse(sessionStorage.getItem(ALLOW_KEY) || 'null');
      if (c && c.email === state.email && c.exp > Date.now() && (!c.isAdmin || state.admin)) {
        return { allowed: true, isAdmin: c.isAdmin, cached: true };
      }
    } catch { }
  }
  let r;
  try {
    r = await fetch('/api/allowlist' + (fresh ? '?fresh=1' : ''), {
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'same-origin'
    });
  } catch {
    return { allowed: true, isAdmin: false, unavailable: true };
  }
  if (r.status === 404 || r.status === 405) return { allowed: true, isAdmin: false, unavailable: true };
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('Session expired. Please sign in again.');
  if (!r.ok) throw new Error(d.error || 'Could not check allowlist');
  if (d.isAdmin) state.admin = d;
  if (d.allowed && state.email) {
    try { sessionStorage.setItem(ALLOW_KEY, JSON.stringify({ email: state.email, isAdmin: Boolean(d.isAdmin), exp: Date.now() + 10 * 60 * 1000 })); } catch { }
  }
  return d;
}
async function adminApi(method, body) {
  if (!state.token || Date.now() > state.exp) {
    const ok = await refreshPersistentSession();
    if (!ok) { sessionExpired(); throw new Error('Session expired. Please sign in again.'); }
  }
  const r = await fetch('/api/allowlist', {
    method,
    headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { sessionExpired(); throw new Error('Session expired. Please sign in again.'); }
  if (!r.ok) throw new Error(d.error || 'Admin request failed');
  state.admin = { ...(state.admin || {}), enabled: d.enabled, users: d.users };
  return d;
}

function handleAccessDenied(email) {
  const bad = email || state.email || 'this account';
  if (state.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(state.token, () => {});
  clearTokenCache();
  if (email) try { localStorage.removeItem('et_cache:' + email); } catch { }
  Object.assign(state, { token: null, exp: 0, sheetId: null, txs: [], cats: [], isAdmin: false, admin: null, persisted: false, sessionExp: 0 });
  showApp(false);
  $('loginMsg').textContent = `Access restricted for ${bad}. Ask the admin to allowlist your email.`;
}

/* ---------- Auth ---------- */
async function probeServer() {
  try {
    const r = await fetch('/api/auth', { credentials: 'same-origin' });
    if (r.ok) state.serverCaps = await r.json();
  } catch { }
  if (state.serverCaps.persistent) {
    $('rememberWrap').classList.remove('hidden');
    $('rememberMe').checked = isPWA() || localStorage.getItem('et_persist') === '1';
  }
}
async function refreshPersistentSession() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const r = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'refresh' })
      });
      if (r.status === 403) {
        const d = await r.json().catch(() => ({}));
        handleAccessDenied(d.email);
        return false;
      }
      if (!r.ok) {
        localStorage.removeItem('et_persist');
        return false;
      }
      const d = await r.json();
      state.token = d.access_token;
      state.exp = Date.now() + ((d.expires_in || 3600) - 60) * 1000;
      if (d.email && d.email !== state.email) { state.sheetId = null; state.txs = []; state.cats = []; }
      state.email = d.email || state.email;
      localStorage.lastEmail = state.email;
      state.isAdmin = Boolean(d.isAdmin);
      state.persisted = true;
      state.sessionExp = d.sessionExp || 0;
      if (d.isAdmin && d.allowlist) state.admin = { ...d.allowlist, allowed: true, isAdmin: true };
      saveTokenCache();
      try { sessionStorage.setItem(ALLOW_KEY, JSON.stringify({ email: state.email, isAdmin: state.isAdmin, exp: Date.now() + 10 * 60 * 1000 })); } catch { }
      return true;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function restoreSession() {
  const cached = readTokenCache();
  if (cached?.token && cached.exp > Date.now() + 60_000 && cached.email) {
    Object.assign(state, {
      token: cached.token, exp: cached.exp, email: cached.email,
      isAdmin: Boolean(cached.isAdmin), persisted: Boolean(cached.persisted), sessionExp: cached.sessionExp || 0
    });
    const hadCache = loadDataCache(state.email);
    showApp(true);
    if (hadCache) render();
    loading(true);
    try {
      const check = await verifyAllowlist(state.token);
      if (!check.allowed) { handleAccessDenied(state.email); return; }
      state.isAdmin = Boolean(check.isAdmin || state.isAdmin);
      if (!state.sheetId) await ensureSheet();
      await load();
    } catch (e) {
      if (!state.token) return;
      toast(e.message, true);
    } finally { loading(false); }
    return;
  }

  if (localStorage.getItem('et_persist') === '1') {
    const hadCache = loadDataCache(state.email);
    loading(true);
    const ok = await refreshPersistentSession();
    if (ok) {
      showApp(true);
      if (hadCache) render();
      try {
        if (!state.sheetId) await ensureSheet();
        await load();
      } catch (e) { toast(e.message, true); }
      finally { loading(false); }
      return;
    }
    loading(false);
    if (state.email && !$('loginMsg').textContent) {
      $('loginMsg').textContent = 'Session expired — tap Continue to sign in again.';
    }
  }
}

function initAuth() {
  if (!window.CLIENT_ID || CLIENT_ID.startsWith('YOUR_')) { $('loginMsg').textContent = 'Set CLIENT_ID in config.js (see README).'; return; }
  if (state.email) { $('signin').textContent = 'Continue as ' + state.email; $('otherAcct').classList.remove('hidden'); }
  probeServer().then(restoreSession);
  const t = setInterval(() => {
    if (!window.google?.accounts?.oauth2) return;
    clearInterval(t);
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPES, callback: onToken,
      error_callback: e => toast(e?.type === 'popup_closed' ? 'Sign-in cancelled' : (e?.message || 'Sign-in failed'), true)
    });
    if (google.accounts.oauth2.initCodeClient) {
      codeClient = google.accounts.oauth2.initCodeClient({
        client_id: CLIENT_ID, scope: SCOPES, ux_mode: 'popup', callback: onAuthCode,
        error_callback: e => toast(e?.type === 'popup_closed' ? 'Sign-in cancelled' : (e?.message || 'Sign-in failed'), true)
      });
    }
    $('signin').disabled = false;
  }, 100);
}
function signIn(forceChooser) {
  $('loginMsg').textContent = '';
  if (state.serverCaps.persistent && $('rememberMe').checked && codeClient) {
    return codeClient.requestCode();
  }
  if (!tokenClient) return;
  const opts = forceChooser || !state.email ? { prompt: 'select_account' } : { prompt: '', login_hint: state.email };
  tokenClient.requestAccessToken(opts);
}
async function onAuthCode(r) {
  if (r.error) return toast(r.error_description || r.error, true);
  if (!r.code) return toast('Sign-in failed', true);
  loading(true);
  try {
    const resp = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ action: 'exchange', code: r.code, remember: $('rememberMe').checked })
    });
    const d = await resp.json().catch(() => ({}));
    if (resp.status === 403 && d.error === 'not_allowed') { handleAccessDenied(d.email); return; }
    if (!resp.ok) throw new Error(d.error || 'Could not complete sign-in');
    await finishSignIn(d);
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
async function onToken(r) {
  if (r.error) return toast(r.error_description || r.error, true);
  if (!google.accounts.oauth2.hasGrantedAllScopes(r, DRIVE_SCOPE)) return toast('Please allow access to files created by this app.', true);
  const access_token = r.access_token, expires_in = r.expires_in || 3600;
  loading(true);
  try {
    const u = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + access_token } }).then(x => x.json());
    const email = (u.email || state.email || '').toLowerCase();
    if (email && email !== state.email) { state.sheetId = null; state.txs = []; state.cats = []; }
    state.token = access_token; state.exp = Date.now() + (expires_in - 60) * 1000; state.email = email;
    const check = await verifyAllowlist(access_token, { fresh: true });
    if (!check.allowed) { handleAccessDenied(email); return; }
    await finishSignIn({
      access_token, expires_in, email, isAdmin: Boolean(check.isAdmin),
      persisted: false, sessionExp: 0, allowlist: check.isAdmin ? check : null
    });
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
async function finishSignIn(d) {
  if (d.email && d.email !== state.email) { state.sheetId = null; state.txs = []; state.cats = []; }
  state.token = d.access_token;
  state.exp = Date.now() + ((d.expires_in || 3600) - 60) * 1000;
  state.email = d.email || state.email;
  localStorage.lastEmail = state.email;
  state.isAdmin = Boolean(d.isAdmin);
  state.persisted = Boolean(d.persisted);
  state.sessionExp = d.sessionExp || 0;
  if (d.isAdmin && d.allowlist) state.admin = { ...d.allowlist, allowed: true, isAdmin: true };
  saveTokenCache();
  loadDataCache(state.email);
  showApp(true);
  if (!state.sheetId) await ensureSheet();
  await load();
}
function showApp(on) {
  $('login').classList.toggle('hidden', on);
  ['app', 'tabs'].forEach(id => $(id).classList.toggle('hidden', !on));
  if (!on) { state.selecting = false; state.sel.clear(); document.body.classList.remove('selecting'); $('bulkBar').classList.add('hidden'); }
  $('fab').classList.toggle('hidden', !on || state.selecting || !['overview', 'analytics'].includes(state.view));
  if (!on && state.email) { $('signin').textContent = 'Continue as ' + state.email; $('otherAcct').classList.remove('hidden'); }
  $('who').textContent = state.email;
}
function sessionExpired() {
  state.token = null; state.exp = 0;
  clearTokenCache();
  showApp(false);
  $('loginMsg').textContent = 'Session expired — tap Continue to keep going.';
}
function signOut() {
  if (state.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(state.token, () => {});
  if (state.email) try { localStorage.removeItem('et_cache:' + state.email); } catch { }
  clearTokenCache();
  fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ action: 'logout' }) }).catch(() => {});
  Object.assign(state, { token: null, exp: 0, sheetId: null, txs: [], cats: [], selecting: false, isAdmin: false, admin: null, persisted: false, sessionExp: 0 });
  state.sel.clear();
  localStorage.removeItem('lastEmail'); state.email = '';
  $('signin').textContent = 'Sign in with Google'; $('otherAcct').classList.add('hidden'); $('loginMsg').textContent = '';
  showApp(false);
}

/* ---------- Sheets API ---------- */
async function api(url, opts = {}, retried = false) {
  if (!state.token || Date.now() > state.exp) {
    if ((state.persisted || localStorage.getItem('et_persist') === '1') && await refreshPersistentSession()) {
      // refreshed silently
    } else {
      sessionExpired();
      throw new Error('Session expired. Please continue to sign in again.');
    }
  }
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' } });
  if (r.status === 401) {
    if (!retried && (state.persisted || localStorage.getItem('et_persist') === '1') && await refreshPersistentSession()) {
      return api(url, opts, true);
    }
    sessionExpired();
    throw new Error('Session expired. Please continue to sign in again.');
  }
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error.message; } catch { } throw new Error(m); }
  return r.json();
}
async function ensureSheet() {
  const key = 'sheet:' + state.email;
  let id = localStorage.getItem(key);
  if (id) { try { await api(S + id + '?fields=spreadsheetId'); } catch { id = null; } }
  if (!id) {
    const q = encodeURIComponent(`name='${TITLE}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`);
    const found = await api('https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id)&orderBy=createdTime');
    if (found.files.length) id = found.files[0].id;
    else {
      const c = await api(S, { method: 'POST', body: JSON.stringify({ properties: { title: TITLE }, sheets: [{ properties: { title: 'Transactions' } }, { properties: { title: 'Categories' } }] }) });
      id = c.spreadsheetId;
      await api(`${S}${id}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: [
        { range: 'Transactions!A1:F1', values: [['ID', 'Date', 'Type', 'Category', 'Amount', 'Note']] },
        { range: 'Categories!A1:A6', values: [['Name'], ['Food'], ['Transport'], ['Shopping'], ['Bills'], ['Salary']] }] }) });
    }
    localStorage.setItem(key, id);
  }
  state.sheetId = id;
  const meta = await api(`${S}${id}?fields=sheets.properties(sheetId,title)`);
  meta.sheets.forEach(s => state.gids[s.properties.title] = s.properties.sheetId);
  $('sheetlink').href = 'https://docs.google.com/spreadsheets/d/' + id;
}
async function load(rerender = true) {
  const d = await api(`${S}${state.sheetId}/values:batchGet?ranges=Categories!A2:A&ranges=Transactions!A2:G`);
  state.cats = (d.valueRanges[0].values || []).map((r, i) => ({ name: String(r[0] || '').trim(), row: i + 2 })).filter(c => c.name);
  state.txs = (d.valueRanges[1].values || []).map((r, i) => ({
    row: i + 2, id: r[0] || 'row' + (i + 2), date: r[1] || '', type: r[2] === 'input' ? 'input' : 'output',
    cat: r[3] || 'Uncategorized', amt: parseFloat(r[4]) || 0, note: r[5] || '', ref: r[6] || ''
  })).filter(t => t.date);
  saveDataCache();
  if (rerender) render();
}
/** Deletes 1-based sheet rows safely in one batchUpdate (descending contiguous ranges avoid row-shift bugs). */
async function deleteRows(sheet, rows) {
  const sorted = [...new Set(rows.filter(r => Number.isInteger(r) && r >= 2))].sort((a, b) => b - a);
  if (!sorted.length) return;
  const gid = state.gids[sheet], requests = [];
  let end = sorted[0], start = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    if (i < sorted.length && sorted[i] === start - 1) start = sorted[i];
    else {
      requests.push({ deleteDimension: { range: { sheetId: gid, dimension: 'ROWS', startIndex: start - 1, endIndex: end } } });
      if (i < sorted.length) end = start = sorted[i];
    }
  }
  await api(`${S}${state.sheetId}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests }) });
}
const deleteRow = (sheet, row) => deleteRows(sheet, [row]);

/* ---------- Aggregation ---------- */
const monthTx = m => state.txs.filter(t => t.date.startsWith(m));
function totals(list) { let inc = 0, exp = 0; for (const t of list) t.type === 'input' ? inc += t.amt : exp += t.amt; return { inc, exp, bal: inc - exp }; }
function byCat(list, type) { const m = new Map(); for (const t of list) if (t.type === type) m.set(t.cat, (m.get(t.cat) || 0) + t.amt); return m; }
/** Change badge from old → cur. lowerIsBetter: true for expenses (spending less = green). */
function badge(old, cur, lowerIsBetter) {
  if (!old && !cur) return '';
  if (!old) return `<span class="chg ${lowerIsBetter ? 'bad' : 'good'}">new</span>`;
  const p = (cur - old) / Math.abs(old) * 100;
  if (Math.abs(p) < 0.05) return '<span class="chg">0%</span>';
  const up = p > 0, good = lowerIsBetter ? !up : up;
  return `<span class="chg ${good ? 'good' : 'bad'}">${up ? '▲' : '▼'} ${Math.abs(p).toFixed(Math.abs(p) < 10 ? 1 : 0)}%</span>`;
}

/* ---------- Charts (dependency-free) ---------- */
function donut(entries) {
  const total = entries.reduce((a, [, v]) => a + v, 0);
  if (!total) return '<p class="empty">Nothing recorded this month</p>';
  const R = 46, C = 2 * Math.PI * R, gap = entries.length > 1 ? 1.2 : 0; let off = 0;
  const segs = entries.map(([k, v]) => {
    const len = v / total * C, s = `<circle r="${R}" cx="60" cy="60" fill="none" stroke="${colorFor(k)}" stroke-width="16" stroke-dasharray="${Math.max(len - gap, .5)} ${C}" stroke-dashoffset="${-off}"><title>${esc(k)}: ${fmt(v)}</title></circle>`;
    off += len; return s;
  }).join('');
  return `<div class="donut"><svg viewBox="0 0 120 120" role="img"><g transform="rotate(-90 60 60)">${segs}</g>
    <text x="60" y="55" class="d-lbl">Total</text><text x="60" y="71" class="d-val">${compact(total)}</text></svg>
    <ul class="legend">${entries.map(([k, v]) => `<li><span class="dot" style="background:${colorFor(k)}"></span><span>${esc(k)}</span><b>${fmt(v)}</b><small>${(v / total * 100).toFixed(1)}%</small></li>`).join('')}</ul></div>`;
}
/** cols: [{label, key?, active?, cls?, vals:[{v, cls, title}]}] */
function bars(cols) {
  const max = Math.max(0, ...cols.flatMap(c => c.vals.map(x => x.v)));
  return `<div class="bars">${max ? `<span class="ymax">${compact(max)}</span>` : ''}${cols.map(c =>
    `<div class="bcol ${c.active ? 'active' : ''} ${c.cls || ''}" ${c.key ? `data-month="${c.key}"` : ''}><div class="bstack">${c.vals.map(x =>
      `<i class="${x.cls || ''}" style="height:${max ? x.v / max * 100 : 0}%" title="${esc(x.title)}"></i>`).join('')}</div><span>${c.label}</span></div>`).join('')}</div>`;
}
/** Per-category comparison of month mA (base) vs mB. */
function compareRows(mA, mB, type) {
  const a = byCat(monthTx(mA), type), b = byCat(monthTx(mB), type);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => Math.max(b.get(y) || 0, a.get(y) || 0) - Math.max(b.get(x) || 0, a.get(x) || 0));
  if (!keys.length) return '<p class="empty">No data for these months</p>';
  const max = Math.max(...keys.flatMap(k => [a.get(k) || 0, b.get(k) || 0]));
  return `<div class="cmp-legend"><span><i class="sw a"></i>${monthName(mA, 1)}</span><span><i class="sw b"></i>${monthName(mB, 1)}</span></div>` +
    keys.map(k => {
      const va = a.get(k) || 0, vb = b.get(k) || 0, d = vb - va;
      return `<div class="crow"><div class="crow-h"><span class="dot" style="background:${colorFor(k)}"></span><b>${esc(k)}</b>
        <small>${fmt(va)} → ${fmt(vb)}${d ? ` (${d > 0 ? '+' : '−'}${fmt(Math.abs(d))})` : ''}</small>${badge(va, vb, type === 'output')}</div>
        <div class="cbar a" style="width:${va / max * 100}%"></div><div class="cbar b" style="width:${vb / max * 100}%"></div></div>`;
    }).join('');
}
const stat = (label, val, cls, sub) => `<div class="stat"><span>${label}</span><b class="${cls}">${fmt(val)}</b><small>${sub || '&nbsp;'}</small></div>`;

/* ---------- Render ---------- */
function render() {
  saveDataCache();
  $('monthText').textContent = monthName(state.month);
  $('monthInput').value = state.month;
  const catOpts = state.cats.map(c => `<option>${esc(c.name)}</option>`).join('') + '<option value="__new">+ New category…</option>';
  $('category').innerHTML = catOpts;
  const prevBulk = $('bulkCat').value;
  $('bulkCat').innerHTML = '<option value="">Change category…</option>' + catOpts;
  if (prevBulk && prevBulk !== '__new' && state.cats.some(c => c.name === prevBulk)) $('bulkCat').value = prevBulk;
  ({ overview: renderOverview, analytics: renderAnalytics, compare: renderCompare, manage: renderManage })[state.view]();
}
function renderOverview() {
  const list = monthTx(state.month).sort((a, b) => b.date.localeCompare(a.date) || (b.row || 0) - (a.row || 0));
  const visible = new Set(list.map(x => x.id));
  for (const id of [...state.sel]) if (!visible.has(id)) state.sel.delete(id);
  if (!list.length && state.selecting) { state.selecting = false; state.sel.clear(); }

  const t = totals(list), p = totals(monthTx(shiftMonth(state.month, -1)));
  const vs = '<span>vs last mo.</span>';
  $('stats').innerHTML = stat('Income', t.inc, 'in', badge(p.inc, t.inc, false) && badge(p.inc, t.inc, false) + vs)
    + stat('Expenses', t.exp, 'out', badge(p.exp, t.exp, true) && badge(p.exp, t.exp, true) + vs)
    + stat('Balance', t.bal, t.bal >= 0 ? 'in' : 'out', t.inc ? `${Math.round((t.bal / t.inc) * 100)}% saved` : '');
  $('txCount').textContent = list.length ? list.length + ' items' : '';
  $('selectBtn').classList.toggle('hidden', !list.length);
  $('selectBtn').textContent = state.selecting ? 'Done' : 'Select';
  $('selAllWrap').classList.toggle('hidden', !state.selecting || !list.length);

  const groups = new Map();
  for (const x of list) { if (!groups.has(x.date)) groups.set(x.date, []); groups.get(x.date).push(x); }
  const td = today(), yd = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); })();
  let html = '';
  for (const [date, items] of groups) {
    const d = new Date(date + 'T00:00'), net = totals(items);
    const main = date === td ? 'Today' : date === yd ? 'Yesterday' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: date.slice(0, 4) === td.slice(0, 4) ? undefined : 'numeric' });
    const dayHead = state.selecting
      ? `<label class="dd"><input type="checkbox" class="day-chk" data-date="${esc(date)}" aria-label="Select ${esc(main)}">${main}<span>${d.toLocaleDateString(undefined, { weekday: 'long' })}</span></label>`
      : `<span class="dd">${main}<span>${d.toLocaleDateString(undefined, { weekday: 'long' })}</span></span>`;
    html += `<li class="day-group"><div class="day-h">${dayHead}
      <small>${net.inc ? `<span class="in">+${fmt(net.inc)}</span> ` : ''}${net.exp ? `<span class="out">−${fmt(net.exp)}</span>` : ''}</small></div><ul class="tx-list">`;
    for (const x of items) {
      const c = colorFor(x.cat), inc = x.type === 'input', picked = state.selecting && state.sel.has(x.id);
      html += `<li class="tx${picked ? ' selected' : ''}" data-id="${esc(x.id)}" role="button" tabindex="0" aria-label="${state.selecting ? 'Toggle selection' : 'Edit'}">${state.selecting ? `<input type="checkbox" class="tx-chk" aria-label="Select" ${picked ? 'checked' : ''}>` : ''}<span class="badge" style="background:${c}22;color:${c}">${esc(x.cat.charAt(0).toUpperCase())}</span>
        <div class="tx-main"><b>${esc(x.cat)}</b><small>${esc(x.note) || (inc ? 'Income' : 'Expense')}</small></div>
        <span class="amt ${inc ? 'in' : 'out'}">${inc ? '+' : '−'}${fmt(x.amt)}</span>${state.selecting ? '' : '<span class="chev">›</span>'}</li>`;
    }
    html += '</ul></li>';
  }
  $('txList').innerHTML = html || '<li class="empty">No transactions in this month.<br>Tap + to add one.</li>';
  syncBulkUI(list);
}
function syncBulkUI(list = monthTx(state.month)) {
  const on = state.selecting && state.view === 'overview' && list.length > 0;
  document.body.classList.toggle('selecting', on);
  $('bulkBar').classList.toggle('hidden', !on);
  $('fab').classList.toggle('hidden', on || !state.token || !['overview', 'analytics'].includes(state.view));
  if (!on) return;
  const n = state.sel.size, cat = $('bulkCat').value;
  $('bulkCount').textContent = `${n} selected`;
  $('bulkClear').classList.toggle('hidden', !n);
  $('bulkDel').disabled = !n;
  $('bulkMove').disabled = !n || !cat || cat === '__new';
  $('selAll').checked = n === list.length;
  $('selAll').indeterminate = n > 0 && n < list.length;
  $('txList').querySelectorAll('.tx').forEach(li => {
    const picked = state.sel.has(li.dataset.id);
    li.classList.toggle('selected', picked);
    const cb = li.querySelector('.tx-chk'); if (cb) cb.checked = picked;
  });
  const byDate = new Map();
  for (const x of list) { if (!byDate.has(x.date)) byDate.set(x.date, []); byDate.get(x.date).push(x.id); }
  $('txList').querySelectorAll('.day-chk').forEach(cb => {
    const ids = byDate.get(cb.dataset.date) || [], hit = ids.filter(id => state.sel.has(id)).length;
    cb.checked = hit === ids.length && ids.length > 0;
    cb.indeterminate = hit > 0 && hit < ids.length;
  });
}
function setSelecting(on) {
  state.selecting = Boolean(on);
  if (!state.selecting) { state.sel.clear(); $('bulkCat').value = ''; }
  render();
}
function renderAnalytics() {
  const m = state.month, list = monthTx(m), prev = shiftMonth(m, -1);
  $('pie').innerHTML = donut([...byCat(list, state.pieType)].sort((a, b) => b[1] - a[1]));
  $('prevLabel').textContent = monthName(prev, 1);
  $('changes').innerHTML = compareRows(prev, m, 'output');
  const y = m.slice(0, 4); $('yearLabel').textContent = y;
  $('hist').innerHTML = bars(Array.from({ length: 12 }, (_, i) => {
    const key = `${y}-${p2(i + 1)}`, t = totals(monthTx(key)), lbl = new Date(+y, i, 1).toLocaleString(undefined, { month: 'short' });
    return { key, label: lbl, active: key === m, vals: [{ v: t.inc, cls: 'inc', title: `${lbl} income: ${fmt(t.inc)}` }, { v: t.exp, cls: 'exp', title: `${lbl} expense: ${fmt(t.exp)}` }] };
  }));
  const [yy, mm] = m.split('-').map(Number), days = new Date(yy, mm, 0).getDate(), perDay = Array(days).fill(0), td = today();
  list.forEach(t => { if (t.type === 'output') perDay[+t.date.slice(8, 10) - 1] += t.amt; });
  $('daily').className = 'daily';
  $('daily').innerHTML = bars(perDay.map((v, i) => ({
    label: (i === 0 || (i + 1) % 5 === 0) ? i + 1 : '', cls: `${m}-${p2(i + 1)}` === td ? 'today' : '',
    vals: [{ v, title: `${i + 1} ${monthName(m, 1)}: ${fmt(v)}` }]
  })));
}
function renderCompare() {
  if (!state.cmpB) { state.cmpB = state.month; state.cmpA = shiftMonth(state.month, -12); }
  $('cmpA').value = state.cmpA; $('cmpB').value = state.cmpB;
  const a = totals(monthTx(state.cmpA)), b = totals(monthTx(state.cmpB)), an = monthName(state.cmpA, 1);
  $('cmpStats').innerHTML = stat('Income', b.inc, 'in', badge(a.inc, b.inc, false) + `<span>${an}: ${compact(a.inc)}</span>`)
    + stat('Expenses', b.exp, 'out', badge(a.exp, b.exp, true) + `<span>${an}: ${compact(a.exp)}</span>`)
    + stat('Balance', b.bal, b.bal >= 0 ? 'in' : 'out', `<span>${an}: ${compact(a.bal)}</span>`);
  $('cmpExp').innerHTML = compareRows(state.cmpA, state.cmpB, 'output');
  $('cmpInc').innerHTML = compareRows(state.cmpA, state.cmpB, 'input');
}
function renderManage() {
  const counts = {}; state.txs.forEach(t => counts[t.cat] = (counts[t.cat] || 0) + 1);
  $('catList').innerHTML = state.cats.map(c => `<li><span class="dot" style="background:${colorFor(c.name)}"></span><span class="n">${esc(c.name)}</span>
    <small>${counts[c.name] || 0} txns</small><button class="del" data-cat="${esc(c.name)}" aria-label="Delete category">✕</button></li>`).join('') || '<li class="empty">No categories yet</li>';
  $('who').textContent = state.email;
  $('sessionInfo').textContent = state.persisted && state.sessionExp
    ? `Persistent session active · expires ${new Date(state.sessionExp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
    : (isPWA() ? 'Cached for 1 hour (set GOOGLE_CLIENT_SECRET in Vercel for 30-day login)' : '');
  renderAdmin();
}
function renderAdmin() {
  const card = $('adminCard');
  if (!state.isAdmin) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const adm = state.admin || { enabled: false, users: [state.email], envDisabled: false, storageConfigured: false, adminEmail: state.email };
  const bypassed = window.ALLOWLIST_ENABLED === false;
  const status = $('admStatus');
  if (bypassed) { status.textContent = 'Bypassed (config.js)'; status.className = 'pill off'; }
  else if (adm.envDisabled) { status.textContent = 'Disabled (env)'; status.className = 'pill off'; }
  else if (!adm.storageConfigured) { status.textContent = 'Setup needed'; status.className = 'pill off'; }
  else if (adm.enabled) { status.textContent = 'Active'; status.className = 'pill on'; }
  else { status.textContent = 'Disabled'; status.className = 'pill off'; }

  const canEdit = !bypassed && !adm.envDisabled && adm.storageConfigured;
  $('admToggle').checked = Boolean(adm.enabled && canEdit);
  $('admToggle').disabled = !canEdit;
  $('admEmail').disabled = !canEdit;
  $('admAddBtn').disabled = !canEdit;

  const notice = $('admNotice');
  if (bypassed) {
    notice.textContent = 'Allowlist checks are bypassed via ALLOWLIST_ENABLED = false in config.js (0 Vercel API calls).';
    notice.classList.remove('hidden');
  } else if (adm.envDisabled) {
    notice.textContent = 'Allowlist is disabled via ALLOWLIST_DISABLED=1 in Vercel Environment Variables (0 Blob reads). Remove it to re-enable.';
    notice.classList.remove('hidden');
  } else if (!adm.storageConfigured) {
    notice.textContent = 'Connect a Private Blob store in Vercel → Storage to manage allowlisted emails here.';
    notice.classList.remove('hidden');
  } else {
    notice.classList.add('hidden');
  }

  const admins = new Set((adm.adminEmails || [state.email]).map(e => e.toLowerCase()));
  $('admList').innerHTML = (adm.users || []).map(u => {
    const isSelf = admins.has(u.toLowerCase());
    return `<li><span class="dot" style="background:${isSelf ? 'var(--pri)' : 'var(--in)'}"></span><span class="n">${esc(u)}</span>
      ${isSelf ? '<span class="tag">Admin</span>' : `<button class="del" data-allow="${esc(u)}" aria-label="Remove ${esc(u)}" ${canEdit ? '' : 'disabled'}>✕</button>`}</li>`;
  }).join('') || '<li class="empty">No allowlisted users</li>';
}
function setView(v) {
  state.view = v;
  state.selecting = false; state.sel.clear(); $('bulkCat').value = '';
  document.body.classList.remove('selecting'); $('bulkBar').classList.add('hidden');
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('hidden', s.dataset.view !== v));
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === v));
  $('monthBar').classList.toggle('hidden', !['overview', 'analytics'].includes(v));
  $('fab').classList.toggle('hidden', !['overview', 'analytics'].includes(v));
  scrollTo({ top: 0 });
  render();
}
function setMonth(m) {
  if (!validMonth(m)) return;
  state.month = m; state.selecting = false; state.sel.clear(); $('bulkCat').value = '';
  render();
}

/* ---------- Actions ---------- */
async function addCategory(name, quiet) {
  name = name.trim().replace(/\s+/g, ' ');
  if (!name) return false;
  if (state.cats.some(c => c.name.toLowerCase() === name.toLowerCase())) { toast('Category already exists', true); return false; }
  loading(true);
  try {
    await api(`${S}${state.sheetId}/values/Categories!A:A:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: [[name]] }) });
    state.cats.push({ name, row: null }); render(); if (!quiet) toast('Category added'); return true;
  } catch (e) { toast(e.message, true); return false; } finally { loading(false); }
}
let editing = null;
/** Opens the transaction sheet. Pass a transaction to edit it, or nothing to add a new one. */
function openTx(tx) {
  if (!state.cats.length) { toast('Add a category first'); return setView('manage'); }
  editing = tx || null;
  $('txform').reset();
  $('txTitle').textContent = tx ? 'Edit transaction' : 'New transaction';
  $('delTx').classList.toggle('hidden', !tx);
  if (tx) {
    if (![...$('category').options].some(o => o.value === tx.cat)) $('category').insertAdjacentHTML('afterbegin', `<option>${esc(tx.cat)}</option>`);
    document.querySelector(`input[name=nature][value=${tx.type}]`).checked = true;
    $('amount').value = tx.amt; $('category').value = tx.cat; $('date').value = tx.date; $('note').value = tx.note;
  } else {
    $('date').value = state.month === today().slice(0, 7) ? today() : state.month + '-01';
  }
  $('txDialog').showModal();
  if (!tx) setTimeout(() => $('amount').focus(), 50);
}
const openAdd = () => openTx();

/* ---------- Statement import ---------- */
// Keyword → candidate category names (used only if you have a category with that name).
const RULES = [
  [/swiggy|zomato|restaurant|caf[eé]|dosa|sweets|bhog|bakery|pizza|burger|kitchen|dhaba|biryani|\btea\b|chai|food/i, ['food', 'food & dining', 'dining', 'eating out']],
  [/mart\b|store|bazaar|grocer|super ?market|kirana|dmart|blinkit|zepto|bigbasket|instamart/i, ['groceries', 'grocery', 'shopping']],
  [/amazon|flipkart|myntra|ajio|meesho|cut piece|fashion|cloth|textile|electricals|electronics/i, ['shopping']],
  [/petrol|fuel|service station|filling|petroleum|indian oil|uber|\bola\b|rapido|metro|irctc|railway|parking|fastag|transport/i, ['transport', 'fuel', 'travel']],
  [/medic|pharma|chemist|hospital|clinic|apollo|diagnostic|health/i, ['health', 'medical', 'medicine']],
  [/cinepolis|pvr|inox|cinema|movie|bookmyshow|netflix|spotify|hotstar/i, ['entertainment', 'movies']],
  [/recharge|jio|airtel|vodafone|docomo|bsnl|electricity|broadband|\bbill|google/i, ['bills', 'utilities', 'recharge', 'subscriptions']],
  [/rent\b|landlord/i, ['rent']]
];
function guessCategory(row) {
  const names = state.cats.map(c => c.name), find = n => names.find(x => x.toLowerCase() === n);
  const m = row.merchant.toLowerCase();
  // 1) Same merchant used before → reuse that category (learns from your edits).
  const prev = [...state.txs].reverse().find(t => t.note && t.note.toLowerCase() === m && names.includes(t.cat));
  if (prev) return prev.cat;
  if (row.type === 'input') return find('income') || find('other') || find('salary') || names[0];
  // 2) Keyword rules.
  for (const [re, cands] of RULES) if (re.test(row.merchant)) for (const c of cands) if (find(c)) return find(c);
  return find('other') || find('miscellaneous') || find('uncategorized') || names[0];
}
let importer, imp = null;
async function startImport(file) {
  if (!state.cats.length) return toast('Add a category first', true);
  loading(true);
  try {
    importer = importer || await import('./importer.js');
    const { source, rows } = await importer.parseStatement(file);
    // Unknown merchants go to "Other" rather than a random category.
    if (!state.cats.some(c => /^(other|others|miscellaneous|misc|uncategorized)$/i.test(c.name))) await addCategory('Other', true);
    const existingByLower = new Map(state.cats.map(c => [c.name.toLowerCase(), c.name]));
    const newCatMap = new Map();
    const refs = new Set(state.txs.map(t => t.ref).filter(Boolean));
    const sig = new Set(state.txs.map(t => `${t.date}|${t.amt}|${t.type}|${t.note.toLowerCase()}`));
    imp = {
      source,
      rows: rows.sort((a, b) => b.date.localeCompare(a.date)).map(r => {
        const dup = refs.has(r.ref) || sig.has(`${r.date}|${r.amt}|${r.type}|${r.merchant.toLowerCase()}`);
        let cat;
        if (r.cat) {
          const low = r.cat.toLowerCase();
          if (existingByLower.has(low)) cat = existingByLower.get(low);
          else {
            if (!newCatMap.has(low)) newCatMap.set(low, r.cat);
            cat = newCatMap.get(low);
          }
        } else {
          cat = guessCategory(r);
        }
        return { ...r, cat, dup, sel: !dup && !r.self };
      }),
      newCats: [...newCatMap.values()].sort()
    };
    renderImport(); $('importDialog').showModal();
  } catch (e) { toast(e.message || 'Could not read this file', true); }
  finally { loading(false); $('impFile').value = ''; }
}
function renderImport() {
  const r = imp.rows;
  $('impTitle').textContent = 'Import from ' + imp.source;
  const opts = state.cats.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('')
    + (imp.newCats || []).map(c => `<option value="${esc(c)}">${esc(c)} (new)</option>`).join('');
  $('impBulkCat').innerHTML = '<option value="">Set category for selected…</option>' + opts;
  $('impList').innerHTML = r.map((x, i) => `<li data-i="${i}"><input type="checkbox" aria-label="Select">
    <span class="m">${esc(x.merchant || x.desc)}</span><b class="amt ${x.type === 'input' ? 'in' : 'out'}">${x.type === 'input' ? '+' : '−'}${fmt(x.amt)}</b>
    <span class="meta">${new Date(x.date + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}${x.dup ? '<span class="tag">Already imported</span>' : ''}${x.self ? '<span class="tag warn">Self transfer?</span>' : ''}</span>
    <select aria-label="Category">${opts}</select></li>`).join('');
  $('impList').querySelectorAll('li').forEach((li, i) => { li.querySelector('select').value = r[i].cat; });
  syncImport();
}
function syncImport() {
  const r = imp.rows, sel = r.filter(x => x.sel), n = sel.length, d = r.filter(x => x.dup).length;
  const existing = new Set(state.cats.map(c => c.name.toLowerCase()));
  const toCreate = [...new Set(sel.map(x => x.cat).filter(c => c && !existing.has(c.toLowerCase())))];
  $('impSummary').textContent = `${r.length} transaction${r.length === 1 ? '' : 's'} found`
    + (d ? ` · ${d} already imported` : '')
    + (toCreate.length ? ` · ${toCreate.length} new categor${toCreate.length === 1 ? 'y' : 'ies'} will be added` : '')
    + '. Check the categories, then import.';
  $('impList').querySelectorAll('li').forEach((li, i) => { li.classList.toggle('off', !r[i].sel); li.querySelector('input').checked = r[i].sel; });
  $('impAll').checked = n === r.length; $('impAll').indeterminate = n > 0 && n < r.length;
  $('impGo').textContent = n ? `Import ${n} transaction${n > 1 ? 's' : ''}` : 'Select transactions to import';
  $('impGo').disabled = !n;
}
async function doImport() {
  const rows = imp.rows.filter(x => x.sel); if (!rows.length) return;
  $('impGo').disabled = true; loading(true);
  try {
    // Auto-create any new categories used by selected rows (e.g. from Money Manager) in one batch call.
    const existing = new Set(state.cats.map(c => c.name.toLowerCase()));
    const newCats = [];
    for (const r of rows) {
      const low = (r.cat || '').toLowerCase();
      if (low && !existing.has(low)) { existing.add(low); newCats.push(r.cat); }
    }
    if (newCats.length) {
      await api(`${S}${state.sheetId}/values/Categories!A:A:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
        method: 'POST', body: JSON.stringify({ values: newCats.map(c => [c]) })
      });
    }
    await api(`${S}${state.sheetId}/values/Transactions!G1?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [['Ref']] }) });
    const values = rows.map(r => [crypto.randomUUID(), r.date, r.type, r.cat, r.amt, r.merchant || r.desc, r.ref]);
    await api(`${S}${state.sheetId}/values/Transactions!A:G:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values }) });
    $('importDialog').close();
    await load(false);
    state.month = rows[0].date.slice(0, 7); setView('overview');
    toast(`Imported ${rows.length} transaction${rows.length > 1 ? 's' : ''}` + (newCats.length ? ` (+${newCats.length} categories)` : ''));
  } catch (e) { toast(e.message, true); }
  finally { $('impGo').disabled = false; loading(false); }
}

/* ---------- Events ---------- */
function bind() {
  $('themeBtn').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  $('signin').onclick = () => signIn(false);
  $('otherAcct').onclick = () => signIn(true);
  $('logout').onclick = signOut;
  $('tabs').onclick = e => { const b = e.target.closest('button'); if (b) setView(b.dataset.tab); };
  $('prevM').onclick = () => setMonth(shiftMonth(state.month, -1));
  $('nextM').onclick = () => setMonth(shiftMonth(state.month, 1));
  $('monthLabel').onclick = () => {
    const inp = $('monthInput');
    if (inp.type === 'month' && inp.showPicker) { try { return inp.showPicker(); } catch { } }
    const v = prompt('Go to month (YYYY-MM)', state.month); if (v) setMonth(v.trim());
  };
  $('monthInput').onchange = e => setMonth(e.target.value);
  $('pieSeg').onchange = e => { state.pieType = e.target.value; renderAnalytics(); };
  $('hist').onclick = e => { const c = e.target.closest('[data-month]'); if (c) setMonth(c.dataset.month); };
  $('cmpA').onchange = e => { if (validMonth(e.target.value)) { state.cmpA = e.target.value; renderCompare(); } };
  $('cmpB').onchange = e => { if (validMonth(e.target.value)) { state.cmpB = e.target.value; renderCompare(); } };
  $('swapCmp').onclick = () => { [state.cmpA, state.cmpB] = [state.cmpB, state.cmpA]; renderCompare(); };
  $('cmpPresets').onclick = e => { const p = e.target.dataset.p; if (!p) return; state.cmpA = shiftMonth(state.cmpB, p === 'prev' ? -1 : -12); renderCompare(); };

  $('fab').onclick = openAdd;
  $('closeDlg').onclick = () => $('txDialog').close();
  $('txDialog').onclick = e => { if (e.target === $('txDialog')) $('txDialog').close(); };
  $('category').onchange = async e => {
    if (e.target.value !== '__new') return;
    const n = prompt('New category name');
    if (n && await addCategory(n)) $('category').value = n.trim().replace(/\s+/g, ' ');
    else e.target.selectedIndex = 0;
  };
  $('txform').onsubmit = async e => {
    e.preventDefault();
    const cat = $('category').value, amt = parseFloat($('amount').value);
    if (cat === '__new' || !cat) return toast('Choose a category', true);
    if (!(amt > 0)) return toast('Enter an amount', true);
    const data = { date: $('date').value, type: document.querySelector('input[name=nature]:checked').value, cat, amt, note: $('note').value.trim() };
    $('saveTx').disabled = true; loading(true);
    try {
      if (editing) {
        await load(false); // fresh row numbers in case the sheet changed
        const t = state.txs.find(x => x.id === editing.id);
        if (!t) throw new Error('This transaction no longer exists.');
        const id = t.id.startsWith('row') ? crypto.randomUUID() : t.id;
        await api(`${S}${state.sheetId}/values/Transactions!A${t.row}:F${t.row}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [[id, data.date, data.type, data.cat, data.amt, data.note]] }) });
        Object.assign(t, data, { id });
      } else {
        const id = crypto.randomUUID();
        await api(`${S}${state.sheetId}/values/Transactions!A:F:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: [[id, data.date, data.type, data.cat, data.amt, data.note]] }) });
        state.txs.push({ ...data, id, row: null, ref: '' });
      }
      $('txDialog').close();
      if (!data.date.startsWith(state.month)) state.month = data.date.slice(0, 7);
      render(); toast(editing ? 'Updated' : 'Saved');
    } catch (err) { toast(err.message, true); }
    finally { $('saveTx').disabled = false; loading(false); }
  };
  $('delTx').onclick = async () => {
    if (!editing || !confirm('Delete this transaction?')) return;
    loading(true);
    try {
      await load(false);
      const t = state.txs.find(x => x.id === editing.id);
      if (t) await deleteRow('Transactions', t.row);
      state.txs = state.txs.filter(x => x.id !== editing.id);
      $('txDialog').close(); render(); toast('Deleted');
    } catch (err) { toast(err.message, true); } finally { loading(false); }
  };
  const openRow = e => {
    const li = e.target.closest('.tx'); if (!li) return;
    if (state.selecting) {
      if (e.target.matches('input')) return;
      const id = li.dataset.id;
      if (state.sel.has(id)) state.sel.delete(id); else state.sel.add(id);
      syncBulkUI();
      return;
    }
    const t = state.txs.find(x => x.id === li.dataset.id);
    if (t) openTx(t);
  };
  $('txList').onclick = openRow;
  $('txList').onchange = e => {
    if (!state.selecting) return;
    if (e.target.classList.contains('tx-chk')) {
      const li = e.target.closest('.tx'); if (!li) return;
      if (e.target.checked) state.sel.add(li.dataset.id); else state.sel.delete(li.dataset.id);
      syncBulkUI();
    } else if (e.target.classList.contains('day-chk')) {
      const date = e.target.dataset.date;
      for (const x of monthTx(state.month)) if (x.date === date) e.target.checked ? state.sel.add(x.id) : state.sel.delete(x.id);
      syncBulkUI();
    }
  };
  $('txList').onkeydown = e => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRow(e); }
  };

  // Bulk operations
  $('selectBtn').onclick = () => setSelecting(!state.selecting);
  $('selAll').onchange = e => {
    const list = monthTx(state.month);
    if (e.target.checked) list.forEach(x => state.sel.add(x.id)); else state.sel.clear();
    syncBulkUI(list);
  };
  $('bulkClear').onclick = () => { state.sel.clear(); syncBulkUI(); };
  $('bulkCat').onchange = async e => {
    if (e.target.value === '__new') {
      const n = prompt('New category name');
      if (n && await addCategory(n)) $('bulkCat').value = n.trim().replace(/\s+/g, ' ');
      else e.target.value = '';
    }
    syncBulkUI();
  };
  $('bulkMove').onclick = async () => {
    const ids = new Set(state.sel), newCat = $('bulkCat').value;
    if (!ids.size || !newCat || newCat === '__new') return;
    $('bulkMove').disabled = true; $('bulkDel').disabled = true; loading(true);
    try {
      await load(false); // fresh row numbers before bulk update
      const matched = state.txs.filter(t => ids.has(t.id));
      if (!matched.length) throw new Error('Selected transactions no longer exist.');
      const data = matched.map(t => ({ range: `Transactions!D${t.row}`, values: [[newCat]] }));
      await api(`${S}${state.sheetId}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
      matched.forEach(t => t.cat = newCat);
      state.selecting = false; state.sel.clear(); $('bulkCat').value = '';
      render(); toast(`Moved ${matched.length} transaction${matched.length > 1 ? 's' : ''} to ${newCat}`);
    } catch (err) { toast(err.message, true); syncBulkUI(); }
    finally { loading(false); }
  };
  $('bulkDel').onclick = async () => {
    const ids = new Set(state.sel);
    if (!ids.size || !confirm(`Delete ${ids.size} selected transaction${ids.size > 1 ? 's' : ''}? This cannot be undone.`)) return;
    $('bulkMove').disabled = true; $('bulkDel').disabled = true; loading(true);
    try {
      await load(false); // fresh row numbers before deleting
      const matched = state.txs.filter(t => ids.has(t.id));
      if (!matched.length) throw new Error('Selected transactions were already deleted.');
      await deleteRows('Transactions', matched.map(t => t.row));
      const gone = new Set(matched.map(t => t.id));
      state.txs = state.txs.filter(t => !gone.has(t.id));
      state.selecting = false; state.sel.clear(); $('bulkCat').value = '';
      render(); toast(`Deleted ${matched.length} transaction${matched.length > 1 ? 's' : ''}`);
    } catch (err) { toast(err.message, true); syncBulkUI(); }
    finally { loading(false); }
  };
  addEventListener('keydown', e => { if (e.key === 'Escape' && state.selecting && !document.querySelector('dialog[open]')) setSelecting(false); });

  // Statement import
  document.querySelectorAll('[data-imp]').forEach(b => b.onclick = () => {
    const kind = b.dataset.imp;
    $('impFile').accept = kind === 'pdf'
      ? '.pdf,application/pdf'
      : kind === 'xlsx'
        ? '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : '.csv,text/csv,text/comma-separated-values,application/vnd.ms-excel,text/plain';
    $('impFile').click();
  });
  $('impFile').onchange = e => { const f = e.target.files[0]; if (f) startImport(f); };
  $('closeImp').onclick = () => $('importDialog').close();
  $('impAll').onchange = e => { imp.rows.forEach(x => x.sel = e.target.checked); syncImport(); };
  $('impList').onchange = e => {
    const li = e.target.closest('li'); if (!li) return; const x = imp.rows[+li.dataset.i];
    if (e.target.type === 'checkbox') { x.sel = e.target.checked; } else { x.cat = e.target.value; }
    syncImport();
  };
  $('impBulkCat').onchange = e => {
    const v = e.target.value; if (!v) return;
    $('impList').querySelectorAll('li').forEach((li, i) => {
      if (imp.rows[i].sel) { imp.rows[i].cat = v; li.querySelector('select').value = v; }
    });
    e.target.value = '';
    syncImport(); toast('Category applied to selected');
  };
  $('impGo').onclick = doImport;
  $('catform').onsubmit = async e => { e.preventDefault(); if (await addCategory($('newcat').value)) $('newcat').value = ''; };
  $('catList').onclick = async e => {
    const name = e.target.dataset?.cat; if (!name) return;
    const used = state.txs.filter(t => t.cat === name).length;
    if (!confirm(`Delete category "${name}"?` + (used ? `\n${used} existing transactions keep this label.` : ''))) return;
    loading(true);
    try {
      await load();
      const c = state.cats.find(x => x.name === name); if (!c) return;
      await deleteRow('Categories', c.row);
      state.cats = state.cats.filter(x => x.name !== name); render(); toast('Category deleted');
    } catch (err) { toast(err.message, true); } finally { loading(false); }
  };

  // Admin allowlist controls
  $('admRefresh').onclick = async () => {
    loading(true);
    try {
      await verifyAllowlist(state.token, { fresh: true });
      renderAdmin(); toast('Allowlist refreshed');
    } catch (err) { toast(err.message, true); } finally { loading(false); }
  };
  $('admToggle').onchange = async e => {
    const enabled = e.target.checked;
    $('admToggle').disabled = true; loading(true);
    try {
      await adminApi('PATCH', { enabled });
      renderAdmin(); toast(enabled ? 'Allowlist enabled' : 'Allowlist disabled');
    } catch (err) {
      e.target.checked = !enabled;
      toast(err.message, true);
    } finally { $('admToggle').disabled = false; loading(false); }
  };
  $('admForm').onsubmit = async e => {
    e.preventDefault();
    const email = $('admEmail').value.trim().toLowerCase();
    if (!email) return;
    $('admAddBtn').disabled = true; loading(true);
    try {
      await adminApi('POST', { email });
      $('admEmail').value = '';
      renderAdmin(); toast(`Allowlisted ${email}`);
    } catch (err) { toast(err.message, true); }
    finally { $('admAddBtn').disabled = false; loading(false); }
  };
  $('admList').onclick = async e => {
    const email = e.target.dataset?.allow;
    if (!email || !confirm(`Remove ${email} from the allowlist?`)) return;
    loading(true);
    try {
      await adminApi('DELETE', { email });
      renderAdmin(); toast(`Removed ${email}`);
    } catch (err) { toast(err.message, true); } finally { loading(false); }
  };

  // PWA install prompt
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('installBtn').classList.remove('hidden'); });
  $('installBtn').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('installBtn').classList.add('hidden'); };
  addEventListener('appinstalled', () => $('installBtn').classList.add('hidden'));
}

applyTheme(document.documentElement.dataset.theme || 'light');
bind();
initAuth();
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
