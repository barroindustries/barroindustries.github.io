// tests/rules-security-2026-12-06.test.mjs — security review 2026-12-06 (owner "Yes, start rule fixes").
//   1. Sign-ups: an Auth account nobody approved no longer gets a default 'employee' profile (functions).
//   2. Pushes: only a staff profile may write a notification to someone else's inbox.
//   3. _counters can't be deleted (a delete reset employee / worker numbering).
//   4. quote_costs: worker logins held to their own sidecars, like agents (office staff only, 2026-11-20).
//   5. clients: office staff write; anyone else may only stamp stage 'won'.
//   6. order_tracking (public page): staff move the status; only an admin rewrites the rest.
//   7. Bare `isAuth()` creates now need a staff profile.
// Sales orders / job orders are deliberately NOT narrowed: production reads them (owner ruling 2026-11-20).
// Textual pins (no Java here -> no emulator), same block() helper as the other rules suites.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const RULES = read('firestore.rules').replace(/\/\/[^\n]*/g, '');
const flat = (s) => s.replace(/\s+/g, ' ').trim();
function block(head, src = RULES) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `block not found: ${head}`);
  let depth = 0;
  for (let i = src.indexOf('{', at + head.length); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('unbalanced');
}
// Every `allow <ops>: <cond>;` statement in a block whose op list includes `op`.
function allows(blk, op) {
  const out = [];
  for (const m of blk.matchAll(/allow ([a-z, ]+):([\s\S]*?);/g)) {
    if (m[1].split(',').map((s) => s.trim()).includes(op)) out.push(flat(m[2]));
  }
  return out;
}
function jsFiles(dir = 'js', out = []) {
  for (const e of fs.readdirSync(new URL('../' + dir, import.meta.url), { withFileTypes: true })) {
    if (e.isDirectory()) { if (e.name !== 'vendor') jsFiles(`${dir}/${e.name}`, out); }
    else if (e.name.endsWith('.js')) out.push(`${dir}/${e.name}`);
  }
  return out;
}

