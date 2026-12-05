// Statement importers (loaded on demand). Each parser returns rows:
// { date:'YYYY-MM-DD', type:'input'|'output', amt:Number, desc:String, merchant:String, ref:String, self:Boolean, cat?:String }

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const p2 = n => String(n).padStart(2, '0');

/** Parses "12 Nov, 2026", "Nov 04, 2026", "04 November 2026", "2026-12-04", "12/04/2026" → "2026-12-04". */
export function parseDate(s) {
  s = String(s).trim();
  let m = s.match(/^(\d{1,2})\s*([A-Za-z]{3})[a-z]*\.?,?\s*(\d{4})$/);
  if (m) return MONTHS[m[2].toLowerCase()] ? `${m[3]}-${p2(MONTHS[m[2].toLowerCase()])}-${p2(m[1])}` : null;
  m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s*(\d{1,2}),?\s*(\d{4})$/);
  if (m) return MONTHS[m[1].toLowerCase()] ? `${m[3]}-${p2(MONTHS[m[1].toLowerCase()])}-${p2(m[2])}` : null;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[0];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), y = m[3];
    // Handle MM/DD/YYYY (Money Manager default) or DD/MM/YYYY if first part > 12
    const [mo, da] = a > 12 ? [b, a] : [a, b];
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) return `${y}-${p2(mo)}-${p2(da)}`;
  }
  return null;
}
/** Parses an Excel serial date number (e.g. 46360.79) or text date → "YYYY-MM-DD". */
export function parseExcelDate(val) {
  const s = String(val ?? '').trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const days = Math.floor(Number(s));
    if (days < 1 || days > 100000) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  }
  return parseDate(s);
}
const num = s => parseFloat(String(s).replace(/[^\d.]/g, '')) || 0;
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const stripEmoji = s => clean(String(s || '').replace(/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0E\uFE0F\u200D\u20E3\s]+/gu, ''));
/** "Paid to X" / "Received from X" → "X" */
const merchantOf = d => clean(d.replace(/^(paid to|received from|sent to|paid by|payment to|transfer to|money sent to)\s+/i, ''));
const isSelf = d => /\bself\b/i.test(d);

/* ---------- CSV ---------- */
export function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

/** PhonePe CSV: Date,Time,Transaction Details,Transaction ID,UTR,Transaction Type,Credit/debit instrument,Amount */
export function parsePhonePe(text) {
  const rows = parseCSV(text.replace(/^\uFEFF/, ''));
  const h = rows.findIndex(r => r.some(c => /^date$/i.test(c.trim())) && r.some(c => /transaction details/i.test(c)));
  if (h < 0) throw new Error('This does not look like a PhonePe statement CSV.');
  const col = name => rows[h].findIndex(c => c.trim().toLowerCase() === name);
  const iD = col('date'), iDet = col('transaction details'), iId = col('transaction id'), iUtr = col('utr'), iType = col('transaction type'), iAmt = col('amount');
  const out = [];
  for (const r of rows.slice(h + 1)) {
    const date = parseDate(r[iD] || ''); if (!date) continue;
    const amt = num(r[iAmt]); if (!amt) continue;
    const desc = clean(r[iDet]);
    out.push({
      date, amt, desc, merchant: merchantOf(desc),
      type: /credit/i.test(r[iType] || '') ? 'input' : 'output',
      ref: 'phonepe:' + clean(r[iId] || r[iUtr] || `${date}-${amt}-${desc}`),
      self: isSelf(desc)
    });
  }
  return out;
}

/* ---------- Minimal zero-dependency XLSX reader (ZIP + XML) ---------- */
const xmlDecode = s => String(s || '')
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&(?:lt|gt|quot|apos|amp);/g, m => ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }[m]));

const colIndex = letters => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;

async function unzipXmlEntries(buf, wanted) {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a valid .xlsx Excel file.');
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let pos = cdOff; pos < cdOff + cdSize;) {
    if (dv.getUint32(pos, true) !== 0x02014b50) break;
    const method = dv.getUint16(pos + 10, true);
    const compSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localOff = dv.getUint32(pos + 42, true);
    const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    if (dv.getUint32(localOff, true) !== 0x04034b50) continue;
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const slice = bytes.subarray(start, start + compSize);
    if (method === 0) out[name] = dec.decode(slice);
    else if (method === 8) {
      out[name] = await new Response(new Blob([slice]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    } else throw new Error('Unsupported ZIP compression in .xlsx file.');
  }
  return out;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    let text = '';
    for (const t of m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) text += xmlDecode(t[1]);
    out.push(text);
  }
  return out;
}

function parseSheetRows(xml, shared) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cm[1], inner = cm[2];
      const refM = attrs.match(/\br="([A-Z]+)\d+"/);
      const col = refM ? colIndex(refM[1]) : row.length;
      const typeM = attrs.match(/\bt="([^"]+)"/);
      const type = typeM ? typeM[1] : '';
      let val = '';
      if (type === 's') {
        const vm = inner.match(/<v>(\d+)<\/v>/);
        val = vm ? (shared[Number(vm[1])] ?? '') : '';
      } else if (type === 'inlineStr') {
        for (const tm of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) val += xmlDecode(tm[1]);
      } else {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        val = vm ? xmlDecode(vm[1]) : '';
      }
      row[col] = val;
    }
    if (row.some(x => x !== undefined && x !== '')) rows.push(row);
  }
  return rows;
}

