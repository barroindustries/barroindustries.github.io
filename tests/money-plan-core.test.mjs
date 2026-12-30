// tests/money-plan-core.test.mjs — the Money Plan rules (js/money-plan-core.js, MONEY-PLAN-SPEC-2026-12-29).
// Every name and figure here is made up. Run with: node --test tests/*.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { read, sliceOf } from './fixtures/sales-flow-harness.mjs';

const ctx = vm.createContext({ console, Date, Math, JSON, Object, Array, String, Number, isNaN, isFinite, parseFloat });
ctx.window = ctx;
vm.runInContext(read('js/money-plan-core.js'), ctx);
const M = ctx.MoneyPlan;
const CFG = read('js/config.js');
vm.runInContext(sliceOf(CFG, 'window.BankAccounts = {', '// ── Shared metric helpers'), ctx);
vm.runInContext(sliceOf(CFG, 'window.COA_LEGACY_MAP = {', '// ── Theme-aware chart chrome'), ctx);
const compute = (a, b, c) => ctx.BankAccounts.computeBalances(a, b, c);
const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a ?? null)), b, m);
const T = '2030-01-10';   // a Thursday

const plan = (o) => ({ id: 'r1', client: 'Client A', amount: 1000, certainty: 'confirmed', plan: 'count', status: 'open', ...o });
const job = (o) => ({ id: 'j1', kind: 'job', no: 'JP-1', clientName: 'Client A', arBalance: 1000, invoices: [], ...o });
const bill = (o) => ({ id: 'p1', payee: 'Supplier A', amount: 1000, certainty: 'confirmed', plan: 'must', kind: 'materials', status: 'open', dueDate: '2030-01-20', budgetLine: '', ...o });
const rows = (plans, jobs = [], receipts = []) => M.receivableRows({ plans, jobs, receipts, today: T });
const bills = (items, disbursements = []) => M.payableRows({ items, disbursements, today: T });

describe('dates', () => {
  it('a week starts on Monday, a month never overflows, and a day that does not exist is not a date', () => {
    assert.equal(M.weekStart(T), '2030-01-07'); assert.equal(M.weekStart('2030-01-13'), '2030-01-07'); assert.equal(M.weekStart('2030-01-14'), '2030-01-14');
    assert.equal(M.addMonths('2030-01-31', 1), '2030-02-28'); assert.equal(M.addMonths('2030-12-15', 1), '2031-01-15'); assert.equal(M.addMonths('2030-01-15', -1), '2029-12-15');
    assert.equal(M.ymd('2030-02-30'), ''); assert.equal(M.ymd('2030-2-3'), ''); assert.equal(M.ymd('2030-02-28'), '2030-02-28');
  });
  it('a repeating bill', () => {
    eq(M.repeatDates('2030-01-31', 'monthly', 3), ['2030-01-31', '2030-02-28', '2030-03-31']);
    eq(M.repeatDates('2030-01-05', 'weekly', 2), ['2030-01-05', '2030-01-12']);
    eq(M.repeatDates('2030-01-05', '', 9), ['2030-01-05']); eq(M.repeatDates('', '', 1), ['']);
    assert.equal(M.repeatDates('2030-01-05', 'weekly', 999).length, 26);
  });
});

