/* ═══════════════════════════════════════════════════
   BARRO INDUSTRIES — Money Plan: the day, the calendar, the advice and the reports (FINANCE-HOME-SPEC-2026-12-31)
   js/money-today-core.js — PURE, like js/money-plan-core.js, which it reads (load that one first). No Firestore, no DOM, no clock: every function takes `today`.

   THE SAME PLAN, DAY BY DAY. There is one plan. dayPlan() walks the list forecast() walks (MoneyPlan.planEvents), so the lowest day here and the lowest day of the weeks are
   always the same figure. A client counts only on a day that was promised and has not passed; a late client with no day is in the advice, never in the cash.

     dayPlan()        cash at the end of each day for the next 8 weeks        month()       the same days laid out as a calendar month
     safeToSpend()    what can go out today above the floor                   agenda()      the days that have something in them, follow-ups included
     advice()         what to do first, in plain words, worked out from the rest
     monthsInOut() · salesByMonth() · jobProfit()                             the reports
     parseHistory()   months from the bank's own records, loaded once from a private file

   Nothing here guesses: a figure nobody typed is not shown. Every rule has a test in tests/money-today-core.test.mjs.
   ═══════════════════════════════════════════════════ */
if (typeof window === 'undefined') { globalThis.window = globalThis; }