/** Money Manager Excel (.xlsx): Date, Account, Category, Subcategory, Note, INR, Income/Expense, Tag, Description, Amount, Currency, Account */
export async function parseMoneyManager(buf) {
  const files = await unzipXmlEntries(buf, n => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const sheetName = Object.keys(files).filter(n => n.startsWith('xl/worksheets/')).sort()[0];
  if (!sheetName) throw new Error('No worksheet found in this Excel file.');
  const rows = parseSheetRows(files[sheetName], parseSharedStrings(files['xl/sharedStrings.xml']));
  const h = rows.findIndex(r => r.some(c => /^date$/i.test(String(c || '').trim())) && r.some(c => /^income\/expense$/i.test(String(c || '').trim())));
  if (h < 0) throw new Error('This does not look like a Money Manager Excel export.');
  const headers = rows[h].map(c => String(c || '').trim().toLowerCase());
  const col = name => headers.indexOf(name);
  const iD = col('date'), iCat = col('category'), iSub = col('subcategory'), iNote = col('note'),
    iType = col('income/expense'), iDesc = col('description'), iAmt = col('amount');
  // Fallback amount column (e.g. "INR", "USD") if "Amount" column is absent
  const iAmtFallback = iAmt >= 0 ? iAmt : (iNote >= 0 ? iNote + 1 : 5);

  const out = [];
  const seen = new Map();
  for (const r of rows.slice(h + 1)) {
    const rawDate = String(r[iD] ?? '').trim();
    const date = parseExcelDate(rawDate); if (!date) continue;
    const amt = num(r[iAmt] ?? r[iAmtFallback]); if (!amt) continue;
    const rawType = clean(r[iType]);
    const isTransfer = /^transfer/i.test(rawType);
    const type = /^income/i.test(rawType) ? 'input' : 'output';
    const cat = stripEmoji(r[iCat]);
    const sub = stripEmoji(r[iSub]);
    const note = clean(r[iNote]);
    const descExtra = clean(r[iDesc]);
    const parts = [note, descExtra && descExtra !== note ? descExtra : '', !note && sub ? sub : ''].filter(Boolean);
    const merchant = parts.join(' · ') || cat || (isTransfer ? 'Transfer' : (type === 'input' ? 'Income' : 'Expense'));
    const baseRef = `mm:${rawDate}|${amt}|${type}|${merchant.toLowerCase()}`;
    const n = (seen.get(baseRef) || 0) + 1;
    seen.set(baseRef, n);
    out.push({
      date, amt, desc: merchant, merchant, type,
      cat: cat || undefined,
      ref: n > 1 ? `${baseRef}#${n}` : baseRef,
      self: isTransfer
    });
  }
  if (!out.length) throw new Error('No transactions found in this Money Manager file.');
  return out;
}

/* ---------- Google Pay PDF ---------- */
let pdfjsP;
function loadPdfJs() {
  if (!pdfjsP) pdfjsP = import(PDFJS + 'pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs'; return m; });
  return pdfjsP;
}
/** Google Pay statement PDF. Rows are anchored on the "12 Nov, 2026" date cells. */
export async function parseGPay(buf, pdfjs) {
  pdfjs = pdfjs || await loadPdfJs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const items = tc.items.filter(i => i.str && i.str.trim()).map(i => ({ s: clean(i.str), x: i.transform[4], y: i.transform[5] }));
    const anchors = items.filter(i => parseDate(i.s) && /^\d{1,2}\s*[A-Za-z]{3}/.test(i.s)).sort((a, b) => b.y - a.y);
    anchors.forEach((a, k) => {
      const lo = k + 1 < anchors.length ? anchors[k + 1].y + 2 : -Infinity;
      const cell = items.filter(i => i.y <= a.y + 3 && i.y > lo).sort((m, n) => n.y - m.y || m.x - n.x);
      const descI = cell.find(i => /^(paid to|received from|sent to|paid by|payment to|self transfer|money sent to)/i.test(i.s));
      const amtI = cell.find(i => /^[+-]?\s*₹\s*[\d,]+(\.\d+)?$/.test(i.s));
      if (!descI || !amtI) return;
      const upi = cell.map(i => i.s.match(/UPI\s*Transaction\s*ID:?\s*(\w+)/i)).find(Boolean);
      const date = parseDate(a.s), amt = num(amtI.s), desc = descI.s;
      out.push({
        date, amt, desc, merchant: merchantOf(desc),
        type: /^received/i.test(desc) ? 'input' : 'output',
        ref: 'gpay:' + (upi ? upi[1] : `${date}-${amt}-${desc}`),
        self: isSelf(desc)
      });
    });
  }
  if (!out.length) throw new Error('No transactions found. Is this a Google Pay statement PDF?');
  return out;
}

/** Detects the format from the file and parses it. */
export async function parseStatement(file) {
  const name = (file.name || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  if (name.endsWith('.xlsx') || type.includes('spreadsheetml')) {
    return { source: 'Money Manager', rows: await parseMoneyManager(await file.arrayBuffer()) };
  }
  if (name.endsWith('.pdf') || type === 'application/pdf') {
    return { source: 'Google Pay', rows: await parseGPay(await file.arrayBuffer()) };
  }
  if (name.endsWith('.csv') || /csv|text/.test(type)) {
    return { source: 'PhonePe', rows: parsePhonePe(await file.text()) };
  }
  // Fallback: inspect magic bytes (PK = .xlsx ZIP, %PDF = PDF)
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf, 0, 4);
  if (head[0] === 0x50 && head[1] === 0x4b) return { source: 'Money Manager', rows: await parseMoneyManager(buf) };
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return { source: 'Google Pay', rows: await parseGPay(buf) };
  throw new Error('Unsupported file. Use a Google Pay PDF, PhonePe CSV, or Money Manager Excel (.xlsx) file.');
}