describe('receivables', () => {
  it('a promise that is not a job goes down by the receipts that name it, and by nothing else', () => {
    const R = rows([plan({ dueDate: '2030-01-20' })], [], [{ receivableId: 'r1', debitCash: 400.10, date: '2030-01-05', paySeq: 1 }, { receivableId: 'r1', debitCash: 100, date: '2030-01-06', paySeq: 3 }, { receivableId: 'zz', debitCash: 50 }, { debitCash: 9 }]);
    assert.equal(R.rows[0].collected, 500.1); assert.equal(R.rows[0].open, 499.9); assert.equal(R.rows[0].nextSeq, 4);
  });
  it('more received than promised never makes a negative', () => assert.equal(rows([plan()], [], [{ receivableId: 'r1', debitCash: 1500 }]).rows[0].open, 0));
  it('a job with a balance and no plan shows by itself, left out of the plan, due on its earliest invoice', () => {
    const R = rows([], [job({ invoices: [{ due: '2030-01-08' }, { due: '2030-01-01' }] })]);
    assert.equal(R.open.length, 1); assert.equal(R.open[0].source, 'job'); assert.equal(R.open[0].dueDate, '2030-01-01'); assert.equal(R.open[0].daysLate, 9);
    assert.equal(R.open[0].counted, false); assert.equal(R.totals.owed, 1000); assert.equal(R.totals.late, 1000); assert.equal(R.totals.counted, 0);
  });
  it('payments on a job use up the earliest row first', () => {
    const R = rows([plan({ id: 'b', amount: 600, expectedDate: '2030-02-01', projectId: 'j1' }), plan({ id: 'a', amount: 400, expectedDate: '2030-01-15', projectId: 'j1' })], [job({ arBalance: 500 })]);
    const by = Object.fromEntries(R.rows.map((r) => [r.id, r.open]));
    eq(by, { a: 0, b: 500 }); eq(R.checks, []); assert.equal(R.totals.owed, 500);
  });
  it('a job balance above the rows is reported, never added or hidden', () => {
    const R = rows([plan({ amount: 550, projectId: 'j1' })], [job({ arBalance: 950 })]);
    assert.equal(R.rows[0].open, 550); eq(R.checks, [{ projectId: 'j1', jobNo: 'JP-1', client: 'Client A', system: 950, list: 550, extra: 400 }]);
    assert.equal(R.totals.owed, 550); assert.equal(R.totals.toCheck, 400);
  });
  it('a row of zero says the job is settled: the whole system balance is then to check, and nobody owes', () => {
    const R = rows([plan({ amount: 0, projectId: 'j1' })], [job()]);
    assert.equal(R.open.length, 0); assert.equal(R.checks[0].extra, 1000);
  });
  it('receipts never count on a job row (its own balance does), and a job that is gone is flagged', () => {
    assert.equal(rows([plan({ projectId: 'j1' })], [job()], [{ receivableId: 'r1', debitCash: 400 }]).rows[0].open, 1000);
    assert.equal(rows([plan({ projectId: 'gone' })], []).rows[0].jobMissing, true);
  });
  it('closed rows and cancelled jobs are out', () => {
    assert.equal(rows([plan({ status: 'closed' })]).rows.length, 0);
    assert.equal(rows([plan({ projectId: 'j1' })], [job({ stage: 'cancelled' })]).totals.owed, 0);
    assert.equal(rows([], [job({ stage: 'cancelled' })]).open.length, 0);
  });
  it('counted needs: marked to count, a date, and a date that has not passed', () => {
    const c = (o) => rows([plan(o)]).rows[0].counted;
    assert.equal(c({ expectedDate: T }), true); assert.equal(c({ expectedDate: '2030-01-09' }), false); assert.equal(c({}), false); assert.equal(c({ expectedDate: T, plan: 'maybe' }), false);
    assert.equal(c({ dueDate: '2030-01-01', expectedDate: '2030-01-30' }), true, 'late by its due date, but promised for a later day');
  });
  it('late is by the due date; the groups have no gap and no overlap', () => {
    const k = (n) => M.ageKey(M.addDays(T, -n), T);
    eq([0, 1, 30, 31, 60, 61, 90, 91].map(k), ['notdue', 'd30', 'd30', 'd60', 'd60', 'd90', 'd90', 'd90p']); assert.equal(M.ageKey('', T), 'nodate');
    const a = rows([plan({ dueDate: '2030-01-01' }), plan({ id: 'r2', amount: 5 })]).aging; assert.equal(a.d30, 1000); assert.equal(a.nodate, 5);
  });
  it('an unknown word is never read as confirmed or counted', () => { const r = rows([plan({ certainty: 'sure!', plan: 'yes', expectedDate: T })]).rows[0]; assert.equal(r.certainty, 'unknown'); assert.equal(r.plan, 'maybe'); });
});

