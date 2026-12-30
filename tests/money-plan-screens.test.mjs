// tests/money-plan-screens.test.mjs — what Finance › Money Plan WRITES, run for real (js/screens/money-plan.js, MONEY-PLAN-SPEC-2026-12-29).
// The real screen file, the real rules file and the real postCDJToLedger / postCRJToLedger run in a vm against a small in-memory database whose transaction checks reads
// again before it commits, as Firestore's does. Every name and figure is made up. Run with: node --test tests/*.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { read, sliceOf } from './fixtures/sales-flow-harness.mjs';

const DEPT = read('js/departments.js'), SCREEN = read('js/screens/money-plan.js'), TODAY = read('js/screens/money-today.js'), FIN = read('js/screens/finance.js'), RULES = read('firestore.rules');
function world({ closedMonth = '', mirrorFails = false, role = 'president' } = {}) {
  const store = {}, legs = [], mirror = [], audits = [], reads = [];
  const col = (c) => (store[c] || (store[c] = {}));
  const ref = (c, id) => ({ id, c, async get() { const d = col(c)[id]; return { exists: d !== undefined, id, data: () => d }; }, async set(v, o) { col(c)[id] = o && o.merge ? { ...(col(c)[id] || {}), ...v } : { ...v }; }, async update(v) { assert.ok(col(c)[id], 'update of a missing doc'); Object.assign(col(c)[id], v); }, async delete() { delete col(c)[id]; } });
  let auto = 0;
  const db = { batch: () => { const w = []; return { set: (r, v, o) => w.push(() => r.set(v, o)), commit: async () => { for (const f of w) await f(); } }; },
    collection: (c) => { reads.push(c); const docs = (f) => ({ async get() { const l = Object.keys(col(c)).filter((id) => f(col(c)[id])).map((id) => ({ id, exists: true, data: () => col(c)[id] })); return { docs: l, empty: !l.length }; } });
      return { doc: (id) => ref(c, id || 'm' + (++auto)), async add(v) { const id = 'n' + (++auto); col(c)[id] = { ...v }; return { id }; }, ...docs(() => true), where: (k, op, v) => docs((d) => (op === '==' ? d[k] === v : typeof d[k] === 'string' && d[k] > v)) }; },
    async runTransaction(fn) {
      for (let tries = 0; tries < 5; tries++) {
        const seen = [], writes = [];
        await fn({ get: async (r) => { const s = await r.get(); seen.push([r, JSON.stringify(s.data())]); await null; return s; }, set: (r, v) => writes.push([r, v]), delete: (r) => writes.push([r]) });
        await new Promise((r) => setImmediate(r));
        if (seen.some(([r, was]) => JSON.stringify(col(r.c)[r.id]) !== was)) continue;
        for (const [r, v] of writes) await (v ? r.set(v) : r.delete());
        return;
      }
      throw new Error('contention');
    } };
  const ctx = vm.createContext({ console, Date, Math, JSON, Object, Array, String, Number, Promise, isNaN, isFinite, parseFloat, Set, setImmediate });
  Object.assign(ctx, { window: ctx, db, currentUser: { uid: 'u1', email: 'a@x.test' }, userProfile: { displayName: 'Tester' }, bizDate: () => '2030-01-10', today: () => '2030-01-10',
    firebase: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } }, logAudit: (...a) => audits.push(a), dbCacheInvalidate: () => {},
    assertPeriodOpen: async (d) => { if (closedMonth && d.startsWith(closedMonth)) throw new Error('The books for that month are closed.'); },
    ledgerMirrorFailed: (...a) => mirror.push(a.slice(1)),
    isRealPresident: () => role === 'president', ledgerForPeriod: async () => ({ docs: [] }), Projects: { normalize: (x) => ({ id: x.id, ...x.data() }) },
    BankAccounts: { computeBalances: (a) => Object.fromEntries(a.map((x) => [x.id, { balance: Number(x.openingBalance) || 0 }])), pick: async (id) => (id ? { bankAccountId: id, bankAccountName: 'Bank' } : { bankAccountId: null, bankAccountName: null }) },
    Ledger: { postMulti: async (e) => { if (mirrorFails) throw new Error('offline'); legs.push(...e); return { existedAll: false }; } } });
  vm.runInContext(read('js/money-core.js'), ctx); vm.runInContext(read('js/money-plan-core.js'), ctx); vm.runInContext(read('js/money-today-core.js'), ctx);
  vm.runInContext(sliceOf(DEPT, 'function crjLedgerIncome(e)', '// v14 re-audit ROUND 2'), ctx);
  vm.runInContext(SCREEN, ctx); vm.runInContext(TODAY, ctx);
  const M = ctx.MoneyPlan, bill = (o = {}, d = []) => M.payableRows({ today: '2030-01-10', disbursements: d, items: [{ id: 'p1', payee: 'Supplier', amount: 1000, kind: 'materials', plan: 'must', certainty: 'confirmed', budgetLine: 'Materials', ...o }] }).rows[0];
  return { ctx, store, legs, mirror, audits, reads, UI: ctx.MoneyPlanUI, DAY: ctx.MoneyTodayUI, M, bill };
}
const pay = (o) => ({ amount: 400, date: '2030-01-09', reference: 'CHK 7', bankId: 'a', vat: 'exempt', ...o });

