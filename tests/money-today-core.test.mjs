// tests/money-today-core.test.mjs — the day, the calendar, the advice and the reports of Finance › Money Plan (js/money-today-core.js, FINANCE-HOME-SPEC-2026-12-31).
// Every name and figure here is made up. Run with: node --test tests/*.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { read } from './fixtures/sales-flow-harness.mjs';

const ctx = vm.createContext({ console, Date, Math, JSON, Object, Array, String, Number, isNaN, isFinite, parseFloat }); ctx.window = ctx;
vm.runInContext(read('js/money-plan-core.js'), ctx); vm.runInContext(read('js/money-today-core.js'), ctx);
const M = ctx.MoneyPlan, C = ctx.MoneyToday, T = '2030-01-10';           // a Thursday
const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a ?? null)), b, m);
const rcv = (o) => ({ id: 'r1', client: 'Client A', amount: 1000, certainty: 'confirmed', plan: 'count', status: 'open', ...o });
const bill = (o) => ({ id: 'p1', payee: 'Supplier A', amount: 1000, certainty: 'confirmed', plan: 'must', kind: 'materials', status: 'open', dueDate: '2030-01-20', budgetLine: '', ...o });
const base = (cash, r = [], p = [], today = T) => ({ cash, today, receivables: M.receivableRows({ plans: r, jobs: [], receipts: [], today }).open, payables: M.payableRows({ items: p, disbursements: [], today }).open });
const acct = (o) => ({ id: 'a', name: 'Main bank', countedOn: '2030-01-08', gap: 0, ...o });
const adv = (b, o = {}) => { const plan = C.dayPlan(b); return C.advice({ ...b, plan, asks: C.followUps(b.receivables, b.today), accounts: [acct()], lastEntry: b.today, lastEntryAge: 0, checks: [], budgets: [], jobs: [], floor: 100, goal: null, ...o }); };
const keys = (l) => l.map((a) => a.key);

describe('day by day', () => {
  const r = [rcv({ expectedDate: '2030-01-15', amount: 500 })], p = [bill({ dueDate: '2030-01-12', amount: 700 }), bill({ id: 'p2', dueDate: '2030-02-01', amount: 900 })];
  it('is the same plan as the weeks: same start, same end, same lowest day', () => {
    const b = base(1000, r, p), d = C.dayPlan(b), f = M.forecast({ ...b, weeks: 8 });
    assert.equal(d.end, f.end); eq(d.low, JSON.parse(JSON.stringify(f.low))); assert.equal(d.start, f.start); assert.equal(d.days.at(-1).date, f.weeks.at(-1).to); assert.equal(d.days[0].date, T);
    assert.equal(d.days.find((x) => x.date === '2030-01-12').end, 300); assert.equal(d.days.find((x) => x.date === '2030-01-14').end, 300);
  });
  it('safe to spend looks at every day of the plan, never at the near ones only, and is never below zero', () => {
    const b = base(2000, r, p); assert.equal(C.safeToSpend(C.dayPlan(b), 100), 800);                    // the least is Feb 1: 2000 - 700 + 500 - 900 = 900
    assert.equal(C.safeToSpend(C.dayPlan(base(1000, r, p)), 100), 0); assert.equal(C.safeToSpend(C.dayPlan(base(50)), 100), 0);
  });
  it('money kept aside is not there to spend', () => assert.equal(C.safeToSpend(C.dayPlan(base(1000, [], [bill({ plan: 'aside', amount: 600 })])), 100), 300));
  it('skip leaves one client out; the sure plan keeps confirmed money only', () => {
    const b = base(1000, [rcv({ expectedDate: '2030-01-15' }), rcv({ id: 'r2', expectedDate: '2030-01-16', certainty: 'estimate', amount: 40 })]);
    assert.equal(C.dayPlan({ ...b, skip: 'r1' }).end, 1040); assert.equal(C.surePlan(b).end, 2000);
  });
  it('a late client without a date never adds cash', () => assert.equal(C.dayPlan(base(100, [rcv({ dueDate: '2029-12-01' })])).end, 100));
});