describe('payables', () => {
  it('paid is added up from the disbursements; closed owes nothing', () => {
    const P = bills([bill(), bill({ id: 'p2', status: 'closed' }), bill({ id: 'p3', payee: 'B', plan: 'aside', amount: 70 }), bill({ id: 'p4', payee: 'B', plan: 'wait', amount: 30, dueDate: '2030-01-01' })], [{ id: 'x', payableId: 'p1', creditCash: 250, date: '2030-01-02', paySeq: 2 }]);
    const p1 = P.rows.find((r) => r.id === 'p1'); assert.equal(p1.open, 750); assert.equal(p1.paid, 250); assert.equal(p1.nextSeq, 3); assert.equal(p1.lastPaid, '2030-01-02');
    eq(P.totals, { owed: 850, late: 30, must: 750, aside: 70, wait: 30 }); eq(P.payees, [{ payee: 'Supplier A', open: 750 }, { payee: 'B', open: 100 }]);
  });
  it('an unknown plan waits: it is never paid by accident', () => assert.equal(bills([bill({ plan: 'pay now' })]).rows[0].plan, 'wait'));
});

describe('cash now', () => {
  const acct = { id: 'a', nickname: 'Bank', openingBalance: 1000, openingDate: '2029-12-01', active: true };
  const L = [{ date: '2029-12-10', bankAccountId: 'a', bankFlow: 'in', amount: 500 }, { date: '2030-01-08', bankAccountId: 'a', bankFlow: 'out', amount: 200 }, { date: '2030-01-09', bankAccountId: 'a', bankFlow: 'out', amount: 50 }, { date: '2030-02-01', bankAccountId: 'a', bankFlow: 'out', amount: 9999 }];
  const now = (counts, accounts = [acct]) => M.cashNow({ accounts, ledgerRows: L, counts, today: T, compute });
  it('is the books until somebody counts', () => { const c = now({}); assert.equal(c.total, 1250); assert.equal(c.accounts[0].counted, null); assert.equal(c.accounts[0].gap, null); assert.equal(c.lastEntry, '2030-01-09'); assert.equal(c.lastEntryAge, 1); });
  it('a count wins, only what was recorded after that day moves it, and the difference is on the count day', () => {
    const a = now({ a: { amount: 700, date: '2030-01-08' } }).accounts[0]; assert.equal(a.cash, 650); assert.equal(a.gap, -600); assert.equal(a.books, 1250);
  });
  it('a count of zero is a count; a future or empty one is not', () => {
    assert.equal(now({ a: { amount: 0, date: T } }).total, 0); assert.equal(now({ a: { amount: 5, date: '2030-01-11' } }).total, 1250); assert.equal(now({ a: { amount: '', date: T } }).total, 1250);
  });
  it('a closed account is out', () => assert.equal(now({}, [{ ...acct, active: false }]).total, 0));
});

describe('the weeks ahead', () => {
  const F = (o) => M.forecast({ cash: 1000, today: T, weeks: 3, receivables: rows(o.r || [], o.j || []).open, payables: bills(o.p || []).open });
  it('starts after the money kept aside and walks week by week', () => {
    const f = F({ r: [plan({ expectedDate: '2030-01-15', amount: 500 })], p: [bill({ id: 'a', plan: 'aside', amount: 300 }), bill({ id: 'b', amount: 650, dueDate: '2030-01-12' }), bill({ id: 'c', amount: 100, dueDate: '2030-01-22' })] });
    assert.equal(f.start, 700); eq(f.weeks.map((w) => [w.from, w.to, w.in, w.out, w.end]), [['2030-01-10', '2030-01-13', 0, 650, 50], ['2030-01-14', '2030-01-20', 500, 0, 550], ['2030-01-21', '2030-01-27', 0, 100, 450]]);
    eq(f.low, { amount: 50, date: '2030-01-12' }); assert.equal(f.short, 0); assert.equal(f.end, 450);
  });
  it('says how short and on which day, even when the week ends well', () => {
    const f = F({ r: [plan({ expectedDate: '2030-01-16', amount: 900 })], p: [bill({ amount: 1200, dueDate: '2030-01-15' })] });
    assert.equal(f.short, 200); assert.equal(f.low.date, '2030-01-15'); assert.equal(f.weeks[1].low, -200); assert.equal(f.weeks[1].end, 700);
  });
  it('on one day the money in is taken first', () => { const f = F({ r: [plan({ expectedDate: '2030-01-15', amount: 500 })], p: [bill({ amount: 1400, dueDate: '2030-01-15' })] }); assert.equal(f.short, 0); assert.equal(f.low.amount, 100); });
  it('a bill past its day counts today; money past its day does not count until it has a new one', () => {
    const f = F({ r: [plan({ expectedDate: '2030-01-05' })], p: [bill({ amount: 200, dueDate: '2030-01-02' })] });
    assert.equal(f.weeks[0].items[0].date, T); assert.equal(f.weeks[0].items[0].late, true); assert.equal(f.end, 800); assert.equal(f.left.lapsed.length, 1);
  });
  it('the day to pay wins over the due date', () => assert.equal(F({ p: [bill({ dueDate: '2030-01-12', payDate: '2030-01-22' })] }).weeks[2].out, 1000));
  it('what is left out is listed: may come in, can wait, no date, after the weeks', () => {
    const f = F({ r: [plan({ id: 'm', plan: 'maybe', amount: 70 }), plan({ id: 'far', expectedDate: '2030-06-01' })], p: [bill({ id: 'w', plan: 'wait', amount: 60 }), bill({ id: 'n', dueDate: '' }), bill({ id: 'fr', dueDate: '2030-06-01' })] });
    assert.equal(f.maybeTotal, 70); assert.equal(f.waitTotal, 60); assert.equal(f.left.noDateOut.length, 1); assert.equal(f.left.later.length, 2); assert.equal(f.end, 1000);
  });
});

