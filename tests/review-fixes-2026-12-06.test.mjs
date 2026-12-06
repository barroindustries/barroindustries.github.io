// tests/review-fixes-2026-12-06.test.mjs — pins the bug fixes from the 2026-12-06 operations review.
//
//   F1  Deleting a recorded sales order posts a REVERSAL row (owner ruling 2026-08-10: reverse, never delete). Every
//       income / VAT / rollup total used to ADD it, doubling the revenue and the output VAT. A row carrying
//       `reversalOf` now counts against its account (window.ledgerSign / ledgerAmount, js/money-core.js).
//   F3  Confirmed payments are booked on the day the money was received (paymentDate), not the confirmation day.
//   F7  A new expense can only be created 'pending' (firestore.rules).
//   Q1  onQuoteWon read `client` / `qno`, but quotes store `clientName` / `quoteNumber`: job_costs were blank.
//   Q2  A quote marked Lost (or Rejected) refuses client responses on its public link.
//   Q5  A quote whose client asked for changes can be marked Lost.
//
// Pure functions are exercised directly; Cloud Function / rules / Firestore-bound code is pinned by source text,
// the same way tests/quote-request-callables.test.mjs and tests/payment-claims-rules.test.mjs do.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
globalThis.window = globalThis;
const money = require('../js/money-core.js');
// Same stub as tests/money.test.mjs (config.js is not loaded in Node): accountType first, then type.
window.ledgerKind = function (row) {
  if (row && typeof row.accountType === 'string') return row.accountType;
  if (!row) return 'expense';
  return row.type === 'credit' ? 'income' : 'expense';
};
const { computeVatSummary } = require('../js/bir.js');
const { _rollupDelta } = require('../js/finance-ledger.js');
const SF = require('../js/sales-flow-core.js');
const PC = require('../js/payment-claims-core.js');

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} ≈ ${b}`);

// The original sales-order receipt and the reversal departments.js posts when the order is deleted.
const SALE = { refNumber: 'SO-o1', date: '2026-11-18', type: 'credit', accountType: 'income', account: 'Sales Revenue',
  category: 'Sales Revenue', amount: 112000, vatAmount: 12000, vatTreatment: 'inclusive', bankAccountId: 'ba1', bankFlow: 'in' };
const REVERSAL = { refNumber: 'SO-o1-REV', date: '2026-12-06', type: 'debit', accountType: 'income', account: 'Sales Revenue',
  category: 'Sales Revenue', amount: 112000, vatAmount: 12000, vatTreatment: 'inclusive', bankAccountId: 'ba1', bankFlow: 'out',
  reversalOf: 'SO-o1' };

describe('F1 — a reversal row subtracts', () => {
  it('ledgerSign / ledgerAmount: -1 only for a row carrying reversalOf', () => {
    assert.equal(window.ledgerSign(SALE), 1);
    assert.equal(window.ledgerSign(REVERSAL), -1);
    assert.equal(window.ledgerSign(null), 1);
    assert.equal(window.ledgerAmount(SALE), 112000);
    assert.equal(window.ledgerAmount(REVERSAL), -112000);
    assert.equal(window.ledgerAmount({ amount: '50' }), 50);
    assert.equal(window.ledgerAmount({}), 0);
    assert.equal(money.ledgerAmount, window.ledgerAmount, 'exported for Node');
  });

  it('VAT summary: the sale and its reversal net to zero output VAT and zero sales', () => {
    const v = computeVatSummary([SALE, REVERSAL]);
    near(v.outputVat, 0);
    near(v.vatableSales, 0);
    near(v.exemptSales, 0);
    // and the sale alone is unchanged
    const s = computeVatSummary([SALE]);
    near(s.outputVat, 12000);
    near(s.vatableSales, 100000);
  });

  it('VAT summary: a reversal with no vatAmount reverses the legacy 12% fallback exactly', () => {
    const sale = { ...SALE, vatAmount: undefined }; delete sale.vatAmount;
    const rev = { ...REVERSAL }; delete rev.vatAmount;
    near(computeVatSummary([sale, rev]).outputVat, 0);
  });

  it('VAT summary: a reversed expense takes its input VAT back out', () => {
    const exp = { type: 'debit', accountType: 'expense', category: 'Materials', amount: 1120, inputVat: 120 };
    near(computeVatSummary([exp, { ...exp, type: 'credit', reversalOf: 'EXP-1' }]).inputVat, 0);
  });

  it('finance_rollup delta: the reversal removes the income and the output VAT', () => {
    const a = _rollupDelta(SALE), b = _rollupDelta(REVERSAL);
    assert.equal(a.income + b.income, 0);
    near(a.vatOutput + b.vatOutput, 0);
    assert.equal(b.month, '2026-12');
  });

  it('the P&L, statements, dashboards and digest sum through ledgerAmount (source pins)', () => {
    const fin = read('js/screens/finance.js');
    assert.match(fin, /const totIncome {2}= income\.reduce\(\(s,e\)=>s\+window\.ledgerAmount\(e\),0\)/);
    assert.match(fin, /const totExpense = expense\.reduce\(\(s,e\)=>s\+window\.ledgerAmount\(e\),0\)/);
    assert.match(fin, /rs\.reduce\(\(s,e\)=>s\+window\.ledgerAmount\(e\),0\)/, 'category totals');
    const bir = read('js/bir.js');
    assert.match(bir, /const totIncome = income\.reduce\(\(s, e\) => s \+ window\.ledgerAmount\(e\), 0\)/, 'Financial Statement');
    assert.match(bir, /const cumIncome = cumRows\.filter\(r => ledgerKind\(r\) === 'income'\)\.reduce\(\(s, e\) => s \+ window\.ledgerAmount\(e\), 0\)/);
    const dash = read('js/screens/dashboards.js');
    assert.doesNotMatch(dash, /ledgerKind\(\w\)\s*===\s*'income'[^\n]*\(e\.amount\|\|0\)/, 'no dashboard income total adds raw amounts');
    assert.doesNotMatch(dash, /ledgerKind\(l\)===\s*'income'[^\n]*l=>l\.amount\)/, 'no dashboard income sum() adds raw amounts');
    assert.match(read('scripts/daily-digest.js'), /const amt = \(r\.reversalOf \? -1 : 1\) \* \+\(r\.amount \|\| 0\);/);
  });

  it('the sales-order reversal copies the original VAT and flips its bank leg (source pin)', () => {
    const dep = read('js/departments.js');
    const i = dep.indexOf("ref: ledgerRef + '-REV'");
    assert.ok(i > 0, 'reversal post found');
    const block = dep.slice(i, i + 1800);
    assert.match(block, /reversalOf: ledgerRef/);
    assert.match(block, /ledgerRow\.vatAmount != null \? \{ vatAmount: ledgerRow\.vatAmount \} : \{\}/);
    assert.match(block, /bankFlow: ledgerRow\.bankFlow === 'in' \? 'out' : 'in'/);
    assert.match(block, /bankAccountId: ledgerRow\.bankAccountId/);
  });
});

describe('F3 — income is booked on the day the money was received', () => {
  it('receivedDate: a valid past date wins; missing, malformed or future falls back to today', () => {
    assert.equal(SF.receivedDate('2025-12-31', '2026-01-02'), '2025-12-31');
    assert.equal(SF.receivedDate('2026-01-02', '2026-01-02'), '2026-01-02');
    assert.equal(SF.receivedDate('', '2026-01-02'), '2026-01-02');
    assert.equal(SF.receivedDate(undefined, '2026-01-02'), '2026-01-02');
    assert.equal(SF.receivedDate('2026-01-03', '2026-01-02'), '2026-01-02', 'future date');
    assert.equal(SF.receivedDate('31/12/2025', '2026-01-02'), '2026-01-02', 'malformed');
    assert.equal(SF.receivedDate('2025-12', '2026-01-02'), '2026-01-02', 'month only');
  });

  it('sales-order confirmation: a 31-Dec payment confirmed 2-Jan posts to 31-Dec', () => {
    const PRES = { uid: 'u-pres', isPresident: true, isFinanceTier: false };
    const o = { id: 'o1', quoteId: 'q1', quoteNumber: 'BK-1', clientName: 'Acme', projectId: 'p1', flowVersion: 2,
      status: 'pending', contractAmount: 100000, paymentReceived: 50000, paymentMethod: 'bank', vatTreatment: 'inclusive',
      orRef: 'OR-1', paymentDate: '2025-12-31', receiptUrl: 'https://r/1', createdBy: 'u-s', createdByName: 'Uriel',
      paymentConfirm: { requestedAt: '2025-12-31T01:00:00.000Z', requestedBy: 'u-s', decision: null, resubmits: 0 } };
    const ctx = { today: '2026-01-02', nowIso: '2026-01-02T02:00:00.000Z', who: 'Neil', whoUid: 'u-pres', viewer: PRES,
      acct: { bankAccountId: 'ba1' }, bankTag: { bankAccountId: 'ba1', bankFlow: 'in' }, sanitize: (r) => r };
    const plan = SF.planConfirmation(o, { id: 'p1', amountCollected: 0, contractAmount: 100000 }, ctx);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.equal(plan.ledgerEntry.date, '2025-12-31');
  });

  it('payment-claim confirmation: posts on the claim paymentDate', () => {
    const PRES = { uid: 'u-pres', isPresident: true, isFinanceTier: false };
    const claim = { id: 'c1', kind: 'balance', orderId: 'o1', projectId: 'p1', quoteNumber: 'BK-1', clientName: 'Acme',
      paymentReceived: 35000, paymentMethod: 'bank', vatTreatment: 'inclusive', orRef: 'OR-1', paymentDate: '2025-12-31',
      receiptUrl: 'https://x/r.jpg', status: 'pending', createdBy: 'u-s', createdByName: 'Uriel' };
    const ctx = { today: '2026-01-02', nowIso: '2026-01-02T02:00:00.000Z', who: 'Neil', viewer: PRES, paNumber: 'PA-1',
      acct: { bankAccountId: 'ba1' }, bankTag: { bankAccountId: 'ba1' }, sanitize: (r) => r };
    const plan = PC.planConfirmation(claim, { id: 'p1', projectNo: 'JP-1', contractAmount: 100000, amountCollected: 65000, arBalance: 35000 }, ctx);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.equal(plan.ledgerEntry.date, '2025-12-31');
  });
});

describe('F7 — a new expense is always pending', () => {
  it('firestore.rules pins status on expense create', () => {
    const rules = read('firestore.rules');
    const i = rules.indexOf('match /expenses/{docId}');
    const block = rules.slice(i, i + 2600);
    assert.match(block, /allow create: if isAuth\(\) && hasProfile\(\) && request\.resource\.data\.createdBy == request\.auth\.uid\s*\n\s*&& request\.resource\.data\.get\('status', 'pending'\) == 'pending';/);
  });
});

describe('Q1 — won quotes seed job_costs with the real client and quote number', () => {
  it('onQuoteWon reads clientName / quoteNumber (legacy names as fallback) and total → grandTotal', () => {
    const fn = read('functions/index.js');
    const i = fn.indexOf("const WON_VALUES = ['won', 'accepted'];");
    const block = fn.slice(i, i + 4000);
    assert.match(block, /const clientName = after\.clientName \|\| after\.client \|\| '';/);
    assert.match(block, /const quoteNo = after\.quoteNumber \|\| after\.qno \|\| '';/);
    assert.match(block, /const revenue = Number\(after\.total\) \|\| Number\(after\.grandTotal\) \|\| 0;/);
    assert.doesNotMatch(block, /clientName: after\.client \|\|/, 'both job_costs writes use the resolved name');
  });
});

describe('Q2 — a lost quote no longer takes client responses', () => {
  it('respondToQuote refuses (both actions) when the linked source quote is lost or rejected', () => {
    const fn = read('functions/index.js');
    const i = fn.indexOf('exports.respondToQuote');
    const block = fn.slice(i, i + 9000);
    const guard = block.indexOf("['lost', 'rejected'].includes(qSnap.data().status)");
    assert.ok(guard > 0, 'guard present');
    assert.ok(guard < block.indexOf('tx.update(mirrorRef'), 'guard runs inside the transaction, before the write');
    assert.match(block.slice(guard - 200, guard + 300), /qSnap\.data\(\)\.shareToken === token/);
    assert.match(block, /This quotation is no longer open/);
  });
});

describe('Q5 — a client-requested-changes quote can be marked Lost', () => {
  const q = (over = {}) => ({ id: 'q1', status: 'filed', ...over });
  it('client asked for changes → Lost allowed; President returned it → not', () => {
    assert.equal(SF.canMarkLost(q({ status: 'needs_revision', clientResponse: { status: 'changes_requested' } }), false), true);
    assert.equal(SF.canMarkLost(q({ status: 'needs_revision' }), false), false, 'returned by the President');
    assert.equal(SF.canMarkLost(q({ status: 'needs_revision', clientResponse: { status: 'accepted' } }), false), false);
    assert.equal(SF.canMarkLost(q({ status: 'needs_revision', clientResponse: { status: 'changes_requested' } }), true), false, 'superseded');
    assert.equal(SF.canMarkLost(q({ status: 'needs_revision', clientResponse: { status: 'changes_requested' }, salesOrderId: 's1' }), false), false);
  });
});
