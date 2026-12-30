import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const IQ = createRequire(import.meta.url)('../functions/instant-quote.js');

const catalogue = {
  'T-900': { name: 'Table 900', size: '900 x 600 x 850 mm', family: 'prep' },
  'S-600': { name: 'Sink 600', size: '600 x 600 x 850 mm', family: 'sink' },
  'N-1': { name: 'No price item', size: '', family: 'rack' },
  'EX': { name: 'Exhaust system', size: '', family: 'exhaust' },
};
const prices = { 'T-900': 1000, 'S-600': { price: 2000.5 }, 'N-1': 0, 'EX': 5000 };
const ctx = (settings) => ({ catalogue, prices, settings });
const run = (lines, settings, buyer) => IQ.check({ lines, buyer }, ctx(settings));

test('all standard goes out by itself, with VAT and the down payment worked out', () => {
  const r = run([{ code: 'T-900', qty: 2 }, { code: 'S-600', qty: 1 }]);
  assert.equal(r.mode, 'auto');
  assert.deepEqual(r.totals, { subtotal: 4000.5, vatMode: 'added', vat: 480.06, total: 4480.56, down: 2912.36, balance: 1568.2 });
});
test('VAT exclusive adds nothing', () => assert.equal(run([{ code: 'T-900', qty: 1 }], { vat: 'exclusive' }).totals.total, 1000));
test('there is no cap on the total of an all-standard quote', () => {
  const big = { ...prices, 'T-900': 900000 };
  assert.equal(IQ.check({ lines: [{ code: 'T-900', qty: 20 }] }, { catalogue, prices: big }).mode, 'auto');
});
for (const [name, lines, key, settings, buyer] of [
  ['a changed size', [{ code: 'T-900', qty: 1, change: 'make it 1,350 mm' }], 'customized'],
  ['one changed line among standard ones', [{ code: 'S-600', qty: 1 }, { code: 'T-900', qty: 1, change: 'with wheels' }], 'customized'],
  ['an item with no price', [{ code: 'N-1', qty: 1 }], 'no_price'],
  ['project work even with a price on file', [{ code: 'EX', qty: 1 }], 'project'],
  ['a volume order', [{ code: 'T-900', qty: 21 }], 'volume'],
  ['a volume order split over lines', [{ code: 'T-900', qty: 11 }, { code: 'T-900', qty: 11 }], 'volume'],
  ['a government buyer', [{ code: 'T-900', qty: 1 }], 'government', undefined, { entityType: 'government' }],
  ['the off switch', [{ code: 'T-900', qty: 1 }], 'switched_off', { enabled: false }],
  ['a switched-off family', [{ code: 'T-900', qty: 1 }], 'off', { familiesOff: ['prep'] }],
]) test(name + ' goes to a person and shows no price at all', () => {
  const r = run(lines, settings, buyer);
  assert.equal(r.mode, 'review');
  assert.ok(r.reasons.some((x) => x.key === key));
  assert.equal(r.totals, null);
  assert.ok(r.lines.every((l) => l.price === null && l.amount === null));
});
test('a price sent by the visitor is refused, never used', () => {
  const r = run([{ code: 'T-900', qty: 1, price: 1 }]);
  assert.equal(r.ok, false); assert.match(r.errors[0], /unknown field "price"/);
});
test('bad quantities, unknown codes and prototype names are refused', () => {
  for (const l of [{ code: 'T-900', qty: 0 }, { code: 'T-900', qty: 1.5 }, { code: 'T-900', qty: '2' }, { code: 'X', qty: 1 }, { code: 'constructor', qty: 1 }, null]) assert.equal(run([l]).ok, false);
  assert.equal(run([]).ok, false);
});
test('nothing returned names a cost, margin or rate', () => {
  assert.doesNotMatch(JSON.stringify(run([{ code: 'T-900', qty: 1 }])), /\b(cost|margin|markup|perMetre|rate)\b/i);
});
test('builder: standard at list price needs no approval; anything else does', () => {
  const L = { name: 'Table', standard: true, price: 1000, listPrice: 1000 };
  const ok = { lines: [L], discount: 0, downPct: 65, validDays: 15 };
  assert.equal(IQ.approvalFor(ok).needsApproval, false);
  assert.equal(IQ.approvalFor({ ...ok, lines: [{ ...L, standard: false }] }).needsApproval, true);
  assert.equal(IQ.approvalFor({ ...ok, lines: [{ ...L, price: 900 }] }).needsApproval, true);
  assert.equal(IQ.approvalFor({ ...ok, lines: [{ ...L, listPrice: undefined }] }).needsApproval, true);
  assert.equal(IQ.approvalFor({ ...ok, discount: 5 }).needsApproval, true);
  assert.equal(IQ.approvalFor({ ...ok, downPct: 50 }).needsApproval, true);
  assert.equal(IQ.approvalFor({ lines: [], discount: 0 }).needsApproval, true);
});
test('assistant: an amount the price check did not return is caught', () => {
  const a = IQ.amountsOf(run([{ code: 'T-900', qty: 2 }]));
  assert.equal(IQ.checkReply('Total po is ₱2,240.00 with VAT', a).ok, true);
  assert.deepEqual(IQ.checkReply('Sige po, ₱1,500 na lang', a).stray, [1500]);
  assert.deepEqual(IQ.checkReply('mga 15k pesos po', a).stray, [15000]);
  assert.deepEqual(IQ.checkReply('PHP 999 or P888', a).stray, [999, 888]);
  assert.equal(IQ.checkReply('900 mm, 2 burners, 15 days', a).ok, true);
});