describe('budget against spending', () => {
  const budget = { lines: [{ id: 'crew', name: 'Crew', amount: 1000, categories: ['COS – Direct Labor', 'Payroll Expense'] }, { id: 'loan', name: 'Loan', amount: 500, categories: [] }] };
  const run = (o) => M.budgetVsActual({ month: '2030-01', budget, today: T, kindOf: ctx.ledgerKind, payables: bills(o.items || [], o.d || []).rows, disbursements: o.d || [], ledgerRows: o.led || [] });
  const row = (o) => ({ date: '2030-01-05', type: 'debit', accountType: 'expense', category: 'Payroll Expense', amount: 100, refNumber: 'PAY-1', ...o });
  const line = (B, n) => B.lines.find((l) => l.name === n);
  it('a ledger expense goes to the line that names its account, the rest to Not in the budget', () => {
    const B = run({ led: [row(), row({ category: 'Fuel', amount: 40, refNumber: 'EXP-1' }), row({ date: '2029-12-31', amount: 999, refNumber: 'x' })] });
    assert.equal(line(B, 'Crew').spent, 100); assert.equal(line(B, 'Not in the budget').spent, 40); assert.equal(B.totals.spent, 140);
  });
  it('a bill payment goes to the bill’s line once, though it is in the ledger too, and a loan payment is seen', () => {
    const d = [{ id: 'c1', payableId: 'p1', creditCash: 200, date: '2030-01-06', payee: 'X' }, { id: 'c2', payableId: 'p2', creditCash: 300, date: '2030-01-07', payee: 'Y' }];
    const B = run({ d, items: [bill({ budgetLine: 'crew' }), bill({ id: 'p2', kind: 'settle', budgetLine: 'Loan', dueDate: '2030-02-20' })], led: [row({ refNumber: 'CDJ-c1', category: 'COS – Direct Labor', amount: 200 }), row({ refNumber: 'CDJ-c2-AP', accountType: 'liability', category: 'A/P Settlement', amount: 300 })] });
    assert.equal(line(B, 'Crew').spent, 200); assert.equal(line(B, 'Loan').spent, 300); assert.equal(line(B, 'Not in the budget'), undefined);
    assert.equal(line(B, 'Crew').toPay, 800, 'the rest of the January bill is still to pay'); assert.equal(line(B, 'Loan').toPay, 0, 'February’s is not January’s');
    assert.equal(line(B, 'Crew').left, 0); assert.equal(line(B, 'Loan').left, 200);
  });
  it('stock bought counts, stock used and cash advances do not', () => {
    const B = run({ led: [row({ accountType: 'asset', category: 'Inventory – Materials', amount: 70, refNumber: 'CDJ-z' }), row({ category: 'COS – Direct Material', amount: 55, refNumber: 'POCOS-1' }), row({ accountType: 'asset', type: 'credit', category: 'Inventory – Materials', amount: 55, refNumber: 'POCOS-1-INV' }), row({ accountType: 'asset', category: 'Cash Advance', amount: 33, refNumber: 'CA-1' })] });
    assert.equal(B.totals.spent, 70);
  });
  it('a bill that can wait is not this month’s to pay', () => assert.equal(line(run({ items: [bill({ budgetLine: 'Crew', plan: 'wait' })] }), 'Crew').toPay, 0));
  it('over is over; a bill past its day still belongs to this month', () => {
    const B = run({ items: [bill({ amount: 1500, budgetLine: 'Crew', dueDate: '2029-11-01' })] }); assert.equal(line(B, 'Crew').left, -500); assert.equal(line(B, 'Crew').over, true);
  });
});

