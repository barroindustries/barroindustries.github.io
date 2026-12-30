// functions/shop-core.js — the pure half of the website shop: settings, the inquiry's shape, and every document one inquiry becomes.
// No Firestore and no network, so tests/shop.test.mjs covers all of it without functions/node_modules. shop-flow.js does the reads and writes.
//
// WHO SEES WHAT
//   visitor's page     never an amount: publicResult() is the only thing sent back
//   the client's email the quotation (shop-mail.js) and its PDF (shop-pdf.js)
//   /q/?token          mirrorOf(): the same public fields as buildPublicQuoteDoc in js/screens/sales.js (a test compares the two)
//   Sales              quote_requests/{refNo}, with list prices, notes, specs and the chat
// NOTHING IN THIS FILE IS A PRICE.
'use strict';

const IQ = require('./instant-quote');
const SHOP = require('./shop-items');
const qr = require('./qr-core');

const CATALOGUE = SHOP.catalogue();

// kc_config/shop overrides these. With no such document the shop sends nothing by itself: every inquiry goes to Sales.
const DEFAULTS = {
  open: false,                       // closed to clients: only signed-in office staff can load it, and what they send is a test (owner, 2026-12-31: "testing first")
  on: false,                         // the President's switch for automatic quotations
  // Owner, 2026-12-31: 50% down on the shop's own quotations. The rest upon delivery, as past 50% quotations did. The builder's 65% is
  // different on purpose: ordering on the website allows a lower down payment. Don't bring the two into line.
  vat: 'added', downPct: 50, validDays: 15, maxQty: 20,
  // Families a person checks first. Empty by the owner's decision (2026-12-29): cooking equipment and cabinets at a listed size are quoted
  // automatically too. Put family names here, for example COOKING_AND_CABINETS, to send them back to Sales without a deploy.
  familiesOff: [],
  mail: { mode: 'off', testTo: '' },   // off = nothing is sent | test = only to testTo | live = to the client
  assistant: { on: false, model: 'claude-sonnet-5-6', dayCap: 300 },
  bankDetails: '',                   // shown to the client only after they accept (respondToQuote)
};
const COOKING = ['stove', 'wok', 'pot', 'combi', 'noodle', 'dimsum', 'salamander', 'bain', 'hold', 'fryer', 'griddle', 'griller', 'rice', 'pugon'];
const COOKING_AND_CABINETS = COOKING.concat('cabinet');
// Cooking items are quoted without full measurements (their sizes are pending review), so their quotations say how the size gets settled.
const SIZE_NOTE = 'Cooking equipment: we confirm the exact size with you on a drawing before we make it.';
const LIMITS = { lines: 40, notes: 1000, city: 120, message: 1000, payloadBytes: 40000 };

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const num = (v, d, lo, hi) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : d);
const line = (s, max) => qr.stripText(typeof s === 'string' ? s : '').slice(0, max);
const para = (s, max) => qr.stripText(typeof s === 'string' ? s : '', { multiline: true }).slice(0, max);

/** kc_config/shop -> a complete settings object. A missing or odd value falls back to the default, which is always the careful one. */
function settingsOf(doc) {
  const d = isObj(doc) ? doc : {}, m = isObj(d.mail) ? d.mail : {}, a = isObj(d.assistant) ? d.assistant : {};
  return {
    open: d.open === true, on: d.on === true,
    vat: d.vat === 'exclusive' ? 'exclusive' : 'added',
    downPct: num(d.downPct, DEFAULTS.downPct, 1, 100), validDays: num(d.validDays, DEFAULTS.validDays, 1, 90), maxQty: num(d.maxQty, DEFAULTS.maxQty, 1, 999),
    familiesOff: Array.isArray(d.familiesOff) ? d.familiesOff.filter((x) => typeof x === 'string') : DEFAULTS.familiesOff.slice(),
    mail: { mode: ['test', 'live'].includes(m.mode) ? m.mode : 'off', testTo: typeof m.testTo === 'string' ? m.testTo.trim() : '' },
    assistant: { on: a.on === true, model: typeof a.model === 'string' && /^claude-[a-z0-9-]{3,40}$/.test(a.model) ? a.model : DEFAULTS.assistant.model, dayCap: num(a.dayCap, DEFAULTS.assistant.dayCap, 0, 5000) },
    bankDetails: typeof d.bankDetails === 'string' ? d.bankDetails.slice(0, 600) : '',
  };
}
const engineSettings = (s) => ({ enabled: s.on, vat: s.vat, downPct: s.downPct, validDays: s.validDays, maxQty: s.maxQty, familiesOff: s.familiesOff });
/** What a visitor's page needs to word things right. No amount, no address. */
const pageSettings = (s) => ({ on: s.on, maxQty: s.maxQty, familiesOff: s.familiesOff.slice(), assistant: s.assistant.on });

