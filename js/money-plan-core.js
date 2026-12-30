/* ═══════════════════════════════════════════════════
   BARRO INDUSTRIES — Money Plan core (MONEY-PLAN-SPEC-2026-12-29)
   js/money-plan-core.js — PURE. No Firestore, no DOM, no clock of its own: every function takes `today` ('YYYY-MM-DD', a Manila day).

   What it answers, for js/screens/money-plan.js:
     who owes the company and when it is due      receivableRows()
     what the company owes and when               payableRows()
     how much cash is left, week by week          forecast()
     what was budgeted for a month and spent      budgetVsActual()
   …and it reads the opening list a person loads  parseImport() / planImport()

   ONE LEDGER. Nothing here is a second set of books. A receivable and a payable are PROMISES (who, how much, when). The money itself is recorded
   where it always was — Record Payment on a job, Cash Receipts, Cash Disbursements — and those post to /ledger. "Paid so far" is therefore always
   ADDED UP from those entries (receivableId / payableId on the journal entry), or read from the job's own balance. It is never typed or stored, so
   editing or deleting a payment puts the promise back by itself.

   A JOB'S BALANCE IS THE TRUTH. The rows planned against a job only say WHEN its balance is expected. Two cases follow:
     balance < rows planned  → payments came in; the earliest row is used up first
     balance > rows planned  → something disagrees (usually a payment nobody recorded). It is reported in `checks`, never guessed at.

   OWNER-ONLY ITEMS are kept in three collections only the President can read. A row read from one of them carries `private: true`;
   it counts in his figures and in nobody else's. Paying one writes "Owner withdrawal" in the books: the amount and the account, because the bank shows them, never who or what.

   Every rule has a test in tests/money-plan-core.test.mjs. All money goes through r2().
   ═══════════════════════════════════════════════════ */
if (typeof window === 'undefined') { globalThis.window = globalThis; }

