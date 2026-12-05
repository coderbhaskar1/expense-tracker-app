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

const state = {
  token: null, exp: 0, sheetId: null, gids: {}, email: localStorage.lastEmail || '',
  cats: [], txs: [], month: ym(new Date()), view: 'overview', pieType: 'output',
  cmpA: null, cmpB: null
};
let tokenClient, deferredInstall;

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

/* ---------- Auth ---------- */
function initAuth() {
  if (!window.CLIENT_ID || CLIENT_ID.startsWith('YOUR_')) { $('loginMsg').textContent = 'Set CLIENT_ID in config.js (see README).'; return; }
  if (state.email) { $('signin').textContent = 'Continue as ' + state.email; $('otherAcct').classList.remove('hidden'); }
  const t = setInterval(() => {
    if (!window.google?.accounts?.oauth2) return;
    clearInterval(t);
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPES, callback: onToken,
      error_callback: e => toast(e?.type === 'popup_closed' ? 'Sign-in cancelled' : (e?.message || 'Sign-in failed'), true)
    });
    $('signin').disabled = false;
  }, 100);
}
function signIn(forceChooser) {
  if (!tokenClient) return;
  const opts = forceChooser || !state.email ? { prompt: 'select_account' } : { prompt: '', login_hint: state.email };
  tokenClient.requestAccessToken(opts);
}
async function onToken(r) {
  if (r.error) return toast(r.error_description || r.error, true);
  if (!google.accounts.oauth2.hasGrantedAllScopes(r, DRIVE_SCOPE)) return toast('Please allow access to files created by this app.', true);
  state.token = r.access_token; state.exp = Date.now() + ((r.expires_in || 3600) - 60) * 1000;
  loading(true);
  try {
    const u = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + state.token } }).then(x => x.json());
    if (u.email && u.email !== state.email) { state.sheetId = null; state.txs = []; state.cats = []; }
    state.email = u.email || state.email; localStorage.lastEmail = state.email;
    showApp(true);
    if (!state.sheetId) await ensureSheet();
    await load();
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
function showApp(on) {
  $('login').classList.toggle('hidden', on);
  ['app', 'tabs'].forEach(id => $(id).classList.toggle('hidden', !on));
  $('fab').classList.toggle('hidden', !on || !['overview', 'analytics'].includes(state.view));
  if (!on && state.email) { $('signin').textContent = 'Continue as ' + state.email; $('otherAcct').classList.remove('hidden'); }
  $('who').textContent = state.email;
}
function sessionExpired() { state.token = null; showApp(false); $('loginMsg').textContent = 'Session expired — tap Continue to keep going.'; }
function signOut() {
  if (state.token) google.accounts.oauth2.revoke(state.token, () => {});
  Object.assign(state, { token: null, sheetId: null, txs: [], cats: [] });
  localStorage.removeItem('lastEmail'); state.email = '';
  $('signin').textContent = 'Sign in with Google'; $('otherAcct').classList.add('hidden'); $('loginMsg').textContent = '';
  showApp(false);
}

