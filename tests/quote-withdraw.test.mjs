// tests/quote-withdraw.test.mjs — owner 2026-12-07: "allow to retract an approval … cancel request for approval, then edit, then submit for approval".
// Rulings 2026-12-07 (recommended options taken): the resubmission keeps the SAME number (same doc, no R bump); only the person who sent it may
// withdraw it; the President gets a "no action" notice.
//
// What it pins:
//   1. CORE     window.QuoteWithdraw (js/sales-flow-core.js): who may withdraw / resubmit, the patches, which requests close, what a resubmission keeps.
//   2. BRIDGE   the REAL js/app.js listener + window.withdrawQuoteApproval against an in-memory Firestore: withdraw closes the quote and its pending
//               request in one transaction (refused when no longer pending or not yours); a resubmission rewrites the SAME doc back to pending with
//               a fresh request in ONE batch, same number, and refuses a doc that is not this user's withdrawn quote.
//   3. RULES    the sender's withdraw arm on approval_requests, their read of their own requests, the 'withdrawn' thread kind.
//   4. SCREENS  the Quotes-list buttons (Withdraw request / Edit & send again), the review page state, the builder (locked tick, no R bump, envelope).
// Fixtures are FAKE (invented names and odd-figure pesos). Run with: node --test tests/*.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const APP = read('js/app.js'), CONFIG = read('js/config.js'), SVC = read('js/svc-approvals.js'), RULES = read('firestore.rules');
const PG_SRC = read('js/price-gate-core.js'), SF_SRC = read('js/sales-flow-core.js'), SALES = read('js/screens/sales.js');
const QA = read('js/screens/quote-approval.js'), BUILDER = read('quote-builder-v2.html');
const piece = (src, re, what) => { const m = src.match(re); assert.ok(m, `${what} not found`); return m[0]; };
const appFn = (name) => piece(APP, new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`, 'm'), `${name} in js/app.js`);
const cfgPiece = (name) => piece(CONFIG, new RegExp(`^window\\.${name} = function[\\s\\S]*?\\n\\};`, 'm'), `window.${name} in js/config.js`);
const FV = { serverTimestamp: () => ({ __ts: true }), increment: (n) => ({ __inc: n }) };
const ORIGIN = 'https://app.test';
const ts = (sec) => ({ seconds: sec, nanoseconds: 0 });

const coreCtx = vm.createContext({ console });
vm.runInContext(read('js/money-core.js'), coreCtx);
vm.runInContext(SF_SRC, coreCtx);
const QW = coreCtx.window.QuoteWithdraw;

const pendingQ = (over) => Object.assign({ quoteNumber: 'BKZZ261207-011', fileName: 'BKZZ261207-011', clientName: 'Lorna Testa', createdBy: 'u-sales', status: 'pending_approval',
  approvalStatus: 'pending_review', total: 61237, rootQuoteId: 'q1', version: 1, createdAt: ts(100), editableState: { quoteNo: 'BKZZ261207-011' } }, over || {});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('1 · window.QuoteWithdraw — the pure rules', () => {
  it('only the sender, only while it still waits for the President', () => {
    assert.equal(QW.canWithdraw(pendingQ(), 'u-sales'), true);
    assert.equal(QW.canWithdraw(pendingQ(), 'u-other'), false, 'not their quote');
    assert.equal(QW.canWithdraw(pendingQ(), ''), false, 'nobody signed in');
    assert.equal(QW.canWithdraw(pendingQ({ status: 'filed', approvalStatus: 'approved' }), 'u-sales'), false, 'already approved');
    assert.equal(QW.canWithdraw(pendingQ({ status: 'needs_revision', approvalStatus: 'needs_revision' }), 'u-sales'), false, 'already returned');
    assert.equal(QW.canWithdraw(pendingQ({ status: 'superseded', approvalStatus: 'superseded', supersededBy: 'x' }), 'u-sales'), false, 'superseded');
    assert.equal(QW.canWithdraw(pendingQ({ status: 'withdrawn', approvalStatus: 'withdrawn' }), 'u-sales'), false, 'withdrawn already');
    assert.equal(QW.canWithdraw(null, 'u-sales'), false);
  });
  it('a withdrawn quote can be sent again by its sender only (never one that became a sale)', () => {
    const w = pendingQ({ status: 'withdrawn', approvalStatus: 'withdrawn' });
    assert.equal(QW.canResubmit(w, 'u-sales'), true);
    assert.equal(QW.canResubmit(w, 'u-other'), false);
    assert.equal(QW.canResubmit(pendingQ(), 'u-sales'), false, 'still pending: nothing to resubmit');
    assert.equal(QW.canResubmit(Object.assign({}, w, { salesOrderId: 'so1' }), 'u-sales'), false);
  });
  it('the patches', () => {
    assert.deepEqual(plain(QW.quotePatch(7, 'u-sales')), { status: 'withdrawn', approvalStatus: 'withdrawn', withdrawnAt: 7, withdrawnBy: 'u-sales' });
    assert.deepEqual(plain(QW.requestPatch(7, 'u-sales')), { status: 'withdrawn', withdrawnAt: 7, withdrawnBy: 'u-sales' });
  });
  it('closes only this quote\'s PENDING quote requests of the same collection', () => {
    const r = (id, over) => Object.assign({ id, type: 'bs_quote', status: 'pending', quoteId: 'q1', quoteColl: 'bk_quotes' }, over || {});
    const got = QW.requestsToClose('q1', 'bk_quotes', [r('a'), r('b', { status: 'approved' }), r('c', { quoteId: 'q2' }), r('d', { quoteColl: 'bs_quotes' }), r('e', { type: 'leave' }), r('f', { quoteColl: undefined })]);
    assert.deepEqual(got.map((x) => x.id), ['a', 'f']);
  });
  it('a resubmission keeps the record: same number, creation, chain, version, file name, the President-only fields (even null), the share token; counts the withdrawals', () => {
    const src = pendingQ({ status: 'withdrawn', approvalStatus: 'withdrawn', presidentFigures: null, shareToken: 'tok123', approvalThread: { count: 2 }, withdrawnCount: 1, version: 1, fileName: 'BKZZ261207-011' });
    const fresh = { quoteNumber: 'BKZZ261207-011 (2)', fileName: 'BKZZ261207-011 (2)', version: 2, createdAt: { __ts: true }, createdBy: 'u-sales', rootQuoteId: 'q1', total: 58111, status: 'pending_approval', approvalStatus: 'pending_review' };
    const out = plain(QW.resubmitData(src, fresh));
    assert.equal(out.quoteNumber, 'BKZZ261207-011'); assert.equal(out.fileName, 'BKZZ261207-011'); assert.equal(out.version, 1);
    assert.deepEqual(out.createdAt, ts(100)); assert.equal(out.rootQuoteId, 'q1');
    assert.equal('presidentFigures' in out, true); assert.equal(out.presidentFigures, null);
    assert.equal(out.shareToken, 'tok123'); assert.deepEqual(out.approvalThread, { count: 2 });
    assert.equal(out.withdrawnCount, 2);
    assert.equal(out.total, 58111); assert.equal(out.status, 'pending_approval'); assert.equal(out.approvalStatus, 'pending_review');
    assert.equal('withdrawnAt' in out, false, 'it is pending again, not withdrawn');
  });
});

// ── an in-memory Firestore: equality filters, batch, a transaction, every write recorded ──
function makeDb(opts) {
  opts = opts || {};
  const store = new Map(Object.entries(opts.docs || {}).map(([k, v]) => [k, plain(v)]));
  const adds = [], updates = [], sets = [], ops = []; let seq = 0;
  const newId = () => 'qdNEW' + String(++seq).padStart(15, '0');
  const snapOf = (coll, id) => ({ exists: store.has(coll + '/' + id), id, data: () => plain(store.get(coll + '/' + id)) });
  const docRef = (coll, id) => ({ id, __coll: coll,
    get: async () => { ops.push('get ' + coll + '/' + id); return Object.assign(snapOf(coll, id), { ref: docRef(coll, id) }); },
    update: async (patch) => { ops.push('update ' + coll + '/' + id); updates.push({ coll, id, patch: plain(patch) }); store.set(coll + '/' + id, Object.assign({}, store.get(coll + '/' + id), plain(patch))); },
    set: async (b) => { ops.push('set ' + coll + '/' + id); store.set(coll + '/' + id, plain(b)); },
    delete: async () => { ops.push('delete ' + coll + '/' + id); store.delete(coll + '/' + id); },
  });
  const query = (coll, filters) => ({
    where: (f, o, v) => query(coll, filters.concat([[f, o, v]])),
    get: async () => ({ docs: [...store.entries()].filter(([k, d]) => k.startsWith(coll + '/') && filters.every(([f, o, v]) => (o === 'in' ? v.includes(d[f]) : d[f] === v)))
      .map(([k, d]) => ({ id: k.slice(coll.length + 1), data: () => plain(d) })) }),
  });
  const db = {
    batch: () => { const w = []; return { set: (ref, data) => { w.push([ref, data]); }, commit: async () => {
      ops.push('batch commit'); if (opts.failBatch) throw new Error('batch refused');
      for (const [ref, data] of w) {
        const existed = store.has(ref.__coll + '/' + ref.id);
        ops.push((existed ? 'set ' : 'add ') + ref.__coll); (existed ? sets : adds).push({ coll: ref.__coll, id: ref.id, data: plain(data) }); store.set(ref.__coll + '/' + ref.id, plain(data));
      } } }; },
    runTransaction: async (fn) => {
      const w = []; ops.push('tx begin');
      const t = { get: async (ref) => Object.assign(snapOf(ref.__coll, ref.id), { ref }), update: (ref, patch) => { w.push([ref, patch]); } };
      const out = await fn(t);
      for (const [ref, patch] of w) { ops.push('tx update ' + ref.__coll + '/' + ref.id); updates.push({ coll: ref.__coll, id: ref.id, patch: plain(patch) }); store.set(ref.__coll + '/' + ref.id, Object.assign({}, store.get(ref.__coll + '/' + ref.id), plain(patch))); }
      return out;
    },
    collection: (coll) => ({
      doc: (id) => docRef(coll, id === undefined ? newId() : id),
      add: async (data) => { const id = newId(); ops.push('add ' + coll); adds.push({ coll, id, data: plain(data) }); store.set(coll + '/' + id, plain(data)); return docRef(coll, id); },
      where: (f, o, v) => query(coll, [[f, o, v]]),
      get: async () => query(coll, []).get(),
    }),
  };
  return { db, store, adds, updates, sets, ops };
}

const LISTENER = (() => {
  const start = APP.indexOf("window.addEventListener('message', async (e) => {", APP.indexOf('Quote Builder iframe → Firestore bridge'));
  const end = APP.indexOf('\n});', start);
  return APP.slice(start, end + 4);
})();
const WITHDRAW = piece(APP, /^window\.withdrawQuoteApproval = async function[\s\S]*?\n\};/m, 'window.withdrawQuoteApproval');
const CODE = [cfgPiece('quoteApprovalRefOf'), piece(APP, /^const QB_SOURCE_REF_RE = .*;$/m, 'QB_SOURCE_REF_RE'),
  ...['_qbCleanSourceRef', '_qbCleanEstimateCheck', '_qbCleanApprovalWhy', '_qbCleanPriceCheck', '_qbChainQuotes', '_qbRevOf', '_qbGateText', '_qbFiguresNote', '_qbChainGate', '_qbSupersedeOlder', '_qbResubmitForApproval', '_qbFileForApproval'].map(appFn),
  piece(SVC, /^window\.QuoteThread = \{[\s\S]*?\n\};/m, 'window.QuoteThread'), WITHDRAW, LISTENER].join('\n');

function makeBridge(opts) {
  opts = opts || {};
  const D = makeDb(opts);
  const posted = [], FRAME = { postMessage: (m) => posted.push(plain(m)) }, listeners = [], toasts = [], notified = [], reopened = [];
  const win = { location: { origin: ORIGIN }, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); }, QUOTE_COLLECTIONS: ['bk_quotes', 'bs_quotes'], quoteCollectionFor: (co) => (co === 'BS' ? 'bs_quotes' : 'bk_quotes'),
    quoteStateFields: (s) => ({ filed: { status: 'filed', approvalStatus: 'filed' }, pending_approval: { status: 'pending_approval', approvalStatus: 'pending_review' }, approved: { status: 'filed', approvalStatus: 'approved' } })[s],
    Clients: { upsertFromQuote: async () => 'client_1' }, linkQuoteToRequest: async () => true, fmtN2: (n) => String(n), logAudit: () => {},
    showQuoteApprovalLink: () => {}, resyncPublicQuoteMirror: async () => {}, qbSaveCostSidecar: async () => {},
    confirmDialog: async () => opts.confirm !== false, reopenQuoteFromDoc: async (...a) => { reopened.push(a); } };
  const ctx = vm.createContext({ window: win, db: D.db, console: { log() {}, error() {}, warn() {} }, Date, setTimeout,
    document: { getElementById: (id) => (id === 'qb-frame' ? { contentWindow: FRAME } : null) }, firebase: { firestore: { FieldValue: FV } },
    currentUser: { uid: opts.uid || 'u-sales', email: 'sales@example.test' }, userProfile: { displayName: 'Sales Tester' }, currentRole: opts.role || 'employee',
    Notifs: { showToast: (m, t) => toasts.push({ m, t }), success: (m) => toasts.push({ m, t: 'success' }), sendToOwner: async (n) => { notified.push(plain(n)); } },
    dbCacheInvalidate: () => {}, saveCostSidecar: async () => {}, deleteCostSidecar: async () => {} });
  vm.runInContext(PG_SRC, ctx);
  vm.runInContext(SF_SRC, ctx);
  vm.runInContext(CODE, ctx);
  const send = async (type, payload, extra) => { await listeners[0]({ origin: ORIGIN, source: FRAME, data: Object.assign({ type, payload }, extra || {}) }); };
  return Object.assign(D, { win, toasts, notified, send, posted, reopened });
}
const REQ = { type: 'bs_quote', status: 'pending', quoteId: 'q1', quoteColl: 'bk_quotes', agentId: 'u-sales', quoteNumber: 'BKZZ261207-011', total: 61237 };

describe('2 · withdraw (window.withdrawQuoteApproval) and send again (the bridge)', () => {
  it('withdraw: the quote and its pending request become "withdrawn" in ONE transaction; thread entry, "no action" note to the President, the open builder is told', async () => {
    const S = makeBridge({ docs: { 'bk_quotes/q1': pendingQ(), 'approval_requests/r1': REQ, 'approval_requests/r0': Object.assign({}, REQ, { status: 'approved' }) } });
    const ok = await S.win.withdrawQuoteApproval('bk_quotes', 'q1');
    assert.equal(ok, true);
    assert.equal(S.store.get('bk_quotes/q1').status, 'withdrawn'); assert.equal(S.store.get('bk_quotes/q1').approvalStatus, 'withdrawn'); assert.equal(S.store.get('bk_quotes/q1').withdrawnBy, 'u-sales');
    assert.equal(S.store.get('approval_requests/r1').status, 'withdrawn');
    assert.equal(S.store.get('approval_requests/r0').status, 'approved', 'a decided request is not touched');
    const tx = S.ops.filter((o) => o.startsWith('tx update'));
    assert.deepEqual(tx.sort(), ['tx update approval_requests/r1', 'tx update bk_quotes/q1']);
    const entry = S.adds.find((a) => a.coll === 'quote_comments');
    assert.equal(entry && entry.data.kind, 'withdrawn');
    assert.equal(S.notified.length, 1); assert.match(S.notified[0].title, /withdrawn \(no action\)/); assert.equal(/₱|\d{4,}/.test(S.notified[0].body.replace('BKZZ261207-011', '')), false, 'no amount in the note');
    assert.deepEqual(S.posted.find((m) => m.type === 'QUOTE_WITHDRAWN'), { type: 'QUOTE_WITHDRAWN', docId: 'q1', collection: 'bk_quotes', quoteNumber: 'BKZZ261207-011' });
  });
  it('refused (and nothing written) when the quote is no longer pending, or is not yours; cancelled writes nothing either', async () => {
    for (const [doc, uid] of [[pendingQ({ status: 'filed', approvalStatus: 'approved' }), 'u-sales'], [pendingQ(), 'u-other']]) {
      const S = makeBridge({ uid, docs: { 'bk_quotes/q1': doc, 'approval_requests/r1': Object.assign({}, REQ, { agentId: uid }) } });
      assert.equal(await S.win.withdrawQuoteApproval('bk_quotes', 'q1'), false);
      assert.equal(S.updates.length, 0); assert.equal(S.adds.length, 0); assert.equal(S.notified.length, 0);
      assert.match(S.toasts.at(-1).m, /nothing to withdraw/);
    }
    const C = makeBridge({ confirm: false, docs: { 'bk_quotes/q1': pendingQ(), 'approval_requests/r1': REQ } });
    assert.equal(await C.win.withdrawQuoteApproval('bk_quotes', 'q1'), false); assert.equal(C.updates.length, 0);
  });
  it('send again: the SAME doc goes back to pending with the edited lines, same number, and a fresh request, in ONE batch; older revisions logic sees it as itself', async () => {
    const S = makeBridge({ docs: { 'bk_quotes/q1': pendingQ({ status: 'withdrawn', approvalStatus: 'withdrawn' }), 'approval_requests/r1': Object.assign({}, REQ, { status: 'withdrawn' }) } });
    await S.send('QUOTE_APPROVAL_REQUESTED', { company: 'BK', quoteNumber: 'BKZZ261207-011', rootQuoteId: 'q1', clientName: 'Lorna Testa', total: 58111, grandTotal: 58111, items: [{ name: 'Sink', unitPrice: 58111, qty: 1 }], editableState: {} },
      { resubmitDocId: 'q1', resubmitColl: 'bk_quotes' });
    assert.equal(S.ops.filter((o) => o === 'batch commit').length, 1);
    assert.equal(S.adds.filter((a) => a.coll === 'bk_quotes').length, 0, 'no new quote doc');
    const q = S.store.get('bk_quotes/q1');
    assert.equal(q.status, 'pending_approval'); assert.equal(q.approvalStatus, 'pending_review'); assert.equal(q.total, 58111);
    assert.equal(q.quoteNumber, 'BKZZ261207-011'); assert.equal(q.fileName, 'BKZZ261207-011'); assert.equal(q.version, 1); assert.deepEqual(q.createdAt, ts(100));
    const r = S.adds.find((a) => a.coll === 'approval_requests');
    assert.ok(r, 'a fresh request'); assert.equal(r.data.quoteId, 'q1'); assert.equal(r.data.status, 'pending'); assert.equal(r.data.quoteNumber, 'BKZZ261207-011');
    assert.equal(S.store.get('approval_requests/r1').status, 'withdrawn', 'the old request stays closed');
    assert.equal(S.store.get('bk_quotes/q1').status, 'pending_approval', 'not superseded by itself');
    assert.match(S.notified.at(-1).title, /sent again for approval/);
  });
  it('send again is refused (nothing written, the builder is told) when the doc is not this user\'s withdrawn quote', async () => {
    for (const [doc, uid] of [[pendingQ(), 'u-sales'], [pendingQ({ status: 'withdrawn', approvalStatus: 'withdrawn' }), 'u-other']]) {
      const S = makeBridge({ uid, docs: { 'bk_quotes/q1': doc } });
      await S.send('QUOTE_APPROVAL_REQUESTED', { company: 'BK', quoteNumber: 'BKZZ261207-011', rootQuoteId: 'q1', clientName: 'Lorna Testa', total: 58111, items: [], editableState: {} }, { resubmitDocId: 'q1', resubmitColl: 'bk_quotes' });
      assert.equal(S.ops.includes('batch commit'), false);
      assert.equal(S.posted.some((m) => m.type === 'QUOTE_SUBMIT_FAILED'), true);
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('3 · rules', () => {
  const block = (() => { const i = RULES.indexOf('match /approval_requests/{docId}'); return RULES.slice(i, RULES.indexOf('\n    }\n', i)).replace(/\s+/g, ' '); })();
  it('the sender\'s withdraw arm: own pending quote request only, pending -> withdrawn, stamped with their uid, nothing else changes', () => {
    const f = piece(block, /function withdrawByFilerOk\(\) \{.*?\}/, 'withdrawByFilerOk');
    for (const must of ["resource.data.get('type', '') == 'bs_quote'", "resource.data.get('status', '') == 'pending'", "resource.data.get('agentId', '') == request.auth.uid",
      "request.resource.data.get('status', '') == 'withdrawn'", "request.resource.data.get('withdrawnBy', '') == request.auth.uid",
      "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status', 'withdrawnAt', 'withdrawnBy'])"]) assert.ok(f.includes(must), 'missing: ' + must);
    assert.match(block, /\|\| supersedeByFilerOk\(\) \|\| withdrawByFilerOk\(\) \);/);
  });
  it('a sender reads their own requests; the thread takes a Sales "withdrawn" entry', () => {
    assert.match(block, /allow read: if isAuth\(\) && hasProfile\(\) && \(isOfficeStaff\(\) [^|]*\|\| resource\.data\.get\('agentId', ''\) == request\.auth\.uid\);/);
    assert.match(RULES, /request\.resource\.data\.kind in \['comment', 'submitted', 'applied', 'withdrawn'\]/);
    assert.match(SVC, /const KINDS = \[[^\]]*'withdrawn'\]/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('4 · screens', () => {
  const btnCtx = vm.createContext({ console, escHtml: (s) => String(s), currentUser: { uid: 'u-sales' } });
  vm.runInContext(read('js/money-core.js'), btnCtx); vm.runInContext(SF_SRC, btnCtx);
  vm.runInContext(piece(SALES, /^window\.quoteApprovalButtonsHtml = function[\s\S]*?\n\};/m, 'quoteApprovalButtonsHtml'), btnCtx);
  const html = (q) => btnCtx.window.quoteApprovalButtonsHtml(Object.assign({ id: 'q1' }, q), 'bk_quotes');
  it('the Quotes list: Withdraw request on your own waiting quote only; Edit & send again on your withdrawn one', () => {
    assert.match(html(pendingQ()), /q-approval-withdraw-btn/);
    assert.doesNotMatch(html(pendingQ({ createdBy: 'u-other' })), /q-approval-withdraw-btn/);
    assert.doesNotMatch(html(pendingQ({ status: 'filed', approvalStatus: 'approved' })), /q-approval-withdraw-btn/);
    const w = html(pendingQ({ status: 'withdrawn', approvalStatus: 'withdrawn' }));
    assert.match(w, /q-approval-resubmit-btn/); assert.match(w, /Edit &amp; send again/); assert.doesNotMatch(w, /q-approval-withdraw-btn/);
    assert.match(SALES, /'\.q-approval-withdraw-btn'\)\.forEach\(b => b\.addEventListener\('click', e => \{ const d = e\.currentTarget\.dataset; window\.withdrawQuoteApproval\(d\.coll, d\.id/);
    assert.match(SALES, /withdrawn: +\{ cls: 'badge-gray', +label: 'Withdrawn'/);
  });
  it('the review page: a withdrawn quote is "Withdrawn by Sales", never pending (so no Approve / Return)', () => {
    assert.match(QA, /if \(st === 'withdrawn' \|\| ap === 'withdrawn'\) return 'withdrawn';[^\n]*\n\s*if \(ap === 'pending_review'/);
    assert.match(QA, /if \(state === 'withdrawn'\) return \{ label: 'Withdrawn by Sales'/);
  });
  it('the builder: a withdrawn quote is sent for approval again (locked tick), keeps its number, and names its doc', () => {
    assert.match(BUILDER, /reopenWithdrawn=!!\(state\.sourceWithdrawn && state\.sourceDocId && !opts\.asRevision\);/);
    assert.match(BUILDER, /const reqApproval = !!reviewBlockReason\(\) \|\| reopenWithdrawn \|\|/);
    assert.match(BUILDER, /if\(reopenSourceDocId && !reopenAsRevisionFlag && fileMode!=='update' && !reopenWithdrawn\)\{/);
    assert.match(BUILDER, /\$\{\(reviewReason\|\|reopenWithdrawn\)\?' disabled':''\}/);
    assert.match(BUILDER, /if\(d\.type==='QUOTE_WITHDRAWN' && d\.docId\)\{/);
    assert.match(APP, /if \(window\.QuoteWithdraw && window\.QuoteWithdraw\.isWithdrawn\(q\)\) state\.sourceWithdrawn = true; else delete state\.sourceWithdrawn;/);
  });
});