/** The whole payload except the lines, which instant-quote checks. -> { errors, clean } */
function readInquiry(raw) {
  const r = isObj(raw) ? raw : {}, c = isObj(r.contact) ? r.contact : {}, errors = [];
  const cv = qr.validateContact({ name: c.name, mobile: c.mobile, email: c.email, company: c.company });
  errors.push(...cv.errors);
  const city = line(r.city, LIMITS.city);
  if (city.length < 2) errors.push('Enter the city of the site.');
  const kind = r.kind === 'person' ? 'person' : 'inquiry';
  const message = para(r.message, LIMITS.message);
  if (kind === 'person' && message.length < 2) errors.push('Tell us what you need.');
  return { errors, clean: { kind, contact: cv.clean, city, message, notes: para(r.notes, LIMITS.notes), entityType: r.government === true ? 'government' : 'private', via: r.via === 'assistant' ? 'assistant' : 'form' } };
}

const decide = (lines, inq, prices, s) => IQ.check({ lines, notes: inq.notes, buyer: { entityType: inq.entityType } }, { catalogue: CATALOGUE, prices, settings: engineSettings(s) });
const precheck = (lines, notes, government, s) => IQ.precheck({ lines, notes, buyer: { entityType: government ? 'government' : 'private' } }, { catalogue: CATALOGUE, settings: engineSettings(s) });

// ── quotation number: the builder's own pattern and counter key (quote-builder-v2.html reserveAtomicQnoSeq), lead source WB ──
const LOCATIONS = [['LU', ['la union']], ['BG', ['baguio', 'benguet']], ['SB', ['subic', 'olongapo', 'zambales']], ['CL', ['clark', 'angeles', 'pampanga', 'mabalacat']], ['DA', ['davao']],
  ['CB', ['cebu', 'mandaue', 'lapu-lapu', 'lapu lapu']], ['IG', ['ilocos', 'vigan', 'laoag']],
  ['ML', ['manila', 'ncr', 'quezon city', 'makati', 'pasig', 'taguig', 'mandaluyong', 'pasay', 'parañaque', 'paranaque', 'caloocan', 'marikina', 'muntinlupa', 'las piñas', 'las pinas', 'valenzuela', 'malabon', 'navotas', 'san juan', 'pateros', 'bgc']]];