describe('follow-ups, the agenda and the calendar', () => {
  const b = base(1000, [rcv({ askNext: '2030-01-08' }), rcv({ id: 'r2', askNext: '2030-01-16', expectedDate: '2030-01-17' })], [bill({ dueDate: '2030-01-16' })]), plan = C.dayPlan(b), asks = C.followUps(b.receivables, T);
  it('a follow-up whose day has gone by is today’s, and says so', () => eq(asks.map((a) => [a.row.id, a.date, a.late]), [['r1', T, true], ['r2', '2030-01-16', false]]));
  it('paid in full: nothing left to ask', () => eq(C.followUps([{ open: 0, askNext: T }], T), []));
  it('the agenda has only the days with something in them', () => eq(C.agenda(plan, asks, 14).map((d) => [d.date, d.items.length, d.asks.length]), [[T, 0, 1], ['2030-01-16', 1, 1], ['2030-01-17', 1, 0]]));
  it('a month starts on Sunday, days outside the plan have no figure, short and low are marked', () => {
    const jan = C.month('2030-01', plan, asks, T, 100); assert.equal(jan.length % 7, 0); assert.equal(jan.findIndex(Boolean), 2);      // Jan 1, 2030 is a Tuesday
    const at = (d) => jan.find((x) => x && x.date === d); assert.equal(at('2030-01-09').known, false); assert.equal(at('2030-01-09').end, null); assert.equal(at(T).today, true); assert.equal(at('2030-01-16').state, 'low'); assert.equal(at('2030-01-16').asks.length, 1); assert.equal(at('2030-01-17').state, '');
    const short = C.month('2030-01', C.dayPlan(base(10, [], [bill()])), [], T, 100); assert.equal(short.find((x) => x && x.date === '2030-01-20').state, 'short');
    eq(C.months(plan), ['2030-01', '2030-02', '2030-03']);
  });
});

describe('the Monday check and crew pay', () => {
  it('an account not checked since this Monday is due; one checked on Monday is not', () => {
    const l = [acct({ countedOn: '2030-01-07' }), acct({ id: 'b', countedOn: '2030-01-06' }), acct({ id: 'c', countedOn: '' })]; eq(C.bankCheck(l, T).due.map((a) => a.id), ['b', 'c']); assert.equal(C.bankCheck(l, T).last, '2030-01-06');
    eq(C.bankCheck(l, '2030-01-14').due.length, 3);
  });
  const crew = bill({ id: 'c', payee: 'Crew', kind: 'labor', dueDate: '2030-01-19', amount: 500 });
  it('covered, short, or covered only if one client pays', () => {
    const run = (b) => C.crewPay({ ...b, plan: C.dayPlan(b) });
    assert.equal(run(base(100)), null); eq([run(base(600, [], [crew])).short, run(base(600, [], [crew])).needs], [0, null]); assert.equal(run(base(100, [], [crew])).short, 400);
    assert.equal(run(base(100, [rcv({ expectedDate: '2030-01-18' })], [crew])).needs.id, 'r1');
  });
});