describe('what a payment writes', () => {
  const doc = (kind, extra) => M.paymentDoc(bills([bill({ kind, ...extra })]).rows[0], { amount: 250.005, date: T, reference: 'CHK 1' });
  it('one leg each, all of the amount', () => {
    const legs = (d) => [d.creditCash, d.debitMaterial, d.debitLabor, d.debitSundryAmount, d.debitAP];
    eq(legs(doc('materials')), [250.01, 250.01, 0, 0, 0]); eq(legs(doc('labor')), [250.01, 0, 250.01, 0, 0]); eq(legs(doc('expense', { account: 'Rent' })), [250.01, 0, 0, 250.01, 0]); eq(legs(doc('settle')), [250.01, 0, 0, 0, 250.01]);
    assert.equal(doc('expense', { account: 'Rent' }).debitSundryAcct, 'Rent'); assert.equal(doc('expense').debitSundryAcct, 'Operating Expense'); assert.equal(doc('labor').payableId, 'p1'); assert.equal(doc('labor').paySeq, 1);
  });
  it('money coming back is not income', () => {
    const d = (n) => M.receiptDoc(rows([plan({ notIncome: n })]).rows[0], { amount: 90, date: T });
    eq([d(true).creditAR, d(true).creditSalesRevenue, d(true).debitCash], [90, 0, 90]); eq([d(false).creditAR, d(false).creditSalesRevenue], [0, 90]); assert.equal(d(false).receivableId, 'r1');
  });
  it('an amount must be real and no more than what is left', () => {
    ['', 0, -5, 'abc', NaN, 0.001].forEach((v) => assert.match(M.amountProblem(v, 100), /Enter an amount/)); assert.match(M.amountProblem(100.01, 100), /more than what is left/); assert.equal(M.amountProblem(100, 100), '');
  });
});