describe('paying a bill', () => {
  it('writes one ordinary disbursement entry that names the bill, and the same ledger row the journal screen makes', async () => {
    const w = world(); await w.UI.payBill(w.bill(), pay());
    const e = w.store.cash_disbursement_journal['bill-p1-1'];
    assert.equal(e.creditCash, 400); assert.equal(e.debitMaterial, 400); assert.equal(e.payableId, 'p1'); assert.equal(e.paySeq, 1); assert.equal(e.vatAmount, 0); assert.equal(e.bankAccountId, 'a'); assert.equal(e.addedBy, 'u1'); assert.equal(e.createdAt, 'TS');
    assert.equal(w.legs.length, 1); assert.equal(w.legs[0].ref, 'CDJ-bill-p1-1'); assert.equal(w.legs[0].amount, 400); assert.equal(w.legs[0].extra.bankFlow, 'out'); assert.equal(w.legs[0].category, 'COS – Direct Material');
    assert.equal(w.store.payables, undefined, 'the bill itself is not touched: what was paid is added up from the entries');
  });
  it('two taps, or two people, record one payment', async () => {
    const w = world(), b = w.bill(), r = await Promise.allSettled([w.UI.payBill(b, pay()), w.UI.payBill(b, pay())]);
    assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']); assert.equal(Object.keys(w.store.cash_disbursement_journal).length, 1); assert.equal(w.legs.length, 1);
  });
  it('the next payment is the next number, even after one was deleted', async () => {
    const w = world(); await w.UI.payBill(w.bill({}, [{ payableId: 'p1', creditCash: 100, paySeq: 3 }]), pay()); assert.ok(w.store.cash_disbursement_journal['bill-p1-4']);
  });
  it('more than what is left, nothing, or a closed month: nothing is written', async () => {
    const w = world({ closedMonth: '2029-12' });
    await assert.rejects(w.UI.payBill(w.bill({}, [{ payableId: 'p1', creditCash: 700 }]), pay()), /more than what is left/); await assert.rejects(w.UI.payBill(w.bill(), pay({ amount: '' })), /Enter an amount/);
    await assert.rejects(w.UI.payBill(w.bill(), pay({ date: '2029-12-31' })), /closed/); assert.deepEqual(w.store, {}); assert.equal(w.legs.length, 0);
  });
  it('VAT only when chosen, and never on labor or a loan', async () => {
    const vat = async (kind, v) => { const w = world(); await w.UI.payBill(w.bill({ kind }), pay({ amount: 112, vat: v })); return w.store.cash_disbursement_journal['bill-p1-1'].vatAmount; };
    assert.equal(await vat('materials', 'inclusive'), 12); assert.equal(await vat('expense', 'inclusive'), 12); assert.equal(await vat('expense', ''), 0); assert.equal(await vat('labor', 'inclusive'), 0); assert.equal(await vat('settle', 'inclusive'), 0);
  });
  it('a loan is a settlement leg, outside the expenses', async () => { const w = world(); await w.UI.payBill(w.bill({ kind: 'settle' }), pay()); assert.deepEqual(w.legs.map((l) => [l.ref, l.accountType]), [['CDJ-bill-p1-1-AP', 'liability']]); });
  it('saved but not mirrored is said out loud', async () => { const w = world({ mirrorFails: true }); await w.UI.payBill(w.bill(), pay()); assert.deepEqual(w.mirror, [['cash_disbursement_journal', 'bill-p1-1']]); });
});