describe('what to do first', () => {
  it('says nothing when nothing needs doing', () => eq(adv(base(5000)), []));
  it('the smallest payment that keeps the plan above zero comes before everything else on money', () => {
    const a = adv(base(1000, [rcv({ expectedDate: '2030-01-14', amount: 600 }), rcv({ id: 'r2', client: 'Client B', expectedDate: '2030-01-14', amount: 900 })], [bill({ dueDate: '2030-01-15', amount: 2200 })]));
    assert.equal(a[0].key, 'must-collect'); assert.equal(a[0].id, 'r1'); assert.match(a[0].title, /Collect ₱600 from Client A before Jan 15/); assert.match(a[0].detail, /₱300 short on Jan 15/);
  });
  it('short: how much, by when, who could cover it before then, and which bill could wait; crew pay is never offered', () => {
    const a = adv(base(100, [rcv({ plan: 'maybe', amount: 5000, dueDate: '2030-02-01' })], [bill({ payee: 'Office', label: 'Half-month salaries', kind: 'expense', dueDate: '2030-01-15', amount: 400 }), bill({ id: 'c', payee: 'Crew', kind: 'labor', dueDate: '2030-01-15', amount: 300 })])).find((x) => x.key === 'short');
    assert.match(a.title, /Cash runs out on Jan 15, ₱600 short/); assert.match(a.detail, /₱5,000 from Client A before then would cover it/); assert.doesNotMatch(a.detail, /Crew|Office|to wait/); assert.equal(a.act, 'ask');
  });
  it('one client is named once: due to be asked, or late, never both', () => {
    const l = adv(base(5000, [rcv({ dueDate: '2029-12-01', askNext: T, plan: 'maybe' }), rcv({ id: 'r2', client: 'Client B', dueDate: '2029-12-20', plan: 'maybe' }), rcv({ id: 'r3', client: 'Client C', dueDate: '2029-12-20', plan: 'maybe', askNext: '2030-01-20' })])); eq(keys(l).filter((k) => /^(ask|late)-/.test(k)), ['ask-r1', 'late-r2']);
    assert.match(l.find((x) => x.key === 'late-r2').detail, /isn’t counted until there’s a new date/);
  });
  it('a bill past due: paid on its day, or from the first day it fits and keeps the floor, or no room', () => {
    const t = (cash, o) => adv(base(cash, [], [bill({ dueDate: '2029-12-20', ...o })])).find((a) => a.key === 'pay-p1').title;
    assert.match(t(5000, { payDate: '2030-01-14' }), /Pay Supplier A ₱1,000 on Jan 14/); assert.match(t(5000, { plan: 'wait' }), /You can pay Supplier A ₱1,000 from Jan 10/); assert.match(t(1050, { plan: 'wait' }), /still owed/);
  });
  it('the bank check, unrecorded money, a book that stopped or never started', () => {
    const o = (x) => keys(adv(base(5000), x)); eq(o({ accounts: [acct({ countedOn: '2030-01-04' })] }), ['bank']); eq(o({ accounts: [] }), ['no-account']); eq(o({ accounts: [acct({ gap: -20 })] }), ['gap-a']); eq(o({ lastEntry: '2030-01-01', lastEntryAge: 9 }), ['books']); eq(o({ lastEntry: '', lastEntryAge: null }), ['books']);
  });
  it('the budget: over by more than a tenth, money with no line, and no budget at all', () => {
    const line = (o) => ({ id: 'x', name: 'Materials', budget: 100, spent: 0, toPay: 0, left: 0, items: [], ...o }), run = (b) => keys(adv(base(5000), { budgets: [{ month: '2030-01', set: true, ...b }] }));
    eq(run({ lines: [line({ spent: 111, left: -11 })] }), ['bud-2030-01-Materials']); eq(run({ lines: [line({ spent: 105, left: -5 })] }), []); eq(run({ lines: [line({}), line({ id: '', name: 'Not in the budget', budget: 0, spent: 30, items: [{ amount: 30, text: 'Tools' }] })] }), ['outside-2030-01']); eq(run({ set: false, lines: [] }), ['bud-none']);
  });
  it('one client holding most of the money', () => { const r = [rcv({ amount: 900, expectedDate: '2030-02-01' }), rcv({ id: 'r2', amount: 50, expectedDate: '2030-02-01' }), rcv({ id: 'r3', amount: 50, expectedDate: '2030-02-01' })]; eq(keys(adv(base(5000, r))), ['one-client']); });
});