describe('the opening list', () => {
  const HEAD = 'type,key,name,job,label,amount,due,expected,certainty,plan,kind,account,budget_line,notes\n';
  const imp = (body, o = {}) => { const p = M.parseImport(HEAD + body); assert.deepEqual([...p.errors], []); return M.planImport({ rows: p.rows, jobs: [job()], existing: {}, budgetMonths: [], today: T, ...o }); };
  it('reads quotes, commas inside a cell, and Windows line ends', () => { eq(M.parseCsv('\uFEFFa,"b, ""c"""\r\n\r\n1,2'), [['a', 'b, "c"'], ['1', '2']]); });
  it('one bad row stops the file, and says which', () => {
    const p = M.parseImport(HEAD + 'receivable,ok-1,A,,,100,,,,,,,,\npayable,ok-1,B,,,"1,5x",2030-02-31,,sure,now,food,,,\nthing,x,,,,-1,,,,,,,,');
    assert.equal(p.errors.length, 2); assert.match(p.errors[0], /^Row 3: .*used twice.*amount.*due date.*certainty.*plan.*kind/); assert.match(p.errors[1], /^Row 4: .*type.*key.*name.*amount/);
    assert.match(M.parseImport('a,b\n1,2').errors[0], /"type"/); assert.match(M.parseImport('').errors[0], /empty/);
  });
  it('builds the documents, finds the job by its number, and never guesses a plan', () => {
    const P = imp('receivable,client-a,Client A,jp-1,Final,"1,000.50",2030-01-20,2030-01-25,confirmed,count,,,,n\nreceivable,refund,Mr B,,Deposit,50,,,,,settle,,,\npayable,sup,Supplier,,DR 1,300,2030-01-31,,estimate,,materials,,Materials,\nbudget,crew,Crew,,,900,2030-01-01,,,,,COS – Direct Labor|Payroll Expense,,');
    eq(P.receivables[0], { id: 'open-client-a', private: false, doc: { label: 'Final', amount: 1000.5, dueDate: '2030-01-20', certainty: 'confirmed', notes: 'n', status: 'open', client: 'Client A', projectId: 'j1', expectedDate: '2030-01-25', plan: 'count', notIncome: false }, job: JSON.parse(JSON.stringify(job())) });
    assert.equal(P.receivables[1].doc.plan, 'maybe'); assert.equal(P.receivables[1].doc.certainty, 'unknown'); assert.equal(P.receivables[1].doc.notIncome, true); assert.equal(P.payables[0].doc.plan, 'wait'); assert.equal(P.payables[0].doc.budgetLine, 'Materials');
    eq(P.budgets, [{ id: '2030-01', private: false, doc: { month: '2030-01', lines: [{ id: 'crew', name: 'Crew', amount: 900, categories: ['COS – Direct Labor', 'Payroll Expense'] }] } }]);
  });
  it('a row already loaded, and a month that has a budget, are skipped; an unknown job is left out by name', () => {
    const P = imp('payable,sup,Supplier,,,300,,,,,,,,\nbudget,crew,Crew,,,900,2030-01-01,,,,,,,\nreceivable,cxx,Client X,JP-99,,5,,,,,,,,', { existing: { 'open-sup': true }, budgetMonths: ['2030-01'] });
    assert.equal(P.payables.length + P.budgets.length + P.receivables.length, 0); assert.equal(P.skipped.length, 2); assert.match(P.problems[0], /Client X: job JP-99/);
  });
  it('says where the system and the list disagree, both ways', () => {
    eq(imp('receivable,ca1,Client A,JP-1,,300,,,,,,,,\nreceivable,ca2,Client A,JP-1,,200,,,,,,,,').checks.map((c) => [c.system, c.list, c.extra]), [[1000, 500, 500]]);
    eq(imp('receivable,ca1,Client A,JP-1,,900,,,,,,,,\nreceivable,ca2,Client A,JP-1,,400,,,,,,,,').checks.map((c) => [c.system, c.list, c.extra]), [[1000, 1300, -300]]);
    eq(imp('receivable,ca1,Client A,JP-1,,1000,,,,,,,,').checks, []);
  });
});