function locationCode(city) {
  const t = ' ' + String(city || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, ' ') + ' ';
  const hit = LOCATIONS.find(([, places]) => places.some((p) => t.includes(' ' + p + ' ')));
  return hit ? hit[0] : 'OT';
}
const counterKey = (loc, day) => `qno_BK_${loc}_WB_${day}`;
const quoteNumber = (loc, day, seq) => `BK${loc}WB${day.replace(/-/g, '').slice(2)}-${String(seq).padStart(3, '0')}R1`;
function addDays(day, n) { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

const specText = (l) => l.specs.map((x) => x.label + ': ' + x.value).join(', ');
// must equal window.QUOTE_BRANDS.BK in js/screens/sales.js (tested)
const BRAND = {
  name: 'BARRO KITCHENS', sub: 'By Barro Industries OPC',
  creds: 'Barro Industries OPC  •  SEC Registered  •  hello@barroindustries.com  •  09276836300  •  Valenzuela City, Metro Manila',
  thanks: 'Thank you for considering Barro Kitchens. We look forward to building a kitchen you can rely on for years.',
};
const SELLER = 'Barro Kitchens website';
const DELIVERY_NOTE = 'Delivery and installation are quoted separately once the site is confirmed.';

/** An automatic result -> the bk_quotes document, in the shape the builder files (buildQuotePayload), minus every cost field. */
function quoteDoc(r, inq, s, o) {
  const t = r.totals, cooking = r.lines.some((l) => COOKING.includes((CATALOGUE[l.code] || {}).family)), notes = [r.notes, ...r.lines.filter((l) => l.note).map((l) => l.name + ': ' + l.note)].filter(Boolean).join('\n');
  return {
    quoteNumber: o.number, fileName: o.number, version: 1, company: 'BK', status: 'filed', approvalStatus: 'filed', source: 'website-shop',
    createdBy: 'website-shop', createdByRole: 'system', rootQuoteId: o.id, parentQuoteId: null, sourceRef: { kind: 'qr', ref: o.refNo }, shareToken: o.token,
    clientId: null, clientName: inq.contact.name, clientCompany: inq.contact.company || '', clientAddress: inq.city, clientPhone: inq.contact.mobile, clientEmail: inq.contact.email,
    salesperson: SELLER, purpose: '', subject: 'Stainless kitchen equipment', location: o.loc, leadSource: 'WB', quoteDate: o.day, validUntil: addDays(o.day, s.validDays),
    items: r.lines.map((l) => ({ code: l.code, name: l.name, dims: l.size, specStr: specText(l), qty: l.qty, unit: l.unit, unitPrice: l.price, amount: l.amount, leadTime: '', lineType: 'standard', notes: l.note })),
    subtotal: t.subtotal, discountPct: 0, discountAmount: 0, netAmount: t.subtotal, vatIncluded: t.vatMode === 'added', vatAmount: t.vat, total: t.total, grandTotal: t.total, commissionPct: 0, commissionAmount: 0,
    deliveryInstall: { amount: 0, includedInTotal: false, free: false, method: '', notes: DELIVERY_NOTE },
    payment: { downPaymentMode: String(s.downPct), downPayment: t.down, balance: t.balance, balanceMode: 'upon delivery', interestRate: 0, milestones: null },
    bankDetails: s.bankDetails, timeline: { startDate: '', leadDays: 0, completionDate: '' }, remarks: [cooking && SIZE_NOTE, notes && 'Your notes: ' + notes].filter(Boolean).join('\n'), photos: [], terms: cooking ? r.terms.concat(SIZE_NOTE) : r.terms,
  };
}

/** bk_quotes -> public_quotes. Field by field, never a spread: this is what keeps staff fields off a page anyone with the link can read. */
function mirrorOf(q, o) {
  return {
    v: 1, co: 'BK', brand: { ...BRAND }, quoteNumber: q.quoteNumber, quoteDate: q.quoteDate, validUntil: q.validUntil, subject: q.subject, purpose: q.purpose,
    clientName: q.clientName, clientCompany: q.clientCompany, salesperson: q.salesperson,
    items: q.items.map((i) => ({ name: i.name, dims: i.dims, specStr: i.specStr, qty: i.qty, unit: i.unit, unitPrice: i.unitPrice, amount: i.amount, leadTime: i.leadTime })),
    subtotal: q.subtotal, discountPct: 0, discountAmount: 0, netAmount: q.netAmount, vatIncluded: q.vatIncluded, vatAmount: q.vatAmount, total: q.total,
    deliveryInstall: { ...q.deliveryInstall }, payment: { ...q.payment }, bankDetails: '', timeline: { ...q.timeline }, remarks: q.remarks, photos: [],
    status: 'pending', clientResponse: { status: 'pending' }, src: { coll: 'bk_quotes', id: o.id }, sharedAt: o.now, sharedByName: SELLER, updatedAt: o.now,
  };
}

function sizeOf(text) { const m = /^(\d+) × (\d+)(?: × (\d+))? mm/.exec(text || ''); return m ? Object.assign({ W: +m[1], D: +m[2] }, m[3] ? { H: +m[3] } : {}) : null; }

/** Every inquiry, quoted or not -> the quote_requests document Sales works from. `o.quote` is the filed quote when there is one. */
function requestDoc(r, inq, prices, o) {
  const lines = r ? r.lines : [];
  const priced = lines.map((l) => { const p = l.change || l.specs.some((x) => !x.standard) ? null : IQ.listPrice(prices, l.code); return { n: l.n, priced: p !== null, unitPrice: p, lineTotal: p === null ? null : Math.round(p * l.qty * 100) / 100 }; });
  const intake = { need: 'equipment', useFor: '', entityType: inq.entityType, targetDate: null, targetFlexible: true, address: inq.city };
  const notes = [inq.message, inq.notes].filter(Boolean).join('\n\n'); if (notes) intake.notes = notes;
  return {
    refNo: o.refNo, source: 'shop', defVersion: qr.QR_DEF.VERSION, estimateVersion: qr.QR_DEF.ESTIMATE.version, status: o.quote && o.quote.emailed ? 'quoted' : 'new', createdAt: o.now, submittedOnManila: o.day, updatedAt: o.now,
    summary: qr.buildSummary({ contact: inq.contact, intake, itemCount: lines.length, estimate: { shown: false } }), contact: inq.contact, intake,
    items: lines.map((l) => ({ n: l.n, id: l.code, name: l.name, cat: CATALOGUE[l.code].family, qty: l.qty, unit: l.unit, size: l.change ? null : sizeOf(l.size), sizeCustom: !!l.change, runs: null,
      specs: l.specs.map((x) => ({ label: x.label, value: x.value })), note: [l.change && 'Own size: ' + l.change, l.note].filter(Boolean).join('\n') })),
    estimate: { shown: false, reason: 'shop', low: null, high: null, step: 0, vatBasis: '', deliveryIncluded: false, pricedCount: priced.filter((x) => x.priced).length, reviewCount: priced.filter((x) => !x.priced).length, customSizeCount: lines.filter((l) => l.change).length, notes: [], basketHash: '' },
    lastEstimate: null, estimateMismatch: false,
    internal: { exactTotal: Math.round(priced.reduce((a, x) => a + (x.lineTotal || 0), 0) * 100) / 100, lines: priced, pricingSource: 'kc_config/list_prices' },
    shop: { via: inq.via, kind: inq.kind, mode: r ? r.mode : 'review', reasons: r ? r.reasons.map((x) => x.text) : ['Asked for a person.'], quoteNumber: o.quote ? o.quote.number : '', mail: o.quote ? 'queued' : 'none', chat: o.chat || [], ...(o.tester ? { testedBy: o.tester.name } : {}) },
    ...(o.tester ? { test: true } : {}),
    quotes: o.quote ? [{ docId: o.quote.id, coll: 'bk_quotes', quoteNumber: o.quote.number, version: 1, total: o.quote.total, status: 'filed', byName: SELLER, filedAt: o.iso }] : [],
    consent: o.consent, client: o.client, fingerprintDay: o.fingerprintDay, sessionHash: o.sessionHash,
  };
}

/** The staff notification. No amount, like every other one: lock screens show it. */
function notification(d) {
  const who = String(d.contact.company || d.contact.name).replace(/[<\x00-\x1F\x7F]/g, '').slice(0, 80), n = d.items.length;
  const what = d.shop.kind === 'person' ? 'asked for a person' : d.shop.quoteNumber ? `${n} standard item${n === 1 ? '' : 's'}, quotation ${d.shop.quoteNumber}` : `${n} item${n === 1 ? '' : 's'} to quote`;
  return { title: `${d.test ? 'TEST, ' : ''}🛒 Website shop: ${who}`, body: `${who} · ${what} · Ref ${d.refNo}. Open Sales → Quote requests.`, icon: '🛒', type: 'quote_request', link: 'dept:Sales' };
}

/** What the visitor's page is told. `emailed` is true only when a quotation really went to the client. */
const publicResult = (o) => ({ ok: true, refNo: o.refNo, quoteNumber: o.emailed ? o.quoteNumber : null, emailed: o.emailed === true, mode: o.emailed ? 'auto' : 'review', reasons: o.reasons || [] });

module.exports = { COOKING, COOKING_AND_CABINETS, SIZE_NOTE, SHOP, CATALOGUE, DEFAULTS, LIMITS, BRAND, forVisitor: IQ.forVisitor, settingsOf, pageSettings, readInquiry, decide, precheck, locationCode, counterKey, quoteNumber, addDays, quoteDoc, mirrorOf, requestDoc, notification, publicResult };