describe('reports', () => {
  const led = (date, bankFlow, amount, o) => ({ date, bankFlow, amount, refNumber: 'X', ...o });
  const history = { through: '2029-11-20', months: { '2029-10': { in: 10, out: 20, sales: 100 }, '2029-11': { in: 5, out: 6, sales: 0 } } };
  it('the bank’s months end where the books begin: no payment is counted twice, and there is no gap between months', () => {
    const l = C.monthsInOut({ today: T, history, ledgerRows: [led('2029-11-20', 'in', 999), led('2029-11-21', 'in', 7), led('2030-01-02', 'out', 3), led('2030-01-11', 'out', 50), led('2030-01-03', undefined, 80)] });
    eq(l.map((m) => [m.month, m.in, m.out]), [['2029-10', 10, 20], ['2029-11', 12, 6], ['2029-12', 0, 0], ['2030-01', 0, 3]]);
  });
  it('a reversal takes back the side it reverses', () => eq(C.monthsInOut({ today: T, ledgerRows: [led('2030-01-02', 'in', 100), led('2030-01-03', 'out', 100, { reversalOf: 'X' })] }).map((m) => [m.in, m.out]), [[0, 0]]));
  it('the owner’s own money: in his months, in nobody else’s', () => {
    const o = { today: T, history, ledgerRows: [led('2030-01-05', 'out', 40, { refNumber: 'CDJ-bill-q1-1-AP' }), led('2030-01-05', 'in', 30, { refNumber: 'CRJ-rcv-q2-1-AR' }), led('2030-01-06', 'out', 1)], disbursements: [{ id: 'bill-q1-1', ownerItem: true }], receipts: [{ id: 'rcv-q2-1', ownerItem: true }] };
    eq(C.monthsInOut({ ...o, owner: true, own: { months: { '2029-10': { in: 1, out: 1000 } } } }).map((m) => [m.in, m.out]), [[11, 1020], [5, 6], [0, 0], [30, 41]]); eq(C.monthsInOut({ ...o, owner: false }).at(-1).out, 1); eq(C.monthsInOut({ ...o, owner: false }).at(-1).in, 0);
  });
  it('a sale counts once, for the whole contract, in the month of the first payment; a cancelled job never', () => {
    const j = (o) => ({ id: 'j', contractAmount: 500, stage: 'production', payments: [{ amount: 10, date: '2030-01-09' }, { amount: 100, date: '2029-12-28' }], ...o });
    eq(C.salesByMonth({ today: T, history, jobs: [j(), j({ stage: 'cancelled' }), j({ payments: [] }), j({ payments: [{ amount: 1, date: '2029-11-02' }] })] }).map((m) => [m.month, m.sales]), [['2029-10', 100], ['2029-11', 0], ['2029-12', 500], ['2030-01', 0]]);
  });
  it('job profit: a loss or under half the goal is bad, and a job with half its costs is not judged', () => {
    const j = (m, l, o) => ({ id: 'x', project: 'Job', revenue: 100, materialsCost: m, laborCost: l, ...o }), st = (...a) => C.jobProfit([j(...a)], 28, T)[0].state;
    eq([st(40, 20), st(50, 30), st(60, 30), st(80, 30), st(0, 0), st(40, 0)], ['ok', 'low', 'bad', 'bad', 'none', 'part']); assert.equal(C.jobProfit([j(1, 1, { revenue: 0 })], 28, T).length, 0);
    const ts = (d) => ({ seconds: Date.parse(d) / 1000 }); eq(C.jobProfit([j(60, 30, { createdAt: ts('2029-06-01') }), j(60, 30, { createdAt: ts('2030-01-01') })], 28, T).map((x) => x.recent), [true, false]);
  });
  it('sentences only for what there is: nothing on an empty system, and this month is never called a miss on pace', () => {
    eq(C.insights({ today: T, months: [], sales: [], jobs: [], cash: 0 }), []);
    const months = [{ month: '2029-12', in: 100, out: 200 }, { month: '2030-01', in: 0, out: 0 }], s = C.insights({ today: T, months, sales: [{ month: '2030-01', sales: 170 }], target: 500, jobs: [], cash: 100 });
    assert.equal(s.find((x) => x.key === 'pace').bad, false); assert.match(s.find((x) => x.key === 'usual').title, /₱200/); assert.match(s.find((x) => x.key === 'kept').title, /used up ₱100/);
  });
  it('settings: a floor when nobody set one, no target and no goal until somebody does', () => { eq(C.settings({}), { floor: 50000, floorSet: false, salesTarget: null, profitGoal: null }); eq(C.settings({ floor: 0, salesTarget: 5, profitGoal: 200 }), { floor: 0, floorSet: true, salesTarget: 5, profitGoal: null }); });
});

describe('the bank history file', () => {
  const ok = { kind: 'bank-history', through: '2029-11-20', months: { '2029-11': { in: 1.005, out: 2, sales: 3 } }, own: { '2029-11': { in: 0, out: 9 } } };
  it('reads both parts and keeps them apart', () => { const h = C.parseHistory(JSON.stringify(ok)); eq(h.errors, []); eq(h.months, { '2029-11': { in: 1, out: 2, sales: 3 } }); eq(h.own, { '2029-11': { in: 0, out: 9 } }); });
  it('one bad thing stops the file', () => { for (const bad of ['x', '{}', { ...ok, through: '' }, { ...ok, months: {} }, { ...ok, months: { '2029-12': { in: 1 } } }, { ...ok, months: { '2029-11': { in: -1 } } }, { ...ok, own: { '2029-11': { out: '5' } } }]) assert.ok(C.parseHistory(typeof bad === 'string' ? bad : JSON.stringify(bad)).errors.length); });
});
