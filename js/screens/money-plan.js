/* ═══════════════════════════════════════════════════
   BARRO INDUSTRIES — Money Plan screens (MONEY-PLAN-SPEC-2026-12-29)
   js/screens/money-plan.js — LAZY: loaded through window.ensureScript by js/screens/finance.js (Finance › Money Plan). In sw.js PRECACHE (bare path).
   The rules are js/money-plan-core.js (window.MoneyPlan, pure and tested); this file reads, draws and saves. It adds up no money of its own.

   Finance › Money Plan   Money Plan · Receivables · Payables · Monthly Budget · Money Reports. One chip; the screens link to each other (owner, 2026-12-31: fewer tabs). They are drawn
                          by js/screens/money-today.js; this file reads the data, owns every form and does the saving.

   WHAT IT WRITES
     receivables/{id}, payables/{id}        the promises: who, how much, when
     monthly_budgets/{YYYY-MM}              the budget lines of a month
     finance_config/money_plan              { counts: { accountId: { amount, date } } } — the last time each account was counted; floor, salesTarget, profitGoal (money-today.js)
     finance_config/money_history           months from the bank's own records, the company's part. The owner's part is in owner_history, for the President alone (money-today.js)
     cash_receipt_journal, cash_disbursement_journal   a payment, exactly as those two screens write it, plus the id of the promise it pays (receivableId / payableId). It is
                                            mirrored to /ledger by the same postCRJToLedger / postCDJToLedger. There is no second ledger and no stored "paid so far".
     owner_receivables, owner_payables, owner_budgets   the same three for owner-only items: read and written by the President alone (firestore.rules). They count in his figures
                                            and in nobody else's. A payment on one says "Owner withdrawal" in the books, with no name and no reference.
   A job's payment is recorded with the job's own Record Payment (js/screens/production.js), never here.

   DOUBLE TAPS. A payment's id is bill-<payableId>-<n> (n = the last one + 1) and is created in a transaction that refuses an id that exists, so two taps, or two people with
   the same screen open, cannot record one payment twice.

   A read that fails is shown as a failure, never as ₱0.
   ═══════════════════════════════════════════════════ */
