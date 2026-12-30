/* ═══════════════════════════════════════════════════
   BARRO INDUSTRIES — Money Plan: the daily page and the reports (FINANCE-HOME-SPEC-2026-12-31)
   js/screens/money-today.js — LAZY: loaded by js/screens/money-plan.js, which reads the data, owns the forms and calls draw(). The figures come from js/money-today-core.js
   (window.MoneyToday, pure and tested). In sw.js PRECACHE (bare path).

   Money Plan      cash today · what to do first · the cash line · the schedule as a list, a calendar or weeks · the bank check
   Receivables     every client who owes, and Payables every bill: opened from the figures on Money Plan
   Monthly Budget  · Money Reports: months, sales won, job profit, and what they say in sentences
   Every list is one table; a row opens its record in a panel beside it, or over the screen on a phone.

   WHAT IT WRITES
     receivables/{id}, owner_receivables/{id}   askedOn, askNext, askNote, askedByName: when the client was asked and when to ask again (and the day the client promised)
     finance_config/money_plan                  floor, salesTarget, profitGoal
     finance_config/money_history               months from the bank's own records, the company's part: Finance reads it
     owner_history/bank                         the owner's own part of those months: read and written by the President alone (firestore.rules)

   HOW IT LOOKS is the CSS block right below and nowhere else in this file: when the look of the whole system is chosen, only that block changes.
   ═══════════════════════════════════════════════════ */