;(function () {
  'use strict';

  var YMD = /^\d{4}-\d{2}-\d{2}$/;
  var CERTAINTY = ['confirmed', 'estimate', 'unknown'];
  var RCV_PLANS = ['count', 'maybe'];
  var PAY_PLANS = ['must', 'aside', 'wait'];
  // what a bill is, which decides the leg its payment posts to: the first three are costs, 'settle' is money that is not a cost (a loan, owner's money, a bill already booked)
  var PAY_KINDS = ['materials', 'labor', 'expense', 'settle'];
  var FAR = '9999-12-31';
  var OWNER_OUT = 'Owner withdrawal', OWNER_IN = 'Owner deposit';

  function r2(n) { var v = Math.round((Number(n) || 0) * 100) / 100; return v === 0 ? 0 : v; }
  function str(v) { return v == null ? '' : String(v); }
  function ymd(v) { v = str(v).trim(); return YMD.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v ? v : ''; }
  function toUtc(d) { return Date.parse(d + 'T00:00:00Z'); }
  function addDays(d, n) { return new Date(toUtc(d) + n * 86400000).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 86400000); }
  function weekStart(d) { return addDays(d, -((new Date(toUtc(d)).getUTCDay() + 6) % 7)); }   // Monday
  function addMonths(d, n) {                                                                // Jan 31 + 1 month = Feb 28/29, never Mar 3
    var y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + n, day = +d.slice(8, 10);
    var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
  }
  function sum(list, f) { return r2((list || []).reduce(function (s, x) { return s + (Number(f(x)) || 0); }, 0)); }
  function oneOf(v, list, dflt) { v = str(v).trim().toLowerCase(); return list.indexOf(v) >= 0 ? v : dflt; }

  // journal entries → { id: { paid, last, count, maxSeq, entries } }, by the promise each one names. `field` = receivableId | payableId; `amt` = debitCash | creditCash
  function paidBy(entries, field, amt) {
    var out = {};
    (entries || []).forEach(function (e) {
      var id = e && e[field]; if (!id) return;
      var o = out[id] || (out[id] = { paid: 0, last: '', count: 0, maxSeq: 0, entries: [] });
      o.paid = r2(o.paid + (Number(e[amt]) || 0));
      o.count++; o.entries.push(e);
      o.maxSeq = Math.max(o.maxSeq, Number(e.paySeq) || 0);
      if (str(e.date) > o.last) o.last = str(e.date);
    });
    return out;
  }

  var AGE_BUCKETS = [['notdue', 'Not due yet'], ['d30', '1 to 30 days late'], ['d60', '31 to 60 days late'], ['d90', '61 to 90 days late'], ['d90p', 'Over 90 days late'], ['nodate', 'No due date']];
  function ageKey(dueDate, today) {
    if (!ymd(dueDate)) return 'nodate';
    var d = daysBetween(dueDate, today);
    return d <= 0 ? 'notdue' : d <= 30 ? 'd30' : d <= 60 ? 'd60' : d <= 90 ? 'd90' : 'd90p';
  }
  function aging(rows, today) {
    var out = {}; AGE_BUCKETS.forEach(function (b) { out[b[0]] = 0; });
    (rows || []).forEach(function (r) { if (r.open > 0) { var k = ageKey(r.dueDate, today); out[k] = r2(out[k] + r.open); } });
    return out;
  }
  function daysLate(dueDate, today) { return ymd(dueDate) ? Math.max(0, daysBetween(dueDate, today)) : 0; }

  // ── Who owes us ─────────────────────────────────────────────────────────────────────────────────────────────────
  // plans = receivables docs, jobs = window.Projects.normalize shapes (kind 'job'), receipts = cash_receipt_journal docs carrying receivableId
  function receivableRows(o) {
    var today = o.today, got = paidBy(o.receipts, 'receivableId', 'debitCash');
    var jobs = {}; (o.jobs || []).forEach(function (p) { if (p && p.id) jobs[p.id] = p; });
    var rows = [], checks = [], byJob = {};

    (o.plans || []).forEach(function (p) {
      if (!p || p.status === 'closed') return;
      var amount = r2(p.amount);
      var row = {
        id: p.id, source: 'plan', private: p.private === true, projectId: p.private === true ? '' : p.projectId || '', client: str(p.client), label: str(p.label), amount: amount, collected: 0, open: amount,
        dueDate: ymd(p.dueDate), expectedDate: ymd(p.expectedDate), certainty: oneOf(p.certainty, CERTAINTY, 'unknown'), plan: oneOf(p.plan, RCV_PLANS, 'maybe'),
        notIncome: p.notIncome === true || p.private === true, notes: str(p.notes), askedOn: ymd(p.askedOn), askNext: ymd(p.askNext), askedByName: str(p.askedByName), askNote: str(p.askNote), jobNo: '', jobMissing: false, receipts: [], nextSeq: 1, raw: p
      };
      if (row.projectId) {
        if (jobs[row.projectId]) { row.jobNo = jobs[row.projectId].no || ''; if (!row.client) row.client = jobs[row.projectId].clientName || ''; (byJob[row.projectId] || (byJob[row.projectId] = [])).push(row); }
        else row.jobMissing = true;
      } else {
        var g = got[p.id];
        if (g) { row.collected = g.paid; row.open = r2(Math.max(0, amount - g.paid)); row.receipts = g.entries; row.nextSeq = g.maxSeq + 1; }
      }
      rows.push(row);
    });

    Object.keys(jobs).forEach(function (id) {
      var p = jobs[id], bal = r2(Math.max(0, Number(p.arBalance) || 0)), mine = byJob[id];
      if (str(p.stage) === 'cancelled') { (mine || []).forEach(function (r) { r.open = 0; r.collected = 0; r.jobCancelled = true; }); return; }
      if (!mine) {
        if (bal > 0) {
          var due = ''; (p.invoices || []).forEach(function (v) { var d = v && ymd(v.due); if (d && (!due || d < due)) due = d; });
          rows.push({ id: 'job:' + id, source: 'job', projectId: id, client: str(p.clientName || p.name), label: 'Balance, no date planned yet', amount: bal, collected: 0, open: bal, dueDate: due, expectedDate: '',
            certainty: 'confirmed', plan: 'maybe', notIncome: false, notes: '', askedOn: '', askNext: '', askedByName: '', askNote: '', jobNo: p.no || '', jobMissing: false, receipts: [], nextSeq: 1, raw: null });
        }
        return;
      }
      var planned = sum(mine, function (r) { return r.amount; });
      if (bal > planned) checks.push({ projectId: id, jobNo: p.no || '', client: str(p.clientName || p.name), system: bal, list: planned, extra: r2(bal - planned) });
      var used = r2(Math.max(0, planned - bal));                        // what has come in since the rows were planned
      mine.slice().sort(function (a, b) { return (a.expectedDate || a.dueDate || FAR).localeCompare(b.expectedDate || b.dueDate || FAR); }).forEach(function (r) {
        var take = Math.min(used, r.amount); used = r2(used - take);
        r.collected = r2(take); r.open = r2(r.amount - take);
      });
    });

    rows.forEach(function (r) {
      r.daysLate = r.open > 0 ? daysLate(r.dueDate, today) : 0;
      r.when = r.expectedDate || r.dueDate;
      r.dateLapsed = r.open > 0 && !!r.when && r.when < today;           // the promised day has gone by: it needs a new date before it can be counted
      r.counted = r.open > 0 && r.plan === 'count' && !!r.when && !r.dateLapsed;
    });
    rows.sort(function (a, b) { return (a.when || FAR).localeCompare(b.when || FAR) || b.open - a.open || a.client.localeCompare(b.client); });
    checks.sort(function (a, b) { return b.extra - a.extra; });
    var open = rows.filter(function (r) { return r.open > 0; });
    return { rows: rows, open: open, checks: checks, aging: aging(open, today), totals: {
      owed: sum(open, function (r) { return r.open; }),
      late: sum(open.filter(function (r) { return r.daysLate > 0; }), function (r) { return r.open; }),
      counted: sum(open.filter(function (r) { return r.counted; }), function (r) { return r.open; }),
      unsure: sum(open.filter(function (r) { return r.certainty === 'unknown'; }), function (r) { return r.open; }),
      toCheck: sum(checks, function (c) { return c.extra; }) } };
  }

  // ── What we owe ─────────────────────────────────────────────────────────────────────────────────────────────────
  function payableRows(o) {
    var today = o.today, paid = paidBy(o.disbursements, 'payableId', 'creditCash');
    var rows = (o.items || []).filter(Boolean).map(function (p) {
      var g = paid[p.id] || { paid: 0, last: '', entries: [], maxSeq: 0 }, amount = r2(p.amount), closed = p.status === 'closed';
      var row = {
        id: p.id, private: p.private === true, payee: str(p.payee), label: str(p.label), amount: amount, paid: g.paid, open: closed ? 0 : r2(Math.max(0, amount - g.paid)), dueDate: ymd(p.dueDate), payDate: ymd(p.payDate),
        certainty: oneOf(p.certainty, CERTAINTY, 'unknown'), plan: oneOf(p.plan, PAY_PLANS, 'wait'), kind: p.private === true ? 'settle' : oneOf(p.kind, PAY_KINDS, 'expense'), account: str(p.account), budgetLine: str(p.budgetLine),
        notes: str(p.notes), closed: closed, closedNote: str(p.closedNote), lastPaid: g.last, payments: g.entries, nextSeq: g.maxSeq + 1, raw: p
      };
      row.daysLate = row.open > 0 ? daysLate(row.dueDate, today) : 0;
      row.when = row.payDate || row.dueDate;
      return row;
    });
    rows.sort(function (a, b) { return (a.when || FAR).localeCompare(b.when || FAR) || b.open - a.open || a.payee.localeCompare(b.payee); });
    var open = rows.filter(function (r) { return r.open > 0; });
    var by = function (plan) { return sum(open.filter(function (r) { return r.plan === plan; }), function (r) { return r.open; }); };
    var payees = {}; open.forEach(function (r) { payees[r.payee] = r2((payees[r.payee] || 0) + r.open); });
    return { rows: rows, open: open, aging: aging(open, today),
      payees: Object.keys(payees).map(function (k) { return { payee: k, open: payees[k] }; }).sort(function (a, b) { return b.open - a.open; }),
      totals: { owed: sum(open, function (r) { return r.open; }), late: sum(open.filter(function (r) { return r.daysLate > 0; }), function (r) { return r.open; }), must: by('must'), aside: by('aside'), wait: by('wait') } };
  }

  // ── Cash now ────────────────────────────────────────────────────────────────────────────────────────────────────
  // The books' balance per account, unless someone counted the account (bank app or cash box): then the count, plus whatever was recorded AFTER that day. `compute` is
  // window.BankAccounts.computeBalances — the one balance formula — re-anchored on the count; nothing is re-derived here. `gap` = counted − books on the count day.
  function cashNow(o) {
    var today = o.today, counts = o.counts || {}, rows = o.ledgerRows || [], total = 0, list = [];
    (o.accounts || []).filter(function (a) { return a && a.active !== false; }).forEach(function (a) {
      var c = counts[a.id], has = !!(c && ymd(c.date) && c.date <= today && isFinite(Number(c.amount)) && c.amount !== null && c.amount !== '');
      var books = r2(o.compute([a], rows, { asOf: today })[a.id].balance), cash = books, gap = null;
      if (has) {
        var anchored = Object.assign({}, a, { openingBalance: Number(c.amount), openingDate: addDays(c.date, 1) });
        cash = r2(o.compute([anchored], rows, { asOf: today })[a.id].balance);
        gap = r2(Number(c.amount) - r2(o.compute([a], rows, { asOf: c.date })[a.id].balance));
      }
      total = r2(total + cash);
      list.push({ id: a.id, name: str(a.nickname || a.bankName), books: books, cash: cash, counted: has ? r2(c.amount) : null, countedOn: has ? c.date : '', gap: gap, countAge: has ? daysBetween(c.date, today) : null });
    });
    var last = rows.reduce(function (m, r) { var d = str(r && r.date); return YMD.test(d) && d <= today && d > m ? d : m; }, '');
    return { total: total, accounts: list, lastEntry: last, lastEntryAge: last ? daysBetween(last, today) : null };
  }

  // ── The weeks ahead ─────────────────────────────────────────────────────────────────────────────────────────────
  // Starts from cash less what is kept aside. Money in counts only when it is marked to count AND has a day that has not passed. A bill marked 'must' counts on its day; one already
  // past its day counts today. On one day the money in is taken first: when to send a payment is ours to choose, so a bill due the day a client pays waits for the client.
  // planEvents = what is counted from today to `end`, in the order it happens; the weeks below and the days, calendar and advice (js/money-today-core.js) all walk this one list.
  function planEvents(o, end) {
    var today = o.today;
    var aside = sum((o.payables || []).filter(function (p) { return p.open > 0 && p.plan === 'aside'; }), function (p) { return p.open; });
    var start = r2((Number(o.cash) || 0) - aside), ev = [], left = { lapsed: [], noDateOut: [], maybe: [], wait: [], later: [] };
    (o.receivables || []).forEach(function (r) {
      if (!(r.open > 0)) return;
      if (r.plan !== 'count') { left.maybe.push(r); return; }
      if (!r.counted) { left.lapsed.push(r); return; }                    // no day, or the day has passed
      if (r.when > end) { left.later.push(r); return; }
      ev.push({ date: r.when, amount: r.open, dir: 'in', name: r.client, label: r.label, certainty: r.certainty, id: r.id, private: !!r.private });
    });
    (o.payables || []).forEach(function (p) {
      if (!(p.open > 0) || p.plan === 'aside') return;
      if (p.plan === 'wait') { left.wait.push(p); return; }
      if (!p.when) { left.noDateOut.push(p); return; }
      var d = p.when < today ? today : p.when;
      if (d > end) { left.later.push(p); return; }
      ev.push({ date: d, amount: p.open, dir: 'out', name: p.payee, label: p.label, certainty: p.certainty, id: p.id, private: !!p.private, kind: p.kind, late: p.when < today });
    });
    ev.sort(function (a, b) { return a.date.localeCompare(b.date) || (a.dir === b.dir ? b.amount - a.amount : a.dir === 'in' ? -1 : 1); });
    return { start: start, aside: aside, events: ev, left: left };
  }
  function planEnd(today, weeks) { return addDays(weekStart(today), (weeks || 8) * 7 - 1); }
  function forecast(o) {
    var today = o.today, n = o.weeks || 8, P = planEvents(o, planEnd(today, n)), ev = P.events, left = P.left, start = P.start, aside = P.aside;
    var bal = start, low = { amount: start, date: today }, weeks = [], i = 0;
    for (var w = 0; w < n; w++) {
      var from = w === 0 ? today : addDays(weekStart(today), w * 7), to = addDays(weekStart(today), w * 7 + 6);
      var wk = { from: from, to: to, start: bal, in: 0, out: 0, low: bal, lowDate: from, items: [] };
      while (i < ev.length && ev[i].date <= to) {
        var e = ev[i++]; bal = r2(bal + (e.dir === 'in' ? e.amount : -e.amount)); wk[e.dir] = r2(wk[e.dir] + e.amount); e.after = bal; wk.items.push(e);
        if (e.dir === 'out') { if (bal < wk.low) { wk.low = bal; wk.lowDate = e.date; } if (bal < low.amount) low = { amount: bal, date: e.date }; }
      }
      wk.end = bal; weeks.push(wk);
    }
    return { start: start, aside: aside, weeks: weeks, end: bal, low: low, left: left,
      short: low.amount < 0 ? r2(-low.amount) : 0, maybeTotal: sum(left.maybe, function (r) { return r.open; }), waitTotal: sum(left.wait, function (r) { return r.open; }) };
  }

  // ── Budget against what was spent ───────────────────────────────────────────────────────────────────────────────
  // budget = monthly_budgets/{YYYY-MM}: { lines: [{ id, name, amount, categories: [ledger category] }] }. Spending is CASH that left in the month:
  //   • a payment of a bill (its journal entry names the payable) goes to the bill's budget line, whatever kind it is — so a loan payment or owner's money is seen too;
  //   • every other expense row in /ledger goes to the first line that lists its category, else to "Not in the budget".
  // Materials bought into stock count when they are bought (the ledger calls that an asset, but the cash left). Skipped: Production's materials-used rows (no cash moved) and
  // every other row that is not an expense (cash advances, transfers). An owner withdrawal whose item this reader cannot see is left out: it is not a company expense, and
  // showing it here would tell the reader a figure of the owner's budget.
  function budgetVsActual(o) {
    var month = o.month, lines = ((o.budget && o.budget.lines) || []).map(function (l) {
      return { id: str(l.id), name: str(l.name), private: l.private === true, budget: r2(l.amount), categories: (l.categories || []).map(str), spent: 0, toPay: 0, items: [] };
    });
    var byName = {}, byCat = {}; lines.forEach(function (l) { byName[l.name.toLowerCase()] = l; l.categories.forEach(function (c) { if (!byCat[c.toLowerCase()]) byCat[c.toLowerCase()] = l; }); });
    var other = { id: '', name: 'Not in the budget', budget: 0, categories: [], spent: 0, toPay: 0, items: [] };
    var pay = {}; (o.payables || []).forEach(function (p) { pay[p.id] = p; });
    var add = function (l, amt, item) { l.spent = r2(l.spent + amt); l.items.push(item); };
    var linked = {};
    (o.disbursements || []).forEach(function (e) {
      if (!e || !e.payableId) return;
      linked['CDJ-' + e.id] = linked['CDJ-' + e.id + '-AP'] = true;
      if (str(e.date).slice(0, 7) !== month) return;
      var p = pay[e.payableId]; if (e.ownerItem === true && !p) return;
      var l = byName[str((p && p.budgetLine) || e.budgetLine).toLowerCase()] || other;
      add(l, r2(e.creditCash), { date: e.date, amount: r2(e.creditCash), text: str(e.payee) });
    });
    (o.ledgerRows || []).forEach(function (r) {
      if (!r || str(r.date).slice(0, 7) !== month || linked[r.refNumber] || /^POCOS-/.test(str(r.refNumber))) return;
      if (o.kindOf(r) !== 'expense' && !(r.category === 'Inventory – Materials' && r.type === 'debit')) return;
      var amt = r2(r.type === 'credit' ? -(Number(r.amount) || 0) : r.amount); if (!amt) return;
      add(byCat[str(r.category).toLowerCase()] || byName[str(r.category).toLowerCase()] || other, amt, { date: str(r.date), amount: amt, text: str(r.description || r.category), category: str(r.category) });
    });
    (o.payables || []).forEach(function (p) {
      if (!(p.open > 0) || !p.when || p.plan === 'wait') return;            // a bill that can wait is not in the month's plan, here as in the weeks ahead
      var m = p.when < o.today ? o.today.slice(0, 7) : p.when.slice(0, 7);   // a bill past its day is still to be paid now
      if (m !== month) return;
      var l = byName[p.budgetLine.toLowerCase()] || other; l.toPay = r2(l.toPay + p.open);
    });
    var all = lines.concat(other.spent || other.toPay ? [other] : []);
    all.forEach(function (l) { l.left = r2(l.budget - l.spent - l.toPay); l.over = l.left < 0; });
    return { month: month, lines: all, totals: { budget: sum(all, function (l) { return l.budget; }), spent: sum(all, function (l) { return l.spent; }), toPay: sum(all, function (l) { return l.toPay; }), left: sum(all, function (l) { return l.left; }) } };
  }

  // months of the shared budget and of the owner's own, one list; his lines are marked
  function mergeBudgets(shared, own) {
    var by = {}, out = [];
    (shared || []).forEach(function (b) { out.push(by[b.id] = Object.assign({}, b, { lines: (b.lines || []).slice() })); });
    (own || []).forEach(function (b) {
      var m = by[b.id]; if (!m) out.push(m = by[b.id] = { id: b.id, month: b.id, lines: [], ownOnly: true });
      (b.lines || []).forEach(function (l) { m.lines.push(Object.assign({}, l, { private: true })); });
    });
    return out;
  }
  function splitLines(lines) {
    var bare = function (l) { var o = Object.assign({}, l); delete o.private; return o; };
    return { shared: (lines || []).filter(function (l) { return l.private !== true; }).map(bare), own: (lines || []).filter(function (l) { return l.private === true; }).map(bare) };
  }

  // ── Paying a bill: which legs the cash disbursement entry carries ───────────────────────────────────────────────
  // The entry is a normal cash_disbursement_journal doc, so postCDJToLedger mirrors it like any other. VAT is asked for, never assumed: a bill payment starts at "none".
  function paymentDoc(p, x) {
    var amt = r2(x.amount), exp = p.kind === 'expense';
    if (p.private) return { reference: '', date: x.date, payee: OWNER_OUT, creditCash: amt, debitMaterial: 0, debitAP: amt, debitLabor: 0, debitSundryAcct: '', debitSundryAmount: 0, payableId: p.id, paySeq: p.nextSeq, budgetLine: '', ownerItem: true };
    return { reference: str(x.reference), date: x.date, payee: p.payee, creditCash: amt, debitMaterial: p.kind === 'materials' ? amt : 0, debitAP: p.kind === 'settle' ? amt : 0, debitLabor: p.kind === 'labor' ? amt : 0,
      debitSundryAcct: exp ? (p.account || 'Operating Expense') : '', debitSundryAmount: exp ? amt : 0, payableId: p.id, paySeq: p.nextSeq, budgetLine: p.budgetLine };
  }
  // Money received on a promise that is not a job. notIncome (a deposit coming back) posts to the A/R leg, which is outside income; anything else is Sales Revenue.
  function receiptDoc(r, x) {
    var amt = r2(x.amount);
    if (r.private) return { reference: '', date: x.date, customer: OWNER_IN, debitCash: amt, debitSalesDiscount: 0, creditAR: amt, creditSalesRevenue: 0, creditSundryAcct: '', creditSundryAmount: 0, receivableId: r.id, paySeq: r.nextSeq, ownerItem: true };
    return { reference: str(x.reference), date: x.date, customer: r.client, debitCash: amt, debitSalesDiscount: 0, creditAR: r.notIncome ? amt : 0, creditSalesRevenue: r.notIncome ? 0 : amt, creditSundryAcct: '', creditSundryAmount: 0, receivableId: r.id, paySeq: r.nextSeq };
  }
  // '' when the amount can be recorded, else the sentence to show
  function amountProblem(amount, open) {
    var a = Number(amount);
    if (!isFinite(a) || r2(a) <= 0) return 'Enter an amount.';
    if (r2(a) > r2(open)) return 'That is more than what is left. If the bill itself changed, edit its amount first.';
    return '';
  }

  // ── The opening list (a CSV a person picks inside the app; the file is read on the device and goes nowhere else) ─
  var IMPORT_COLS = ['type', 'key', 'name', 'job', 'label', 'amount', 'due', 'expected', 'certainty', 'plan', 'kind', 'account', 'budget_line', 'notes', 'visible_to'];
  function parseCsv(text) {
    var rows = [], row = [], cell = '', q = false, t = str(text).replace(/^\uFEFF/, '');
    for (var i = 0; i < t.length; i++) {
      var c = t[i];
      if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(function (v) { return v.trim() !== ''; })) rows.push(row); row = []; }
      else cell += c;
    }
    row.push(cell); if (row.some(function (v) { return v.trim() !== ''; })) rows.push(row);
    return rows;
  }
  function parseImport(text) {
    var raw = parseCsv(text), errors = [], rows = [], seen = {};
    if (!raw.length) return { rows: [], errors: ['The file is empty.'] };
    var head = raw[0].map(function (h) { return h.trim().toLowerCase(); });
    ['type', 'key', 'name', 'amount'].forEach(function (c) { if (head.indexOf(c) < 0) errors.push('The first row needs a column called "' + c + '".'); });
    if (errors.length) return { rows: [], errors: errors };
    raw.slice(1).forEach(function (r, i) {
      var v = {}, line = i + 2, bad = [];
      IMPORT_COLS.forEach(function (c) { var at = head.indexOf(c); v[c] = at < 0 ? '' : str(r[at]).trim(); });
      v.type = v.type.toLowerCase();
      if (['receivable', 'payable', 'budget'].indexOf(v.type) < 0) bad.push('type must be receivable, payable or budget');
      if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(v.key)) bad.push('key must be small letters, numbers and dashes');
      else if (seen[v.key]) bad.push('key "' + v.key + '" is used twice'); seen[v.key] = true;
      if (!v.name) bad.push('name is empty');
      var amt = Number(v.amount.replace(/[₱,\s]/g, ''));
      if (v.amount === '' || !isFinite(amt) || amt < 0) bad.push('amount is not a number'); v.amount = r2(amt);
      [['due', 'due date'], ['expected', 'expected date']].forEach(function (d) { if (v[d[0]] && !ymd(v[d[0]])) bad.push(d[1] + ' must look like 2027-01-31'); });
      [['certainty', CERTAINTY], ['plan', v.type === 'receivable' ? RCV_PLANS : PAY_PLANS], ['kind', PAY_KINDS]].forEach(function (d) {
        if (v[d[0]] && v.type !== 'budget' && !(d[0] === 'kind' && v.type === 'receivable') && d[1].indexOf(v[d[0]].toLowerCase()) < 0) bad.push(d[0] + ' "' + v[d[0]] + '" is not one of ' + d[1].join(', '));
      });
      v.private = v.visible_to.toLowerCase() === 'owner';
      if (v.visible_to && !v.private) bad.push('visible_to is empty, or owner for a row only the President may see');
      if (v.private && v.type !== 'budget' && !/^own-\d+$/.test(v.key)) bad.push('the key of an owner row must be own-1, own-2 and so on, because the key shows in the books when it is paid');
      if (v.private && v.type === 'receivable' && v.job) bad.push('a job cannot be an owner row');
      if (v.private && v.type === 'payable' && v.kind && v.kind.toLowerCase() !== 'settle') bad.push('the kind of an owner row is settle');
      if (v.type === 'budget' && !/^\d{4}-\d{2}$/.test(v.due.slice(0, 7))) bad.push('a budget row needs its month in due, like 2027-01-01');
      if (bad.length) errors.push('Row ' + line + ': ' + bad.join('; ') + '.'); else rows.push(v);
    });
    return { rows: rows, errors: errors };
  }
  // What loading would write. Deterministic ids: a row already loaded is skipped, never overwritten, so the same file can be loaded twice. A job is found by its number only.
  function planImport(o) {
    var jobs = {}; (o.jobs || []).forEach(function (p) { if (p.no) jobs[str(p.no).toUpperCase()] = p; });
    var have = o.existing || {}, out = { receivables: [], payables: [], budgets: [], skipped: [], problems: [] }, months = {}, ownMonths = {}, notMine = 0;
    (o.rows || []).forEach(function (v) {
      if (v.private && !o.owner) { notMine++; return; }
      if (v.type === 'budget') {
        var m = v.due.slice(0, 7), to = v.private ? ownMonths : months; (to[m] || (to[m] = [])).push({ id: v.key, name: v.name, amount: v.amount, categories: v.account ? v.account.split('|').map(function (s) { return s.trim(); }).filter(Boolean) : [] }); return;
      }
      var id = 'open-' + v.key;
      if (have[id]) { out.skipped.push(v); return; }
      var base = { label: v.label, amount: v.amount, dueDate: v.due, certainty: oneOf(v.certainty, CERTAINTY, 'unknown'), notes: v.notes, status: 'open' };
      if (v.type === 'receivable') {
        var job = v.job ? jobs[v.job.toUpperCase()] : null;
        if (v.job && !job) { out.problems.push(v.name + ': job ' + v.job + ' is not in the system.'); return; }
        out.receivables.push({ id: id, private: v.private, doc: Object.assign(base, { client: v.name, projectId: job ? job.id : '', expectedDate: v.expected, plan: oneOf(v.plan, RCV_PLANS, 'maybe'), notIncome: v.private || v.kind.toLowerCase() === 'settle' }), job: job || null });
      } else {
        out.payables.push({ id: id, private: v.private, doc: Object.assign(base, { payee: v.name, payDate: v.expected, plan: oneOf(v.plan, PAY_PLANS, 'wait'), kind: v.private ? 'settle' : oneOf(v.kind, PAY_KINDS, 'expense'), account: v.private ? '' : v.account, budgetLine: v.budget_line }) });
      }
    });
    [[months, o.budgetMonths, false], [ownMonths, o.ownBudgetMonths, true]].forEach(function (g) {
      Object.keys(g[0]).forEach(function (m) { if ((g[1] || []).indexOf(m) >= 0) out.skipped = out.skipped.concat(g[0][m]); else out.budgets.push({ id: m, private: g[2], doc: { month: m, lines: g[0][m] } }); });
    });
    if (notMine) out.problems.push(notMine + (notMine > 1 ? ' rows' : ' row') + ' only the President can load.');
    // the balances the list disagrees with, before anything is written
    out.checks = receivableRows({ today: o.today, jobs: o.jobs, receipts: [], plans: out.receivables.map(function (r) { return Object.assign({ id: r.id }, r.doc); }) }).checks
      .concat(out.receivables.filter(function (r) { return r.job; }).reduce(function (acc, r) {
        var f = acc.filter(function (a) { return a.projectId === r.job.id; })[0]; if (f) f.list = r2(f.list + r.doc.amount); else acc.push({ projectId: r.job.id, jobNo: r.job.no, client: r.doc.client, system: r2(r.job.arBalance), list: r.doc.amount }); return acc;
      }, []).filter(function (a) { return a.list > a.system; }).map(function (a) { a.extra = r2(a.system - a.list); return a; }));
    return out;
  }

  // the days of a repeating bill: weekly / monthly, `times` of them, the first included
  function repeatDates(first, every, times) {
    var out = [], n = Math.max(1, Math.min(26, Math.floor(Number(times) || 1)));
    if (!ymd(first)) return n > 1 ? [] : [''];
    for (var i = 0; i < n; i++) out.push(every === 'weekly' ? addDays(first, i * 7) : every === 'monthly' ? addMonths(first, i) : first);
    return every === 'weekly' || every === 'monthly' ? out : [first];
  }

  window.MoneyPlan = {
    CERTAINTY: CERTAINTY, RCV_PLANS: RCV_PLANS, PAY_PLANS: PAY_PLANS, PAY_KINDS: PAY_KINDS, AGE_BUCKETS: AGE_BUCKETS, IMPORT_COLS: IMPORT_COLS,
    r2: r2, ymd: ymd, addDays: addDays, addMonths: addMonths, daysBetween: daysBetween, weekStart: weekStart, repeatDates: repeatDates,
    paidBy: paidBy, aging: aging, ageKey: ageKey, receivableRows: receivableRows, payableRows: payableRows, cashNow: cashNow, planEvents: planEvents, planEnd: planEnd, forecast: forecast, budgetVsActual: budgetVsActual, mergeBudgets: mergeBudgets, splitLines: splitLines, OWNER_OUT: OWNER_OUT, OWNER_IN: OWNER_IN,
    paymentDoc: paymentDoc, receiptDoc: receiptDoc, amountProblem: amountProblem, parseCsv: parseCsv, parseImport: parseImport, planImport: planImport
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.MoneyPlan;
})();