describe('1. sign-up: no default profile for an account nobody approved', () => {
  const FN = read('functions/index.js');
  const start = FN.indexOf('exports.createUserDocOnAuthCreate');
  const body = FN.slice(start, FN.indexOf('\n});', start));
  it('the trigger never mints a role or an employee id itself', () => {
    assert.ok(start > 0);
    assert.doesNotMatch(body, /role:\s*'employee'/);
    assert.doesNotMatch(body, /nextEmployeeNumber/);
    assert.doesNotMatch(body, /counterRef/);
  });
  it('an unapproved account is disabled, after the transaction, and a retry starts clean', () => {
    assert.match(body, /pathB = true;/);
    assert.match(body, /runTransaction\(async \(t\) => \{\s*pathB = false;/);
    assert.match(body, /if \(pathB\) \{[\s\S]*admin\.auth\(\)\.updateUser\(user\.uid, \{ disabled: true \}\)/);
  });
  it('Path A (approved sign-up placeholder) still adopts the placeholder', () => {
    assert.match(body, /t\.set\(userRef, buildAdoptedUserDoc\(/);
  });
  it('no browser code creates Auth accounts (every route writes users/{uid} first, server-side)', () => {
    const offenders = jsFiles().filter((f) => /\.createUserWithEmailAndPassword\(/.test(read(f)));
    assert.deepEqual(offenders, []);
  });
});

describe('2. notifications: the sender must be a staff profile', () => {
  it('create needs hasProfile() and keeps senderUid == auth.uid', () => {
    const [c] = allows(block('match /notifications/{uid}/{document=**}'), 'create');
    assert.ok(c.startsWith('if isAuth() && hasProfile()'), c);
    assert.match(c, /senderUid', ''\) == request\.auth\.uid$/);
  });
});

describe('3. _counters: create/update only, never delete', () => {
  const b = block('match /_counters/{docId}');
  it('delete is false and the write branch no longer accepts a null resource', () => {
    assert.deepEqual(allows(b, 'delete'), ['if false']);
    assert.equal(allows(b, 'write').length, 0);
    assert.doesNotMatch(b, /request\.resource == null/);
  });
  it('updates stay monotonic', () => {
    const [u] = allows(b, 'update');
    assert.match(u, /request\.resource\.data\.get\('count', 0\) >= resource\.data\.get\('count', 0\)/);
  });
  it('no client code deletes a counter', () => {
    const offenders = jsFiles().filter((f) => /collection\('_counters'\)\.doc\([^)]*\)\.delete\(/.test(read(f)));
    assert.deepEqual(offenders, []);
  });
});

describe('4. quote_costs: office staff company-wide, everyone else only their own', () => {
  const b = block('match /quote_costs/{id}');
  it('every op keys off isOfficeStaff(), not just the agent role', () => {
    assert.doesNotMatch(b, /getRole\(\) != 'agent'/);
    for (const op of ['read', 'create', 'update', 'delete']) {
      const [r] = allows(b, op);
      assert.match(r, /isOfficeStaff\(\) \|\|/, `${op}: ${r}`);
    }
  });
});

describe('5. clients: office staff write; others may only mark a client Won', () => {
  const b = block('match /clients/{docId}');
  it('create needs office staff', () => {
    const creates = allows(b, 'create');
    assert.equal(creates.length, 1);
    assert.match(creates[0], /hasProfile\(\) && isOfficeStaff\(\)/);
  });
  it('the non-office update branch touches only stage/updatedAt and only to won', () => {
    const ups = allows(b, 'update');
    assert.equal(ups.length, 2);
    const other = ups.find((u) => !/isOfficeStaff/.test(u));
    assert.match(other, /affectedKeys\(\)\.hasOnly\(\['stage', 'updatedAt'\]\)/);
    assert.match(other, /get\('stage', ''\) == 'won'/);
  });
  it('the two non-office client writers only send stage + updatedAt', () => {
    for (const f of ['js/screens/production.js', 'js/departments.js']) {
      const src = read(f);
      assert.match(src, /collection\('clients'\)\.doc\(cid\)\.update\(\{ stage:'won', updatedAt: firebase\.firestore\.FieldValue\.serverTimestamp\(\) \}\)/, f);
    }
  });
});

describe('6. order_tracking: staff move the status, only an admin rewrites the page', () => {
  const b = block('match /order_tracking/{token}');
  const [u] = allows(b, 'update');
  it('update is no longer open to every profile', () => {
    assert.notEqual(u, 'if isAuth() && hasProfile()');
    assert.match(u, /isAdmin\(\)/);
    assert.match(u, /isOfficeStaff\(\) && request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['status', 'stageStamps', 'paid', 'balance', 'updatedAt'\]\)/);
    assert.match(u, /\|\| request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['status', 'stageStamps', 'updatedAt'\]\)/);
    assert.match(u, /isBoundedString\(request\.resource\.data\.get\('status', ''\), 40\)/);
  });
  it('get stays public and list stays closed', () => {
    assert.deepEqual(allows(b, 'get'), ['if true']);
    assert.deepEqual(allows(b, 'list'), ['if false']);
  });
  it('every syncOrderTracking patch fits the staff allow-list (status / paid / balance)', () => {
    const keys = new Set();
    for (const f of jsFiles()) {
      for (const m of read(f).matchAll(/syncOrderTracking\([^,]+,\s*\{([^}]*)\}/g)) {
        for (const k of m[1].matchAll(/([A-Za-z_]+)\s*:/g)) keys.add(k[1]);
      }
    }
    assert.ok(keys.size > 0);
    for (const k of keys) assert.ok(['status', 'paid', 'balance'].includes(k), `unexpected tracking key ${k}`);
  });
  it('production (worker logins) only ever sends status', () => {
    const src = read('js/screens/production.js');
    const calls = [...src.matchAll(/syncOrderTracking\([^,]+,\s*\{([^}]*)\}/g)].map((m) => flat(m[1]));
    assert.ok(calls.length >= 2);
    for (const c of calls) assert.match(c, /^status:[A-Za-z_]+$/, c);
  });
});

describe('7. bare creates need a staff profile', () => {
  const cases = [
    ['match /projects/{docId}', 'if isAuth() && hasProfile()'],
    ['match /it_tickets/{docId}', 'if isAuth() && hasProfile()'],
    ['match /suggestions/{docId}', 'if isAuth() && hasProfile()'],
  ];
  for (const [head, want] of cases) {
    it(head, () => assert.deepEqual(allows(block(head), 'create'), [want]));
  }
  it('sales_orders / job_projects creates need a profile (reads unchanged: production needs them)', () => {
    assert.match(allows(block('match /sales_orders/{docId}'), 'create')[0], /^if isAuth\(\) && hasProfile\(\) && request\.resource\.data\.createdBy == request\.auth\.uid/);
    assert.match(allows(block('match /job_projects/{docId}'), 'create')[0], /^if isAuth\(\) && hasProfile\(\) && request\.resource\.data\.createdBy == request\.auth\.uid/);
    assert.equal(allows(block('match /sales_orders/{docId}'), 'read')[0], 'if isAuth() && ( resource.data.createdBy == request.auth.uid || hasProfile() )');
  });
  it('no create rule anywhere is a bare `if isAuth()`', () => {
    for (const m of RULES.matchAll(/allow ([a-z, ]+):\s*if isAuth\(\)\s*;/g)) {
      assert.ok(!m[1].includes('create') && !m[1].includes('write'), `bare signed-in ${m[1]} remains`);
    }
  });
});