/* ---------- Sheets API ---------- */
async function api(url, opts = {}) {
  if (!state.token || Date.now() > state.exp) { sessionExpired(); throw new Error('Session expired. Please continue to sign in again.'); }
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' } });
  if (r.status === 401) { sessionExpired(); throw new Error('Session expired. Please continue to sign in again.'); }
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
async function load() {
  const d = await api(`${S}${state.sheetId}/values:batchGet?ranges=Categories!A2:A&ranges=Transactions!A2:F`);
  state.cats = (d.valueRanges[0].values || []).map((r, i) => ({ name: String(r[0] || '').trim(), row: i + 2 })).filter(c => c.name);
  state.txs = (d.valueRanges[1].values || []).map((r, i) => ({
    row: i + 2, id: r[0] || '', date: r[1] || '', type: r[2] === 'input' ? 'input' : 'output',
    cat: r[3] || 'Uncategorized', amt: parseFloat(r[4]) || 0, note: r[5] || ''
  })).filter(t => t.date);
  render();
}
async function deleteRow(sheet, row) {
  await api(`${S}${state.sheetId}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: [{ deleteDimension: { range: { sheetId: state.gids[sheet], dimension: 'ROWS', startIndex: row - 1, endIndex: row } } }] }) });
}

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
  $('monthText').textContent = monthName(state.month);
  $('monthInput').value = state.month;
  $('category').innerHTML = state.cats.map(c => `<option>${esc(c.name)}</option>`).join('') + '<option value="__new">+ New category…</option>';
  ({ overview: renderOverview, analytics: renderAnalytics, compare: renderCompare, manage: renderManage })[state.view]();
}
function renderOverview() {
  const list = monthTx(state.month).sort((a, b) => b.date.localeCompare(a.date) || b.row - a.row);
  const t = totals(list), p = totals(monthTx(shiftMonth(state.month, -1)));
  const vs = '<span>vs last mo.</span>';
  $('stats').innerHTML = stat('Income', t.inc, 'in', badge(p.inc, t.inc, false) && badge(p.inc, t.inc, false) + vs)
    + stat('Expenses', t.exp, 'out', badge(p.exp, t.exp, true) && badge(p.exp, t.exp, true) + vs)
    + stat('Balance', t.bal, t.bal >= 0 ? 'in' : 'out', t.inc ? `${Math.round((t.bal / t.inc) * 100)}% saved` : '');
  $('txCount').textContent = list.length ? list.length + ' items' : '';
  let html = '', last = '';
  for (const x of list) {
    if (x.date !== last) { last = x.date; html += `<li class="day">${new Date(x.date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</li>`; }
    const c = colorFor(x.cat), inc = x.type === 'input';
    html += `<li class="tx"><span class="badge" style="background:${c}22;color:${c}">${esc(x.cat.charAt(0).toUpperCase())}</span>
      <div class="tx-main"><b>${esc(x.cat)}</b><small>${esc(x.note) || (inc ? 'Income' : 'Expense')}</small></div>
      <span class="amt ${inc ? 'in' : 'out'}">${inc ? '+' : '−'}${fmt(x.amt)}</span>
      <button class="del" data-id="${esc(x.id)}" aria-label="Delete">✕</button></li>`;
  }
  $('txList').innerHTML = html || '<li class="empty">No transactions in this month.<br>Tap + to add one.</li>';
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
}
function setView(v) {
  state.view = v;
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('hidden', s.dataset.view !== v));
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === v));
  $('monthBar').classList.toggle('hidden', !['overview', 'analytics'].includes(v));
  $('fab').classList.toggle('hidden', !['overview', 'analytics'].includes(v));
  scrollTo({ top: 0 });
  render();
}
function setMonth(m) { if (validMonth(m)) { state.month = m; render(); } }

/* ---------- Actions ---------- */
async function addCategory(name) {
  name = name.trim().replace(/\s+/g, ' ');
  if (!name) return false;
  if (state.cats.some(c => c.name.toLowerCase() === name.toLowerCase())) { toast('Category already exists', true); return false; }
  loading(true);
  try {
    await api(`${S}${state.sheetId}/values/Categories!A:A:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: [[name]] }) });
    state.cats.push({ name, row: null }); render(); toast('Category added'); return true;
  } catch (e) { toast(e.message, true); return false; } finally { loading(false); }
}
function openAdd() {
  if (!state.cats.length) { toast('Add a category first'); return setView('manage'); }
  $('txform').reset();
  $('date').value = state.month === today().slice(0, 7) ? today() : state.month + '-01';
  $('txDialog').showModal();
  setTimeout(() => $('amount').focus(), 50);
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
    const tx = { id: crypto.randomUUID(), date: $('date').value, type: document.querySelector('input[name=nature]:checked').value, cat, amt, note: $('note').value.trim(), row: null };
    $('saveTx').disabled = true; loading(true);
    try {
      await api(`${S}${state.sheetId}/values/Transactions!A:F:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: [[tx.id, tx.date, tx.type, tx.cat, tx.amt, tx.note]] }) });
      state.txs.push(tx); $('txDialog').close();
      if (!tx.date.startsWith(state.month)) state.month = tx.date.slice(0, 7);
      render(); toast('Saved');
    } catch (err) { toast(err.message, true); }
    finally { $('saveTx').disabled = false; loading(false); }
  };
  $('txList').onclick = async e => {
    const id = e.target.dataset?.id; if (!id || !confirm('Delete this transaction?')) return;
    loading(true);
    try {
      await load(); // refresh row numbers before deleting
      const t = state.txs.find(x => x.id === id); if (!t) return;
      await deleteRow('Transactions', t.row);
      state.txs = state.txs.filter(x => x.id !== id); render(); toast('Deleted');
    } catch (err) { toast(err.message, true); } finally { loading(false); }
  };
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

  // PWA install prompt
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('installBtn').classList.remove('hidden'); });
  $('installBtn').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('installBtn').classList.add('hidden'); };
  addEventListener('appinstalled', () => $('installBtn').classList.add('hidden'));
}

applyTheme(document.documentElement.dataset.theme || 'light');
bind();
initAuth();
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