// ── specs and notes; no prices on the website (owner, 2026-12-29) ──
const spec = { 'T-900': { ...catalogue['T-900'], standard: true, specs: [{ key: 'grade', label: 'Material', options: ['SS304', 'SS316'] }, { key: 'upper', label: 'Upper shelves', options: ['None', '1'] }] }, 'N-1': { ...catalogue['N-1'], standard: false } };
const one = (l, notes) => IQ.check({ lines: [{ code: 'T-900', qty: 1, ...l }], notes }, { catalogue: spec, prices });
test('standard specs, picked or left alone, still quote by themselves', () => {
  assert.equal(one({}).mode, 'auto');
  const r = one({ specs: { grade: 'SS304', upper: 'None' } });
  assert.equal(r.mode, 'auto'); assert.deepEqual(r.lines[0].specs.map((s) => s.value), ['SS304', 'None']);
});
test('any other spec goes to a person and names the change', () => {
  const r = one({ specs: { grade: 'SS316' } });
  assert.equal(r.mode, 'review'); assert.equal(r.totals, null); assert.match(r.reasons[0].text, /Material, SS316/);
});
test('a spec or choice that does not exist is refused', () => {
  for (const specs of [{ price: '1' }, { grade: 'Gold' }, { constructor: 'x' }, ['SS304'], 'SS304']) assert.equal(one({ specs }).ok, false, JSON.stringify(specs));
});
test('an item note goes to a person unless it is only information', () => {
  assert.equal(one({ note: 'For our second branch' }).mode, 'review');
  assert.equal(one({ note: 'For our second branch', infoOnly: true }).mode, 'auto');
  assert.equal(one({ note: 'For our second branch', infoOnly: 'yes' }).mode, 'review');
  assert.equal(one({ note: 'Make it 1,350 mm', infoOnly: true }).mode, 'review');
});
test('notes for the whole inquiry go to a person only when they ask for a change', () => {
  for (const n of ['', 'Please call after 5 PM', 'We open on January 20, 2027', 'Sa Imus po ang delivery']) assert.equal(one({}, n).mode, 'auto', n);
  for (const n of ['Can the table be 1.35m', 'with wheels po', 'May discount po ba', 'mas mahaba po sana', 'lagyan ng gulong', 'use SS316', '48" long', 'add a shelf']) assert.equal(one({}, n).mode, 'review', n);
  assert.equal(one({}, 'Please call after 5 PM').notes, 'Please call after 5 PM');
});
test('the visitor sees the same decision and never a price, with or without the list at hand', () => {
  const reqs = [{ lines: [{ code: 'T-900', qty: 2 }] }, { lines: [{ code: 'T-900', qty: 1, specs: { upper: '1' }, note: 'x' }] }, { lines: [{ code: 'N-1', qty: 1 }] }];
  for (const q of reqs) {
    const full = IQ.check(q, { catalogue: spec, prices }), a = IQ.forVisitor(full), b = IQ.precheck(q, { catalogue: spec });
    assert.equal(a.mode, full.mode); assert.deepEqual(a, b);
    assert.doesNotMatch(JSON.stringify(a), /"(price|amount|totals?|vat|down|terms)"|1000|₱/i);
  }
  assert.equal(IQ.forVisitor(IQ.check({ lines: [] }, {})).ok, false);
});
test('website chat: anything that reads like a price is caught; sizes, dates and phone numbers are not', () => {
  for (const t of ['₱30,000 po', 'mga 40k po', 'nasa 40 thousand', '40,000 po', 'P40000', '45000 lang', '30 libo', 'PHP 500', '500 pesos']) assert.equal(IQ.mentionsMoney(t), true, t);
  for (const t of ['1200 mm po', '1,200 mm', '1,200 x 600 mm', '2300 mm', '14 to 28 days', 'call 0927 683 6300', 'BKIMWB261229-008R1', 'January 10, 2027', '65% down payment', 'SS304', '4 burner', 'mga 1.3 meters']) assert.equal(IQ.mentionsMoney(t), false, t);
});