'use strict';
(function () {
  const str = (v) => (v == null ? '' : String(v));
  const esc = (s) => (typeof window.escHtml === 'function' ? window.escHtml(s) : str(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const M = () => window.MoneyPlan;
  const getDb = () => ((typeof db !== 'undefined' && db) ? db : null);
  const stamp = () => firebase.firestore.FieldValue.serverTimestamp();
  const me = () => (window.currentUser && window.currentUser.uid) || '';
  const myName = () => (window.userProfile && window.userProfile.displayName) || (window.currentUser && window.currentUser.email) || '';
  const todayYmd = () => window.bizDate();
  const toast = (m, t) => { try { window.Notifs.showToast(m, t || 'info'); } catch (_) {} };
  const ok = (m) => { try { window.Notifs.success(m); } catch (_) {} };
  const why = (e) => (e && e.code === 'permission-denied' ? 'Your account is not allowed to do this.' : (e && (e.message || e.code)) || 'Unknown error');
  const peso = (n) => { const v = Number(n) || 0; return (v < 0 ? '-' : '') + '₱' + Math.abs(v).toLocaleString('en-PH', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
  const icons = (el) => { if (window.lucide) window.lucide.createIcons({ nodes: [el] }); };
  const OWN = { receivables: 'owner_receivables', payables: 'owner_payables', monthly_budgets: 'owner_budgets' };
  const isOwner = () => typeof window.isRealPresident === 'function' && window.isRealPresident() === true;
  let asFinance = false;                             // the President looking at what Finance staff see: his own items are not even read
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function day(ymd, withDow) {                      // '2027-01-15' -> 'Jan 15' ('Fri Jan 15'); the year only when it is not this one
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(ymd)); if (!m) return '';
    const dow = withDow ? DOW[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()] + ' ' : '';
    const near = Math.abs(M().daysBetween(todayYmd(), ymd)) < 200;
    return dow + MON[+m[2] - 1] + ' ' + (+m[3]) + (near ? '' : ', ' + m[1]);
  }
  const monthName = (ym) => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4);

  const FIELD = 'padding:8px 12px;border:1.5px solid var(--border);border-radius:8px;width:100%;background:var(--surface);color:var(--text);min-height:44px;font-family:inherit;box-sizing:border-box';
  const HINT = 'font-size:12px;color:var(--text-muted);margin-top:4px;line-height:1.5';
  const TAP = 'min-height:44px';
  const SURE = { confirmed: ['Confirmed', 'badge-green'], estimate: ['Estimate', 'badge-blue'], unknown: ['Not sure', 'badge-orange'] };
  const RPLAN = { count: 'Count it on that day', maybe: 'Leave it out (may come in)' };
  const PPLAN = { must: 'Pay on that day', aside: 'Keep the money aside now', wait: 'Can wait (leave it out)' };
  const PTAG = { must: ['Must pay', 'badge-red'], aside: ['Kept aside', 'badge-purple'], wait: ['Can wait', 'badge-gray'] };
  const KIND = { materials: 'Materials for jobs', labor: 'Labor and crew pay', expense: 'Other expense (rent, permits, bills)', settle: 'Not an expense (loan, owner’s money, a bill already in the books)' };
  const badge = (t) => `<span class="badge ${t[1]}">${esc(t[0])}</span>`;
  const mineTag = (r) => (r.private ? ' ' + badge(['Only you', 'badge-gray']) : '');
  const opts = (map, sel) => Object.keys(map).map((k) => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(Array.isArray(map[k]) ? map[k][0] : map[k])}</option>`).join('');
  const group = (label, inner, hint) => `<div class="form-group"><label>${esc(label)}</label>${inner}${hint ? `<div style="${HINT}">${esc(hint)}</div>` : ''}</div>`;
  const input = (id, type, value, extra) => `<input id="${id}" type="${type}" value="${esc(value == null ? '' : value)}" ${extra || ''} style="${FIELD}"/>`;
  const select = (id, inner) => `<select id="${id}" style="${FIELD}">${inner}</select>`;
  const money = (id, v) => input(id, 'number', v, 'step="0.01" min="0" inputmode="decimal"');
  const card = (title, inner, right) => `<div class="card" style="margin-bottom:12px"><div class="card-header" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><h3>${esc(title)}</h3>${right || ''}</div><div class="card-body">${inner}</div></div>`;
  const note = (html, tone) => `<div class="mp-note" style="border:1px solid var(--${tone === 'danger' ? 'danger' : 'border'});border-radius:6px;background:var(--surface);padding:10px 12px;margin-bottom:8px;font-size:13px;line-height:1.5;color:var(--text)">${html}</div>`;
  const line = (name, sub, amount, extra) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--border);font-size:13px"><div style="min-width:0"><div style="font-weight:600;color:var(--text);overflow-wrap:anywhere">${name}</div>${sub ? `<div style="font-size:12px;color:var(--text-muted)">${sub}</div>` : ''}</div><div style="text-align:right;white-space:nowrap;font-weight:700;color:var(--text)">${amount}${extra ? `<div style="font-weight:400;font-size:12px;color:var(--text-muted)">${extra}</div>` : ''}</div></div>`;
  const empty = (title, hint) => `<div class="empty-state" style="padding:24px"><h4>${esc(title)}</h4><p>${esc(hint)}</p></div>`;

  // ── reading ────────────────────────────────────────────────────────────────────────────────────────────────────
  async function readAll() {
    const d = getDb(), list = (snap) => snap.docs.map((x) => ({ id: x.id, ...x.data() })), owner = isOwner() && !asFinance;
    const own = (c) => (owner ? d.collection(OWN[c]).get() : Promise.resolve({ docs: [] })), mark = (l) => l.map((x) => ({ ...x, private: true }));
    const [rcv, pay, crj, cdj, jobs, banks, led, cfg, bud, hist, costs, oRcv, oPay, oBud, oHist] = await Promise.all([
      d.collection('receivables').get(), d.collection('payables').get(),
      d.collection('cash_receipt_journal').where('receivableId', '>', '').get(), d.collection('cash_disbursement_journal').where('payableId', '>', '').get(),
      d.collection('job_projects').get(), d.collection('bank_accounts').get(), window.ledgerForPeriod('all'), d.collection('finance_config').doc('money_plan').get(), d.collection('monthly_budgets').get(),
      d.collection('finance_config').doc('money_history').get(), d.collection('job_costs').get().catch((e) => { if (e && e.code === 'permission-denied') return null; throw e; }),   // null = this account may not see job costs: the report says so by leaving them out
      own('receivables'), own('payables'), own('monthly_budgets'), owner ? d.collection('owner_history').doc('bank').get() : null
    ]);
    if (led._denied || led._error) throw (led._error || new Error('The ledger could not be read.'));    // ledgerForPeriod answers a failure with an empty list: never add that up
    const today = todayYmd(), D = { today, owner, config: (cfg.exists && cfg.data()) || {}, history: (hist.exists && hist.data()) || null, ownHistory: (oHist && oHist.exists && oHist.data()) || null, costs: costs && list(costs), counts: (cfg.exists && cfg.data().counts) || {}, ledger: led.docs.map((x) => x.data()), accounts: list(banks), jobs: jobs.docs.map((x) => window.Projects.normalize(x, 'job')), budgets: M().mergeBudgets(list(bud), list(oBud)), sharedMonths: bud.docs.map((x) => x.id), ownMonths: oBud.docs.map((x) => x.id), receipts: list(crj), disbursements: list(cdj), rawR: [...list(rcv), ...mark(list(oRcv))], rawP: [...list(pay), ...mark(list(oPay))] };
    D.r = M().receivableRows({ plans: D.rawR, jobs: D.jobs, receipts: D.receipts, today });
    D.p = M().payableRows({ items: D.rawP, disbursements: D.disbursements, today });
    D.cash = M().cashNow({ accounts: D.accounts, ledgerRows: D.ledger, counts: D.counts, today, compute: (a, b, c) => window.BankAccounts.computeBalances(a, b, c) });
    D.f = M().forecast({ cash: D.cash.total, receivables: D.r.open, payables: D.p.open, today, weeks: 8 });
    return D;
  }
  const refreshCaches = () => { if (typeof window.dbCacheInvalidate === 'function') ['ledger', 'projects-unified', 'job_projects'].forEach((k) => window.dbCacheInvalidate(k)); };

  // ── saving ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const who = () => ({ updatedAt: stamp(), updatedBy: me(), updatedByName: myName() });
  const made = () => ({ createdAt: stamp(), createdBy: me(), createdByName: myName(), ...who() });
  // was = the row being edited (none for a new one); mine = only the President may see it. A row that changes sides is written to the other collection under a new id and
  // removed from the first in one transaction. Never once a payment names it: the books would point at nothing.
  async function savePromise(kind, was, doc, mine) {
    const d = getDb(), from = was ? (was.private ? OWN[kind] : kind) : '', to = (mine === undefined ? !!(was && was.private) : mine) ? OWN[kind] : kind;
    let id = was ? was.id : '';
    if (from && from !== to) {
      const journal = kind === 'payables' ? ['cash_disbursement_journal', 'payableId'] : ['cash_receipt_journal', 'receivableId'];
      if (!(await d.collection(journal[0]).where(journal[1], '==', id).get()).empty) throw new Error('A payment was already recorded on it, so it has to stay where it is.');
      const old = d.collection(from).doc(id), ref = d.collection(to).doc();
      await d.runTransaction(async (tx) => {
        const s = await tx.get(old); if (!s.exists) throw new Error('This was just changed on another screen. Close this and look at the list again.');
        const keep = { ...s.data() }; delete keep.source;
        tx.set(ref, { ...keep, ...doc, ...who() }); tx.delete(old);
      });
      id = ref.id;
    } else if (id) await d.collection(to).doc(id).update({ ...doc, ...who() });
    else id = (await d.collection(to).add({ ...doc, status: 'open', ...made() })).id;
    // the audit list is read by managers too: an owner-only item is logged as "something changed" and no more
    if (window.logAudit) window.logAudit(was ? 'update' : 'create', to, id, to !== kind || from === OWN[kind] ? {} : doc.status ? { status: doc.status } : { amount: doc.amount });
    return id;
  }
  // the journal entry in a transaction that refuses an id already used, then the same ledger mirror the journal screens call
  async function record(collection, id, doc, post) {
    await window.assertPeriodOpen(doc.date);
    const ref = getDb().collection(collection).doc(id);
    await getDb().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (s.exists) throw new Error('This payment was just recorded. Close this and look at the list again.');
      tx.set(ref, { ...doc, addedBy: me(), addedByName: myName(), createdAt: stamp() });
    });
    try { await post(id, doc); } catch (e) { if (window.ledgerMirrorFailed) window.ledgerMirrorFailed(e, collection, id); else throw e; }
    refreshCaches();
    if (window.logAudit) window.logAudit('create', 'payment', id, { amount: doc.creditCash || doc.debitCash });
  }
  async function payBill(row, x) {
    const bad = M().amountProblem(x.amount, row.open); if (bad) throw new Error(bad);
    const acct = await window.BankAccounts.pick(x.bankId), doc = { ...M().paymentDoc(row, x), vatAmount: x.vat === 'inclusive' && row.kind !== 'labor' && row.kind !== 'settle' ? window.vatSplit(M().r2(x.amount), 'inclusive').vat : 0, vatTreatment: x.vat === 'inclusive' ? 'inclusive' : 'exempt', bankAccountId: acct.bankAccountId || null, bankAccountName: acct.bankAccountName || null };
    await record('cash_disbursement_journal', `bill-${row.id}-${row.nextSeq}`, doc, postCDJToLedger);
  }
  async function receiveMoney(row, x) {
    if (row.projectId) throw new Error('This belongs to a job. Use Record Payment.');
    const bad = M().amountProblem(x.amount, row.open); if (bad) throw new Error(bad);
    const acct = await window.BankAccounts.pick(x.bankId);
    await record('cash_receipt_journal', `rcv-${row.id}-${row.nextSeq}`, { ...M().receiptDoc(row, x), bankAccountId: acct.bankAccountId || null, bankAccountName: acct.bankAccountName || null }, postCRJToLedger);
  }
  async function countCash(accountId, amount, date) {
    const n = Number(amount);
    if (str(amount).trim() === '' || !isFinite(n)) throw new Error('Enter the amount you counted.');
    if (!M().ymd(date) || date > todayYmd()) throw new Error('Pick the day you counted it. It cannot be in the future.');
    await getDb().collection('finance_config').doc('money_plan').set({ counts: { [accountId]: { amount: M().r2(n), date, by: me(), byName: myName(), at: stamp() } } }, { merge: true });
  }
  // owner = the lines hold the President's own as well: each kind goes to its own document
  async function saveBudget(month, lines, owner) {
    const d = getDb(), part = M().splitLines(lines), b = d.batch();
    if (!owner && part.own.length) throw new Error('Only the President can save these lines.');
    b.set(d.collection('monthly_budgets').doc(month), { month, lines: part.shared, ...who() }, { merge: true });
    if (owner) b.set(d.collection(OWN.monthly_budgets).doc(month), { month, lines: part.own, ...who() }, { merge: true });
    await b.commit();
    if (window.logAudit) window.logAudit('update', 'monthly_budget', month, { lines: part.shared.length });
  }
  // the opening list: every row in one transaction, and a row that exists by then is left alone
  async function loadList(plan) {
    const d = getDb(), all = ['receivables', 'payables', 'budgets'].flatMap((k) => plan[k].map((r) => { const c = k === 'budgets' ? 'monthly_budgets' : k; return [r.private ? OWN[c] : c, r]; }));
    let n = 0, shared = 0;
    await d.runTransaction(async (tx) => {
      n = 0; shared = 0;
      const refs = all.map(([c, r]) => d.collection(c).doc(r.id)), snaps = [];
      for (const ref of refs) snaps.push(await tx.get(ref));
      all.forEach(([, r], i) => { if (!snaps[i].exists) { tx.set(refs[i], { ...r.doc, source: 'opening list', ...made() }); n++; if (!r.private) shared++; } });
    });
    if (window.logAudit) window.logAudit('create', 'opening_list', todayYmd(), { rows: shared });
    return n;
  }
  window.MoneyPlanUI = { readAll, savePromise, payBill, receiveMoney, countCash, saveBudget, loadList, asFinance: (on) => { asFinance = !!on; },
    kit: () => ({ esc, str, peso, day, monthName, todayYmd, isOwner, who, getDb, ok, toast, why, icons, FIELD, HINT, TAP, SURE, PTAG, form, val, amountOf, group, input, select, money, opts, line, card, note, empty, mineTag, weeksHtml, outsideHtml, receivableForm, payableForm, paymentForm, countForm, budgetForm, loadForm, jobPayment }) };

  // ── the shell ──────────────────────────────────────────────────────────────────────────────────────────────────
  window.renderMoneyPlan = async function (container, tab) {
    for (const f of ['js/money-plan-core.js', 'js/money-today-core.js', 'js/screens/money-today.js']) { try { await window.ensureScript(f); } catch (_) {} }     // in this order: each reads the one before
    if (!M() || !window.MoneyToday || !window.MoneyTodayUI) { container.innerHTML = empty('Money Plan did not load', 'Reload the app and try again.'); return; }
    const mine = (container._mpRun = (container._mpRun || 0) + 1);
    container.innerHTML = window.skeletonHtml ? window.skeletonHtml('rows') : 'Loading…';
    let D;
    try { D = await readAll(); }
    catch (e) {
      if (container._mpRun !== mine) return;
      container.innerHTML = note(`<strong>The figures could not be read.</strong> ${esc(why(e))} Nothing is shown rather than a wrong number.`, 'danger') + `<button class="btn-secondary mp-retry" style="${TAP}">Try again</button>`;
      container.querySelector('.mp-retry').addEventListener('click', () => window.renderMoneyPlan(container, tab));
      return;
    }
    if (container._mpRun !== mine || !container.isConnected) return;       // a newer render, or another page, took over
    const redo = () => { refreshCaches(); if (container.isConnected) window.renderMoneyPlan(container, tab); };
    window.MoneyTodayUI.draw(container, D, { tab, redo, go: (to) => { if (window.setSubroute) window.setSubroute(to); window.renderMoneyPlan(container, to); }, asFinance: () => { asFinance = true; redo(); } });
    if (isOwner() && asFinance) {
      container.insertAdjacentHTML('afterbegin', note(`<strong>This is what Finance staff see.</strong> Your own items are left out. <button class="btn-secondary btn-sm mp-mine" style="${TAP};margin-left:6px">Show me everything</button>`, 'primary'));
      container.querySelector('.mp-mine').addEventListener('click', () => { asFinance = false; redo(); });
    }
    icons(container);
  };

  // ── the weeks, and what is left out of them ────────────────────────────────────────────────────────────────────
  function weeksHtml(D) {
    const f = D.f;
    let last = f.weeks.length; while (last > 1 && !f.weeks[last - 1].items.length) last--;           // weeks at the end with nothing planned are one line, not five
    const quiet = f.weeks.slice(last), weeks = f.weeks.slice(0, last).map((w, i) => `<details class="mp-week" ${i < 1 && w.items.length ? 'open' : ''} style="border-bottom:1px solid var(--border)">
      <summary style="cursor:pointer;padding:6px 0;display:grid;grid-template-columns:minmax(92px,1.2fr) 1fr 1fr 1fr;gap:8px;font-size:13px;align-items:center;min-height:44px">
        <span style="font-weight:700;color:var(--text)">${esc(day(w.from))} to ${esc(w.from.slice(0, 7) === w.to.slice(0, 7) ? String(+w.to.slice(8)) : day(w.to))}</span>
        <span style="text-align:right;color:var(--text)">${w.in ? peso(w.in) : '–'}</span><span style="text-align:right;color:var(--text)">${w.out ? peso(w.out) : '–'}</span>
        <span style="text-align:right;font-weight:700;color:var(${w.end < 0 ? '--danger' : '--text'})">${peso(w.end)}${w.low < w.end ? `<span style="display:block;font-weight:400;font-size:11px;color:var(${w.low < 0 ? '--danger' : '--text-muted'})"><span style="white-space:nowrap">low ${peso(w.low)}</span> <span style="white-space:nowrap">${esc(day(w.lowDate))}</span></span>` : ''}</span>
      </summary>
      <div style="padding:0 0 10px">${w.items.length ? w.items.map((e) => line(`${e.dir === 'in' ? 'In' : 'Out'}: ${esc(e.name)}${mineTag(e)}`, esc([day(e.date, true) + (e.late ? ' (past its day)' : ''), e.label, SURE[e.certainty][0]].filter(Boolean).join(' · ')), (e.dir === 'in' ? '+' : '-') + peso(e.amount), 'leaves ' + peso(e.after))).join('') : `<p style="${HINT}">Nothing planned.</p>`}</div></details>`).join('') + (quiet.length ? `<div style="display:flex;justify-content:space-between;gap:8px;padding:10px 0;font-size:13px;color:var(--text-muted)"><span>${esc(day(quiet[0].from))} to ${esc(day(quiet[quiet.length - 1].to))}: nothing planned yet</span><strong style="color:var(--text)">${peso(f.end)}</strong></div>` : '');
    return `<div style="display:grid;grid-template-columns:minmax(92px,1.2fr) 1fr 1fr 1fr;gap:8px;font-size:11px;color:var(--text-muted);padding-bottom:6px;border-bottom:1px solid var(--border)"><span>Week</span><span style="text-align:right">Comes in</span><span style="text-align:right">Goes out</span><span style="text-align:right">Left</span></div>
        <div style="font-size:13px;padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;color:var(--text)"><span>Start${f.aside ? ', after money kept aside' : ''}</span><strong>${peso(f.start)}</strong></div>${weeks}`;
  }
  function outsideHtml(D) {
    const f = D.f;
    const outside = (title, rows, name) => rows.length ? `<details style="border-bottom:1px solid var(--border)"><summary style="cursor:pointer;min-height:44px;display:flex;align-items:center;justify-content:space-between;font-size:13px;gap:8px"><span style="font-weight:600;color:var(--text)">${esc(title)}</span><strong style="color:var(--text)">${peso(M().r2(rows.reduce((s, r) => s + r.open, 0)))}</strong></summary>${rows.map((r) => line(esc(r[name]) + mineTag(r), esc([r.label, r.when ? day(r.when) : 'no date'].filter(Boolean).join(' · ')), peso(r.open))).join('')}</details>` : '';
    return outside('May come in', f.left.maybe, 'client') + outside('Bills that can wait', f.left.wait, 'payee') + outside('Expected, needs a new date', f.left.lapsed, 'client') + outside('After these 8 weeks', f.left.later.map((r) => ({ ...r, nm: r.client || r.payee })), 'nm');
  }

  // the job's own Record Payment, on a fresh copy of the job: what it adds to is the balance as it is now, not as this list was drawn
  async function jobPayment(projectId, redo) {
    try {
      const s = await getDb().collection('job_projects').doc(projectId).get();
      if (!s.exists) { toast('That job is not in the system any more.', 'error'); return; }
      await openProjectBillingModal({ id: s.id, ...s.data() }, { onDone: redo });
    } catch (e) { toast('Could not open it: ' + why(e), 'error'); }
  }

  // ── forms ──────────────────────────────────────────────────────────────────────────────────────────────────────
  // every field is looked up inside the panel openPage returned: a closing panel stays in the page for a moment, and its fields must not be read
  function form(title, body, saveLabel, onSave, extraFoot) {
    const panel = window.openPage(title, body + '<div class="error-msg hidden mp-err" style="margin-top:8px"></div>', `<button class="btn-primary mp-save" style="${TAP}">${esc(saveLabel)}</button>${extraFoot || ''}<button class="btn-secondary mp-cancel" style="${TAP}">Cancel</button>`);
    const $ = (id) => panel.querySelector('#' + id), err = panel.querySelector('.mp-err');
    const fail = (m) => { err.textContent = m; err.classList.remove('hidden'); };
    panel.querySelector('.mp-cancel').addEventListener('click', () => window.closeModal());
    let saved = false;                                 // the panel takes a moment to leave: a second tap on it must do nothing
    panel.querySelector('.mp-save').addEventListener('click', (ev) => window.busy(ev.currentTarget, async () => {
      if (saved) return;
      err.classList.add('hidden');
      try { await onSave($, panel); saved = true; } catch (e) { fail(why(e)); }
    }));
    icons(panel);
    return { panel, $, fail };
  }
  const val = ($, id) => { const e = $(id); return e ? str(e.value).trim() : ''; };
  const need = (v, msg) => { if (!v) throw new Error(msg); return v; };
  const amountOf = ($, id, zeroOk) => { const n = Number(val($, id)); if (val($, id) === '' || !isFinite(n) || n < 0 || (!zeroOk && M().r2(n) === 0)) throw new Error('Enter an amount.'); return M().r2(n); };
  const removeBtn = '<button class="btn-danger mp-del" style="min-height:44px">Delete</button>';

  const mineBox = (D, on) => (D.owner ? `<label class="check-row check-row-top" style="font-size:13px;margin-bottom:12px"><input type="checkbox" id="mp-mine" ${on ? 'checked' : ''}/> <span>Only I can see this. Finance staff see neither it nor any total with it. A payment on it shows in the books as an owner’s withdrawal or deposit, without the name.</span></label>` : '');
  const isMine = ($, D) => !!(D.owner && $('mp-mine') && $('mp-mine').checked);

  function receivableForm(r, D, redo) {
    const isEdit = !!(r && r.source === 'plan'), x = r || {};
    const jobs = D.jobs.filter((j) => j.arBalance > 0 || j.id === x.projectId).sort((a, b) => str(a.clientName).localeCompare(str(b.clientName)));
    const f = form(isEdit ? 'Edit what is owed' : 'Add money owed to us', `
      ${group('Job in the system', select('mr-job', `<option value="">Not a job in the system</option>${jobs.map((j) => `<option value="${esc(j.id)}" ${j.id === x.projectId ? 'selected' : ''}>${esc([j.clientName, j.no].filter(Boolean).join(' · '))} (${esc(peso(j.arBalance))} left)</option>`).join('')}`), 'For a job, the balance comes from the job itself. This only says when it is expected.')}
      ${group('Client', input('mr-client', 'text', x.client))}${group('What for', input('mr-label', 'text', isEdit ? x.label : '', 'placeholder="e.g. Final balance on turnover"'))}
      ${group('Amount (₱)', money('mr-amount', r ? (isEdit ? x.amount : x.open) : ''))}
      <div class="form-row">${group('Due date', input('mr-due', 'date', x.dueDate), 'The date on the invoice or contract.')}${group('Expected on', input('mr-exp', 'date', x.expectedDate), 'The day you think the money comes in.')}</div>
      <div class="form-row">${group('How sure', select('mr-sure', opts(SURE, x.certainty || 'confirmed')))}${group('In the money plan', select('mr-plan', opts(RPLAN, isEdit ? x.plan : 'count')))}</div>
      <label class="check-row check-row-top" style="font-size:13px"><input type="checkbox" id="mr-notinc" ${x.notIncome ? 'checked' : ''}/> <span>This is our own money coming back (a deposit or refund), not income</span></label>
      ${mineBox(D, x.private)}
      ${group('Notes', `<textarea id="mr-notes" rows="2" style="${FIELD}">${esc(x.notes || '')}</textarea>`)}`, 'Save', async ($) => {
      const projectId = val($, 'mr-job'), due = val($, 'mr-due'), exp = val($, 'mr-exp'), plan = val($, 'mr-plan');
      const doc = { projectId, client: need(val($, 'mr-client'), 'Enter the client.'), label: val($, 'mr-label'), amount: amountOf($, 'mr-amount', !!projectId), dueDate: due, expectedDate: exp, certainty: val($, 'mr-sure'), plan, notIncome: !projectId && !!$('mr-notinc').checked, notes: val($, 'mr-notes') };
      if (plan === 'count' && !due && !exp) throw new Error('Give it a date, or leave it out of the plan.');
      const mine = isMine($, D);
      if (mine && projectId) throw new Error('A job is always shared with Finance. Untick “Only I can see this”.');
      if (mine) doc.notIncome = true;
      await savePromise('receivables', isEdit ? r : null, doc, mine); window.closeModal(); ok('Saved.'); redo();
    }, isEdit ? removeBtn : '');
    f.$('mr-job').addEventListener('change', () => { const j = jobs.find((k) => k.id === f.$('mr-job').value); if (j) { f.$('mr-client').value = j.clientName || j.name; if (!f.$('mr-amount').value) f.$('mr-amount').value = j.arBalance; } });
    wireDelete(f, x.private ? OWN.receivables : 'receivables', r, r && r.receipts.length, 'money was already received on it', `money owed by ${x.client || ''}`, redo);
  }
  function payableForm(p, D, redo) {
    const isEdit = !!p, x = p || {}, names = [...new Set(D.rawP.map((q) => q.payee).filter(Boolean))].sort();
    const lines = [...new Set(D.budgets.flatMap((b) => (b.lines || []).map((l) => l.name)))].sort(), accts = [...new Set([...window.COA.expense, ...D.rawP.map((q) => q.account).filter(Boolean)])].sort();
    const ownLines = D.budgets.flatMap((b) => (b.lines || []).filter((l) => l.private).map((l) => l.name)).filter((n) => !D.budgets.some((b) => (b.lines || []).some((l) => !l.private && l.name === n)));
    if (x.budgetLine && !lines.includes(x.budgetLine)) lines.push(x.budgetLine);
    const paidList = isEdit && p.payments.length ? card('Paid so far', p.payments.slice().sort((a, b) => str(a.date).localeCompare(str(b.date))).map((e) => line(esc(day(e.date)), esc([e.reference, e.bankAccountName].filter(Boolean).join(' · ')), peso(e.creditCash))).join('') + `<p style="${HINT}">To correct one, open Money In/Out, Cash Disbursements.</p>`) : '';
    const f = form(isEdit ? 'Edit bill' : 'Add a bill', `
      ${group('Pay to', input('mb-payee', 'text', x.payee, 'list="mb-payees"') + `<datalist id="mb-payees">${names.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist>`)}
      ${group('What for', input('mb-label', 'text', x.label, 'placeholder="e.g. DR 1024, stainless sheets"'))}${group('Amount (₱)', money('mb-amount', x.amount))}
      <div class="form-row">${group('Due date', input('mb-due', 'date', x.dueDate), 'The date the supplier wants it.')}${group('Pay on', input('mb-pay', 'date', x.payDate), 'The day you plan to pay it. Leave blank to use the due date.')}</div>
      <div class="form-row">${group('In the money plan', select('mb-plan', opts(PPLAN, x.plan || 'must')))}${group('How sure is the amount', select('mb-sure', opts(SURE, x.certainty || 'confirmed')))}</div>
      <div id="mb-kind-wrap">${group('What it is', select('mb-kind', opts(KIND, x.kind || 'materials')))}</div>
      <div id="mb-acct-wrap">${group('Account in the books', input('mb-acct', 'text', x.account || 'Operating Expense', 'list="mb-accts"') + `<datalist id="mb-accts">${accts.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist>`)}</div>
      ${group('Budget line', select('mb-line', `<option value="">None</option>${lines.map((n) => `<option ${n === x.budgetLine ? 'selected' : ''}>${esc(n)}</option>`).join('')}`))}
      ${isEdit ? '' : `<div class="form-row">${group('Repeats', select('mb-rep', '<option value="">No</option><option value="weekly">Every week</option><option value="monthly">Every month</option>'))}${group('How many times', input('mb-times', 'number', 4, 'min="1" max="26" step="1" inputmode="numeric"'))}</div>`}
      ${mineBox(D, x.private)}
      ${group('Notes', `<textarea id="mb-notes" rows="2" style="${FIELD}">${esc(x.notes || '')}</textarea>`)}${paidList}`, 'Save', async ($) => {
      const kind = val($, 'mb-kind'), due = val($, 'mb-due'), pay = val($, 'mb-pay'), plan = val($, 'mb-plan');
      const doc = { payee: need(val($, 'mb-payee'), 'Enter who gets paid.'), label: val($, 'mb-label'), amount: amountOf($, 'mb-amount'), dueDate: due, payDate: pay, certainty: val($, 'mb-sure'), plan, kind, account: kind === 'expense' ? need(val($, 'mb-acct'), 'Pick the account in the books.') : '', budgetLine: val($, 'mb-line'), notes: val($, 'mb-notes') };
      if (plan === 'must' && !due && !pay) throw new Error('Give it a date, or choose Can wait.');
      const mine = isMine($, D);
      if (mine) { doc.kind = 'settle'; doc.account = ''; }
      else if (doc.budgetLine && ownLines.includes(doc.budgetLine)) throw new Error(`“${doc.budgetLine}” is a budget line only you can see. Pick another, or tick “Only I can see this”.`);
      if (isEdit && doc.amount < p.paid) throw new Error(`${peso(p.paid)} was already paid on it. The amount cannot be lower.`);
      if (isEdit) await savePromise('payables', p, doc, mine);
      else {
        const every = val($, 'mb-rep'), a = M().repeatDates(due, every, val($, 'mb-times')), b = M().repeatDates(pay, every, val($, 'mb-times'));
        if (every && !due && !pay) throw new Error('A repeating bill needs its first date.');
        for (let i = 0; i < Math.max(a.length, b.length, 1); i++) await savePromise('payables', null, { ...doc, dueDate: due ? a[i] : '', payDate: pay ? b[i] : '' }, mine);
      }
      window.closeModal(); ok('Saved.'); redo();
    }, isEdit ? `<button class="btn-secondary mp-close" style="${TAP}">${p.closed ? 'Open it again' : 'Close without paying here'}</button>${removeBtn}` : '');
    const box = f.$('mp-mine'), showAcct = () => { const m = !!(box && box.checked); f.$('mb-kind-wrap').style.display = m ? 'none' : ''; f.$('mb-acct-wrap').style.display = !m && f.$('mb-kind').value === 'expense' ? '' : 'none'; }; f.$('mb-kind').addEventListener('change', showAcct); if (box) box.addEventListener('change', showAcct); showAcct();
    const cl = f.panel.querySelector('.mp-close');
    if (cl) cl.addEventListener('click', async () => {
      const why2 = p.closed ? '' : await window.promptDialog({ title: 'Close this bill', message: 'Use this when it was paid on another screen (payroll, for example) or is no longer owed. Nothing is posted to the books.', placeholder: 'e.g. Paid through Payroll', required: true, confirmLabel: 'Close it' });
      if (why2 === null) return;
      try { await savePromise('payables', p, { status: p.closed ? 'open' : 'closed', closedNote: why2 }); window.closeModal(); ok(p.closed ? 'Open again.' : 'Closed.'); redo(); } catch (e) { f.fail(why(e)); }
    });
    wireDelete(f, x.private ? OWN.payables : 'payables', p, p && p.payments.length, 'payments were recorded on it. Close it instead', `bill of ${x.payee || ''}`, redo);
  }
  function wireDelete(f, collection, row, blocked, reason, label, redo) {
    const b = f.panel.querySelector('.mp-del'); if (!b) return;
    b.addEventListener('click', () => {
      if (blocked) { f.fail(`It cannot be deleted: ${reason}.`); return; }
      window.financeDelete({ collection, docId: row.id, label: `${label}, ${peso(row.amount)}`, onDone: (out) => { if (out === 'deleted') window.closeModal(); redo(); } });
    });
  }
  // dir 'out' pays a bill, 'in' records money received on a promise that is not a job
  async function paymentForm(dir, row, redo) {
    const outgoing = dir === 'out', hasBanks = (await window.BankAccounts.list()).length > 0, bank = await window.BankAccounts.optionsHTML();
    form(outgoing ? `Pay ${row.payee}` : `Money received from ${row.client}`, `
      <p style="font-size:13px;color:var(--text-muted);margin:0 0 10px">${esc(row.label)} ${peso(row.open)} left${outgoing ? '' : ' to collect'}.</p>
      ${group('Amount (₱)', money('mx-amount', row.open))}
      <div class="form-row">${group('Date', input('mx-date', 'date', todayYmd()))}${row.private ? '' : group('Reference', input('mx-ref', 'text', '', 'placeholder="Transfer or check number"'))}</div>
      ${group(outgoing ? 'Paid from' : 'Received into', select('mx-bank', bank))}
      ${outgoing && (row.kind === 'materials' || row.kind === 'expense') ? group('VAT', select('mx-vat', '<option value="exempt">No VAT invoice for this</option><option value="inclusive">VAT invoice, 12% is inside the amount</option>'), 'Only choose VAT when the supplier gave a VAT invoice in the company’s name.') : ''}
      <p style="${HINT}">This only writes it in the books. ${outgoing ? 'It does not send any money.' : ''}${row.private ? ` Finance staff will see “${outgoing ? M().OWNER_OUT : M().OWNER_IN}”, the amount, the date and the account. They will not see the name.` : ''}</p>`, 'Record it', async ($) => {
      const date = val($, 'mx-date'); if (!M().ymd(date)) throw new Error('Pick the date.'); if (date > todayYmd()) throw new Error('The date cannot be in the future.');
      if (hasBanks && !val($, 'mx-bank')) throw new Error(outgoing ? 'Pick the account it was paid from.' : 'Pick the account that received it.');
      await (outgoing ? payBill : receiveMoney)(row, { amount: val($, 'mx-amount'), date, reference: val($, 'mx-ref'), bankId: val($, 'mx-bank'), vat: val($, 'mx-vat') });
      window.closeModal(); ok('Recorded.'); redo();
    });
  }
  function countForm(a, redo) {
    form(`Check ${a.name}`, `${group('What is really there (₱)', money('mc-amount', ''), 'From the bank app, or by counting the cash box at the end of the day.')}${group('Counted on', input('mc-date', 'date', todayYmd()))}<p style="${HINT}">The books say ${peso(a.books)} today. The plan will use your count.</p>`, 'Save the count', async ($) => {
      await countCash(a.id, val($, 'mc-amount'), val($, 'mc-date')); window.closeModal(); ok('Counted.'); redo();
    });
  }
  function budgetForm(month, lines, D, redo) {
    const row = (l) => `<div class="mg-row" data-id="${esc(l.id || '')}" style="border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:8px"><div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(96px,130px) 44px;gap:8px"><input class="mg-name" aria-label="Name" placeholder="e.g. Crew payroll" value="${esc(l.name || '')}" style="${FIELD}"/><input class="mg-amt" aria-label="Amount" type="number" min="0" step="0.01" inputmode="decimal" placeholder="₱" value="${esc(l.amount == null ? '' : l.amount)}" style="${FIELD}"/><button type="button" class="btn-secondary mg-del" aria-label="Remove this line" style="${TAP};padding:0">×</button></div><input class="mg-cat" aria-label="Also counts these accounts in the books" list="mg-accts" placeholder="Also counts these accounts, e.g. COS – Direct Labor" value="${esc((l.categories || []).join(', '))}" style="${FIELD};margin-top:8px;font-size:13px"/>${D.owner ? `<label class="check-row" style="font-size:13px;margin-top:8px"><input type="checkbox" class="mg-mine" ${l.private ? 'checked' : ''}/> <span>Only I can see this line</span></label>` : ''}</div>`;
    const f = form(`Budget for ${monthName(month)}`, `<p style="${HINT};margin:0 0 10px">One line for each thing you spend on. Bills you pay go to the budget line set on the bill. Everything else in the books goes to the line that names its account.</p><div id="mg-list">${(lines.length ? lines : [{}]).map(row).join('')}</div><datalist id="mg-accts">${window.COA.expense.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist><button type="button" class="btn-secondary mg-add" style="${TAP}">+ Add a line</button>`, 'Save the budget', async ($, panel) => {
      const out = [], seen = {};
      panel.querySelectorAll('.mg-row').forEach((el) => {
        const name = el.querySelector('.mg-name').value.trim(), amt = el.querySelector('.mg-amt').value; if (!name && !amt) return;
        need(name, 'Every line needs a name.'); if (seen[name.toLowerCase()]) throw new Error(`"${name}" is there twice.`); seen[name.toLowerCase()] = 1;
        const n = Number(amt); if (!isFinite(n) || n < 0) throw new Error(`Check the amount of "${name}".`);
        out.push({ id: el.dataset.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, amount: M().r2(n), categories: el.querySelector('.mg-cat').value.split(',').map((s) => s.trim()).filter(Boolean), ...(D.owner && el.querySelector('.mg-mine').checked ? { private: true } : {}) });
      });
      if (!out.length) throw new Error('Add at least one line.');
      await saveBudget(month, out, D.owner); window.closeModal(); ok('Budget saved.'); redo();
    });
    f.panel.querySelector('.mg-add').addEventListener('click', () => f.$('mg-list').insertAdjacentHTML('beforeend', row({})));
    f.$('mg-list').addEventListener('click', (e) => { const b = e.target.closest('.mg-del'); if (b) b.closest('.mg-row').remove(); });
  }
  function loadForm(D, redo) {
    let plan = null;
    const f = form('Load a list', `<p style="${HINT};margin:0 0 10px">Pick a CSV with what is owed to us, our bills and a budget${D.owner ? ', or the bank history file' : ''}. The file is read on this device. You see everything first, and nothing is saved until you press Load. A row that was loaded before is skipped, so your later changes stay.</p>
      <input type="file" id="ml-file" accept=".csv,text/csv,.json,application/json" style="${FIELD}"/><div id="ml-out" style="margin-top:14px"></div>`, 'Load', async () => {
      if (!plan) throw new Error('Pick a file first.');
      if (plan.history) { await window.MoneyTodayUI.saveHistory(plan.history); window.closeModal(); ok('Bank history loaded.'); redo(); return; }
      if (!(plan.receivables.length + plan.payables.length + plan.budgets.length)) throw new Error('There is nothing new to load.');
      const n = await loadList(plan); window.closeModal(); ok(`${n} loaded.`); redo();
    });
    f.$('ml-file').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0], out = f.$('ml-out'); plan = null; if (!file) return;
      try {
        const text = await file.text();
        if (/^\s*\{/.test(text.replace(/^\uFEFF/, ''))) {
          if (!D.owner) throw new Error('Only the President can load the bank history.');
          const h = window.MoneyToday.parseHistory(text.replace(/^\uFEFF/, ''));
          out.innerHTML = h.errors.length ? note(`<strong>The file needs fixing. Nothing was loaded.</strong><br>${h.errors.slice(0, 12).map(esc).join('<br>')}`, 'danger') : window.MoneyTodayUI.historyHtml(h, D);
          if (!h.errors.length) plan = { history: h };
          return;
        }
        const got = M().parseImport(text);
        if (got.errors.length) { out.innerHTML = note(`<strong>The file needs fixing. Nothing was loaded.</strong><br>${got.errors.slice(0, 12).map(esc).join('<br>')}`, 'danger'); return; }
        const existing = {}; [...D.rawR, ...D.rawP].forEach((r) => { existing[r.id] = true; });
        const P = M().planImport({ rows: got.rows, jobs: D.jobs, existing, budgetMonths: D.sharedMonths, ownBudgetMonths: D.ownMonths, owner: D.owner, today: D.today });
        const tot = (l) => peso(M().r2(l.reduce((s, r) => s + r.doc.amount, 0)));
        out.innerHTML = `${P.problems.length ? note(`<strong>Left out:</strong><br>${P.problems.map(esc).join('<br>')}`, 'danger') : ''}${P.checks.length ? note(`<strong>The system and this list disagree on:</strong><br>${P.checks.map((k) => esc(`${k.client} (${k.jobNo}): system ${peso(k.system)}, list ${peso(k.list)}`)).join('<br>')}`) : ''}
          ${P.receivables.length ? card(`Owed to us, ${tot(P.receivables)}`, P.receivables.map((r) => line(esc(r.doc.client) + mineTag(r), esc([r.job && r.job.no, r.doc.label, day(r.doc.expectedDate || r.doc.dueDate) || 'no date', SURE[r.doc.certainty][0]].filter(Boolean).join(' · ')), peso(r.doc.amount))).join('')) : ''}
          ${P.payables.length ? card(`We owe, ${tot(P.payables)}`, P.payables.map((r) => line(esc(r.doc.payee) + mineTag(r), esc([r.doc.label, day(r.doc.payDate || r.doc.dueDate) || 'no date', PTAG[r.doc.plan][0], SURE[r.doc.certainty][0]].filter(Boolean).join(' · ')), peso(r.doc.amount))).join('')) : ''}
          ${P.budgets.map((b) => card(`Budget for ${monthName(b.id)}${b.private ? ', only you' : ''}`, b.doc.lines.map((l) => line(esc(l.name), '', peso(l.amount))).join(''))).join('')}${P.skipped.length ? `<p style="${HINT}">${P.skipped.length} loaded before, skipped.</p>` : ''}`;
        plan = P;
      } catch (e) { out.innerHTML = note(`<strong>That file could not be read.</strong> ${esc(why(e))}`, 'danger'); }
    });
  }
})();
