// functions/instant-quote.js — the ONE quote check shared by the website inquiry, the website assistant,
// (later) Messenger, and the quote builder's "Standard as configured" tick.
//
// Pure, zero dependencies: it is require()d by Cloud Functions and tests, and loads as window.InstantQuote in a page.
//
// THE RULE (owner, 2026-12-22 and 2026-12-29): a quote made only of STANDARD items goes out by itself, at any total.
// Everything else goes to a person. "Standard" means a code on the Standard Price List, at its own fixed size, at the
// listed price, with the standard specs and nothing changed. The caller never sends a price: a line is
// { code, qty, specs?, change?, note?, infoOnly? } and the price is looked up here from kc_config/list_prices, which
// only the server reads.
//
// THE WEBSITE SHOWS NO PRICES (owner, 2026-12-29: "No showing prices, just add to inquiry and they add notes and pick
// specs"). A visitor's page, and the assistant, only ever get precheck() or forVisitor(): neither carries an amount.
// The price reaches the client in one place, the emailed quotation.
//
// NOTHING IN THIS FILE IS A PRICE. NOTHING IT RETURNS IS A COST, A MARGIN OR A RATE.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.InstantQuote = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  // Families that never go out by themselves, whatever is typed (price guide, 2026-12-22): priced after a person looks.
  var PROJECT_FAMILIES = ['exhaust', 'gas_line', 'fire', 'station', 'full_kitchen', 'refrigeration'];

  var DEFAULTS = {
    enabled: true,            // the President's off switch: off = every inquiry goes to Sales
    vat: 'added',             // 'added' = 12% shown and added to the total | 'exclusive' = "VAT exclusive" note, no VAT line
    downPct: 65,              // down payment
    validDays: 15,
    maxLines: 40,
    maxQty: 20,               // units of ONE code in a quote; more than this is a volume order for Sales
    familiesOff: []           // families switched off for instant quotes without a deploy
  };
  var LINE_KEYS = ['code', 'qty', 'specs', 'change', 'note', 'infoOnly'];

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function text(s, max) { return typeof s === 'string' ? s.replace(/[\x00-\x1F\x7F]/g, ' ').trim().slice(0, max || 300) : ''; }
  function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
  function settingsOf(s) { var o = {}, k; for (k in DEFAULTS) o[k] = isObj(s) && has(s, k) && s[k] !== undefined ? s[k] : DEFAULTS[k]; return o; }

  /** price list value -> a usable price, or null. A blank, zero, negative or non-number price is NO price. */
  function listPrice(prices, code) {
    if (!isObj(prices) || !has(prices, code)) return null;
    var v = isObj(prices[code]) ? prices[code].price : prices[code];
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  }

  // Words that make a note a request for something other than the standard item. It only ever sends MORE to a person:
  // a note it misses still prints on the quotation, under the standard specs that were quoted.
  var CHANGE_WORDS = /\d\s*(?:mm|cm|m|meters?|metres?|metro|ft|feet|inch(?:es)?)\b|\d\s*["\u201d]|\d\s*x\s*\d|\b(?:custom\w*|chang\w*|instead|different|bigger|smaller|longer|shorter|wider|taller|deeper|thick\w*|thin\w*|without|except|remov\w*|add(?:ed)?|extra|gauge|ga|(?:ss\s?)?(?:316l?|201|430)|wheels?|cast[eo]rs?|gulong|palit\w*|dagdag\w*|lagyan|wala(?:ng)?|mas|iba(?:ng)?|discount\w*|tawad|less|cheaper|budget)\b/i;
  function noteAsksChange(s) { return CHANGE_WORDS.test(String(s == null ? '' : s)); }

  /** The specs a visitor picked, against the item's own list. -> { error } | { picked:[{label,value,standard}] } */
  function readSpecs(item, given) {
    if (given === undefined || given === null) given = {};
    if (!isObj(given)) return { error: 'the specs are not valid.' };
    var list = item.specs || [], picked = [], bad = Object.keys(given).filter(function (k) { return !list.some(function (s) { return s.key === k; }); });
    if (bad.length) return { error: 'unknown spec "' + String(bad[0]).slice(0, 30) + '".' };
    for (var i = 0; i < list.length; i++) {
      var s = list[i], v = has(given, s.key) ? given[s.key] : s.options[0];     // the first option is the standard one
      if (s.options.indexOf(v) < 0) return { error: s.label + ' has no such choice.' };
      picked.push({ label: s.label, value: v, standard: v === s.options[0] });
    }
    return { picked: picked };
  }

  /**
   * check({ lines, buyer, notes }, { catalogue, prices, settings })
   *   lines     [{ code, qty, specs?, change?, note?, infoOnly? }]
   *               specs    { key: option }, from the item's own choices; the first option of each is the standard
   *               change   the visitor's own size or layout, in their words
   *               note     goes to a person, unless infoOnly is true and the words don't ask for a change
   *   notes     for the whole inquiry; goes to a person only when the words ask for a change
   *   buyer     { entityType: 'private' | 'government' }
   *   catalogue { code: { name, size, family, unit?, standard, specs?:[{key,label,options}] } }   the published items
   * -> { ok:false, errors }                                      the request is malformed: nothing is quoted
   *  | { ok:true, mode:'auto'|'review', reasons:[..], lines, totals|null, terms }
   * mode 'review' never carries a total, so a half-priced basket can't be read as a quote.
   */
  function check(req, ctx) {
    var prices = (ctx && ctx.prices) || {};
    return decide(req, ctx, function (code) { return listPrice(prices, code); });
  }

  /** The same decision with no price list at hand, for a visitor's own page. The server decides again when it is sent. */
  function precheck(req, ctx) {
    return forVisitor(decide(req, ctx, function (code, item) { return item.standard === true ? 0 : null; }));
  }

  /** What a visitor's page or the assistant may see of a result: no price, amount, total or term with a figure. */
  function forVisitor(r) {
    if (!r.ok) return { ok: false, errors: r.errors };
    return { ok: true, mode: r.mode, reasons: r.reasons.map(function (x) { return x.key === 'no_price' ? { key: 'team', text: x.name + ' is quoted by our team.' } : { key: x.key, text: x.text }; }), notes: r.notes,
      lines: r.lines.map(function (l) { return { n: l.n, code: l.code, name: l.name, size: l.size, unit: l.unit, qty: l.qty, specs: l.specs, change: l.change, note: l.note, standard: l.standard }; }) };
  }

  function decide(req, ctx, priceOf) {
    var S = settingsOf(ctx && ctx.settings), cat = (ctx && ctx.catalogue) || {};
    var raw = isObj(req) && Array.isArray(req.lines) ? req.lines : null, errors = [], reasons = [], out = [], units = {};
    if (!raw || !raw.length) return { ok: false, errors: ['Add at least one item.'] };
    if (raw.length > S.maxLines) return { ok: false, errors: ['A quote can have up to ' + S.maxLines + ' lines.'] };
    function why(code, msg, name) { if (!reasons.some(function (r) { return r.key === code && r.text === msg; })) reasons.push({ key: code, text: msg, name: name || '' }); }

    raw.forEach(function (l, i) {
      var n = i + 1;
      if (!isObj(l)) { errors.push('Item ' + n + ' is not valid.'); return; }
      var extra = Object.keys(l).filter(function (k) { return LINE_KEYS.indexOf(k) < 0; });
      if (extra.length) { errors.push('Item ' + n + ' has an unknown field "' + String(extra[0]).slice(0, 30) + '".'); return; }   // a typed price is refused, never used
      var code = typeof l.code === 'string' ? l.code : '', item = has(cat, code) ? cat[code] : null;
      if (!item) { errors.push('Item ' + n + ' is not in the catalogue.'); return; }
      if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 999) { errors.push('"' + item.name + '": the quantity must be a whole number from 1.'); return; }
      var sp = readSpecs(item, l.specs);
      if (sp.error) { errors.push('"' + item.name + '": ' + sp.error); return; }
      units[code] = (units[code] || 0) + l.qty;
      var change = text(l.change), note = text(l.note, 500), p = priceOf(code, item), std = true;
      var odd = sp.picked.filter(function (x) { return !x.standard; });
      if (PROJECT_FAMILIES.indexOf(item.family) >= 0) { std = false; why('project', item.name + ' is quoted per project.'); }
      else if (S.familiesOff.indexOf(item.family) >= 0) { std = false; why('off', item.name + ' is checked by our team first.'); }
      else if (change) { std = false; why('customized', item.name + ' has its own size.'); }
      else if (odd.length) { std = false; why('customized', item.name + ' has a change: ' + odd.map(function (x) { return x.label + ', ' + x.value; }).join('; ') + '.'); }
      else if (note && (l.infoOnly !== true || noteAsksChange(note))) { std = false; why('note', item.name + ' has a note to check.'); }
      else if (p === null) { std = false; why('no_price', item.name + ' has no price on the list yet.', item.name); }
      out.push({ n: n, code: code, name: item.name, size: item.size || '', unit: item.unit || 'pc', qty: l.qty, specs: sp.picked, change: change, note: note, standard: std, price: std ? p : null, amount: std ? round2(p * l.qty) : null });
    });
    if (errors.length) return { ok: false, errors: errors };

    Object.keys(units).forEach(function (c) { if (units[c] > S.maxQty) why('volume', units[c] + ' pieces of ' + cat[c].name + ' is a volume order.'); });
    if (isObj(req.buyer) && req.buyer.entityType === 'government') why('government', 'Government purchases follow bidding rules.');
    var notes = text(req.notes, 1000);
    if (notes && noteAsksChange(notes)) why('note', 'The notes ask for something our team should check.');
    if (S.enabled !== true) why('switched_off', 'Instant quotes are switched off.');

    var auto = reasons.length === 0;
    if (!auto) out.forEach(function (l) { l.price = null; l.amount = null; });
    return { ok: true, mode: auto ? 'auto' : 'review', reasons: reasons, notes: notes, lines: out, totals: auto ? totals(out, S) : null, terms: terms(S) };
  }

  function totals(lines, S) {
    var sub = round2(lines.reduce(function (a, l) { return a + l.amount; }, 0));
    var vat = S.vat === 'added' ? round2(sub * 0.12) : 0, total = round2(sub + vat), down = round2(total * S.downPct / 100);
    return { subtotal: sub, vatMode: S.vat, vat: vat, total: total, down: down, balance: round2(total - down) };
  }

  function terms(S) {
    return ['Payment: ' + S.downPct + '% down payment, ' + (100 - S.downPct) + '% upon delivery.', 'Valid for ' + S.validDays + ' days from the quote date.',
      S.vat === 'added' ? 'The total includes the 12% VAT shown above.' : 'Prices are VAT exclusive.',
      'Delivery and installation are quoted separately once the site is confirmed.', 'SS304 stainless steel. 12-month warranty on workmanship.'];
  }

  /**
   * approvalFor(quote) — the builder's side of the same rule. quote: { lines:[{ standard, price, listPrice }], discount, downPct, validDays }
   * -> { needsApproval, reasons }.  All standard, at the list price, standard terms: no approval, at any total.
   */
  function approvalFor(q, settings) {
    var S = settingsOf(settings), r = [], ls = isObj(q) && Array.isArray(q.lines) ? q.lines : [];
    if (!ls.length) r.push('The quote has no lines.');
    ls.forEach(function (l, i) {
      var name = text(l && l.name, 80) || 'Line ' + (i + 1);
      if (!l || l.standard !== true) r.push(name + ' is customized.');
      else if (typeof l.listPrice !== 'number' || l.price !== l.listPrice) r.push(name + ' is not at the list price.');
    });
    if (Number(q && q.discount) !== 0) r.push('There is a discount.');
    if (q && q.downPct !== undefined && q.downPct !== S.downPct) r.push('The down payment is not ' + S.downPct + '%.');
    if (q && q.validDays !== undefined && q.validDays !== S.validDays) r.push('The validity is not ' + S.validDays + ' days.');
    return { needsApproval: r.length > 0, reasons: r };
  }

  /** Every peso amount written in a text, as numbers, whether typed with the peso sign, PHP, "pesos" or a k. */
  function pesoAmounts(s) {
    var out = [], m, t = String(s == null ? '' : s), re = /(?:₱|\bphp\b|\bp(?=\d))\s*([\d][\d,]*(?:\.\d+)?)\s*(k\b)?|([\d][\d,]*(?:\.\d+)?)\s*(k)?\s*(?:pesos?|php)\b/gi;
    while ((m = re.exec(t))) { var n = Number((m[1] || m[3]).replace(/,/g, '')); if (m[2] || m[4]) n *= 1000; if (isFinite(n)) out.push(n); }
    return out;
  }
  /** The website assistant passes no allowed amounts, so any peso amount in its reply is stopped. -> { ok, stray } */
  function checkReply(reply, allowed) {
    var ok = (allowed || []).map(function (n) { return Math.round(Number(n)); });
    var stray = pesoAmounts(reply).filter(function (n) { return ok.indexOf(Math.round(n)) < 0; });
    return { ok: stray.length === 0, stray: stray };
  }
  /** Anything that reads like a price in a website chat, sizes and phone numbers aside. Used where NO amount may be said. */
  var MONEY = /₱|\bphp\b|\bpesos?\b|\bp\s?\d|\b\d+(?:\.\d+)?\s*k\b|\b\d+(?:\.\d+)?\s*(?:thousand|libo)\b|\b\d{1,3}(?:,\d{3})+\b(?!\s*(?:mm|cm|m\b|x\b|×))|\b[1-9]\d{4,6}\b(?!\s*(?:mm|cm))/i;
  function mentionsMoney(s) { return MONEY.test(String(s == null ? '' : s)); }
  function amountsOf(result) {
    if (!result || !result.totals) return [];
    var t = result.totals, a = [t.subtotal, t.vat, t.total, t.down, t.balance];
    result.lines.forEach(function (l) { a.push(l.price, l.amount); });
    return a;
  }

  return { DEFAULTS: DEFAULTS, PROJECT_FAMILIES: PROJECT_FAMILIES, listPrice: listPrice, check: check, precheck: precheck, forVisitor: forVisitor, noteAsksChange: noteAsksChange, approvalFor: approvalFor, checkReply: checkReply, mentionsMoney: mentionsMoney, pesoAmounts: pesoAmounts, amountsOf: amountsOf };
});