;(function () {
  'use strict';
  var M = window.MoneyPlan, r2 = M.r2, FLOOR = 50000, MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], YM = /^\d{4}-(0[1-9]|1[0-2])$/;
  function sum(l, f) { return r2((l || []).reduce(function (s, x) { return s + (Number(f(x)) || 0); }, 0)); }
  function P(n) { n = Math.round(Number(n) || 0); return (n < 0 ? '-' : '') + '₱' + String(Math.abs(n)).replace(/\B(?=(\d{3})+$)/g, ','); }
  function day(d) { return MON[+d.slice(5, 7) - 1] + ' ' + (+d.slice(8, 10)); }
  function monthLong(ym) { return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+ym.slice(5, 7) - 1]; }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  // the owner's own settings, each with a safe answer when nobody set it: a floor to keep, no target, no goal
  function settings(cfg) {
    cfg = cfg || {};
    var num = function (v) { return v !== null && v !== undefined && v !== '' && isFinite(Number(v)) && Number(v) >= 0 ? r2(v) : null; };
    var f = num(cfg.floor), t = num(cfg.salesTarget), g = num(cfg.profitGoal);
    return { floor: f === null ? FLOOR : f, floorSet: f !== null, salesTarget: t || null, profitGoal: g && g <= 100 ? g : null };
  }

  // ── Day by day ──────────────────────────────────────────────────────────────────────────────────────────────────
  // o = { cash, receivables, payables, today, skip } — skip leaves one receivable out: "what if this client does not pay"
  function dayPlan(o) {
    var end = M.planEnd(o.today, 8), n = M.daysBetween(o.today, end), rcv = o.skip ? (o.receivables || []).filter(function (r) { return r.id !== o.skip; }) : o.receivables;
    var E = M.planEvents({ cash: o.cash, receivables: rcv, payables: o.payables, today: o.today }, end), bal = E.start, i = 0, days = [], low = { date: o.today, amount: E.start };
    for (var k = 0; k <= n; k++) {
      var d = { date: M.addDays(o.today, k), start: bal, in: 0, out: 0, items: [] };
      while (i < E.events.length && E.events[i].date === d.date) { var e = E.events[i++]; bal = r2(bal + (e.dir === 'in' ? e.amount : -e.amount)); d[e.dir] = r2(d[e.dir] + e.amount); d.items.push(e); }
      d.end = bal; days.push(d);
      if (d.out && bal < low.amount) low = { date: d.date, amount: bal };
    }
    return { start: E.start, aside: E.aside, days: days, low: low, end: bal, left: E.left };
  }
  function firstBelow(plan, level, until) { return plan.days.filter(function (d) { return d.end < level && (!until || d.date <= until); })[0] || null; }
  // what can leave today and still keep the floor on every day of the plan, not only on the near ones: money spent now is missing in week 7 too
  function safeToSpend(plan, floor) { return r2(Math.max(0, plan.days.reduce(function (m, d) { return Math.min(m, d.end); }, plan.start) - floor)); }
  function out(plan, n) {
    var l = plan.days.slice(0, n + 1).reduce(function (a, d) { return a.concat(d.items.filter(function (e) { return e.dir === 'out'; })); }, []);
    return { total: sum(l, function (e) { return e.amount; }), count: l.length, items: l };
  }

  // ── Following up ────────────────────────────────────────────────────────────────────────────────────────────────
  // A client promised a day (expectedDate) or is asked again on a day (askNext). A follow-up whose day has gone by is still to do, so it is today's.
  function followUps(receivables, today) {
    return (receivables || []).filter(function (r) { return r.open > 0 && r.askNext; })
      .map(function (r) { return { date: r.askNext < today ? today : r.askNext, late: r.askNext < today, row: r }; })
      .sort(function (a, b) { return a.date.localeCompare(b.date) || b.row.open - a.row.open; });
  }
  function agenda(plan, asks, n) {
    return plan.days.slice(0, (n || 14) + 1).map(function (d) { return { date: d.date, end: d.end, items: d.items, asks: (asks || []).filter(function (a) { return a.date === d.date; }) }; })
      .filter(function (d) { return d.items.length || d.asks.length; });
  }
  // a calendar month, Sunday first: null = a square outside the month. A day before today, or after the 8 weeks, has no figure and shows none.
  function month(ym, plan, asks, today, floor) {
    var first = ym + '-01', lead = new Date(first + 'T00:00:00Z').getUTCDay(), by = {}, cells = [], i;
    plan.days.forEach(function (d) { by[d.date] = d; });
    for (i = 0; i < lead; i++) cells.push(null);
    for (var d = first; d.slice(0, 7) === ym; d = M.addDays(d, 1)) {
      var p = by[d] || null;
      cells.push({ date: d, today: d === today, known: !!p, end: p ? p.end : null, items: p ? p.items : [], asks: (asks || []).filter(function (a) { return a.date === d; }), state: !p ? '' : p.end < 0 ? 'short' : p.end < floor ? 'low' : '' });
    }
    while (cells.length % 7) cells.push(null);
    return cells;
  }
  function months(plan) { return plan.days.reduce(function (a, d) { var m = d.date.slice(0, 7); if (a.indexOf(m) < 0) a.push(m); return a; }, []); }

  // The next crew pay: covered, short, or covered only if one client pays first. null when no crew pay is planned.
  function crewPay(o) {
    var d = o.plan.days.filter(function (x) { return x.items.some(function (e) { return e.dir === 'out' && e.kind === 'labor'; }); })[0]; if (!d) return null;
    var res = { date: d.date, amount: sum(d.items.filter(function (e) { return e.kind === 'labor'; }), function (e) { return e.amount; }), short: d.end < 0 ? r2(-d.end) : 0, needs: null };
    if (!res.short) (o.receivables || []).filter(function (r) { return r.counted && r.when <= d.date; }).forEach(function (r) {
      var x = dayPlan({ cash: o.cash, receivables: o.receivables, payables: o.payables, today: o.today, skip: r.id }).days.filter(function (y) { return y.date === d.date; })[0];
      if (x.end < 0 && (!res.needs || r.open < res.needs.open)) res.needs = r;
    });
    return res;
  }
  // the same plan when only the money marked Confirmed comes in
  function surePlan(o) { return dayPlan({ cash: o.cash, payables: o.payables, today: o.today, receivables: (o.receivables || []).filter(function (r) { return r.certainty === 'confirmed'; }) }); }

  // the Monday check: every account that nobody counted since this week's Monday
  function bankCheck(accounts, today) {
    var mon = M.weekStart(today), due = (accounts || []).filter(function (a) { return !a.countedOn || a.countedOn < mon; });
    var last = due.map(function (a) { return a.countedOn; }).filter(Boolean).sort()[0] || '';
    return { due: due, last: last, monday: mon };
  }

  // people's pay, whatever kind it was typed as: it is never offered as the bill that could wait
  function isPay(p) { return p.kind === 'labor' || /salar|payroll|wage|crew|13th|sahod/i.test([p.payee, p.label, p.budgetLine, p.account].join(' ')); }

  // ── What to do first ────────────────────────────────────────────────────────────────────────────────────────────
  // o = { today, plan, cash, receivables (open rows), payables (open rows), asks, accounts, lastEntryAge, lastEntry, checks, budgets: [{ month, lines, set }], jobs, floor, goal }
  // Each line is { key, title, detail, act, id }; act is what its button opens (receivable, ask, payable, count, budget, receivables, books), '' for none.
  function advice(o) {
    var A = [], today = o.today, near = M.addDays(today, 20), plan = o.plan, neg = firstBelow(plan, 0), rcv = o.receivables || [], pay = o.payables || [], said = {};
    var add = function (key, title, detail, act, id) { A.push({ key: key, title: title, detail: detail || '', act: act || '', id: id || '' }); };
    var asked = function (r) { return r.askedOn ? 'Last asked on ' + day(r.askedOn) + '.' : 'Nobody has written down asking yet.'; };

    var bc = bankCheck(o.accounts, today);
    if (!(o.accounts || []).length) add('no-account', 'Add the bank account and the cash box.', 'The plan starts from what is in them. They are under Money In/Out, Bank Accounts.');
    else if (bc.due.length) add('bank', 'Check ' + (bc.due.length === 1 ? bc.due[0].name : 'the bank and the cash box') + ' this week.', (bc.last ? 'Last checked on ' + day(bc.last) + '.' : 'It was never checked.') + ' Every figure here starts from it.', 'count', bc.due[0].id);

    // the smallest payment that keeps the next 3 weeks above zero
    var best = null;
    rcv.filter(function (r) { return r.counted && r.when <= near; }).forEach(function (r) {
      var d = firstBelow(dayPlan({ cash: o.cash, receivables: rcv, payables: pay, today: today, skip: r.id }), 0, near);
      if (d && (!neg || d.date < neg.date) && (!best || r.open < best.r.open)) best = { r: r, d: d };
    });
    if (best) {
      said[best.r.id] = 1;
      add('must-collect', 'Collect ' + P(best.r.open) + ' from ' + best.r.client + (best.d.date > best.r.when ? ' before ' + day(best.d.date) : ' on ' + day(best.r.when)) + '.', 'Without it you’d be ' + P(-best.d.end) + ' short on ' + day(best.d.date) + '. ' + (best.r.daysLate ? 'It’s ' + plural(best.r.daysLate, 'day') + ' late. ' : '') + asked(best.r), 'receivable', best.r.id);
    }
    if (neg) {
      var need = -plan.low.amount, no = rcv.filter(function (r) { return !r.counted; }).sort(function (a, b) { return a.open - b.open; });
      var cover = no.filter(function (r) { return r.open >= need; })[0] || no[no.length - 1];
      var move = pay.filter(function (p) { return p.plan === 'must' && !isPay(p) && p.when && p.when <= neg.date && p.open >= -neg.end; }).sort(function (a, b) { return a.open - b.open; })[0];
      var ways = [];
      if (cover) ways.push(P(cover.open) + ' from ' + cover.client + ' before then ' + (cover.open >= need ? 'would cover it' : 'would help'));
      if (move) ways.push('ask ' + move.payee + ' to wait on ' + P(move.open));
      add('short', 'Cash runs out on ' + day(neg.date) + ', ' + P(-neg.end) + ' short.', 'You need ' + P(need) + ' more by ' + day(plan.low.date) + (ways.length ? ': ' + ways.join(', or ') + '.' : '. A down payment on a new job would do it.'), cover ? 'ask' : move ? 'payable' : '', cover ? cover.id : move ? move.id : '');
      if (cover) said[cover.id] = 1;
    }
    (o.asks || []).filter(function (a) { return a.date <= today && !said[a.row.id]; }).slice(0, 4).forEach(function (a) {
      said[a.row.id] = 1; add('ask-' + a.row.id, 'Ask ' + a.row.client + ' for ' + P(a.row.open) + ' today.', asked(a.row) + (a.row.askNote ? ' ' + a.row.askNote : ''), 'ask', a.row.id);
    });
    // late, or past the day that was promised, and nobody has set when to ask again
    rcv.filter(function (r) { return !r.counted && !said[r.id] && !r.askNext && (r.daysLate || r.dateLapsed); }).sort(function (a, b) { return b.open - a.open; }).slice(0, 3).forEach(function (r) {
      add('late-' + r.id, r.client + (r.daysLate ? ' is ' + plural(r.daysLate, 'day') + ' late on ' : ' was expected on ' + day(r.when) + ', ') + P(r.open) + '.', asked(r) + ' It isn’t counted until there’s a new date.', 'ask', r.id);
    });
    pay.filter(function (p) { return p.daysLate > 0 && p.plan !== 'aside'; }).sort(function (a, b) { return b.daysLate - a.daysLate; }).slice(0, 2).forEach(function (p) {
      var late = (p.label ? p.label + ': ' : '') + plural(p.daysLate, 'day') + ' past due';
      if (p.plan === 'must' && p.when) { var on = p.when < today ? today : p.when, d = plan.days.filter(function (x) { return x.date === on; })[0]; add('pay-' + p.id, 'Pay ' + p.payee + ' ' + P(p.open) + ' on ' + day(on) + '.', late + (d ? d.end >= 0 ? ', and the plan has room for it that day.' : ', but the plan is short that day.' : '.'), 'payable', p.id); return; }
      if (p.plan !== 'wait') return;
      var least = Infinity, room = null; for (var i = plan.days.length - 1; i >= 0; i--) { least = Math.min(least, plan.days[i].end); if (least - p.open >= o.floor && i <= 14) room = plan.days[i]; }
      add('pay-' + p.id, room ? 'You can pay ' + p.payee + ' ' + P(p.open) + ' from ' + day(room.date) + '.' : p.payee + ' is still owed ' + P(p.open) + '.', late + (room ? ', and you’d still keep ' + P(o.floor) + '.' : ', and there is no room for it in the next 2 weeks.'), 'payable', p.id);
    });
    plan.left.noDateOut.slice(0, 2).forEach(function (p) { add('nodate-' + p.id, 'Set a day to pay ' + p.payee + ' ' + P(p.open) + '.', 'It has no date, so it’s missing from the plan.', 'payable', p.id); });
    if ((o.checks || []).length) add('checks', plural(o.checks.length, 'job') + (o.checks.length === 1 ? ' shows' : ' show') + ' ' + P(sum(o.checks, function (c) { return c.extra; })) + ' more in the system than on your list.', 'Usually a payment came in and was not recorded.', 'receivables');
    (o.accounts || []).filter(function (a) { return a.gap; }).forEach(function (a) { add('gap-' + a.id, a.name + ': ' + P(Math.abs(a.gap)) + (a.gap < 0 ? ' went out' : ' came in') + ' and was not recorded.', 'That is the difference between the check on ' + day(a.countedOn) + ' and the books.', 'books'); });
    if ((o.accounts || []).length && !o.lastEntry) add('books', 'The books have no entry yet.', 'Record each payment the day it happens, and the budget and the reports fill themselves.');
    else if (o.lastEntryAge > 7) add('books', 'The books stop at ' + day(o.lastEntry) + ', ' + plural(o.lastEntryAge, 'day') + ' ago.', 'Payments after that are missing from the budget and the reports.', 'books');
    (o.jobs || []).filter(function (j) { return j.state === 'bad' && j.recent; }).slice(0, 2).forEach(function (j) {
      add('job-' + j.id, j.profit < 0 ? j.name + ' lost ' + P(-j.profit) + '.' : j.name + ' made only ' + j.pct + '% profit.', (o.goal ? 'The goal is ' + o.goal + '%. ' : '') + j.most + ' took ' + j.mostPct + '% of the price, so check it before you quote a job like this one.');
    });
    (o.budgets || []).forEach(function (b) {
      b.lines.filter(function (l) { return l.budget > 0 && l.spent + l.toPay > l.budget * 1.1; }).sort(function (x, y) { return x.left - y.left; }).slice(0, 2).forEach(function (l) {
        var past = b.month < today.slice(0, 7), over = r2(l.spent + l.toPay - l.budget);
        add('bud-' + b.month + '-' + l.name, l.name + (past ? ' went ' : ' is heading ') + P(over) + ' over the ' + monthLong(b.month) + ' budget.', past ? 'Raise the next budget, or put the higher cost into new quotes.' : P(l.spent) + ' spent and ' + P(l.toPay) + ' still to pay, against ' + P(l.budget) + '.', 'budget', b.month);
      });
      b.lines.filter(function (l) { return !l.id && !l.budget && b.set && l.spent + l.toPay > b.lines.reduce(function (s, x) { return s + x.budget; }, 0) * 0.05; }).forEach(function (l) {
        var top = l.items.slice().sort(function (x, y) { return y.amount - x.amount; })[0];
        add('outside-' + b.month, P(l.spent + l.toPay) + (b.month < today.slice(0, 7) ? ' went' : ' is going') + ' to things with no ' + monthLong(b.month) + ' budget.', (top ? 'The biggest is ' + (top.text || top.category || 'one payment') + ', ' + P(top.amount) + '. ' : '') + 'Give it a budget line, or stop it.', 'budget', b.month);
      });
      if (!b.set && b.month === today.slice(0, 7)) add('bud-none', 'Set the budget for ' + monthLong(b.month) + '.', 'Without one, nothing says when spending is too high.', 'budget', b.month);
    });
    var tot = sum(rcv, function (r) { return r.open; }), top = rcv.slice().sort(function (a, b) { return b.open - a.open; })[0];
    if (rcv.length > 2 && top.open / tot > 0.4 && !said[top.id]) add('one-client', top.client + ' is ' + Math.round(top.open / tot * 100) + '% of the money owed to you.', top.counted ? 'If it slips, most of the plan moves with it. Confirm ' + day(top.when) + ' this week.' : 'It has no date you can count on yet.', 'receivable', top.id);
    return A;
  }

  // ── Reports ─────────────────────────────────────────────────────────────────────────────────────────────────────
  // Months loaded from the bank's own records run up to `through`; the books take over the day after, so no payment is counted twice. `own` is the owner's own part of those
  // months, which only the President can read. A reversal takes back the side it reverses.
  function monthsInOut(o) {
    var hide = {};       // staff: the owner's own withdrawals and deposits are in the books by amount, but they are not the company's spending, here as in the budget
    if (!o.owner) { (o.disbursements || []).forEach(function (e) { if (e && e.ownerItem === true) hide['CDJ-' + e.id] = hide['CDJ-' + e.id + '-AP'] = true; }); (o.receipts || []).forEach(function (e) { if (e && e.ownerItem === true) hide['CRJ-' + e.id] = hide['CRJ-' + e.id + '-AR'] = true; }); }
    var H = o.history || {}, through = M.ymd(H.through), by = {}, m = function (k) { return by[k] || (by[k] = { month: k, in: 0, out: 0, bank: false }); };
    [H.months, (o.own || {}).months].forEach(function (g) { Object.keys(g || {}).forEach(function (k) { if (!YM.test(k)) return; var x = m(k); x.in = r2(x.in + (Number(g[k].in) || 0)); x.out = r2(x.out + (Number(g[k].out) || 0)); x.bank = true; }); });
    (o.ledgerRows || []).forEach(function (r) {
      var d = r && M.ymd(r.date); if (!d || d > o.today || (through && d <= through) || (r.bankFlow !== 'in' && r.bankFlow !== 'out') || hide[r.refNumber]) return;
      var a = r2(r.amount), x = m(d.slice(0, 7));
      if (r.reversalOf) { if (r.bankFlow === 'out') x.in = r2(x.in - a); else x.out = r2(x.out - a); } else x[r.bankFlow] = r2(x[r.bankFlow] + a);
    });
    return lastMonths(by, o.today, o.n || 12, function (k) { return { month: k, in: 0, out: 0, bank: false }; });
  }
  // from the first month that has anything, at most n, with no gap in between, up to this month
  function lastMonths(by, today, n, blank) {
    var now = today.slice(0, 7), keys = Object.keys(by).filter(function (k) { return k <= now; }).sort(); if (!keys.length) return [];
    var out = [], from = M.addMonths(now + '-01', 1 - n).slice(0, 7); if (keys[0] > from) from = keys[0];
    for (var k = from; k <= now; k = M.addMonths(k + '-01', 1).slice(0, 7)) out.push(by[k] || blank(k));
    return out;
  }
  // a sale counts in the month of the job's first payment, for the whole contract
  function salesByMonth(o) {
    var H = o.history || {}, through = M.ymd(H.through), by = {};
    Object.keys(H.months || {}).forEach(function (k) { var v = Number(H.months[k].sales); if (YM.test(k) && v > 0) by[k] = { month: k, sales: r2(v), jobs: 0 }; });
    (o.jobs || []).forEach(function (j) {
      if (!j || String(j.stage) === 'cancelled') return;
      var first = (j.payments || []).filter(function (p) { return p && Number(p.amount) > 0 && M.ymd(p.date); }).map(function (p) { return p.date; }).sort()[0];
      if (!first || first > o.today || (through && first <= through) || !(j.contractAmount > 0)) return;
      var k = first.slice(0, 7), x = by[k] || (by[k] = { month: k, sales: 0, jobs: 0 }); x.sales = r2(x.sales + j.contractAmount); x.jobs++;
    });
    return lastMonths(by, o.today, o.n || 12, function (k) { return { month: k, sales: 0, jobs: 0 }; });
  }
  // From Job Costing: what was charged less what it cost. 'bad' = a loss, or under half the goal. Costs are typed as they come, so a job without materials or without labor is
  // 'part': its profit would look better than it is, and it is not judged. recent = added in the last 60 days, the ones worth saying something about.
  function jobProfit(costs, goal, today) {
    var at = function (v) { return v && typeof v.toMillis === 'function' ? v.toMillis() : v && v.seconds ? v.seconds * 1000 : 0; };
    return (costs || []).filter(function (j) { return j && Number(j.revenue) > 0; }).sort(function (a, b) { return at(b.createdAt) - at(a.createdAt); }).map(function (j) {
      var rev = r2(j.revenue), parts = [['Materials', r2(j.materialsCost)], ['Labor', r2(j.laborCost)], ['Other costs', r2(j.otherCost)]], cost = sum(parts, function (p) { return p[1]; }), profit = r2(rev - cost), pct = Math.round(profit / rev * 100);
      var most = parts.slice().sort(function (a, b) { return b[1] - a[1]; })[0];
      return { id: j.id, name: String(j.project || '(no name)'), ref: String(j.quoteRef || ''), revenue: rev, parts: parts, cost: cost, profit: profit, pct: pct, most: most[0], mostPct: Math.round(most[1] / rev * 100), costed: cost > 0, recent: !at(j.createdAt) || !today || at(j.createdAt) > Date.parse(today + 'T00:00:00Z') - 60 * 864e5, state: !cost ? 'none' : !parts[0][1] || !parts[1][1] ? (profit < 0 ? 'bad' : 'part') : profit < 0 || (goal && pct < goal / 2) ? 'bad' : goal && pct < goal ? 'low' : 'ok' };
    });
  }

  // What the months say, in sentences: only the ones there is enough to say. in = monthsInOut(), sales = salesByMonth(), both oldest first and ending with this month.
  function insights(o) {
    var A = [], now = o.today.slice(0, 7), full = (o.months || []).filter(function (m) { return m.month < now && (m.in || m.out); }), last3 = full.slice(-3), cur = (o.months || []).filter(function (m) { return m.month === now; })[0];
    var dim = new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7), 0)).getUTCDate(), dom = +o.today.slice(8, 10);
    if (last3.length) {
      var use = sum(last3, function (m) { return m.out; }) / last3.length, wk = use ? o.cash / (use / (365 / 12 / 7)) : 0;
      if (use > 0) A.push({ key: 'usual', title: 'A usual month costs ' + P(use) + '.', detail: (o.cash > 0 ? 'Cash today covers ' + (wk < 1 ? 'under a week' : 'about ' + plural(Math.round(wk), 'week')) + ' of that. ' : '') + 'So far this month ' + P(cur ? cur.in : 0) + ' came in and ' + P(cur ? cur.out : 0) + ' went out.', bad: wk < 4 });
      var kept = sum(last3, function (m) { return m.in - m.out; });
      A.push({ key: 'kept', title: (kept >= 0 ? 'You kept ' : 'You used up ') + P(Math.abs(kept)) + ' in the last ' + (last3.length === 1 ? 'month' : last3.length + ' months') + '.', detail: full.filter(function (m) { return m.out > m.in; }).length + ' of the ' + plural(full.length, 'month') + ' here spent more than came in.', bad: kept < 0 });
    }
    var s = (o.sales || []).filter(function (m) { return m.month === now; })[0], won = s ? s.sales : 0, past = (o.sales || []).filter(function (m) { return m.month < now; });
    if (o.target) {
      var due = o.target * dom / dim, hit = past.filter(function (m) { return m.sales >= o.target; }).length;
      A.push({ key: 'pace', title: won >= o.target ? 'Sales are ' + P(won - o.target) + ' over the target this month.' : P(o.target - won) + ' to go to this month’s sales target.', detail: P(won) + ' won, ' + (dim - dom ? plural(dim - dom, 'day') + ' left' : 'last day') + (won >= o.target ? '.' : won >= due ? ', on pace.' : ', behind by ' + P(due - won) + '.') + (past.length ? ' The target was reached in ' + hit + ' of the last ' + plural(past.length, 'month') + '.' : ''), bad: won < due });
    }
    if (past.length > 1) { var best = past.slice().sort(function (a, b) { return b.sales - a.sales; })[0]; if (best.sales > 0) A.push({ key: 'best', title: monthLong(best.month) + ' was the best sales month, ' + P(best.sales) + '.', detail: 'The average is ' + P(sum(past, function (m) { return m.sales; }) / past.length) + ' a month.' }); }
    var done = (o.jobs || []).filter(function (j) { return j.state === 'bad' || j.state === 'low' || j.state === 'ok'; });
    if (done.length > 1) { var rev = sum(done, function (j) { return j.revenue; }), pr = sum(done, function (j) { return j.profit; }), pct = Math.round(pr / rev * 100), low = done.slice().sort(function (a, b) { return a.pct - b.pct; })[0]; A.push({ key: 'jobs', title: 'Jobs with full costs made ' + pct + '% profit' + (o.goal ? ', against a goal of ' + o.goal + '%.' : '.'), detail: 'The lowest is ' + low.name + ', ' + low.pct + '%.', bad: !!(o.goal && pct < o.goal) }); }
    return A;
  }

  // ── The private bank history file ───────────────────────────────────────────────────────────────────────────────
  // { "kind": "bank-history", "through": "2026-11-20", "months": { "2026-01": { "in", "out", "sales" } }, "own": { "2026-01": { "in", "out" } } }
  // months is the company's part, which Finance sees; own is the owner's, stored apart. Read on the device; one bad number stops the whole file.
  function parseHistory(text) {
    var j, errors = [], res = { through: '', months: {}, own: {} };
    try { j = JSON.parse(text); } catch (_) { return { errors: ['This is not a bank history file.'] }; }
    if (!j || j.kind !== 'bank-history') return { errors: ['This is not a bank history file.'] };
    res.through = M.ymd(j.through); if (!res.through) errors.push('It has no last day (through).');
    [['months', ['in', 'out', 'sales']], ['own', ['in', 'out']]].forEach(function (g) {
      Object.keys(j[g[0]] || {}).sort().forEach(function (k) {
        if (!YM.test(k) || (res.through && k > res.through.slice(0, 7))) { errors.push('"' + k + '" is not a month up to the last day.'); return; }
        var o = {}; g[1].forEach(function (f) { var v = j[g[0]][k][f]; if (v === undefined || v === null || v === '') v = 0; if (typeof v !== 'number' || !isFinite(v) || v < 0) errors.push(k + ', ' + f + ': not an amount.'); else o[f] = r2(v); });
        res[g[0]][k] = o;
      });
    });
    if (!Object.keys(res.months).length) errors.push('It has no months.');
    return errors.length ? { errors: errors } : Object.assign(res, { errors: [] });
  }

  window.MoneyToday = { FLOOR: FLOOR, settings: settings, dayPlan: dayPlan, firstBelow: firstBelow, safeToSpend: safeToSpend, out: out, followUps: followUps, agenda: agenda, month: month, months: months, bankCheck: bankCheck, crewPay: crewPay, surePlan: surePlan, advice: advice, insights: insights,
    monthsInOut: monthsInOut, salesByMonth: salesByMonth, jobProfit: jobProfit, parseHistory: parseHistory, peso: P, day: day };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.MoneyToday;
})();