describe('money received', () => {
  const row = (w, o) => w.M.receivableRows({ today: '2030-01-10', jobs: [{ id: 'j1', arBalance: 900 }], receipts: [], plans: [{ id: 'r1', client: 'C', amount: 900, plan: 'count', certainty: 'confirmed', ...o }] }).rows.find((r) => r.id === 'r1');
  it('a promise that is not a job posts as income, or as money coming back', async () => {
    const a = world(); await a.UI.receiveMoney(row(a), pay()); assert.deepEqual(a.legs.map((l) => [l.ref, l.accountType, l.extra.bankFlow]), [['CRJ-rcv-r1-1', 'income', 'in']]);
    const b = world(); await b.UI.receiveMoney(row(b, { notIncome: true }), pay()); assert.deepEqual(b.legs.map((l) => [l.ref, l.accountType]), [['CRJ-rcv-r1-1-AR', 'asset']]);
  });
  it('a job is refused here: it has its own Record Payment', async () => { const w = world(); await assert.rejects(w.UI.receiveMoney(row(w, { projectId: 'j1' }), pay()), /Record Payment/); assert.deepEqual(w.store, {}); });
});

describe('counting cash and loading a list', () => {
  it('a count needs a real amount and a day that has come', async () => {
    const w = world(); await assert.rejects(w.UI.countCash('a', '', '2030-01-10')); await assert.rejects(w.UI.countCash('a', '5', '2030-01-11')); await assert.rejects(w.UI.countCash('a', '5', '')); assert.deepEqual(w.store, {});
    await w.UI.countCash('a', '0', '2030-01-10'); assert.equal(w.store.finance_config.money_plan.counts.a.amount, 0);
  });
  it('a row that is there by then is left as it is', async () => {
    const w = world(); w.store.payables = { 'open-a': { amount: 1 } };
    const n = await w.UI.loadList({ receivables: [{ id: 'open-r', doc: { amount: 5 } }], payables: [{ id: 'open-a', doc: { amount: 9 } }, { id: 'open-b', doc: { amount: 7 } }], budgets: [] });
    assert.equal(n, 2); assert.equal(w.store.payables['open-a'].amount, 1); assert.equal(w.store.payables['open-b'].amount, 7); assert.equal(w.store.receivables['open-r'].createdBy, 'u1');
  });
});