describe('owner-only items', () => {
  const own = (o) => bill({ id: 'o1', payee: 'Secret Lender', label: 'Secret loan', amount: 300, private: true, budgetLine: 'Secret line', ...o });
  it('count for the owner, and are a settlement whatever the row says', () => {
    const P = bills([bill(), own({ kind: 'materials' })]); assert.equal(P.totals.owed, 1300); const r = P.rows.find((x) => x.id === 'o1'); assert.equal(r.kind, 'settle'); assert.equal(r.private, true);
    const f = M.forecast({ cash: 5000, receivables: [], payables: P.open, today: T, weeks: 3 }); assert.equal(f.end, 3700); eq(f.weeks[1].items.map((e) => e.private).sort(), [false, true]);
  });
  it('a payment says owner withdrawal: no name, label, reference or budget line anywhere in the entry', () => {
    const e = M.paymentDoc(bills([own()]).rows[0], { amount: 100, date: T, reference: 'Secret ref' });
    eq(e, { reference: '', date: T, payee: 'Owner withdrawal', creditCash: 100, debitMaterial: 0, debitAP: 100, debitLabor: 0, debitSundryAcct: '', debitSundryAmount: 0, payableId: 'o1', paySeq: 1, budgetLine: '', ownerItem: true }); assert.doesNotMatch(JSON.stringify(e), /Secret/);
    const R = rows([plan({ client: 'Secret Friend', label: 'Secret', private: true, projectId: 'j1' })], [job()]).rows.find((x) => x.id === 'r1'); assert.equal(R.projectId, ''); assert.equal(R.notIncome, true);
    const g = M.receiptDoc(R, { amount: 50, date: T, reference: 'Secret' }); assert.equal(g.customer, 'Owner deposit'); assert.equal(g.creditAR, 50); assert.equal(g.creditSalesRevenue, 0); assert.equal(g.ownerItem, true); assert.doesNotMatch(JSON.stringify(g), /Secret/);
  });
  it('the budget: his line for him, nothing at all for anyone else', () => {
    const pays = [{ id: 'x', payableId: 'o1', creditCash: 100, date: T, payee: 'Owner withdrawal', budgetLine: '', ownerItem: true }], led = [{ refNumber: 'CDJ-x-AP', date: T, type: 'debit', category: 'A/P Settlement', amount: 100 }];
    const shared = [{ id: '2030-01', month: '2030-01', lines: [{ id: 'a', name: 'Rent', amount: 500 }] }], mine = [{ id: '2030-01', lines: [{ id: 'b', name: 'Secret line', amount: 400 }] }, { id: '2030-02', lines: [{ id: 'b', name: 'Secret line', amount: 1 }] }];
    const run = (budget, payables) => M.budgetVsActual({ month: '2030-01', budget, ledgerRows: led, payables, disbursements: pays, today: T, kindOf: () => 'expense' });
    const his = run(M.mergeBudgets(shared, mine)[0], bills([own()], pays).rows); eq(his.lines.map((l) => [l.name, l.private, l.budget, l.spent, l.toPay]), [['Rent', false, 500, 0, 0], ['Secret line', true, 400, 100, 200]]);
    const staff = run(M.mergeBudgets(shared, [])[0], []); eq(staff.lines.map((l) => [l.name, l.spent, l.toPay]), [['Rent', 0, 0]]); assert.equal(staff.totals.budget, 500);
    eq(M.mergeBudgets(shared, mine).map((b) => [b.id, b.lines.length]), [['2030-01', 2], ['2030-02', 1]]); assert.equal(shared[0].lines.length, 1);
    eq(M.splitLines(M.mergeBudgets(shared, mine)[0].lines), { shared: shared[0].lines, own: mine[0].lines });
  });
  it('the file: owner rows load for the President only, under a key that says nothing', () => {
    const head = 'type,key,name,job,label,amount,due,expected,certainty,plan,kind,account,budget_line,notes,visible_to\n';
    const bad = (r) => M.parseImport(head + r).errors.join(' ');
    assert.match(bad('payable,secret-loan,Lender,,,5,,,confirmed,wait,settle,,,,owner'), /own-1/); assert.match(bad('payable,own-1,Lender,,,5,,,confirmed,wait,materials,,,,owner'), /settle/); assert.match(bad('receivable,own-1,A,JP-1,,5,,,confirmed,maybe,,,,,owner'), /job/); assert.match(bad('payable,a-1,Lender,,,5,,,confirmed,wait,settle,,,,staff'), /visible_to/);
    const g = M.parseImport(head + 'payable,own-1,Lender,,,5,,,confirmed,wait,,,,,Owner\nreceivable,own-2,Friend,,,6,,,confirmed,maybe,,,,,owner\npayable,steel,Steel,,,7,,,confirmed,wait,materials,,,,\nbudget,b-x,His,,,8,2030-01-01,,,,,,,,owner\nbudget,b-y,Rent,,,9,2030-01-01,,,,,,,,\n'); eq(g.errors, []);
    const P = M.planImport({ rows: g.rows, jobs: [], existing: {}, budgetMonths: [], ownBudgetMonths: [], owner: true, today: T });
    eq(P.payables.map((r) => [r.id, r.private, r.doc.kind]), [['open-own-1', true, 'settle'], ['open-steel', false, 'materials']]); eq(P.receivables.map((r) => [r.private, r.doc.notIncome]), [[true, true]]); eq(P.budgets.map((b) => [b.private, b.doc.lines.length]), [[false, 1], [true, 1]]);
    const S = M.planImport({ rows: g.rows, jobs: [], existing: {}, budgetMonths: [], today: T }); eq([S.payables.length, S.receivables.length, S.budgets.length], [1, 0, 1]); eq(S.problems, ['3 rows only the President can load.']);
    const again = M.planImport({ rows: g.rows, jobs: [], existing: {}, budgetMonths: ['2030-01'], ownBudgetMonths: [], owner: true, today: T }); eq(again.budgets.map((b) => b.private), [true]);
  });
});
