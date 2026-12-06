// tests/quote-supersede.test.mjs — owner ruling 2026-11-25 (quote approvals): two fixes.
//
//   PROBLEM 1  a quote could sit in pending_review with NO approval_requests doc, so it never reached the President's Approvals screen
//              (BKLUFB261120-007R1). Root cause: js/app.js wrote the request LAST, after the quote and five other awaited steps; anything that
//              failed in between, or a closed tab, left the quote stranded. Now the quote and its request are ONE batch (_qbFileForApproval).
//   PROBLEM 2  older revisions kept "waiting": filing a newer revision now supersedes every older revision of the chain (status 'superseded',
//              supersededBy / supersededAt) and closes their pending requests; parallel chains of one client are never touched.
//
// What it pins:
//   1. CORE      window.QuoteSupersede (js/sales-flow-core.js): chain key, older-revision pick, the patches, the migration plan.
//   2. BRIDGE    the REAL js/app.js listener (lifted whole) against an in-memory Firestore: no pending quote without its request, even when every
//                best-effort step after it throws; a failed batch writes neither; a refile supersedes the older revision and closes its request.
//   3. HIDDEN    a superseded quote is not pending (isPendingApproval), not open (isQuoteOpen), and decideQuoteApproval refuses it.
//   4. MIGRATION window.runQuoteSupersedeMigration: the dry run writes nothing; the run applies the plan; parallel chains are only listed.
//   5. RULES     the filer may close the older revision's pending request, only pending -> superseded, naming their own newer quote.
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
const APP = read('js/app.js'), CONFIG = read('js/config.js'), APPROVALS = read('js/screens/approvals.js'), SVC = read('js/svc-approvals.js');
const MIG = read('js/migrations.js'), RULES = read('firestore.rules'), PG_SRC = read('js/price-gate-core.js'), SF_SRC = read('js/sales-flow-core.js');
const piece = (src, re, what) => { const m = src.match(re); assert.ok(m, `${what} not found`); return m[0]; };
const appFn = (name) => piece(APP, new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`, 'm'), `${name} in js/app.js`);
const cfgPiece = (name) => piece(CONFIG, new RegExp(`^window\\.${name} = function[\\s\\S]*?\\n\\};`, 'm'), `window.${name} in js/config.js`);
const FV = { serverTimestamp: () => ({ __ts: true }), increment: (n) => ({ __inc: n }) };
const ORIGIN = 'https://app.test';
const ts = (sec) => ({ seconds: sec, nanoseconds: 0 });

// the pure core, loaded as index.html does (money-core first: sales-flow-core reads window.vatSplit at call time only)
const coreCtx = vm.createContext({ console });
vm.runInContext(read('js/money-core.js'), coreCtx);
vm.runInContext(SF_SRC, coreCtx);
const QS = coreCtx.window.QuoteSupersede;

// ── an in-memory Firestore: equality and `in` filters, batch, every write recorded ──
function makeDb(opts) {
  opts = opts || {};
  const store = new Map(Object.entries(opts.docs || {}).map(([k, v]) => [k, plain(v)]));
  const adds = [], updates = [], ops = []; let seq = 0;
  const newId = () => 'qdNEW' + String(++seq).padStart(15, '0');
  const docRef = (coll, id) => ({ id, __coll: coll,
    get: async () => { ops.push('get ' + coll + '/' + id); return { exists: store.has(coll + '/' + id), id, data: () => plain(store.get(coll + '/' + id)) }; },
    update: async (patch) => { ops.push('update ' + coll + '/' + id); if (opts.failUpdate && opts.failUpdate(coll, id)) throw new Error('refused'); updates.push({ coll, id, patch: plain(patch) }); store.set(coll + '/' + id, Object.assign({}, store.get(coll + '/' + id), plain(patch))); },
    set: async (b) => { ops.push('set ' + coll + '/' + id); store.set(coll + '/' + id, plain(b)); },
    delete: async () => { ops.push('delete ' + coll + '/' + id); store.delete(coll + '/' + id); },
  });
  const query = (coll, filters) => { const q = {
    where: (f, o, v) => query(coll, filters.concat([[f, o, v]])),
    get: async () => {
      const docs = [...store.entries()].filter(([k, d]) => k.startsWith(coll + '/') && filters.every(([f, o, v]) => (o === 'in' ? v.includes(d[f]) : d[f] === v)))
        .map(([k, d]) => ({ id: k.slice(coll.length + 1), data: () => plain(d) }));
      return { docs };
    } }; return q; };
  const db = {
    batch: () => { const w = []; return { set: (ref, data) => { w.push([ref, data]); }, commit: async () => {
      ops.push('batch commit'); if (opts.failBatch) throw new Error('batch refused');
      for (const [ref, data] of w) { ops.push('add ' + ref.__coll); adds.push({ coll: ref.__coll, id: ref.id, data: plain(data) }); store.set(ref.__coll + '/' + ref.id, plain(data)); } } }; },
    collection: (coll) => ({
      doc: (id) => docRef(coll, id === undefined ? newId() : id),
      add: async (data) => { const id = newId(); ops.push('add ' + coll); adds.push({ coll, id, data: plain(data) }); store.set(coll + '/' + id, plain(data)); return docRef(coll, id); },
      where: (f, o, v) => query(coll, [[f, o, v]]),
      get: async () => query(coll, []).get(),
    }),
  };
  return { db, store, adds, updates, ops };
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('1 · window.QuoteSupersede — the chain key and which revisions a refile supersedes', () => {
  it('chain key = the quote number minus its R suffix (R2, -R2, " (2)"), case-insensitive; revOf reads the suffix (0 for none)', () => {
    assert.equal(QS.chainBase('BKZZ261120-007R1'), 'BKZZ261120-007');
    assert.equal(QS.chainBase('bkzz261120-007-R12 (2)'), 'BKZZ261120-007');
    assert.equal(QS.chainBase('BKZZ261120-007'), 'BKZZ261120-007');
    assert.deepEqual([QS.revOf('X-007R3'), QS.revOf('X-007-R2'), QS.revOf('X-007')], [3, 2, 0]);
    assert.deepEqual(plain(QS.chainNumbers('X-007R2')), ['X-007', 'X-007R1', 'X-007-R1', 'X-007R2', 'X-007-R2']);
    assert.equal(QS.chainNumbers('X-007R99').length <= 30, true, 'a Firestore `in` takes 30 values');
  });
  const base = (id, no, over) => Object.assign({ id, quoteNumber: no, clientName: 'Mira Santos', status: 'pending_approval', approvalStatus: 'pending_review', createdAt: ts(100) }, over || {});
  it('supersedes the OLDER revisions of the same chain only: never a parallel chain, a newer revision, a won / lost / rejected quote, a draft, or one already superseded', () => {
    const fresh = { id: 'new', quoteNumber: 'BKZZ-007R3' };
    const c = [
      base('r0', 'BKZZ-007'), base('r1', 'BKZZ-007R1', { status: 'filed', approvalStatus: 'approved' }), base('r2', 'BKZZ-007R2', { status: 'needs_revision', approvalStatus: 'needs_revision' }),
      base('same', 'BKZZ-007R3'),                         // the same number filed again earlier: older
      base('r4', 'BKZZ-007R4'),                           // newer: never
      base('par', 'BKZZ-008R1'),                          // the same client's PARALLEL chain: never
      base('won', 'BKZZ-007R1', { salesOrderId: 'so1', status: 'filed' }), base('lost', 'BKZZ-007R1', { status: 'lost' }), base('rej', 'BKZZ-007R1', { status: 'rejected', approvalStatus: 'rejected' }),
      base('draft_u1', 'BKZZ-007R1', { status: 'draft' }), base('gone', 'BKZZ-007R1', { status: 'superseded', approvalStatus: 'superseded', supersededBy: 'x' }), base('new', 'BKZZ-007R3'),
    ];
    assert.deepEqual(QS.olderRevisions(fresh, c).map((q) => q.id).sort(), ['r0', 'r1', 'r2', 'same']);
    assert.deepEqual(plain(QS.olderRevisions({ id: 'n', quoteNumber: '' }, c)), [], 'an unnumbered quote is its own chain');
  });
  it('the quote patch: status + approvalStatus superseded, supersededBy / ByNumber / At, the previous state kept; an APPROVED revision keeps approvalStatus "approved" (the price gate and rules C3 read it)', () => {
    const p = plain(QS.quotePatch({ status: 'pending_approval', approvalStatus: 'pending_review' }, { id: 'new', quoteNumber: 'BKZZ-007R2' }, { __ts: true }));
    assert.deepEqual(p, { status: 'superseded', approvalStatus: 'superseded', supersededBy: 'new', supersededByNumber: 'BKZZ-007R2', supersededAt: { __ts: true },
      supersededPrevStatus: 'pending_approval', supersededPrevApprovalStatus: 'pending_review' });
    const a = plain(QS.quotePatch({ status: 'filed', approvalStatus: 'approved' }, { id: 'new', quoteNumber: 'BKZZ-007R2' }, 1));
    assert.equal(a.status, 'superseded'); assert.equal('approvalStatus' in a, false); assert.equal(a.supersededBy, 'new');
    assert.deepEqual(plain(QS.requestPatch('new', 1)), { status: 'superseded', supersededBy: 'new', supersededAt: 1 });
  });
  it('isPendingApproval: pending review and NOT superseded', () => {
    assert.equal(QS.isPendingApproval({ approvalStatus: 'pending_review', status: 'pending_approval' }), true);
    assert.equal(QS.isPendingApproval({ approvalStatus: 'superseded', status: 'superseded' }), false);
    assert.equal(QS.isPendingApproval({ approvalStatus: 'pending_review', status: 'pending_approval', supersededBy: 'x' }), false);
  });
});

describe('1b · planMigration — the one-time sweep as data', () => {
  const q = (coll, id, no, over) => Object.assign({ coll, id, quoteNumber: no, clientName: 'Mira Santos', status: 'pending_approval', approvalStatus: 'pending_review', createdBy: 'u-sales', agentName: 'Sales Tester', total: 50321, createdAt: ts(100) }, over || {});
  const quotes = [
    q('bk_quotes', 'a1', 'BKZZ-001R1', { status: 'filed', approvalStatus: 'approved', createdAt: ts(10) }),   // approved, then a new revision waits
    q('bk_quotes', 'a2', 'BKZZ-001R2', { createdAt: ts(20) }),
    q('bk_quotes', 'b1', 'BKZZ-002', { createdAt: ts(10) }),                                                    // two pending revisions: b1 stale
    q('bk_quotes', 'b2', 'BKZZ-002R1', { createdAt: ts(20) }),
    q('bk_quotes', 'c1', 'BKZZ-003R1', { clientName: 'Edwin Testa', total: 47321 }),                           // pending, NO request: backfill
    q('bk_quotes', 'p1', 'BKZZ-004', { clientName: 'Lara Cruzado' }), q('bk_quotes', 'p2', 'BKZZ-005', { clientName: 'lara  cruzado' }),   // parallel
    q('bs_quotes', 's1', 'BKZZ-002', { createdAt: ts(5) }),                                                    // another collection: its own chain
    q('bk_quotes', 'draft_u1', 'BKZZ-003R2', { status: 'draft' }),
  ];
  const requests = [
    { id: 'rqA2', type: 'bs_quote', status: 'pending', quoteId: 'a2', quoteColl: 'bk_quotes' },
    { id: 'rqB1', type: 'bs_quote', status: 'pending', quoteId: 'b1', quoteColl: 'bk_quotes' },
    { id: 'rqB2', type: 'bs_quote', status: 'pending', quoteId: 'b2', quoteColl: 'bk_quotes' },
    { id: 'rqP1', type: 'bs_quote', status: 'pending', quoteId: 'p1', quoteColl: 'bk_quotes' }, { id: 'rqP1x', type: 'bs_quote', status: 'pending', quoteId: 'p1', quoteColl: 'bk_quotes' },
    { id: 'rqP2', type: 'bs_quote', status: 'pending', quoteId: 'p2', quoteColl: 'bk_quotes' },
    { id: 'rqS1', type: 'bs_quote', status: 'pending', quoteId: 's1', quoteColl: 'bs_quotes' },
  ];
  const plan = plain(QS.planMigration(quotes, requests));
  it('supersedes each stale older revision (approved or pending) under the newest of its chain, per collection', () => {
    assert.deepEqual(plan.supersede.map((s) => [s.id, s.by]).sort(), [['a1', 'a2'], ['b1', 'b2']]);
  });
  it('closes the pending requests of the superseded quotes only', () => {
    assert.deepEqual(plan.closeRequests.map((r) => [r.id, r.by]), [['rqB1', 'b2']]);
  });
  it('backfills ONE request for each newest-revision pending quote that has none (never a draft, never a superseded one)', () => {
    assert.deepEqual(plan.backfill.map((b) => b.id), ['c1']);
    assert.deepEqual([plan.backfill[0].coll, plan.backfill[0].quoteNumber, plan.backfill[0].clientName, plan.backfill[0].total, plan.backfill[0].createdBy], ['bk_quotes', 'BKZZ-003R1', 'Edwin Testa', 47321, 'u-sales']);
  });
  it('lists duplicate pending requests and a client\'s PARALLEL chains, and supersedes neither', () => {
    assert.deepEqual(plan.duplicates, [{ quoteId: 'p1', requestIds: ['rqP1', 'rqP1x'] }]);
    const lara = plan.parallel.find((p) => p.client.toLowerCase() === 'lara cruzado');
    assert.deepEqual(lara.chains.map((c) => c.id).sort(), ['p1', 'p2']);
    assert.equal(plan.supersede.some((s) => ['p1', 'p2'].includes(s.id)), false);
  });
  it('is idempotent: re-planned after it ran, nothing is left to do', () => {
    const after = quotes.map((x) => { const s = plan.supersede.find((y) => y.id === x.id); return s ? Object.assign({}, x, plain(QS.quotePatch(x, { id: s.by, quoteNumber: s.byNumber }, 1))) : x; });
    const reqs = requests.filter((r) => !plan.closeRequests.some((c) => c.id === r.id)).concat([{ id: 'rqC1', type: 'bs_quote', status: 'pending', quoteId: 'c1', quoteColl: 'bk_quotes' }]);
    const again = plain(QS.planMigration(after, reqs));
    assert.deepEqual([again.supersede.length, again.closeRequests.length, again.backfill.length], [0, 0, 0]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('2 · the builder bridge (js/app.js, listener lifted whole)', () => {
  const LISTENER = (() => {
    const start = APP.indexOf("window.addEventListener('message', async (e) => {", APP.indexOf('Quote Builder iframe → Firestore bridge'));
    const end = APP.indexOf('\n});', start);
    return APP.slice(start, end + 4);
  })();
  const CODE = [cfgPiece('quoteApprovalRefOf'), piece(APP, /^const QB_SOURCE_REF_RE = .*;$/m, 'QB_SOURCE_REF_RE'),
    ...['_qbCleanSourceRef', '_qbCleanEstimateCheck', '_qbCleanApprovalWhy', '_qbCleanPriceCheck', '_qbChainQuotes', '_qbRevOf', '_qbGateText', '_qbFiguresNote', '_qbChainGate', '_qbSupersedeOlder', '_qbFileForApproval'].map(appFn),
    piece(SVC, /^window\.QuoteThread = \{[\s\S]*?\n\};/m, 'window.QuoteThread'), LISTENER].join('\n');

  function makeBridge(opts) {
    opts = opts || {};
    const D = makeDb(opts);
    const FRAME = {}, listeners = [], toasts = [], notified = [];
    const boom = async () => { throw new Error('best-effort step failed'); };
    const win = { location: { origin: ORIGIN }, addEventListener: (t, f) => { if (t === 'message') listeners.push(f); }, QUOTE_COLLECTIONS: ['bk_quotes', 'bs_quotes'], quoteCollectionFor: (co) => (co === 'BS' ? 'bs_quotes' : 'bk_quotes'),
      quoteStateFields: (s) => ({ filed: { status: 'filed', approvalStatus: 'filed' }, pending_approval: { status: 'pending_approval', approvalStatus: 'pending_review' }, approved: { status: 'filed', approvalStatus: 'approved' } })[s],
      Clients: { upsertFromQuote: async () => 'client_1' }, linkQuoteToRequest: opts.breakAfter ? boom : async () => true, fmtN2: (n) => String(n), logAudit: () => {},
      showQuoteApprovalLink: () => {}, resyncPublicQuoteMirror: async () => {}, qbSaveCostSidecar: async () => {} };
    const ctx = vm.createContext({ window: win, db: D.db, console: { log() {}, error() {}, warn() {} }, Date,
      document: { getElementById: (id) => (id === 'qb-frame' ? { contentWindow: FRAME } : null) }, firebase: { firestore: { FieldValue: FV } },
      currentUser: { uid: opts.uid || 'u-sales', email: 'sales@example.test' }, userProfile: { displayName: 'Sales Tester' }, currentRole: opts.role || 'employee',
      Notifs: { showToast: (m, t) => toasts.push({ m, t }), success: (m) => toasts.push({ m, t: 'success' }), sendToOwner: opts.breakAfter ? boom : async (n) => { notified.push(plain(n)); } },
      dbCacheInvalidate: () => {}, saveCostSidecar: async () => {}, deleteCostSidecar: async () => {} });
    vm.runInContext(PG_SRC, ctx);
    vm.runInContext(SF_SRC, ctx);
    vm.runInContext(CODE, ctx);
    const send = async (type, payload, extra) => { await listeners[0]({ origin: ORIGIN, source: FRAME, data: Object.assign({ type, payload }, extra || {}) }); };
    return Object.assign(D, { win, toasts, notified, send });
  }
  const payload = (over) => Object.assign({ company: 'BK', quoteNumber: 'BKZZ261120-007R1', clientName: 'Edwin Testa', total: 47321, grandTotal: 47321, items: [{ name: 'Sink', unitPrice: 47321, qty: 1 }], editableState: {} }, over || {});
  const quoteAdd = (S) => S.adds.find((a) => a.coll === 'bk_quotes');
  const reqAdd = (S) => S.adds.find((a) => a.coll === 'approval_requests');

  it('PROBLEM 1: a quote sent for approval is written in ONE batch with its approval request (quoteId, quoteColl, number, client, total, agent, pending)', async () => {
    const S = makeBridge();
    await S.send('QUOTE_APPROVAL_REQUESTED', payload());
    const q = quoteAdd(S), r = reqAdd(S);
    assert.ok(q && r, 'both written');
    assert.equal(S.ops.indexOf('batch commit') < S.ops.indexOf('add bk_quotes') && S.ops.indexOf('add bk_quotes') < S.ops.indexOf('add approval_requests'), true);
    assert.equal(S.ops.filter((o) => o === 'batch commit').length, 1);
    assert.deepEqual([q.data.status, q.data.approvalStatus], ['pending_approval', 'pending_review']);
    assert.deepEqual([r.data.type, r.data.quoteId, r.data.quoteColl, r.data.quoteNumber, r.data.clientName, r.data.total, r.data.agentId, r.data.status],
      ['bs_quote', q.id, 'bk_quotes', 'BKZZ261120-007R1', 'Edwin Testa', 47321, 'u-sales', 'pending']);
    assert.equal(q.data.rootQuoteId, q.id, 'a first filing is its own chain root, set in the same write');
    assert.equal(S.adds.filter((a) => a.coll === 'approval_requests').length, 1, 'exactly one request');
  });
  it('PROBLEM 1: every best-effort step after the write failing (request link, notification) never leaves the quote without its request', async () => {
    const S = makeBridge({ breakAfter: true });
    await S.send('QUOTE_APPROVAL_REQUESTED', payload());
    assert.ok(quoteAdd(S) && reqAdd(S));
    assert.equal(reqAdd(S).data.quoteId, quoteAdd(S).id);
  });
  it('PROBLEM 1: a refused batch writes NEITHER (no pending quote without its request) and says so', async () => {
    const S = makeBridge({ failBatch: true });
    await S.send('QUOTE_APPROVAL_REQUESTED', payload());
    assert.equal(S.adds.length, 0);
    assert.ok(S.toasts.some((t) => t.t === 'error' && /NOT saved/.test(t.m)));
  });
  it('the request carries no undefined field when the builder sent no number or client (Firestore would refuse the write)', async () => {
    const S = makeBridge();
    await S.send('QUOTE_APPROVAL_REQUESTED', payload({ quoteNumber: undefined, clientName: undefined }));
    const r = reqAdd(S).data;
    assert.deepEqual([r.quoteNumber, r.clientName], ['', '']);
  });

  const chain = () => ({
    'bk_quotes/qOLD1': { company: 'BK', quoteNumber: 'BKZZ261120-007', clientName: 'Edwin Testa', createdBy: 'u-sales', status: 'pending_approval', approvalStatus: 'pending_review', total: 50321, createdAt: ts(10) },
    'approval_requests/rqOLD1': { type: 'bs_quote', quoteId: 'qOLD1', quoteColl: 'bk_quotes', status: 'pending', agentId: 'u-sales' },
    'approval_requests/rqOLD0': { type: 'bs_quote', quoteId: 'qOLD1', quoteColl: 'bk_quotes', status: 'rejected', agentId: 'u-sales' },   // an earlier, decided request: left as it is
    'bk_quotes/qPAR': { company: 'BK', quoteNumber: 'BKZZ261120-008', clientName: 'Edwin Testa', createdBy: 'u-sales', status: 'pending_approval', approvalStatus: 'pending_review', total: 61321, createdAt: ts(11) },
    'approval_requests/rqPAR': { type: 'bs_quote', quoteId: 'qPAR', quoteColl: 'bk_quotes', status: 'pending', agentId: 'u-sales' },
  });
  for (const role of ['employee', 'manager']) {
    it(`PROBLEM 2 (${role}): sending R1 for approval supersedes the older revision and closes its pending request; the client's PARALLEL chain is untouched`, async () => {
      const S = makeBridge({ docs: chain(), role });
      await S.send('QUOTE_APPROVAL_REQUESTED', payload());
      const fresh = quoteAdd(S).id;
      const old = S.store.get('bk_quotes/qOLD1');
      assert.deepEqual([old.status, old.approvalStatus, old.supersededBy, old.supersededByNumber], ['superseded', 'superseded', fresh, 'BKZZ261120-007R1']);
      assert.deepEqual(old.supersededAt, { __ts: true });
      assert.deepEqual([S.store.get('approval_requests/rqOLD1').status, S.store.get('approval_requests/rqOLD1').supersededBy], ['superseded', fresh]);
      assert.equal(S.store.get('approval_requests/rqOLD0').status, 'rejected', 'only PENDING requests close');
      assert.equal(S.store.get('bk_quotes/qPAR').approvalStatus, 'pending_review');
      assert.equal(S.store.get('approval_requests/rqPAR').status, 'pending');
      assert.equal(S.store.get('approval_requests/' + reqAdd(S).id).status, 'pending', 'the new request stays pending');
    });
  }
  it('PROBLEM 2: FILING a revision (no approval needed) supersedes too; an approved older revision keeps approvalStatus "approved" for the price gate', async () => {
    const docs = chain();
    docs['bk_quotes/qOLD1'] = Object.assign(docs['bk_quotes/qOLD1'], { status: 'filed', approvalStatus: 'approved' });
    const S = makeBridge({ docs });
    await S.send('QUOTE_FILED', payload());
    const old = S.store.get('bk_quotes/qOLD1');
    assert.deepEqual([old.status, old.approvalStatus, old.supersededBy], ['superseded', 'approved', quoteAdd(S).id]);
  });
  it('a supersede that fails never fails the filing (best-effort; the one-time sweep catches it)', async () => {
    const S = makeBridge({ docs: chain(), failUpdate: (coll, id) => id === 'qOLD1' });
    await S.send('QUOTE_APPROVAL_REQUESTED', payload());
    assert.ok(quoteAdd(S) && reqAdd(S));
    assert.equal(S.store.get('approval_requests/rqOLD1').status, 'pending', 'its request stays until the quote itself is superseded');
    assert.ok(S.toasts.some((t) => t.t === 'success'));
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('3 · a superseded quote drops out of the pending lists and cannot be decided', () => {
  it('isQuoteOpen (js/config.js) is false for a superseded quote', () => {
    const line = piece(CONFIG, /^window\.isQuoteOpen = .*$/m, 'isQuoteOpen');
    const w = { isQuoteWon: () => false, isQuoteLost: () => false }; const ctx = vm.createContext({ window: w }); vm.runInContext(line, ctx);
    assert.equal(w.isQuoteOpen({ status: 'superseded', approvalStatus: 'approved' }), false);
    assert.equal(w.isQuoteOpen({ status: 'superseded', approvalStatus: 'superseded' }), false);
    assert.equal(w.isQuoteOpen({ status: 'filed', approvalStatus: 'filed' }), true);
  });
  it('the Approvals screen lists approval_requests with status "pending" only, so a closed (superseded) request is gone', () => {
    assert.match(APPROVALS, /_apq\('Quote \/ ROA', 'roa', 'approval_requests-pending',\s+db\.collection\('approval_requests'\)\.where\('status','==','pending'\)\)/);
  });
  it('decideQuoteApproval refuses a superseded quote (no write) and names the newer revision', async () => {
    const CODE = piece(APPROVALS, /^const _qaInFlight = new Set\(\);[\s\S]*?\nwindow\.decideQuoteApproval = decideQuoteApproval;/m, 'decideQuoteApproval');
    const D = makeDb({ docs: { 'bk_quotes/q1': { status: 'superseded', approvalStatus: 'superseded', supersededBy: 'q2', supersededByNumber: 'BKZZ-007R2', quoteNumber: 'BKZZ-007R1' } } });
    const toasts = [];
    const win = { quoteStateFields: () => ({}), syncQuoteStatusToRequest: async () => true, QuoteThread: { add: async () => ({ ok: true }) }, quoteApprovalRefOf: () => 'bk.x', logAudit: () => {}, invalidateBsQuotesCache: () => {}, PriceGate: null };
    const ctx = vm.createContext({ window: win, db: D.db, firebase: { firestore: { FieldValue: FV } }, console: { log() {}, warn() {}, error() {} }, Date,
      currentUser: { uid: 'u-neil' }, userProfile: { displayName: 'Neil Test' }, currentRole: 'president', navigator: { onLine: true },
      Notifs: { showToast: (m) => toasts.push(m), success() {}, error() {}, send: async () => {} }, dbCacheInvalidate: () => {} });
    vm.runInContext(CODE, ctx);
    const r = plain(await win.decideQuoteApproval({ coll: 'bk_quotes', quoteId: 'q1', action: 'approve' }));
    assert.deepEqual([r.ok, r.reason, r.state], [false, 'state', 'superseded']);
    assert.equal(D.updates.length, 0);
    assert.match(toasts[0], /newer revision of this quote was filed \(BKZZ-007R2\)/);
  });
  it('the quote review page shows a superseded quote as "Superseded", never as pending', () => {
    const QA = read('js/screens/quote-approval.js');
    assert.match(QA, /if \(st === 'superseded' \|\| ap === 'superseded' \|\| q\.supersededBy\) return 'superseded';[^\n]*\n\s*if \(st === 'withdrawn' \|\| ap === 'withdrawn'\) return 'withdrawn';[^\n]*\n\s*if \(ap === 'pending_review'/);   // 2026-12-07: withdrawn sits between them
    assert.match(read('js/ui-status-meta.js'), /\{ id: 'superseded',\s+label: 'Superseded'/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('4 · window.runQuoteSupersedeMigration (js/migrations.js)', () => {
  const CODE = piece(MIG, /^window\.runQuoteSupersedeMigration = async function[\s\S]*?\n\};/m, 'runQuoteSupersedeMigration');
  const docs = () => ({
    'bk_quotes/a1': { quoteNumber: 'BKZZ-001', clientName: 'Mira Santos', status: 'pending_approval', approvalStatus: 'pending_review', createdBy: 'u-sales', createdAt: ts(10) },
    'bk_quotes/a2': { quoteNumber: 'BKZZ-001R1', clientName: 'Mira Santos', status: 'pending_approval', approvalStatus: 'pending_review', createdBy: 'u-sales', createdAt: ts(20) },
    'approval_requests/r1': { type: 'bs_quote', status: 'pending', quoteId: 'a1', quoteColl: 'bk_quotes' },
    'approval_requests/r2': { type: 'bs_quote', status: 'pending', quoteId: 'a2', quoteColl: 'bk_quotes' },
    'bk_quotes/c1': { quoteNumber: 'BKZZ-003R1', clientName: 'Edwin Testa', status: 'pending_approval', approvalStatus: 'pending_review', createdBy: 'u-sales', agentName: 'Sales Tester', total: 47321, reviewRequestedAt: ts(30), createdAt: ts(30) },
  });
  function run(opts, president) {
    const D = makeDb({ docs: docs() });
    const win = {};
    const ctx = vm.createContext({ window: win, db: D.db, firebase: { firestore: { FieldValue: FV } }, console, currentUser: { uid: 'u-neil' }, isPresident: () => president !== false, dbCacheInvalidate: () => {} });
    vm.runInContext(read('js/money-core.js'), ctx); vm.runInContext(SF_SRC, ctx); vm.runInContext(CODE, ctx);
    return { D, go: () => win.runQuoteSupersedeMigration(opts) };
  }
  it('the DRY RUN (the default) writes nothing and returns the plan', async () => {
    const { D, go } = run();
    const r = plain(await go());
    assert.equal(r.dryRun, true);
    assert.deepEqual([r.plan.supersede.map((s) => s.id), r.plan.closeRequests.map((c) => c.id), r.plan.backfill.map((b) => b.id)], [['a1'], ['r1'], ['c1']]);
    assert.equal(D.updates.length + D.adds.length, 0);
  });
  it('the run applies it: the stale revision superseded, its request closed, the missing request created (pending, the quote\'s own agent and time)', async () => {
    const { D, go } = run({ dryRun: false });
    const r = plain(await go());
    assert.deepEqual(r.applied, { superseded: 1, requestsClosed: 1, backfilled: 1 }); assert.deepEqual(r.errors, []);
    assert.equal(D.store.get('bk_quotes/a1').status, 'superseded'); assert.equal(D.store.get('bk_quotes/a1').supersededBy, 'a2');
    assert.equal(D.store.get('approval_requests/r1').status, 'superseded'); assert.equal(D.store.get('approval_requests/r2').status, 'pending');
    const b = D.adds.find((a) => a.coll === 'approval_requests').data;
    assert.deepEqual([b.type, b.quoteId, b.quoteColl, b.status, b.agentId, b.agentName, b.total], ['bs_quote', 'c1', 'bk_quotes', 'pending', 'u-sales', 'Sales Tester', 47321]);
    assert.deepEqual(b.createdAt, ts(30));
  });
  it('the President only', async () => {
    const { go } = run({}, false);
    await assert.rejects(go, /President only/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('5 · firestore.rules — the filer may close the older revision\'s request, and nothing else', () => {
  const R = RULES.replace(/\/\/[^\n]*/g, '');
  const at = R.indexOf('match /approval_requests/{docId}');
  const BLOCK = R.slice(at, R.indexOf('match /signup_requests/', at)).replace(/\s+/g, ' ');
  it('supersedeByFilerOk: bs_quote, pending -> superseded, only status / supersededBy / supersededAt, the newer quote exists in the same collection and is the caller\'s', () => {
    const fn = BLOCK.slice(BLOCK.indexOf('function supersedeByFilerOk()'), BLOCK.indexOf('allow update'));
    for (const re of [/resource\.data\.get\('type', ''\) == 'bs_quote'/, /resource\.data\.get\('status', ''\) == 'pending'/, /request\.resource\.data\.get\('status', ''\) == 'superseded'/,
      /affectedKeys\(\)\.hasOnly\(\['status', 'supersededBy', 'supersededAt'\]\)/, /coll in \['bk_quotes', 'bs_quotes'\]/, /by != resource\.data\.get\('quoteId', ''\)/,
      /exists\(\/databases\/\$\(database\)\/documents\/\$\(coll\)\/\$\(by\)\)/, /get\(\/databases\/\$\(database\)\/documents\/\$\(coll\)\/\$\(by\)\)\.data\.get\('createdBy', ''\) == request\.auth\.uid/]) assert.match(fn, re);
  });
  it('is OR-ed into update beside the admin arms, which are unchanged; create and delete are unchanged', () => {
    assert.match(BLOCK, /allow update: if isAuth\(\) && \( isSeniorAdmin\(\) \|\| \(isAdmin\(\) && resource\.data\.get\('type', ''\) in \['signup', 'attendance', 'submission', 'review-task', 'leave'\]\) \|\| supersedeByFilerOk\(\) \|\| withdrawByFilerOk\(\) \);/);   // 2026-12-07: the sender's withdraw arm beside it
    assert.match(BLOCK, /allow delete: if isAuth\(\) && isAdmin\(\);/);
    assert.match(BLOCK, /request\.resource\.data\.get\('status', ''\) == 'pending' && request\.resource\.data\.get\('type', ''\) in \['bs_quote'\]/);
  });
});
