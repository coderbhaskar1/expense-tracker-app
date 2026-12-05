// Statement importers (loaded on demand). Each parser returns rows:
// { date:'YYYY-MM-DD', type:'input'|'output', amt:Number, desc:String, merchant:String, ref:String, self:Boolean }

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const p2 = n => String(n).padStart(2, '0');

/** Parses "12 Nov, 2026", "Nov 04, 2026", "04 November 2026" → "2026-11-04". */
export function parseDate(s) {
  s = String(s).trim();
  let m = s.match(/^(\d{1,2})\s*([A-Za-z]{3})[a-z]*\.?,?\s*(\d{4})$/);
  if (m) return MONTHS[m[2].toLowerCase()] ? `${m[3]}-${p2(MONTHS[m[2].toLowerCase()])}-${p2(m[1])}` : null;
  m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s*(\d{1,2}),?\s*(\d{4})$/);
  if (m) return MONTHS[m[1].toLowerCase()] ? `${m[3]}-${p2(MONTHS[m[1].toLowerCase()])}-${p2(m[2])}` : null;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : null;
}
const num = s => parseFloat(String(s).replace(/[^\d.]/g, '')) || 0;
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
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
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return { source: 'Google Pay', rows: await parseGPay(await file.arrayBuffer()) };
  if (name.endsWith('.csv') || /csv|text/.test(file.type)) return { source: 'PhonePe', rows: parsePhonePe(await file.text()) };
  throw new Error('Unsupported file. Use a Google Pay PDF or PhonePe CSV.');
}