'use strict';
(function () {
  const CSS = `
.mt{--l:#E4E7EC;--l2:#CDD3DC;--c:#fff;--s:#F5F7F9;--t:#1C1E21;--t2:#4B5159;--q:#666D77;--b:#0866FF;--b2:#0757DA;--tint:#EDF4FF;--in:#0866FF;--out:#E8590C;--bad:#B9261B;--warn:#8F3B06;--r:4px;
 color-scheme:light;background:var(--c);color:var(--t);font:13px/1.4 Inter,-apple-system,system-ui,sans-serif;border:1px solid var(--l);border-radius:var(--r);min-width:0}
.mt *,.mt-rec *{box-sizing:border-box;min-width:0}.mt ul,.mt ol,.mt-rec ul{list-style:none;margin:0;padding:0}.mt p,.mt h2,.mt h3,.mt-rec p,.mt-rec h3{margin:0}.mt [hidden]{display:none!important}
.mt-hdr{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:8px 16px;border-bottom:1px solid var(--l);min-height:48px}.mt-hdr h2{font-size:18px;font-weight:600;line-height:1.2;color:var(--t)}.mt-hdr h3{font-size:14px;font-weight:600}
.mt-nav{display:flex;gap:2px}.mt-nav button{border:0;background:none;color:var(--q);font:inherit;font-weight:500;padding:0 8px;min-height:32px;border-radius:var(--r);cursor:pointer}.mt-nav button[aria-current]{color:var(--b2);background:var(--tint)}
.mt-rt{display:flex;flex-wrap:wrap;gap:8px;margin-left:auto}.mt-find,.mt-sel{border:1px solid var(--l2);border-radius:var(--r);background:var(--c);color:var(--t);font:inherit;min-height:32px;padding:0 9px;width:170px}.mt-sel{width:auto;max-width:180px;padding:0 4px}
.mt-sum{padding:8px 16px;color:var(--t2);border-bottom:1px solid var(--l)}.mt-sum b{color:var(--t);font-weight:600}
.mt-btn{border:1px solid var(--l2);background:var(--c);color:var(--t);border-radius:var(--r);padding:0 12px;min-height:32px;font:inherit;font-weight:500;cursor:pointer;white-space:nowrap}.mt-btn:hover{background:var(--s)}.mt-btn.p{background:var(--b);border-color:var(--b);color:#fff}.mt-btn.p:hover{background:var(--b2)}.mt-btn[disabled]{opacity:.4;cursor:default}
.mt-lnk{border:0;background:none;color:var(--b2);font:inherit;font-weight:500;padding:4px 0;cursor:pointer}
.mt-seg{display:inline-flex;border:1px solid var(--l2);border-radius:var(--r);overflow:hidden}.mt-seg button{border:0;border-right:1px solid var(--l);background:none;color:var(--t);font:inherit;padding:0 10px;min-height:30px;cursor:pointer}.mt-seg button:last-child{border:0}.mt-seg button[aria-pressed=true]{background:var(--tint);color:var(--b2);font-weight:500}
.mt-tag,.mt-rec .mt-tag{display:inline-block;font-size:12px;font-weight:500;line-height:18px;padding:0 6px;border-radius:var(--r);background:#EEF0F3;color:#4B5159;white-space:nowrap}.mt-tag.go{background:#EDF4FF!important;color:#0757DA!important}.mt-tag.g{background:#E7F4EB!important;color:#166C33!important}.mt-tag.y{background:#FCF1E6!important;color:#8F3B06!important}.mt-tag.r{background:#FCEDEB!important;color:#B9261B!important}
.mt-num{text-align:right!important;font-variant-numeric:tabular-nums;white-space:nowrap}.mt-q{color:var(--q);font-size:12px}.mt-bad{color:var(--bad)!important}.mt-warn{color:var(--warn)!important}.mt-none{padding:20px 16px;color:var(--q)}
.mt-figs{display:grid;grid-template-columns:repeat(5,1fr);border-bottom:1px solid var(--l)}.mt-figs>*{padding:9px 16px;border:0;border-left:1px solid var(--l);background:none;text-align:left;font:inherit;color:var(--t)}.mt-figs>*:first-child{border-left:0}button.mt-fig{cursor:pointer;display:flex;flex-direction:column;justify-content:flex-start}button.mt-fig small{color:var(--b2)}button.mt-fig:hover{background:var(--s)}
.mt-figs small{display:block;font-size:12px;color:var(--q)}.mt-figs b{display:block;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}.mt-figs em{display:block;font-style:normal;font-size:12px;color:var(--q)}
.mt-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-bottom:1px solid var(--l)}.mt-two>section+section{border-left:1px solid var(--l)}.mt-two>section{padding-bottom:6px}
.mt-sh{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 12px;padding:10px 16px 4px}.mt-sh h3{font-size:14px;font-weight:600}
.mt-adv li{display:grid;grid-template-columns:18px 1fr auto;gap:2px 8px;align-items:center;padding:6px 16px;border-top:1px solid var(--l)}.mt-adv li:first-child{border:0}.mt-adv i{font-style:normal;color:var(--q)}.mt-adv b{font-weight:600}.mt-adv p span{display:block;color:var(--t2)}.mt-adv.say li{grid-template-columns:10px 1fr}.mt-adv.say i{width:7px;height:7px;border-radius:50%;background:var(--l2);align-self:start;margin-top:6px}.mt-adv.say i.b{background:var(--bad)}
.mt-more>summary{padding:6px 16px;cursor:pointer;color:var(--b2);font-weight:500}
.mt-tw{display:grid;grid-template-columns:minmax(0,1fr)}.mt-tw.on{grid-template-columns:minmax(0,1fr) 420px}
.mt-side{border-left:1px solid var(--l2);padding:10px 16px 20px;background:var(--c)}.mt-side>.mt-rec{position:sticky;top:12px}
.mt table{width:100%;border-collapse:collapse;font-size:13px}.mt th{text-align:left;font-size:12px;font-weight:500;color:var(--q);padding:6px 8px;border-bottom:1px solid var(--l2);white-space:nowrap;background:none;text-transform:none;letter-spacing:0}
.mt td{padding:6px 8px;border-bottom:1px solid var(--l);height:34px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--t)}.mt th:first-child,.mt td:first-child{padding-left:16px}.mt th:last-child,.mt td:last-child{padding-right:16px}.mt td.w{max-width:0;width:22%}.mt td.nx{color:var(--t2)}
.mt tr.row{cursor:pointer}.mt tr.row:hover{background:var(--s)}.mt tr.sel,.mt tr.sel:hover{background:var(--tint)}.mt td .nm{border:0;background:none;padding:0;font:inherit;font-weight:600;color:var(--t);cursor:pointer;text-align:left}.mt-tw.on .h{display:none}.mt .pho{display:none}
.mt-rec{color:#1C1E21;font:13px/1.4 Inter,-apple-system,system-ui,sans-serif}.mt-rec .top{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}.mt-rec .top h3{font-size:18px;font-weight:600;line-height:1.25;color:#1C1E21}.mt-rec .say{margin-top:4px}.mt-rec .qt{color:#666D77;font-size:12px;margin-top:2px}
.mt-rec .strip{background:#EDF4FF;border-radius:4px;padding:9px 12px;margin:10px 0 4px;display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:space-between}.mt-rec .strip b{display:block;font-size:14px;font-weight:600}.mt-rec .strip span{color:#4B5159;font-size:12px}.mt-rec .acts{display:flex;flex-wrap:wrap;gap:6px}
.mt-rec h4{margin:12px 0 2px;font-size:13px;font-weight:600;color:#666D77}.mt-rec .ln{display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid #E4E7EC}.mt-rec .ln span:last-child{text-align:right;font-variant-numeric:tabular-nums}
.page-panel .mt-rec{--l:#E4E7EC;--l2:#CDD3DC;--c:#fff;--s:#F5F7F9;--t:#1C1E21;--b:#0866FF;--b2:#0757DA;--r:4px;background:#fff;padding:12px;margin:-4px;border-radius:4px}.page-panel .mt-rec .mt-btn{min-height:44px}
.mt-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;background:var(--in)}.mt-dot.o{background:var(--out)}.mt-dot.a{background:none;border:1.5px solid var(--q)}.mt-dot.n{background:#98A2B3}
.mt-key{display:inline-flex;flex-wrap:wrap;gap:2px 12px;color:var(--q);font-size:12px}
.mt-cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}.mt-cal .d{font-size:12px;color:var(--q);padding:5px 8px;border-bottom:1px solid var(--l2)}
.mt-cal button,.mt-cal .x{border:0;border-right:1px solid var(--l);border-bottom:1px solid var(--l);background:none;color:var(--t);text-align:left;padding:5px 8px;min-height:84px;display:flex;flex-direction:column;gap:1px;font:inherit;font-size:12px;line-height:1.35}.mt-cal>:nth-child(7n){border-right:0}.mt-cal .x{background:var(--s)}
.mt-cal button{cursor:pointer}.mt-cal button:hover{background:var(--s)}.mt-cal button[aria-pressed=true]{box-shadow:inset 0 0 0 2px var(--b)}.mt-cal .short{background:#FCEDEB}.mt-cal .low{background:#FDF8F2}.mt-cal .past{color:var(--q);cursor:default}
.mt-cal b{font-weight:600}.mt-cal button>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}.mt-cal .e{margin-top:auto;font-variant-numeric:tabular-nums;color:var(--q)}.mt-cal .short .e{color:var(--bad);font-weight:600}.mt-cal .m{display:none}
.mt svg{display:block;width:100%;overflow:visible}.mt svg text{font-size:11px;fill:var(--q)}.mt svg text.k{fill:var(--t);font-weight:600}.mt svg .halo{stroke:var(--c);stroke-width:3px;paint-order:stroke}.mt-ch{padding:6px 16px 10px}
.mt-bar{height:8px;background:#EEF0F3;border-radius:2px;display:flex;gap:2px;overflow:hidden}.mt-bar i{display:block;background:#0866FF;border-radius:0 2px 2px 0}.mt-bar i.w{background:#9dc8f7}.mt-bar i.o{background:#B9261B}
.mt-ft{display:flex;flex-wrap:wrap;gap:4px 16px;padding:8px 16px}.mt-ft .sop-panel{flex:1 1 100%;margin:0!important;border:0!important;background:none!important;padding:0!important}
.mt-pad{padding:4px 16px 12px}.mt-fold{border-top:1px solid var(--l)}.mt-fold>summary{padding:8px 16px;cursor:pointer;display:flex;justify-content:space-between;gap:12px;font-weight:600}.mt-fold>summary span{font-weight:400;color:var(--q)}
.mt-tip{position:fixed;z-index:var(--z-toast);background:#1C1E21;color:#fff;padding:5px 8px;border-radius:4px;font:12px/1.4 Inter,system-ui,sans-serif;pointer-events:none;max-width:240px}
.mt :focus-visible,.mt-rec :focus-visible{outline:2px solid #0866FF;outline-offset:1px}
.mt.nar .mt-two{grid-template-columns:minmax(0,1fr)}.mt.nar .mt-two>section+section{border-left:0;border-top:1px solid var(--l)}
.mt.ph .mt-hdr,.mt.ph .mt-sum,.mt.ph .mt-sh{padding-inline:12px}.mt.ph .mt-rt{margin:0;width:100%}.mt.ph .mt-find{flex:1 1 120px;width:auto;font-size:16px}.mt.ph .mt-sel{font-size:16px;flex:1 1 120px;max-width:none}.mt.ph .mt-btn,.mt.ph .mt-find,.mt.ph .mt-sel,.mt.ph .mt-nav button,.mt.ph .mt-seg button{min-height:44px}
.mt.ph .mt-figs{grid-template-columns:1fr 1fr}.mt.ph .mt-figs>*{border-left:0;border-top:1px solid var(--l);padding:8px 12px}.mt.ph .mt-figs>*:first-child{grid-column:1/-1;border-top:0}.mt.ph .mt-figs>*:nth-child(odd):not(:first-child){border-left:1px solid var(--l)}.mt.ph .mt-adv li{padding-inline:12px}
.mt.ph thead{display:none}.mt.ph .t tbody{display:block}.mt.ph .t tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1px 10px;padding:8px 12px;border-bottom:1px solid var(--l);min-height:52px;align-items:center}.mt.ph .t td{border:0;padding:0!important;height:auto;max-width:none;width:auto}.mt.ph .t td.h{display:none}.mt.ph .t td.pho{display:block}.mt.ph .t .c1{grid-area:1/1}.mt.ph .t .c2{grid-area:1/2;text-align:right}.mt.ph .t .nx{grid-area:2/1}.mt.ph .t .amt{grid-area:2/2}
.mt.ph .mt-cal button,.mt.ph .mt-cal .x{min-height:56px;padding:4px 3px;font-size:11px}.mt.ph .mt-cal .d{padding:4px 3px}.mt.ph .mt-cal button>span:not(.e){display:none}.mt.ph .mt-cal button>.m{display:flex!important;gap:2px}.mt.ph .mt-cal .m .mt-dot{margin:0;width:6px;height:6px}.mt.ph .mt-cal .mt-tag{display:none}`;

  const T = () => window.MoneyToday, M = () => window.MoneyPlan, UI = () => window.MoneyPlanUI;
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const short = (n) => { const a = Math.abs(n); return (n < 0 ? '-' : '') + (a >= 1e6 ? (a / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : a >= 1000 ? Math.round(a / 1000) + 'k' : String(Math.round(a))); };
  // what is open stays open when a save draws the page again
  let view = 'list', calMonth = '', calDay = '', budMonth = '', span = '12', sel = ''; const filter = {}, find = {};

  // ── saving ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const nameNow = () => UI().kit().who().updatedByName;
  // the document behind a row; a job that has none yet gets one, for its balance as it is
  const docOf = (r) => (r.source === 'job' ? { projectId: r.projectId, client: r.client, label: 'Balance', amount: r.open, dueDate: r.dueDate, expectedDate: '', certainty: 'confirmed', plan: 'maybe', notIncome: false, notes: '' } : {});
  // x = { askedOn, promised, askNext, certainty, note }. A promised day puts the client in the plan on that day; without one the client stays out of it. Either way there is a next day to ask.
  async function askMoney(r, x) {
    const Y = M().ymd, today = window.bizDate(), on = Y(x.askedOn), promised = Y(x.promised);
    if (!on || on > today) throw new Error('Pick the day you asked. It cannot be in the future.');
    if (promised && promised < today) throw new Error('The day they promised has already passed.');
    const next = Y(x.askNext) || (promised > on ? promised : promised && M().addDays(on, 1));
    if (!next) throw new Error('Pick the day they will pay, or the day to ask again.');
    if (next <= on) throw new Error('The day to ask again has to be after the day you asked.');
    const doc = { ...docOf(r), askedOn: on, askNext: next, askNote: String(x.note || '').trim(), askedByName: nameNow() };
    if (promised) { doc.expectedDate = promised; doc.plan = 'count'; doc.certainty = x.certainty === 'confirmed' ? 'confirmed' : 'estimate'; }
    return UI().savePromise('receivables', r.source === 'job' ? null : r, doc);
  }
  async function moveWeek(r) {
    if (!r.when) throw new Error('It has no date to move.');
    const today = window.bizDate(), to = M().addDays(r.when < today ? today : r.when, 7), bill = r.payee !== undefined;
    await UI().savePromise(bill ? 'payables' : 'receivables', r.source === 'job' ? null : r, bill ? { payDate: to } : { ...docOf(r), expectedDate: to });
    return to;
  }
  async function saveSettings(x) {
    const k = UI().kit(), n = (v, what, max) => { v = String(v == null ? '' : v).trim(); if (v === '') return null; const a = Number(v); if (!isFinite(a) || a < 0 || (max && a > max)) throw new Error(`Check the ${what}.`); return M().r2(a); };
    await k.getDb().collection('finance_config').doc('money_plan').set({ floor: n(x.floor, 'cash to keep'), salesTarget: n(x.salesTarget, 'sales target'), profitGoal: n(x.profitGoal, 'profit goal', 100), ...k.who() }, { merge: true });
  }
  async function saveHistory(h) {
    const k = UI().kit(), d = k.getDb(), b = d.batch();
    if (!k.isOwner()) throw new Error('Only the President can load the bank history.');
    b.set(d.collection('finance_config').doc('money_history'), { through: h.through, months: h.months, ...k.who() });
    b.set(d.collection('owner_history').doc('bank'), { through: h.through, months: h.own, ...k.who() });
    await b.commit();
    if (window.logAudit) window.logAudit('update', 'bank_history', h.through, { months: Object.keys(h.months).length });      // the audit list is read by managers too: no figure in it
  }
  function historyHtml(h, D) {
    const k = UI().kit(), ks = [...new Set([...Object.keys(h.months), ...Object.keys(h.own)])].sort(), g = (o, m, f) => (o[m] && o[m][f]) || 0;
    return k.card(`Bank history up to ${k.day(h.through)}`, ks.map((m) => k.line(k.esc(k.monthName(m)), k.esc(`sales won ${k.peso(g(h.months, m, 'sales'))} · only you: in ${k.peso(g(h.own, m, 'in'))}, out ${k.peso(g(h.own, m, 'out'))}`), 'in ' + k.peso(g(h.months, m, 'in')), 'out ' + k.peso(g(h.months, m, 'out')))).join('')) + (D.history ? k.note('This replaces the bank history that is there now.') : '');
  }
  window.MoneyTodayUI = { draw, askMoney, moveWeek, saveSettings, saveHistory, historyHtml };

  // ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────────
  // ctx = { tab, redo, go(tab), asFinance }. One header, one table, one panel for a record: the same on every screen (layout A, owner, 2026-12-31).
  function draw(c, D, ctx) {
    const k = UI().kit(), { esc, peso, day } = k, C = T(), S = C.settings(D.config), today = D.today, r2 = M().r2, dd = (d) => day(d, true).replace(' ', ', ');
    if (!document.getElementById('mt-css')) { const st = document.createElement('style'); st.id = 'mt-css'; st.textContent = CSS; document.head.appendChild(st); }
    const base = { cash: D.cash.total, receivables: D.r.open, payables: D.p.open, today }, plan = C.dayPlan(base), sure = C.surePlan(base), asks = C.followUps(D.r.open, today);
    const budget = (m) => { const doc = D.budgets.find((b) => b.id === m), B = M().budgetVsActual({ month: m, budget: doc, ledgerRows: D.ledger, payables: D.p.rows, disbursements: D.disbursements, today, kindOf: window.ledgerKind }); return { month: m, doc, set: !!(doc && (doc.lines || []).length), lines: B.lines, totals: B.totals }; };
    const thisM = today.slice(0, 7), lastM = M().addMonths(thisM + '-01', -1).slice(0, 7), nextM = M().addMonths(thisM + '-01', 1).slice(0, 7), jobs = D.costs && C.jobProfit(D.costs, S.profitGoal, today), tab = ctx.tab;
    const root = document.createElement('div'); root.className = 'mt';
    const byId = {}; D.r.rows.forEach((r) => { byId['r:' + r.id] = r; }); D.p.rows.forEach((r) => { byId['p:' + r.id] = r; });
    const tag = (t) => `<span class="mt-tag ${t[1] || ''}">${esc(t[0])}</span>`, days = (n) => `${n} day${n === 1 ? '' : 's'}`, own = (r) => (r.private ? 'Only you' : ''), join = (...a) => a.filter(Boolean).join(' · ');
    const btn = (act, text, p, id) => `<button type="button" class="mt-btn${p ? ' p' : ''}" data-act="${act}" ${id ? `data-id="${esc(id)}"` : ''}>${text}</button>`, lnk = (act, text, id) => `<button type="button" class="mt-lnk" data-act="${act}" ${id ? `data-id="${esc(id)}"` : ''}>${text}</button>`;
    const seg = (name, on, items) => `<span class="mt-seg" role="group">${items.map(([v, t]) => `<button type="button" data-${name}="${esc(v)}" aria-pressed="${v === on}">${esc(t)}</button>`).join('')}</span>`;
    const pick = (opts, on) => `<select class="mt-sel" aria-label="Show">${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === on ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;

    // ── what a client or a bill is right now: its chip, its place in the list and the next step ───────────────────
    const askDue = (r) => r.askNext && r.askNext <= today;
    const clientState = (r) => (r.open <= 0 ? [5, 'Collected', '', ''] : askDue(r) ? [0, 'Ask today', 'go', 'Ask for the money'] : !r.counted && r.daysLate ? [1, 'Late', 'r', r.askNext ? 'Ask on ' + day(r.askNext) : 'Get a date'] : !r.counted && (r.dateLapsed || !r.when) ? [2, 'Needs a date', 'y', r.askNext ? 'Ask on ' + day(r.askNext) : 'Get a date'] : r.counted ? [3, 'Expected', 'g', r.askNext && r.askNext < r.when ? 'Ask on ' + day(r.askNext) : 'Comes in ' + day(r.when)] : [4, 'Not counted', '', 'Get a sure date']);
    const billState = (r) => (r.closed ? [6, 'Closed', '', ''] : r.open <= 0 ? [6, 'Paid', 'g', ''] : r.daysLate ? [0, 'Past due', 'r', r.when && r.plan === 'must' ? 'Pay ' + (r.when < today ? 'today' : 'on ' + day(r.when)) : 'Set a day to pay'] : r.plan === 'must' && !r.when ? [1, 'No date', 'y', 'Set a day to pay'] : r.plan === 'aside' ? [4, 'Kept aside', '', 'Pay when it’s due'] : r.plan === 'wait' ? [5, 'Can wait', '', 'Pay when there’s room'] : r.when <= M().addDays(today, 7) ? [2, 'Pay this week', 'go', 'Pay ' + (r.when <= today ? 'today' : 'on ' + day(r.when))] : [3, 'Planned', '', 'Pay on ' + day(r.when)]);

    // ── the panel ────────────────────────────────────────────────────────────────────────────────────────────────
    const ln = (a, b, bad) => `<div class="ln"><span>${esc(a)}</span><span class="${bad ? 'mt-bad' : ''}">${esc(b)}</span></div>`, part = (t, rows) => { const h = rows.filter(Boolean).join(''); return h ? `<h4>${esc(t)}</h4>${h}` : ''; };
    const strip = (title, sub, acts) => `<div class="strip"><div><b>${esc(title)}</b><span>${esc(sub)}</span></div><div class="acts">${acts}</div></div>`;
    function clientRec(r) {
      const st = clientState(r), id = 'r:' + r.id, job = r.projectId && !r.jobMissing, without = r.counted ? C.dayPlan({ ...base, skip: r.id }).low : null, d = r.counted && plan.days.find((x) => x.date === r.when);
      return `<div class="mt-rec" data-rec="${esc(id)}"><div class="top"><h3>${esc(r.client || '(no name)')}</h3>${tag(st.slice(1))}</div>
        <p class="say">Owes ${peso(r.open)}${r.label ? ' for ' + esc(r.label) : ''}${r.daysLate ? `, ${days(r.daysLate)} late` : ''}. ${r.open <= 0 ? '' : r.counted ? 'It’s in the plan.' : 'It isn’t in the plan yet.'}</p>
        <p class="qt">${esc(join(r.jobNo, r.dueDate ? 'due ' + day(r.dueDate) : 'no due date', k.SURE[r.certainty][0].toLowerCase(), own(r), r.notIncome && !r.private ? 'our own money coming back' : '', r.jobMissing ? 'its job is gone from the system' : ''))}</p>
        ${r.open > 0 ? strip(st[3], r.askedOn ? `Last asked ${day(r.askedOn)}${r.askedByName ? ' by ' + r.askedByName : ''}` : 'Nobody has written down asking yet', btn(job ? 'job' : 'got', job ? 'Record Payment' : 'Money received', 1, id) + btn('ask', 'Follow up', 0, id)) : ''}
        ${part('In the plan', [r.open > 0 && ln('Expected on', r.when ? dd(r.when) + (r.dateLapsed ? ', that day has passed' : '') : 'No date'), d && ln('Cash left that day', peso(d.end), d.end < 0), without && ln('Without it, the lowest day is', `${peso(without.amount)} on ${day(without.date)}`, without.amount < 0)])}
        ${part('Follow-up', [r.askNext && ln('Ask again on', dd(r.askNext), r.askNext < today), r.askNote && ln('They said', r.askNote)])}
        ${part('Received', [...r.receipts.map((e) => ln(day(e.date), peso(e.debitCash))), !r.receipts.length && r.collected > 0 && ln('Already collected', `${peso(r.collected)} of ${peso(r.amount)}`)])}
        ${r.notes ? part('Notes', [`<p class="ln">${esc(r.notes)}</p>`]) : ''}
        <div class="acts" style="margin-top:10px;gap:4px 16px">${r.open > 0 && r.when ? lnk('move', 'Move 1 week', id) : ''}${lnk('edit', r.source === 'job' ? 'Set a date' : 'Edit or delete', id)}</div></div>`;
    }
    function billRec(r) {
      const st = billState(r), id = 'p:' + r.id, on = r.open > 0 && r.plan === 'must' && r.when ? (r.when < today ? today : r.when) : '', d = on && plan.days.find((x) => x.date === on), bl = r.budgetLine && budget(on ? on.slice(0, 7) : thisM).lines.find((l) => l.name.toLowerCase() === r.budgetLine.toLowerCase());
      const others = D.p.open.filter((x) => x.payee === r.payee && x.id !== r.id && !!x.private === !!r.private);
      return `<div class="mt-rec" data-rec="${esc(id)}"><div class="top"><h3>${esc(r.payee || '(no name)')}</h3>${tag(st.slice(1))}</div>
        <p class="say">${r.open > 0 ? peso(r.open) + (r.paid ? ` left of ${peso(r.amount)}` : '') : peso(r.paid || r.amount)}${r.label ? ' for ' + esc(r.label) : ''}${r.dueDate ? ', due ' + esc(day(r.dueDate)) : ''}${r.daysLate ? `, ${days(r.daysLate)} past due` : ''}.</p>
        <p class="qt">${esc(join(r.budgetLine, { materials: 'materials', labor: 'labor', expense: r.account || 'expense', settle: 'not an expense' }[r.kind], k.SURE[r.certainty][0].toLowerCase(), k.PTAG[r.plan][0].toLowerCase(), own(r), r.closed ? r.closedNote : ''))}</p>
        ${r.open > 0 ? strip(st[3], d ? `Leaves ${peso(d.end)} that day` : r.plan === 'must' ? 'Not in the plan until it has a day' : r.plan === 'aside' ? 'Its money is already taken out of the plan' : 'Not in the plan', btn('pay', 'Pay', 1, id) + (r.when ? btn('move', 'Move 1 week', 0, id) : btn('edit', 'Set a day', 0, id))) : ''}
        ${bl ? part('Budget', [ln(`${bl.name}, ${k.monthName(on ? on.slice(0, 7) : thisM)}`, bl.left < 0 ? peso(-bl.left) + ' over' : peso(bl.left) + ' left', bl.left < 0)]) : ''}
        ${part('Paid so far', r.payments.map((e) => ln(join(day(e.date), e.bankAccountName, e.reference), peso(e.creditCash))))}
        ${part('Other bills from them', others.slice(0, 6).map((x) => ln(join(x.label, x.when ? day(x.when) : 'no date'), peso(x.open), x.daysLate)))}
        ${r.notes ? part('Notes', [`<p class="ln">${esc(r.notes)}</p>`]) : ''}
        <div class="acts" style="margin-top:10px;gap:4px 16px">${lnk('edit', r.open > 0 ? 'Edit, close or delete' : 'Open', id)}</div></div>`;
    }
    let recs = {};                                   // rows that are not a client or a bill: a budget line, a job, a month
    const recOf = (id) => (recs[id] ? recs[id]() : byId[id] ? (id[0] === 'r' ? clientRec : billRec)(byId[id]) : '');

    // ── the table: cols = [title, class, cell]; a row carries _id, the panel it opens ────────────────────────────
    const table = (cols, rows, none, foot) => `<div class="mt-tw"><div class="mt-tb">${rows.length ? `<table class="t"><thead><tr>${cols.map((x) => `<th class="${x[1]}">${x[0]}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr class="row" data-row="${esc(r._id)}">${cols.map((x, i) => { const v = x[2](r); return `<td class="${x[1]}${i ? '' : ' c1'}">${i ? v : `<button type="button" class="nm" data-row="${esc(r._id)}">${v}</button>`}</td>`; }).join('')}</tr>`).join('')}</tbody></table>` : `<p class="mt-none">${esc(none)}</p>`}${foot || ''}</div></div>`;
    const header = (rt) => `<div class="mt-hdr"><h2>Money</h2><div class="mt-nav">${[['Money Plan', 'Plan'], ['Monthly Budget', 'Budget'], ['Money Reports', 'Reports']].map(([t, n]) => `<button type="button" data-go="${t}" ${t === tab ? 'aria-current="page"' : ''}>${n}</button>`).join('')}</div><div class="mt-rt">${rt}</div></div>`;
    const search = () => `<input class="mt-find" type="search" placeholder="Search" aria-label="Search" value="${esc(find[tab] || '')}"/>`;
    const hit = (r) => { const q = (find[tab] || '').trim().toLowerCase(); return !q || [r.client, r.payee, r.label, r.jobNo, r.budgetLine, r.name, r.project].some((x) => String(x || '').toLowerCase().includes(q)); };
    const staffNote = D.owner || k.isOwner() ? '' : '<p class="mt-sum">This plan leaves out the owner’s own money, so ask the President before you count on what is left here.</p>';
    const ahead = (a, b) => (a.when || '9999').localeCompare(b.when || '9999');

    // ── Plan ─────────────────────────────────────────────────────────────────────────────────────────────────────
    const adv = tab === 'Money Plan' ? C.advice({ ...base, plan, asks, accounts: D.cash.accounts, lastEntry: D.cash.lastEntry, lastEntryAge: D.cash.lastEntryAge, checks: D.r.checks, budgets: [budget(lastM), budget(thisM)].filter((b) => b.set || b.month === thisM), jobs: jobs || [], floor: S.floor, goal: S.profitGoal }) : [];
    const ACT = { receivable: 'Open', ask: 'Follow up', payable: 'Open', count: 'Check', budget: 'Open', receivables: 'Open' };
    const advice = () => { const li = adv.map((a, i) => `<li><i>${i + 1}.</i><p><b>${esc(a.title)}</b><span>${esc(a.detail)}</span></p>${ACT[a.act] ? `<button type="button" class="mt-btn" data-adv="${i}">${ACT[a.act]}</button>` : ''}</li>`); return li.length ? `<ol class="mt-adv">${li.slice(0, 5).join('')}</ol>${li.length > 5 ? `<details class="mt-more"><summary>Show ${li.length - 5} more</summary><ol class="mt-adv">${li.slice(5).join('')}</ol></details>` : ''}` : '<p class="mt-none">Nothing needs you today.</p>'; };
    const planSum = () => {
      const crew = C.crewPay({ ...base, plan }), low = plan.low;
      return `<p class="mt-sum"><b>${adv.length ? `${adv.length} thing${adv.length === 1 ? '' : 's'} to do.</b>` : 'Nothing needs you today.</b>'} ${crew ? `Crew pay on ${esc(day(crew.date))} ${crew.short ? `is <span class="mt-bad">${peso(crew.short)} short</span>` : crew.needs ? `is covered only if ${esc(crew.needs.client)} pays ${peso(crew.needs.open)} first` : 'is covered'}. ` : ''}${low.amount < 0 ? `The plan runs ${peso(-low.amount)} short by ${esc(day(low.date))}.` : 'Every planned bill for the next 8 weeks is covered.'}</p>`;
    };
    const figs = () => {
      const safe = C.safeToSpend(plan, S.floor), pay = C.out(plan, 30), t = D.r.totals, est = sure.low.amount < plan.low.amount, f = (l, v, sub, bad, sbad, go) => `<${go ? `button type="button" data-go="${go}"` : 'div'} class="mt-fig"><small>${l}</small><b class="${bad ? 'mt-bad' : ''}">${v}</b><em class="${sbad ? 'mt-bad' : ''}">${sub}</em></${go ? 'button' : 'div'}>`;
      return `<div class="mt-figs">${f('Cash today', peso(D.cash.total), plan.aside ? peso(plan.aside) + ' of it kept aside' : esc(D.cash.accounts.map((a) => a.name + ' ' + short(a.cash)).join(', ')) || 'no account yet')}${f('Safe to spend', peso(safe), `keeps ${peso(S.floor)} all 8 weeks`)}${f('Lowest day', peso(plan.low.amount), esc(day(plan.low.date)) + (est ? `, or ${peso(sure.low.amount)} on confirmed money only` : ''), plan.low.amount < 0)}${f('To collect', peso(t.owed), t.late ? peso(t.late) + ' late' : 'none late', false, t.late, 'Receivables')}${f('To pay', peso(D.p.totals.owed), `${peso(pay.total)} in 30 days`, false, false, 'Payables')}</div>`;
    };
    const planRows = () => {
      const f = filter[tab] || 'near', lim = f === 'near' ? 14 : 999, L = [], seen = {};
      const push = (o) => { if (hit(o)) L.push(o); };
      if (f !== 'out') D.r.open.forEach((r) => { const s2 = clientState(r); if (s2[0] < 3) { seen['r:' + r.id] = 1; push({ _id: 'r:' + r.id, r, client: r.client, label: r.label, jobNo: r.jobNo, st: s2, order: -10 + s2[0], date: r.when || '', dir: 'in', amt: r.open }); } });
      if (f !== 'in') D.p.open.forEach((r) => { const s2 = billState(r); if (s2[0] === 1 || (s2[0] === 0 && !(r.plan === 'must' && r.when))) push({ _id: 'p:' + r.id, r, payee: r.payee, label: r.label, st: s2, order: -5, date: r.when || '', dir: 'out', amt: r.open }); });
      if (f !== 'act') plan.days.slice(0, lim + 1).forEach((d) => {
        const l = d.items.filter((e) => (f === 'in' || f === 'out' ? e.dir === f : true)).filter((e) => !seen[(e.dir === 'in' ? 'r:' : 'p:') + e.id]);
        l.forEach((e, i) => { const id = (e.dir === 'in' ? 'r:' : 'p:') + e.id, r = byId[id]; push({ _id: id, r, client: e.name, label: r.label, jobNo: r.jobNo, st: (e.dir === 'in' ? clientState : billState)(r), order: 0, date: d.date, dir: e.dir, amt: e.amount, left: i === l.length - 1 ? d.end : null }); });
      });
      return L.sort((a, b) => a.order - b.order || (a.order < 0 ? b.amt - a.amt : 0));
    };
    const drawList = () => table([['Name', '', (o) => esc(o.r.client || o.r.payee || '(no name)')], ['Status', 'c2', (o) => tag(o.st.slice(1))], ['For', 'h w', (o) => esc(join(own(o.r), o.r.jobNo, o.r.label))], ['Day', 'h', (o) => (o.date ? esc(dd(o.date)) : '<span class="mt-q">No date</span>')], ['Next step', 'nx', (o) => esc(o.st[3])], ['Amount', 'mt-num amt', (o) => (o.dir === 'in' ? '+' : '-') + peso(o.amt)], ['Cash left', 'mt-num h', (o) => (o.left == null ? '' : `<span class="${o.left < 0 ? 'mt-bad' : o.left < S.floor ? 'mt-warn' : ''}">${peso(o.left)}</span>`)]], planRows(), 'Nothing here.');
    const calendar = () => {
      const ms = C.months(plan); if (!ms.includes(calMonth)) calMonth = ms.length > 1 && +today.slice(8) > 24 ? ms[1] : ms[0];
      const cells = C.month(calMonth, plan, asks, today, S.floor), at = ms.indexOf(calMonth), known = cells.filter((x) => x && x.known);
      if (!known.some((x) => x.date === calDay)) calDay = (known.find((x) => x.items.length || x.asks.length) || known[0] || { date: '' }).date;
      const s2 = cells.find((x) => x && x.date === calDay), nav = (n, t) => `<button type="button" class="mt-btn" data-mon="${ms[at + n] || ''}" ${ms[at + n] ? '' : 'disabled'}>${t}</button>`;
      const cell = (x) => { if (!x) return '<div class="x"></div>'; const l = [...x.items.map((e) => [e.dir === 'out' ? ' o' : '', `${e.name} ${short(e.amount)}`]), ...x.asks.map((a) => [' a', 'Ask ' + a.row.client])];
        return `<button type="button" data-day="${x.date}" ${x.known ? '' : 'disabled'} class="${x.known ? x.state : 'past'}" aria-pressed="${x.date === calDay}" aria-label="${esc(day(x.date))}${x.known ? ', ' + esc(peso(x.end)) + ' left' : ''}"><b>${+x.date.slice(8)}${x.today ? ' <span class="mt-tag go">Today</span>' : ''}</b>${l.slice(0, 2).map((e) => `<span><i class="mt-dot${e[0]}"></i>${esc(e[1])}</span>`).join('')}${l.length > 2 ? `<span class="mt-q">${l.length - 2} more</span>` : ''}<span class="m">${l.slice(0, 4).map((e) => `<i class="mt-dot${e[0]}"></i>`).join('')}</span>${x.known ? `<span class="e">${short(x.end)}</span>` : ''}</button>`; };
      const rows = s2 ? [...s2.items.map((e) => { const id = (e.dir === 'in' ? 'r:' : 'p:') + e.id; return { _id: id, r: byId[id], what: (e.dir === 'in' ? '+' : '-') + peso(e.amount), dot: e.dir === 'in' ? '' : ' o' }; }), ...s2.asks.map((a) => ({ _id: 'r:' + a.row.id, r: a.row, what: 'Ask', dot: ' a' }))] : [];
      return `<div class="mt-sh"><h3>${esc(k.monthName(calMonth))}</h3><span class="mt-key"><span><i class="mt-dot"></i>Money in</span><span><i class="mt-dot o"></i>Money out</span><span><i class="mt-dot a"></i>Follow up</span><span>Bottom figure: cash left</span></span><span>${nav(-1, 'Back')} ${nav(1, 'Next')}</span></div><div class="mt-cal">${DOW.map((w) => `<div class="d">${w}</div>`).join('')}${cells.map(cell).join('')}</div>
        ${s2 ? `<div class="mt-sh"><h3>${esc(dd(s2.date))}</h3><span class="${s2.end < 0 ? 'mt-bad' : ''}">${peso(s2.end)} left</span></div>` : ''}${table([['Name', '', (o) => `<i class="mt-dot${o.dot}"></i>` + esc(o.r.client || o.r.payee)], ['For', 'h w', (o) => esc(join(own(o.r), o.r.jobNo, o.r.label))], ['Next step', 'nx', (o) => esc((o.r.payee !== undefined ? billState : clientState)(o.r)[3])], ['Amount', 'mt-num amt', (o) => o.what]], rows, 'Nothing on this day.')}`;
    };
    const drawPlan = () => {
      const out = k.outsideHtml(D), f = filter[tab] || 'near', un = r2(D.f.maybeTotal + D.f.waitTotal);
      const acc = D.cash.accounts.map((a) => `<li style="grid-template-columns:1fr auto auto"><p><b>${esc(a.name)}</b><span>${a.counted === null ? 'Never checked. This is what the books say.' : `Checked ${esc(day(a.countedOn))}: ${peso(a.counted)}`}</span></p><b class="mt-num">${peso(a.cash)}</b><button type="button" class="mt-btn" data-count="${esc(a.id)}">Check</button></li>`).join('');
      return `${header(btn('add-r', 'Add money owed') + btn('add-p', 'Add a bill', 1))}${planSum()}${staffNote}${figs()}
        <div class="mt-two"><section><div class="mt-sh"><h3>Do these first</h3></div>${advice()}</section><section><div class="mt-sh"><h3>Cash, next 8 weeks</h3><span class="mt-key"><span><i class="mt-dot"></i>The plan</span><span><i class="mt-dot n"></i>Confirmed money only</span></span></div><div class="mt-ch"><svg data-c="cash" height="220" role="img" aria-label="Cash at the end of each day for 8 weeks"></svg></div></section></div>
        <div class="mt-hdr"><h3>Schedule</h3>${seg('view', view, [['list', 'List'], ['cal', 'Calendar'], ['weeks', '8 weeks']])}<div class="mt-rt">${view === 'list' ? search() + pick([['near', 'Next 14 days'], ['act', 'Needs action'], ['in', 'Money in'], ['out', 'Money out'], ['all', 'All 8 weeks']], f) : ''}</div></div>
        ${view === 'cal' ? calendar() : view === 'weeks' ? `<div class="mt-pad" style="padding-top:8px">${k.weeksHtml(D)}</div>` : drawList()}
        <details class="mt-fold" ${D.cash.accounts.some((a) => a.counted === null) ? 'open' : ''}><summary>Bank and cash box<span>checked every Monday, ${peso(D.cash.total)}</span></summary>${acc ? `<ul class="mt-adv">${acc}</ul>` : '<p class="mt-none">Add them under Money In/Out, Bank Accounts.</p>'}</details>
        ${out ? `<details class="mt-fold"><summary>Not counted in the plan<span>${un ? peso(un) : ''}</span></summary><div class="mt-pad">${out}</div></details>` : ''}
        <div class="mt-ft mt-fold">${window.sopPanel('The weekly money routine', [
          'Every day, the accountant records each payment: money in through Record Payment on the job (or Money received), money out through Pay on the bill.',
          'Every Monday morning, the accountant opens the bank app and the cash box, presses Check on each one, and types what is really there. A difference means a payment was not recorded: find it that day.',
          'Whoever calls a client presses Follow up and writes the day they promised, or the day to ask again. A late client counts in the plan only once there is a date.',
          'New supplier bills go in the day they arrive.',
          'On the last working day of the month, the President and the accountant set next month’s budget.'])}${lnk('load', 'Load a list')}${D.owner ? lnk('set', 'Settings') + lnk('fin', 'See what Finance staff see') : ''}</div>`;
    };

    // ── To collect ───────────────────────────────────────────────────────────────────────────────────────────────
    const back = `<button type="button" class="mt-lnk" data-go="Money Plan">Back to the plan</button>`;
    const csv = { Receivables: [['client', 'Client'], ['jobNo', 'Job'], ['label', 'For'], ['amount', 'Amount'], ['open', 'Left'], ['dueDate', 'Due'], ['when', 'Expected'], ['daysLate', 'Days late'], ['askedOn', 'Last asked'], ['askNext', 'Ask again']], Payables: [['payee', 'Pay to'], ['label', 'For'], ['amount', 'Amount'], ['paid', 'Paid'], ['open', 'Left'], ['dueDate', 'Due'], ['when', 'Pay on'], ['daysLate', 'Days late'], ['budgetLine', 'Budget line']] };
    const rowsR = () => { const f = filter[tab] || 'open', w = (r) => ({ late: r.daysLate > 0, date: [1, 2].includes(clientState(r)[0]) && !r.counted, in: r.counted, done: r.open <= 0 && r.amount > 0 }[f]); return D.r.rows.filter((r) => (f === 'done' ? w(r) : r.open > 0 && (f === 'open' || w(r))) && hit(r)).map((r) => Object.assign(r, { _id: 'r:' + r.id, _st: clientState(r) })).sort((a, b) => a._st[0] - b._st[0] || ahead(a, b) || b.open - a.open); };
    const drawR = () => {
      const t = D.r.totals, ag = D.r.aging, ages = M().AGE_BUCKETS.filter((b) => /^d/.test(b[0]) && ag[b[0]]).map((b) => `${peso(ag[b[0]])} ${b[1].toLowerCase()}`);
      return `${header(search() + pick([['open', 'All open'], ['late', 'Late'], ['date', 'Needs a date'], ['in', 'Counted in the plan'], ['done', 'Collected']], filter[tab] || 'open') + btn('add-r', 'Add money owed', 1))}
        <p class="mt-sum">${back} &nbsp; <b>Clients owe ${peso(t.owed)}.</b> ${peso(t.counted)} has a date you can count on${ages.length ? `, and <span class="mt-bad">${esc(ages.join(', '))}</span>` : ''}.</p>
        ${D.r.checks.length ? `<details class="mt-fold" style="border-top:0;border-bottom:1px solid var(--l)"><summary>${D.r.checks.length} job${D.r.checks.length > 1 ? 's show' : ' shows'} ${peso(t.toCheck)} more in the system than on your list<span>usually a payment that was not recorded</span></summary><ul class="mt-adv">${D.r.checks.map((x) => `<li style="grid-template-columns:1fr auto"><p><b>${esc(x.client)} ${esc(x.jobNo)}</b><span>System ${peso(x.system)}, your list ${peso(x.list)}: ${peso(x.extra)} apart</span></p><button type="button" class="mt-btn" data-job="${esc(x.projectId)}">Record Payment</button></li>`).join('')}</ul></details>` : ''}
        ${table([['Client', '', (r) => esc(r.client || '(no name)')], ['Status', 'c2', (r) => tag(r._st.slice(1))], ['For', 'h w', (r) => esc(join(own(r), r.jobNo, r.label))], ['Due', 'h', (r) => (r.dueDate ? `<span class="${r.daysLate ? 'mt-bad' : ''}">${esc(day(r.dueDate))}${r.daysLate ? `, ${days(r.daysLate)} late` : ''}</span>` : '')], ['Expected', 'h', (r) => esc(day(r.expectedDate))], ['Last asked', 'h', (r) => esc(day(r.askedOn))], ['Next step', 'nx', (r) => esc(r._st[3])], ['Amount', 'mt-num amt', (r) => peso(r.open || r.amount)]], rowsR(), (filter[tab] || 'open') === 'open' && !find[tab] ? 'Nobody owes us. Jobs with a balance show up here by themselves.' : 'Nothing here.')}<div class="mt-ft">${lnk('csv', 'Download the list')}</div>`;
    };
    // ── Bills ────────────────────────────────────────────────────────────────────────────────────────────────────
    const rowsP = () => { const f = filter[tab] || 'open', lim = M().addDays(today, 30), w = (r) => ({ late: r.daysLate > 0, month: r.when && r.when <= lim && r.plan === 'must', wait: r.plan === 'wait' }[f]); return D.p.rows.filter((r) => (f === 'done' ? r.open <= 0 : r.open > 0 && (f === 'open' || w(r))) && hit(r)).map((r) => Object.assign(r, { _id: 'p:' + r.id, _st: billState(r) })).sort((a, b) => (f === 'done' ? (b.lastPaid || '').localeCompare(a.lastPaid || '') : (a._st[0] < 2 ? a._st[0] : 2) - (b._st[0] < 2 ? b._st[0] : 2) || ahead(a, b)) || b.open - a.open); };
    const drawP = () => {
      const t = D.p.totals, top = D.p.payees[0];
      return `${header(search() + pick([['open', 'All open'], ['late', 'Past due'], ['month', 'Next 30 days'], ['wait', 'Can wait'], ['done', 'Paid and closed']], filter[tab] || 'open') + btn('add-p', 'Add a bill', 1))}
        <p class="mt-sum">${back} &nbsp; <b>We owe ${peso(t.owed)}.</b> ${peso(t.must)} must be paid, ${peso(t.aside)} is kept aside and ${peso(t.wait)} can wait${t.late ? `. <span class="mt-bad">${peso(t.late)} is past due</span>` : ''}.${top && D.p.payees.length > 2 ? ` The most is owed to ${esc(top.payee)}, ${peso(top.open)}.` : ''}</p>
        ${table([['Pay to', '', (r) => esc(r.payee || '(no name)')], ['Status', 'c2', (r) => tag(r._st.slice(1))], ['For', 'h w', (r) => esc(join(own(r), r.label))], ['Due', 'h', (r) => (r.dueDate ? `<span class="${r.daysLate ? 'mt-bad' : ''}">${esc(day(r.dueDate))}</span>` : '')], ['Pay on', 'h', (r) => esc(day(r.payDate))], ['Budget line', 'h', (r) => esc(r.budgetLine)], ['Next step', 'nx', (r) => esc(r._st[3] || (r.lastPaid ? 'Last paid ' + day(r.lastPaid) : r.closedNote))], ['Amount', 'mt-num amt', (r) => peso(r.open || r.paid || r.amount)]], rowsP(), (filter[tab] || 'open') === 'open' && !find[tab] ? 'No open bills. Add each supplier bill, rent and loan the day it arrives.' : 'Nothing here.')}<div class="mt-ft">${lnk('csv', 'Download the list')}</div>`;
    };
    // ── Budget ───────────────────────────────────────────────────────────────────────────────────────────────────
    const barOf = (l) => { const m = Math.max(l.budget, l.spent + l.toPay, 1), over = Math.max(0, l.spent + l.toPay - l.budget), sp = Math.min(l.spent, l.budget), tp = Math.max(0, Math.min(l.toPay, l.budget - sp)); return `<div class="mt-bar" aria-hidden="true"><i style="width:${sp / m * 100}%"></i>${tp ? `<i class="w" style="width:${tp / m * 100}%"></i>` : ''}${over ? `<i class="o" style="width:${over / m * 100}%"></i>` : ''}</div>`; };
    const lineState = (l) => (!l.id && !l.budget ? [1, 'No budget', 'y'] : l.over ? [0, 'Over', 'r'] : l.budget && l.left <= l.budget * 0.1 ? [2, 'Almost used', 'y'] : [3, 'On track', 'g']);
    const drawB = () => {
      const all = [...new Set([...D.budgets.map((b) => b.id), lastM, thisM, nextM])].filter((m) => /^\d{4}-\d{2}$/.test(m)).sort().reverse().slice(0, 14);
      if (!all.includes(budMonth)) budMonth = budget(thisM).set || !budget(nextM).set ? thisM : nextM;
      const B = budget(budMonth), t = B.totals, before = D.budgets.filter((b) => b.id < budMonth).sort((a, b) => a.id.localeCompare(b.id)).pop();
      const rows = B.lines.map((l, i) => Object.assign(l, { _id: 'b:' + i, _st: lineState(l) })).filter(hit).sort((a, b) => a._st[0] - b._st[0] || a.left - b.left);
      rows.forEach((l) => { recs[l._id] = () => { const p = D.p.open.filter((x) => x.plan !== 'wait' && x.when && (x.when < today ? thisM : x.when.slice(0, 7)) === budMonth && (x.budgetLine || '').toLowerCase() === l.name.toLowerCase()); return `<div class="mt-rec" data-rec="${l._id}"><div class="top"><h3>${esc(l.name)}</h3>${tag(l._st.slice(1))}</div><p class="say">${l.over ? peso(-l.left) + ' over' : peso(l.left) + ' left'} of ${peso(l.budget)} for ${esc(k.monthName(budMonth))}.</p><p class="qt">${esc(join(own(l), l.categories.length ? 'also counts ' + l.categories.join(', ') : ''))}</p><div style="margin:10px 0">${barOf(l)}</div>${part('Spent', [...l.items.slice().sort((a, b) => b.date.localeCompare(a.date)).map((x) => ln(join(day(x.date), x.text), peso(x.amount))), !l.items.length && '<p class="qt">Nothing yet.</p>'])}${part('Still to pay', p.map((x) => ln(join(day(x.when), x.payee, x.label), peso(x.open))))}</div>`; }; });
      return `${header(search() + pick(all.map((m) => [m, k.monthName(m)]), budMonth) + btn('bud', B.doc ? 'Edit the budget' : 'Set the budget', 1))}
        <p class="mt-sum">${B.set || B.lines.length ? `<b>${t.left < 0 ? peso(-t.left) + ' over' : peso(t.left) + ' left'} in ${esc(k.monthName(budMonth))}.</b> ${peso(t.spent)} spent and ${peso(t.toPay)} still to pay, of ${peso(t.budget)}.` : `<b>No budget for ${esc(k.monthName(budMonth))} yet.</b> Set what you plan to spend on each thing. What was spent comes from the books by itself.`}${!B.doc && before ? ' ' + lnk('budcopy', `Copy ${esc(k.monthName(before.id))}`) : ''}</p>
        ${table([['Line', '', (l) => esc(l.name)], ['Status', 'c2', (l) => tag(l._st.slice(1))], ['Used', 'h w', (l) => barOf(l)], ['Budget', 'mt-num h', (l) => peso(l.budget)], ['Spent', 'mt-num h', (l) => peso(l.spent)], ['Still to pay', 'mt-num h', (l) => peso(l.toPay)], ['', 'nx h', (l) => esc(own(l))], ['', 'nx pho', (l) => `${peso(l.spent)} spent of ${peso(l.budget)}`], ['Left', 'mt-num amt', (l) => `<span class="${l.over ? 'mt-bad' : ''}">${peso(l.left)}</span>`]], rows, 'No lines yet.')}`;
    };
    // ── Reports ──────────────────────────────────────────────────────────────────────────────────────────────────
    let io = [], sales = [];
    const mShort = (m) => k.monthName(m).slice(0, 3);
    const drawRep = () => {
      const n = span === 'year' ? +today.slice(5, 7) : +span, a = { ledgerRows: D.ledger, history: D.history, own: D.ownHistory, disbursements: D.disbursements, receipts: D.receipts, owner: D.owner, jobs: D.jobs, today, n };
      io = C.monthsInOut(a); sales = C.salesByMonth(a); const h = D.history, say = C.insights({ today, months: io, sales, target: S.salesTarget, jobs: jobs || [], goal: S.profitGoal, cash: D.cash.total });
      const ms = [...new Set([...io.map((m) => m.month), ...sales.map((m) => m.month)])].sort().reverse().map((m) => { const x = io.find((y) => y.month === m) || { in: 0, out: 0 }, s2 = sales.find((y) => y.month === m) || { sales: 0, jobs: 0 }, kept = r2(x.in - x.out); return { _id: 'm:' + m, month: m, in: x.in, out: x.out, kept, sales: s2.sales, st: m === thisM ? ['This month', 'go'] : kept < 0 ? ['Used up', 'r'] : ['Kept', 'g'] }; });
      const J = (jobs || []).map((j) => ({ ...j, _id: 'j:' + j.id, _st: { bad: [0, j.profit < 0 ? 'Loss' : 'Low', 'r'], low: [1, 'Under goal', 'y'], ok: [2, S.profitGoal ? 'On goal' : 'Profit', 'g'], part: [3, 'Costs not complete', ''], none: [4, 'No costs yet', ''] }[j.state] })).sort((x, y) => x._st[0] - y._st[0]);
      J.forEach((j) => { recs[j._id] = () => `<div class="mt-rec" data-rec="${esc(j._id)}"><div class="top"><h3>${esc(j.name)}</h3>${tag(j._st.slice(1))}</div><p class="say">${j.costed ? `${j.profit < 0 ? 'Lost' : 'Made'} ${peso(Math.abs(j.profit))}, ${j.pct}% of ${peso(j.revenue)}.` : `Priced at ${peso(j.revenue)}. No costs typed yet.`}</p><p class="qt">${esc(j.ref)}</p>${part('Costs', [...j.parts.map((p) => ln(p[0], `${peso(p[1])}, ${Math.round(p[1] / j.revenue * 100)}%`)), ln('Total', peso(j.cost))])}<p class="qt" style="margin-top:8px">${j.state === 'part' ? 'Materials or labor is still empty, so the profit looks better than it is. ' : ''}Costs are typed under Purchases &amp; Inventory, Job Costing.</p></div>`; });
      ms.forEach((m) => { recs[m._id] = () => { const j2 = D.jobs.filter((j) => { const f = (j.payments || []).filter((p) => p && Number(p.amount) > 0).map((p) => p.date).sort()[0]; return f && f.slice(0, 7) === m.month && j.stage !== 'cancelled'; }), b = budget(m.month); return `<div class="mt-rec" data-rec="${m._id}"><div class="top"><h3>${esc(k.monthName(m.month))}</h3>${tag(m.st)}</div><p class="say">${m.kept < 0 ? 'Used up' : 'Kept'} ${peso(Math.abs(m.kept))}: ${peso(m.in)} came in and ${peso(m.out)} went out.</p>${part('Sales won', [ln('Total', peso(m.sales)), S.salesTarget && ln(m.month === thisM ? 'To go to the target' : m.sales >= S.salesTarget ? 'Over the target' : 'Under the target', peso(Math.abs(r2(m.sales - S.salesTarget)))), ...j2.map((j) => ln(join(j.clientName || j.name, j.no), peso(j.contractAmount)))])}${part('Where the money went', b.lines.filter((l) => l.spent > 0).sort((x, y) => y.spent - x.spent).slice(0, 8).map((l) => ln(l.name, peso(l.spent), l.over)))}</div>`; }; });
      const chart = (title, right, key) => `<section><div class="mt-sh"><h3>${title}</h3><span class="mt-key">${right}</span></div><div class="mt-ch"><svg data-c="${key}" height="190" role="img" aria-label="${title}"></svg></div></section>`;
      return `${header(pick([['12', 'Last 12 months'], ['6', 'Last 6 months'], ['year', 'This year']], span))}
        <p class="mt-sum">${h ? `Up to ${esc(day(h.through))} from the bank’s own records, then from the books.${D.owner ? ' Your own items and loans are in your totals and in nobody else’s.' : ' The owner’s own items, loans and transfers to people are left out, so more may seem kept than really was.'}` : 'From the payments recorded in the books.'} A sale counts in the month of the job’s first payment.</p>
        ${say.length ? `<div class="mt-sh"><h3>What the numbers say</h3></div><ul class="mt-adv say" style="padding-bottom:6px;border-bottom:1px solid var(--l)">${say.map((x) => `<li><i class="${x.bad ? 'b' : ''}"></i><p><b>${esc(x.title)}</b><span>${esc(x.detail)}</span></p></li>`).join('')}</ul>` : ''}
        ${io.length || sales.length ? `<div class="mt-two">${chart('Money in and out by month', '<span><i class="mt-dot"></i>In</span><span><i class="mt-dot o"></i>Out</span>', 'io')}${chart('Sales won by month', S.salesTarget ? `target ${peso(S.salesTarget)} a month` : 'no target set', 'sales')}</div>` : ''}
        <div class="mt-sh"><h3>By month</h3></div>${table([['Month', '', (m) => esc(k.monthName(m.month))], ['Status', 'c2', (m) => tag(m.st)], ['', 'nx pho', (m) => `${short(m.in)} in, ${short(m.out)} out, ${short(m.sales)} sales`], ['In', 'mt-num h', (m) => peso(m.in)], ['Out', 'mt-num h', (m) => peso(m.out)], ['Sales won', 'mt-num h', (m) => peso(m.sales)], ...(S.salesTarget ? [['Against target', 'mt-num h', (m) => (m.month === thisM ? `<span class="mt-q">${m.sales >= S.salesTarget ? 'reached' : peso(r2(S.salesTarget - m.sales)) + ' to go'}</span>` : `<span class="${m.sales < S.salesTarget ? 'mt-bad' : ''}">${peso(r2(m.sales - S.salesTarget))}</span>`)]] : []), ['Kept', 'mt-num amt', (m) => `<span class="${m.kept < 0 ? 'mt-bad' : ''}">${peso(m.kept)}</span>`]], ms, 'No payment recorded yet.')}
        ${jobs === null ? '' : `<div class="mt-sh" style="padding-top:16px"><h3>Job profit</h3><span class="mt-q">${S.profitGoal ? `goal ${S.profitGoal}%` : ''}</span></div>${table([['Job', '', (j) => esc(j.name)], ['Status', 'c2', (j) => tag(j._st.slice(1))], ['', 'nx pho', (j) => (j.costed ? `${peso(j.profit)} of ${peso(j.revenue)}` : peso(j.revenue))], ['Price', 'mt-num h', (j) => peso(j.revenue)], ['Materials', 'mt-num h', (j) => peso(j.parts[0][1])], ['Labor', 'mt-num h', (j) => peso(j.parts[1][1])], ['Other', 'mt-num h', (j) => peso(j.parts[2][1])], ['Profit', 'mt-num h', (j) => (j.costed ? peso(j.profit) : '')], ['%', 'mt-num amt', (j) => (j.costed ? `<span class="${j.state === 'bad' ? 'mt-bad' : ''}">${j.pct}%</span>` : '')]], J, 'Type what each job cost under Purchases & Inventory, Job Costing, and its profit shows here.')}`}
        ${D.owner ? `<div class="mt-ft">${lnk('set', 'Settings')}${lnk('load', 'Load the bank history')}</div>` : ''}`;
    };
    const paint = () => { recs = {}; root.innerHTML = ({ Receivables: drawR, Payables: drawP, 'Monthly Budget': drawB, 'Money Reports': drawRep }[tab] || drawPlan)(); size(); if (sel) openRec(sel, true); charts(); };

    // ── the panel opens beside the table, or over the screen on a phone ──────────────────────────────────────────
    const narrow = () => root.clientWidth < 900;
    function size() { const w = root.clientWidth; root.classList.toggle('nar', w < 900); root.classList.toggle('ph', w < 640); }
    function shut() { sel = ''; root.querySelectorAll('.mt-side').forEach((x) => x.remove()); root.querySelectorAll('.mt-tw.on').forEach((x) => x.classList.remove('on')); root.querySelectorAll('tr.sel').forEach((x) => x.classList.remove('sel')); }
    // quiet = the page was drawn again: put the panel back, never open one over the screen
    function openRec(id, quiet) {
      const html = recOf(id); if (!html) { sel = ''; return false; }
      const tr = [...root.querySelectorAll('tr.row')].find((x) => x.dataset.row === id);
      if (narrow() || !tr) { if (quiet) { sel = ''; return false; } const p = window.openPage(id[0] === 'p' ? 'Bill' : id[0] === 'r' ? 'Money owed' : 'Details', html, ''); p.classList.add('mt-page'); p.addEventListener('click', press); return true; }
      shut(); sel = id; const tw = tr.closest('.mt-tw'); tw.classList.add('on'); tr.classList.add('sel');
      const side = document.createElement('aside'); side.className = 'mt-side'; side.innerHTML = `<div class="mt-rec" style="font:inherit"><button type="button" class="mt-lnk" data-act="shut">Close</button>${html}</div>`; tw.appendChild(side);
      if (!quiet) { const b = side.getBoundingClientRect(); if (b.top < 0 || b.top > innerHeight - 200) tw.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
      return true;
    }
    // a form opens in place of the record's page on a phone, so Back never lands on an old copy of it
    function leave(then) {
      const top = (window._pageStack || []).slice(-1)[0]; if (!top || !top.classList.contains('mt-page')) return then();
      window.closeModal(); let n = 0; const t = setInterval(() => { if (!(window._pageStack || []).includes(top) || ++n > 40) { clearInterval(t); then(); } }, 25);
    }

    // ── forms ────────────────────────────────────────────────────────────────────────────────────────────────────
    function askForm(r) {
      const f = k.form(`Follow up with ${r.client}`, `<p style="font-size:13px;color:var(--text-muted);margin:0 0 10px">${esc(peso(r.open))}${r.label ? ', ' + esc(r.label) : ''}. ${r.askedOn ? 'Last asked on ' + esc(day(r.askedOn)) + '.' : ''}</p>
        ${k.group('Asked on', k.input('mk-on', 'date', today))}
        <div class="form-row">${k.group('They’ll pay on', k.input('mk-pay', 'date', ''), 'Leave it blank if they gave no day. The plan counts the money on this day.')}${k.group('How sure', k.select('mk-sure', '<option value="estimate">Estimate</option><option value="confirmed">Confirmed</option>'))}</div>
        ${k.group('Ask again on', k.input('mk-next', 'date', M().addDays(today, 3)), 'It shows on your schedule that day.')}
        ${k.group('What they said', k.input('mk-note', 'text', r.askNote || ''))}`, 'Save', async ($) => {
        await askMoney(r, { askedOn: k.val($, 'mk-on'), promised: k.val($, 'mk-pay'), askNext: k.val($, 'mk-next'), certainty: k.val($, 'mk-sure'), note: k.val($, 'mk-note') }); window.closeModal(); k.ok('Saved.'); ctx.redo();
      });
      let touched = false; f.$('mk-next').addEventListener('input', () => { touched = true; });
      f.$('mk-pay').addEventListener('input', () => { const v = M().ymd(f.$('mk-pay').value); if (!touched && v) f.$('mk-next').value = v > today ? v : M().addDays(today, 1); });      // the day it should arrive is the day to look again
    }
    function settingsForm() {
      const v = (n) => (n == null ? '' : n);
      k.form('Finance settings', `${k.group('Cash to always keep (₱)', k.money('ms-floor', S.floor), 'Safe to spend leaves this much in the bank.')}${k.group('Sales target for a month (₱)', k.money('ms-target', v(S.salesTarget)))}${k.group('Profit goal for a job (%)', k.input('ms-goal', 'number', v(S.profitGoal), 'min="0" max="100" step="1" inputmode="numeric"'))}`, 'Save', async ($) => {
        await saveSettings({ floor: k.val($, 'ms-floor'), salesTarget: k.val($, 'ms-target'), profitGoal: k.val($, 'ms-goal') }); window.closeModal(); k.ok('Saved.'); ctx.redo();
      });
    }
    const countAcc = (id) => { const a = D.cash.accounts.find((x) => x.id === id); if (a) k.countForm(a, ctx.redo); };
    const budgetForm = (copy) => { const doc = D.budgets.find((b) => b.id === budMonth), before = D.budgets.filter((b) => b.id < budMonth).sort((a, b) => a.id.localeCompare(b.id)).pop(); k.budgetForm(budMonth, copy ? before.lines || [] : (doc && doc.lines) || [], D, ctx.redo); };
    function act(what, id, b) {
      const r = byId[id], bill = id && id[0] === 'p';
      const plain = { shut, 'add-r': () => k.receivableForm(null, D, ctx.redo), 'add-p': () => k.payableForm(null, D, ctx.redo), load: () => k.loadForm(D, ctx.redo), set: settingsForm, fin: ctx.asFinance, bud: () => budgetForm(false), budcopy: () => budgetForm(true), csv: () => window.exportCSV(tab === 'Payables' ? 'bills' : 'money-to-collect', tab === 'Payables' ? rowsP() : rowsR(), csv[tab].map(([key, label]) => ({ key, label }))) }[what];
      if (plain) return plain(); if (!r) return;
      const go = { pay: () => k.paymentForm('out', r, ctx.redo), got: () => k.paymentForm('in', r, ctx.redo), job: () => k.jobPayment(r.projectId, ctx.redo), ask: () => askForm(r), edit: () => (bill ? k.payableForm(r, D, ctx.redo) : k.receivableForm(r, D, ctx.redo)) }[what];
      if (go) return leave(go);
      if (what === 'move') return window.busy(b, async () => { try { const to = await moveWeek(r); k.ok(`Moved to ${day(to, true)}.`); leave(ctx.redo); } catch (e) { k.toast(k.why(e), 'error'); } });
    }
    function press(e) {
      const b = e.target.closest('button'), tr = e.target.closest('tr.row');
      if (!b) { if (tr) { if (tr.dataset.row === sel) shut(); else openRec(tr.dataset.row); } return; }
      const s = b.dataset;
      if (s.act) return void act(s.act, s.id, b);
      if (s.row) return void (s.row === sel ? shut() : openRec(s.row));
      if (s.view) { view = s.view; shut(); return paint(); }
      if (s.mon) { calMonth = s.mon; calDay = ''; shut(); return paint(); }
      if (s.day) { calDay = s.day; shut(); return paint(); }
      if (s.count) return countAcc(s.count);
      if (s.job) return window.busy(b, () => k.jobPayment(s.job, ctx.redo));
      if (s.go) { sel = ''; return ctx.go(s.go); }
      if (s.adv) {
        const a = adv[+s.adv];
        if (a.act === 'count') return countAcc(a.id);
        if (a.act === 'ask') return act('ask', 'r:' + a.id, b);
        if (a.act === 'receivable') return openRec('r:' + a.id);
        if (a.act === 'payable') return openRec('p:' + a.id);
        if (a.act === 'receivables') return ctx.go('Receivables');
        if (a.act === 'budget') { budMonth = a.id; return ctx.go('Monthly Budget'); }
      }
    }
    root.addEventListener('click', press);
    root.addEventListener('change', (e) => { if (!e.target.matches('.mt-sel')) return; const v = e.target.value; if (tab === 'Monthly Budget') budMonth = v; else if (tab === 'Money Reports') span = v; else filter[tab] = v; shut(); paint(); });
    root.addEventListener('input', (e) => { if (!e.target.matches('.mt-find')) return; find[tab] = e.target.value; const at = e.target.selectionStart; shut(); paint(); const q = root.querySelector('.mt-find'); q.focus(); try { q.setSelectionRange(at, at); } catch (_) {} });

    // ── charts: plain SVG, drawn to the width there is ───────────────────────────────────────────────────────────
    document.querySelectorAll('.mt-tip').forEach((x) => x.remove());
    const tip = document.createElement('div'); tip.className = 'mt-tip'; tip.hidden = true; document.body.appendChild(tip);
    const say = (e, text) => { tip.textContent = ''; text.split('\n').forEach((l) => { const x = document.createElement('div'); x.textContent = l; tip.append(x); }); tip.hidden = false; tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, e.clientX + 12)) + 'px'; tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 10) + 'px'; };
    root.addEventListener('pointerover', (e) => { const t = e.target.closest('[data-t]'); if (t) say(e, t.dataset.t); else if (!e.target.closest('svg[data-c="cash"]')) tip.hidden = true; });
    root.addEventListener('pointerleave', () => { tip.hidden = true; });
    const step = (range, n) => { const p = Math.pow(10, Math.floor(Math.log10(range / n || 1))); return [1, 2, 2.5, 5, 10].map((x) => x * p).find((x) => range / x <= n) || p * 10; };
    function cashChart(svg) {
      const W = svg.clientWidth, H = +svg.getAttribute('height'), l = 44, r = 10, t = 14, b = 22, R = plan.days, n = R.length - 1, all = [...R, ...sure.days].map((d) => d.end).concat(0, S.floor, plan.start), mx = Math.max(...all), mn = Math.min(...all), pad = (mx - mn || 1) * .04, X = (i) => l + (W - l - r) * i / n, Y = (v) => t + (H - t - b) * (mx - v) / (mx - mn + pad), st = step(mx - mn || 1, 5);
      let h = ''; for (let v = Math.ceil(mn / st) * st; v <= mx; v += st) h += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(${v ? '--l' : '--q'})"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
      if (mn < 0) h += `<rect x="${l}" y="${Y(0)}" width="${W - l - r}" height="${Math.max(0, H - b - Y(0))}" fill="var(--bad)" opacity=".05"/>`;
      if (S.floor) h += `<line x1="${l}" x2="${W - r}" y1="${Y(S.floor)}" y2="${Y(S.floor)}" stroke="var(--warn)" opacity=".5"/>`;
      for (let i = 3; i <= n - 2; i += W < 480 ? 14 : 7) h += `<text x="${X(i)}" y="${H - 4}" text-anchor="middle">${esc(day(R[i].date))}</text>`;
      const path = (L) => L.map((d, i) => (i ? `H${X(i).toFixed(1)}V${Y(d.end).toFixed(1)}` : `M${X(0)} ${Y(d.end).toFixed(1)}`)).join('');
      h += `<path d="${path(sure.days)}" fill="none" stroke="#98A2B3" stroke-width="1.5" stroke-linejoin="round"/><path d="${path(R)}" fill="none" stroke="var(--in)" stroke-width="2" stroke-linejoin="round"/>`;
      const i = R.findIndex((d) => d.date === plan.low.date), e = X(i) > W * .45; h += `<circle cx="${X(i)}" cy="${Y(plan.low.amount)}" r="4.5" fill="var(${plan.low.amount < 0 ? '--bad' : '--in'})" stroke="var(--c)" stroke-width="2"/><text class="k halo" x="${X(i) + (e ? -10 : 10)}" y="${Math.max(t + 8, Math.min(...R.filter((_, j) => Math.abs(X(j) - X(i)) < 125 && (e ? j <= i : j >= i)).map((d2) => Y(d2.end))) - 7)}" text-anchor="${e ? 'end' : 'start'}">Lowest ${esc(peso(plan.low.amount))}</text><line class="x" y1="${t}" y2="${H - b}" stroke="var(--q)" visibility="hidden"/>`;
      svg.innerHTML = h; const x = svg.querySelector('.x');
      svg.onpointermove = (ev) => { const q = svg.getBoundingClientRect(), at = Math.max(0, Math.min(n, Math.round((ev.clientX - q.left - l) / (W - l - r) * n))), d = R[at]; x.setAttribute('x1', X(at)); x.setAttribute('x2', X(at)); x.setAttribute('visibility', 'visible'); say(ev, [`${dd(d.date)}: ${peso(d.end)}`, `Confirmed money only: ${peso(sure.days[at].end)}`, ...d.items.slice(0, 6).map((z) => `${z.name} ${z.dir === 'in' ? '+' : '-'}${peso(z.amount)}`)].join('\n')); };
      svg.onpointerleave = () => { x.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    }
    function bars(svg, kind) {
      const W = svg.clientWidth, H = +svg.getAttribute('height'), l = 44, t = 16, b = 22, L = (kind === 'io' ? io : sales).slice(W < 420 ? -6 : -12); if (!L.length) { svg.innerHTML = `<text x="0" y="20">Nothing recorded yet.</text>`; return; }
      const g = (W - l) / L.length, tg = kind === 'sales' ? S.salesTarget || 0 : 0, mx = Math.max(1, tg, ...L.flatMap((m) => (kind === 'io' ? [m.in, m.out] : [m.sales]))) * 1.06, Y = (v) => t + (H - t - b) * (1 - Math.max(0, v) / mx), bw = Math.max(3, Math.min(24, (g - 10) / (kind === 'io' ? 2 : 1))), st = step(mx, 4);
      let h = ''; for (let v = 0; v <= mx; v += st) h += `<line x1="${l}" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(${v ? '--l' : '--q'})"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${short(v)}</text>`;
      const B = (x, v, c2) => { const y = Y(v), q = Math.min(4, bw / 2, Y(0) - y); return v > 0 ? `<path d="M${x} ${Y(0)}V${y + q}q0-${q} ${q}-${q}H${x + bw - q}q${q} 0 ${q} ${q}V${Y(0)}z" fill="${c2}"/>` : ''; };
      if (tg) h += `<line x1="${l}" x2="${W}" y1="${Y(tg)}" y2="${Y(tg)}" stroke="var(--warn)"/>`;
      L.forEach((m, i) => {
        const c2 = l + g * i + g / 2, kept = r2(m.in - m.out);
        h += kind === 'io' ? B(c2 - bw - 1, m.in, 'var(--in)') + B(c2 + 1, m.out, 'var(--out)') : B(c2 - bw / 2, m.sales, !tg || m.sales >= tg ? 'var(--in)' : '#9dc8f7') + (g > 34 && m.sales ? `<text class="k halo" x="${c2}" y="${Y(m.sales) - 5}" text-anchor="middle">${short(m.sales)}</text>` : '');
        h += `<text x="${c2}" y="${H - 4}" text-anchor="middle">${mShort(m.month)}</text><rect x="${l + g * i}" y="0" width="${g}" height="${H}" fill="transparent" data-t="${esc(kind === 'io' ? `${k.monthName(m.month)}\nIn ${peso(m.in)}\nOut ${peso(m.out)}\n${kept < 0 ? 'Used up' : 'Kept'} ${peso(Math.abs(kept))}` : `${k.monthName(m.month)}\n${peso(m.sales)} won${tg ? `\n${peso(Math.abs(r2(m.sales - tg)))} ${m.sales >= tg ? 'above target' : m.month === thisM ? 'to go' : 'below target'}` : ''}`)}"/>`;
      });
      svg.innerHTML = h;
    }
    function charts() { tip.hidden = true; root.querySelectorAll('svg[data-c]').forEach((x) => { if (x.clientWidth < 120) return; if (x.dataset.c === 'cash') cashChart(x); else bars(x, x.dataset.c); }); }

    c.innerHTML = ''; c.appendChild(root); paint();
    if (typeof ResizeObserver === 'function') { let w = root.clientWidth; const ro = new ResizeObserver(() => { if (!root.isConnected) { ro.disconnect(); tip.remove(); return; } if (Math.abs(root.clientWidth - w) > 1) { const was = narrow(); w = root.clientWidth; size(); if (!was && narrow()) shut(); charts(); } }); ro.observe(root); }
  }
})();