describe('owner-only items', () => {
  const doc = (o) => ({ payee: 'Secret Lender', label: 'Secret', amount: 900, plan: 'must', certainty: 'confirmed', kind: 'settle', dueDate: '2030-01-15', budgetLine: 'Secret line', ...o });
  const seed = (w) => Object.assign(w.store, { bank_accounts: { b: { active: true, openingBalance: 5000 } }, payables: { s1: { payee: 'Steel', amount: 1000, plan: 'must', certainty: 'confirmed', kind: 'materials', dueDate: '2030-01-14', status: 'open' } }, owner_payables: { q1: { ...doc(), status: 'open' } },
    monthly_budgets: { '2030-01': { month: '2030-01', lines: [{ id: 'm', name: 'Materials', amount: 2000 }] } }, owner_budgets: { '2030-01': { month: '2030-01', lines: [{ id: 's', name: 'Secret line', amount: 900 }] } } });
  it('the President sees the true position; Finance never asks for his items, and no figure of theirs moves with them', async () => {
    const a = world(); seed(a); const his = await a.UI.readAll(); assert.equal(his.owner, true); assert.equal(his.f.end, 3100); assert.equal(his.p.totals.owed, 1900); assert.equal(his.budgets[0].lines.length, 2);
    const staff = async (amount) => { const w = world({ role: 'finance' }); seed(w); w.store.owner_payables.q1.amount = amount; const D = await w.UI.readAll(); assert.ok(!w.reads.some((c) => c.startsWith('owner_'))); assert.doesNotMatch(JSON.stringify(D), /Secret|private":true/); return D; };
    const s1 = await staff(900), s2 = await staff(4321); assert.equal(s1.f.end, 4000); assert.equal(s1.p.totals.owed, 1000); assert.equal(JSON.stringify(s1), JSON.stringify(s2));
    a.reads.length = 0; a.UI.asFinance(true); assert.equal(JSON.stringify(await a.UI.readAll()), JSON.stringify(s1)); assert.ok(!a.reads.some((c) => c.startsWith('owner_')));
  });
  it('a payment and its log carry the amount and nothing that names it', async () => {
    const w = world(); seed(w); const D = await w.UI.readAll(); await w.UI.payBill(D.p.rows.find((r) => r.private), pay({ reference: 'Secret ref', vat: 'inclusive' }));
    const e = w.store.cash_disbursement_journal['bill-q1-1']; assert.equal(e.payee, 'Owner withdrawal'); assert.equal(e.vatAmount, 0); assert.equal(e.creditCash, 400); assert.doesNotMatch(JSON.stringify([e, w.legs, w.audits]), /Secret/);
    assert.equal((await w.UI.readAll()).p.rows.find((r) => r.private).open, 500);
  });
  it('added, edited and closed in the owner collection, logged without a figure', async () => {
    const w = world(), id = await w.UI.savePromise('payables', null, doc(), true); assert.equal(w.store.payables, undefined); assert.equal(w.store.owner_payables[id].amount, 900);
    await w.UI.savePromise('payables', { id, private: true }, { status: 'closed', closedNote: 'x' }); assert.equal(w.store.owner_payables[id].status, 'closed'); assert.doesNotMatch(JSON.stringify(w.audits), /900|Secret|closed/);
  });
  it('a bill that becomes private leaves the shared list under a new id; one that was paid stays', async () => {
    const w = world(); w.store.payables = { 'open-secret': { ...doc(), status: 'open', createdBy: 'u9' }, paid: { ...doc(), status: 'open' } }; w.store.cash_disbursement_journal = { k: { payableId: 'paid', creditCash: 1 } };
    const id = await w.UI.savePromise('payables', { id: 'open-secret', private: false }, doc({ amount: 950 }), true); assert.equal(w.store.payables['open-secret'], undefined); assert.notEqual(id, 'open-secret'); assert.equal(w.store.owner_payables[id].amount, 950); assert.equal(w.store.owner_payables[id].createdBy, 'u9'); assert.equal(w.store.owner_payables[id].status, 'open'); assert.doesNotMatch(JSON.stringify(w.audits), /950/);
    await assert.rejects(w.UI.savePromise('payables', { id: 'paid', private: false }, doc(), true), /already recorded/); assert.ok(w.store.payables.paid);
    const back = await w.UI.savePromise('payables', { id, private: true }, doc(), false); assert.ok(w.store.payables[back]); assert.equal(w.store.owner_payables[id], undefined);
  });
  it('budget lines and the opening list go to their own side', async () => {
    const w = world(); seed(w); await w.UI.saveBudget('2030-01', [{ id: 'm', name: 'Materials', amount: 1 }, { id: 's', name: 'Secret line', amount: 2, private: true }], true);
    assert.deepEqual(JSON.parse(JSON.stringify([w.store.monthly_budgets['2030-01'].lines, w.store.owner_budgets['2030-01'].lines])), [[{ id: 'm', name: 'Materials', amount: 1 }], [{ id: 's', name: 'Secret line', amount: 2 }]]);
    await w.UI.saveBudget('2030-01', [{ id: 'm', name: 'Materials', amount: 5 }], false); assert.equal(w.store.owner_budgets['2030-01'].lines.length, 1); await assert.rejects(w.UI.saveBudget('2030-01', [{ name: 'Secret line', private: true }], false), /President/);
    const v = world(); await v.UI.loadList({ receivables: [{ id: 'open-own-2', private: true, doc: { amount: 3 } }], payables: [{ id: 'open-own-1', private: true, doc: { amount: 9 } }, { id: 'open-b', private: false, doc: { amount: 7 } }], budgets: [{ id: '2030-02', private: true, doc: { lines: [] } }] });
    assert.deepEqual(Object.keys(v.store).sort(), ['owner_budgets', 'owner_payables', 'owner_receivables', 'payables']); assert.deepEqual(Object.keys(v.store.payables), ['open-b']); assert.equal(v.audits[0][3].rows, 1);
  });
});

describe('following up, moving, settings and the bank history', () => {
  const ask = (o) => ({ askedOn: '2030-01-10', promised: '', askNext: '2030-01-14', certainty: 'estimate', note: ' will call ', ...o });
  const rows = (w) => w.M.receivableRows({ today: '2030-01-10', receipts: [], jobs: [{ id: 'j1', no: 'JP-1', clientName: 'Client A', arBalance: 900 }], plans: Object.keys(w.store.receivables || {}).map((id) => ({ id, ...w.store.receivables[id] })) }).rows;
  it('a late client with no date stays out of the plan: only the follow-up is saved', async () => {
    const w = world(); w.store.receivables = { r1: { client: 'C', amount: 5, plan: 'maybe', certainty: 'unknown', status: 'open' } }; await w.DAY.askMoney(rows(w).find((r) => r.id === 'r1'), ask());
    const r = w.store.receivables.r1; assert.equal(r.askNext, '2030-01-14'); assert.equal(r.askNote, 'will call'); assert.equal(r.askedByName, 'Tester'); assert.equal(r.plan, 'maybe'); assert.equal(r.expectedDate, undefined);
  });
  it('a promised day counts it on that day; a job with no row yet gets one for its balance', async () => {
    const w = world(); const job = rows(w).find((r) => r.source === 'job'); assert.equal(job.counted, false); await w.DAY.askMoney(job, ask({ promised: '2030-01-20', askNext: '' }));
    const r = rows(w)[0]; assert.equal(r.projectId, 'j1'); assert.equal(r.open, 900); assert.equal(r.counted, true); assert.equal(r.when, '2030-01-20'); assert.equal(r.askNext, '2030-01-20'); assert.equal(r.certainty, 'estimate');
  });
  it('they pay today: ask again tomorrow. No day at all, a day gone by, or asked in the future: refused', async () => {
    const w = world(); w.store.receivables = { r1: { client: 'C', amount: 5, plan: 'maybe', certainty: 'unknown', status: 'open' } }; const r = rows(w).find((x) => x.id === 'r1');
    await w.DAY.askMoney(r, ask({ promised: '2030-01-10', askNext: '' })); assert.equal(w.store.receivables.r1.askNext, '2030-01-11');
    await assert.rejects(w.DAY.askMoney(r, ask({ askNext: '' })), /Pick the day/); await assert.rejects(w.DAY.askMoney(r, ask({ promised: '2030-01-09' })), /already passed/); await assert.rejects(w.DAY.askMoney(r, ask({ askedOn: '2030-01-11' })), /future/); await assert.rejects(w.DAY.askMoney(r, ask({ askNext: '2030-01-10' })), /after the day you asked/);
  });
  it('move 1 week: from its day, or from today when that day has gone; a job with only an invoice date gets a row', async () => {
    const w = world(); w.store.payables = { p1: { payee: 'S', amount: 5, plan: 'must', kind: 'materials', certainty: 'confirmed', dueDate: '2029-12-01', status: 'open' } };
    assert.equal(await w.DAY.moveWeek(w.M.payableRows({ today: '2030-01-10', items: [{ id: 'p1', ...w.store.payables.p1 }], disbursements: [] }).rows[0]), '2030-01-17'); assert.equal(w.store.payables.p1.payDate, '2030-01-17'); assert.equal(w.store.payables.p1.dueDate, '2029-12-01');
    const job = w.M.receivableRows({ today: '2030-01-10', receipts: [], plans: [], jobs: [{ id: 'j1', clientName: 'C', arBalance: 9, invoices: [{ due: '2030-01-12' }] }] }).rows[0]; await w.DAY.moveWeek(job); assert.equal(Object.values(w.store.receivables)[0].expectedDate, '2030-01-19');
    await assert.rejects(w.DAY.moveWeek({ id: 'x', payee: 'S' }), /no date/);
  });
  it('settings keep the counts and refuse nonsense', async () => {
    const w = world(); w.store.finance_config = { money_plan: { counts: { a: { amount: 1 } } } }; await w.DAY.saveSettings({ floor: '60000', salesTarget: '', profitGoal: '28' }); const s = w.store.finance_config.money_plan;
    assert.deepEqual([s.floor, s.salesTarget, s.profitGoal, s.counts.a.amount], [60000, null, 28, 1]); await assert.rejects(w.DAY.saveSettings({ floor: '-1' }), /cash to keep/); await assert.rejects(w.DAY.saveSettings({ profitGoal: '101' }), /profit goal/);
  });
  it('the bank history: his part goes to his own document, only he can load it, and Finance never reads that part', async () => {
    const h = { through: '2029-12-31', months: { '2029-12': { in: 5, out: 4, sales: 3 } }, own: { '2029-12': { in: 0, out: 7777 } } }, w = world(); await w.DAY.saveHistory(h);
    assert.equal(w.store.owner_history.bank.months['2029-12'].out, 7777); assert.doesNotMatch(JSON.stringify([w.store.finance_config, w.audits]), /7777/); assert.equal((await w.UI.readAll()).ownHistory.months['2029-12'].out, 7777);
    const f = world({ role: 'finance' }); await assert.rejects(f.DAY.saveHistory(h), /President/); assert.deepEqual(f.store, {}); f.store.owner_history = w.store.owner_history; const D = await f.UI.readAll(); assert.ok(!f.reads.some((c) => c.startsWith('owner_'))); assert.doesNotMatch(JSON.stringify(D), /7777/);
  });
  it('an account that may not read job costs still gets its figures, without them', async () => {
    const w = world(), g = w.ctx.db.collection; w.ctx.db.collection = (c) => { const x = g(c); if (c === 'job_costs') x.get = () => Promise.reject(Object.assign(new Error('x'), { code: 'permission-denied' })); return x; }; assert.equal((await w.UI.readAll()).costs, null);
  });
});

describe('wiring', () => {
  it('the owner’s history opens to the President and to nobody else', () => { const b = sliceOf(RULES, 'match /owner_history/{', '\n    }\n'); assert.match(b, /allow read, write: if isAuth\(\) && isPresident\(\);/); assert.equal((b.match(/allow/g) || []).length, 1); });
  it('the three owner collections open to the President and to nobody else', () => {
    for (const c of ['owner_receivables', 'owner_payables', 'owner_budgets']) { const b = sliceOf(RULES, `match /${c}/{`, '\n    }\n'); assert.match(b, /allow read, delete: if isAuth\(\) && isPresident\(\);/); assert.match(b, /allow create, update: if isAuth\(\) && isPresident\(\) &&/); assert.doesNotMatch(b, /canFinance|isAdmin|isMoneyAdmin|isSeniorAdmin/); }
  });
  it('Finance has one chip for them, every screen is still a route, and the four files are in the offline list and not app-kit scripts', () => {
    assert.match(FIN, /members:\['Money Plan'\]/); assert.match(FIN, /case 'Money Plan': case 'Money Reports': case 'Receivables': case 'Payables': case 'Monthly Budget':/); for (const t of ['Receivables', 'Payables', 'Monthly Budget', 'Money Reports']) assert.ok(FIN.includes(`'${t}': 'Money Plan'`));
    const sw = read('sw.js'), html = read('index.html'); for (const f of ['js/money-plan-core.js', 'js/money-today-core.js', 'js/screens/money-plan.js', 'js/screens/money-today.js']) { assert.ok(sw.includes(`'/${f}'`)); assert.ok(!html.includes(f)); }
  });
  it('the rules keep the three collections to Finance, let only the President delete, and refuse a stored "paid"', () => {
    for (const c of ['receivables', 'payables', 'monthly_budgets']) { const b = sliceOf(RULES, `match /${c}/{`, '\n    }\n'); assert.match(b, /allow read: if isAuth\(\) && canFinance\(\);/); assert.match(b, /allow create, update: if isAuth\(\) && canFinance\(\)/); assert.match(b, /allow delete: if isAuth\(\) && isPresident\(\);/); }
    assert.match(RULES, /!d\.keys\(\)\.hasAny\(\['paid', 'collected', 'balance', 'open'\]\)/);
  });
  it('Record Payment goes back to where it was opened from', () => { const p = read('js/screens/production.js'); const b = sliceOf(p, 'async function openProjectBillingModal(p, opts)', 'async function openJobBillingInvoiceModal'); assert.equal((b.match(/afterRecord\(\);/g) || []).length, 2); assert.equal((b.match(/renderProjectLifecycle\(\)/g) || []).length, 1); });
});
