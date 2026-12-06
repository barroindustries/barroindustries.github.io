// tests/offline-wipe-2026-12-06.test.mjs — security review 2026-12-06: Sign Out wipes the device's offline
// Firestore copy. Persistence (js/firebase-config.js) keeps every document the user read in IndexedDB; before
// this, signing out left it there for the next person on a shared phone or PC.
//   - window.wipeOfflineCache stops Firestore, clears persistence, reloads (behaviour run below on a stand-in db)
//   - js/app.js calls it only when a bootstrapped session ends (not a signed-out page load, not the wrong-portal gate)
//   - the inactivity / force-logout notices ride across the reload and showLogin() shows them
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const FC = read('js/firebase-config.js');
const APP = read('js/app.js');

function wipeSource() {
  const at = FC.indexOf('window.wipeOfflineCache = async function');
  assert.ok(at > 0, 'wipeOfflineCache moved — update this test');
  const end = FC.indexOf('\n};', at);
  return FC.slice(at, end + 3);
}
function harness({ terminateFails = false, clearFails = false } = {}) {
  const calls = [];
  const store = new Map();
  const ctx = {
    window: {},
    console: { warn: (...a) => calls.push('warn:' + String(a[0]).slice(0, 40)) },
    db: {
      terminate: async () => { calls.push('terminate'); if (terminateFails) throw Object.assign(new Error('x'), { code: 'internal' }); },
      clearPersistence: async () => { calls.push('clear'); if (clearFails) throw Object.assign(new Error('x'), { code: 'failed-precondition' }); },
    },
    location: { reload: () => calls.push('reload') },
    sessionStorage: { setItem: (k, v) => store.set(k, v), getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k) },
    String,
  };
  vm.createContext(ctx);
  vm.runInContext(wipeSource(), ctx);
  return { ctx, calls, store };
}

describe('wipeOfflineCache: stop, wipe, reload', () => {
  it('terminates first, then clears persistence, then reloads', async () => {
    const h = harness();
    await h.ctx.window.wipeOfflineCache();
    assert.deepEqual(h.calls, ['terminate', 'clear', 'reload']);
  });
  it('keeps the notice for after the reload (trimmed to 200 characters)', async () => {
    const h = harness();
    await h.ctx.window.wipeOfflineCache('Signed out due to inactivity.' + 'x'.repeat(400));
    assert.equal(h.store.get('bi-signout-notice').length, 200);
    assert.ok(h.store.get('bi-signout-notice').startsWith('Signed out due to inactivity.'));
  });
  it('no notice, nothing stored', async () => {
    const h = harness();
    await h.ctx.window.wipeOfflineCache('');
    assert.equal(h.store.has('bi-signout-notice'), false);
  });
  it('if Firestore will not stop, it does not reload or clear (the page keeps working) and can try again', async () => {
    const h = harness({ terminateFails: true });
    await h.ctx.window.wipeOfflineCache();
    assert.deepEqual(h.calls.filter((c) => !c.startsWith('warn')), ['terminate']);
    assert.equal(h.ctx.window._offlineWipeRunning, false);
  });
  it('another tab holding the copy: still reloads (Firestore is already stopped)', async () => {
    const h = harness({ clearFails: true });
    await h.ctx.window.wipeOfflineCache();
    assert.deepEqual(h.calls.filter((c) => !c.startsWith('warn')), ['terminate', 'clear', 'reload']);
  });
  it('runs once even if called twice', async () => {
    const h = harness();
    await Promise.all([h.ctx.window.wipeOfflineCache(), h.ctx.window.wipeOfflineCache()]);
    assert.deepEqual(h.calls, ['terminate', 'clear', 'reload']);
  });
});

describe('js/app.js: only a session that ran is wiped', () => {
  const at = APP.indexOf('    } else {\n      // A session that actually ran');
  const branch = APP.slice(at, APP.indexOf('\n  });\n});', at));
  it('endedSession is read before _bootstrappedUid is cleared', () => {
    assert.ok(at > 0, 'signed-out branch moved — update this test');
    assert.ok(branch.indexOf('const endedSession = _bootstrappedUid !== null;') < branch.indexOf('_bootstrappedUid = null;'));
  });
  it('the wipe runs after showSignedOut(), gated on endedSession, and hands over the notice once', () => {
    const show = branch.indexOf('showSignedOut();');
    const wipe = branch.indexOf('window.wipeOfflineCache(notice);');
    assert.ok(show > 0 && wipe > show);
    assert.match(branch, /if \(endedSession && typeof window\.wipeOfflineCache === 'function'\)/);
    assert.match(branch, /window\._signoutNotice = null;/);
  });
  it('the wrong-portal gate runs before a session is bootstrapped, so its error screen is not reloaded away', () => {
    assert.ok(APP.indexOf('// ── Login type gate') < APP.indexOf('_bootstrappedUid = user.uid;'));
  });
  it('inactivity and force-logout set the notice before signing out', () => {
    assert.match(APP, /window\._signoutNotice = 'Signed out due to inactivity\.';[^\n]*\n\s*auth\.signOut\(\);/);
    assert.match(APP, /window\._signoutNotice = 'You have been signed out by an administrator\.';[^\n]*\n\s*auth\.signOut\(\);/);
  });
  it('showLogin() shows the carried notice once and removes it', () => {
    const s = APP.slice(APP.indexOf('function showLogin() {'), APP.indexOf('function showSignedOut() {'));
    assert.match(s, /sessionStorage\.getItem\('bi-signout-notice'\)/);
    assert.match(s, /sessionStorage\.removeItem\('bi-signout-notice'\)/);
  });
});
