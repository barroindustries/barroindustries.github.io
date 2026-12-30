// functions/shop-pdf.js — the quotation as a one or more page A4 PDF, with no dependency: the built-in Helvetica fonts and plain text operators.
// Built-in PDF fonts have no peso sign, so amounts print as "PHP 12,345.00". A letter outside Latin-1 is written without its accent, or as "?".
'use strict';

const W = {
  r: [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
  b: [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584],
};
const latin = (s) => Array.from(String(s == null ? '' : s).replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2022/g, '\u00b7').replace(/\u20b1/g, 'PHP '))
  .map((c) => (c.charCodeAt(0) < 32 ? ' ' : c.codePointAt(0) <= 126 || (c.codePointAt(0) >= 160 && c.codePointAt(0) <= 255) ? c : (c.normalize('NFKD').replace(/[^\x20-\x7e]/g, '') || '?'))).join('');
const width = (s, size, bold) => { const w = bold ? W.b : W.r; let t = 0; for (const c of s) { const k = c.charCodeAt(0) - 32; t += k < 95 ? w[k] : 556; } return (t * size) / 1000; };
function wrap(s, size, max, bold) {
  const out = []; let cur = '';
  for (const w0 of latin(s).split(/\s+/).filter(Boolean)) {
    let w = w0;
    while (width(w, size, bold) > max) { let k = w.length; while (k > 1 && width(w.slice(0, k), size, bold) > max) k--; if (cur) { out.push(cur); cur = ''; } out.push(w.slice(0, k)); w = w.slice(k); }
    const next = cur ? cur + ' ' + w : w;
    if (width(next, size, bold) > max) { out.push(cur); cur = w; } else cur = next;
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
const php = (n) => 'PHP ' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const niceDay = (day) => { const [y, m, d] = day.split('-').map(Number); return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1] + ' ' + d + ', ' + y; };

/** quote: a bk_quotes document from shop-core quoteDoc(). -> Buffer */
function quotationPdf(q, brand) {
  const L = 48, R = 547, pages = []; let ops, y;
  const NAVY = '0.09 0.16 0.29', INK = '0.13 0.15 0.19', GREY = '0.38 0.42 0.48', RULE = '0.82 0.85 0.89';
  const put = (s, x, size, o = {}) => { const t = latin(s), w = width(t, size, o.b); ops.push(`BT /${o.b ? 'F2' : 'F1'} ${size} Tf ${o.c || INK} rg ${(o.right ? x - w : x).toFixed(2)} ${y.toFixed(2)} Td (${t.replace(/[\\()]/g, '\\$&')}) Tj ET`); };
  const rule = (c = RULE, h = 0.7) => ops.push(`${c} rg ${L} ${y.toFixed(2)} ${R - L} ${h} re f`);
  const newPage = () => { ops = []; pages.push(ops); y = 794; put(brand.name, L, 15, { b: 1, c: NAVY }); put('QUOTATION', R, 15, { b: 1, c: NAVY, right: 1 }); y -= 14; put(brand.sub, L, 9, { c: GREY }); put(q.quoteNumber, R, 10, { b: 1, right: 1 }); y -= 12; rule(NAVY, 1.2); y -= 20; };
  const need = (h) => { if (y - h < 62) { newPage(); return true; } return false; };
  const head = () => { put('Item', L, 8.5, { b: 1, c: GREY }); put('Qty', 356, 8.5, { b: 1, c: GREY, right: 1 }); put('Unit price', 452, 8.5, { b: 1, c: GREY, right: 1 }); put('Amount', R, 8.5, { b: 1, c: GREY, right: 1 }); y -= 6; rule(); y -= 14; };

  newPage();
  [['Prepared for', [q.clientName, q.clientCompany].filter(Boolean).join(', ')], ['Site', q.clientAddress], ['Date', niceDay(q.quoteDate)], ['Valid until', niceDay(q.validUntil)]].forEach(([k, v]) => {
    wrap(v, 9.5, 400).forEach((t, i) => { if (!i) put(k, L, 9.5, { c: GREY }); put(t, L + 80, 9.5); y -= 13; });
  });
  y -= 10; head();
  q.items.forEach((it) => {
    const name = wrap(it.name, 10, 262, true), sub = [it.dims, it.specStr].filter(Boolean).flatMap((t) => wrap(t, 8.5, 262));
    if (need(name.length * 12 + sub.length * 11 + 10)) head();
    put(String(it.qty), 356, 10, { right: 1 }); put(php(it.unitPrice), 452, 10, { right: 1 }); put(php(it.amount), R, 10, { right: 1 });
    name.forEach((t) => { put(t, L, 10, { b: 1 }); y -= 12; }); sub.forEach((t) => { put(t, L, 8.5, { c: GREY }); y -= 11; });
    rule(); y -= 14;
  });
  const sums = [['Subtotal', php(q.subtotal)]]; if (q.vatIncluded) sums.push(['VAT, 12%', php(q.vatAmount)]);
  need(sums.length * 14 + 40); y -= 2;
  sums.forEach(([k, v]) => { put(k, 452, 10, { c: GREY, right: 1 }); put(v, R, 10, { right: 1 }); y -= 14; });
  y -= 3; put(q.vatIncluded ? 'Total' : 'Total, VAT exclusive', 440, 12.5, { b: 1, c: NAVY, right: 1 }); put(php(q.total), R, 12.5, { b: 1, c: NAVY, right: 1 }); y -= 24;
  need(30); put(`Down payment, ${q.payment.downPaymentMode}%`, L, 10); put(php(q.payment.downPayment), R, 10, { right: 1 }); y -= 14;
  put('Balance upon delivery', L, 10); put(php(q.payment.balance), R, 10, { right: 1 }); y -= 24;
  need(20); put('Terms', L, 11, { b: 1, c: NAVY }); y -= 15;
  q.terms.forEach((t) => { const ls = wrap(t, 9.5, R - L - 12); need(ls.length * 12); ls.forEach((s, i) => { if (!i) put('\u00b7', L, 9.5); put(s, L + 10, 9.5); y -= 12; }); y -= 2; });
  y -= 10; wrap(brand.thanks, 9.5, R - L).forEach((t) => { need(12); put(t, L, 9.5, { c: GREY }); y -= 12; });
  pages.forEach((p, i) => { ops = p; y = 40; rule(); y = 28; put(brand.creds.replace(/\s+/g, ' '), L, 7.5, { c: GREY }); put(`Page ${i + 1} of ${pages.length}`, R, 7.5, { c: GREY, right: 1 }); });

  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  pages.forEach((p, i) => { const s = p.join('\n'); objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`); });
  let out = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

module.exports = { quotationPdf, niceDay, latin, wrap, width };
