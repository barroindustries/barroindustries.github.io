// functions/shop-mail.js — the quotation email, and the one place it can leave from.
//
// Three modes (kc_config/shop mail.mode), and the careful one is the default:
//   off    nothing is sent. The email is kept as 'held' on its shop_mail record.
//   test   it goes only to mail.testTo, marked [TEST], whoever the client is.
//   live   it goes to the client.
// It is sent once: the record moves queued -> sending in a transaction before the network is touched, so a retry can't repeat it.
//
// Sending goes through Microsoft Graph as hello@barroindustries.com. The three GRAPH_* secrets do not exist yet; without them a
// send in test or live mode fails and Sales is told, it never falls back to another route.
'use strict';

const { quotationPdf, niceDay } = require('./shop-pdf');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const peso = (n) => '₱' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
/** The greeting uses the name only when it looks like one: this email goes to an address a stranger typed, so it carries none of their free text. */
const greetName = (s) => (/^[\p{L}\p{M}.' -]{2,60}$/u.test(String(s || '')) && !/\.\w{2,}/.test(s) ? String(s).trim().split(/\s+/)[0] : '');

/** q: a bk_quotes document from shop-core. -> { subject, html, text, attachment } */
function quotationEmail(q, brand, link) {
  const hi = greetName(q.clientName) ? `Hi ${greetName(q.clientName)},` : 'Hi,';
  const cell = 'padding:10px 8px;border-bottom:1px solid #d9dfe7;vertical-align:top;';
  const row = (k, v, b) => `<tr><td colspan="2" style="padding:5px 8px;text-align:right;${b ? 'font-weight:700;' : ''}">${k}</td><td style="padding:5px 8px;text-align:right;white-space:nowrap;${b ? 'font-weight:700;' : ''}">${v}</td></tr>`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f6f9;font-family:Arial,Helvetica,sans-serif;color:#1f2630;font-size:15px;line-height:1.5"><div style="max-width:620px;margin:0 auto;padding:24px 16px"><div style="background:#fff;border:1px solid #d9dfe7;border-radius:8px;padding:24px">
<p style="margin:0;font-size:18px;font-weight:700;color:#172a4a">Barro Kitchens</p><p style="margin:0 0 18px;color:#5b6675;font-size:13px">by Barro Industries OPC</p>
<p>${esc(hi)}</p><p>Thank you for your inquiry. Here is your quotation <b>${esc(q.quoteNumber)}</b>, valid until ${esc(niceDay(q.validUntil))}. A PDF copy is attached.</p>
<table style="width:100%;border-collapse:collapse;font-size:14px"><tr><th style="${cell}text-align:left">Item</th><th style="${cell}text-align:right">Qty</th><th style="${cell}text-align:right">Amount</th></tr>
${q.items.map((i) => `<tr><td style="${cell}"><b>${esc(i.name)}</b><br><span style="color:#5b6675;font-size:13px">${esc(i.dims)}${i.specStr ? '<br>' + esc(i.specStr) : ''}<br>${peso(i.unitPrice)} each</span></td><td style="${cell}text-align:right">${esc(i.qty)}</td><td style="${cell}text-align:right;white-space:nowrap">${peso(i.amount)}</td></tr>`).join('\n')}
${row('Subtotal', peso(q.subtotal))}${q.vatIncluded ? row('VAT, 12%', peso(q.vatAmount)) : ''}${row(q.vatIncluded ? 'Total' : 'Total, VAT exclusive', peso(q.total), 1)}${row(`Down payment, ${esc(q.payment.downPaymentMode)}%`, peso(q.payment.downPayment))}${row('Balance upon delivery', peso(q.payment.balance))}</table>
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#172a4a;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:700">View and accept the quotation</a></p>
<ul style="padding-left:18px;color:#3b4554;font-size:14px">${q.terms.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
<p>For any change or question, reply to this email or call 0927 683 6300.</p><p style="margin-bottom:0">Barro Kitchens</p></div>
<p style="color:#5b6675;font-size:12px;text-align:center">You got this because this email address was entered in an inquiry on barroindustries.com. If that wasn't you, please ignore it.</p></div></body></html>`;
  const text = [hi, '', `Thank you for your inquiry. Here is your quotation ${q.quoteNumber}, valid until ${niceDay(q.validUntil)}. A PDF copy is attached.`, '',
    ...q.items.map((i) => `${i.qty} x ${i.name} (${[i.dims, i.specStr].filter(Boolean).join(', ')}): ${peso(i.amount)}`), '', `Subtotal: ${peso(q.subtotal)}`, ...(q.vatIncluded ? [`VAT, 12%: ${peso(q.vatAmount)}`] : []), `Total: ${peso(q.total)}`,
    `Down payment, ${q.payment.downPaymentMode}%: ${peso(q.payment.downPayment)}`, `Balance upon delivery: ${peso(q.payment.balance)}`, '', 'View and accept the quotation:', link, '', ...q.terms.map((t) => '- ' + t), '', 'For any change or question, reply to this email or call 0927 683 6300.', '', 'Barro Kitchens'].join('\n');
  return { subject: `Your quotation ${q.quoteNumber} from Barro Kitchens`, html, text, attachment: { name: `Quotation ${q.quoteNumber}.pdf`, type: 'application/pdf', content: quotationPdf(q, brand) } };
}

/** Where a message may go under the settings. -> { to, test } | { held: reason } */
function route(settings, clientEmail) {
  const m = settings.mail;
  if (m.mode === 'live') return EMAIL_RE.test(clientEmail) ? { to: clientEmail, test: false } : { held: 'the client email is not valid' };
  if (m.mode === 'test') return EMAIL_RE.test(m.testTo) ? { to: m.testTo, test: true } : { held: 'test mode has no test address' };
  return { held: 'sending is switched off' };
}

/** Send shop_mail/{id} once. deps: { db, FV, send, settings }. -> 'held' | 'sent' | 'test' | 'failed' | 'skipped'. Never throws. */
async function deliver(deps, id, message) {
  const ref = deps.db.collection('shop_mail').doc(id), way = route(deps.settings, message.to), stamp = () => deps.FV.serverTimestamp();
  try {
    if (way.held) { await ref.update({ status: 'held', why: way.held, updatedAt: stamp() }); return 'held'; }
    const mine = await deps.db.runTransaction(async (tx) => { const s = await tx.get(ref); if (!s.exists || s.data().status !== 'queued') return false; tx.update(ref, { status: 'sending', updatedAt: stamp() }); return true; });
    if (!mine) return 'skipped';
    await deps.send({ to: way.to, subject: (way.test ? '[TEST] ' : '') + message.subject, html: message.html, text: message.text, attachment: message.attachment });
  } catch (e) {
    console.error('[shopMail] not sent:', e && e.message);
    try { await ref.update({ status: 'failed', why: String((e && e.message) || 'unknown').slice(0, 200), updatedAt: stamp() }); } catch (_) { /* the request still says 'queued', which Sales sees as not sent */ }
    return 'failed';
  }
  const done = way.test ? 'test' : 'sent';
  try { await ref.update({ status: done, sentTo: way.to, updatedAt: stamp() }); } catch (e) { console.error('[shopMail] sent, but its record was not updated:', e.message); }
  return done;
}

/** Microsoft Graph, app sign-in. env: GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET. -> send() */
function graphSender(env, from, fetchFn) {
  return async (m) => {
    if (!env.GRAPH_TENANT_ID || !env.GRAPH_CLIENT_ID || !env.GRAPH_CLIENT_SECRET) throw new Error('email sending is not set up');
    const tr = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(env.GRAPH_TENANT_ID)}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.GRAPH_CLIENT_ID, client_secret: env.GRAPH_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }).toString() });
    if (!tr.ok) throw new Error('mail sign-in failed (' + tr.status + ')');
    const token = (await tr.json()).access_token;
    const r = await fetchFn(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(from)}/sendMail`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ saveToSentItems: true, message: { subject: m.subject, body: { contentType: 'HTML', content: m.html }, toRecipients: [{ emailAddress: { address: m.to } }],
        attachments: m.attachment ? [{ '@odata.type': '#microsoft.graph.fileAttachment', name: m.attachment.name, contentType: m.attachment.type, contentBytes: m.attachment.content.toString('base64') }] : [] } }) });
    if (r.status !== 202) throw new Error('mail was refused (' + r.status + ')');
  };
}

module.exports = { quotationEmail, route, deliver, graphSender, greetName };
