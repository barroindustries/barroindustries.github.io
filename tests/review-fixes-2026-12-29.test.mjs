// Review 2026-12-29 — the small fixes found by the architecture / security review.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const RULES = read('firestore.rules');
const fnBody = (src, head) => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf('\n    }', i)); };

function resync(existing) {
  const sales = read('js/screens/sales.js');
  const at = sales.indexOf('window.resyncPublicQuoteMirror = async function');
  const code = sales.slice(at, sales.indexOf('\n};', at) + 3);
  const writes = [];
  const ref = { get: async () => ({ exists: true, data: () => existing }), set: async (d) => { writes.push(d); } };
  const window = { resolveQuoteBrand: async () => ({ brand: {} }), buildPublicQuoteDoc: () => ({ total: 1, bankDetails: '' }) };
  vm.runInNewContext(code, { window, db: { collection: () => ({ doc: () => ref }) }, firebase: {} });
  return window.resyncPublicQuoteMirror('bk_quotes', 'q1', { shareToken: 'T' }).then((ok) => ({ ok, writes }));
}

describe('the client page of an accepted quote', () => {
  it('sharing again never rewrites it (it used to blank the deposit account)', async () => {
    const r = await resync({ clientResponse: { status: 'accepted' }, bankDetails: 'BDO 123', sharedAt: 1 });
    assert.equal(r.ok, true); assert.equal(r.writes.length, 0);
  });
  it('a page still open, or returned for changes, is refreshed as before', async () => {
    for (const status of ['pending', 'changes_requested']) {
      const r = await resync({ clientResponse: { status }, sharedAt: 1 });
      assert.equal(r.writes.length, 1); assert.equal(r.writes[0].clientResponse.status, status);
    }
  });
});

describe('offboarded staff', () => {
  it('every role / profile / department helper refuses users.removed', () => {
    for (const h of ['function getRole()', 'function hasProfile()', 'function isAccountAdminFlag()', 'function isFinanceDept()', 'function isDesignDept()',
      'function isPurchasingDept()', 'function isProductionDept()', 'function isHrDept()', 'function inDept(d)']) {
      assert.match(fnBody(RULES, h).split('\n    //')[0], /get\('removed', false\)/, h);
    }
  });
});

describe('generated passwords', () => {
  it('are 12 random characters, no name, no pattern', () => {
    const app = read('js/app.js'); const at = app.indexOf('function generatePassword()');
    const ctx = { crypto: webcrypto, Uint8Array }; vm.runInNewContext(app.slice(at, app.indexOf('\n}\n', at) + 3), ctx);
    const seen = new Set();
    for (let i = 0; i < 500; i++) { const p = ctx.generatePassword('Juan Dela Cruz'); assert.match(p, /^[2-9a-zA-Z]{4}-[2-9a-zA-Z]{4}-[2-9a-zA-Z]{4}$/); assert.ok(!/cruz/i.test(p)); seen.add(p); }
    assert.equal(seen.size, 500);
  });
});

describe('publishing', () => {
  it('the site is built only after the three gates pass', () => {
    const y = read('.github/workflows/pages.yml');
    assert.match(y, /gates:[\s\S]*node --test tests\/\*\.test\.mjs[\s\S]*ci-invariants\.sh[\s\S]*check-ui-wiring\.js/);
    assert.match(y, /\n  build:\n    needs: gates\n/);
  });
});
