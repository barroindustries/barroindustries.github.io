/* ═══════════════════════════════════════════════════
   BARRO INDUSTRIES — Core App v3
   app.js
═══════════════════════════════════════════════════ */
'use strict';

// ── State ──────────────────────────────────────────
let currentUser  = null;
let currentRole  = null;
let currentDepts = [];   // array — supports dual department
let currentPage  = 'dashboard';
let userProfile  = {};
// Handle for the mandatory-photo gate's deferred show, so signing out can cancel
// a pending one — see showLogin(). Without this the gate fired over the login
// screen and trapped the user there (2026-08-08).
let _reqPhotoTimer = 0;
// Never let the ERROR REPORTER be the thing that throws. Drive is a separate
// file; a failed eval or a stale cached asset can leave it missing this export,
// and every caller below is inside a catch block whose whole purpose is to
// recover. Falls back to a generic-but-honest message.
function _uploadErrMsg(err) {
  try {
    if (typeof Drive !== 'undefined' && Drive && typeof Drive.uploadErrorMessage === 'function') {
      return Drive.uploadErrorMessage(err);
    }
  } catch (_) {}
  return 'Upload failed — please try again.';
}
// Failed upload attempts this session, and whether the user took the escape
// hatch the second one unlocks. Both are per-session state, cleared alongside
// the rest of it in showLogin() — the policy is deferred, never waived.
let _reqPhotoFails    = 0;
let _reqPhotoDeferred = false;
let logoutTimer  = null;
let selectedLoginType = null; // 'admin' | 'employee' — set on login card click

// Role → login type mapping
const ROLE_TYPE_MAP = {
  president: 'admin', owner: 'admin', manager: 'admin', secretary: 'admin',
  // Finance (Accountant) is an employee-tier account everywhere else — employee
  // dashboard, employee sidebar/bottom nav — so it logs in via the Employee portal.
  employee:  'employee', agent: 'employee', finance: 'employee'
};
const LOGIN_TYPE_LABELS = { admin: 'Admin', employee: 'Employee' };

// ── Session lifecycle registry (Phase 65) ─────────
// Central place for anything tied to the signed-in session — timers, live
// listeners, DOM handlers — so sign-out (or a different user signing back in)
// can't leave stale work running in the background. Call addCleanup(fn) right
// after starting anything session-scoped; runCleanups() fires on every path
// that ends a session (explicit Sign Out, inactivity auto-logout, force-logout,
// and the auth.onAuthStateChanged null-user branch that catches all of them).
window.Session = {
  _cleanups: [],
  addCleanup(fn) { if (typeof fn === 'function') this._cleanups.push(fn); },
  runCleanups() {
    while (this._cleanups.length) {
      const fn = this._cleanups.pop();
      try { fn(); } catch (e) { console.warn('[Session.runCleanups]', e); }
    }
  }
};

// ── Session-boundary overlay reset (mobile window model, 2026-08) ──────────
// Sign-out is a session boundary, and it was the ONE boundary the Overlay stack
// never heard about. showLogin() only unhides #login-screen and hides
// #app-shell — but every overlay surface is a SIBLING of #app-shell
// (#modal-overlay / #profile-drawer / #drawer-overlay / #dialog-overlay in
// index.html, and openPage panels appended straight to <body>), and each one
// carries an inline z-index of 300+ handed out by Overlay.push() against
// #login-screen's z-index:1. So signing out with anything open left that panel
// painted OVER the login screen, with Overlay._stack, window._pageStack and the
// body classes all intact into the next session. The profile-drawer Sign Out is
// the deterministic case — it fires while the drawer is ITSELF an open Overlay
// entry (pushed in openProfileDrawer).
//
// That was already a bug standing alone, but it is also a hard prerequisite for
// the mobile window model: body.page-open and the ScrollLock refcount are now
// DERIVED from Overlay._stack (Overlay._sync in js/config.js), so a stack that
// survives the session boundary hands the login screen a `position:fixed` body
// and a blanked-out shell.
//
// Every step is a no-op when nothing is open, so this is idempotent and cheap
// enough to wire into all four sign-out paths AND the null-user branch of
// onAuthStateChanged (the catch-all for the removed-user / wrong-portal paths
// and for anything added later).
window.resetSessionOverlays = function resetSessionOverlays() {
  const O = window.Overlay;
  if (O) {
    // Runs every registered teardown (page panels, modals, dialogs, the
    // drawer, the sidebar, qb-fullscreen) — the same work Back would have done,
    // just all of it at once.
    try { O.clearAll(); } catch (e) { console.warn('[resetSessionOverlays] clearAll', e); }
    O._stack.length = 0;
    // clearAll() deliberately leaves the stale history entries in place and asks
    // the NEXT navigateTo to absorb one of them via replaceState (the iOS race
    // fix — see config.js). Across a session boundary there is no next
    // navigateTo to absorb anything, and a leftover count would make the first
    // navigation of the *next* session silently replace instead of push.
    O._pendingRewind = 0;
    // Reconcile the derived state (body.page-open + the ScrollLock refcount)
    // against the now-empty stack. Never toggle page-open by hand here:
    // _sync tracks what it applied in _coverOn/_lockHeld, and a hand-removed
    // class would leave that bookkeeping believing it is still on — the next
    // window would then fail to re-add it.
    try { O._sync(); } catch (_) {}
  }
  // Panel teardown defers the DOM removal by 300ms so the slide-out can play.
  // There is nothing to play out over here and a panel lingering above the
  // login screen is exactly the bug, so drop them now; the pending timeouts are
  // already isConnected-guarded, so this cannot double-remove.
  try { document.querySelectorAll('.page-panel').forEach(el => el.remove()); } catch (_) {}
  if (window._pageStack) window._pageStack.length = 0;
  // Surfaces whose body class outlives the Overlay stack on its own. The qb
  // scroll lock is NOT released here — it is derived from the stack, so the
  // O._sync() above already dropped it; this call only clears the body class
  // and the exit pill, which are the parts _sync does not own.
  try { exitQbFullscreen(); } catch (_) {}
  try { closeSidebar(); } catch (_) {}
  try { closeProfileDrawer(); } catch (_) {}
  // Last, because it zeroes the refcount outright: everything above that still
  // held a lock has released it by now, so this only mops up a leaked count.
  if (window.ScrollLock) { try { window.ScrollLock._reset(); } catch (_) {} }
  _syncMainInert();
};

// ── Boot ──────────────────────────────────────────
// Tracks the uid we've already run the full disruptive bootstrap for, so token
// refreshes (which re-fire onAuthStateChanged for the SAME user) don't yank the
// user back to the dashboard / rebuild nav mid-task.
let _bootstrappedUid = null;
document.addEventListener('DOMContentLoaded', () => {
  // A cosmetic failure in theme/login init must never block the auth listener
  // below from attaching — that would strand the app on the splash screen.
  try { initTheme(); } catch(e) { console.error('initTheme failed', e); }
  try { initLogin(); } catch(e) { console.error('initLogin failed', e); }
  try { Notifs.initToggle(); } catch(e) { console.error('Notifs.initToggle failed', e); }
  try { window.Keymap.init(); } catch(e) { console.error('Keymap.init failed', e); }
  auth.onAuthStateChanged(async user => {
    if (user) {
      currentUser = user;
      await loadUserProfile(user);

      // ── Removed-user gate (owner feature — employee offboarding) ────────
      // A president/manager/HR admin can flip users/{uid}.removed = true
      // (see js/screens/people.js's renderTeamCards "Remove from system"
      // action). Checked immediately after the profile loads and BEFORE the
      // idempotency guard below (on purpose — this must run on EVERY auth
      // state change, not just a fresh login, so a user removed mid-session
      // is also caught the next time their token silently refreshes, not
      // only on their next sign-in attempt). Un-bypassable: this returns
      // before showApp()/buildNav()/navigateTo() or any other bootstrap
      // step below ever runs, and before the idempotency guard could
      // short-circuit past it on a later refresh.
      if (userProfile && userProfile.removed === true) {
        showRemovedUserScreen();
        auth.signOut().catch(()=>{});
        return;
      }

      // ── Idempotency guard ─────────────────────────
      // Same signed-in user that is already bootstrapped (e.g. token refresh):
      // refresh auth state but SKIP the disruptive re-bootstrap.
      if (_bootstrappedUid === user.uid) {
        return;
      }

      // ── Login type gate ───────────────────────────
      // If user picked a login type, enforce it matches their actual role.
      // selectedLoginType is null when auth restores from a previous session (no gate).
      if (selectedLoginType) {
        const expectedType = ROLE_TYPE_MAP[currentRole] || 'employee';
        if (expectedType !== selectedLoginType) {
          const actualLabel   = LOGIN_TYPE_LABELS[expectedType]   || expectedType;
          const selectedLabel = LOGIN_TYPE_LABELS[selectedLoginType] || selectedLoginType;
          // Wrong portal — sign out and show error in login form.
          // Defensive reset (re-audit 2026-08-03): nothing else has run yet on
          // this path today, but zero the nav-depth counter here so this
          // branch stays self-contained regardless of future edits earlier in
          // the success path above it.
          window._navDepth = 0;
          window._navFwd = 0;
          // The signOut() below lands in the null branch, which routes through
          // showSignedOut(); keep the LOGIN screen (with this error) rather than the website.
          window._wantLogin = true;
          await auth.signOut();
          showLogin();
          // Keep form wrap visible (not role picker) so the error element is shown
          document.getElementById('login-role-picker')?.classList.add('hidden');
          const formWrap = document.getElementById('login-form-wrap');
          formWrap?.classList.remove('hidden');
          // Clear password so they can't retry; keep email pre-filled
          document.getElementById('password').value = '';
          setLoginLoading(false);
          setTimeout(() => {
            showLoginError(`${emojiIcon('⚠️',16)} Wrong login portal. This account is an ${actualLabel} account — please use ${actualLabel} login.`);
          }, 80);
          selectedLoginType = null;
          return;
        }
        selectedLoginType = null; // clear after successful check
      }

      showApp();
      Notifs.startListener(user.uid);
      Notifs.initPush(user.uid);
      if (!(window.isLaidOff && window.isLaidOff())) Notifs.checkDeadlines(user.uid);
      // No morning "time in" reminder: office attendance is retired
      // (OFFICE-KPI-PAY-SPEC-2026-08-25) and nothing writes the records it
      // checked, so it nagged every office/agent employee every workday.
      Notifs.checkLowStock?.(user.uid, userProfile.role);
      Notifs.checkAECFollowups?.(user.uid, userProfile.role);
      checkPayrollDuties(user);
      checkCAReminder(user);
      buildNav();
      // v12 WS10 — deep-link/refresh survives: land wherever the hash points,
      // not hardcoded dashboard. replace:true so this doesn't push a 2nd entry.
      { const r = parseHash(); navigateTo(r.page, { subtab: r.subtab, replace: true }); }
      startAutoLogout();
      startPresenceHeartbeat(user.uid);
      startForceLogoutListener(user.uid);
      startClaimsListener(user.uid);
      // Belt-and-braces: navigateTo() already tears down Chat's inbox listener
      // whenever the page changes away from 'chat', but a sign-out that happens
      // WHILE the chat page is open (no navigateTo call in between) would leave
      // it running otherwise.
      Session.addCleanup(() => { if (window.Chat?.teardownInbox) window.Chat.teardownInbox(); });
      checkBackupHealth();
      try { window.Keymap.maybeShowFirstRunHint(); } catch(_){}
      try { if (typeof loadHolidayOverrides==='function') loadHolidayOverrides(); } catch(_){}
      // Mark this uid as fully bootstrapped so subsequent token-refresh fires
      // for the same user are treated as no-ops above.
      _bootstrappedUid = user.uid;
      // Pull fresh custom claims onto the token if they're stale (the forced
      // refresh re-fires onAuthStateChanged, now a no-op via _bootstrappedUid).
      ensureClaimsFresh(user);
      // Prompt for phone number if missing
      if (!userProfile.phone) {
        const _phoneTimer = setTimeout(_promptPhoneNumber, 2000);
        Session.addCleanup(() => clearTimeout(_phoneTimer));
      }
    } else {
      // A session that actually ran (not a signed-out page load, not the wrong-portal gate) is ending.
      const endedSession = _bootstrappedUid !== null;
      _bootstrappedUid = null;
      // Session boundary (2026-11-20 review): the in-memory read cache holds the old user's reads
      // ('users' with payroll merged in, 'ca-pending', ledger, tasks…) for 30-60 s and Sign Out does not
      // reload the page, so the next user of this tab was served them. Clear it, and void any render
      // still waiting on a read (navStale) so it cannot paint the old user's data afterwards.
      if (typeof window.dbCacheInvalidate === 'function') window.dbCacheInvalidate();
      window._navSeq = (window._navSeq || 0) + 1;
      // The inbox + chat-badge listeners otherwise outlive the session (every
      // explicit sign-out path skipped this) and keep the old user's items in memory.
      Notifs.stopListener();
      stopClaimsListener();
      Session.runCleanups();
      // Catch-all for the session boundary: the four explicit sign-out paths
      // reset synchronously (before auth.signOut() even resolves) so nothing is
      // left painted during the round trip, but this branch also catches the
      // removed-user gate above, the wrong-portal gate, and any future path —
      // it is idempotent, so running it twice on those paths costs nothing.
      window.resetSessionOverlays();
      // PUBLIC-WEBSITE-SPEC.md §5.2 — was showLogin(). Installed PWA / a visitor who asked
      // for login -> login screen; a signed-out browser visitor -> the public website.
      showSignedOut();
      // SEC 2026-12-06 — wipe this user's offline Firestore copy from the device (reloads the page).
      if (endedSession && typeof window.wipeOfflineCache === 'function') {
        const notice = window._signoutNotice || '';
        window._signoutNotice = null;
        window.wipeOfflineCache(notice);
      }
    }
  });
});

// ── Presence Heartbeat ────────────────────────────
let _presenceInterval = null;
let _presenceVisHandler = null;
let _presencePagehideHandler = null;
function startPresenceHeartbeat(uid) {
  if (_presenceInterval) clearInterval(_presenceInterval);
  if (_presenceVisHandler) { document.removeEventListener('visibilitychange', _presenceVisHandler); window.removeEventListener('focus', _presenceVisHandler); }
  if (_presencePagehideHandler) { window.removeEventListener('pagehide', _presencePagehideHandler); }
  let _lastPing = 0;
  const ping = () => {
    _lastPing = Date.now();
    db.collection('users').doc(uid).update({ lastSeen: firebase.firestore.FieldValue.serverTimestamp(), online: true }).catch(()=>{});
  };
  ping();
  // Timer keeps it fresh while the tab is foregrounded; browsers throttle/pause
  // setInterval in background tabs, so ALSO ping the moment the tab becomes
  // visible or regains focus — that's when presence accuracy matters most.
  _presenceVisHandler = () => { if (document.visibilityState === 'visible' && Date.now() - _lastPing > 15000) ping(); };
  document.addEventListener('visibilitychange', _presenceVisHandler);
  window.addEventListener('focus', _presenceVisHandler);
  _presenceInterval = setInterval(() => { if (document.visibilityState === 'visible') ping(); }, 60000); // every 60s while visible
  // Re-audit 2026-08-03 — this heartbeat only ever POSITIVELY signals presence
  // (bumps lastSeen); it never explicitly clears it, so every consumer has to
  // infer "gone" purely from timestamp staleness, with no real-time offline
  // signal when a tab/app is actually closed. 'pagehide' fires reliably on tab
  // close, navigation away, and app backgrounding on mobile (unlike
  // 'beforeunload', which mobile Safari/PWA contexts often skip); write
  // online:false as a best-effort last gasp over the still-open connection —
  // not guaranteed to land, but strictly better than no signal at all. Actual
  // sign-out/auto-logout/force-logout already route through the
  // Session.addCleanup below, which also flips it explicitly.
  _presencePagehideHandler = () => {
    try { db.collection('users').doc(uid).update({ online: false }).catch(()=>{}); } catch(_){}
  };
  window.addEventListener('pagehide', _presencePagehideHandler);
  Session.addCleanup(() => {
    if (_presenceInterval) { clearInterval(_presenceInterval); _presenceInterval = null; }
    if (_presenceVisHandler) { document.removeEventListener('visibilitychange', _presenceVisHandler); window.removeEventListener('focus', _presenceVisHandler); _presenceVisHandler = null; }
    if (_presencePagehideHandler) { window.removeEventListener('pagehide', _presencePagehideHandler); _presencePagehideHandler = null; }
    db.collection('users').doc(uid).update({ online: false }).catch(()=>{});
  });
}

// ── Force Logout (president-triggered) ───────────
let _forceLogoutUnsub = null;
function startForceLogoutListener(uid) {
  if (_forceLogoutUnsub) _forceLogoutUnsub();
  // Change-detection instead of wall-clock comparison — comparing client
  // Date.now() against the server forceLogoutAt timestamp is unreliable on
  // clock-skewed devices. Capture the FIRST snapshot's forceLogoutAt as a
  // baseline (no clocks involved), then only sign out when a LATER snapshot
  // reports a strictly greater value — i.e. a force-logout event that
  // arrived after this listener attached.
  let baselineFL = undefined;
  _forceLogoutUnsub = db.collection('settings').doc('system').onSnapshot(snap => {
    const data = snap.data();
    const flTime = data?.forceLogoutAt?.toDate?.()?.getTime?.() || 0;
    // First snapshot just establishes the baseline — never sign out on it.
    if (baselineFL === undefined) {
      baselineFL = flTime;
      return;
    }
    if (flTime > baselineFL) {
      baselineFL = flTime;
      if (data?.excludeUid !== uid) {
        Notifs.stopListener();
        window.resetSessionOverlays();   // session boundary — see resetSessionOverlays
        window._signoutNotice = 'You have been signed out by an administrator.';   // shown again after the wipe's reload
        auth.signOut();
        Notifs.showToast('You have been signed out by an administrator.', 'info');
      }
    }
  }, () => {});
  Session.addCleanup(() => { if (_forceLogoutUnsub) { _forceLogoutUnsub(); _forceLogoutUnsub = null; } });
}

// ── Backup/sync health banner (finance/admin only) ───────────────────────
async function checkBackupHealth() {
  try {
    if (!['president','manager','secretary','finance'].includes(window.currentRole)) return;
    const now = Date.now();
    const CHECKS = [
      { id: 'daily_sync',     label: 'Daily file sync',  staleMs: 30 * 3600 * 1000 },
      { id: 'monthly_backup', label: 'Monthly backup',   staleMs: 34 * 24 * 3600 * 1000 },
    ];
    const problems = [];
    for (const c of CHECKS) {
      // Perf: these heartbeat docs are only ever written once daily/monthly by
      // GitHub Actions, so a live read on every single login is pure waste —
      // cache for an hour (well under the 30h/34d staleness thresholds below,
      // so a real outage is still caught the same day it's checked).
      const snap = await window.dbCachedGet(
        `system_health:${c.id}`,
        () => db.collection('system_health').doc(c.id).get(),
        3600000
      ).catch(() => null);
      const d = snap && snap.exists ? snap.data() : null;
      const last = d?.lastRunAt?.toDate?.()?.getTime?.() || 0;
      if (!last || (now - last) > c.staleMs) {
        problems.push(`${c.label} has not reported in — last run ${last ? new Date(last).toLocaleString('en-PH') : 'never'}.`);
      } else if (d.lastStatus === 'error') {
        problems.push(`${c.label} last run had ${d.errors} error(s) (${d.label||''}).`);
      }
    }
    if (!problems.length) return;
    renderBackupHealthBanner(problems);
    // Notify the President once per distinct problem (deduped).
    // Re-audit 2026-08-03: window.PRESIDENT_UID never existed as a global (only
    // a module-scoped EMAIL const of the same name in js/modules.js), so this
    // push branch was permanently skipped and the alert only ever reached
    // whoever happened to already be logged in as admin/finance when the
    // banner rendered. Notifs.sendToOwner() (already used elsewhere in this
    // file, e.g. the quote-filed/quote-review notifications below) queries
    // users where role in ('president','owner') and fans out — no uid lookup
    // needed.
    if (window.Notifs?.sendToOwner) {
      window.Notifs.sendToOwner({
        title: '⚠️ Backup/sync needs attention',
        body: problems.join(' '),
        icon: '🗄️', type: 'system', link: 'system-health',
        dedupKey: 'backup-health-' + problems.join('|').slice(0, 80),
      }).catch(() => {});
    }
  } catch (_) { /* monitoring must never break the app */ }
}

function renderBackupHealthBanner(problems) {
  if (document.getElementById('backup-health-banner')) return;
  const div = document.createElement('div');
  div.id = 'backup-health-banner';
  div.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:var(--z-system-banner, 9995);background:#b91c1c;color:var(--white,#fff);padding:calc(10px + env(safe-area-inset-top,0px)) calc(44px + env(safe-area-inset-right,0px)) 10px calc(14px + env(safe-area-inset-left,0px));font-size:13px;line-height:1.5;box-shadow:0 2px 8px rgba(0,0,0,.3)';
  div.innerHTML = `${emojiIcon('🗄️',16)} <strong>Records durability alert.</strong> ${problems.map(p => escHtml(p)).join(' ')}`
    + `<button aria-label="Dismiss" style="position:absolute;right:calc(10px + env(safe-area-inset-right,0px));top:calc(8px + env(safe-area-inset-top,0px));background:none;border:none;color:var(--white,#fff);font-size:18px;cursor:pointer;min-width:44px;min-height:44px;display:inline-flex;align-items:center;justify-content:center;padding:0">×</button>`;
  if (window.lucide) lucide.createIcons({ nodes: [div] });
  div.querySelector('button').onclick = () => div.remove();
  document.body.appendChild(div);
}

// ── System Health drill-down page (Phase 90, president + finance) ───────
// checkBackupHealth() above is the at-a-glance banner (daily_sync +
// monthly_backup only). This page is the full drill-down across every
// system_health/{jobId} heartbeat doc plus a 7-day error_log summary.
const SYSTEM_HEALTH_JOBS = [
  { id: 'daily_sync',                  label: 'Daily file sync',            cadence: 'daily',   staleMs: 36 * 3600 * 1000 },
  { id: 'monthly_backup',              label: 'Monthly backup',             cadence: 'monthly', staleMs: 40 * 24 * 3600 * 1000 },
  { id: 'monthly_backup_size_guard',   label: 'Monthly backup size guard',  cadence: 'monthly', staleMs: 40 * 24 * 3600 * 1000 },
  { id: 'daily_digest',                label: 'Daily ops digest',           cadence: 'daily',   staleMs: 36 * 3600 * 1000 },
  { id: 'scheduledAttendanceReminder', label: 'Attendance reminder',        cadence: 'daily',   staleMs: 36 * 3600 * 1000 },
  { id: 'scheduledDailyDigestChecks',  label: 'Daily digest checks',        cadence: 'daily',   staleMs: 36 * 3600 * 1000 },
  { id: 'executeApprovalOnUpdate',     label: 'Approval execution trigger', cadence: 'daily',   staleMs: 36 * 3600 * 1000 },
  { id: 'sendNotificationQuota',       label: 'Notification send quota',    cadence: 'daily',   staleMs: 36 * 3600 * 1000 },
];

// renderSystemHealth — moved verbatim to js/screens/dashboards.js (Wave 7
// Pass 9, 2026-08-03). Uses this file's SYSTEM_HEALTH_JOBS/checkBackupHealth
// constant (stays here, shared with the boot-time backup-health banner) by
// bare-global name at runtime only, never at parse time. The 'system-health'
// case in navigateTo below still calls renderSystemHealth() unqualified.

// ── Custom-claims token refresh ───────────────────
// Cloud Storage Security Rules gate sensitive folders (Finance/payslips,
// receipts, department uploads) on request.auth.token.role / .departments,
// which the syncUserClaims Cloud Function mints from users/{uid}. A token
// issued before claims changed is stale, so we refresh it two ways:
//   • ensureClaimsFresh — once per sign-in, force a refresh if the token's
//     claims don't match the freshly-loaded profile (covers first-ever login
//     and claims set/changed while the user was away).
//   • startClaimsListener — a live listener on the user's own doc that
//     force-refreshes whenever the function stamps claimsUpdatedAt (covers a
//     role/department change made mid-session, e.g. removed from Finance).
// A forced refresh re-fires onAuthStateChanged for the same uid, but that's
// caught by the _bootstrappedUid guard, so the UI isn't disrupted.
let _claimsCheckedUid = null;
let _claimsUnsub = null;
let _claimsBaselineStamp = null;

async function ensureClaimsFresh(user) {
  if (!user || _claimsCheckedUid === user.uid) return;   // once per sign-in → no refresh loop
  _claimsCheckedUid = user.uid;
  try {
    const res = await user.getIdTokenResult();
    const claimRole  = res.claims.role || '';
    const claimDepts = Array.isArray(res.claims.departments)
      ? [...res.claims.departments].sort().join('|') : '';
    const profRole   = userProfile.role || '';
    const profDepts  = (currentDepts || []).slice().sort().join('|');
    if (claimRole !== profRole || claimDepts !== profDepts) {
      await user.getIdToken(true);   // pull latest claims from the server (once)
    }
  } catch (e) { /* non-fatal — rules fall back to deny on sensitive folders */ }
}

let _claimsBaselineRole = null;
let _claimsBaselineDepts = null;
function startClaimsListener(uid) {
  if (_claimsUnsub) { _claimsUnsub(); _claimsUnsub = null; }
  _claimsBaselineStamp = null;
  _claimsBaselineRole = null;
  _claimsBaselineDepts = null;
  _claimsUnsub = db.collection('users').doc(uid).onSnapshot(snap => {
    if (!snap.exists) return;
    const data = snap.data();
    // Keep the cached display name live off this already-open listener. Callers
    // across the app read window.userProfile.displayName instead of re-fetching
    // their own users doc before every write (saves a blocking round-trip in
    // front of task/file mutations); self-edits write back locally, and this
    // closes the last gap — an ADMIN renaming you mid-session. Runs before every
    // early-return below on purpose: it is independent of the claims re-gate.
    if (window.userProfile && userProfile.id === uid) {
      userProfile.displayName = data.displayName || userProfile.displayName;
      window.userProfile = userProfile;
    }
    // LAYOFF-SPEC — live layoff enforcement. HR flipping users/{uid}.layoff
    // must take effect mid-session, not on next sign-in. Compare the wire
    // state to the cached pointer; on ANY change: refresh the cached profile,
    // rebuild the chrome, and if the current page is no longer allowed, land
    // on the dashboard (which renders the layoff view / normal view as
    // appropriate). Runs before the claims baseline logic below on purpose —
    // it is independent of the claims re-gate.
    if (window.userProfile && userProfile.id === uid) {
      const wireL = data.layoff || null;
      const curL  = userProfile.layoff || null;
      const changed = (!!(wireL && wireL.active) !== !!(curL && curL.active))
                   || ((wireL && wireL.id) !== (curL && curL.id));
      if (changed) {
        userProfile.layoff = wireL;
        window.userProfile = userProfile;
        try { buildNav(); } catch(_) {}
        const allowed = (window.LAYOFF_ALLOWED_PAGES || ['dashboard']);
        if (window.isLaidOff() && !allowed.includes(window.currentPage)) {
          navigateTo('dashboard', { replace: true });
        } else if (window.currentPage === 'dashboard') {
          navigateTo('dashboard', { replace: true });   // repaint: layoff view on/off
        }
        if (window.Notifs) {
          Notifs.showToast(window.isLaidOff()
            ? '🔒 Your account has been placed on layoff. See your dashboard.'
            : '✅ Your layoff has been lifted. Welcome back.',
            window.isLaidOff() ? 'error' : 'success');
        }
      }
    }
    const ts = data.claimsUpdatedAt;
    const ms = (ts && ts.toMillis) ? ts.toMillis() : 0;
    const role  = data.role || '';
    const depts = (data.departments || []).slice().sort().join('|');
    // First snapshot just establishes a baseline (claims already on the token).
    if (_claimsBaselineStamp === null) {
      _claimsBaselineStamp = ms; _claimsBaselineRole = role; _claimsBaselineDepts = depts;
      return;
    }
    if (ms > _claimsBaselineStamp) {
      _claimsBaselineStamp = ms;
      // Only role/departments actually differing counts as an access-relevant
      // change — a claimsUpdatedAt bump from an unrelated field write must not
      // re-trigger the re-gate below (loop guard).
      const roleOrDeptsChanged = role !== _claimsBaselineRole || depts !== _claimsBaselineDepts;
      _claimsBaselineRole = role; _claimsBaselineDepts = depts;
      if (auth.currentUser) {
        const refreshP = auth.currentUser.getIdToken(true).catch(() => {});
        // Phase 50/65 re-gate: a role/department change made mid-session (e.g.
        // removed from Finance) can leave the currently-open page showing content
        // the user no longer has access to. Chain off the SAME token-refresh
        // promise and explicitly await loadUserProfile() (the function that
        // actually repopulates currentRole/currentDepts) before re-running the
        // page's access gate — replaces a blind setTimeout(...,800) guess that
        // could race slow networks and let navigateTo fire against stale
        // currentRole/currentDepts, briefly showing a stale over-privileged page.
        if (roleOrDeptsChanged && window.currentPage) {
          refreshP
            .then(() => auth.currentUser ? loadUserProfile(auth.currentUser) : null)
            .then(() => { if (window.currentPage) navigateTo(window.currentPage, { replace: true }); });
        }
      }
    }
  }, () => {});
  Session.addCleanup(stopClaimsListener);
}

function stopClaimsListener() {
  if (_claimsUnsub) { _claimsUnsub(); _claimsUnsub = null; }
  _claimsCheckedUid = null;
  _claimsBaselineStamp = null;
  _claimsBaselineRole = null;
  _claimsBaselineDepts = null;
}

// ── Auto-Logout ───────────────────────────────────
function startAutoLogout() {
  resetLogoutTimer();
  ['click','keydown','mousemove','touchstart','scroll'].forEach(e =>
    document.addEventListener(e, resetLogoutTimer, { passive: true })
  );
  Session.addCleanup(() => {
    clearTimeout(logoutTimer);
    logoutTimer = null;
    ['click','keydown','mousemove','touchstart','scroll'].forEach(e =>
      document.removeEventListener(e, resetLogoutTimer, { passive: true })
    );
  });
}
function resetLogoutTimer() {
  clearTimeout(logoutTimer);
  logoutTimer = setTimeout(() => {
    Notifs.stopListener();
    window.resetSessionOverlays();   // session boundary — see resetSessionOverlays
    window._signoutNotice = 'Signed out due to inactivity.';   // shown again after the wipe's reload
    auth.signOut();
    Notifs.info('Signed out due to inactivity.');
  }, window.AUTO_LOGOUT_MS);
}

// ── Payroll Duties Check ─────────────────────────
// Sends at most 2 reminders per month: day before month-end, and on the 1st.
// Uses localStorage dedup so repeated logins on the same day don't re-send.
async function checkPayrollDuties(user) {
  try {
    // loadUserProfile(user) is always awaited earlier in the same
    // onAuthStateChanged handler and already populates window.currentRole from
    // this exact users/{uid} doc — re-fetching it here was a pure duplicate
    // read fired on every single sign-in (re-audit 2026-08-03).
    const role = window.currentRole;
    if (role === 'president' || role === 'owner') return;

    const todayStr = bizDate();
    const year   = parseInt(todayStr.slice(0,4),10);
    const month  = parseInt(todayStr.slice(5,7),10) - 1;
    const day    = parseInt(todayStr.slice(8,10),10);
    const monthEnd     = new Date(year, month+1, 0).getDate();
    const currentMonth = todayStr.slice(0,7);

    // Only fire on the last day of the month (1-day-before reminder) or the 1st (day-of)
    const isLastDay  = day === monthEnd;
    const isFirstDay = day === 1;
    if (!isLastDay && !isFirstDay) return;

    // Dedup: only send once per day
    const dedupKey = `bi-selfassess-remind-${user.uid}-${todayStr}`;
    if (localStorage.getItem(dedupKey)) return;

    const evalDoc = await db.collection('kpi_evals').doc(user.uid).get().catch(()=>null);
    const selfAssessMonth = evalDoc?.exists ? evalDoc.data().selfAssessMonth : null;
    if (selfAssessMonth === currentMonth) return; // already done this month

    const monthLabel = new Date(year, month, 1).toLocaleString('en-PH',{month:'long',year:'numeric'});
    const isUrgent = isFirstDay;
    await Notifs.send(user.uid, {
      // PLAIN EMOJI ONLY — title and icon are persisted on the notification doc
      // and rendered as TEXT (the inbox escHtml's them; the OS banner shows the
      // raw string), so emojiIcon()'s `<i data-lucide=…>` markup would appear
      // literally on the lock screen. Same class as the task-description and
      // task-comment generators fixed on 2026-08-08.
      title: isUrgent ? '🚨 Self-Assessment Due Today' : '📋 Self-Assessment Reminder',
      body: isUrgent
        ? `Please complete your self-assessment for ${monthLabel} today before payroll is finalized.`
        : `Reminder: Your self-assessment for ${monthLabel} is due tomorrow. Go to Personal Finance → Self Evaluate.`,
      icon: isUrgent ? '🚨' : '📋', type: 'payroll_reminder', link: 'personal-finance',
      dedupKey: `selfassess-${user.uid}-${currentMonth}`
    });
    localStorage.setItem(dedupKey, '1');
  } catch(e) { console.warn('[checkPayrollDuties]', e); }
}

// ── CA Deduction Reminder ─────────────────────────
// 7 days before the 25th (payday), remind employees with an active CA
// to submit their preferred deduction amount for the upcoming payroll.
async function checkCAReminder(user) {
  try {
    const todayStr = bizDate();
    const day    = parseInt(todayStr.slice(8,10),10);
    const PAYDAY = 25;
    if (day !== PAYDAY - 7) return; // only fires on the 18th

    const dedupKey = `bi-ca-remind-${user.uid}-${todayStr}`;
    if (localStorage.getItem(dedupKey)) return;

    const snap = await db.collection('cash_advances').where('userId','==',currentUser.uid)  // own advances — never caScope'd
      .where('status','==','approved').get().catch(()=>({docs:[]}));
    const activeCA = snap.docs.filter(d=>(d.data().balance||0)>0);
    if (!activeCA.length) return;

    const totalBalance = activeCA.reduce((s,d)=>s+(d.data().balance||0),0);
    await Notifs.send(user.uid, {
      title: '💳 Payroll in 7 Days — CA Deduction',
      body: `You have ₱${totalBalance.toLocaleString('en-PH')} outstanding CA. Go to Personal Finance to set your preferred deduction amount for this payroll.`,
      icon: '💳', type: 'ca_deduct_remind', link: 'personal-finance',
      dedupKey: `ca-remind-${todayStr}`
    });
    localStorage.setItem(dedupKey, '1');
  } catch(e) { console.warn('[checkCAReminder]', e); }
}

// ── Splash ────────────────────────────────────────
// v14.0.68 (owner: "it feels slow"). The floor was 1600ms and it was the single
// largest item in the whole warm-launch budget — bigger than everything the app
// actually DOES on boot combined. It is not overlapped work either: app.js is
// second-to-last in index.html's defer chain, so _splashStart is stamped AFTER
// the SDK + config + drive + notifications + departments scripts have already
// parsed. Measured warm domContentLoadedEventEnd: ~122ms. The app was
// interactive in about a tenth of a second and then deliberately sat still for
// 1.6 more. No amount of animation can rescue a wait we chose to create, so the
// floor drops to 400ms — still long enough for the BK cube to register as a
// brand beat rather than a flash, short enough that a warm launch feels like an
// app resuming instead of an app booting.
//
// The floor is a MINIMUM, not a schedule: hideSplash() is called by showLogin()
// and showApp(), i.e. only once auth has actually resolved, so a genuinely cold
// start (measured domInteractive ~1031ms) still holds the splash until there is
// something real to show. Lowering the floor cannot expose an unpainted app.
const _splashStart = Date.now();
const _SPLASH_MIN_MS = 400;
function hideSplash() {
  const splash = document.getElementById('splash-screen');
  if (!splash || splash.classList.contains('hiding')) return;
  const wait = Math.max(0, _SPLASH_MIN_MS - (Date.now() - _splashStart));
  setTimeout(() => {
    splash.classList.add('hiding');
    // display:none is driven by the ACTUAL end of the fade, not by a hardcoded
    // duration. The old 420 was hand-matched to `transition: opacity 0.4s` in
    // css/styles.css, which meant the two numbers had to be edited together
    // forever — and this pass shortens that CSS duration in a different file.
    // A stale constant here is not a harmless mismatch: if the JS timer is the
    // shorter of the two, display:none lands mid-fade and the splash visibly
    // POPS out at half opacity. transitionend removes the coupling entirely.
    // The timer is kept purely as a safety net for the cases where
    // transitionend legitimately never fires — a zero/absent transition (the
    // prefers-reduced-motion kill switch collapses it to 0.001ms, which does
    // still fire, but a future `transition:none` would not), or the element
    // being display-swapped by something else mid-fade. Whichever comes first
    // wins; `_done` is idempotent so a late second call is a no-op.
    let _splashHidden = false;
    const _done = () => {
      if (_splashHidden) return;
      _splashHidden = true;
      splash.removeEventListener('transitionend', _onEnd);
      splash.style.display = 'none';
    };
    // transitionend BUBBLES, so this must reject events from descendants —
    // otherwise a future CSS edit that gives, say, .splash-progress a short
    // transition would hide the whole splash the instant that bar finished,
    // mid-fade. Measured today: zero descendants of #splash-screen have any
    // transition at all, so this guard is protecting a property that currently
    // holds by accident and would fail silently and confusingly if it stopped.
    // Explicit removeEventListener instead of `{ once: true }` for the same
    // reason — `once` would be spent by the first BUBBLED event and then not be
    // there for the real one.
    const _onEnd = (e) => { if (e.target === splash) _done(); };
    splash.addEventListener('transitionend', _onEnd);
    setTimeout(_done, 450);
  }, wait);
}

// ── iOS :active-state enabler (v14.0.68) ──────────
// css/styles.css sets `-webkit-tap-highlight-color: transparent` on <html>,
// which is INHERITED, so iOS Safari's default grey press flash is gone from
// every element in the document and has to be replaced by explicit :active
// rules. Those rules have a well-known iOS quirk: on a NON-interactive element
// (a <div class="item-card">, a <tr>, a chip built from a <div>) WebKit only
// applies :active if the element — or one of its ancestors — carries a touch
// listener. Without one, the press style is written but never painted, which is
// exactly the "I tapped and nothing happened" the owner is reporting.
//
// A document-level touchstart already exists, but only inside startAutoLogout()
// (see below), which runs AFTER auth. That leaves the login screen — the very
// first surface anyone touches — with no press feedback at all, and makes the
// whole effect dependent on an unrelated subsystem's lifetime. This registers
// one no-op listener at script-parse time instead, so the guarantee holds from
// the first painted frame and survives sign-out.
//
// Deliberately its own listener rather than reusing the auto-logout one:
// nothing may reset the idle timer before a user is signed in. Passive so it
// can never delay scrolling, and capture so it is reached even if some
// descendant stops propagation. It is a genuinely empty function — the entire
// point is the listener's EXISTENCE, not its body.
try {
  document.addEventListener('touchstart', function _iosActiveEnabler(){}, { passive: true, capture: true });
} catch (_) { /* pre-DOM / non-browser host — nothing to enable */ }

// ── Screens ───────────────────────────────────────
function showLogin() {
  hideSplash();
  _setView('login');
  document.title = 'Barro Industries Operating System';
  document.body.classList.remove('qb-desktop');
  // 2026-08-08 — LOCKOUT FIX. The mandatory-photo gate was appearing OVER the
  // login screen, and since it has no dismiss control the user was trapped on a
  // screen they could not sign in from; the upload then failed regardless,
  // because Storage's isSignedIn() is false when nobody is authenticated.
  // Mechanism: applyUserUI() schedules requireProfilePhoto on an 800ms timer,
  // the timer was never cancelled, and signing out never cleared userProfile /
  // currentRole — so a sign-out (or session expiry, or the president's
  // force-logout) inside that window left the gate to fire against a stale
  // profile with no auth behind it. Every signed-out path funnels through here,
  // so this is the one place that reliably undoes all three.
  if (_reqPhotoTimer) { clearTimeout(_reqPhotoTimer); _reqPhotoTimer = 0; }
  // SEC 2026-12-06 — the sign-out notice that rode across the offline-wipe reload (js/firebase-config.js).
  try {
    const _notice = sessionStorage.getItem('bi-signout-notice');
    if (_notice) { sessionStorage.removeItem('bi-signout-notice'); setTimeout(() => { if (window.Notifs) Notifs.info(_notice); }, 400); }
  } catch (_) {}
  document.getElementById('req-photo-overlay')?.remove();
  // Session boundary: the "continue without a photo" deferral and its attempt
  // counter die with the session, so the next sign-in asks again.
  _reqPhotoFails = 0; _reqPhotoDeferred = false;
  // Reset to the DECLARED empty shapes ({} / null / []), not to null across the
  // board: userProfile is declared as {} and is dereferenced unguarded in
  // several places, so nulling it would trade a lockout for a TypeError.
  userProfile = {};
  currentRole = null;
  currentDepts = [];
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app-shell').classList.add('hidden');
}

// ── Public website view switch (PUBLIC-WEBSITE-SPEC.md §4.2, §5.2) ───────────
// <html data-view="boot|site|login|app"> is set before first paint by the inline
// script in index.html's <head> and CORRECTED here once Firebase auth resolves:
// showApp() -> app, showLogin() -> login, showSite() -> site. css/site.css keys on
// it; #login-screen / #app-shell keep their own .hidden toggles. The installed PWA
// (html[data-standalone]) never shows the website. localStorage['bi-auth-hint'] is a
// boot HINT only: showApp() sets it; showSignedOut() / showRemovedUserScreen() clear it.
window._wantLogin = window._wantLogin || false;   // the head script may already have set it
function _setView(v) { try { document.documentElement.setAttribute('data-view', v); } catch (_) {} }
function _isStandalone() { return document.documentElement.hasAttribute('data-standalone'); }
// Byte-identical to the static <title> in index.html (app.js must not depend on site.js).
const SITE_TITLE = 'Stainless Steel Kitchen Equipment | Barro Kitchens';
function showSite() {
  hideSplash();
  _setView('site');
  document.title = SITE_TITLE;
  // #login-screen / #app-shell classes are deliberately NOT touched: css/site.css hides
  // both while data-view="site". (The caller already ran window.resetSessionOverlays().)
  //
  // What showLogin() does for EVERY signed-out path — and what is lost if the site is
  // shown instead — is its session-boundary reset (see the LOCKOUT FIX note there):
  // without it the mandatory-photo gate's own "Sign out" button leaves #req-photo-overlay
  // (z-splash, no dismiss control) painted over the public site, and the signed-out
  // page keeps the previous user's profile/role. Same five resets, same order.
  document.body.classList.remove('qb-desktop');
  if (_reqPhotoTimer) { clearTimeout(_reqPhotoTimer); _reqPhotoTimer = 0; }
  document.getElementById('req-photo-overlay')?.remove();
  _reqPhotoFails = 0; _reqPhotoDeferred = false;
  userProfile = {};
  currentRole = null;
  currentDepts = [];
}
// The single funnel for "no user": every sign-out path (explicit, inactivity,
// force-logout, removed-user, wrong-portal) ends in the auth listener's null branch,
// which calls this. Installed PWA, or a visitor who asked for login -> login screen;
// anyone else (browser, signed out) -> the public website.
function showSignedOut() {
  try { localStorage.removeItem('bi-auth-hint'); } catch (_) {}
  if (_isStandalone() || window._wantLogin) showLogin(); else showSite();
}
// Wired by js/site.js (the footer "Team portal" link) and by the login screen's back link.
window.openLoginFromSite = function () { window._wantLogin = true; showLogin(); };
window.backToSiteFromLogin = function () {
  window._wantLogin = false;
  clearLoginError();
  document.getElementById('password').value = '';
  selectedLoginType = null;   // reset so a restored session is not gated by a stale portal pick
  document.getElementById('login-form-wrap').classList.add('hidden');
  document.getElementById('signup-form-wrap').classList.add('hidden');
  document.getElementById('login-role-picker').classList.remove('hidden');   // back to the picker
  // The website's "Team portal" link reaches this login view by reloading into /#login (js/site.js: the website view loads no app).
  // Leave that address behind, or a refresh after "Back to website" would land on the sign-in again instead of the site.
  try { if (location.hash.slice(1) === 'login') history.replaceState(history.state, '', location.pathname + location.search); } catch (_) {}
  showSite();
};

// ── Removed-user block screen (owner feature — employee offboarding) ─────
// Shown when users/{uid}.removed === true (see the auth.onAuthStateChanged
// gate above, and js/screens/people.js's renderTeamCards "Remove from
// system" action that sets the flag). Deliberately NOT routed through
// openPage/navigateTo/the app shell — those all assume an active signed-in
// user; this must render even though we're signing this user straight back
// out. A dedicated overlay appended directly to <body> (highest z-index in
// the app) so it covers the login screen AND the app shell regardless of
// which one was showing, with no close/back affordance other than its own
// Sign Out button — nothing else on the page is reachable underneath it.
function showRemovedUserScreen() {
  hideSplash();
  try { localStorage.removeItem('bi-auth-hint'); } catch (_) {}
  document.getElementById('login-screen')?.classList.add('hidden');
  document.getElementById('app-shell')?.classList.add('hidden');
  let el = document.getElementById('removed-user-screen');
  if (!el) {
    el = document.createElement('div');
    el.id = 'removed-user-screen';
    el.setAttribute('data-nosnippet', '');   // app-only markup, like the static screens in index.html: never quoted in a search snippet
    document.body.appendChild(el);
  }
  el.style.cssText = 'position:fixed;inset:0;z-index:var(--z-splash);display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg,#0F1114);color:var(--text,#fff);text-align:center';
  el.innerHTML = `
    <div style="max-width:420px;display:flex;flex-direction:column;align-items:center;gap:14px">
      <div style="font-size:44px" aria-hidden="true">🚫</div>
      <h2 style="margin:0;font-size:20px">You have been removed from the system</h2>
      <p style="margin:0;color:var(--text-muted,#9a9aa5);font-size:14px;line-height:1.5">You no longer work with Barro Industries. If you believe this is a mistake, contact your administrator.</p>
      <button id="removed-signout-btn" class="btn-primary" style="margin-top:6px">Sign Out</button>
    </div>`;
  document.getElementById('removed-signout-btn').addEventListener('click', () => {
    auth.signOut().catch(()=>{});
    window.location.reload();
  });
}
let _ptrInit = false;
function showApp() {
  hideSplash();
  _setView('app'); window._wantLogin = false;
  // The ONLY place a user is confirmed signed in and bootstrapped, hence the only
  // writer of the boot hint the <head> script reads (PUBLIC-WEBSITE-SPEC.md §4.2).
  try { localStorage.setItem('bi-auth-hint', '1'); } catch (_) {}
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  // a11y (Phase 188): explicit landmark roles on the shell — additive only,
  // the underlying elements already are semantic <header>/<nav>/<main> tags in
  // index.html, but explicit role+aria-label gives older/stricter AT a clean
  // read (e.g. two <nav>s need distinguishing labels). Static index.html
  // markup is a separate follow-up pass — this covers it via JS on load.
  document.getElementById('topbar')?.setAttribute('role', 'banner');
  document.getElementById('sidebar-nav')?.setAttribute('role', 'navigation');
  document.getElementById('sidebar-nav')?.setAttribute('aria-label', 'Primary');
  document.getElementById('bottom-nav')?.setAttribute('role', 'navigation');
  document.getElementById('bottom-nav')?.setAttribute('aria-label', 'Bottom');
  document.getElementById('top-nav-strip')?.setAttribute('role', 'navigation');
  document.getElementById('top-nav-strip')?.setAttribute('aria-label', 'Bottom');
  document.getElementById('page-content')?.setAttribute('role', 'main');
  // Init Lucide icons for static topbar elements
  if (window.lucide) lucide.createIcons();
  // Reset any iOS zoom that happened during login input
  _resetViewportZoom();
  // Pull-to-refresh (init once)
  if (!_ptrInit) { _ptrInit = true; initPullToRefresh(); }
}

// ── Pull-to-Refresh ───────────────────────────────
function initPullToRefresh() {
  // v14 (owner: "refresh only when at the top-most part of the page then pull
  // down") — RE-ENABLED with a strict top-only gate: the pull only arms when
  // the content is ALREADY resting at the EXACT top (scrollTop 0) AND no scroll
  // happened in the last 400ms. That kills the original misfire (a fast
  // scroll-back-up overshoot is still-settling momentum, not a deliberate pull).
  const mc  = document.getElementById('main-content');
  const ind = document.getElementById('ptr-indicator');
  if (!mc || !ind) return;

  // v14 accidental-touch retune (owner report): the G4 values were too easy
  // to trip while scrolling. Bigger dead zone + higher commits + momentum
  // guard + vertical axis-lock below = only a deliberate pull refreshes.
  const DEAD_ZONE    = 100;  // px ignored at the start of the drag (deliberate pulls only)
  const THRESHOLD    = 150;  // px past dead zone → soft refresh (navigateTo)
  const MIN_PULL_MS  = 320;  // a real pull is HELD this long; a fast scroll-flick is quicker → ignored
  const HARD_THRESH  = 280;  // px past dead zone → hard refresh (location.reload)
  const MAX_PULL     = 450;  // visual cap

  // SVG ring: circumference of r=14 circle = 2π×14 ≈ 87.96
  const CIRC = 2 * Math.PI * 14;
  const arc  = ind.querySelector('.ptr-ring-arc');
  const icon = ind.querySelector('.ptr-ring-icon');
  const lbl  = ind.querySelector('.ptr-label');

  let startY = 0, startTime = 0, pulling = false, refreshing = false, lastDy = 0, wasReady = false, wasHard = false;

  function setArc(pct) {
    if (!arc) return;
    // dashoffset: CIRC = empty, 0 = full ring
    arc.style.strokeDashoffset = String(CIRC * (1 - Math.min(pct, 1)));
  }

  function updateInd(dist) {
    const softPct = Math.min(dist / THRESHOLD, 1);
    const hard    = dist >= HARD_THRESH;
    const ready   = dist >= THRESHOLD;

    if (ready && !wasReady) window.haptic && window.haptic('light');   // v14 G2 — crossed soft (refresh) threshold
    if (hard && !wasHard) window.haptic && window.haptic('medium');    // v14 G2 — crossed hard (full reload) threshold
    wasReady = ready; wasHard = hard;

    // Slide in — travels further the more you pull
    const travel = Math.min(dist * 0.48, 52);
    ind.style.transform = `translateX(-50%) translateY(${travel}px)`;
    ind.style.opacity   = String(Math.min(softPct * 1.8, 1));
    // Owner req — the PAGE itself follows the finger down (native rubber-band),
    // so the pull is physical/deliberate, not just a floating icon. Damped so
    // it lags the finger, and capped. Reset (with spring-back) in hideInd().
    mc.style.transition = 'none';
    mc.style.transform  = `translateY(${Math.min(dist * 0.42, 120)}px)`;

    setArc(softPct);
    ind.classList.toggle('ptr-ready', ready);
    ind.classList.toggle('ptr-hard',  hard);
    ind.classList.remove('ptr-refreshing');

    if (icon) icon.textContent = ready ? '↑' : '↓';
    if (lbl)  lbl.textContent  = hard ? '🔄 Release for full reload' : ready ? 'Release to refresh' : 'Pull to refresh';
  }

  function hideInd() {
    ind.style.transition = 'transform .30s cubic-bezier(0.25,0.46,0.45,0.94), opacity .30s ease';
    ind.style.transform  = 'translateX(-50%) translateY(-90px)';
    ind.style.opacity    = '0';
    // Spring the pulled page back to rest.
    mc.style.transition = 'transform .32s cubic-bezier(0.25,0.46,0.45,0.94)';
    mc.style.transform  = '';
    setTimeout(() => {
      ind.style.transition = '';
      mc.style.transition = '';
      ind.classList.remove('ptr-ready','ptr-hard','ptr-refreshing');
      setArc(0);
      if (icon) icon.textContent = '↓';
    }, 320);
  }

  let _lastMcScrollAt = 0;
  mc.addEventListener('scroll', () => { _lastMcScrollAt = Date.now(); }, { passive: true });
  // Owner: "pull-down should only work when forced to scroll higher than the
  // top-most part." #main-content isn't always the real scroller (many pages
  // scroll inside a nested element), so mc.scrollTop alone read 0 mid-page and
  // let a fast scroll-flick trip a refresh. Walk the ACTUAL scroll chain under
  // the finger — if ANYTHING between the touch target and mc is scrolled even a
  // pixel from its own top, we're not at the top-most part, so never arm.
  function _scrolledAncestor(el) {
    let n = el;
    while (n && n !== document.body && n !== document.documentElement) {
      if (n.scrollHeight - n.clientHeight > 2 && n.scrollTop > 0) return true;
      n = n.parentElement;
    }
    return false;
  }
  mc.addEventListener('touchstart', e => {
    if (refreshing || _scrolledAncestor(e.target)) return;   // must be at the TRUE top of every scroller under the finger
    // momentum guard: a touch landing during/just after scroll momentum is a
    // scroll-stop, never the start of a deliberate pull
    if (Date.now() - _lastMcScrollAt < 400) return;   // let momentum fully settle first
    startY    = e.touches[0].clientY;
    startTime = Date.now();
    lastDy    = 0;
    pulling   = true;
    wasReady = false; wasHard = false;
  }, { passive: true });

  mc.addEventListener('touchmove', e => {
    if (!pulling || refreshing) return;
    if (_scrolledAncestor(e.target)) { pulling = false; hideInd(); return; }  // drag actually scrolled → not a top-pull
    const raw = e.touches[0].clientY - startY;
    if (raw <= 0) { pulling = false; hideInd(); return; }
    const dy = Math.max(0, raw - DEAD_ZONE);
    lastDy = dy;
    if (dy === 0) return;
    const elapsed = Date.now() - startTime;
    if (dy < 30 && elapsed < 120) return;
    updateInd(Math.min(dy, MAX_PULL));
  }, { passive: true });

  mc.addEventListener('touchend', async () => {
    if (!pulling) return;
    pulling = false;
    // Require a HELD, deliberate pull past the threshold — a fast scroll-flick
    // (short duration) never refreshes, even if it travelled far. (owner)
    if (lastDy < THRESHOLD || (Date.now() - startTime) < MIN_PULL_MS) { hideInd(); return; }

    const doHardReload = lastDy >= HARD_THRESH;
    refreshing = true;
    ind.classList.add('ptr-refreshing');
    if (lbl) lbl.textContent = doHardReload ? 'Reloading…' : 'Refreshing…';
    setArc(1); // fill ring completely

    if (doHardReload) {
      await new Promise(r => setTimeout(r, 500));
      location.reload();
      return;
    }
    try { await navigateTo(currentPage); } catch(e) { /* ignore */ }
    await new Promise(r => setTimeout(r, 400));
    hideInd();
    setTimeout(() => { refreshing = false; }, 340);
  }, { passive: true });
}

function _resetViewportZoom() {
  // Briefly force initial-scale=1 to snap iOS back to normal zoom,
  // then restore the original viewport (which allows user pinch-zoom).
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta) return;
  const original = meta.content;
  meta.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover';
  setTimeout(() => { meta.content = original; }, 300);
}

// ── User Profile ──────────────────────────────────
async function loadUserProfile(user) {
  try {
    // Perf: the payroll/{uid} doc is keyed by the already-known user.uid, so
    // it doesn't actually depend on the users-doc read below — fire both in
    // parallel instead of paying two sequential Firestore round trips on every
    // cold boot. .catch(()=>null) here (rather than letting it throw into the
    // outer try/catch) preserves the original "no own payroll doc yet → pay
    // reads as 0" behavior for the merge step further down.
    const payrollPromise = db.collection('payroll').doc(user.uid).get().catch(() => null);
    let snap = await db.collection('users').doc(user.uid).get();
    // No self-created profile (STATUS.md Open ruling #13): firestore.rules no
    // longer lets an account write its OWN users doc — every profile is written
    // server-side, by createStaffAccount or, for a login added by hand in the
    // Firebase console, by createUserDocOnAuthCreate. That trigger can lag the
    // first sign-in by a few seconds, so wait for it briefly; still nothing →
    // the catch below (a signed-in identity with no profile is refused by the rules).
    for (let i = 0; !snap.exists && i < 4; i++) {
      await new Promise(r => setTimeout(r, 1500));
      snap = await db.collection('users').doc(user.uid).get();
    }
    if (!snap.exists) throw new Error('No profile for this account yet.');
    userProfile  = { id: snap.id, ...snap.data() };
    // Merge the user's OWN pay (salary/allowance/deductions) from the protected
    // payroll/{uid} doc — pay no longer lives on the world-readable users doc.
    try {
      const paySnap = await payrollPromise;
      if (paySnap && paySnap.exists) userProfile = { ...userProfile, ...paySnap.data() };
    } catch(e) { /* no own payroll doc yet → pay reads as 0 */ }
    // DELIBERATELY NOT lowercased: currentRole is the raw stored value
    // (userProfile.role). Production really does contain role drift ('Manager')
    // and normalising HERE looks like the tidy fix, but it is only half a fix and
    // the dangerous half: firestore.rules compares getRole() against exact
    // lowercase literals, so a 'Manager' record is denied by the SERVER no matter
    // what the client believes. Normalising client-side would hand that user the
    // manager navigation and admin screens while every write they attempt is
    // refused — swapping a coherent "you are an employee" for an incoherent "you
    // are a manager whose every action fails". Today the two agree; that is worth
    // more than papering over the drift.
    // The DATA is the defect and is fixed in the data (see BETA-REVIEW notes).
    currentRole  = userProfile.role;
    // Support both old string 'department' and new array 'departments'
    if (Array.isArray(userProfile.departments) && userProfile.departments.length) {
      currentDepts = userProfile.departments;
    } else if (userProfile.department) {
      currentDepts = [userProfile.department];
    } else {
      currentDepts = [];
    }
    // Expose state on window so inline onclick handlers in templates can access them
    window.currentUser  = currentUser;
    window.currentRole  = currentRole;
    // Merge any confirmed government rates over the placeholder table. Best
    // effort and never awaited into the boot path: a failed load leaves the
    // placeholder, which keeps payroll BLOCKED — the safe direction.
    window.loadStatutoryTables && window.loadStatutoryTables();
    window.currentDepts = currentDepts;
    window.userProfile  = userProfile;
    applyUserUI();
  } catch(err) {
    console.error('Profile load error:', err);
    currentRole  = 'employee';
    currentDepts = [];
    userProfile  = { displayName: user.email, role: 'employee', departments: [], email: user.email };
    applyUserUI();
  }
}

function applyUserUI() {
  const initial  = (userProfile.displayName||'?')[0].toUpperCase();
  const roleName = ROLES[currentRole]?.label || currentRole;
  const ta = document.getElementById('topbar-avatar');
  if (ta) {
    ta.innerHTML = userProfile.photoUrl
      ? `<img src="${escHtml(safeHttpUrl(userProfile.photoUrl))}" style="width:34px;height:34px;border-radius:50%;object-fit:cover"/>`
      : initial;
    // On mobile the avatar IS the profile menu (Facebook-style) — tapping your
    // picture opens the drawer (settings, notification prefs, sign out, and a
    // "View My Profile →" link). This lets us drop the redundant second
    // hamburger from the top bar. On desktop it jumps straight to the page.
    ta.onclick = () => {
      const mobile = window.matchMedia ? window.matchMedia('(max-width:768px)').matches : window.innerWidth <= 768;
      if (mobile && typeof openProfileDrawer === 'function') openProfileDrawer();
      else navigateTo('my-profile');
    };
  }
  const mb = document.getElementById('topbar-menu-btn');
  if (mb) mb.onclick = openProfileDrawer;
  const sa = document.getElementById('sidebar-avatar');
  if (sa) sa.innerHTML = userProfile.photoUrl ? `<img src="${escHtml(safeHttpUrl(userProfile.photoUrl))}"/>` : initial;
  const sn = document.getElementById('sidebar-user-name');
  if (sn) sn.textContent = userProfile.displayName || userProfile.email;
  const sr = document.getElementById('sidebar-user-role');
  if (sr) sr.textContent = roleName;
  const sd = document.getElementById('sidebar-user-dept');
  if (sd) sd.textContent = currentDepts.join(' · ') || '';

  // Profile photo is MANDATORY — it's required to issue the Barro Industries
  // company ID. Show a blocking gate until a photo is set; it's idempotent +
  // self-guards.
  if (!userProfile.photoUrl && currentRole) {
    _reqPhotoTimer = setTimeout(requireProfilePhoto, 800);
  }
}

// Blocking gate: a user with no profile photo must upload one before
// using the app, because the digital company ID can't be generated without it.
function requireProfilePhoto() {
  _reqPhotoTimer = 0;
  // AUTH FIRST. userProfile/currentRole are module globals that outlive a
  // sign-out, so they are NOT evidence anybody is signed in. Without this the
  // gate rendered over the LOGIN screen after a sign-out/expiry/force-logout,
  // and because it has no dismiss control the user was trapped there — while
  // the upload failed anyway, since Storage's isSignedIn() is false with no
  // authenticated user. Checking auth.currentUser is the only honest test.
  try { if (!auth || !auth.currentUser) return; } catch (_) { return; }
  if (!userProfile || userProfile.photoUrl) return;       // already set
  if (!currentRole) return;                               // no role yet — nothing to gate
  if (_reqPhotoDeferred) return;                          // user chose to continue without one (see below)
  if (document.getElementById('req-photo-overlay')) return;
  const ov = document.createElement('div');
  ov.id = 'req-photo-overlay';
  // Wave 6 D1: mandatory blocking gate — must outrank dialogs (var(--z-dialog)
  // is only 5000) AND the new toast/system-banner tiers, so it reuses the
  // highest existing token (--z-splash) rather than var(--z-dialog). This
  // preserves the pre-existing "always on top of literally everything"
  // behavior (was a raw 100000 literal) instead of letting a dialog, toast,
  // or system banner render over a screen the user cannot dismiss without
  // uploading a required photo.
  ov.style.cssText = 'position:fixed;inset:0;z-index:var(--z-splash, 9999);background:rgba(8,11,20,0.92);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:20px';
  ov.innerHTML = `
    <div style="max-width:380px;width:100%;background:var(--surface,#1e2433);border:1px solid var(--border);border-radius:18px;padding:26px;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.5)">
      <div style="width:84px;height:84px;border-radius:50%;background:var(--surface2,#252b3b);display:flex;align-items:center;justify-content:center;font-size:40px;margin:0 auto 14px">${emojiIcon('📷',40)}</div>
      <h3 style="margin:0 0 8px;font-size:18px;color:var(--text)">Profile photo required</h3>
      <p style="font-size:13px;color:var(--text-muted);line-height:1.6;margin:0 0 18px">A clear photo of yourself is needed to generate your <strong>Barro Industries company ID</strong>. Please upload one to continue.</p>
      <button id="req-photo-btn" class="btn-primary" style="width:100%">${emojiIcon('📤',16)} Upload Photo</button>
      <div id="req-photo-status" style="font-size:12px;color:var(--text-muted);margin-top:10px;line-height:1.5"></div>
      <div id="req-photo-escape" class="hidden" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border)">
        <p style="font-size:12px;color:var(--text-muted);line-height:1.6;margin:0 0 10px">Still not working? Continue for now — we'll ask again next time you sign in. Your company ID can't be issued until a photo is added.</p>
        <button id="req-photo-skip" class="btn-secondary" style="width:100%">Continue without a photo</button>
      </div>
      <button id="req-photo-signout" class="btn-secondary btn-sm" style="width:100%;margin-top:10px;background:none;border:none;color:var(--text-muted);font-size:12px;text-align:center;justify-content:center">Sign out</button>
    </div>`;
  if (window.lucide) lucide.createIcons({ nodes: [ov] });
  document.body.appendChild(ov);

  // NEVER TRAP THE USER (2026-08-08). This overlay is full-screen at
  // var(--z-splash) with nothing beneath it reachable, so before this every
  // upload failure was a total, permanent lockout from the app — worse than the
  // missing photo it exists to collect. The photo is a POLICY requirement (it
  // feeds the printed company ID); it protects no data, so denying all access
  // over it can never be the right trade. Two exits, deliberately asymmetric:
  //   • Sign out — always available, zero conditions. The minimum any blocking
  //     screen owes the person behind it (showRemovedUserScreen sets the same
  //     precedent), and the only way out if the account itself is the problem.
  //   • Continue without a photo — revealed only after 2 failed attempts, so
  //     the gate still does its job for everyone whose upload works, and only
  //     yields to someone it has demonstrably failed. It defers for the SESSION
  //     only (module flag, cleared by showLogin at the session boundary), so
  //     the policy is re-asserted on the next sign-in rather than waived.
  const revealEscape = () => { if (_reqPhotoFails >= 2) ov.querySelector('#req-photo-escape')?.classList.remove('hidden'); };
  revealEscape();   // an escape already earned this session survives a re-render
  ov.querySelector('#req-photo-signout').onclick = () => {
    window.resetSessionOverlays();
    auth.signOut().catch(err => console.error('[profile-photo] sign-out failed', err));
  };
  ov.querySelector('#req-photo-skip').onclick = () => {
    _reqPhotoDeferred = true;
    ov.remove();
    Notifs.showToast('You can add your photo any time from your profile.', 'info');
  };

  ov.querySelector('#req-photo-btn').onclick = () => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*';
    input.onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      const st = ov.querySelector('#req-photo-status');
      if (st) st.textContent = 'Uploading…';
      // One line of evidence, unconditionally. The old catch discarded `err`
      // entirely, which is why an upload that had been failing deterministically
      // could not be diagnosed from the phone it was failing on. type is the
      // load-bearing field: '' is the iOS picker case (see drive.js).
      console.info('[profile-photo] picked', { name: file.name, type: file.type || '(empty)', size: file.size });

      // STEP 1 — Storage. Its own try: these operations used to share ONE
      // catch, so a successful upload followed by a failed users-doc write
      // still reported "Upload failed" and left the user behind the gate.
      let url;
      try {
        url = await Drive.uploadProfilePhoto(file, currentUser.uid);
      } catch (err) {
        console.error('[profile-photo] upload failed', (err && err.code) || '(no code)', err);
        _reqPhotoFails++;
        // ORDER MATTERS. revealEscape() runs FIRST, before anything that can
        // throw. Drive.uploadErrorMessage is a cross-file call: if drive.js
        // failed to evaluate, or a stale cached asset predates the new export,
        // calling it throws a TypeError out of this catch — and every later
        // line, including the escape hatch, is skipped. The overlay then sits
        // on "Uploading…" forever with no message and no way out, which is
        // precisely the lockout this gate was rewritten to eliminate. A catch
        // whose job is "never trap the user" must not depend on anything.
        revealEscape();
        let msg = 'Upload failed — please try again.';
        msg = _uploadErrMsg(err);
        if (st) st.textContent = msg; else Notifs.showToast(msg, 'error');
        return;
      }

      // STEP 2 — persist. With Firestore offline persistence enabled this
      // promise only settles on server ack, so on a dead link it hangs forever
      // and the gate sits on "Saving…" with no error and no exit. The write is
      // durably queued in IndexedDB either way, so a timeout must NOT keep the
      // user here — let them through and say so.
      if (st) st.textContent = 'Saving…';
      let synced = true;
      try {
        await Promise.race([
          db.collection('users').doc(currentUser.uid).update({ photoUrl: url }),
          new Promise((_r, rej) => setTimeout(() => rej(_reqPhotoErr('app/save-timeout')), 20000))
        ]);
      } catch (err) {
        console.error('[profile-photo] saving photoUrl failed', (err && err.code) || '(no code)', err);
        if (err && err.code === 'app/save-timeout') {
          synced = false;   // queued locally; it will land when the link returns
        } else {
          _reqPhotoFails++;
          if (st) st.textContent = `Photo uploaded, but saving it failed — ${_uploadErrMsg(err)}`;
          revealEscape();
          return;
        }
      }

      userProfile.photoUrl = url;
      applyUserUI();
      ov.remove();
      if (synced) Notifs.success('Photo saved — your company ID is ready!');
      else Notifs.showToast('Photo uploaded — it will finish saving once you’re back online.', 'info');
    };
    input.click();
  };
}

// Typed error for the save-timeout race above — matches the Object.assign(new
// Error(...), { code }) idiom used for upload errors in js/drive.js and
// js/screens/worker.js, so the catch can tell a timeout from a real failure.
function _reqPhotoErr(code) {
  return Object.assign(new Error(code), { code });
}

// showPhotoPrompt (non-blocking "Add a profile photo" corner banner) —
// DELETED, Wave 7 Pass 10 cleanup (2026-08-03). Verified zero callers
// (grepped clean; only match anywhere was its own definition line):
// superseded by requireProfilePhoto() above, the actual blocking gate wired
// to applyUserUI() via setTimeout(requireProfilePhoto, 800).

// ── Login ─────────────────────────────────────────
function initLogin() {
  // Pre-fill saved email. 'bi-saved-email' means ONLY "pre-fill the email field" —
  // it deliberately no longer drives the Keep-me-signed-in checkbox (see below).
  const savedEmail = localStorage.getItem('bi-saved-email');
  if (savedEmail) {
    document.getElementById('email').value = savedEmail;
  }

  // ── "Keep me signed in on this device" — its own key, DEFAULT ON ──────────
  // Until 2026-08-09 this checkbox was derived from 'bi-saved-email', which made
  // it SELF-SEALING once a0f355f (2026-08-04) wired it to auth persistence:
  //   box starts unticked (no `checked` attr, no saved email)
  //     -> the submit handler takes the SESSION branch
  //     -> SESSION lives in sessionStorage, so the session dies when the iOS
  //        home-screen PWA is closed
  //     -> the same handler then DELETES 'bi-saved-email'
  //     -> next launch the box is unticked again. Closed loop, no exit.
  // The owner was signed out on every single exit with no way back short of
  // noticing a checkbox labelled like an email-prefill convenience. Persist the
  // CHOICE under its own key and default it ON; absent (every existing device)
  // reads as ON, so the fix self-heals without the user doing anything.
  const rememberEl = document.getElementById('remember-me');
  if (rememberEl) rememberEl.checked = localStorage.getItem('bi-remember-choice') !== '0';

  // ── Session-persistence disclosure ────────────────────────────────────────
  // A session that cannot survive closing the app is something the user must be
  // TOLD, not something they discover by being logged out. firebase-config.js
  // publishes the real outcome on window.__authPersistence and fires
  // 'auth-persistence-change' when it resolves; surface it here, and stamp it on
  // the version line so the owner's next report carries the persistence actually
  // in effect and the actual error code instead of another round of guessing.
  function paintPersistenceState() {
    const st = window.__authPersistence || {};
    const note = document.getElementById('login-persist-note');
    const degraded = st.effective === 'SESSION' || st.effective === 'NONE' || st.effective === 'unknown';
    if (note && !note.dataset.userToggled) {
      if (degraded && rememberEl && rememberEl.checked) {
        // Asked for LOCAL, didn't get it — the device itself can't save sessions.
        note.textContent = "This device can't save your session — you'll need to sign in again after closing the app.";
        note.classList.remove('hidden');
      } else {
        note.classList.add('hidden');
      }
    }
    // The version line itself is owned by _applyBrandVersion (index.html), which
    // re-runs on window 'load' and would clobber anything written here. It reads
    // window.__authPersistence directly, so just re-run it.
    try { window._applyBrandVersion && window._applyBrandVersion(); } catch (e) {}
  }
  paintPersistenceState();
  // PERF-WAVE1 WP1 §1f — idempotent rebind. paintPersistenceState is a fresh
  // closure every showLogin() call, so a same-scope removeEventListener
  // using THIS invocation's reference would be a no-op against a PREVIOUS
  // invocation's listener (different function identity, same name) — the
  // handle has to be hoisted onto a stable window slot for removal to
  // actually find the old one. Without this, every showLogin() (logout ->
  // login screen shown again, auth-state flap, etc.) added one more listener
  // that never gets removed.
  if (window._loginPersistHandler) window.removeEventListener('auth-persistence-change', window._loginPersistHandler);
  window._loginPersistHandler = paintPersistenceState;
  window.addEventListener('auth-persistence-change', window._loginPersistHandler);

  // Unticking is now a real decision with a real consequence, so say so at the
  // moment it is made rather than after the app has already signed them out.
  rememberEl?.addEventListener('change', () => {
    const note = document.getElementById('login-persist-note');
    if (!note) return;
    if (!rememberEl.checked) {
      note.dataset.userToggled = '1';
      note.textContent = "You'll be signed out when you close the app.";
      note.classList.remove('hidden');
    } else {
      delete note.dataset.userToggled;
      paintPersistenceState();   // fall back to a genuine device-capability warning, if any
    }
  });
  // Legacy guest login was removed from index.html — clear its stale key. (A device
  // still holding 'bi-guest-name' used to throw here on the missing #guest-name
  // element, which blocked the auth listener from attaching → app stuck on splash.)
  localStorage.removeItem('bi-guest-name');

  // Role picker cards (admin / employee)
  document.querySelectorAll('.login-role-card[data-type]').forEach(card => {
    card.addEventListener('click', () => {
      const type = card.dataset.type;
      selectedLoginType = type; // store for post-login role check
      document.getElementById('login-type-pill').textContent = LOGIN_TYPE_LABELS[type] || type;
      document.getElementById('login-role-picker').classList.add('hidden');
      const fw = document.getElementById('login-form-wrap');
      fw.classList.remove('hidden');
      fw.classList.add('login-form-slide-in');
      document.getElementById('email').focus();
      if (window.lucide) lucide.createIcons({ nodes: [fw] });
    });
  });

  // Sign Up button
  document.getElementById('signup-btn')?.addEventListener('click', () => {
    document.getElementById('login-role-picker').classList.add('hidden');
    const sfw = document.getElementById('signup-form-wrap');
    sfw.classList.remove('hidden');
    document.getElementById('signup-name').focus();
    if (window.lucide) lucide.createIcons({ nodes: [sfw] });
  });

  // Sign Up back
  document.getElementById('signup-back-btn')?.addEventListener('click', () => {
    document.getElementById('signup-form-wrap').classList.add('hidden');
    document.getElementById('login-role-picker').classList.remove('hidden');
    document.getElementById('signup-error').classList.add('hidden');
    document.getElementById('signup-success').classList.add('hidden');
  });

  // Sign Up submit
  document.getElementById('signup-submit-btn')?.addEventListener('click', async () => {
    const name  = document.getElementById('signup-name').value.trim();
    const email = document.getElementById('signup-email').value.trim();
    const phone = document.getElementById('signup-phone').value.trim();
    const errEl = document.getElementById('signup-error');
    errEl.classList.add('hidden');
    if (!name)  { errEl.textContent = 'Full name is required.'; errEl.classList.remove('hidden'); return; }
    if (!email) { errEl.textContent = 'Email address is required.'; errEl.classList.remove('hidden'); return; }
    if (!phone) { errEl.textContent = 'Phone number is required.'; errEl.classList.remove('hidden'); return; }
    document.getElementById('signup-btn-text').textContent = 'Submitting…';
    document.getElementById('signup-spinner').classList.remove('hidden');
    document.getElementById('signup-submit-btn').disabled = true;
    try {
      await db.collection('signup_requests').add({
        fullName: name, email, phone,
        status: 'pending',
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      document.getElementById('signup-success').classList.remove('hidden');
      document.getElementById('signup-name').value = '';
      document.getElementById('signup-email').value = '';
      document.getElementById('signup-phone').value = '';
    } catch(e) {
      errEl.textContent = 'Submission failed. Check your connection.';
      errEl.classList.remove('hidden');
    }
    document.getElementById('signup-btn-text').textContent = 'Submit Application';
    document.getElementById('signup-spinner').classList.add('hidden');
    document.getElementById('signup-submit-btn').disabled = false;
  });

  // "Back to website" (PUBLIC-WEBSITE-SPEC.md §5.3) — window.backToSiteFromLogin is defined next to showSite().
  document.getElementById('login-site-back')?.addEventListener('click', window.backToSiteFromLogin);

  // Back button (regular login)
  document.getElementById('login-back-btn')?.addEventListener('click', () => {
    document.getElementById('login-form-wrap').classList.add('hidden');
    document.getElementById('login-role-picker').classList.remove('hidden');
    clearLoginError();
    document.getElementById('password').value = '';
    selectedLoginType = null; // reset so restored sessions aren't gated
  });

  document.getElementById('login-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    setLoginLoading(true); clearLoginError();
    try {
      let input = document.getElementById('email').value.trim();
      let emailToUse = input;

      // Username login: no @ means it's a username, look up their auth email.
      // v12 WS19: resolves via the public usernames/{u} map instead of querying
      // /users directly — that query ran pre-auth (request.auth is still null
      // here), and /users' read rule requires isAuth(), so this always denied
      // before the map existed (worker username login was silently broken).
      if (!input.includes('@')) {
        const unameDoc = await db.collection('usernames').doc(input.toLowerCase()).get();
        if (!unameDoc.exists) {
          showLoginError('No account found with that username. Contact HR.');
          setLoginLoading(false); return;
        }
        emailToUse = unameDoc.data().email;
        if (!emailToUse) {
          showLoginError('Account not configured. Contact HR.');
          setLoginLoading(false); return;
        }
      }

      const remember = document.getElementById('remember-me').checked;
      // Must set persistence BEFORE signInWithEmailAndPassword — it only applies to the
      // sign-in call that follows it, not retroactively. LOCAL (ticked, and now the
      // DEFAULT — see initLogin) is IndexedDB-backed and survives app/tab close for
      // ~10 days, which is what keeps the session and background push alive on the
      // home-screen PWA. SESSION (unticked) is sessionStorage-backed and ends the
      // moment the app fully closes — intentionally weaker, and the entire point of
      // the opt-out on a shared/kiosk machine, so losing push continuity there is
      // expected rather than a bug to "fix" back to LOCAL.
      //
      // RATCHET GUARD: setPersistence MIGRATES a session that already exists, so the
      // SESSION branch is one-way — it would silently convert a working LOCAL login
      // into a session-only one. Only ever take it on a genuinely fresh sign-in
      // (no currentUser). Upgrading to LOCAL is always safe, so it is unconditional.
      try {
        // Stand the boot retry loop down: an explicit user choice outranks the
        // default, and a late retry must not migrate a deliberate kiosk login.
        if (window.__authPersistence) window.__authPersistence.userChoiceApplied = true;
        if (remember || !auth.currentUser) {
          await auth.setPersistence(
            remember ? firebase.auth.Auth.Persistence.LOCAL
                     : firebase.auth.Auth.Persistence.SESSION
          );
          if (window.__authPersistence) {
            Object.assign(window.__authPersistence, {
              requested: remember ? 'LOCAL' : 'SESSION',
              effective: remember ? 'LOCAL' : 'SESSION',
              error: null, at: Date.now()
            });
          }
        }
      } catch (e) {
        // Private-mode / in-app webviews can reject setPersistence. Don't fail the
        // sign-in over it — but don't pretend it worked either. Record the real
        // state so the login screen and the next bug report carry it.
        if (window.__authPersistence) {
          Object.assign(window.__authPersistence, {
            requested: remember ? 'LOCAL' : 'SESSION',
            effective: 'unknown',
            error: (e && (e.code || e.message)) || String(e), at: Date.now()
          });
        }
        try { window.logClientError && window.logClientError(e, 'login setPersistence'); } catch (_) {}
      }
      // Repaint the version lines off the new state (the sidebar footer is what the
      // owner can still read once he's signed in and no longer sees the login screen).
      try {
        window.dispatchEvent(new CustomEvent('auth-persistence-change', {
          detail: { effective: window.__authPersistence && window.__authPersistence.effective }
        }));
      } catch (_) {}

      await auth.signInWithEmailAndPassword(emailToUse, document.getElementById('password').value);
      // Remember the CHOICE independently of the email pre-fill — storing it only
      // inside 'bi-saved-email' is what made the unticked state self-sealing.
      localStorage.setItem('bi-remember-choice', remember ? '1' : '0');
      if (remember) {
        localStorage.setItem('bi-saved-email', input);
      } else {
        localStorage.removeItem('bi-saved-email');
      }
    } catch(err) { showLoginError(friendlyError(err.code)); setLoginLoading(false); }
  });

  document.getElementById('forgot-btn')?.addEventListener('click', async () => {
    const email = document.getElementById('email').value.trim();
    if (!email) { showLoginError('Enter your email first.'); return; }
    try {
      await auth.sendPasswordResetEmail(email);
      document.getElementById('reset-sent').classList.remove('hidden');
    } catch(err) { showLoginError(friendlyError(err.code)); }
  });
  document.getElementById('pw-toggle')?.addEventListener('click', () => {
    const pw = document.getElementById('password');
    pw.type = pw.type === 'password' ? 'text' : 'password';
    const icon = pw.type === 'password' ? 'eye' : 'eye-off';
    document.getElementById('pw-toggle').innerHTML = `<i data-lucide="${icon}"></i>`;
    if (window.lucide) lucide.createIcons({ nodes: [document.getElementById('pw-toggle')] });
  });
  document.getElementById('logout-btn')?.addEventListener('click', () => {
    Notifs.stopListener();
    window.resetSessionOverlays();   // session boundary — see resetSessionOverlays
    auth.signOut();
  });
  if (window.lucide) lucide.createIcons({ nodes: [document.getElementById('login-screen')] });
}

// ── Password Generator ────────────────────────────
// Fully random (review 2026-12-29). It was surname + 3 digits + 1 symbol: 5,400 combinations, with the pattern public.
// 12 characters from 54 unambiguous ones, dash-grouped so it can be read out. The name is no longer used.
function generatePassword() {
  const A = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const out = [];
  while (out.length < 12) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 216) out.push(A[b % 54]);   // 216 = 4 x 54, so every character is equally likely
  }
  return out.join('').replace(/(.{4})(?=.)/g, '$1-');
}
function setLoginLoading(on) {
  document.getElementById('login-btn-text').textContent = on ? 'Signing in…' : 'Sign In';
  document.getElementById('login-spinner').classList.toggle('hidden', !on);
  document.getElementById('login-btn').disabled = on;
}
function showLoginError(msg) { const el=document.getElementById('login-error'); el.textContent=msg; el.classList.remove('hidden'); }
function clearLoginError() { document.getElementById('login-error').classList.add('hidden'); document.getElementById('reset-sent')?.classList.add('hidden'); }
function friendlyError(code) {
  return {
    'auth/user-not-found':          'No account found. Contact HR.',
    'auth/wrong-password':          'Incorrect password.',
    'auth/invalid-email':           'Invalid email or username.',
    'auth/too-many-requests':       'Too many attempts. Try later.',
    'auth/invalid-credential':      'Incorrect username or password.',
    // Re-audit 2026-08-03 — these three fall-through cases each need a
    // different response (retry vs. contact HR vs. try again shortly), but
    // all silently rendered the same generic 'Sign-in failed.' before this.
    'auth/network-request-failed':  'No internet connection. Check your network and try again.',
    'auth/user-disabled':           'This account has been disabled. Contact HR.',
    'auth/internal-error':          'Something went wrong on our end. Please try again in a moment.'
  }[code] || 'Sign-in failed.';
}

// ── Theme (WS42 Phase 4 — Light / Dark / Astral + Auto) ──────────────────
const THEMES = {
  auto:   { label: 'Auto',   cls: () => matchMedia('(prefers-color-scheme: dark)').matches ? 'theme-dark' : 'light' },
  light:  { label: 'Light',  cls: 'light' },
  dark:   { label: 'Dark',   cls: 'theme-dark' },
  astral: { label: 'Astral', cls: 'theme-astral' },
};
// cls may now be a string | null | function → string|null. Resolve everywhere via _themeCls().
function _themeCls(t){ const c = THEMES[t] && THEMES[t].cls; return typeof c === 'function' ? c() : c; }

// Pre-WS42 stored values migrate onto the new 3-theme set, once, in place.
const THEME_MIGRATION = { office: 'light', pink: 'light', grey: 'light', midnight: 'dark' };

function initTheme() {
  // Default is Light (decided 2026-07-08, reaffirmed WS42). Users who already
  // picked a theme keep their choice — old theme names migrate transparently.
  let stored = localStorage.getItem('bi-theme');
  if (stored && THEME_MIGRATION[stored]) {
    stored = THEME_MIGRATION[stored];
    localStorage.setItem('bi-theme', stored);
  }
  setTheme(stored || 'light', false);
  // When 'auto' is active, follow the OS scheme instantly (no reload).
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const onOsScheme = () => { if ((localStorage.getItem('bi-theme') || 'light') === 'auto') setTheme('auto', false); };
  mq.addEventListener ? mq.addEventListener('change', onOsScheme) : mq.addListener(onOsScheme);
}

function setTheme(theme, persist = true) {
  if (THEME_MIGRATION[theme]) theme = THEME_MIGRATION[theme]; // defensive — old callers/links may still pass a legacy key
  if (!THEMES[theme]) theme = 'light';
  const html = document.documentElement;
  // strip every class any theme (current + legacy) could add
  ['light','theme-office','theme-midnight','theme-pink','theme-grey','theme-dark','theme-astral'].forEach(c => html.classList.remove(c));
  const cls = _themeCls(theme);
  if (cls) cls.split(' ').forEach(c => html.classList.add(c));
  if (persist) localStorage.setItem('bi-theme', theme);
  _syncThemeColorMeta();          // keep <meta name=theme-color> in step with the rendered theme
  // v12 WS40 — lets any open chart-bearing screen (Analytics) re-render its
  // chrome colors live, including the 'auto' matchMedia flip (initTheme already
  // routes that through setTheme('auto', false), so no second listener needed).
  window.dispatchEvent(new CustomEvent('bi-theme-change'));
}
// Read the resolved --theme-color (falls back to --bg) and write it to the meta tag.
function _syncThemeColorMeta(){
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
  const cs = getComputedStyle(document.documentElement);
  const c = (cs.getPropertyValue('--theme-color') || cs.getPropertyValue('--bg') || '').trim();
  if (c) meta.setAttribute('content', c);
}

function getTheme() {
  const stored = localStorage.getItem('bi-theme');
  return (stored && THEME_MIGRATION[stored]) || stored || 'light';
}

// ── Navigation ────────────────────────────────────
function buildNav() {
  buildSidebarNav(); buildBottomNav(); buildTopNavStrip();
  // Global search is internal-only — show the topbar magnifier for everyone except Brilliant-Steel-only staff (and the laid off)
  const gs = document.getElementById('global-search-btn');
  if (gs) { gs.style.display = (isBrilliantOnly() || (window.isLaidOff && window.isLaidOff())) ? 'none' : ''; gs.setAttribute('aria-label', 'Global search'); }
  // v12 WS42 nav-consolidation — the standalone topbar-depts-btn (grid icon)
  // and topbar-chat-btn were removed: Chat is already a center top-nav-strip
  // tab, and departments stay reachable via the persistent sidebar (each of
  // currentDepts is listed there; admins get an explicit "All Departments"
  // entry in getSidebarItems). deptsForSwitcher()/buildDeptsPanel() and the
  // #depts-panel/#depts-list/#depts-backdrop markup they drove were DELETED,
  // Wave 7 Pass 10 cleanup (2026-08-03) — verified zero callers (their only
  // caller was the removed topbar-depts-btn, which no longer exists in
  // index.html either).
  // a11y: label icon-only topbar nav controls.
  document.getElementById('menu-toggle')?.setAttribute('aria-label', 'Open menu');
  placeTopbarActions();
}

function isPresident() { return currentRole === 'president'; }
// v14 re-audit fix — the role pickers on Invite Team Member (js/screens/
// people.js), Add Employee Profile and Create Worker Account (js/screens/
// dashboards.js) all rendered window.ROLES unfiltered, so a MANAGER could mint
// a brand-new President account and sign into it. firestore.rules' users
// CREATE rule is the real boundary and now refuses that (only the President
// may mint role:'president', mirroring the UPDATE rule). This helper keeps the
// UI honest about it — and matters beyond cosmetics on the two flows that
// create the Firebase Auth account BEFORE writing the users doc: offering an
// option the rules will refuse would leave an orphaned Auth account behind.
// Returns Object.entries(ROLES) minus 'president' for everyone but the
// President, so call sites can drop it in verbatim.
window.assignableRoles = function () {
  return Object.entries(window.ROLES || {})
    .filter(([k]) => k !== 'president' || isPresident());
};
// Type-B (Production, weekly) self-service worker — payClass lives on
// payroll/{uid} and is merged onto window.userProfile by loadUserProfile()
// above (own-uid read, firestore.rules payroll/{uid}). Set via js/screens/
// hr.js's "Employee Type" selector (Edit Payroll). See js/screens/worker.js's
// file header for the full Type-B architecture (worker_profiles.linkedUid
// bridge, attendance_worker schema, geofencing).
function isTypeBWorker() { return !!(window.userProfile && userProfile.payClass === 'production'); }
function isBrilliantOnly() { return currentDepts.length === 1 && currentDepts[0] === 'Brilliant Steel'; }

// v14 C1 — which NAV_REGISTRY variant bucket the signed-in user's chrome comes
// from. SAME branch order as the pre-C1 getSidebarItems/_primaryNavItems
// (admin → brilliant-only → workerB → staff) so every existing role/dept
// combination resolves to the identical bucket it did before.
function _navVariant() {
  // LAYOFF-SPEC — layoff lockdown beats every other variant, including admin
  // and Type-B: whoever is laid off gets the minimal chrome, full stop.
  if (window.isLaidOff && window.isLaidOff()) return 'laidOff';
  const pres = isPresident() || currentRole === 'manager' || currentRole === 'secretary';
  if (pres) return 'admin';
  if (isBrilliantOnly()) return 'bsOnly';
  // Type-B (Production, weekly self-service worker) — checked after the
  // admin branch above (an admin never resolves here in practice, but this
  // keeps the same "higher tiers win" order the rest of this function already
  // follows) so their own chrome is never downgraded to the minimal
  // Home/Chat/Profile bar meant for a production floor worker.
  if (isTypeBWorker()) return 'workerB';
  return 'staff';
}
// Evaluate a NAV_REGISTRY predicate by name (live state, not baked into the
// registry — see config.js NAV_REGISTRY comment).
function _navPredicateOk(name) {
  const fn = window.NAV_REGISTRY && window.NAV_REGISTRY.predicates && window.NAV_REGISTRY.predicates[name];
  return typeof fn === 'function' ? !!fn() : false;
}
// Departments — appear ABOVE the Management section, in the 'staff' sidebar
// variant only. The Accountant (finance role) always sees the Finance
// department even when not explicitly assigned to it; Finance is their one
// department (Sales Orders, Payroll, Ledger, etc. all live inside the Finance
// hub as tabs). Per-user data, not static nav config — NAV_REGISTRY's 'staff'
// list marks WHERE this goes with a `{deptLoop:true}` placeholder; this is
// that block, unchanged from the pre-C1 inline version.
function _pushDeptNavItems(items) {
  const navDepts = (currentRole === 'finance' && !currentDepts.includes('Finance'))
    ? ['Finance', ...currentDepts]
    : currentDepts;
  navDepts.forEach((dept, i) => {
    const cfg = DEPARTMENTS[dept];
    // v12 WS42 Phase 21 — dept nav items get their own harmonized color tile
    // (inline background override beats the generic `dept:*` orange CSS rule).
    if (cfg) items.push({ icon: cfg.icon, iconHtml: `<span class="nav-icon" style="background:${cfg.gradient}">${emojiIcon(cfg.lucideIcon||cfg.icon,18)}</span>`, label: dept, page: `dept:${dept}`, section: i === 0, sectionLabel: 'My Departments' });
  });
}
function getSidebarItems() {
  const reg = window.NAV_REGISTRY;
  const variant = _navVariant();
  const items = [];
  (reg.sidebarUniversal || []).forEach(e => {
    items.push({ icon: e.icon, label: e.label, page: e.page });
  });
  // A group's heading rides on its FIRST entry. If that entry is conditional
  // and gets filtered out, the heading must move to the next surviving entry —
  // otherwise the rest of the group silently merges into the group ABOVE it and
  // ends up under someone else's label. Carrying it forward makes group
  // boundaries independent of which members a given role can see.
  let pendingSection = null;
  (reg.sidebar[variant] || []).forEach(e => {
    if (e.deptLoop) { _pushDeptNavItems(items); return; }
    if (e.section && e.sectionLabel) {
      pendingSection = { label: e.sectionLabel };
    }
    if (e.when && !_navPredicateOk(e.when)) return;
    const item = { icon: e.icon, label: e.label, page: e.page };
    if (pendingSection) {
      item.section = true;
      item.sectionLabel = pendingSection.label;
      pendingSection = null;
    } else if (e.section) {
      item.section = true;
      if (e.sectionLabel) item.sectionLabel = e.sectionLabel;
    }
    items.push(item);
  });
  // Freelancers have no attendance duty — drop the tab rather than render a
  // punch clock nobody expects them to use (same predicate gates the 7–9 AM
  // reminder in onAuthStateChanged and the bottom nav in _primaryNavItems).
  return window.isAttendanceExempt(window.userProfile)
    ? items.filter(i => i.page !== 'attendance') : items;
}

function _navIcon(icon) {
  // Lucide icon names are lowercase kebab-case; emoji/dept icons are not
  if (icon && /^[a-z][a-z0-9-]*$/.test(icon)) {
    return `<span class="nav-icon"><i data-lucide="${icon}"></i></span>`;
  }
  return `<span class="nav-icon emoji-icon">${icon}</span>`;
}
function _bnIcon(icon) {
  if (icon && /^[a-z][a-z0-9-]*$/.test(icon)) {
    return `<span class="bn-icon"><i data-lucide="${icon}"></i></span>`;
  }
  return `<span class="bn-icon emoji-icon">${icon}</span>`;
}

function buildSidebarNav() {
  const nav = document.getElementById('sidebar-nav');
  if (!nav) return;
  const items = getSidebarItems();

  // Group headings are PLAIN LABELS, not dropdowns (owner, 2026-08-10: "remove
  // the dropdowns in the app drawer"). They were made foldable when this list
  // ran to 23 entries and folding was the only way to make it fit; the same day
  // it was cut to eleven, at which point a chevron you have to tap to reveal
  // four items is friction buying nothing. The heading now orients, and every
  // destination is visible without a click.
  let lastSectionLabel = null;
  nav.innerHTML = items.map(item => {
    let secLabel = '';
    if (item.section) {
      const label = item.sectionLabel || 'Management';
      if (label !== lastSectionLabel) {
        secLabel = `<div class="nav-section-label">${escHtml(label)}</div>`;
        lastSectionLabel = label;
      }
    }
    // v12 WS42 Phase 15: label wrapped in .nav-label (was a bare text node) so the
    // 820–1023px icon-rail tier can hide it via CSS; title="" gives that tier a
    // native hover tooltip for free — no new tooltip JS needed.
    return `${secLabel}<button class="nav-item pressable" data-page="${item.page}" title="${escHtml(item.label)}">${item.iconHtml || _navIcon(item.icon)}<span class="nav-label">${item.label}</span></button>`;
  }).join('');

  nav.querySelectorAll('[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      // Matches the bottom-nav-item/More-sheet-row tap haptic (re-audit
      // 2026-08-03) — the sidebar is reachable by touch (off-canvas drawer,
      // tablet-rail widths), so it shouldn't be the one primary-nav surface
      // that stays silent.
      window.haptic && window.haptic('light');
      navigateTo(btn.dataset.page, { fromNav: true }); // PERF-WAVE1 WP1 §1f — same-page short-circuit
      // navigateTo() already runs Overlay.clearAll() (tearing down + consuming
      // the sidebar's history entry if one is open); this is a harmless no-op
      // safety net for any path that reaches here without an Overlay entry.
      requestCloseSidebar();
    });
  });
  if (window.lucide) lucide.createIcons({ nodes: [nav] });
}

// Primary navigation items for the current role, minus Profile (Profile lives
// on the top-bar avatar → 'my-profile', so a duplicate tab is redundant).
// v14 C1 — reads NAV_REGISTRY.bottom[variant] directly (same variant resolution
// as the sidebar via _navVariant()) instead of picking between the 5 hand-rolled
// *_BOTTOM_NAV globals. Those globals were kept for back-compat after C1 and
// have now been DELETED (nothing read them — proven by a whole-tree grep
// including computed `window[...]` access), so NAV_REGISTRY is the only source.
function _primaryNavItems() {
  const items = (window.NAV_REGISTRY.bottom[_navVariant()] || []);
  const attExempt = window.isAttendanceExempt(window.userProfile);
  return items.filter(item => item.page !== 'my-profile'
    && !(attExempt && item.page === 'attendance'));
}

// v14 mobile-shell batch (ruled decision N3, never implemented until now) —
// cap the bar at 5 tabs: the first 4 items in today's order + a 'More' tab
// whenever a variant has more than 5 after _primaryNavItems() strips Profile
// (today that's 'admin' and 'staff'; 'bsOnly' sits at exactly 5, so it renders
// unchanged — no More tab, nothing collapses, and every item keeps its own
// roomy column).
function _bottomNavSplit(items) {
  if (items.length <= 5) return { visible: items, more: [] };
  return { visible: items.slice(0, 4), more: items.slice(4) };
}
// The only known nav-badge source today is Chat's unread-conversation count
// (chat.js paints `.bottom-nav-item[data-page="chat"] .bn-badge` directly and
// caches the same number in localStorage — see chat.js _updateChatNavBadge /
// _chatBadgeStorageKey). Chat sits in the visible 4 for every current
// NAV_REGISTRY.bottom variant, so this is normally a no-op; it exists so the
// badge doesn't silently vanish if a future variant/layout ever pushes 'chat'
// into the collapsed "More" set — the count follows the item onto the More
// tab (and into its sheet row) instead.
function _moreNavBadgeCount(morePages) {
  if (!morePages.includes('chat')) return 0;
  try {
    const uid = (window.currentUser && currentUser.uid) || '';
    const raw = uid && localStorage.getItem('bi-chat-unread-count-' + uid);
    return raw ? (parseInt(raw, 10) || 0) : 0;
  } catch (_) { return 0; }
}
// The 'More' tab's bottom sheet — tappable rows (icon + label + chevron).
// Deliberately NOT the sidebar's _navIcon() tile: that hardcodes stroke:#fff
// for its colored gradient backgrounds and renders invisible on this row's
// plain surface — .more-nav-row-icon (styles.css) uses currentColor instead.
// openModal() IS a bottom sheet on mobile (.modal-box mobile CSS:
// align-self:flex-end, top corners rounded, swipe-to-dismiss via gestures.js
// sheetHandleEl) — no separate sheet implementation needed.
function openMoreNavSheet(items) {
  const rows = items.map(item => {
    const badge = item.page === 'chat' ? _moreNavBadgeCount(['chat']) : 0;
    return `<button class="more-nav-row pressable${item.page === window.currentPage ? ' active' : ''}" data-page="${item.page}">
      <span class="more-nav-row-icon"><i data-lucide="${item.icon}"></i></span>
      <span class="more-nav-row-label">${item.label}</span>
      ${badge > 0 ? `<span class="more-nav-row-badge">${badge > 99 ? '99+' : badge}</span>` : ''}
      <i data-lucide="chevron-right" class="more-nav-row-chevron"></i>
    </button>`;
  }).join('');
  window.openModal('More', `<div class="more-nav-sheet">${rows}</div>`, '', {});
  document.querySelectorAll('#modal-body .more-nav-row').forEach(btn => {
    btn.addEventListener('click', () => {
      window.haptic && window.haptic('light');
      window.Overlay.dismissTop();
      navigateTo(btn.dataset.page, { fromNav: true }); // PERF-WAVE1 WP1 §1f — same-page short-circuit
    });
  });
}

// Messenger/Facebook-style: primary tabs live in a full-width BOTTOM bar on
// mobile (owner request 2026-07-12 — the crammed top tab strip was replaced by
// this + a clean top bar). setActiveNav() highlights .bottom-nav-item by page.
function buildBottomNav() {
  const nav = document.getElementById('bottom-nav');
  if (!nav) return;
  const { visible, more } = _bottomNavSplit(_primaryNavItems());
  const morePages = more.map(m => m.page);
  const moreBadge = _moreNavBadgeCount(morePages);
  nav.innerHTML = visible.map(item =>
    `<button class="bottom-nav-item pressable" data-page="${item.page}">
       <span class="bn-icon-wrap" style="position:relative;display:inline-flex">
         ${_bnIcon(item.icon)}
         ${item.badge ? `<span class="bn-badge" style="display:none">0</span>` : ''}
       </span>
       <span class="bn-label">${item.label}</span>
     </button>`
  ).join('') + (more.length ? `
    <button class="bottom-nav-item pressable" id="bottom-nav-more" data-page="__more__" data-more-pages="${morePages.join(',')}">
       <span class="bn-icon-wrap" style="position:relative;display:inline-flex">
         ${_bnIcon('menu')}
         ${moreBadge > 0 ? `<span class="bn-badge">${moreBadge > 99 ? '99+' : moreBadge}</span>` : ''}
       </span>
       <span class="bn-label">More</span>
     </button>` : '');
  nav.querySelectorAll('[data-page]').forEach(btn => {
    if (btn.id === 'bottom-nav-more') { btn.addEventListener('click', () => { window.haptic && window.haptic('light'); openMoreNavSheet(more); }); return; }
    btn.addEventListener('click', () => { window.haptic && window.haptic('light'); navigateTo(btn.dataset.page, { fromNav: true }); }); // v14 G2 — bottom-nav tap; PERF-WAVE1 WP1 §1f same-page short-circuit
  });
  if (window.lucide) lucide.createIcons({ nodes: [nav] });
}

// The mobile top strip is now just a brand wordmark (left) + the relocated
// action icons (#tn-actions: search/notif/menu/avatar, moved in by
// placeTopbarActions). No page tabs here anymore — those are the bottom bar.
// Root-cause note (owner report — "Operating System" sub-label missing on
// mobile): #topbar (with its real .topbar-wordmark-stack, which DOES carry
// the "Operating System" sub-label) is `display:none` on mobile (css
// @media max-width:768px) — the top-nav-strip built here is the ONLY brand
// row phones ever see, and it used to render just "Barro Industries" with
// no subtitle at all. Fixed by stacking the same BRAND.systemName under it.
function buildTopNavStrip() {
  const tabs = document.getElementById('tn-tabs');
  if (!tabs) return;
  const esc = window.escHtml || (s => (s == null ? '' : String(s)));
  const sub = (window.BRAND && window.BRAND.systemName) ? esc(window.BRAND.systemName) : '';
  // owner 2026-11-20: the horizontal Barro Industries logo here too (same image and dark-mode rule as the desktop top bar, .topbar-hlogo)
  tabs.innerHTML = `<div class="tn-brand-stack"><img src="icons/barro-industries-horizontal.png" alt="Barro Industries" class="topbar-hlogo tn-hlogo" width="120" height="40"><span class="tn-os-label">Operating System</span></div>`;
}

// v12 WS42 nav-consolidation — the mobile top strip absorbs the standalone
// topbar row (owner decision: "one slim top bar"). Rather than duplicating
// markup/handlers, physically relocate the real topbar control nodes
// (menu-toggle/nav-back-btn on the left, search/notif/menu/avatar on the
// right) into the strip's pinned zones on mobile, and restore them to the
// topbar on desktop/tablet-rail widths. All existing ids/handlers
// (applyUserUI, buildNav, notifications.js initToggle) are untouched since
// they resolve elements by getElementById regardless of DOM parent.
const TOPBAR_MOBILE_MQ = (() => { try { return window.matchMedia('(max-width: 768px)'); } catch (_) { return null; } })();
function placeTopbarActions() {
  const topbar  = document.getElementById('topbar');
  const lead    = document.getElementById('tn-lead');
  const actions = document.getElementById('tn-actions');
  if (!topbar || !lead || !actions) return;
  const logoArea = topbar.querySelector('.topbar-logo-area');
  const mobile = TOPBAR_MOBILE_MQ ? TOPBAR_MOBILE_MQ.matches : window.innerWidth <= 768;
  const leadIds    = ['menu-toggle', 'nav-back-btn'];
  const actionIds  = ['global-search-btn', 'notif-btn', 'topbar-menu-btn', 'topbar-avatar'];
  if (mobile) {
    leadIds.forEach(id => { const el = document.getElementById(id); if (el && el.parentElement !== lead) lead.appendChild(el); });
    actionIds.forEach(id => { const el = document.getElementById(id); if (el && el.parentElement !== actions) actions.appendChild(el); });
  } else {
    leadIds.forEach(id => { const el = document.getElementById(id); if (el && el.parentElement !== topbar) topbar.insertBefore(el, logoArea || topbar.firstChild); });
    actionIds.forEach(id => { const el = document.getElementById(id); const right = topbar.querySelector('.topbar-right'); if (el && right && el.parentElement !== right) right.appendChild(el); });
  }
}
window.placeTopbarActions = placeTopbarActions;
if (TOPBAR_MOBILE_MQ) {
  const _onMqChange = () => placeTopbarActions();
  if (TOPBAR_MOBILE_MQ.addEventListener) TOPBAR_MOBILE_MQ.addEventListener('change', _onMqChange);
  else if (TOPBAR_MOBILE_MQ.addListener) TOPBAR_MOBILE_MQ.addListener(_onMqChange); // Safari <14 fallback
}
document.addEventListener('DOMContentLoaded', placeTopbarActions);

// deptsForSwitcher/buildDeptsPanel (topbar department-switcher dropdown,
// driven by the now-removed topbar-depts-btn grid icon) — DELETED, Wave 7
// Pass 10 cleanup (2026-08-03). Verified zero callers (grepped clean across
// the whole tree for both names as call sites). See buildNav()'s comment
// above for the v12 WS42 nav-consolidation context.

function closeSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar || !sidebar.classList.contains('open')) return;
  sidebar.classList.remove('open');
  document.getElementById('sidebar-overlay')?.classList.add('hidden');
  document.body.classList.remove('sidebar-open');
}
window.closeSidebar = closeSidebar;

// v13 Phase 105 -- open the off-canvas mobile sidebar and, on mobile/overlay
// mode only, register it with the Overlay history stack so device Back closes
// it instead of leaving it open while the page behind it navigates. The
// desktop sidebar is persistent (CSS never applies the off-canvas transform
// outside the <=768px breakpoint, see .menu-toggle{display:block} there) so
// it must never push -- gated on the same breakpoint the CSS uses.
function isMobileSidebarMode() {
  try { return window.matchMedia('(max-width: 768px)').matches; } catch (_) { return window.innerWidth <= 768; }
}
function openSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar || sidebar.classList.contains('open')) return;
  sidebar.classList.add('open');
  document.getElementById('sidebar-overlay')?.classList.remove('hidden');
  document.body.classList.add('sidebar-open');
  if (window.Overlay && isMobileSidebarMode()) window.Overlay.push('sidebar', () => closeSidebar());
}
window.openSidebar = openSidebar;
// Close path used by scrim/swipe/nav — routes through Overlay when the
// sidebar owns the top of the stack so Back-consuming stays in sync;
// falls back to a direct close for desktop (never pushed) or stale state.
function requestCloseSidebar() {
  if (window.Overlay && window.Overlay._stack.length &&
      window.Overlay._stack[window.Overlay._stack.length - 1].kind === 'sidebar') {
    window.Overlay.dismissTop();
  } else {
    closeSidebar();
  }
}
window.requestCloseSidebar = requestCloseSidebar;

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('menu-toggle')?.addEventListener('click', () => {
    const sidebar = document.getElementById('sidebar');
    if (sidebar?.classList.contains('open')) requestCloseSidebar(); else openSidebar();
  });
  document.getElementById('sidebar-overlay')?.addEventListener('click', requestCloseSidebar);

  // v13 Phase 64 — left-edge OPEN swipe now lives solely in gestures.js's edge
  // handler (window.Overlay.isOpen() → dismissTop covers CLOSE for an open
  // sidebar, since openSidebar() pushes it onto the Overlay stack in mobile
  // mode). initSidebarSwipe (the old 22px-edge open/close tracker) is removed
  // to avoid two listeners racing on the same left-edge gesture.
  //
  // What gestures.js's edge handler does NOT reproduce: dragging LEFT while
  // already inside the open sidebar to close it (the edge handler only tracks
  // rightward drags, dx>0). That's a distinct, non-edge gesture scoped to the
  // sidebar element itself, so it's kept here as a minimal standalone listener
  // rather than bolting leftward-drag logic onto the edge-swipe-back handler.
  (function initSidebarCloseSwipe() {
    const CLOSE_DIST = 72;
    const MAX_TRAVEL  = 260;
    let sx = 0, sy = 0, tracking = false;
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;

    sidebar.addEventListener('touchstart', e => {
      if (!sidebar.classList.contains('open')) { tracking = false; return; }
      const t = e.touches[0];
      sx = t.clientX; sy = t.clientY;
      tracking = true;
    }, { passive: true });

    sidebar.addEventListener('touchmove', e => {
      if (!tracking) return;
      const dx = e.touches[0].clientX - sx;
      const dy = Math.abs(e.touches[0].clientY - sy);
      if (dy > Math.abs(dx) + 8) { tracking = false; return; }
      if (Math.abs(dx) > MAX_TRAVEL) { tracking = false; return; }
      if (dx <= -CLOSE_DIST) {
        tracking = false;
        requestCloseSidebar();
      }
    }, { passive: true });

    sidebar.addEventListener('touchend', () => { tracking = false; }, { passive: true });
  })();
});

// Pull-to-refresh removed — navigation handled via top nav strip on mobile.

// ── Notifications Page ───────────────────────────
function renderNotificationsPage() {
  const c = document.getElementById('page-content');
  c.innerHTML = `
    <div class="page-header">
      <h2 style="font-size:18px;font-weight:800;color:var(--text)">${emojiIcon('🔔',18)} Notifications</h2>
    </div>
    <div id="notif-page-list" class="notif-list" style="max-height:none;overflow:visible">
      <div class="empty-state">No notifications</div>
    </div>`;
  if (window.lucide) lucide.createIcons({ nodes: [c] });
  window.Notifs?.renderPage?.();
}

// ── Quote Builder fullscreen (mobile) ────────────
// Mirrors chat.js's chat-fullscreen mechanism (owner req #2): a body class
// hides the app chrome (top strip + bottom nav) and the iframe covers the
// viewport edge-to-edge; safe-area clearance is handled entirely by CSS
// (see body.qb-fullscreen in styles.css) — no getBoundingClientRect
// measuring needed, unlike the old per-resize fitFrame() hack this replaces.
// Same ≤768px breakpoint the rest of the mobile shell uses (top-nav-strip /
// bottom-nav / sidebar), not the old one-off 700px check.
const QB_FULLSCREEN_MQ = '(max-width: 768px)';
function _qbIsMobile() { return !!(window.matchMedia && window.matchMedia(QB_FULLSCREEN_MQ).matches); }
let _qbExitPill = null;
function _qbBuildExitPill() {
  if (_qbExitPill && _qbExitPill.isConnected) return _qbExitPill;
  const btn = document.createElement('button');
  btn.id = 'qb-fullscreen-exit';
  btn.className = 'qb-exit-pill';
  btn.setAttribute('aria-label', 'Exit Quote Builder fullscreen');
  btn.innerHTML = '<i data-lucide="x"></i>';
  btn.addEventListener('click', () => { window.haptic && window.haptic('light'); window.Overlay ? window.Overlay.dismissTop() : exitQbFullscreen(); });
  document.body.appendChild(btn);
  if (window.lucide) lucide.createIcons({ nodes: [btn] });
  _qbExitPill = btn;
  return btn;
}
// Overlay-registered so device Back exits fullscreen (staying on the Quote
// Builder page) instead of leaving the app or navigating away — same
// lightweight "push a teardown, no visible panel" pattern notifications.js
// uses for its push-permission prompt card.
// ── Mobile window model (2026-08) — the scroll lock is DERIVED, not held here ─
// This pair used to acquire/release ScrollLock itself, behind a _qbScrollLocked
// flag, on the argument that qb-fullscreen "paints no panel of its own" and is
// entered/exited from renderQuoteBuilderIframe and navigateTo outside the
// stack. That made it the ONE lock Overlay._sync did not own — and therefore
// the one lock nothing reconciled on a breakpoint crossing. iPhone portrait
// (393px) → open the Quote Builder → rotate to landscape (852px): body
// .qb-fullscreen's CSS stops matching so the app chrome comes back, but the
// body was still position:fixed;overflow:hidden — the page clipped to one
// 390px-tall viewport with no way to scroll out of it, and no exit pill left to
// tap because the chrome was back. A hand-held lock cannot fix that; only
// something listening on the media query can.
//
// So 'qb-fullscreen' is now listed in Overlay._LOCK_KINDS (js/config.js) and
// _sync owns it exactly like 'page'/'modal'/'dialog'/'lightbox': acquired on
// the push below, released when the entry is popped, and re-reconciled by the
// matchMedia change listener config.js wires at 768px/639px. It is deliberately
// NOT a cover kind — the quote-builder CSS hides the chrome itself, and
// body.page-open on top of that would also blank the iframe's own container.
//
// What is left here is the class + the exit pill, and that is why the old
// _qbScrollLocked bookkeeping is gone rather than merely unused: with no lock
// of its own, exitQbFullscreen() is trivially safe to call when fullscreen was
// never entered — which is how it is called from renderQuoteBuilderIframe
// (before entering) and from navigateTo (on every navigation away). Both of
// those sites also run AFTER navigateTo's Overlay.clearAll(), which has already
// popped the entry and run THIS function as its teardown, so there is never a
// stale 'qb-fullscreen' entry to double-push on and never a lock left behind.
function enterQbFullscreen() {
  if (!_qbIsMobile()) return;
  if (document.body.classList.contains('qb-fullscreen')) return; // already entered — idempotent
  document.body.classList.add('qb-fullscreen');
  _qbBuildExitPill();
  // The push is what takes the scroll lock (Overlay.push → Overlay._sync).
  // Ordering note, since the old code claimed the opposite: push() does its
  // history.pushState BEFORE calling _sync, and that is the ordering ScrollLock
  // depends on — the base entry is recorded while the document is still
  // scrollable, so history.scrollRestoration='manual' never has to outlive the
  // lock (see the _forceScrollRestoration comment in js/config.js).
  if (window.Overlay) window.Overlay.push('qb-fullscreen', () => exitQbFullscreen());
}
function exitQbFullscreen() {
  document.body.classList.remove('qb-fullscreen');
  if (_qbExitPill) { _qbExitPill.remove(); _qbExitPill = null; }
}

// ── Quote Builder iframe ─────────────────────────
// QUOTE-BUILDER-CONFIGURATOR-SPEC §6.6 — two small pure rules renderQuoteBuilderIframe() applies to whatever was stashed in
// window._qbReopenState (pinned by tests/quote-link.test.mjs).
//   _qbIsAuthoritativeLoad: the load must NOT be overridden by a stale local draft's Resume banner (the builder boots with ?reopen=1) —
//     a reopen/revision of a filed quote (sourceDocId) or a website hand-off from a quote request / project brief (handoff).
//   _qbReopenStripLabel: the one-line strip above the builder. A hand-off that somehow carries a sourceDocId is a reopened quote, not a
//     fresh hand-off, so "from a website request" needs a state with no sourceDocId.
function _qbIsAuthoritativeLoad(state) {
  return !!(state && (state.sourceDocId || state.handoff));
}
function _qbReopenStripLabel(state, asRevision) {
  if (asRevision) return 'new revision';
  if (state && state.draftDocId && !state.sourceDocId) return 'resuming a saved draft';
  if (state && state.handoff && !state.sourceDocId) return 'from a website request';
  return 'editing a copy';
}

function renderQuoteBuilderIframe() {
  // Render the builder INSIDE the normal content area so the app's top bar and
  // navigation stay visible (navigateTo replaces this when leaving the builder).
  const c = document.getElementById('page-content');
  if (!c) return;
  // Every signed-in user gets the full builder. Internal staff whose only
  // department is Brilliant Steel are Barro employees (owner ruling 2026-09-01).
  // The external partner portal was retired (PARTNER-REMOVAL-SPEC).
  // Catalog capital costs stay rules-gated regardless (product_costs is
  // senior-admin/finance) — a plain employee sees the calculator and their
  // own per-quote BOMs, not the protected catalog cost basis.
  // ?v= (2026-10-29): GitHub Pages sends max-age=600, so a bare URL could load the previous release's builder (and, through its
  // own ?v= script srcs, the previous release's pricing) for 10 minutes after a deploy. sw.js matches it to the bare precached copy offline.
  let qbSrc = 'quote-builder-v2.html?v=' + encodeURIComponent(window.APP_VERSION);
  // The Brilliant Steel department's Quote Builder page starts the builder on the Brilliant Steel pill: ?co=BS is the hint (the builder
  // honours BK / BI / BS only, and only for a fresh boot — a reopened or revised quote brings its own company, see bootCompany() there).
  // The Barro Kitchens page sends nothing and the builder starts on Barro Kitchens, as ever.
  if (window.currentPage === 'bs-quote-builder') qbSrc += '&co=BS';
  // A "Reopen" action from the Quotations list stashes the quote's editable
  // snapshot here — load it into the builder once the iframe is ready.
  const reopenState = window._qbReopenState; window._qbReopenState = null;
  // Owner report 2026-08-03: a stale localStorage draft's Resume banner could
  // override the loaded revision ("new revision opens the first draft").
  // Reopen/revision loads are AUTHORITATIVE: flag them in the URL so the
  // builder suppresses the draft-resume banner entirely for this boot.
  // Re-audit 2026-08-03: gate strictly on sourceDocId — reopenQuoteFromDoc/
  // newRevisionFromDoc (below) always stamp one onto a REAL reopen/revision of
  // an existing filed quote, but other _qbReopenState writers (e.g. Quick
  // Estimate's "Create Formal Quotation →" handoff in sales.js, which hands
  // off a fresh, never-filed basket) don't. Without this gate, reopen=1 fired
  // for ANY caller and silently suppressed the draft-resume prompt for a
  // genuinely different unsaved draft sitting in localStorage.
  // QUOTE-BUILDER-CONFIGURATOR-SPEC §6.6: a website HAND-OFF (Open in Quote Builder on a quote request / project brief) is the other
  // authoritative load — it stamps `handoff: true` and no sourceDocId, and a stale local draft's Resume banner must not override it
  // (_qbIsAuthoritativeLoad, below). Quick Estimate's hand-off still sets neither, so its draft prompt is untouched.
  if (_qbIsAuthoritativeLoad(reopenState)) qbSrc += (qbSrc.includes('?') ? '&' : '?') + 'reopen=1';
  const reopenAsRevision = window._qbReopenAsRevision; window._qbReopenAsRevision = false;
  // President-review mode: editing a submitted quote to hand it back. The edits
  // are saved to the SAME (submitter-owned) quote doc, not a new president copy.
  const reviewCtx = window._qbReviewContext; window._qbReviewContext = null;
  // QUOTE-APPROVAL-LINK-SPEC-2026-11-20 — read-once, like reviewCtx: the note of a returned quote (reopenQuoteFromDoc), and a fresh page forgets the quote the previous
  // builder page sent for approval (the bridge sets _qbLastApproval; the builder's Pending Approval badge asks for it again).
  const returnNote = window._qbReturnNote; window._qbReturnNote = null;
  // QUOTE-PRESIDENT-FIGURES-SPEC 7.2 — read once too: his figures for a returned quote, and whether to apply them the moment the builder has loaded ("Apply President's figures" on the review page / the Quotes list)
  const presFigures = window._qbFigures; window._qbFigures = null;
  const figuresAutoApply = !!window._qbFiguresAutoApply; window._qbFiguresAutoApply = false;
  window._qbLastApproval = null;
  const reviewBanner = reviewCtx ? `
    <div id="qb-review-bar" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:linear-gradient(135deg,rgba(255,159,10,.12),transparent);border:1.5px solid var(--warning,#ff9f0a);border-radius:12px;padding:10px 14px;margin-bottom:10px">
      <div style="flex:1;min-width:180px;font-size:12px"><strong>Reviewing ${escHtml(reviewCtx.quoteNumber||'this quote')}</strong> for ${escHtml(reviewCtx.clientName||'')} — edit the line items, then save it back.</div>
      <button class="btn-primary btn-sm" id="qb-return-edit">${emojiIcon('↩',16)} Save edits &amp; Return</button>
      <button class="btn-success btn-sm" id="qb-approve-edit">${emojiIcon('✅',16)} Save edits &amp; Approve</button>
    </div>` : '';
  // On phones/tablets (≤768px) the builder goes fullscreen via
  // body.qb-fullscreen (styles.css covers the viewport edge-to-edge).
  // Desktop (owner ruling 2026-09-01): no in-page "Quote Builder" heading and
  // no shell padding either — the window title bar names the page now and the
  // builder has its own chrome, so body.qb-desktop zeroes .main-content's
  // padding and the iframe takes the whole content area (sizing in styles.css).
  // A reopened quote keeps a one-line strip so "editing a copy" vs "new
  // revision" stays visible; a review keeps its banner.
  const isMobile = _qbIsMobile();
  // The strip's wording comes from _qbReopenStripLabel (below): "new revision", "resuming a saved draft" (QB-DRAFTS-SPEC-2026-09-11 —
  // a draft resume carries draftDocId but no sourceDocId, so no revision chain), "from a website request" (the §6.6 hand-off) or
  // "editing a copy".
  const reopenStripLabel = _qbReopenStripLabel(reopenState, reopenAsRevision);
  const reopenStrip = (!reviewCtx && reopenState)
    ? `<div style="font-size:12px;font-weight:600;color:var(--text-muted);padding:6px 12px">${emojiIcon('🧮',14)} Quote Builder — ${reopenStripLabel}</div>` : '';
  document.body.classList.toggle('qb-desktop', !isMobile);
  // §8.2 — "Returned by the President: <note>" with a link to the whole thread. Not while the President is reviewing (reviewCtx has its own bar); on a phone a toast instead.
  const showReturnNote = !!(returnNote && !reviewCtx);
  const returnText = showReturnNote ? String(returnNote.text || '') : '';
  const returnStrip = (showReturnNote && !isMobile) ? `
    <div id="qb-return-note" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:linear-gradient(135deg,rgba(255,159,10,.12),transparent);border:1.5px solid var(--warning,#ff9f0a);border-radius:12px;padding:10px 14px;margin-bottom:10px">
      <div style="flex:1;min-width:180px;font-size:12px"><strong>Returned by the President</strong>${returnText ? ': ' + escHtml(returnText) : ''}</div>
      ${returnNote.ref ? '<button type="button" class="btn-secondary btn-sm" id="qb-return-note-open">See all comments</button>' : ''}
    </div>` : '';
  c.innerHTML = `
    ${reviewBanner}
    ${returnStrip}
    ${isMobile ? '' : reopenStrip}
    <iframe id="qb-frame" src="${qbSrc}" allow="print"></iframe>`;
  if (window.lucide) lucide.createIcons({ nodes: [c] });
  document.getElementById('qb-return-note-open')?.addEventListener('click', () => navigateTo('quote-approval', { subtab: returnNote.ref }));
  if (showReturnNote && isMobile) Notifs.showToast('Returned by the President' + (returnText ? ': ' + returnText : ''), 'info');
  // Enter/exit fullscreen fresh on every render — navigateTo() always tears
  // down any previous Overlay entry (Overlay.clearAll()) before this runs, so
  // there's never a stale 'qb-fullscreen' entry left on the stack to double up.
  exitQbFullscreen();
  if (isMobile) enterQbFullscreen();
  if (reopenState) {
    // Wave 3 Q2 — READY handshake replaces the old blind 450ms setTimeout race
    // (the iframe's 'load' event fires before its own script has attached its
    // message listener, so a fixed-delay guess could still lose the message).
    // The builder posts {type:'QB_READY'} once its listener is live; send
    // LOAD_QUOTE right then. Belt-and-braces: also send after 2s regardless,
    // in case QB_READY is somehow missed (e.g. listener attached before this
    // handler runs — the postMessage would be lost with no queue on our side).
    const frame = document.getElementById('qb-frame');
    let qbSent = false;
    const sendLoadQuote = () => {
      if (qbSent || !frame?.contentWindow) return;
      qbSent = true;
      try { frame.contentWindow.postMessage({ type:'LOAD_QUOTE', payload:{ editableState: reopenState, asRevision: reopenAsRevision } }, '*'); } catch(_){}
      if (presFigures) { try { frame.contentWindow.postMessage({ type:'PRESIDENT_FIGURES', payload:{ ...presFigures, autoApply: figuresAutoApply } }, '*'); } catch(_){} }
    };
    const onQbReady = (ev) => {
      if (ev.origin !== window.location.origin) return;
      if (!frame || ev.source !== frame.contentWindow) return;
      if (!ev.data || ev.data.type !== 'QB_READY') return;
      window.removeEventListener('message', onQbReady);
      sendLoadQuote();
    };
    window.addEventListener('message', onQbReady);
    setTimeout(() => { window.removeEventListener('message', onQbReady); sendLoadQuote(); }, 2000);
  }
  if (reviewCtx) {
    document.getElementById('qb-return-edit')?.addEventListener('click', () => saveReviewedPartnerQuote(reviewCtx, 'return'));
    document.getElementById('qb-approve-edit')?.addEventListener('click', () => saveReviewedPartnerQuote(reviewCtx, 'approve'));
  }
}

// Ask the builder iframe for its current edited state (resolves with { payload, costSidecar }).
function requestBuilderState(frame, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (!frame || !frame.contentWindow) return reject(new Error('Builder not ready'));
    const to = setTimeout(() => { window.removeEventListener('message', h); reject(new Error('Builder did not respond')); }, timeoutMs);
    // QUOTE-PRESIDENT-FIGURES-SPEC 6.4: resolves { payload, costSidecar } — the builder's own answer, so "Save edits & Approve" can store the cost record that goes with the prices it saves
    function h(ev) { if (ev.origin !== window.location.origin) return; if (ev.data && ev.data.type === 'QUOTE_STATE') { clearTimeout(to); window.removeEventListener('message', h); resolve({ payload: ev.data.payload || {}, costSidecar: ev.data.costSidecar || null }); } }
    window.addEventListener('message', h);
    try { frame.contentWindow.postMessage({ type: 'REQUEST_STATE' }, '*'); } catch (e) { clearTimeout(to); window.removeEventListener('message', h); reject(e); }
  });
}

// Save the president's edits back onto the submitter's OWN quote doc (not a new copy),
// then approve it or return it for revision, and notify the submitter.
// QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §4.2 — the decision itself is decideQuoteApproval (js/screens/approvals.js: the state guard, the single quote update, the website request
// sync, the approval request, the thread entry, the notification with the review-page link). This function only reads the builder's edited state, asks for the notes of a
// return, and hands the edits over as `edits` (the same field set it always wrote, minus the state / stamp / presidentNotes fields the decision writes itself). A refused
// decision (already decided, offline, a failed write) keeps the President in the builder; a taken one ends on the review page of the quote.
async function saveReviewedPartnerQuote(ctx, action) {
  const frame = document.getElementById('qb-frame');
  let payload, costSidecar = null;
  try { const st = await requestBuilderState(frame); payload = st.payload || {}; costSidecar = st.costSidecar || null; }
  catch (e) { Notifs.showToast('Could not read the edited quote — try again', 'error'); return; }
  const notes = action === 'return'
    ? ((await promptDialog({message:'Notes for the submitter (what changed / what to confirm)?', multiline:true})) || '')
    : '';
  const coll = ctx.quoteColl || 'bs_quotes';
  try { await window.ensureScript('js/screens/approvals.js'); await window.ensureScript('js/quote-figures-core.js'); }
  catch (e) { Notifs.showToast('Could not load the approval tools — try again', 'error'); return; }
  // QUOTE-PRESIDENT-FIGURES-SPEC 6.4 / F-10: the money he saves is the builder's WHOLE answer (items, subtotal, discount, net, VAT, delivery, payment split, commission, options, editable copy), never just
  // items + total: before this the saved quote kept Sales' subtotal, net, VAT and payment split under his new total, and KCLive then read the stale net as the approval's bar.
  const edits = {
    clientName:    payload.clientName || ctx.clientName || '',
    clientCompany: payload.clientCompany || '',
    clientAddress: payload.clientAddress || '',
    clientPhone:   payload.clientPhone || '',
    clientEmail:   payload.clientEmail || '',
    ...window.QuoteFigures.moneyEdits(payload),
    editedByPresident: true,
    editedAt: firebase.firestore.FieldValue.serverTimestamp(),
    editedBy: currentUser.uid,
  };
  const r = await window.decideQuoteApproval({ coll, quoteId: ctx.quoteId, action, notes, edits, costSidecar,
    agentId: ctx.partnerUid, quoteNumber: ctx.quoteNumber, clientName: edits.clientName, toastOk: false });
  if (!r || !r.ok) return;
  Notifs.success(action === 'approve' ? 'Approved with edits + submitter notified' : 'Edited & returned');
  navigateTo('quote-approval', { subtab: window.quoteApprovalRefOf(coll, ctx.quoteId) });
}

// QUOTE-COSTS (owner ruling 2026-09-21) — re-attach the privately-stored
// cost basis (quote_costs/<coll>_<docId>, written by the QB bridge above)
// onto a reopened/resumed state's items BEFORE the builder loads it, so the
// BOM/costing survives Verify & File → reopen. Rows re-attach only when
// index AND name both still match (the quote may have been edited by an
// older client since the sidecar was written — a half-stale graft must
// never land costs on the wrong line). Silent no-op when the sidecar is
// absent, or rules deny the read — the reopen then behaves exactly as before
// this feature.
async function graftQuoteCosts(collection, docId, state){
  try {
    if (!state || !Array.isArray(state.items) || !state.items.length) return;
    const snap = await db.collection('quote_costs').doc(collection + '_' + docId).get();
    if (!snap.exists) return;
    ((snap.data() || {}).items || []).forEach(r => {
      if (!r || typeof r.i !== 'number') return;
      const it = state.items[r.i];
      if (!it || String(it.name || '') !== String(r.n || '')) return;
      ['costMat','costHrs','costLaborDays','capitalMaterials','capitalLabor'].forEach(k => { if (r[k] !== undefined) it[k] = r[k]; });
      if (Array.isArray(r.bom) && r.bom.length) it.bom = r.bom;
      if (r.priceManual) it.priceManual = true;
    });
  } catch(_){ /* no access or not deployed yet — reopen works as before */ }
}

// QUOTE-COSTS (owner ruling 2026-09-21) — THE cost sidecar writer: the body of the bridge's former saveCostSidecar closure, extracted unchanged so decideQuoteApproval (approve at the President's figures,
// QUOTE-PRESIDENT-FIGURES-SPEC 3.3) stores the builder's cost record the same way the builder's own saves do. sc = the builder's costSidecar { items: [...], ... }; opts = { parentId, createdBy }:
// parentId = the doc a new revision was reopened from (keepTypedCosts, below, may take a line's typed costs from it); createdBy = the uid stamped on the record (default the signed-in user). A decision the
// President takes on SOMEONE ELSE'S quote passes the quote's creator: the quote_costs rule lets an agent read only records he created. Best-effort: it never throws and never blocks the write it rides with.
window.qbSaveCostSidecar = async function (coll, id, sc, opts) {
  if (!sc || !Array.isArray(sc.items) || !sc.items.length || !coll || !id) return;
  opts = opts || {};
  try {
    let rows = sc.items;
    // F7 — a kc row sent with typed: null keeps the typed costs already stored (see keepTypedCosts): those of this very doc (an update in place, a draft) or, for a new revision, of the doc the quote was reopened from
    // (opts.parentId). One read per doc, and only when such a row is there; no answer in 4 s, no access or nothing stored: the rows go as they are.
    if (typeof keepTypedCosts === 'function' && rows.some(r => r && r.kc && r.kc.typed === null)) {
      const from = [id]; const parent = opts.parentId; if (parent && String(parent) !== String(id)) from.push(String(parent));
      for (const sid of from) {
        let timer = null;
        try {
          const prev = await Promise.race([
            db.collection('quote_costs').doc(coll + '_' + sid).get(),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('no answer')), 4000); }),
          ]);
          if (prev && prev.exists) { rows = keepTypedCosts(rows, (prev.data() || {}).items); break; }
        } catch (_) { /* no access, or no answer: try the next doc */ }
        finally { clearTimeout(timer); }
      }
    }
    await db.collection('quote_costs').doc(coll + '_' + id).set({
      ...sc, items: rows, quoteColl: coll, quoteDocId: id,
      createdBy: opts.createdBy || currentUser.uid,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  } catch (err) { console.warn('[QB bridge] quote_costs save failed (non-blocking)', err); }
};

// Fable review F7 (2026-11-20) — the cost sidecar is REPLACED as a whole on every save (set, no merge), and a kc line's typed costs (the materials / labor the President typed on a custom item) live in it and nowhere
// else: the quote payload never carries them. A line the builder does not hold the typed costs of (reopened or resumed, and its graft has not run, failed, or never reads: a draft) is sent with kc.typed === null
// ("not known", qb/d7/d7-adapter.js sidecarRow); keep what the stored sidecar has for the same line (kcId, kind and name all match). kc.typed as an object, even a row of nulls, is the builder's own word and replaces.
// Pure: returns new rows, never mutates its arguments, and never throws on junk.
function keepTypedCosts(rows, prevRows) {
  if (!Array.isArray(rows) || !Array.isArray(prevRows)) return rows;
  const prev = new Map();
  prevRows.forEach(p => { const k = p && p.kc; if (k && k.kcId && k.typed && typeof k.typed === 'object') prev.set(String(k.kcId), p); });
  return rows.map(r => {
    const k = r && r.kc;
    if (!k || k.typed !== null || !k.kcId) return r;
    const p = prev.get(String(k.kcId));
    if (!p || p.kc.kind !== k.kind || String(p.n || '') !== String(r.n || '')) return r;
    return { ...r, kc: { ...k, typed: p.kc.typed } };
  });
}

// The editable snapshot of a stored quote, prepared for the builder: the quote's place in the revision chain stamped on it, a filed quote marked filed, the privately-stored cost basis grafted back.
// ONE preparation for both users (QUOTE-PRESIDENT-FIGURES-SPEC 2.3): reopenQuoteFromDoc (below) and the review page's hidden engine frame (js/screens/quote-approval.js, LOAD_QUOTE). Pure apart from the
// sidecar read; it navigates nowhere and sets no window global. -> the state, or null when the quote has no editable snapshot.
window.qbStateForDoc = async function(collection, id, q){
  if (!q || !q.editableState) return null;
  // Wave 3 Q4/Q5 — stamp the source doc + its place in the revision chain onto
  // the editableState we hand the builder, so the File flow can offer
  // "update original" (QUOTE_UPDATE) vs "file as new revision" (QUOTE_FILED),
  // and so a new revision correctly inherits the chain's root id.
  // Bridge-side safeguard: always hand the builder a real base quote number.
  // editableState.quoteNo is normally present (buildQuotePayload always sets
  // it), but older/partial snapshots could lack it — if we passed that
  // through blank, loadEditableState()'s `if(state.quoteNo){...}` guard
  // would skip setting #quoteNo, leaving the builder in auto-number mode,
  // which regenerates a FRESH (today-dated) number instead of preserving the
  // original. Fall back to the doc's own top-level quoteNumber field so the
  // base number is always frozen/correct, never builder-regenerated.
  const qNo = q.editableState.quoteNo || q.quoteNumber || '';
  const state = { ...q.editableState, quoteNo: qNo, sourceDocId: id, sourceCollection: collection, rootQuoteId: q.rootQuoteId || id };
  // Owner 2026-12-07: a request for approval its sender WITHDREW reopens to be edited and sent again as the SAME quote (same doc, same number). The builder reads the flag.
  if (window.QuoteWithdraw && window.QuoteWithdraw.isWithdrawn(q)) state.sourceWithdrawn = true; else delete state.sourceWithdrawn;
  // Owner 2026-11-20 ("make the approved quote PDF one tap"): the saved snapshot never carries the filing time (it is built before the quote is stamped filed),
  // so a reopened filed / approved quote came back as a draft and Download PDF asked to file it again. A quote whose record is filed — and not waiting for or
  // refused approval — reopens as filed. The builder still asks to re-file if anything is changed after the reopen (filedChangedSinceFiling in the builder).
  // A quote that is still waiting for approval has status 'pending_approval', so it is never stamped filed here.
  try {
    const appr = String(q.approvalStatus || '');
    if (!state.filedAt && q.status === 'filed' && !['pending_review', 'returned', 'rejected'].includes(appr)) {
      const t = q.approvedAt || q.filedAt || q.createdAt;
      const d = t && t.toDate ? t.toDate() : (t ? new Date(t) : null);
      state.filedAt = (d && !isNaN(d)) ? d.toISOString() : new Date().toISOString();
    }
  } catch (_) {}
  await graftQuoteCosts(collection, id, state);   // QUOTE-COSTS
  return state;
};
// Reopen a filed quote into the builder from anywhere (Quotations list, Client
// data view, etc.). Loads the quote's editable snapshot and navigates to the
// matching builder. Re-filing then saves a NEW versioned copy (per the SOP).
window.reopenQuoteFromDoc = async function(collection, id, navTarget, opts){
  try {
    const snap = await db.collection(collection).doc(id).get();
    const q = snap.data() || {};
    if (!q.editableState) { window._qbFiguresAutoApply = false; Notifs.showToast('No editable snapshot saved for this quote', 'error'); return; }
    window._qbReopenState = await window.qbStateForDoc(collection, id, q);
    window._qbReopenAsRevision = !!(opts && opts.asRevision);
    // QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §8.2 — a quote the President RETURNED reopens with his note in view: renderQuoteBuilderIframe reads this once (a strip above the
    // builder on a desktop, a toast on a phone, where the builder is full screen and hides shell strips). Any other quote clears it, so a note never follows a different quote.
    window._qbReturnNote = (q.approvalStatus === 'needs_revision')
      ? { text: String(q.presidentNotes || '').slice(0, 300), ref: window.quoteApprovalRefOf(collection, id) } : null;
    // QUOTE-PRESIDENT-FIGURES-SPEC 7.2 — a quote the President returned WITH HIS FIGURES (prices and/or per-line notes) hands them to the builder: renderQuoteBuilderIframe reads this once, like the note above,
    // and posts PRESIDENT_FIGURES right after LOAD_QUOTE. Any other quote clears it (and the one-shot auto-apply flag the review page's "Apply President's figures" button set).
    const pf = q.presidentFigures;
    window._qbFigures = (q.approvalStatus === 'needs_revision' && pf && Array.isArray(pf.lines) && pf.lines.length)
      ? { lines: pf.lines.slice(0, 60), by: String(pf.by || ''), byName: String(pf.byName || ''), at: String(pf.at || ''), changed: Number(pf.changed) || 0, ref: window.quoteApprovalRefOf(collection, id) } : null;
    if (!window._qbFigures) window._qbFiguresAutoApply = false;
    navigateTo(navTarget || (collection==='bk_quotes' ? 'bk-quote-builder' : 'bs-quote-builder'));
  } catch (ex) {
    window._qbFiguresAutoApply = false;
    // QUOTE-BUILDER-CONFIGURATOR-SPEC §8.3: the Quotes card on a request / brief offers Open on every quote filed from it, but a filed quote
    // is readable only by its author or an admin (firestore.rules) — say so instead of a raw "Missing or insufficient permissions".
    if (ex && ex.code === 'permission-denied') Notifs.showToast('Only its author or an admin can open this quote', 'error');
    else Notifs.showToast('Could not reopen: '+(ex.message||ex.code), 'error');
  }
};
// QB-DRAFTS-SPEC-2026-09-11 — resume an explicit draft (Quotes → Drafts) into
// the builder. Unlike reopenQuoteFromDoc above, a draft carries NO revision
// chain — no sourceDocId/sourceCollection/rootQuoteId — only its own doc id,
// so the builder's autosave/Save-draft/File paths keep updating THIS doc
// (see savedDraftDocId in quote-builder-v2.html) instead of minting a new one.
window.resumeDraftFromDoc = async function(collection, id){
  try {
    const snap = await db.collection(collection).doc(id).get();
    const q = snap.data() || {};
    if (!q.editableState) { Notifs.showToast('No editable snapshot saved for this draft', 'error'); return; }
    window._qbReopenState = { ...q.editableState, draftDocId: id };
    await graftQuoteCosts(collection, id, window._qbReopenState);   // QUOTE-COSTS
    window._qbReopenAsRevision = false;
    navigateTo(collection === 'bk_quotes' ? 'bk-quote-builder' : 'bs-quote-builder');
  } catch (ex) { Notifs.showToast('Could not resume draft: '+(ex.message||ex.code), 'error'); }
};
// "New Revision" action. Opens the builder pre-filled with the client's LATEST
// quote (latest items / pricing / terms — not necessarily the card that was
// clicked), bumps the -Rn suffix from the highest revision on record, and resets
// it to a fresh draft dated today so the user just tweaks and re-files.
window.newRevisionFromDoc = async function(collection, id, navTarget){
  try {
    const snap = await db.collection(collection).doc(id).get();
    const clicked = { id, ...(snap.data() || {}) };
    // Re-audit 2026-08-03 (HIGH) — this used to pool candidates by client NAME
    // string match alone. Two different clients sharing a name (common in the
    // Philippines, e.g. "Juan Dela Cruz") got pooled together, so New Revision
    // for one client could silently inherit an unrelated client's pricing;
    // renaming a client between revisions also dropped earlier revisions out
    // of the pool. Pool by rootQuoteId first — the exact key buildQuoteChains/
    // latestQuoteRevisions (sales.js) already use for the same chain — falling
    // back to clientId, and using client NAME only as a last-resort fallback
    // for legacy docs that predate BOTH ids. Scoped .where() queries (not a
    // full collection read) also fix the read-cost issue flagged alongside
    // this: cost now scales with the one client's chain, not total quote volume.
    const rootId   = clicked.rootQuoteId || clicked.id;
    const clientId = clicked.clientId || '';
    const clientKey = (clicked.clientName || '').trim().toLowerCase();

    // Gather every quote in the SAME revision chain so the revision continues
    // from the most recent one. Reading with scoped queries can fail for
    // scoped roles — fall back to just the clicked quote in that case.
    let pool = [clicked];
    try {
      let mine = [];
      const byRoot = await db.collection(collection).where('rootQuoteId', '==', rootId).get();
      mine = byRoot.docs.map(d => ({ id: d.id, ...d.data() })).filter(q => q.editableState);
      // The clicked doc itself may BE the chain's root (no rootQuoteId field
      // stamped on it, or it predates Wave 3's chain-linking) — always keep it
      // as a candidate even if the query above didn't return it.
      if (clicked.editableState && !mine.some(q => q.id === clicked.id)) mine.push(clicked);
      // clientId fallback: only used if the rootQuoteId query found nothing
      // beyond the clicked doc itself (e.g. a legacy chain never stamped).
      if (mine.length < 2 && clientId) {
        const byClient = await db.collection(collection).where('clientId', '==', clientId).get();
        const viaClient = byClient.docs.map(d => ({ id: d.id, ...d.data() })).filter(q => q.editableState);
        if (viaClient.length > mine.length) mine = viaClient;
      }
      // Legacy name-based fallback — ONLY for docs lacking both rootQuoteId
      // and clientId (pre-Wave-3 quotes), and only matched against other docs
      // that ALSO lack both ids, so a modern, properly-linked quote can never
      // be pulled in by a same-name coincidence.
      if (mine.length < 2 && clientKey && !clientId && !clicked.rootQuoteId) {
        const all = await db.collection(collection).get();
        const viaName = all.docs.map(d => ({ id: d.id, ...d.data() }))
          .filter(q => !q.clientId && !q.rootQuoteId && (q.clientName || '').trim().toLowerCase() === clientKey && q.editableState);
        if (viaName.length > mine.length) mine = viaName;
      }
      if (mine.length) pool = mine;
    } catch(_) {}

    const revOf = q => {
      // v14 fix — the number format is dash-free before R (…013R1, owner ruling),
      // so a dash-REQUIRED regex never matched a real filed number and revision
      // sort silently fell back to createdAt order (wrong 'latest'). Dash optional.
      const m = String(q.quoteNumber || q.editableState?.quoteNo || '').match(/-?R(\d+)\s*$/i);
      return m ? parseInt(m[1], 10) : 1;
    };
    // Latest = highest revision number, tie-broken by most recent filing time.
    pool.sort((a, b) => (revOf(b) - revOf(a)) || ((b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)));
    const latest = pool.find(q => q.editableState) || clicked;

    if (!latest.editableState) { Notifs.showToast('No editable snapshot saved for this quote', 'error'); return; }
    // Wave 3 Q5 — same chain-linking as reopenQuoteFromDoc above.
    // Same bridge-side safeguard as reopenQuoteFromDoc: guarantee a real base
    // quote number is passed through so loadEditableState's asRevision branch
    // has something to bump (-Rn only) instead of the builder falling back to
    // auto-generating a fresh, today-dated number. The builder itself (see
    // quote-builder-v2.html loadEditableState) now bumps only the -Rn suffix
    // and no longer re-syncs the date into the number — this just ensures the
    // base number it bumps is never blank/stale.
    const qNo = latest.editableState.quoteNo || latest.quoteNumber || '';
    window._qbReopenState = { ...latest.editableState, quoteNo: qNo, sourceDocId: latest.id, sourceCollection: collection, rootQuoteId: latest.rootQuoteId || latest.id };
    await graftQuoteCosts(collection, latest.id, window._qbReopenState);   // QUOTE-COSTS
    window._qbReopenAsRevision = true;
    navigateTo(navTarget || (collection === 'bk_quotes' ? 'bk-quote-builder' : 'bs-quote-builder'));
  } catch (ex) { Notifs.showToast('Could not start revision: ' + (ex.message || ex.code), 'error'); }
};

// ── Product Database (president only) ────────────
// Single source of truth for the quote builders. Seeded once from
// products-database.json, then lives entirely in Firestore so president
// edits (title, measurement, specs, price, capital) sync live everywhere.
// One-time, additive: imports the products-database.json catalog (with measurement/
// formula data) the first time the page loads. Gated on productMeta/config
// rather than the products collection being empty, since older builds had
// already seeded a handful of placeholder products (Steel Fabrication, etc.)
// under a legacy schema — those are left untouched and just display via the
// legacy-field fallback in normalizeProduct() below, migrating to the new
// schema automatically the next time someone edits and saves them.
// Build a Firestore product doc from a products-database.json entry. Carries the
// rich fields (specs config, SS304 material, labor hours, lead time, formula) so
// the quote builder can price + describe accurately. Material spec is folded into
// the specifications string so it surfaces in the editor and on quotes.
function catalogDocFromJson(p) {
  const m = p.material || null;
  const matLine = m ? ('Material: ' + [m.grade, m.topGauge && ('top ' + m.topGauge), m.bodyGauge && ('body ' + m.bodyGauge), m.finish].filter(Boolean).join(', ')) : '';
  const specifications = [p.notes || '', matLine].filter(Boolean).join(' · ');
  return {
    title: p.name,
    category: p.category,
    unit: p.unit || 'unit',
    basePrice: p.basePrice || 0,
    measurement: p.defaultDimensions || {},
    specifications,
    material: m || null,
    specs: Array.isArray(p.specs) ? p.specs : [],
    laborHours: p.laborHours || null,
    leadTime: p.leadTime || '',
    // v14 re-audit HIGH fix — cost fields no longer go on the products doc at
    // all (firestore.rules' `allow create` on /products rejects a doc that
    // carries capitalMaterials/capitalLabor/bom). A freshly-seeded/imported
    // product simply has no product_costs doc yet either, so
    // normalizeProduct()'s `?? 0` fallback already shows ₱0 for it — exactly
    // the same value these two lines used to hard-code here.
    formulaType: p.formulaType || 'fixed',
    formula: p.formula || {},
  };
}

// Fetch + parse products-database.json (strips JS-style comments first).
async function fetchCatalogFile() {
  const r = await fetch('products-database.json?v=' + Date.now());
  const text = await r.text();
  const clean = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return JSON.parse(clean);
}

// v14 re-audit HIGH fix — capitalMaterials/capitalLabor/bom (Barro's cost
// basis) no longer live on the products doc (see firestore.rules + the
// migrateProductCostsOut migration in js/migrations.js); they live in
// product_costs/{docId}, readable only by finance/admin.
// This cache is refreshed by seedCatalogIfNeeded() below every time the
// (isPresident()-gated) Product Database screen loads, and normalizeProduct()
// merges it in. A non-finance/admin session simply gets a permission-denied
// here, caught below, leaving the cache empty — normalizeProduct() then falls
// back to any legacy cost field still on the products doc itself (harmless;
// during rollout, before migrateProductCostsOut() has run, or for a doc that
// was never migrated), or 0.
window._productCostsCache = window._productCostsCache || {};
async function loadProductCostsCache() {
  try {
    const snap = await db.collection('product_costs').limit(2000).get();
    const map = {};
    snap.docs.forEach(d => { map[d.id] = d.data(); });
    window._productCostsCache = map;
  } catch (e) {
    // Permission-denied (not finance/admin) or offline — leave whatever was
    // cached before untouched rather than blanking it out from under a
    // concurrently-open Product Database render.
    console.warn('[product_costs] cache load skipped', e.code || e.message || e);
  }
}

async function seedCatalogIfNeeded() {
  await loadProductCostsCache();
  const metaSnap = await db.collection('productMeta').doc('config').get();
  if (metaSnap.exists) return;
  try {
    const seedDb = await fetchCatalogFile();
    const existing = await db.collection('products').limit(1000).get();
    const existingIds = new Set(existing.docs.map(d => d.id));
    const batch = db.batch();
    seedDb.products.forEach(p => {
      if (existingIds.has(p.id)) return; // never overwrite an existing doc
      batch.set(db.collection('products').doc(p.id), {
        ...catalogDocFromJson(p),
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    });
    batch.set(db.collection('productMeta').doc('config'), {
      categories: seedDb.categories || [],
      laborRoles: seedDb.laborRoles || [],
      constants: seedDb.constants || {},
    });
    await batch.commit();
  } catch (e) {
    console.warn('[products] seed from products-database.json failed', e);
  }
}

// Additive import — adds any catalog products NOT already in Firestore (by id)
// and merges any new categories into productMeta. Never overwrites existing
// product docs, so President edits are preserved. Returns # of products added.
async function importNewCatalogItems() {
  const fileDb = await fetchCatalogFile();
  const [existing, metaSnap] = await Promise.all([
    db.collection('products').limit(2000).get(),
    db.collection('productMeta').doc('config').get(),
  ]);
  const existingIds = new Set(existing.docs.map(d => d.id));
  const toAdd = (fileDb.products || []).filter(p => !existingIds.has(p.id));

  // Merge categories (existing first, append any new ids from the file)
  const meta = metaSnap.exists ? metaSnap.data() : {};
  const cats = [...(meta.categories || [])];
  const haveCat = new Set(cats.map(c => c.id));
  (fileDb.categories || []).forEach(c => { if (!haveCat.has(c.id)) { cats.push(c); haveCat.add(c.id); } });

  // Firestore batches cap at 500 writes — chunk to be safe.
  for (let i = 0; i < toAdd.length; i += 400) {
    const batch = db.batch();
    toAdd.slice(i, i + 400).forEach(p => {
      batch.set(db.collection('products').doc(p.id), {
        ...catalogDocFromJson(p),
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    });
    await batch.commit();
  }
  await db.collection('productMeta').doc('config').set(
    { categories: cats, laborRoles: fileDb.laborRoles || meta.laborRoles || [], constants: { ...(meta.constants || {}), ...(fileDb.constants || {}) } },
    { merge: true }
  );
  return toAdd.length;
}

function pdbCategoryLabel(catId, categories) {
  return categories.find(c => c.id === catId)?.label || catId || 'Uncategorized';
}

// Legacy docs (pre-rich-schema) only have {name, baseRate, code, category}.
// Fall back to those so old placeholder products still display correctly
// until they're next edited and saved under the new schema.
function normalizeProduct(p) {
  // v14 re-audit HIGH fix — product_costs FIRST, legacy field on the products
  // doc itself as the rollout fallback (see loadProductCostsCache above).
  // `??` (not `||`) so a real, deliberate ₱0 cost in product_costs is kept
  // instead of falling through to a stale legacy value.
  const costs = window._productCostsCache && window._productCostsCache[p.id];
  return {
    ...p,
    title: p.title || p.name || '',
    basePrice: p.basePrice ?? p.baseRate ?? 0,
    measurement: p.measurement || {},
    specifications: p.specifications || p.notes || '',
    capitalMaterials: (costs && costs.capitalMaterials) ?? p.capitalMaterials ?? 0,
    capitalLabor: (costs && costs.capitalLabor) ?? p.capitalLabor ?? 0,
    bom: (costs && costs.bom) || p.bom || [],
    formulaType: p.formulaType || 'fixed',
    formula: p.formula || {},
  };
}

// ── Audit Log viewer (president only) ─────────────
// ── One-time security backfill (v12 WS19, president, idempotent) ──────────
// Seeds the usernames/{u} -> {email, uid} login map from every existing users
// doc that has a username, so worker username-login works immediately after
// deploy (new accounts are kept in sync going forward by openCreateWorkerModal
// — see js/app.js's Create Worker Account handler). Re-runnable: overwrites
// with the current source-of-truth values each time, so it's always safe.
window.runSecurityBackfill = async function() {
  if (!isPresident()) return;
  if (!await confirmDialog({ message: 'Backfill the username login map from existing user accounts?\n\nSafe to run repeatedly.' })) return;
  Notifs.info('Backfilling usernames…');
  try {
    const snap = await db.collection('users').get();
    let batch = db.batch(), inBatch = 0, seeded = 0;
    for (const d of snap.docs) {
      const u = d.data();
      const uname = (u.username || '').toLowerCase().trim();
      if (!uname) continue;
      const email = u.authEmail || u.email;
      if (!email) continue;
      batch.set(db.collection('usernames').doc(uname), { email, uid: d.id });
      inBatch++; seeded++;
      if (inBatch >= 400) { await batch.commit(); batch = db.batch(); inBatch = 0; }
    }
    if (inBatch) await batch.commit();
    window.logAudit && window.logAudit('security-backfill', 'usernames', null, { seeded });
    Notifs.success(`Seeded ${seeded} username${seeded===1?'':'s'} ✓`);
  } catch (e) { Notifs.showToast('Backfill failed: ' + (e.message||e), 'error'); }
};

// renderAuditLog + renderProductDatabase (president tools) — moved verbatim
// to js/screens/dashboards.js (Wave 7 Pass 9, 2026-08-03). The 'audit-log' /
// 'product-database' cases in navigateTo below still call them as bare
// global identifiers, same runtime-only resolution as every other pass.

// ── Navigate ──────────────────────────────────────
// Top-bar back button — shows only when there's somewhere to go back to.
// ── v12 WS10 — hash router (History API) ─────────────────────────────────
// Hash-based, not pushState paths: GitHub Pages has no server rewrite / no
// 404.html, and hash never leaves the client — survives refresh/deep-link
// with zero server plumbing.
function hashFor(page, subtab) {
  const segs = String(page).startsWith('dept:')
    ? ['dept', page.slice(5)].concat(subtab ? [subtab] : [])
    : [page].concat(subtab ? [subtab] : []);
  return '#/' + segs.map(encodeURIComponent).join('/');
}
window.hashFor = hashFor;
function parseHash(h) {
  h = (h == null ? location.hash : h).replace(/^#\/?/, '');
  // '#login' is the website's "Team portal" address: a user who is already signed in lands on the dashboard, not "Page not found".
  if (!h || h === 'login') return { page: 'dashboard', subtab: null };
  // A stray '%' in a shared link must not throw URIError mid-boot (it aborted
  // the rest of the sign-in bootstrap: auto-logout, heartbeat, claims listener).
  const s = h.split('/').map(x => { try { return decodeURIComponent(x); } catch (_) { return x; } });
  if (s[0] === 'dept' && s[1]) return { page: 'dept:' + s[1], subtab: s[2] || null };
  return { page: s[0] || 'dashboard', subtab: s[1] || null };
}

function updateNavBackBtn() {
  const b = document.getElementById('nav-back-btn');
  const m = document.getElementById('menu-toggle');
  // The hamburger (opens the nav drawer) stays visible on EVERY page (owner) so
  // navigation is always one tap away. The back button appears ADDITIONALLY once
  // we've navigated past the dashboard root (swipe-back is gone — see
  // js/gestures.js). On desktop .menu-toggle is display:none via CSS, so '' keeps
  // it hidden there (desktop uses the persistent sidebar).
  const showBack = ((window._navDepth||0) > 0 && window.currentPage !== 'dashboard');
  if (b) b.style.display = showBack ? '' : 'none';
  if (m) m.style.display = '';
  // Desktop Back/Forward (owner request 2026-08-09). Always PRESENT so the
  // control doesn't jump around the topbar as you navigate — only enabled or
  // greyed out, the way browser chrome behaves.
  const db = document.getElementById('nav-hist-back');
  const df = document.getElementById('nav-hist-fwd');
  if (db) db.disabled = !((window._navDepth||0) > 0);
  if (df) df.disabled = !((window._navFwd||0) > 0);
}
window.navBack = function() { history.back(); };   // the top-bar chevron === device Back
// Desktop Forward. Deliberately the real History API and not a private stack:
// the browser's own Forward, Alt+→ and this button must all mean one thing.
window.navForward = function() { history.forward(); };

// ── Route-aware skeleton shape (v14.0.68) ─────────
// navigateTo() has always flashed skeletonHtml('rows') — list-item anatomy,
// avatar + two text lines — no matter where you were going. On a dashboard or
// the Departments grid that placeholder actively MIS-predicts the content: you
// see four list rows, then they are replaced by a KPI/card grid, and the swap
// reads as two separate loads rather than one screen arriving. A placeholder
// only buys perceived speed while it resembles what lands; when it doesn't, it
// costs.
//
// This is a shape hint only — same markup budget, same lifetime, no extra work.
// Unknown/new pages fall through to 'rows', which is both the old behaviour and
// the correct default (most screens in the app really are lists), so adding a
// route to the switch below without touching this map is not a regression.
// Kinds are the three skeletonHtml() understands (js/ui-states.js): 'rows',
// 'cards', 'table'.
const _SKELETON_KIND = {
  // Card/tile grids — KPI tiles, dept tiles, people tiles, profile blocks.
  dashboard: 'cards', company: 'cards', analytics: 'cards',
  'my-dept': 'cards', departments: 'cards', team: 'cards',
  'team-directory': 'cards', 'my-profile': 'cards',
  'system-health': 'cards', 'files-hub': 'cards',
  'projects-lifecycle': 'cards',
  // Tabular screens — these paint a <table> or a column-aligned list.
  'bs-quotations': 'table', 'bk-quotations': 'table', 'bs-clients': 'table',
  'sales-orders': 'table', inventory: 'table', 'cash-advances': 'table', 'personal-todo': 'rows',
  'client-portals': 'cards',
  'product-database': 'table', 'audit-log': 'table', holidays: 'table',
  attendance: 'table', 'personal-finance': 'table',
  // Everything else (tasks, approvals, posts, memos, chat, files, leave,
  // notifications, search, help, sops, submissions, progress, dept:* …)
  // is genuinely list-shaped and keeps 'rows' via the default below.
  // 'dept:Inventory' is spelled out explicitly (INVENTORY-DEPT-SPEC-2026-08-31)
  // even though it is already the default for dept:* pages — its landing
  // tab (Stock) really is list-shaped, same as every other department.
  'dept:Inventory': 'rows',
};
function _skeletonKindFor(page) {
  return _SKELETON_KIND[page] || 'rows';
}

// Owner ruling 2026-09-01: the window/PWA title bar shows the CURRENT page —
// the installed app centers document.title in its title bar, and a static
// "Barro Industries Operating System" there wasted the whole strip. Labels
// come from NAV_REGISTRY (any array of {page,label} entries, however nested);
// 'dept:X' pages title as the department name; unknown keys get prettified.
function pageWindowTitle(page) {
  const APP = 'Barro Industries Operating System';
  if (!page) return APP;
  if (String(page).startsWith('dept:')) return String(page).slice(5);
  let found = null;
  const scan = (v) => {
    if (found || !v) return;
    if (Array.isArray(v)) {
      for (const e of v) {
        if (e && e.page === page && e.label) { found = e.label; return; }
        if (e && Array.isArray(e.children)) scan(e.children);
      }
    } else if (typeof v === 'object') {
      for (const k in v) { if (typeof v[k] !== 'function') scan(v[k]); if (found) return; }
    }
  };
  try { scan(window.NAV_REGISTRY || {}); } catch (e) {}
  if (found) return found;
  const pretty = String(page).replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  return pretty || APP;
}

// Navigation token (2026-11-20 review). navigateTo() bumps _navSeq on every navigation (and the
// sign-out branch of onAuthStateChanged bumps it too). A screen that awaits reads before painting takes
// a token first and, after its awaits, returns without painting if navStale(token): otherwise a slow
// dashboard (~30 reads on a cold open) painted over the page the user had already moved to.
window._navSeq = window._navSeq || 0;
window.navToken = function () { return window._navSeq; };
window.navStale = function (tok) { return tok !== window._navSeq; };

async function navigateTo(page, opts) {
  opts = opts || {};
  // PERF-WAVE1 WP1 §1f — same-page short-circuit. Only bottom-nav/drawer/
  // More-sheet taps pass opts.fromNav (they're the only callers where
  // "already on this page" is possible without an intentional reload —
  // programmatic navigateTo() calls, notification deep-links and history
  // pop never pass it, so they are unaffected). Deliberately the very first
  // check: page is still the RAW string the caller passed, before the
  // layoff-lockdown rewrite below can change it.
  if (opts.fromNav && page === window.currentPage) return;
  const subtab = (opts.subtab !== undefined) ? opts.subtab : null;

  // ── LAYOFF LOCKDOWN (LAYOFF-SPEC) ────────────────────────────────────────
  // THE router interception point — same posture as _deptBlockedForRole below:
  // sidebar, bottom nav, deep links (#/dept/Finance), notification payloads,
  // search results and hand-typed hashes ALL come through here, and the
  // `dept:` prefix branch below returns before the main switch, so the gate
  // must sit above both. Rewrites (not blocks) to 'dashboard': a laid-off
  // user always lands somewhere honest, never on a dead "access denied".
  // UI-only — firestore.rules on the layoff collections is the data boundary;
  // see LAYOFF-SPEC §12 for the acknowledged residual gap on old dept data.
  if (window.isLaidOff && window.isLaidOff()
      && !(window.LAYOFF_ALLOWED_PAGES || ['dashboard']).includes(page)) {
    page = 'dashboard';
  }

  // If overlays are open and this is a real (non-history) navigation, tear them
  // down first so a nav click from inside a modal/page doesn't leave a dangling panel.
  if (!opts.fromHistory && window.Overlay && window.Overlay.isOpen()) window.Overlay.clearAll();

  // Sync the URL + history entry (skip when we're rendering FROM history).
  if (!opts.fromHistory) {
    // v14 hotfix (iOS): when clearAll() just tore down overlays it leaves
    // their history entries in place (no async go(-n) — see config.js).
    // Absorb the topmost stale overlay entry by REPLACING it with the new
    // page — synchronous, no popstate, no race.
    const absorbStale = !!(window.Overlay && window.Overlay._pendingRewind);
    if (absorbStale) window.Overlay._pendingRewind = 0;
    const useReplace = opts.replace || absorbStale;
    const st = { t:'page', page, subtab, d: (useReplace ? (window._navDepth||0) : (window._navDepth = (window._navDepth||0) + (page===window.currentPage?0:1))) };
    const url = hashFor(page, subtab);
    // A genuine push DISCARDS everything ahead of the cursor — that is what the
    // History API does, so the Forward button must go dead with it. (replace
    // rewrites the current entry and leaves the forward entries intact.)
    if (!useReplace) window._navFwd = 0;
    try { useReplace ? history.replaceState(st,'',url) : history.pushState(st,'',url); } catch(_){}
  }

  const _prevPage = currentPage;          // restored if the lazy-load fails below
  currentPage = page;
  window.currentPage = page;
  window._navSeq++;                       // voids any screen still awaiting reads (navStale)
  window.currentSubtab = subtab;          // screens read this via initialSubtab()
  try { document.title = pageWindowTitle(page); } catch (e) {}
  // qb-desktop (edge-to-edge Quote Builder shell) is page-scoped — clear it on
  // every navigation; renderQuoteBuilderIframe() re-adds it when appropriate.
  document.body.classList.remove('qb-desktop');
  setActiveNav(page);
  updateNavBackBtn();
  // A floating action button is a sibling of <body>, not of #page-content, so
  // repainting the page cannot remove it. Clear it here or an "Add Contact"
  // follows you off the CRM and onto Finance — still live, still opening a
  // form for a directory you have left.
  window.clearDirectoryFabs && window.clearDirectoryFabs();
  // Close task fullscreen panel if open
  if (typeof window.closeTaskPanel === 'function') window.closeTaskPanel();
  // Team Chat (WS37): the inbox listener is page-scoped, not Overlay-scoped —
  // detach it whenever any page other than chat renders. (The THREAD listeners
  // are Overlay-scoped and already torn down by Overlay.clearAll() above.)
  if (page !== 'chat' && window.Chat?.teardownInbox) window.Chat.teardownInbox();
  // Quote Builder fullscreen (mobile): Overlay.clearAll() above already tears
  // this down whenever it was pushed, but guard explicitly too (same pattern
  // as the Chat teardown line above) in case a future path ever reaches here
  // without going through the Overlay stack.
  if (page !== 'bs-quote-builder' && page !== 'bk-quote-builder') exitQbFullscreen();
  const c = document.getElementById('page-content');
  // Destroy any Chart.js instances before wiping the DOM to prevent memory leaks
  if (window.Chart) {
    c.querySelectorAll('canvas').forEach(canvas => {
      const existing = Chart.getChart(canvas);
      if (existing) existing.destroy();
    });
  }
  c.innerHTML = window.skeletonHtml(_skeletonKindFor(page));

  // ── PERF-WAVE1 WP1 — lazy per-page script loading ───────────────────────
  // Runs AFTER the skeleton paints (so the tap has visible feedback instead
  // of a frozen screen while the network fetch is in flight) and BEFORE both
  // the `dept:` prefix branch and the switch below: renderDeptModule's own
  // switch (Finance/HR/Sales/Design/Production/…) and this switch's cases
  // both call bare/window.* globals that live in js/screens/*.js files
  // config.js's PAGE_SCRIPTS may have moved to lazy, unguarded — those files
  // must already be on the page before either branch runs.
  // 'dashboard' resolves to one of three synthetic PAGE_SCRIPTS keys because
  // which lazy file its role-dispatch needs depends on who's signed in, not
  // on the page string alone (see config.js's PAGE_SCRIPTS comment) — decided
  // here, not baked into the manifest, which stays pure per-page data.
  let _pageScriptsKey = page;
  if (page === 'dashboard') {
    if (window.isLaidOff && window.isLaidOff()) _pageScriptsKey = 'dashboard:layoff';
    else if (isTypeBWorker()) _pageScriptsKey = 'dashboard:workerB';
    else if (isBrilliantOnly()) _pageScriptsKey = 'dashboard:bsOnly';
  }
  try {
    await window.ensurePage(_pageScriptsKey);
  } catch (err) {
    // Superseded while loading: the user already moved on — don't paint a
    // Retry card (or roll currentPage back) over the page they're on now.
    if (window.currentPage !== page) return;
    // Never a blank screen: replace the skeleton with a retry card. A real
    // <button> + addEventListener (not an inline onclick="navigateTo('…')")
    // sidesteps quoting `page`/`opts` into an HTML attribute entirely, and
    // lets Retry replay the ORIGINAL opts (subtab, fromHistory, …), not just
    // a bare re-navigation.
    console.warn('[navigateTo] failed to load scripts for page', page, err);
    // Roll currentPage back to where the user actually is, and strip fromNav
    // on the replay: otherwise the same-page short-circuit at the top of this
    // function sees currentPage===page and turns Retry into a dead button
    // (verifier finding, 2026-08-24).
    currentPage = _prevPage;
    window.currentPage = _prevPage;
    c.innerHTML = `<div class="empty-state"><div class="empty-icon">${emojiIcon('⚠️',44)}</div><h4>Couldn't load this page</h4><p>Check your connection and try again.</p><button class="btn-primary" id="nav-retry-btn">Retry</button></div>`;
    if (window.lucide) lucide.createIcons({ nodes: [c] });
    c.querySelector('#nav-retry-btn')?.addEventListener('click', () => navigateTo(page, { ...opts, fromNav: false }));
    _devCheckIconIntegrity(page);
    if (typeof window.devCheckStacking === 'function') window.devCheckStacking();
    return;
  }
  // A slow lazy load (e.g. hr.js) resolving after the user tapped elsewhere
  // must not render its page over the one they navigated to.
  if (window.currentPage !== page) return;

  // dept: prefix for dual dept tabs
  if (page.startsWith('dept:')) {
    const dept = page.slice(5);
    // Audit 2026-10-28 C4 — `dept` comes straight from the URL hash (parseHash decodes it), so a
    // crafted link like #/dept/<img onerror=…> reached innerHTML. Only real department keys route.
    if (!Object.prototype.hasOwnProperty.call(window.DEPARTMENTS || {}, dept)) {
      c.innerHTML = `<div class="empty-state"><div class="empty-icon">${emojiIcon('🔍',44)}</div><h4>Page not found</h4></div>`;
      if (window.lucide) lucide.createIcons({ nodes: [c] });
      return;
    }
    renderDeptModule(dept);
    _devCheckIconIntegrity(page);
    if (typeof window.devCheckStacking === 'function') window.devCheckStacking();
    return;
  }

  switch(page) {
    // Type-B (Production, weekly self-service worker) — their whole
    // "dashboard" is the Time In/Out + calendar + finance screen in
    // js/screens/worker.js, not renderDashboard()'s role-branch dispatcher
    // (js/screens/dashboards.js, owned by another pass — this is the one
    // safe interception point, same pattern renderDeptModule/the dept:
    // prefix above already uses to redirect before the switch's normal case).
    case 'dashboard':        (window.isLaidOff && window.isLaidOff())
                               ? renderDashboard()
                               : ((isTypeBWorker() && window.renderWorkerHome) ? window.renderWorkerHome() : renderDashboard()); break;
    case 'company':          renderCompany(); break;
    case 'tasks':            renderTasks(currentUser, currentRole, currentDepts[0]||''); break;
    case 'submissions':      renderSubmissions(currentUser, currentRole, currentDepts[0]||''); break;
    case 'files':            renderFiles(currentUser, currentRole); break;
    case 'files-hub':        window.renderFilesHub?.(); break;
    // case 'cash' (legacy renderCash screen) — DELETED, Wave 7 Pass 10 cleanup
    // (2026-08-03). Verified zero callers into this case: no nav item, bottom-nav
    // entry, deep link, or notification payload ever set page:'cash' (grepped
    // clean, including seeds). Falls through to the switch's default branch like
    // any other unmatched page string — unaffected by this removal.
    case 'personal-finance': renderPersonalFinance(currentUser, currentRole); break;
    case 'my-dept':          renderMyDepartment(); break;
    case 'departments':      renderDepartments(); break;
    case 'analytics':        renderAnalytics(); break;
    case 'approvals':        renderApprovals(currentUser); break;
    case 'quote-approval':   window.renderQuoteApproval(subtab); break;   // QUOTE-APPROVAL-LINK-SPEC-2026-11-20: the per-quote review page (js/screens/quote-approval.js, lazy)
    case 'team':             renderTeam(); break;
    case 'progress':         renderProgressReports(); break;
    case 'bs-quote-builder': renderQuoteBuilderIframe(); break;
    case 'bk-quote-builder': renderQuoteBuilderIframe(); break;
    case 'notifications':    renderNotificationsPage(); break;
    case 'bs-quotations':    renderBrilliantSteel(currentUser, currentRole, 'Quotations Summary'); break;
    case 'bs-clients':       renderBrilliantSteel(currentUser, currentRole, 'Client Data'); break;
    case 'bs-files':         renderBrilliantSteel(currentUser, currentRole, 'Files'); break;
    case 'bk-quotations':    window.renderSales?.(currentUser, currentRole, 'Quotes'); break;
    case 'help':             renderHelp(); break;
    case 'sops':             renderSOPs(); break;
    // ── New modules ──
    case 'posts':            window.renderPosts?.(); break;
    case 'notes':            window.renderNotesPage?.(); break;
    case 'personal-todo':    window.renderPersonalTodo?.(); break;
    case 'client-portals':   window.renderClientPortals?.(); break;
    case 'memos':            window.renderMemosPage?.(); break;
    case 'team-directory':   window.renderTeamTab?.(); break;
    case 'chat':             window.renderChatPage?.(); break;
    case 'my-profile':       window.renderMyProfile?.(); break;
    case 'attendance':       window.renderAttendancePage?.(); break;
    case 'calendar':         window.renderCalendarPage?.(); break;
    case 'cash-advances':    window.renderCashAdvancePage?.(); break;
    case 'leave':            window.renderLeavePage?.(); break;
    case 'holidays':         window.renderHolidaysAdmin?.(); break;
    case 'inventory':        window.renderInventoryDept?.(currentUser, currentRole); break;
    case 'product-database': isPresident() ? renderProductDatabase() : (c.innerHTML = `<div class="empty-state"><div class="empty-icon">${emojiIcon('🔒',44)}</div><h4>Access Denied</h4></div>`, window.lucide && lucide.createIcons({ nodes: [c] })); break;
    case 'audit-log':        isPresident() ? renderAuditLog() : (c.innerHTML = `<div class="empty-state"><div class="empty-icon">${emojiIcon('🔒',44)}</div><h4>Access Denied</h4></div>`, window.lucide && lucide.createIcons({ nodes: [c] })); break;
    case 'system-health':    (isPresident() || currentRole==='finance') ? renderSystemHealth() : (c.innerHTML = `<div class="empty-state"><div class="empty-icon">${emojiIcon('🔒',44)}</div><h4>Access Denied</h4></div>`, window.lucide && lucide.createIcons({ nodes: [c] })); break;
    case 'search':           window.renderGlobalSearch?.(); break;
    case 'sales-orders':     window.renderSalesOrders?.(); break;
    case 'projects-lifecycle': window.renderProjectLifecycle?.(); break;
    default: c.innerHTML = `<div class="empty-state"><div class="empty-icon">${emojiIcon('🔍',44)}</div><h4>Page not found</h4></div>`;
    if (window.lucide) lucide.createIcons({ nodes: [c] });
  }
  _devCheckIconIntegrity(page);
  if (typeof window.devCheckStacking === 'function') window.devCheckStacking();
}

// ── Phase 129: icon integrity dev-check ──────────
// Most render* functions above are async/fire-and-forget, so this can't run
// synchronously right after the switch — give the render a beat to finish,
// then scan for <i data-lucide> tags Lucide never hydrated into an <svg>
// (unmapped icon name, or a template that forgot the createIcons() call).
// Dev-only (localStorage 'bi-dev'==='1') so production users never pay for it.
function _devCheckIconIntegrity(page) {
  if (localStorage.getItem('bi-dev') !== '1') return;
  setTimeout(() => {
    const c = document.getElementById('page-content');
    if (!c) return;
    const tags = c.querySelectorAll('i[data-lucide]');
    let empty = 0;
    tags.forEach(el => { if (el.childElementCount === 0) empty++; });
    if (empty > 0) console.warn(`[icon-integrity] ${page}: ${empty} unhydrated <i data-lucide> tag(s) of ${tags.length}`);
  }, 400);
}

function setActiveNav(page) {
  document.querySelectorAll('.nav-item, .bottom-nav-item, .top-nav-item').forEach(el => {
    const isActive = el.dataset.page === page;
    el.classList.toggle('active', isActive);
    // a11y: mark the active nav target for assistive tech.
    if (isActive) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  // The 'More' tab (v14 mobile-shell batch) collapses several pages into a
  // sheet, so its own data-page is a non-navigable "__more__" sentinel that
  // never matches the loop above. Show it active when the current page lives
  // inside its collapsed set instead (data-more-pages, set by buildBottomNav).
  const moreBtn = document.getElementById('bottom-nav-more');
  if (moreBtn) {
    const isMoreActive = (moreBtn.dataset.morePages || '').split(',').includes(page);
    moreBtn.classList.toggle('active', isMoreActive);
    if (isMoreActive) moreBtn.setAttribute('aria-current', 'page');
    else moreBtn.removeAttribute('aria-current');
  }
}

// getAllQuotes + renderDashboard (role dispatcher) + liveDateTime +
// renderPresidentDashboard/renderManagerDashboard/renderSecretaryDashboard/
// renderFinanceDashboard/renderEmployeeDashboard — moved verbatim to
// js/screens/dashboards.js (Wave 7 Pass 9, 2026-08-03). The isBrilliantOnly()
// branch (renderBrilliantSteel, partners.js) was already out of this file
// before this pass — confirmed.
// The 'dashboard' case in navigateTo below still calls renderDashboard() as a
// bare global; departments.js/people.js reach forward into getAllQuotes the
// same way (typeof-guarded, already defensive before this move).

// OFFICE-KPI-PAY-SPEC-2026-08-25 R2/R3 — the notification-read attendance
// score upgrade (tryUpgradeAttendanceOnNotifRead) and the attendance-extension
// approve/deny handlers (approveAttendanceExtension/denyAttendanceExtension)
// were removed here as part of retiring office attendance. Operations
// geofenced attendance (attendance_worker/**, recordAttendancePunch,
// WeeklyRun) is untouched — see the spec.

// ── ID verify token minting + public-safe projection ──────────────
// Builds the ONLY fields that may live in the public id_verify/{token} doc.
function buildIdVerifyDoc(kind, src, uidOrNull) {
  const B = window.BRAND || {};
  const dept = Array.isArray(src.departments) && src.departments.length
    ? src.departments.join(', ') : (src.department || '');
  return {
    kind,                                            // 'employee' | 'worker'
    name:           src.displayName || src.name || '',
    photoUrl:       src.photoUrl || '',
    idNumber:       src.employeeId || src.idNumber || '',
    department:     dept,
    jobTitle:       src.title || src.jobTitle || '',
    employmentType: src.employmentType || '',
    company:        B.name || 'Barro Industries',
    status:         (src.status === 'inactive') ? 'inactive' : 'active',
    issuedOn:       src.issuedOn || src.startDate || (window.bizDate ? bizDate() : ''),
    uid:            uidOrNull || null,               // employee kind only (rules check)
    updatedAt:      firebase.firestore.FieldValue.serverTimestamp()
  };
}

// Ensure the LOGGED-IN employee's own verify token exists; idempotent (reuses
// an existing token so reprinted QR codes stay stable). Returns the token.
async function ensureEmployeeVerifyToken(u) {
  if (u.verifyToken) {
    // refresh the public projection in case name/photo/dept changed
    db.collection('id_verify').doc(u.verifyToken)
      .set(buildIdVerifyDoc('employee', u, currentUser.uid), { merge: true }).catch(()=>{});
    return u.verifyToken;
  }
  const token = window.makeTrackCode(10);
  await db.collection('id_verify').doc(token)
    .set(buildIdVerifyDoc('employee', u, currentUser.uid));
  await db.collection('users').doc(currentUser.uid)
    .set({ verifyToken: token }, { merge: true });      // not a frozen field → self-write OK
  u.verifyToken = token;
  if (window.userProfile && userProfile.id === currentUser.uid) userProfile.verifyToken = token;
  return token;
}

// ── Employee ID Card + Calling Card toggle ────────
function renderIDCard(containerId, u) {
  const el = document.getElementById(containerId);
  if (!el) return;

  let showingID = true;

  const issuedOn = u.issuedOn || u.startDate || '';
  const empType  = u.employmentType || '';
  const workMode = u.workMode || '';
  const roleLabel = (u.title&&u.title!==u.role?u.title:null)||ROLES[u.role]?.label||u.role||'Employee';
  const deptLabel = Array.isArray(u.departments)&&u.departments.length?u.departments.join(', '):(u.department||'—');

  const idHTML = `
    <div class="id-card id-card--digital">
      <div class="id-card-top">
        <img src="${(window.BRAND && window.BRAND.logo && window.BRAND.logo.print) || 'icons/barro-kitchens.png'}" alt="Barro Industries" class="id-card-logo" onerror="this.style.display='none'"/>
        <div>
          <div class="id-card-company">BARRO INDUSTRIES</div>
          <div class="id-card-company-sub">DIGITAL COMPANY ID</div>
        </div>
      </div>
      <div class="id-card-body">
        <div class="id-card-photo" style="cursor:default">
          ${u.photoUrl?`<img src="${escHtml(u.photoUrl)}" alt="Photo"/>`:`<span style="font-size:32px">${emojiIcon('👤',32)}</span>`}
        </div>
        <div class="id-card-info">
          <div class="id-card-name">${escHtml(u.displayName||u.email)}</div>
          <div class="id-card-title">${escHtml(roleLabel)}</div>
          <div class="id-card-detail"><span>${emojiIcon('🗂',16)}</span><strong>${escHtml(deptLabel)}</strong></div>
          <div class="id-card-detail"><span>${emojiIcon('✉️',16)}</span>${escHtml(u.email)}</div>
          ${u.phone?`<div class="id-card-detail"><span>${emojiIcon('📞',16)}</span>${escHtml(u.phone)}</div>`:''}
          ${empType?`<div class="id-card-detail"><span>${emojiIcon('💼',16)}</span>${escHtml(empType)}${workMode?' · '+escHtml(workMode):''}</div>`:''}
          ${issuedOn?`<div class="id-card-detail"><span>${emojiIcon('📅',16)}</span>Issued: ${escHtml(issuedOn)}</div>`:''}
        </div>
      </div>
      <div class="id-card-footer">
        <div class="id-card-id">${escHtml(u.employeeId||'BI-0000')}</div>
        <div class="id-card-status">${(u.status==='inactive')?'INACTIVE':'ACTIVE'}</div>
      </div>
      <div class="id-card-qr" id="id-qr-${containerId}" title="Scan to verify"></div>
    </div>`;

  // Back / calling face — class-driven so the theme controls light vs dark.
  const callingHTML = `
    <div class="id-card id-card--calling">
      <div class="idc-photo">${u.photoUrl?`<img src="${escHtml(u.photoUrl)}" alt=""/>`:`<span>${emojiIcon('👤',16)}</span>`}</div>
      <div class="idc-name">${escHtml(u.displayName||u.email)}</div>
      <div class="idc-role">${escHtml(roleLabel)}</div>
      <div class="idc-dept">${escHtml(deptLabel)}</div>
      <div class="idc-divider"></div>
      <div class="idc-contact">${emojiIcon('✉️',16)} ${escHtml(u.email)}</div>
      ${u.phone?`<div class="idc-contact">${emojiIcon('📞',16)} ${escHtml(u.phone)}</div>`:''}
      <div class="idc-brand">BARRO INDUSTRIES</div>
    </div>`;

  // Build the full flip scene once (no re-render on flip)
  el.innerHTML = `
    <div class="id-flip-scene" id="id-flip-scene-${containerId}">
      <div class="id-flip-inner" id="id-flip-inner-${containerId}">
        <div class="id-flip-front">${idHTML}</div>
        <div class="id-flip-back">${callingHTML}</div>
      </div>
      <div class="id-flip-dots">
        <div class="id-flip-dot active" id="id-dot0-${containerId}"></div>
        <div class="id-flip-dot"        id="id-dot1-${containerId}"></div>
      </div>
      <div class="id-flip-hint">
        <span>⟵</span>swipe to flip<span>⟶</span>
      </div>
    </div>`;

  const scene = document.getElementById(`id-flip-scene-${containerId}`);
  const inner = document.getElementById(`id-flip-inner-${containerId}`);
  const dot0  = document.getElementById(`id-dot0-${containerId}`);
  const dot1  = document.getElementById(`id-dot1-${containerId}`);

  function setFlipped(flipped) {
    showingID = !flipped;
    inner.classList.toggle('is-flipped', flipped);
    dot0.classList.toggle('active', !flipped);
    dot1.classList.toggle('active', flipped);
  }

  // Touch swipe
  let startX = 0, startTime = 0;
  scene.addEventListener('touchstart', e => {
    startX = e.touches[0].clientX;
    startTime = Date.now();
  }, { passive: true });
  scene.addEventListener('touchend', e => {
    const dx = e.changedTouches[0].clientX - startX;
    const dt = Date.now() - startTime;
    // Fast swipe (velocity) or long drag
    if (Math.abs(dx) > 35 || (Math.abs(dx) > 18 && dt < 200)) {
      setFlipped(dx < 0 ? true : false);
    }
  }, { passive: true });

  // Click to toggle (desktop)
  scene.addEventListener('click', () => setFlipped(showingID));

  // Print / Save-PDF button (rendered once, below the flip scene)
  const printBtn = document.createElement('button');
  printBtn.className = 'btn-secondary btn-sm';
  printBtn.style.marginTop = '12px';
  printBtn.innerHTML = `${emojiIcon('🖨',16)} Print / Save PDF`;
  if (window.lucide) lucide.createIcons({ nodes: [printBtn] });
  el.appendChild(printBtn);

  // Mint/refresh the verify token, then draw the on-card QR and wire printing.
  ensureEmployeeVerifyToken(u).then(token => {
    const url = (window.BRAND?.verifyBase || '/v/') + '?' + encodeURIComponent(token);
    const qrEl = document.getElementById(`id-qr-${containerId}`);
    // PERF-WAVE1 WP1 — js/qrcode.js is lazy-loaded now; render empty then
    // fill in once (if) it arrives, instead of a guard that would leave this
    // permanently blank whenever no OTHER page happened to load it first.
    if (qrEl) qrEl.innerHTML = '';
    window.ensureScript('js/qrcode.js').then(() => { if (qrEl && window.buildQRSVG) qrEl.innerHTML = window.buildQRSVG(url, 64); }).catch(() => {});
    printBtn.addEventListener('click', () => window.printIDCards([buildIdVerifyDoc('employee', u, currentUser.uid)], token ? [token] : ['']));
  }).catch(() => {
    printBtn.addEventListener('click', () => window.printIDCards([buildIdVerifyDoc('employee', u, currentUser.uid)], ['']));
  });
}

// ── CR80 ID-card print — DOCUMENTS-PRINT-SPEC.md §5A: converted to an
// openPrintableDoc caller (in-app openPage host, same cure as the other
// seven printable docs) instead of its own bespoke window.open+
// document.write host. Signature unchanged — all three call sites (app.js
// employee self-card ×2 above, hr.js worker single/batch IDs) work as-is.
// PERF-WAVE1 WP1 — js/qrcode.js is lazy-loaded now; ensure it here (the ONE
// shared function all three call sites funnel through) rather than at each
// caller, so hr.js's two call sites are covered too without editing that
// file. Best-effort: a failed fetch still prints the card, just without a QR
// (the existing `window.buildQRSVG && tok` guard below already handles that).
window.printIDCards = async function(data, tokens) {
  await window.ensureScript('js/qrcode.js').catch(() => {});
  const B = window.BRAND || {};
  const esc = s => String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const logoAbs = (location.origin||'') + '/' + ((B.logo && B.logo.print) || 'icons/barro-kitchens.png');
  const navy = B.navy || '#1E3A5F';

  const cardFront = (d, tok) => {
    const url = (B.verifyBase || (location.origin+'/v/')) + '?' + encodeURIComponent(tok||'');
    const qr = (window.buildQRSVG && tok) ? window.buildQRSVG(url, 84) : '';
    const photo = d.photoUrl
      ? `<img class="p" src="${esc(d.photoUrl)}" alt=""/>`
      : `<div class="p ph">${emojiIcon('👤',16)}</div>`;
    return `<div class="cr80 front">
      <div class="top"><img class="logo" src="${esc(logoAbs)}" onerror="this.style.display='none'"/>
        <div><div class="co">${esc(B.name||'BARRO INDUSTRIES')}</div><div class="cosub">COMPANY ID</div></div></div>
      <div class="mid">${photo}
        <div class="info"><div class="nm">${esc(d.name||'')}</div>
          <div class="rl">${esc(d.jobTitle||d.department||'')}</div>
          <div class="dt">${esc(d.department||'')}</div>
          <div class="dt">ID: <b>${esc(d.idNumber||'')}</b></div>
          ${d.employmentType?`<div class="dt">${esc(d.employmentType)}</div>`:''}
        </div>
        <div class="qr">${qr||`<div class="qrfb">${esc(url)}</div>`}</div>
      </div>
      <div class="bot"><span>${esc(d.status==='inactive'?'INACTIVE':'ACTIVE')}</span><span>Issued ${esc(d.issuedOn||'')}</span></div>
    </div>`;
  };
  const cardBack = (d) => `<div class="cr80 back">
      <div class="bkco">${esc(B.name||'BARRO INDUSTRIES')}</div>
      <div class="bktag">${esc(B.tagline||'')}</div>
      <div class="bkrule"></div>
      <div class="bknote">This card is property of ${esc((B.legal && B.legal.opcName) || B.name || 'the company')}. If found, please return to the company. Scan the QR on the front to verify the holder.</div>
      <div class="bkbrand">${esc((B.legal && B.legal.opcName) || '')}</div>
    </div>`;

  const body = data.map((d,i)=>cardFront(d, (tokens||[])[i]) + cardBack(d)).join('');
  // The old body{…display:flex…} rule moves onto .page (the sheet
  // openPrintableDoc renders into) — everything else here is byte-identical
  // to the old popup's <style> block, minus the *{…} reset (openPrintableDoc's
  // own scoped base CSS already provides that) and the body selector itself.
  const pageCss = `
  .page{width:210mm;margin:0 auto;background:#fff;padding:12px;display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
  .cr80{width:85.6mm;height:53.98mm;background:#fff;color:#111;border-radius:3mm;overflow:hidden;padding:4mm;position:relative;box-shadow:0 1px 4px rgba(0,0,0,.2)}
  .front{border-top:3mm solid ${navy}}
  .top{display:flex;align-items:center;gap:2mm;margin-bottom:2mm}
  .logo{height:8mm;width:8mm;object-fit:contain}
  .co{font-size:10pt;font-weight:800;color:${navy};letter-spacing:.3px}
  .cosub{font-size:6pt;letter-spacing:2px;color:#777}
  .mid{display:flex;gap:3mm;align-items:flex-start}
  .p{width:18mm;height:22mm;object-fit:cover;border:0.4mm solid #ccc;border-radius:1.5mm;flex:0 0 auto}
  .ph{display:flex;align-items:center;justify-content:center;font-size:20pt;background:#f2f2f2}
  .info{flex:1;min-width:0}
  .nm{font-size:11pt;font-weight:800;line-height:1.1}
  .rl{font-size:7.5pt;color:#555;margin:.5mm 0}
  .dt{font-size:7pt;color:#444;line-height:1.4}
  .qr{width:20mm;height:20mm;flex:0 0 auto}.qr svg{width:100%;height:100%}
  .qrfb{font-size:4pt;word-break:break-all;color:#333}
  .bot{position:absolute;left:4mm;right:4mm;bottom:2.5mm;display:flex;justify-content:space-between;font-size:6.5pt;color:#666;border-top:0.3mm solid #eee;padding-top:1mm}
  .back{border-top:3mm solid ${navy};display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
  .bkco{font-size:11pt;font-weight:800;color:${navy}}
  .bktag{font-size:6.5pt;color:#666;margin-top:.5mm}
  .bkrule{width:60%;height:0.3mm;background:#ddd;margin:2mm 0}
  .bknote{font-size:6.5pt;color:#555;line-height:1.5;max-width:70mm}
  .bkbrand{font-size:6pt;color:#999;margin-top:2mm;letter-spacing:.5px}
  @page{size:auto;margin:6mm}
  @media print{.page{background:#fff;padding:0;gap:4mm}.cr80{box-shadow:none;page-break-inside:avoid;break-inside:avoid}}`;

  // Behavior delta (accepted, spec §5A): desktop still pops the print dialog
  // immediately (autoPrint); iOS standalone now SHOWS the cards in-app with
  // working Print/Save-PDF/JPEG buttons instead of failing silently on the
  // blocked window.open (the whole point of this conversion).
  window.openPrintableDoc({
    title: 'ID Cards — Barro Industries',
    barLabel: `${emojiIcon('🪪',16)} ID Cards`,
    bodyHtml: body,
    pageCss,
    autoPrint: true
  });
};

// ── My Department (supports dual) ─────────────────
function renderMyDepartment() {
  if (!currentDepts.length) {
    document.getElementById('page-content').innerHTML = `
      <div class="access-denied"><div class="ad-icon">${emojiIcon('🗂️',16)}</div>
        <h3>No Department Assigned</h3>
        <p>Contact the President to set your department.</p>
      </div>`;
    return;
  }
  if (currentDepts.length > 1) {
    renderDualDeptPicker();
  } else {
    renderDeptModule(currentDepts[0]);
  }
}

function renderDualDeptPicker() {
  const c = document.getElementById('page-content');
  c.innerHTML = `
    <div class="page-header"><h2>${emojiIcon('🗂️',20)} My Departments</h2></div>
    <div class="dept-grid">
      ${currentDepts.map(dept => {
        const cfg = DEPARTMENTS[dept]||{icon:'🗂️',color:'var(--primary-light)',lucideIcon:'folder-open'};
        return `<div class="dept-card" style="border-top-color:${cfg.color};cursor:pointer" onclick="navigateTo('dept:${dept}')">
          <div class="dept-name" style="margin-bottom:6px">${window.deptIconTile(cfg, 36)}</div>
          <div class="dept-name">${dept}</div>
          <div class="dept-head" style="margin-top:6px">Tap to open →</div>
        </div>`;
      }).join('')}
    </div>
  `;
  if (window.lucide) lucide.createIcons({ nodes: [c] });
}

// Departments the Corporate Secretary may not open. Owner ruling 2026-08-08.
// This is THE interception point for the whole app: navigateTo()'s `dept:` prefix
// routes here, and so do the sidebar "My Departments" loop, the Departments grid,
// the dual-dept picker, deep links, search results and notification payloads.
// Gating here rather than only in the grid means a hand-typed #dept:Finance
// cannot get round it. It is still only UI — firestore.rules is the boundary.
function _deptBlockedForRole(dept) {
  return (window.currentRole || '') === 'secretary'
    && (window.SECRETARY_BLOCKED_DEPTS || ['Finance', 'IT']).includes(dept);
}

function renderDeptModule(dept) {
  if (_deptBlockedForRole(dept)) {
    const c = document.getElementById('page-content');
    if (c) {
      // renderAccessDenied lives in dashboards.js and is resolved as a bare
      // global at runtime (the pattern this switch already uses for
      // renderGovBiddings/renderSOPs); the fallback keeps a load-order surprise
      // from leaving a blank page behind.
      c.innerHTML = (typeof renderAccessDenied === 'function')
        ? renderAccessDenied(dept)
        : `<div class="access-denied"><h3>${escHtml(dept)}</h3><p>You don't have access to this department.</p></div>`;
      if (window.lucide) lucide.createIcons({ nodes: [c] });
    }
    return;
  }
  switch(dept) {
    // Admin — was the last department still falling through to
    // renderGenericDept's static "Module coming soon" card, and TWO labelled
    // controls pointed straight at it: the Corporate Secretary dashboard's
    // "Admin — Policies & HR Docs" quick action and the Admin card in the
    // All-Departments grid (both js/screens/dashboards.js). A coming-soon
    // dialog in a shipped product is worse than no button at all.
    // There is no Admin *data* to render — DEPARTMENTS['Admin'].subtabs is []
    // (js/config.js) and no collection is scoped to it — but everything those
    // labels promise does exist, just filed under other screens: policies /
    // handbook / downloads are Company tabs, memos are their own page, HR
    // documents are the HR department. So this case is a signpost, not a
    // placeholder: every row it paints goes somewhere real. Fixing the
    // destination (rather than the two buttons) closes both dead ends at once
    // and without touching a file another pass owns.
    case 'Admin':                      renderAdminDept(); break;
    case 'Marketing':                  renderMarketing(currentUser, currentRole); break;
    case 'Finance':                    renderFinance(currentUser, currentRole); break;
    case 'HR':                         window.renderHR?.(currentUser, currentRole); break;
    case 'Sales': renderSales(currentUser, currentRole); break;
    case 'CRM':                        window.renderCRM?.(currentUser, currentRole); break;
    // Ventures (2026-08-08, js/screens/ventures.js) — the owner's venture
    // portfolio as written briefs. WITHOUT this case a DEPARTMENTS key alone
    // gets nav/pickers/chat/a grid card but NO screen: it would fall through
    // to renderGenericDept's static "Module coming soon" placeholder, which is
    // exactly what 'Admin' still is today.
    case 'Ventures':                   window.renderVentures?.(currentUser, currentRole); break;
    case 'IT':                         window.renderIT?.(currentUser, currentRole); break;
    case 'Design':                     renderDesign(currentUser, currentRole); break;
    case 'Production':                 window.renderProductionDept?.(currentUser, currentRole); break;
    case 'Purchasing':                 window.renderPurchasing?.(currentUser, currentRole); break;
    case 'Inventory':                  window.renderInventoryDept?.(currentUser, currentRole); break;
    case 'Brilliant Steel':            renderBrilliantSteel(currentUser, currentRole); break;
    case 'Government Biddings':        renderGovBiddings(); break;
    default:                           renderGenericDept(dept); break;
  }
}

// renderSOPs + openSOPEditor — moved verbatim to js/screens/dashboards.js
// (Wave 7 Pass 9, 2026-08-03). The 'sops' case in navigateTo below still
// calls renderSOPs() as a bare global identifier at runtime only.

// renderGovBiddings — moved verbatim to js/screens/govit.js (Wave 7 Pass 5,
// 2026-08-03), along with the canonical window.GOV_BUCKETS bucket list (it
// used to be re-derived here AND separately hardcoded inside departments.js's
// window.renderDocCollection — see that file's stub comment + govit.js's
// header for the dedupe). Still a bare top-level `function` (not window.*),
// so the 'Government Biddings' case below keeps calling it unqualified —
// resolves fine as a global regardless of which script defines it, same as
// every other bare-global forward-reference this wave's passes document.

// ── Admin department — corporate records signpost ────────────────────────
// See the 'Admin' case in renderDeptModule above for why this exists. Kept
// deliberately thin: it ends a dead end, it is not meant to grow into a second
// dashboard. Every row routes to a screen that already gates itself, so this
// list never has to re-implement a permission check — with one exception, HR,
// which is management & finance only (js/screens/hr.js renderHR) and would
// otherwise offer a locked door to an employee assigned to the Admin
// department. isOpsPriv() (js/departments.js) is that screen's own tier.
function renderAdminDept() {
  const cfg = DEPARTMENTS['Admin'];
  const c = document.getElementById('page-content');
  const opsTier = (typeof window.isOpsPriv === 'function') ? window.isOpsPriv() : false;
  const rows = [
    ['company',        'building-2',      'Policies, Handbook &amp; Downloads', 'Company rules, the employee handbook and official forms'],
    ['memos',          'clipboard-check', 'Memos &amp; Resolutions',            'Corporate memos and board resolutions'],
    ['sops',           'book-open',       'SOPs',                               'Standard operating procedures, by department'],
    ...(opsTier ? [['dept:HR', 'user-cog', 'HR Documents', 'People &amp; roles, employment records, leave and attendance']] : []),
    ['team-directory', 'users',           'Team Directory',                     'Who is who, and which department they sit in'],
    // DEPT-BUDGETS-SPEC-2026-08-11 §8 — Admin gets a signpost row (like every
    // other row here), not a chip-tab switch. Special-cased in the click
    // handler below since window.renderDeptBudgetingPage takes no `navigateTo`
    // page string.
    ['__dept_budgeting_admin', 'wallet', 'Budgeting', 'Admin department budget']
  ];
  c.innerHTML = `
    <div class="page-header" style="display:flex;align-items:center;gap:10px">${window.deptIconTile(cfg||'Admin', 32)}<h2 style="margin:0">Admin</h2></div>
    <div class="card">
      <div class="card-header"><h3>Corporate Records</h3></div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:8px">
        <p style="margin:0 0 4px;font-size:13px;color:var(--text-muted)">Admin has no records of its own — the company's governance documents live on the screens below.</p>
        ${rows.map(([page, icon, label, blurb]) => `
          <button class="quick-action-btn" data-page="${page}" style="align-items:flex-start;text-align:left">
            <i data-lucide="${icon}"></i>
            <span><span style="display:block">${label}</span><span style="display:block;font-size:11px;color:var(--text-muted);font-weight:400">${blurb}</span></span>
          </button>`).join('')}
      </div>
    </div>`;
  // Handlers bound through `c`, not a document-wide query: openPage/navigateTo
  // can leave a dying page in the DOM for ~300ms, and a document-scoped
  // [data-page] sweep would also grab the sidebar's own nav buttons and
  // double-bind them.
  c.querySelectorAll('[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.page === '__dept_budgeting_admin') { window.renderDeptBudgetingPage('Admin'); return; }
      navigateTo(btn.dataset.page);
    });
  });
  if (window.lucide) lucide.createIcons({ nodes: [c] });
}

function renderGenericDept(dept) {
  const cfg = DEPARTMENTS[dept];
  const c = document.getElementById('page-content');
  c.innerHTML = `
    <div class="page-header" style="display:flex;align-items:center;gap:10px">${window.deptIconTile(cfg||dept, 32)}<h2 style="margin:0">${escHtml(dept)}</h2></div>
    <div class="card"><div class="card-body"><div class="empty-state">${window.deptIconTile(cfg||dept, 44)}<h4>${escHtml(dept)}</h4><p>Module coming soon.</p></div></div></div>`;
  if (window.lucide) lucide.createIcons({ nodes: [c] });
}

// ── Files (employee tab) ──────────────────────────
window.renderFiles = async function(currentUser, currentRole) {
  const c = document.getElementById('page-content');
  const dept = currentDepts[0] || 'General';
  const fileTabs = [{key:'My Files',label:'My Files'},{key:'Department',label:'Department Files'}];
  if (isPresident()||currentRole==='manager') fileTabs.push({key:'All',label:'All Files'});
  c.innerHTML = `
    <div class="page-header"><h2>${emojiIcon('📁',20)} Files</h2></div>
    ${window.chipTabs(fileTabs, 'My Files', {cls:'files-tabs'})}
    <div id="files-content"></div>
  `;
  if (window.lucide) lucide.createIcons({ nodes: [c] });
  const loadFiles = (sub) => {
    const fc = document.getElementById('files-content');
    if (sub === 'My Files') {
      fc.innerHTML = renderFileCollection('My Uploaded Files', 'my-files', currentRole);
      bindFileCollection('my-files', currentUser, dept, 'Personal', currentUser.uid);
    } else if (sub === 'Department') {
      fc.innerHTML = renderFileCollection(`${dept} Files`, 'dept-files', currentRole);
      bindFileCollection('dept-files', currentUser, dept, 'Shared');
    } else {
      fc.innerHTML = renderFileCollection('All Company Files', 'all-files', currentRole);
      bindFileCollection('all-files', currentUser, 'General', 'All');
    }
  };
  loadFiles('My Files');
  window.bindChipTabs(c.querySelector('.files-tabs'), (key)=>loadFiles(key));
};

// renderPersonalFinance + the KPI/attendance-score cluster (getKpiScore,
// countWorkDays, _attRecScore, getAttendanceScore, openEmpStandingsModal,
// openWorkerProfilePanel, renderWorkerProfileTab) + renderProgressReports +
// renderCompany/renderCompanyBiOps/renderCompanyOverview/renderCompanyMemos +
// openMemoDetailModal/openMemoById/deleteMemo/renderMemosPage +
// renderCompanyPolicies/renderCompanyDownloads/renderCompanyHandbook +
// renderDepartments + renderAnalytics + renderTeam (accounts admin) +
// openAddEmployeeModal/_getWorkerAuth/openCreateWorkerModal/
// openEditEmployeeModal — moved verbatim to js/screens/dashboards.js (Wave 7
// Pass 9, 2026-08-03), a single contiguous cut. departments.js's
// window.getAttendanceScore guard and people.js's typeof getKpiScore/
// getAttendanceScore/countWorkDays guards already tolerated these being
// undefined before this move — unaffected, resolve fine as bare/window.*
// globals at runtime once dashboards.js has loaded. The 'personal-finance',
// 'progress', 'company', 'memos', 'departments', 'analytics', 'team' cases
// in navigateTo below, and notifications.js's openMemoById deep-link, still
// call these as bare/window.* identifiers, same runtime-only resolution.

// ── Profile Drawer ────────────────────────────────
// v14 Batch5 A3 — KEEP as openModal: a quick single-field boot-time prompt
// (setTimeout-fired at login, app.js:128) opened over the base dashboard with
// no other surface on the stack — not detail/history content.
function _promptPhoneNumber() {
  openModal(`${emojiIcon('📞',16)} Add Your Phone Number`,
    `<p style="font-size:13px;color:var(--text-muted);margin-bottom:14px">Your phone number appears on your Digital ID and Calling Card so colleagues can reach you.</p>
     <div class="form-group">
       <label>Mobile Number</label>
       <input id="phone-prompt-input" type="tel" placeholder="e.g. 09171234567" style="font-size:16px"/>
     </div>`,
    `<button class="btn-primary" id="phone-prompt-save">Save</button>
     <button class="btn-secondary" onclick="closeModal()">Skip</button>`
  );
  document.getElementById('phone-prompt-save')?.addEventListener('click', async () => {
    const phone = (document.getElementById('phone-prompt-input')?.value || '').trim();
    if (!phone) return;
    await db.collection('users').doc(currentUser.uid).update({ phone });
    userProfile.phone = phone;
    window.userProfile = userProfile;
    closeModal();
    Notifs.success('📞 Phone number saved!');
  });
}

function openProfileDrawer() {
  const drawer=document.getElementById('profile-drawer');
  const overlay=document.getElementById('drawer-overlay');
  const body=document.getElementById('profile-body');
  const u=userProfile;
  const depts=(Array.isArray(u.departments)&&u.departments.length?u.departments:u.department?[u.department]:[]).join(', ')||'Unassigned';
  body.innerHTML=`
    <!-- ── Avatar hero ── -->
    <div class="profile-hero">
      <div id="profile-photo-wrap" class="profile-avatar-wrap">
        ${u.photoUrl
          ? `<img src="${escHtml(u.photoUrl)}" class="profile-avatar-img"/>`
          : `<span class="profile-avatar-initials">${(u.displayName||'?')[0].toUpperCase()}</span>`}
        <div class="profile-avatar-edit-badge"><i data-lucide="camera"></i></div>
      </div>
      <div class="profile-hero-name">${escHtml(u.displayName||'User')}</div>
      <div class="profile-hero-role">${escHtml(ROLES[u.role]?.label||u.role||'Employee')} · ${escHtml(depts)}</div>
      ${u.employeeId?`<div class="profile-hero-id">${escHtml(u.employeeId)}</div>`:''}
      <button class="btn-secondary btn-sm" style="margin-top:10px"
        onclick="closeProfileDrawer(); navigateTo('my-profile')">View My Profile →</button>
    </div>

    <!-- ── Edit name ── -->
    <div class="profile-section-label">DISPLAY NAME</div>
    <div class="profile-inset-card">
      <div class="profile-row-edit">
        <input id="profile-name" class="profile-inline-input" value="${escHtml(u.displayName||'')}" placeholder="Your name"/>
        <button class="btn-primary btn-sm" id="save-name-btn">Save</button>
      </div>
    </div>

    <!-- ── Info rows ── -->
    <div class="profile-section-label">ACCOUNT</div>
    <div class="profile-inset-card">
      <div class="profile-info-row"><span class="pir-label">Email</span><span class="pir-value">${escHtml(u.email||'—')}</span></div>
      <div class="profile-info-row"><span class="pir-label">Employee ID</span><span class="pir-value pir-mono">${escHtml(u.employeeId||'—')}</span></div>
      <div class="profile-info-row"><span class="pir-label">Role</span><span class="pir-value">${escHtml(ROLES[u.role]?.label||u.role||'—')}</span></div>
      <div class="profile-info-row no-border"><span class="pir-label">Department</span><span class="pir-value">${escHtml(depts)}</span></div>
    </div>

    <!-- ── Settings ── -->
    <div class="profile-section-label">SETTINGS</div>
    <div class="profile-inset-card">
      <div class="profile-info-row no-border" style="flex-direction:column;align-items:stretch;gap:10px">
        <span class="pir-label">Appearance</span>
        <div class="theme-picker" id="drawer-theme-picker">
          <button class="theme-card" data-theme="light" title="Light">
            <span class="theme-card-mock" style="background:#F7F8FA">
              <span class="theme-card-mock-card" style="background:#FFFFFF;border-color:rgba(16,24,40,0.10)"></span>
              <span class="theme-card-mock-dot" style="background:#0866FF"></span>
            </span>
            <span class="theme-card-label"><i data-lucide="sun"></i>Light</span>
          </button>
          <button class="theme-card" data-theme="dark" title="Dark">
            <span class="theme-card-mock" style="background:#0F1114">
              <span class="theme-card-mock-card" style="background:#1A1D21;border-color:rgba(255,255,255,0.09)"></span>
              <span class="theme-card-mock-dot" style="background:#4599FF"></span>
            </span>
            <span class="theme-card-label"><i data-lucide="moon"></i>Dark</span>
          </button>
          <button class="theme-card" data-theme="astral" title="Astral">
            <span class="theme-card-mock" style="background:#070710">
              <span class="theme-card-mock-card" style="background:rgba(255,255,255,0.08);border-color:rgba(255,255,255,0.16)"></span>
              <span class="theme-card-mock-dot" style="background:#9BA8FF"></span>
            </span>
            <span class="theme-card-label"><i data-lucide="sparkles"></i>Astral</span>
          </button>
          <button class="theme-card theme-card-auto" data-theme="auto" title="Match system">
            <span class="theme-card-mock theme-card-mock-auto">
              <span class="theme-card-mock-card"></span>
              <span class="theme-card-mock-dot"></span>
            </span>
            <span class="theme-card-label"><i data-lucide="monitor"></i>Auto</span>
          </button>
        </div>
      </div>
      ${u.phone
        ? `<div class="profile-info-row no-border"><span class="pir-label">Phone</span><span class="pir-value pir-phone">${escHtml(u.phone)}<button class="btn-secondary btn-sm" id="edit-phone-btn" style="margin-left:10px">Edit</button></span></div>`
        : `<div class="profile-info-row no-border">
            <div style="width:100%">
              <div class="pir-label" style="margin-bottom:8px">Phone Number</div>
              <div style="display:flex;gap:8px"><input id="profile-phone" type="tel" placeholder="09171234567" class="profile-inline-input"/><button class="btn-primary btn-sm" id="save-phone-btn">Save</button></div>
            </div>
           </div>`}
    </div>

    <!-- ── More / Shortcuts (moved out of the main nav to declutter) ── -->
    <div class="profile-section-label">MORE</div>
    <div class="profile-inset-card" style="padding:4px 8px">
      ${(() => {
        const isBsOnlyU = (typeof isBrilliantOnly==='function' && isBrilliantOnly());
        const isHolidaysAdmin = ['president','manager','secretary','finance'].includes(currentRole);
        const links = [
          { icon:'🌴', label:'Leave', page:'leave', hide: isBsOnlyU },
          { icon:'📅', label:'Attendance', page:'attendance', hide: isBsOnlyU },
          { icon:'🗓️', label:'Holidays Admin', page:'holidays', hide: !isHolidaysAdmin },
          { icon:'📖', label:'SOPs', page:'sops' },
          { icon:'❓', label:'Help & Guide', page:'help' },
        ].filter(l => !l.hide);
        return links.map(l=>`<button class="profile-shortcut-btn" data-page="${l.page}" style="display:flex;align-items:center;gap:12px;width:100%;background:none;border:none;border-bottom:1px solid var(--border);padding:13px 6px;cursor:pointer;color:var(--text);font-size:14px;text-align:left"><span style="font-size:18px;width:22px;text-align:center">${emojiIcon(l.icon,18)}</span>${l.label}</button>`).join('');
      })()}
    </div>

    <!-- ── Notification Settings ── -->
    <div class="profile-section-label">NOTIFICATIONS</div>
    <div class="profile-inset-card" id="notif-settings-card">
      ${(()=>{
        const ns = u.notifSettings || {};
        const toggle = (key, label, desc='') => `
          <div class="profile-info-row" style="align-items:flex-start;padding:12px 0">
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:600;color:var(--text)">${label}</div>
              ${desc?`<div style="font-size:11px;color:var(--text-muted);margin-top:2px">${desc}</div>`:''}
            </div>
            <label class="notif-toggle-wrap" style="flex-shrink:0;margin-left:12px">
              <input type="checkbox" class="notif-toggle" data-key="${key}" ${ns[key]!==false?'checked':''}>
              <span class="notif-toggle-slider"></span>
            </label>
          </div>`;
        return [
          toggle('push',         'Push Notifications',   'Browser / device alerts'),
          toggle('tasks',        'Task Updates',          'Assignments, status changes, approvals'),
          toggle('payroll',      'Payroll & Salary',      'Payslips, CA deductions, payroll alerts'),
          toggle('finance',      'Finance Alerts',        'Ledger, expense reports, request outcomes'),
          toggle('attendance',   'Attendance Reminders',  'Clock-in / clock-out reminders'),
          toggle('deadlines',    'Deadline Alerts',       'Upcoming and overdue task deadlines'),
          toggle('announcements','Announcements',         'Company-wide posts and news'),
        ].join('');
      })()}
    </div>

    <!-- ── Sign out ──
         resetSessionOverlays() FIRST: this button lives inside the drawer, and
         the drawer is itself an open Overlay entry (pushed below), so this is
         the one sign-out path that ALWAYS has a live overlay to tear down.
         Without it the drawer stays painted over the login screen. -->
    <div style="padding:0 0 calc(24px + env(safe-area-inset-bottom,0px))">
      <button class="btn-danger profile-signout-btn" onclick="window.resetSessionOverlays(); auth.signOut()">Sign Out</button>
    </div>
  `;
  const wasOpen = drawer.classList.contains('open');
  drawer.classList.remove('hidden');
  // Double rAF, not setTimeout(10) (v14.0.68). The class must land on a frame
  // AFTER the one that removed `.hidden`, or the browser coalesces both into a
  // single style recalc and the transform transition never starts (it has no
  // "from" value to interpolate out of). setTimeout(10) achieved that by
  // accident and paid up to a full extra frame for it — a 10ms timer fired
  // mid-frame waits until the NEXT paint anyway, so on a busy frame the drawer
  // visibly started late. Two rAFs are the precise expression of the same
  // intent: first callback = the frame the un-hide is committed on, second =
  // the earliest frame the transition can legally begin. Guarded because this
  // also has to survive a non-rendering host (rAF is absent/never-firing in a
  // backgrounded tab), where falling straight through to the class is correct —
  // the drawer simply appears already open, which is the right end state.
  // The typeof guard alone is NOT enough, and this was measured, not assumed:
  // in a tab that is not currently rendering, `requestAnimationFrame` is still a
  // function and still accepts the callback — it simply never invokes it until
  // the tab renders again. The old setTimeout(10) had no such failure mode. So
  // the rAF pair is the fast path and a timer is the floor: whichever runs
  // first wins, and classList.add is idempotent so the loser is a no-op. Without
  // the floor, a drawer opened as the app is being backgrounded (an incoming
  // call, a notification banner) comes back with the scrim up, the Overlay
  // entry pushed, and the drawer itself still off-screen — i.e. a tap-blocking
  // dead screen whose only exit is device Back.
  const _openDrawer = () => drawer.classList.add('open');
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(_openDrawer));
    setTimeout(_openDrawer, 60);
  } else {
    _openDrawer();
  }
  overlay.classList.remove('hidden'); overlay.classList.add('active');
  // v13 Phase 105 -- register with the Overlay history stack so device/browser
  // Back closes the drawer instead of leaving it open while the page behind it
  // navigates. openProfileDrawer() is also called to *re-render* the drawer
  // in place (save-phone-btn handlers above) while it's already open+pushed --
  // guard against double-pushing a second history entry in that case.
  if (window.Overlay && !wasOpen) window.Overlay.push('drawer', () => closeProfileDrawer());
  if (window.lucide) lucide.createIcons({ nodes: [drawer] });
  document.getElementById('profile-photo-wrap').addEventListener('click',()=>{
    const input=document.createElement('input'); input.type='file'; input.accept='image/*';
    // Expanded from a one-liner (2026-08-08): its catch discarded `err` and
    // toasted a bare "Upload failed", the twin of the bug in the mandatory gate
    // above. Same split — Storage and the users-doc write report separately, and
    // the real error code always reaches the console.
    input.onchange=async e=>{
      const file=e.target.files[0]; if(!file)return;
      console.info('[profile-photo] picked', { name:file.name, type:file.type||'(empty)', size:file.size });
      Notifs.info('Uploading…');
      let url;
      try {
        url = await Drive.uploadProfilePhoto(file, currentUser.uid);
      } catch(err) {
        console.error('[profile-photo] upload failed', (err && err.code) || '(no code)', err);
        Notifs.showToast(_uploadErrMsg(err), 'error');
        return;
      }
      try {
        await db.collection('users').doc(currentUser.uid).update({ photoUrl: url });
      } catch(err) {
        console.error('[profile-photo] saving photoUrl failed', (err && err.code) || '(no code)', err);
        Notifs.showToast(`Photo uploaded, but saving it failed — ${_uploadErrMsg(err)}`, 'error');
        return;
      }
      userProfile.photoUrl = url;
      applyUserUI();
      document.getElementById('profile-photo-wrap').innerHTML = `<img src="${escHtml(url)}" style="width:100%;height:100%;object-fit:cover"/>`;
      Notifs.success('Photo updated!');
    };
    input.click();
  });
  document.getElementById('save-name-btn').addEventListener('click',async()=>{const name=document.getElementById('profile-name').value.trim();if(!name)return;await db.collection('users').doc(currentUser.uid).update({displayName:name});userProfile.displayName=name;applyUserUI();Notifs.success('Name updated!');});

  // Theme picker
  const themePicker = document.getElementById('drawer-theme-picker');
  if (themePicker) {
    const updateActive = () => {
      const current = getTheme();
      themePicker.querySelectorAll('.theme-card').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === current);
      });
    };
    updateActive();
    // Buttons render as .theme-card (WS42 rename) — the old .theme-swatch
    // selector matched nothing, leaving the whole theme picker dead.
    themePicker.querySelectorAll('.theme-card').forEach(btn => {
      btn.addEventListener('click', () => { setTheme(btn.dataset.theme); updateActive(); });
    });
  }

  // Phone number
  const savePhoneBtn = document.getElementById('save-phone-btn');
  if (savePhoneBtn) {
    savePhoneBtn.addEventListener('click', async () => {
      const phone = (document.getElementById('profile-phone')?.value || '').trim();
      if (!phone) return;
      await db.collection('users').doc(currentUser.uid).update({ phone });
      userProfile.phone = phone;
      Notifs.success('Phone number saved!');
      openProfileDrawer(); // re-render drawer
    });
  }
  const editPhoneBtn = document.getElementById('edit-phone-btn');
  if (editPhoneBtn) {
    editPhoneBtn.addEventListener('click', () => {
      const wrap = editPhoneBtn.closest('div[style]');
      if (wrap) wrap.innerHTML = `<div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:6px">${emojiIcon('📞',13)} Phone Number</div><div style="display:flex;gap:8px"><input id="profile-phone" type="tel" value="${escHtml(userProfile.phone||'')}" style="flex:1;padding:9px 12px;border:1.5px solid var(--border);border-radius:8px"/><button class="btn-primary btn-sm" id="save-phone-btn2">Save</button></div>`;
      if (window.lucide) lucide.createIcons({ nodes: [wrap] });
      document.getElementById('save-phone-btn2')?.addEventListener('click', async () => {
        const phone = (document.getElementById('profile-phone')?.value || '').trim();
        if (!phone) return;
        await db.collection('users').doc(currentUser.uid).update({ phone });
        userProfile.phone = phone;
        Notifs.success('Phone number saved!');
        openProfileDrawer();
      });
    });
  }

  // Notification setting toggles
  document.querySelectorAll('.notif-toggle').forEach(chk => {
    chk.addEventListener('change', async () => {
      const key = chk.dataset.key;
      const val = chk.checked;
      const update = {};
      update[`notifSettings.${key}`] = val;
      await db.collection('users').doc(currentUser.uid).update(update);
      if (!userProfile.notifSettings) userProfile.notifSettings = {};
      userProfile.notifSettings[key] = val;
      window.userProfile = userProfile;
    });
  });

  document.getElementById('profile-close').onclick=requestCloseProfileDrawer;
  overlay.addEventListener('click',requestCloseProfileDrawer);
  drawer.querySelectorAll('.profile-shortcut-btn').forEach(b => b.onclick = () => { requestCloseProfileDrawer(); navigateTo(b.dataset.page); });
}

function closeProfileDrawer() {
  const drawer=document.getElementById('profile-drawer');
  const overlay=document.getElementById('drawer-overlay');
  if (!drawer || !drawer.classList.contains('open')) return;
  drawer.classList.remove('open');
  overlay.classList.remove('active'); overlay.classList.add('hidden');
  setTimeout(()=>drawer.classList.add('hidden'),300);
}
window.closeProfileDrawer = closeProfileDrawer;
// Close path used by the X button / scrim / shortcut links -- routes through
// Overlay when the drawer owns the top of the stack so Back-consuming stays
// in sync; falls back to a direct close if it's stale/unpushed.
function requestCloseProfileDrawer() {
  if (window.Overlay && window.Overlay._stack.length &&
      window.Overlay._stack[window.Overlay._stack.length - 1].kind === 'drawer') {
    window.Overlay.dismissTop();
  } else {
    closeProfileDrawer();
  }
}
window.requestCloseProfileDrawer = requestCloseProfileDrawer;

// ── Focus trap / focus-return helpers (v13 Phase 125/144 — modal & page-panel a11y) ──
// One implementation shared by openModal/openPage: capture the trigger on open,
// move focus inside the overlay, trap Tab/Shift+Tab within it, and restore focus
// to the trigger on every teardown path (X button, backdrop, Escape, device Back,
// Overlay.clearAll()) since all of those tear down via the Overlay.push() callback.
const FOCUSABLE_SEL = 'a[href],button:not([disabled]),textarea:not([disabled]),' +
  'input:not([disabled]):not([type="hidden"]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
function _focusableEls(container){
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SEL))
    .filter(el => el.offsetParent !== null || el === document.activeElement);
}
function _focusTrapAttach(container){
  if (!container) return;
  _focusTrapDetach(container); // guard: never stack two listeners on the same container
  const handler = (e) => {
    if (e.key !== 'Tab') return;
    const items = _focusableEls(container);
    if (!items.length){ e.preventDefault(); container.focus(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
  };
  container._focusTrapHandler = handler;
  container.addEventListener('keydown', handler);
}
function _focusTrapDetach(container){
  if (container && container._focusTrapHandler){
    container.removeEventListener('keydown', container._focusTrapHandler);
    container._focusTrapHandler = null;
  }
}
// Initial focus for a freshly opened window: the first focusable descendant.
// For BOTH window types that is the exit control by construction, and it is
// deliberate rather than accidental — openPage's `.page-panel-back` is the
// first child of `.page-panel-head`, and (as of the 2026-08 exit-control move)
// #modal-close is the first child of `.modal-header`. Verified unchanged by
// that move: #modal-close was already items[0] beforehand, since the only
// element ahead of it in the header was the non-focusable <h3 id="modal-title">
// — so relocating it within the same header changes nothing here. Focusing the
// way OUT rather than the first form field is the wanted behaviour on the phone
// shell: it announces the window and its escape route to VoiceOver/switch
// control without summoning the keyboard, which would immediately shrink --vvh
// on a window the user has not even read yet. Callers that want a field focused
// do it themselves after openModal/openPage returns.
function _focusEnter(container){
  if (!container) return;
  const items = _focusableEls(container);
  if (items.length) items[0].focus();
  else { if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex','-1'); container.focus(); }
}
// Restore focus to whatever opened the window. Deliberately a STAGED attempt —
// one synchronous try, then up to two deferred retries — and the staging is
// load-bearing on the phone shell:
//
//   Overlay._popOne() runs `teardown()` and only THEN `_sync()` (js/config.js).
//   So at the instant a teardown calls us, body.page-open is STILL applied and
//   `.main-content` still computes visibility:hidden (css/styles.css, the
//   `body.page-open #topbar, … .main-content { visibility: hidden }` rule of
//   the mobile window model). Blink and WebKit both refuse focus to anything
//   that is not visible, so the bare `trigger.focus()` that used to be the
//   whole of this function was a SILENT no-op for every trigger living in the
//   shell: on iPhone, closing a page dropped focus to <body> and the next Tab
//   restarted from the top of the document — a keyboard/switch-control user
//   lost their place completely. Dropping `inert` first (which _syncMainInert
//   already does, right above both call sites) does not help; visibility is
//   the blocker, not inertness. The same applies to a page closing over a page
//   underneath: the panel below is still .page-under/visibility:hidden while
//   the teardown runs and only gets revealed a few lines later.
//
// Stage 1 is synchronous and unconditional, so DESKTOP — where page-open never
// applies — behaves exactly as before: the first try lands, nothing is ever
// scheduled, no frame of delay is introduced anywhere.
// Stage 2 is a MICROTASK, which is the earliest moment after the synchronous
// _sync() (both _popOne and clearAll call teardown() then _sync() in the same
// task, so no repaint has to happen first) and, being pre-rAF, it also lands
// before any newly-opened panel's rAF _focusEnter — so if a teardown navigates
// somewhere new, that new surface still wins the focus.
// Stage 3 is one rAF, belt-and-braces for a path that somehow reaches _sync()
// asynchronously. Both retries are skipped the moment an earlier one worked,
// so the whole thing self-limits to at most three focus() calls and normally
// costs exactly one.
function _focusReturn(trigger){
  // No trigger to return to. `document.activeElement` is <body> whenever
  // nothing was focused when the window opened, and focusing <body>/<html> is
  // both a no-op and indistinguishable from "focus was lost" — treat those as
  // "no trigger" rather than retrying against them forever. Non-elements and
  // anything without .focus() (null/undefined included) bail here too.
  if (!trigger || typeof trigger.focus !== 'function') return;
  if (trigger === document.body || trigger === document.documentElement) return;

  // Whatever holds focus right now — normally a control INSIDE the window being
  // torn down, since the focus trap kept it there and the panel is still in the
  // DOM (page panels are removed 300ms later; #modal-overlay is static and only
  // hidden). The retries compare against this snapshot instead of against
  // <body>: "focus is still sitting where it was" means nobody else claimed it,
  // while "focus has moved somewhere NEW" (a page opened by this same teardown,
  // an autofocused field, a click elsewhere) means it is not ours to take back.
  const at0 = document.activeElement;

  // Returns true when there is nothing left to do — restored, given up on, or
  // deliberately yielded — and false only when the trigger is still a valid
  // target that simply is not focusable yet.
  const tryFocus = (isRetry) => {
    if (!trigger.isConnected) return true;            // re-rendered away mid-teardown — stop
    const active = document.activeElement;
    if (active === trigger) return true;              // already restored; never focus() twice
    if (isRetry && active && active !== at0 &&
        active !== document.body && active !== document.documentElement) {
      return true;                                    // something else legitimately took focus
    }
    try { trigger.focus(); } catch(_){ return true; }
    // focus() forces the pending style recalc itself, so this read is the
    // authoritative "did it actually take?" — false means still not focusable
    // (shell hidden, or a permanently unfocusable trigger, which the bounded
    // retry count covers).
    return document.activeElement === trigger;
  };

  if (tryFocus(false)) return;
  const stage3 = () => { tryFocus(true); };
  const stage2 = () => { if (!tryFocus(true)) requestAnimationFrame(stage3); };
  if (typeof queueMicrotask === 'function') queueMicrotask(stage2);
  else Promise.resolve().then(stage2);               // older WebKit
}

// ── Modal / Page panel (v12 WS10/WS11 — Overlay-registered, device Back closes) ──
// opts.size: 'wide' (~920px) or 'full' (up to 1200px / 94dvh) for content-heavy
// popups so they don't render as a cramped small dialog. Default stays compact.
// Modal/page titles render as plain TEXT (they can embed user data — never
// innerHTML them), but ~44 call sites prefix the title with emojiIcon()/
// lucideIconHtml() output, which is HTML and used to show up on screen as
// literal "<i data-lucide=...>" code. Extract that icon markup, render the
// remainder as text, and prepend a real icon element instead.
function _setPanelTitle(el, title){
  title = String(title ?? '');
  let iconName = null;
  title = title.replace(/<i\s+data-lucide="([a-z0-9-]+)"[^>]*>\s*<\/i>/gi, (_, n) => { iconName = iconName || n; return ' '; });
  title = title.replace(/<span class="emoji-icon">([^<]*)<\/span>/gi, '$1');
  el.textContent = title.replace(/\s+/g, ' ').trim();
  if (iconName) {
    const i = document.createElement('i');
    i.setAttribute('data-lucide', iconName);
    i.style.cssText = 'width:18px;height:18px;vertical-align:-3px;margin-right:6px';
    el.prepend(i);
    if (el.isConnected && window.lucide) lucide.createIcons({ nodes: [el] });
    // (detached panels get icons from the caller's later createIcons() pass)
  }
}
window.openModal=function(title,bodyHTML,footerHTML='',opts){
  opts = opts || {};
  const _trigger = document.activeElement;
  if (title !== 'Keyboard shortcuts') window._cheatSheetOpen = false;
  _setPanelTitle(document.getElementById('modal-title'), title);
  const modalBody=document.getElementById('modal-body');
  modalBody.innerHTML=bodyHTML;
  const footer=document.getElementById('modal-footer');
  footer.innerHTML=footerHTML;
  footer.classList.toggle('hidden',!footerHTML);
  // Render any <i data-lucide> the caller put in the body/footer — many call
  // sites relied on this and their icons showed as blank gaps (openPage
  // already does a createIcons pass; openModal never did).
  //
  // The HEADER is in this pass too, and it is not cosmetic there: as of the
  // 2026-08 exit-control change #modal-close is the window's ONLY visible way
  // out and its glyph is a STATIC <i data-lucide="arrow-left"> in index.html,
  // not markup this function writes. Static icons are otherwise rendered by the
  // single document-wide lucide.createIcons() in the post-login init — which is
  // the wrong lifetime to depend on for an exit control: it has already run
  // long before most modals open (so a re-entrant modal is fine), but a modal
  // opened on a path that has NOT reached it yet (the boot-time "Add Your Phone
  // Number" prompt, or Lucide's own deferred <script> still in flight when the
  // pass fires) would show an empty 44x44 button and no way out but Escape or
  // device Back — neither of which exists on an iPhone in standalone PWA mode.
  // Doing it here makes the arrow's rendering a property of opening the modal.
  // Idempotent and effectively free after the first pass: createIcons REPLACES
  // the <i> with an <svg> and drops the data-lucide attribute, so on every
  // later open the header simply has nothing left to match. The listener is
  // bound to the #modal-close BUTTON, never to the glyph, so the swap cannot
  // detach it. Guarded with window.lucide? for the same reason as everywhere
  // else — Lucide is a deferred CDN script and may legitimately be absent.
  const modalHead = document.querySelector('#modal-box .modal-header');
  if (window.lucide) lucide.createIcons({ nodes: [modalBody, footer, modalHead].filter(Boolean) });
  const box=document.getElementById('modal-box');
  if(box){ box.classList.remove('modal-wide','modal-full');
    if(opts.size==='wide') box.classList.add('modal-wide');
    else if(opts.size==='full') box.classList.add('modal-full');
    box.setAttribute('role','dialog'); box.setAttribute('aria-modal','true');
    box.setAttribute('aria-labelledby','modal-title'); }
  const ov = document.getElementById('modal-overlay');
  ov.classList.remove('hidden');
  ov.classList.add('active');
  _focusTrapAttach(box);
  requestAnimationFrame(() => _focusEnter(box));
  // Reset _cheatSheetOpen in the teardown itself (not just closeModal) so it clears
  // on EVERY dismissal path — Escape, backdrop click, and Overlay.clearAll() all
  // tear a modal down via this callback without necessarily going through closeModal().
  const teardown = () => {
    ov.classList.add('hidden'); ov.classList.remove('active'); window._cheatSheetOpen = false;
    _focusTrapDetach(box);
    // BEFORE _focusReturn, always: the trigger usually lives inside
    // #main-content, and focus() is a no-op on a descendant of an inert
    // subtree. Overlay has already popped this entry by the time a teardown
    // runs, so the predicate here reads the post-close truth.
    _syncMainInert();
    _focusReturn(_trigger);
  };
  // v14 Batch1 1b — modal-over-modal: swap content in place instead of pushing
  // a second history entry, so one Back always closes the (top) modal. The
  // single static #modal-overlay DOM is reused either way; only the Overlay
  // bookkeeping differs. 1c gives the modal its stacking-order z here too, so
  // a modal opened from a pushed page (openPage) renders above it.
  if (window.Overlay.topKind() === 'modal') {
    window.Overlay.replaceTop('modal', teardown, ov);
  } else {
    window.Overlay.push('modal', teardown, ov);
  }
  _syncMainInert();   // 'modal' is a cover kind — see _syncMainInert
};
// ── v14 Batch1 1a — true page stack ─────────────────────────────────────────
// _pageStack holds every currently-open page panel, bottom to top. Opening a
// new page over an existing one hides the old one (page-under: visibility
// hidden, stays in the DOM — scroll position/form state preserved) instead of
// destroying it, and pushes ONE new Overlay entry. Back therefore pops pages
// one at a time, Apple push/pop style, instead of destroying+recreating.
//
// `.page-under` is a REAL CSS class (css/styles.css) and owns the whole hide:
// a visibility:hidden floor at every width (unchanged, all engines), plus an
// additive content-visibility:hidden on the phone (<=768px, screen only,
// #chat-thread-panel excluded) so a buried window's subtree stops being laid
// out at all — one window rendered at a time. The inline el.style.visibility
// stopgap this code used to carry is gone: an inline declaration outranks the
// class, can only ever reproduce the weaker floor, and needs its own reset on
// reveal. Do not re-add it.
window._pageStack = window._pageStack || [];
let _pageSeq = 0;

// ── Buried-window scroll memo (2026-08) ─────────────────────────────────────
// Every scroll offset inside a panel is snapshotted before that panel is
// buried under a new one, and re-applied when it is revealed again. See the
// call sites in openPage (burial) and its teardown (reveal) for WHY the memo
// exists at all; this block only explains WHICH nodes it covers and WHY the
// covering query looks like this.
//
// A panel is NOT one scroller. The live counter-example is the task window:
//   • `.page-panel-body` — the panel's own scroll region (js/screens/tasks.js
//     rewrites its inline style to overflow-y:auto for this panel),
//   • `#task-info-scroll` — an inline-styled overflow-y:auto region capped at
//     max-height:42% (js/screens/tasks.js),
//   • `#msbody-<id>` (.messenger-body) — the comment list, capped at
//     max-height:380px (css/styles.css; the max-height:none escape hatch keys
//     off #task-fullscreen-panel / #chat-thread-panel and NOTHING is given the
//     id task-fullscreen-panel any more, so the cap is live), pinned to the
//     newest message exactly once at render time (js/departments.js) and never
//     re-pinned afterwards.
// Tap Edit from a task window and the task panel is buried; come Back and, if
// the engine did not retain the offsets, the user lands on the OLDEST comment
// with nothing in the app that would ever scroll it back down. The previous
// version of this memo remembered `.page-panel-body` alone, so it fixed the
// one scroller that was already fine and missed the two that hurt.
//
// scrollLeft matters as much as scrollTop: `.subtab-bar` / `.chip-tabs` hold
// the ACTIVE chip scrolled into view, and `.table-wrap` / `.table-scroll` hold
// a ledger's horizontal position. Both were ignored entirely before.
//
// WHY a targeted selector and not querySelectorAll('*') — measured on real
// openPage panels in this app, not assumed (Chrome 140 / M-series, viewport
// 500x635 so the <=768px content-visibility rule is live; per-call mean of 150
// iterations). Panel = a .page-panel holding a .messenger-body of N messages:
//     nodes in panel     '*' walk      this selector
//          1,011          0.48 ms        0.18 ms
//          5,011          1.68 ms        0.62 ms
//         15,011          4.59 ms        1.85 ms
// (a realistic task window — 60 info rows, 30 chips, a 20x24 table and 300
// comments — is only 907 nodes and costs 0.23 ms here.) Both forms are linear
// in panel size, and almost all of the '*' cost is the scrollTop/scrollLeft
// getters rather than the query (a bare querySelectorAll('*') is ~0.05 ms per
// 3,000 nodes) — which is exactly the work a ledger panel's thousands of <td>s
// can never repay, since none of them is ever a scroller. ~2.5x is not a
// dramatic win on today's panels; it is taken because the '*' form is
// UNBOUNDED in DOM size on a path that runs on EVERY window open, and on a
// phone (2-3x slower again) the big-panel end of that table is a visible hitch.
//
// The usual price of a targeted selector is a list that silently rots — which
// is the very failure being fixed here, so it is not left to vigilance:
// _memoScrollLint below re-runs the '*' walk on localhost/?dev only and shouts
// if it finds a scroller this selector missed. Prod pays nothing for it. Same
// dev-only-lint shape as devCheckStacking further down.
//
// COVERAGE is exhaustive, not a guess. Two — and only two — things make an
// element scrollable in this app:
//   1. a CSS rule declaring overflow{,-x,-y}:auto|scroll. css/styles.css is the
//      only stylesheet that has any (css/tokens.css and index.html's inline
//      <style> blocks have none, and no JS file injects a <style> rule with
//      one), and the class list below is the complete set of its selectors,
//      derived mechanically. Regenerate after a stylesheet change with:
//        python3 - <<'EOF'
//        import re
//        css = re.sub(r'/\*.*?\*/', '', open('css/styles.css').read(), flags=re.S)
//        print(sorted({s.strip() for m in re.finditer(r'([^{}]+)\{([^{}]*)\}', css)
//              if re.search(r'overflow(-x|-y)?\s*:\s*(auto|scroll)', m.group(2))
//              for s in m.group(1).split(',') if s.strip()}))
//        EOF
//   2. an inline overflow declaration written by JS — 14 of them across js/,
//      including the two task-window scrollers above. Those are caught
//      structurally by [style*="overflow"] rather than by name, so a new
//      inline scroller needs no edit here (assigning el.style.overflowY also
//      rewrites the style attribute, so the CSSOM form matches too).
// A few of the class selectors (.sidebar-nav, .drawer-body, .modal-body,
// .notif-list, #tn-tabs, .top-nav-strip) live outside page panels and will
// never match inside one. They are kept anyway: an unmatched selector costs
// essentially nothing, and pruning them is how the list starts rotting.
//
// KNOWN LIMIT: a cross-document scroller — the quote-builder <iframe> hosted
// inside a panel — is not reachable from here and is not covered.
const _PANEL_SCROLLER_SEL = [
  '[style*="overflow"]',
  '#tn-tabs', '.chat-about-members', '.chip-tabs', '.comment-list',
  '.drawer-body', '.messenger-body', '.modal-body', '.ms-input',
  '.ms-mention-dd', '.ms-pinned-list', '.notif-list', '.page-panel-body',
  '.sidebar-nav', '.subtab-bar', '.table-scroll', '.table-wrap',
  '.top-nav-strip'
].join(',');

// Dev-only guard on the selector list above. Runs the querySelectorAll('*')
// walk the memo deliberately does NOT pay for in production and reports any
// element that is scrolled somewhere but was not matched — i.e. a scroller
// introduced without extending _PANEL_SCROLLER_SEL. Cheap to ignore (localhost
// or ?dev only), and it is what lets the selector be a list at all. Each
// offending element is reported once via a WeakSet so a re-render cannot spam
// the console; same contract as _zLintFlagged / devCheckStacking below.
let _memoLintOn = null;
const _memoLintFlagged = new WeakSet();
function _memoScrollLint(panel, memo) {
  if (_memoLintOn === null) {
    try {
      _memoLintOn = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ||
        new URLSearchParams(location.search).has('dev');
    } catch(_) { _memoLintOn = false; }
  }
  if (!_memoLintOn) return;
  try {
    const seen = new Set();
    for (let i = 0; i < memo.length; i++) seen.add(memo[i][0]);
    const all = panel.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (!(el.scrollTop || el.scrollLeft) || seen.has(el) || _memoLintFlagged.has(el)) continue;
      _memoLintFlagged.add(el);
      console.error('[scroll-memo] scroller missed by _PANEL_SCROLLER_SEL — ' +
        'its offset will not survive being buried. Add its selector:', el);
    }
  } catch(_){}
}

// Snapshot every scroller inside `panel` that is actually scrolled somewhere.
// Elements sitting at 0/0 are dropped: there is nothing to restore, and not
// keeping a reference to them is what stops the memo from pinning a panel's
// worth of detached DOM alive across a re-render.
function _memoPanelScroll(panel) {
  const memo = [];
  try {
    const nodes = panel.querySelectorAll(_PANEL_SCROLLER_SEL);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i], top = el.scrollTop, left = el.scrollLeft;
      if (top || left) memo.push([el, top, left]);
    }
  } catch(_){}
  _memoScrollLint(panel, memo);
  return memo;
}

// Re-apply a snapshot. Defensive on every axis because a lot can have happened
// to the subtree while it was buried — a live Firestore listener can re-render
// a comment list, an edit can replace a whole section — so a memoised node may
// be detached, re-parented out of this panel, or no longer overflow at all.
// A replaced node is deliberately left alone: its fresh render does its own
// positioning (js/departments.js pins a newly rendered comment list to the
// newest message), and forcing a stale offset onto it would fight that.
function _restorePanelScroll(panel, memo) {
  if (!memo || !memo.length) return;
  for (let i = 0; i < memo.length; i++) {
    try {
      const el = memo[i][0], top = memo[i][1], left = memo[i][2];
      if (!el || !el.isConnected || !panel.contains(el)) continue;
      if (top  && el.scrollHeight > el.clientHeight) el.scrollTop  = top;
      if (left && el.scrollWidth  > el.clientWidth)  el.scrollLeft = left;
    } catch(_){}
  }
}

// ── Mobile window model (2026-08) — base-route inert sync ───────────────────
// body.page-open (which stops the shell chrome and .main-content painting) and
// the body scroll lock are BOTH owned centrally by Overlay._sync (js/config.js)
// — app.js must never toggle either, or _sync's _coverOn/_lockHeld bookkeeping
// desynchronises from the DOM. The one piece of that occlusion _sync cannot
// own is the `inert` attribute: it is an app.js-side DOM detail, so it is
// applied here, from the SAME predicate _sync uses for the class (phone shell
// AND some entry whose kind is in _COVER_KINDS) so the two can never disagree.
//
// WHY inert at all: visibility:hidden already drops the base route out of the
// tab order in every current engine, but it does NOT stop programmatic focus,
// and the app focuses things behind windows routinely (buildNav, render*
// functions writing #page-content, the _focusReturn on panel close). An inert
// #main-content makes "the window has focus" true by construction, which is
// what stops iOS scrolling the locked document toward a hidden input.
//
// Called from exactly the four transitions that can flip the predicate:
// openPage push / openPage teardown / openModal push / openModal teardown.
// Those are the only sites in the whole app that push a 'page' or 'modal'
// entry (verified: js/chat.js pushes 'lightbox', js/notifications.js
// 'push-prompt', app.js's own 'sidebar' / 'drawer' / 'qb-fullscreen' — none of
// them are cover kinds), plus resetSessionOverlays and the breakpoint crossing
// below. Every teardown runs AFTER Overlay has already popped its entry
// (_popOne pops, then calls teardown; clearAll likewise), so reading _stack
// inside a teardown reads the post-close truth — no off-by-one.
function _syncMainInert() {
  const O = window.Overlay;
  const phone = !!(window.isPhoneShell && window.isPhoneShell());
  // Read Overlay._COVER_KINDS — never a local copy of the set. It is a LIVE
  // GETTER (js/config.js): ['page','modal'] at ≤639px, ['page'] above, because
  // a modal is a full-cover opaque page only below 640px and is still a
  // ≤768px bottom sheet over a translucent scrim in the 640-768 band. Reading
  // the getter is what makes it impossible for `inert` and body.page-open to
  // disagree. The fallback is EMPTY, not a hardcoded duplicate of the set: if
  // Overlay is somehow missing, `want` is false either way, and an inlined copy
  // here is exactly the drift this line exists to prevent.
  const cover = (O && O._COVER_KINDS) || [];
  const want = !!(phone && O && O._stack.some(e => cover.indexOf(e.kind) !== -1));
  const mc = document.getElementById('main-content');
  // Feature-detected (iOS 15.5+ / Safari 15.5+); on anything older the
  // visibility:hidden half of the occlusion still stands on its own.
  if (mc && 'inert' in HTMLElement.prototype) mc.inert = want;
}
// Crossing a breakpoint with a window open (iPad rotating, a desktop window
// dragged narrow) changes the answer — mirror the reconcile config.js wires for
// Overlay._sync, on BOTH of its queries, so the two predicates always flip on
// the same events:
//   768px — the phone tier itself (isPhoneShell); nothing above it stays inert.
//   639px — whether 'modal' counts as a cover kind at all. A tablet rotating
//           600px → 700px crosses 639 WITHOUT crossing 768, so a 768-only
//           listener would leave #main-content inert behind a 640-768px bottom
//           sheet that no longer covers it (visible, dimmed, and unclickable)
//           — or, in the other direction, non-inert behind a full-cover modal.
(function () {
  try {
    ['(max-width: 768px)', '(max-width: 639px)'].forEach(function (q) {
      const mq = window.matchMedia(q);
      if (mq.addEventListener) mq.addEventListener('change', _syncMainInert);
      else if (mq.addListener) mq.addListener(_syncMainInert);    // older WebKit
    });
  } catch (_) {}
})();
// Full-screen routed panel — SAME signature as openModal. Forms swap openModal→openPage.
// New (all optional, backward-compatible) opts:
//   headerRightHTML — string rendered right of the title (caller wires listeners
//     on the RETURNED element); replace='' (default) → the header keeps its old
//     40px spacer so existing callers render identically.
//   onClose — called at teardown start, before DOM/focus teardown, for callers
//     that own listeners/timers scoped to the page's lifetime.
//   replace — swap the CURRENT top page in place (same history depth) instead
//     of pushing a new one; used by multi-step flows. No-op (falls back to a
//     normal push) if there is no page currently on top.
// Returns the panel element (previously returned undefined).
window.openPage = function(title, bodyHTML, footerHTML='', opts){
  opts = opts || {};
  const _trigger = document.activeElement;
  const stack = window._pageStack;
  // The topKind() half is NOT redundant with stack.length (recon §4.3(2)):
  // stack.length interrogates window._pageStack, but the replace is executed
  // against Overlay._stack by replaceTop() below — two different stacks. With
  // only the _pageStack test, a replace fired while a NON-page entry sits on
  // top of the Overlay stack overwrites that entry's kind/teardown, and the
  // discarded teardown is the only thing that would ever have removed it. The
  // live case: chat gates its conversation switch on _pageStack alone
  // (js/chat.js, the `alreadyOpen` test in openConversation), blind to a
  // 'lightbox' pushed above it (js/chat.js, Overlay.push('lightbox', …) in the
  // image viewer), so a deep-linked conversation switch with an image open
  // strands that lightbox — a fixed inset:0 element, above everything, forever.
  // Falling back to a normal push (one extra history entry, the documented
  // no-op fallback) is strictly better than orphaning a surface. Mirrors the guard openModal
  // has always had at its own replaceTop (topKind() === 'modal').
  //
  // KNOWN ISSUE (accepted trade, not a regression — 2026-08 window-model review)
  // The fallback push keeps the panel it was asked to replace alive underneath,
  // as .page-under. Same live case as above: chat thread open → tap an image
  // ('lightbox' pushed) → tap a notification for a DIFFERENT conversation.
  // Because the top entry is the lightbox, this pushes a second thread panel
  // instead of replacing the first, so Back #1 reveals the previous
  // conversation's DEAD panel (its Firestore subscriptions were torn down by
  // the switch and its composer silently no-ops), Back #2 closes the lightbox,
  // Back #3 finally leaves. Three presses with a dead thread shown in between.
  //
  // Deliberately NOT "fixed" here, because every candidate fix is worse:
  //   • Popping the lightbox first (Overlay._popOne / splicing Overlay._stack)
  //     runs its teardown but consumes NO history entry — _stack and the
  //     history depth desync, and the orphaned entry costs the user the same
  //     third Back press (popstate maps a stale t:'overlay' entry back to its
  //     base page). It also reaches into another module's internals from here.
  //   • Letting the replace through cross-kind is what Overlay.replaceTop's
  //     orphan-teardown branch already handles (js/config.js) — but this
  //     function has by then already destroyed the old page panel, so the old
  //     page's Overlay entry survives with a teardown pointing at a removed
  //     node: still three Backs, plus a stray _onClose fire on the second.
  //   • The only clean fix is dismissing the lightbox through history
  //     (dismissTop → popstate), which is ASYNC — openPage would have to become
  //     async or re-enter itself from a popstate handler.
  // The real fix belongs in the caller: js/chat.js decides `replace:` purely
  // from window._pageStack's top id (js/chat.js, `const alreadyOpen = …
  // 'chat-thread-panel'`) and should dismiss its own lightbox before switching
  // threads. Tracked as a chat.js follow-up, deliberately not done from here.
  const doReplace = opts.replace === true && stack.length > 0 &&
                    window.Overlay.topKind() === 'page';

  let prevTop = null;
  if (doReplace) {
    // Tear down the CURRENT top panel's DOM directly — NOT via history.back()
    // (that would consume a history entry; replace keeps depth unchanged).
    prevTop = stack.pop() || null;
    if (prevTop) {
      try { if (typeof prevTop._onClose === 'function') prevTop._onClose(); } catch(_){}
      _focusTrapDetach(prevTop);
      if (prevTop.isConnected) prevTop.remove();
    }
  } else {
    prevTop = stack[stack.length - 1] || null;
  }

  const seq = ++_pageSeq;
  const titleId = 'page-panel-title-' + seq;
  const p = document.createElement('div');
  p.id = 'page-panel-' + seq; p.className = 'page-panel overlay-active';
  p.setAttribute('role','dialog'); p.setAttribute('aria-modal','true');
  p.setAttribute('aria-labelledby', titleId);
  const headerRight = opts.headerRightHTML || '';
  p.innerHTML = `
    <div class="page-panel-head">
      <button class="page-panel-back" aria-label="Back"><i data-lucide="arrow-left"></i></button>
      <h3 class="page-panel-title" id="${titleId}"></h3>
      <div class="page-panel-head-right" style="min-width:40px;display:flex;align-items:center;justify-content:flex-end;gap:8px">${headerRight}</div>
    </div>
    <div class="page-panel-body"></div>
    <div class="page-panel-foot"></div>`;
  _setPanelTitle(p.querySelector('.page-panel-title'), title);
  p.querySelector('.page-panel-body').innerHTML = bodyHTML;
  const foot = p.querySelector('.page-panel-foot');
  foot.innerHTML = footerHTML; foot.classList.toggle('hidden', !footerHTML);
  p._onClose = (typeof opts.onClose === 'function') ? opts.onClose : null;

  // Hide (not destroy) the page we're stacking over — skipped on `replace`,
  // since that path already tore the old top down above.
  if (!doReplace && prevTop && prevTop.isConnected) {
    // Scroll-offset memo, taken BEFORE the panel is buried. On the phone
    // `.page-under` now carries content-visibility:hidden (css/styles.css),
    // which skips the whole subtree's layout. The spec says a UA "should
    // retain" layout state across that, but that is a SHOULD, and Blink is not
    // WebKit. Measured 2026-08 on a real task panel buried by a real Edit push,
    // computed content-visibility confirmed `hidden`: Chrome 140 retained all
    // five offsets exactly (400 / 250 / 11052 vertical, 300 / 700 horizontal),
    // and a standalone replica held them through ~1s of buried time with forced
    // relayout churn in between. That settles Blink and says nothing about iOS
    // WebKit, which is the target. The memo makes the question moot in both
    // directions, so it stays until someone measures WebKit itself — and it is
    // NOT dead weight either way, since it is also what survives a re-layout
    // that legitimately clamps an offset. Restored in the teardown below.
    //
    // Snapshotting EVERY scroller in the panel, not just `.page-panel-body`:
    // panels routinely nest independent scroll regions (a task window has
    // three) and two of them scroll horizontally. See _PANEL_SCROLLER_SEL
    // above for the covered set, its cost, and why it is a targeted query.
    prevTop._scrollMemo = _memoPanelScroll(prevTop);
    prevTop.classList.add('page-under');
    // No inline `style.visibility` here any more. `.page-under` is a real CSS
    // rule (css/styles.css) and on the phone it layers content-visibility:
    // hidden on top of the visibility floor, so the buried window's subtree
    // stops being LAID OUT, not merely painted. An inline declaration can only
    // reproduce the floor, would outrank anything the class ever adds, and
    // needs a matching inline reset on reveal. Do not re-add it.
  }
  stack.push(p);

  document.body.appendChild(p);
  p.querySelector('.page-panel-back').addEventListener('click', () => window.Overlay.dismissTop());
  // SCOPED to this panel (v14.0.68). This used to be a document-wide sweep, and
  // it ran on the frame immediately before the entrance — createIcons() walks
  // every `[data-lucide]` in the document and replaces each with an <svg>, so on
  // a page that already has a few hundred hydrated icons it was ~25-40ms of
  // forced restyle landing exactly where the window is supposed to appear.
  // Scoping it costs nothing in coverage: every icon this function is
  // responsible for lives inside `p` — the back arrow written just above, the
  // caller's bodyHTML, footerHTML, opts.headerRightHTML, and the title glyph
  // that _setPanelTitle() prepends but deliberately leaves unhydrated because
  // the panel was still detached when it ran (see the comment there). Icons
  // OUTSIDE the panel were never this call's job; they are hydrated by their
  // own scoped passes (openModal, buildNav, each render*), and anything that
  // was silently free-riding on this sweep was already a latent bug on any path
  // that doesn't open a window.
  window.lucide?.createIcons({ nodes: [p] });
  // Force a style flush so the entrance transition actually has a before-change
  // style to interpolate FROM. `.page-panel .page-panel-body` starts at
  // opacity:0 and goes to 1 under `.open` (styles.css) — but rAF callbacks run
  // BEFORE the frame's style pass, so without a flush here the element's very
  // first computed opacity is already 1 and no transition is ever created.
  // Measured: with no flush the fade never ran on a stacked window or on ANY
  // desktop window; it only appeared to work because ScrollLock.acquire()
  // happens to read window.scrollY — and that only runs for the FIRST window
  // (it early-returns once the refcount is held). Depending on that was a
  // silent coupling to an unrelated subsystem: if ScrollLock ever stopped
  // reading scrollY, every window entrance would go dead with no other symptom.
  // getComputedStyle().opacity is the explicit, self-documenting flush.
  void getComputedStyle(p.querySelector('.page-panel-body')).opacity;
  requestAnimationFrame(() => { p.classList.add('open'); _focusEnter(p); });
  // The 2026-08-07 panel-geometry readout that lived here is REMOVED: it did
  // its job. It established, against eight failed fixes, that the panel/body/
  // composer were always flush and the band was 59 CSS px of screen BELOW the
  // layout viewport plus a 34px phantom safe-area inset. Both are handled now
  // (window.ViewportSync's --sab-eff, js/config.js). If a geometry question
  // ever returns, note the lesson rather than the code: gap/INNERGAP/bpad are
  // all measured against window.innerHeight while the panel is pinned to
  // bottom:0 of that same viewport, so they read 0 BY CONSTRUCTION and cannot
  // see anything outside it. Measure against screen.height, not innerHeight.
  _focusTrapAttach(p);

  const teardown = () => {
    p.classList.remove('open'); _focusTrapDetach(p);
    // BEFORE _focusReturn, always — focus() is a no-op on a descendant of an
    // inert subtree and the trigger usually lives in #main-content. Overlay
    // pops the entry before invoking a teardown, so this reads the post-close
    // truth (and correctly STAYS inert when a page remains underneath).
    _syncMainInert();
    _focusReturn(_trigger);
    if (p._onClose) { try { p._onClose(); } catch(_){} }
    const idx = stack.indexOf(p);
    if (idx !== -1) stack.splice(idx, 1);
    setTimeout(() => { if (p.isConnected) p.remove(); }, 300);
    // Reveal whatever's now on top of the page stack, if anything (guarded —
    // clearAll() can invoke every teardown back-to-back while elements are
    // mid-removal, so isConnected is checked before touching style/class).
    const newTop = stack[stack.length - 1];
    if (newTop && newTop.isConnected) {
      newTop.classList.remove('page-under');
      // Restore the memo from the burial above. Deferred by one frame on
      // purpose: dropping .page-under also drops content-visibility:hidden,
      // and the subtree has to be laid out again before a scroller has a
      // scrollHeight for scrollTop to bite on — set it in the same tick and it
      // silently clamps to 0. That applies to every memoised node, not just
      // the panel body, and the same is true of scrollLeft/scrollWidth. rAF is
      // guarded because teardown can also run from a non-browser-ish path
      // (clearAll during logout teardown).
      const _restore = () => {
        _restorePanelScroll(newTop, newTop._scrollMemo);
        // Drop the snapshot once it has been spent: its entries are strong
        // references to elements, and a panel can be buried and revealed many
        // times over its life. A fresh burial takes a fresh memo.
        newTop._scrollMemo = null;
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_restore);
      else _restore();
    }
  };

  if (doReplace) {
    window.Overlay.replaceTop('page', teardown, p);
  } else {
    window.Overlay.push('page', teardown, p);
  }
  // After the push, so the predicate sees this page on the Overlay stack. The
  // scroll lock and body.page-open were already applied by Overlay._sync from
  // inside that same call — nothing to do for them here (see _syncMainInert).
  _syncMainInert();
  return p;
};
// Generic dismiss — closes whatever overlay is on top (dialog | modal | page | panel).
window.closeModal=function(){ window.Overlay.dismissTop(); };
// ── Scrim-tap dismissal — OFF at the full-cover modal tier (2026-08) ────────
// WHY there is a gate at all. #modal-overlay is `inset:0`, i.e. sized to the
// LAYOUT viewport; #modal-box at the full-cover tier is `top:var(--vv-top);
// height:var(--vvh)`, i.e. sized to the VISUAL viewport (see ViewportSync in
// js/config.js for why the box has to be anchored that way — the iOS keyboard
// never shrinks the layout viewport, it overlays and PANS it, so a layout-sized
// panel puts its footer under the keyboard). Those two rects are equal only
// while the keyboard is closed and the page is not panned. The whole point of
// the full-cover tier is that the box IS the window and the scrim is not
// supposed to be reachable — but the geometry cannot guarantee it:
//
//   FAILING SCENARIO (measured shape, iPhone standalone PWA). User is typing
//   in a modal form; the keyboard is up, so --vvh is ~370px while the overlay
//   is still ~812px tall. The keyboard retracts (Done, a scroll, a focus loss).
//   visualViewport 'resize'/'scroll' fires, ViewportSync republishes --vvh on
//   the next frame — but for that gap the ~440px band the keyboard just vacated
//   is BARE OVERLAY, not box. A tap there (and a tap right after a keyboard
//   dismissal is the single most likely next tap) hit the scrim and silently
//   destroyed everything the user had typed, with no confirm and no undo.
//
// The same tap on an openPage panel does nothing at all: page windows have no
// scrim and no tap-outside affordance anywhere in this app. Since the owner's
// standard is that the two window types are one window model — "an independent
// window, not overlays of different pages" — the modal matches the 133-call-site
// majority and loses the affordance too. Nothing is lost by it: #modal-close
// (now the top-left Back arrow), Escape, and the device Back button all still
// tear the modal down through the same Overlay.dismissTop() path.
//
// WHY 639px (Overlay._fullCoverModalTier) AND NOT 768px (isPhoneShell):
//   • 639 is where .modal-box actually becomes an opaque full-cover page — it
//     is the same predicate that already decides whether 'modal' counts as a
//     cover kind (Overlay._COVER_KINDS), hence whether body.page-open paints
//     and whether #main-content goes inert (_syncMainInert above). Calling the
//     method rather than re-writing its media query is what keeps all of those
//     answers in lockstep; an inlined `matchMedia('(max-width:639px)')` here is
//     exactly the drift _syncMainInert's comment warns about.
//   • In the 640-768px band the modal is a bottom SHEET over a deliberately
//     translucent, deliberately visible scrim. There the scrim is a real,
//     legible affordance the user can see and aim at, the box never claims that
//     area, and tapping the dimmed page to dismiss is the expected sheet
//     gesture. isPhoneShell()'s 768 would delete a working affordance in a band
//     where the defect above cannot occur (the scrim is meant to be exposed
//     there, so there is no "vacated band" surprise).
//   • Desktop (>768) is untouched either way.
// Unknown tier ⇒ treat as full-cover ⇒ do NOT dismiss. If Overlay is somehow
// missing the method we are in a broken build, and the safe failure here is
// asymmetric: refusing to dismiss costs one extra tap on a Back arrow that is
// always present, while dismissing wrongly costs an unsaved form.
function _scrimTapDismissAllowed() {
  const O = window.Overlay;
  if (!O || typeof O._fullCoverModalTier !== 'function') return false;
  try { return !O._fullCoverModalTier(); } catch (_) { return false; }
}
document.addEventListener('DOMContentLoaded',()=>{
  // Bound by ID, and the id is the contract: #modal-close keeps its id through
  // the 2026-08 exit-control move (last child of .modal-header, circled ✕ ➜
  // FIRST child, class .modal-back, arrow-left glyph), so this binding — the
  // only #modal-close reference in this file — survives it untouched. It binds
  // the BUTTON, never the glyph inside it, so lucide swapping the inner
  // <i data-lucide> for an <svg> cannot detach it either.
  document.getElementById('modal-close')?.addEventListener('click',() => window.Overlay.dismissTop());
  document.getElementById('modal-overlay')?.addEventListener('click',e=>{
    if (e.target !== document.getElementById('modal-overlay')) return;   // tap landed inside the box
    if (!_scrimTapDismissAllowed()) return;                              // full-cover tier — see above
    window.Overlay.dismissTop();
  });
});

// ── v14 Batch1 1e — dev-only z-index stacking lint ──────────────────────────
// Cheap by design (must stay <5ms): every dynamically-mounted overlay/panel in
// this app (#modal-overlay, #dialog-overlay, #drawer-overlay, openPage panels,
// the task/worker-profile/toast/offline-banner surfaces, the gesture pill…) is
// appended directly to document.body, so scanning body's direct children finds
// them all without a full-tree querySelectorAll. Flags any `position:fixed`
// child whose computed z-index isn't one of: a --z-* token value, the dynamic
// 300–398 tier (1c), 5000 (--z-dialog), or >=9000 (toast/splash/push tier).
// Logged once per element via a WeakSet so a re-render doesn't spam the console.
const _Z_TOKEN_VALUES = [85,90,94,95,96,100,101,140,150,180,190,195,198,200,210,5000,9999];
const _zLintFlagged = new WeakSet();
window.devCheckStacking = function () {
  let isDev = false;
  try {
    isDev = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ||
      new URLSearchParams(location.search).has('dev');
  } catch(_) { return; }
  if (!isDev || !document.body) return;
  const kids = document.body.children;
  for (let i = 0; i < kids.length; i++) {
    const el = kids[i];
    if (_zLintFlagged.has(el)) continue;
    let cs;
    try { cs = getComputedStyle(el); } catch(_) { continue; }
    if (cs.position !== 'fixed') continue;
    const z = parseInt(cs.zIndex, 10);
    if (!Number.isFinite(z)) continue; // 'auto' — not participating in explicit stacking
    const ok = _Z_TOKEN_VALUES.indexOf(z) !== -1 || (z >= 300 && z <= 398) || z === 5000 || z >= 9000;
    if (!ok) {
      _zLintFlagged.add(el);
      console.error('[stacking] off-scale z-index', el);
    }
  }
};

// ── v12 WS10 — router wiring (Back/Forward/hash edits/Esc) ───────────────
window.addEventListener('popstate', (e) => {
  // Public website / login / boot: there is no session to route. Site anchors (#catalogue…)
  // and #login must never reach navigateTo() while signed out (PUBLIC-WEBSITE-SPEC.md §5.2).
  if (document.documentElement.getAttribute('data-view') !== 'app') return;
  // Overlay open? A Back press dismisses the top overlay and consumes the event.
  if (window.Overlay && window.Overlay.isOpen()) { window.Overlay._popOne(); return; }
  // DIRECTION MATTERS. This used to decrement unconditionally, which reads a
  // FORWARD press as a step backwards: depth drifts down until the back chevron
  // disappears on a page you can still go back from. Every page entry carries
  // its own depth (`d`, pushed above), so read the direction off the entry the
  // browser just restored rather than guessing. Entries without `d` (older
  // sessions, a hand-edited hash) keep the previous assume-back behaviour.
  const prevDepth = window._navDepth || 0;
  const s = e.state || parseHash();
  const st = (s.t === 'overlay') ? s.base : s;        // stale overlay entry → render its underlying page
  const newDepth = (st && typeof st.d === 'number') ? st.d : Math.max(0, prevDepth - 1);
  window._navDepth = newDepth;
  // Forward availability is not observable from the History API, so track it:
  // stepping back banks that many forward steps, stepping forward spends them.
  window._navFwd = (newDepth < prevDepth)
    ? (window._navFwd || 0) + (prevDepth - newDepth)
    : Math.max(0, (window._navFwd || 0) - (newDepth - prevDepth));
  navigateTo(st.page || 'dashboard', { subtab: st.subtab || null, fromHistory: true });
});
window.addEventListener('hashchange', () => {         // user typed/edited the URL hash
  if (document.documentElement.getAttribute('data-view') !== 'app') return;   // see popstate above
  const p = parseHash();
  if (p.page === window.currentPage && p.subtab === (window.currentSubtab||null)) return;
  navigateTo(p.page, { subtab: p.subtab, replace: true });
});
// ── v12 WS18 — global keyboard shortcuts ──────────────────────────────────
// Reconciliation note: the WS18 spec (fable-workplan/18-shortcuts.md) was written
// assuming a standalone window.OverlayEsc DOM-probe registry with its own Escape
// keydown listener. By the time this was implemented, WS10-11's window.Overlay
// (a History-API-backed LIFO stack) already owned Escape-to-dismiss for
// modal/page-panel/task-panel/dialog via the single listener that lived here.
// Running both would race two independent "close on Escape" systems against the
// same keypress, so this folds WS18's shortcuts into that ONE listener instead of
// adding a second: the 'escape' entry below calls Overlay.dismissTop() first, and
// only falls back to a DOM-class check as a defensive last resort. (v13 Phase 105:
// profile drawer and mobile sidebar now push their own Overlay entries on open --
// see openProfileDrawer/openSidebar -- so the dismissTop() branch handles them too;
// the DOM-class fallback below is now purely a safety net, not the primary path.)
window.Keymap = (function () {
  let _inited = false;

  function isTextInputFocused() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (el.readOnly || el.disabled) return false;
      return true;
    }
    return !!el.isContentEditable;
  }

  function openSearch(e) {
    // THIRD entry point into the search page (topbar button + renderGlobalSearch's
    // own guard are the other two) — repeat the BS-only block here too.
    const blocked = (typeof isBrilliantOnly === 'function' && isBrilliantOnly());
    if (blocked) return false;
    if (e) e.preventDefault();
    navigateTo('search');
    return true;
  }

  function navByIndex(n) {
    let items = [];
    try { items = (typeof getSidebarItems === 'function') ? getSidebarItems() : []; } catch (_) { return false; }
    const it = items[n - 1];
    if (!it || !it.page) return false;
    navigateTo(it.page);
    return true;
  }

  function closeTopOverlay() {
    // v13 Phase 105 -- profile drawer and mobile sidebar now push Overlay
    // entries on open, so the isOpen()/dismissTop() branch above handles
    // Escape for them in the normal case. These direct-class checks remain
    // only as a defensive fallback (e.g. a surface left open without a
    // matching Overlay entry after a code path we haven't covered).
    if (window.Overlay && window.Overlay.isOpen()) { window.Overlay.dismissTop(); return true; }
    const drawer = document.getElementById('profile-drawer');
    if (drawer && drawer.classList.contains('open')) {
      if (typeof closeProfileDrawer === 'function') closeProfileDrawer();
      return true;
    }
    const sidebar = document.getElementById('sidebar');
    if (sidebar && sidebar.classList.contains('open')) {
      if (typeof requestCloseSidebar === 'function') requestCloseSidebar();
      return true;
    }
    return false;
  }

  function buildCheatSheetHTML() {
    const esc = window.escHtml || (s => (s == null ? '' : String(s)));
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
    const cmd = isMac ? '⌘' : 'Ctrl';
    const rows = [
      ['Esc', 'Close dialog / drawer / panel'],
      [cmd + ' K', 'Open search'],
      ['/', 'Open search'],
      ['?', 'Show this cheat sheet'],
      ['n', 'New item (context-aware)'],
      ['[ / ]', 'Previous / next subtab'],
      ['g d', 'Go to Dashboard'],
      ['g t', 'Go to Tasks'],
      ['g a', 'Go to Approvals'],
      ['g c', 'Go to Chat'],
      ['g p', 'Go to Posts'],
      [cmd + ' Enter', 'Submit focused modal form'],
    ];
    let items = [];
    try { items = (typeof getSidebarItems === 'function') ? getSidebarItems() : []; } catch (_) {}
    const navRows = items.slice(0, 9).map((it, i) =>
      `<tr><td class="kbd-cell"><kbd>Alt</kbd> + <kbd>${i + 1}</kbd></td><td>${esc(it.label || it.page)}</td></tr>`).join('');
    const coreRows = rows.map(([k, d]) =>
      `<tr><td class="kbd-cell"><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('');
    return `<div class="kbd-cheatsheet">
      <table class="kbd-table"><tbody>${coreRows}</tbody></table>
      ${navRows ? `<h4 class="kbd-subhead">Jump to</h4><table class="kbd-table"><tbody>${navRows}</tbody></table>` : ''}
    </div>`;
  }

  function toggleCheatSheet(e) {
    if (e) e.preventDefault();
    if (window._cheatSheetOpen && document.getElementById('modal-overlay')?.classList.contains('active')) {
      window.closeModal(); return;
    }
    window.openModal('Keyboard shortcuts', buildCheatSheetHTML());
    window._cheatSheetOpen = true;
  }

  // v13 Phase 145 — Keymap expansion. No pageAction registry exists yet
  // (Phase 132 not built), so 'n' uses a small ordered selector list of real
  // "+Add" button ids gathered across the major screens instead.
  // Re-audit 2026-08-03: '#add-expense-btn' never existed anywhere in the
  // codebase (the Finance/Ledger tab's actual add button is #add-ledger-btn,
  // already listed below) — it silently no-opped on the Finance screen while
  // the cheat sheet still advertised 'n' as working everywhere. Removed.
  const NEW_ITEM_SELECTOR = '[data-key-new], #add-task-btn, ' +
    '#add-client-btn, #add-ledger-btn, #add-deal-btn, #add-ca-for-btn';

  function contextNew() {
    const el = document.querySelector(NEW_ITEM_SELECTOR);
    if (!el || el.offsetParent === null) return false; // not present / not visible
    el.click();
    return true;
  }

  function chipTabStep(dir) {
    const active = document.querySelector('#page-content .chip-tab.active');
    if (!active) return false;
    const sib = dir > 0 ? active.nextElementSibling : active.previousElementSibling;
    if (!sib || !sib.classList || !sib.classList.contains('chip-tab')) return false;
    sib.click();
    return true;
  }

  function submitFocusedModal() {
    const overlay = document.getElementById('modal-overlay');
    if (!overlay || !overlay.classList.contains('active')) return false;
    const btn = document.querySelector('#modal-footer .btn-primary');
    if (!btn) return false;
    btn.click();
    return true;
  }

  // 'g' two-key go-to sequences (g d / g t / g a / g c / g p): tiny pending-key
  // state with a 1.5s window, cleared on any other keydown or timeout.
  let _gPending = false, _gTimer = null;
  const GO_TO_MAP = { d: 'dashboard', t: 'tasks', a: 'approvals', c: 'chat', p: 'posts' };

  function clearGPending() {
    _gPending = false;
    if (_gTimer) { clearTimeout(_gTimer); _gTimer = null; }
  }

  function startGPending() {
    _gPending = true;
    if (_gTimer) clearTimeout(_gTimer);
    _gTimer = setTimeout(clearGPending, 1500);
  }

  function tryGoToSequence(e) {
    if (_gPending) {
      const key = (e.key || '').toLowerCase();
      clearGPending();
      const page = GO_TO_MAP[key];
      if (!page) return false;
      e.preventDefault();
      navigateTo(page);
      return true;
    }
    if ((e.key === 'g' || e.key === 'G') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      startGPending();
      return true; // consumed as the lead key of a possible sequence
    }
    return false;
  }

  // Each entry: match(e) predicate, allowInInput (fire even while a text field is
  // focused?), and run(e). Escape and Ctrl/⌘K are allowed in inputs; bare '/', '?'
  // and Alt+N are suppressed while typing. Alt+digit uses e.code (Option+digit on
  // macOS mangles e.key into a special char, but e.code stays 'Digit1'..'Digit9').
  const KEYMAP = [
    { id: 'escape',
      allowInInput: true,
      match: e => e.key === 'Escape',
      run:   () => closeTopOverlay() },

    { id: 'search-cmdk',
      allowInInput: true,
      match: e => (e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey,
      run:   e => openSearch(e) },

    { id: 'search-slash',
      allowInInput: false,
      match: e => e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey,
      run:   e => openSearch(e) },

    { id: 'cheatsheet',
      allowInInput: false,
      match: e => e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey,
      run:   e => toggleCheatSheet(e) },

    { id: 'nav-alt-digit',
      allowInInput: false,
      match: e => e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-9]$/.test(e.code),
      run:   e => navByIndex(parseInt(e.code.slice(5), 10)) },

    // v13 Phase 145 additions ------------------------------------------------
    { id: 'context-new',
      allowInInput: false,
      match: e => (e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey,
      run:   () => contextNew() },

    { id: 'chip-tab-prev',
      allowInInput: false,
      match: e => e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey,
      run:   () => chipTabStep(-1) },

    { id: 'chip-tab-next',
      allowInInput: false,
      match: e => e.key === ']' && !e.ctrlKey && !e.metaKey && !e.altKey,
      run:   () => chipTabStep(1) },

    { id: 'modal-submit-cmdenter',
      allowInInput: true, // must fire from inside a focused modal form field
      match: e => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey,
      run:   e => { const acted = submitFocusedModal(); if (acted) e.preventDefault(); return acted; } },
  ];

  function onKeydown(e) {
    if (e.defaultPrevented) return;
    // Public website: there is no session behind it, so the app shortcuts (/, ?, ⌘/Ctrl+K,
    // g+letter, Alt+digit) must not reach navigateTo() or open the internal shortcuts modal
    // over the site for an anonymous visitor. Scoped to the site view ONLY, so the login
    // screen and the app behave exactly as before (PUBLIC-WEBSITE-SPEC.md §5.2's "no
    // navigateTo() while signed out" rule, applied to the keyboard path it did not list).
    if (document.documentElement.getAttribute('data-view') === 'site') return;
    const typing = isTextInputFocused();

    // 'g d' / 'g t' / 'g a' / 'g c' / 'g p' go-to sequences: stateful two-key
    // combo, so it's handled ahead of the single-shot KEYMAP table. Suppressed
    // while typing like the other bare-letter shortcuts.
    if (!typing) {
      let gHandled = false; try { gHandled = tryGoToSequence(e); } catch (_) {}
      if (gHandled) { if (e.key !== 'g' && e.key !== 'G') e.preventDefault(); return; }
    } else if (_gPending) {
      clearGPending(); // typing into a field cancels a pending 'g' sequence
    }

    for (const entry of KEYMAP) {
      let ok = false; try { ok = entry.match(e); } catch (_) {}
      if (!ok) continue;
      if (typing && !entry.allowInInput) return;
      const acted = entry.run(e);
      if (entry.id === 'escape') { if (acted) e.preventDefault(); return; }
      return;
    }
  }

  function maybeShowFirstRunHint() {
    try {
      if (localStorage.getItem('bi-kbd-hint-seen')) return;
      const blocked = (typeof isBrilliantOnly === 'function' && isBrilliantOnly());
      if (blocked) return;
      if (window.Notifs && Notifs.showToast) Notifs.showToast('Tip: press ? for keyboard shortcuts', 'success');
      localStorage.setItem('bi-kbd-hint-seen', '1');
    } catch (_) {}
  }

  function init() {
    if (_inited) return;
    _inited = true;
    document.addEventListener('keydown', onKeydown);   // non-passive: we may preventDefault
  }

  return { init, isTextInputFocused, openSearch, navByIndex, toggleCheatSheet, buildCheatSheetHTML,
           maybeShowFirstRunHint };
})();

// ── KPI value auto-fit ────────────────────────────
// The CSS clamp sizes by VIEWPORT, so a long peso figure can still clip inside a
// narrow card. This shrinks each .kpi-value from its natural size until it fits
// its own card width (content-aware), with a readable floor. Runs on any content
// change (observer) + resize, so it covers every dashboard without per-card edits.
window.fitKpiValues = function(root){
  const scope = (root && root.querySelectorAll) ? root : document;
  const FLOOR = 11;
  // Phase 1 — READ pass across every matched element first (natural font size +
  // container clientWidth), before any element's font-size is written. Doing
  // this element-by-element interleaved with writes (the old approach) forces
  // a synchronous layout recompute between every single element's write and
  // the next element's read; capturing all the "how wide is this card" reads
  // up front lets the browser batch them instead.
  const jobs = [];
  scope.querySelectorAll('.kpi-value, .stat-num').forEach(el=>{
    el.style.whiteSpace = 'nowrap';
    // Capture the natural (CSS/inline) size once per element, then always re-fit
    // from it so resizing back up works too.
    if(!el.dataset.maxFs){ el.dataset.maxFs = parseFloat(getComputedStyle(el).fontSize) || 24; }
    jobs.push({ el, maxFs: parseFloat(el.dataset.maxFs), clientWidth: el.clientWidth });
  });
  // Phase 2 — per element, binary-search the largest integer font size in
  // [FLOOR, maxFs] whose scrollWidth still fits clientWidth. This still needs
  // a write-then-read per probe (unavoidable — the browser only knows the
  // resulting text width after the font-size is applied), but converges in
  // ~log2(range) probes (~5-6 for a typical 11-40px range) instead of the old
  // linear 1px decrement (up to 40 probes). Same floor, same final pixel
  // value as the old loop — just fewer forced layouts to get there.
  jobs.forEach(({ el, maxFs, clientWidth }) => {
    el.style.fontSize = maxFs + 'px';
    if (maxFs <= FLOOR || el.scrollWidth <= clientWidth + 1) return; // already fits (or at floor)
    let lo = FLOOR, hi = maxFs - 1, best = FLOOR;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      el.style.fontSize = mid + 'px';
      if (el.scrollWidth > clientWidth + 1) {
        hi = mid - 1;
      } else {
        best = mid;
        lo = mid + 1;
      }
    }
    el.style.fontSize = best + 'px';
  });
};
(function(){
  let t; const run = () => { clearTimeout(t); t = setTimeout(() => {
    try { window.fitKpiValues(document.getElementById('page-content') || document); } catch(_){}
  }, 60); };
  const start = () => {
    const pc = document.getElementById('page-content');
    // Observe node additions (NOT attributes) so our own font-size writes don't loop.
    if(pc && 'MutationObserver' in window){ new MutationObserver(run).observe(pc, {childList:true, subtree:true}); }
    window.addEventListener('resize', run);
    run();
  };
  if(document.readyState === 'loading'){ document.addEventListener('DOMContentLoaded', start); } else { start(); }
})();

// The Mini Calendar (_calMonthOffset/renderMiniCal), renderAccessDenied,
// formatNum, the Suggestion Box (renderSuggestionBox/loadSuggestions), and
// Help (renderHelp/renderHelpAdmin/renderHelpEmployee/renderHelpBrilliantSteel) —
// moved verbatim to js/screens/dashboards.js (Wave 7 Pass 9, 2026-08-03).
// renderPresidentDashboard/renderEmployeeDashboard (also in dashboards.js)
// call renderMiniCal by bare name; renderProgressReports/renderDepartments/
// renderAnalytics/renderTeam (all in dashboards.js) call renderAccessDenied
// and formatNum the same way — all same-file now, still bare-global style
// per this wave's convention. The 'help' case in navigateTo below still
// calls renderHelp() as a bare global identifier.

// ── Quote ↔ website request link (specs/QUOTE-BUILDER-CONFIGURATOR-SPEC.md §3.2, §6.5, §8.1) ──────────────────────────────
// A quote started from a website quote request ("QR-yymmdd-XXXXXX") or project brief ("CIR-yymmdd-XXXXXX") carries
// `sourceRef: { kind: 'qr' | 'cir', ref }`. The helpers below are the bridge side of that link; tests/quote-link.test.mjs runs them
// from this file's own source. Everything the builder iframe posts is untrusted until it has been through _qbCleanSourceRef /
// _qbCleanEstimateCheck: only the exact keys come out, and only finite numbers, booleans and short strings. The ref pattern is
// pinned to its kind (a 'qr' link can only ever name a QR- reference), so a forged message cannot point a write at another
// collection's document.
const QB_SOURCE_REF_RE = { qr: /^QR-\d{6}-[A-Z0-9]{6}$/, cir: /^CIR-\d{6}-[A-Z0-9]{6}$/ };
function _qbCleanSourceRef(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const kind = v.kind;
  if (kind !== 'qr' && kind !== 'cir') return null;
  const ref = v.ref;
  return (typeof ref === 'string' && QB_SOURCE_REF_RE[kind].test(ref)) ? { kind, ref } : null;
}
// The estimate-range check the builder filed with the quote (§7): the range the client saw, the quote's comparable total, whether it
// fell inside, and — in 'reason' mode — the sentence staff typed. null unless low/high/comparable are real numbers and a range exists.
function _qbCleanEstimateCheck(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const num = x => (typeof x === 'number' && isFinite(x)) ? x : null;
  const low = num(v.low), high = num(v.high), comparable = num(v.comparable);
  if (low === null || high === null || comparable === null || !(low > 0) || !(high > 0)) return null;
  return { low, high, comparable, inRange: v.inRange === true, pctOff: num(v.pctOff) || 0, reason: typeof v.reason === 'string' ? v.reason.slice(0, 500) : '' };
}

// QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §3.1 — why a quote was sent for approval, as the builder worded it (envelope `approvalWhy`, NOT part of the payload).
// Pure and total: only the three known reason codes survive, in a fixed order and once each; the sentence is plain text cut at 600; `ticked` is a strict boolean.
// Anything that is not a plain object is null (a builder page still cached from before this feature sends nothing).
function _qbCleanApprovalWhy(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return null;
  const ORDER = ['review', 'below-standard', 'approve-all'];
  const got = Array.isArray(w.reasons) ? w.reasons : [];
  return { reasons: ORDER.filter(c => got.indexOf(c) >= 0), text: String(w.text == null ? '' : w.text).slice(0, 600), ticked: w.ticked === true };
}

// ── P1, Phase 3 (SALES-FLOW-SPEC-2026-11-19 §6): the price gate at filing ──────────────────────────────────────────────────────────────────────────────────────
// priceCheck (§6.3) is the builder's own standard-price answer for the quote (C2; absent until the builder sends it). Sanitised to the exact keys; null for anything else.
function _qbCleanPriceCheck(pc) {
  if (!pc || typeof pc !== 'object' || Array.isArray(pc) || !Array.isArray(pc.lines)) return null;
  const num = x => (x !== null && x !== undefined && x !== '' && isFinite(Number(x))) ? Number(x) : null;
  const total = num(pc.total); if (total === null) return null;
  return {
    v: 1, source: pc.source === 'kc' ? 'kc' : 'qb2', basis: 'net', total, stdTotal: num(pc.stdTotal),
    lines: pc.lines.slice(0, 200).filter(l => l && typeof l === 'object').map(l => ({
      key: String(l.key == null ? '' : l.key).slice(0, 200), name: String(l.name == null ? '' : l.name).slice(0, 200), qty: num(l.qty), unit: num(l.unit) === null ? 0 : num(l.unit),
      std: num(l.std), mode: ['cost', 'list', 'fee', 'unknown'].indexOf(l.mode) >= 0 ? l.mode : 'unknown' })),
  };
}
// The quotes of one revision chain (rootQuoteId), as plain { id, ...data }. A non-admin can read only their own quotes (rules), so the query is narrowed to createdBy — the same
// rows, and a query the rules can prove. The root doc is read by id as well (an older root may not carry rootQuoteId itself). Throws when a read fails: the callers decide what that means.
async function _qbChainQuotes(coll, rootId) {
  const admin = ['president', 'manager', 'secretary'].indexOf(currentRole) >= 0;
  let q = db.collection(coll).where('rootQuoteId', '==', rootId);
  if (!admin) q = q.where('createdBy', '==', currentUser.uid);
  const byId = new Map();
  (await q.get()).docs.forEach(d => byId.set(d.id, { id: d.id, ...d.data() }));
  if (!byId.has(rootId)) { const r = await db.collection(coll).doc(rootId).get(); if (r && r.exists) byId.set(rootId, { id: rootId, ...r.data() }); }
  return Array.from(byId.values());
}
// Owner ruling 2026-11-25 — a newly filed revision SUPERSEDES the older revisions of its chain (window.QuoteSupersede, js/sales-flow-core.js: the chain key is the
// quote number minus its R suffix, never across a client's parallel chains). Each older quote gets status 'superseded' + supersededBy / supersededAt, and its pending
// approval_requests close the same way, so it leaves the President's queue and every "waiting" list. Best-effort and AFTER the new quote is saved: a failure here never
// fails the filing (the one-time sweep, window.runQuoteSupersedeMigration, catches anything left). A non-admin reads only their own quotes (rules), so the query is
// narrowed to createdBy and the chain is picked client-side. -> the ids superseded.
async function _qbSupersedeOlder(coll, fresh) {
  const QS = window.QuoteSupersede;
  if (!QS || !fresh || !fresh.id || !QS.chainBase(fresh.quoteNumber)) return [];
  const done = [];
  try {
    const admin = ['president', 'manager', 'secretary'].indexOf(currentRole) >= 0;
    const nums = QS.chainNumbers(fresh.quoteNumber);
    const snap = admin ? await db.collection(coll).where('quoteNumber', 'in', nums).get()
                       : await db.collection(coll).where('createdBy', '==', currentUser.uid).get();
    const cands = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const older = QS.olderRevisions({ id: fresh.id, quoteNumber: fresh.quoteNumber }, cands);
    const at = firebase.firestore.FieldValue.serverTimestamp();
    for (const q of older) {
      try { await db.collection(coll).doc(q.id).update(QS.quotePatch(q, fresh, at)); done.push(q.id); }
      catch (err) { console.warn('[QB bridge] could not supersede', q.id, err); }
    }
    if (done.length) {
      const rq = await db.collection('approval_requests').where('quoteId', 'in', done.slice(0, 30)).get();
      for (const r of rq.docs) {
        const x = r.data() || {};
        if (x.status !== 'pending' || (x.quoteColl && x.quoteColl !== coll)) continue;
        try { await db.collection('approval_requests').doc(r.id).update(QS.requestPatch(fresh.id, at)); }
        catch (err) { console.warn('[QB bridge] could not close the approval request of a superseded quote', r.id, err); }
      }
      if (typeof dbCacheInvalidate === 'function') { dbCacheInvalidate('approvals-pending:approval_requests-pending'); dbCacheInvalidate('all-quotes'); }
    }
  } catch (err) { console.warn('[QB bridge] superseding the older revisions failed (non-blocking)', err); }
  return done;
}
// Owner ruling 2026-11-25 — a quote sent for approval and its approval_requests doc are written in ONE batch, so a quote can never sit in pending_review without the
// request that puts it on the President's Approvals screen (BKLUFB261120-007R1: the request used to be the LAST of six awaited steps after the quote was saved).
// `data` gets the new doc's id as rootQuoteId when it starts a chain. -> the new quote's ref.
// Owner 2026-12-07 — a WITHDRAWN request sent again: the same doc (same number, chain, creation) goes back to pending_review with the edited lines, and a fresh
// approval_requests doc opens in the SAME batch (never a pending quote without its request). `data` is updated with what was kept, for the steps after it. -> the quote's ref.
async function _qbResubmitForApproval(coll, resub, data, request) {
  const qRef = db.collection(coll).doc(resub.id);
  const rRef = db.collection('approval_requests').doc();
  const full = window.QuoteWithdraw.resubmitData(resub.src, data);
  Object.keys(data).forEach(k => { delete data[k]; });
  Object.assign(data, full);
  const b = db.batch();
  b.set(qRef, full);
  b.set(rRef, Object.assign({}, request, { quoteId: qRef.id, quoteNumber: full.quoteNumber }));
  await b.commit();
  return qRef;
}
async function _qbFileForApproval(coll, data, request) {
  const qRef = db.collection(coll).doc();
  const rRef = db.collection('approval_requests').doc();
  if (!data.rootQuoteId) data.rootQuoteId = qRef.id;
  const b = db.batch();
  b.set(qRef, data);
  b.set(rRef, Object.assign({}, request, { quoteId: qRef.id }));
  await b.commit();
  return qRef;
}
// "BKxx-007R2" -> 2 (0 when the number carries no revision suffix).
function _qbRevOf(no) { const m = /R(\d+)\s*(?:\(\d+\))?$/i.exec(String(no || '').trim()); return m ? Number(m[1]) : 0; }
// The reasons of a gate result in one plain sentence for the review page and the notification (the R style, no "Rev.").
function _qbGateText(g) {
  const p = x => '₱' + window.fmtN2(x);
  const verb = g.figures ? 'you set' : 'you approved';   // QUOTE-PRESIDENT-FIGURES-SPEC §8: against his own figures the bar is "the price you set"
  const bits = (g.reasons || []).slice(0, 6).map(r => (r.level === 'total' ? 'Total' : (r.name || 'A line')) + ' ' + p(r.price)
    + (r.approved === null || r.approved === undefined ? ' (new line)' : ' is below the ' + p(r.approved) + ' ' + verb)
    + (r.std === null || r.std === undefined ? ', cost unknown' : ', and below the standard ' + p(r.std)));
  const head = g.error ? 'Could not check the earlier approval.' : (g.approveAll ? 'Every quote needs your approval (switch).' : (g.builderDisagrees ? 'The builder and the price check disagree.' : ''));
  return [head, bits.length ? 'Price check: ' + bits.join('; ') + '.' : ''].filter(Boolean).join(' ').slice(0, 600);
}
// QUOTE-PRESIDENT-FIGURES-SPEC §9 — the tail of the notification for a re-send that his figures do NOT cover: how many lines are below the prices he set, never an amount (the detailed reasons, with amounts, stay in
// approvalWhy.text on the review page).
function _qbFiguresNote(g) {
  const rs = (g && g.reasons) || [];
  const lines = rs.filter(r => r.level === 'line').length, total = rs.some(r => r.level === 'total');
  return (lines ? ' ' + lines + (lines === 1 ? ' line is' : ' lines are') + ' below the prices you set.' : '') + (total ? ' The total is below the total at your prices.' : '');
}
// The gate (§6.6). Runs only for a revision (the payload names its chain) filed by someone other than the President.
//   -> { mode: 'none' }  nothing in the chain was approved by Neil: file as today, the gate does not run
//      { mode: 'carry', fromId, approvedOn, approvedTotal, kind? }  the revision rides Neil's approval (kind 'figures': the prices he set on a quote he returned, QUOTE-PRESIDENT-FIGURES-SPEC §8)
//      { mode: 'approve', reasons, error?, approveAll?, builderDisagrees?, figures?, offered? }  it goes to Neil, whatever the "send for approval" tick said (offered: his figures were on offer for this revision)
// approveAll ON never carries. builderCovered is the builder's own verdict when its payload carries one (true / false / null); a disagreement goes to Neil. A failed read goes to Neil too.
async function _qbChainGate(coll, data, builderCovered) {
  if (!data.rootQuoteId) return { mode: 'none' };
  try {
    const PG = window.PriceGate;
    if (!PG) throw new Error('price gate not loaded');
    const [flags, chain] = await Promise.all([db.collection('settings').doc('quote_builder').get(), _qbChainQuotes(coll, data.rootQuoteId)]);
    // QUOTE-PRESIDENT-FIGURES-SPEC §8: a revision of a quote he returned WITH HIS FIGURES is judged against those figures first (figuresOfferFor: the direct parent, still returned, still offering the carry, no later
    // decision of his in the chain). The same rule as below (PG.evaluate): a price that holds or rises never needs him. No offer: today's logic, unchanged.
    const offer = PG.figuresOfferFor(data, chain);
    if (offer) {
      if (flags && flags.exists && flags.data().approveAll === true) return { mode: 'approve', reasons: [], approveAll: true, offered: true };
      const bar = PG.figuresBar(offer);
      const fres = PG.evaluate({ priceCheck: data.priceCheck, items: data.items, total: data.total, grandTotal: data.grandTotal }, bar);
      if (fres.needsApproval) return { mode: 'approve', reasons: fres.reasons, figures: true, offered: true };
      if (builderCovered === false) return { mode: 'approve', reasons: [], builderDisagrees: true, offered: true };
      return { mode: 'carry', kind: 'figures', fromId: offer.id, approvedOn: String(offer.presidentFigures.at || ''), approvedTotal: bar.total };
    }
    const approved = chain.filter(x => x.approvalStatus === 'approved');   // only an approved doc can be named by approvalCarriedFrom (rules C3)
    const best = PG.pickLastApprovedQuote(approved);
    if (!best) return { mode: 'none' };
    if (flags && flags.exists && flags.data().approveAll === true) return { mode: 'approve', reasons: [], approveAll: true };
    const lastApproved = PG.lastApprovedFromChain(approved);
    const res = PG.evaluate({ priceCheck: data.priceCheck, items: data.items, total: data.total, grandTotal: data.grandTotal }, lastApproved);
    if (res.needsApproval) return { mode: 'approve', reasons: res.reasons };
    if (builderCovered === false) return { mode: 'approve', reasons: [], builderDisagrees: true };
    const at = best.approvedAt && typeof best.approvedAt.toDate === 'function' ? best.approvedAt.toDate() : null;
    return { mode: 'carry', fromId: best.id, approvedOn: at ? at.toISOString() : String((best.approvedSnapshot && best.approvedSnapshot.at) || ''), approvedTotal: lastApproved.total };
  } catch (err) {
    console.warn('[QB bridge] the price gate could not read the chain; the revision goes to the President', err);
    return { mode: 'approve', reasons: [], error: true };
  }
}

// §8.1 — record a filed / sent-for-approval / updated quote on the request or brief it came from, and move that request to 'quoted'.
//   sourceRef  the (untrusted) link the builder posted        info  { docId, coll, quoteNumber, version, total, status, byName }
//   -> true when the request was updated; false for anything else. NEVER throws and never blocks a filing: a request that is gone
//   (erased under RA 10173) is a quiet false; a failed write (rules not deployed yet, offline) logs and toasts "could not update the
//   request link" — the quote itself is already saved.
//   quotes[]  newest last, one entry per quote doc (re-filing or editing the SAME doc replaces its entry, keeping its first filedAt and its
//             number — the quote's FILE NAME, "…-001 (2)", which an in-place edit does not change — and, when the caller does not know
//             them, as an in-place update does not, its status / version), at most 50 (the cap firestore.rules enforces), the oldest
//             dropped first.
//   status    new / in_review / contacted -> 'quoted'; anything else (quoted, converted, archived) is NEVER touched — a request is never
//             demoted by filing another revision.
window.linkQuoteToRequest = async function (sourceRef, info) {
  try {
    const sr = _qbCleanSourceRef(sourceRef);
    const q = (info && typeof info === 'object') ? info : {};
    const docId = (typeof q.docId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(q.docId)) ? q.docId : '';
    if (!sr || !docId || !window.QUOTE_COLLECTIONS.includes(q.coll)) return false;
    const FV = firebase.firestore.FieldValue;
    const reqRef = db.collection(sr.kind === 'qr' ? 'quote_requests' : 'client_info_requests').doc(sr.ref);
    const snap = await reqRef.get();
    if (!snap.exists) return false;
    const existing = snap.data() || {};
    const prior = Array.isArray(existing.quotes) ? existing.quotes.filter(x => x && typeof x === 'object' && typeof x.docId === 'string') : [];
    const prev = prior.filter(x => x.docId === docId)[0] || {};
    const STATUSES = ['filed', 'pending_approval', 'accepted', 'needs_revision'];
    const version = Math.floor(Number(q.version)), prevVersion = Math.floor(Number(prev.version));
    const total = Number(q.total), prevTotal = Number(prev.total);
    const entry = {
      docId,
      coll: q.coll,
      quoteNumber: String(prev.quoteNumber || q.quoteNumber || '').slice(0, 80),
      version: version >= 1 ? version : (prevVersion >= 1 ? prevVersion : 1),
      total: (q.total != null && isFinite(total)) ? total : (isFinite(prevTotal) ? prevTotal : 0),
      status: STATUSES.includes(q.status) ? q.status : (STATUSES.includes(prev.status) ? prev.status : 'filed'),
      filedAt: (typeof prev.filedAt === 'string' && prev.filedAt) ? prev.filedAt : new Date().toISOString(),
      byName: String(q.byName || prev.byName || '').slice(0, 120)
    };
    const patch = {
      quotes: prior.filter(x => x.docId !== docId).concat([entry]).slice(-50),
      quoteDocId: docId,
      lastQuoteAt: FV.serverTimestamp(),
      updatedAt: FV.serverTimestamp()
    };
    if (['new', 'in_review', 'contacted'].includes(existing.status)) {
      patch.status = 'quoted';
      patch.statusChangedAt = FV.serverTimestamp();
      patch.statusChangedBy = currentUser.uid;
      patch.statusChangedByName = userProfile?.displayName || currentUser.email || '';
    }
    await reqRef.update(patch);
    // the Sales lists cache their rows for 30 s (dbCachedGet): drop the one this request is in so the new status shows at once
    if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate(sr.kind === 'qr' ? 'qr-list' : 'cir-list');
    return true;
  } catch (err) {
    console.warn('[QB bridge] could not link the quote to its request', err);
    try { if (typeof Notifs !== 'undefined' && Notifs.showToast) Notifs.showToast('Quote filed; could not update the request link', 'info'); } catch (_) {}
    return false;
  }
};

// §6.5 — "Open request" in the builder's hand-off bar posts QB_OPEN_SOURCE: leave the builder for the Sales tab and the request / brief detail
// it came from. -> true when the detail was opened. The Sales page paints the tab synchronously (its list loads behind it), so the detail
// opener can run as soon as navigateTo returns; the currentPage guard stops it painting a request into some other page when the
// navigation was rewritten (layoff lockdown) or refused.
window.openQuoteSource = async function (sourceRef) {
  const sr = _qbCleanSourceRef(sourceRef);
  if (!sr) return false;
  const isQr = sr.kind === 'qr';
  await navigateTo('dept:Sales', { subtab: isQr ? 'Quote requests' : 'Briefs' });
  const open = isQr ? window.qrOpen : window.cirOpen;
  if (window.currentPage !== 'dept:Sales' || typeof open !== 'function') return false;
  open(sr.ref);
  return true;
};

// ── Quote Builder iframe → Firestore bridge ───────
window.addEventListener('message', async (e) => {
  if (e.origin !== window.location.origin) return;  // same-origin only — but that alone doesn't prove it came from the builder
  // Re-audit 2026-08-03: same-origin was checked but e.source never was —
  // any same-origin context able to call window.postMessage could forge
  // QUOTE_FILED/QUOTE_UPDATE/QUOTE_DRAFT and have it processed as a real
  // quote-builder submission. The narrower QB_READY/REQUEST_STATE handlers
  // elsewhere in this file already check e.source against the tracked
  // #qb-frame iframe — do the same here for defense-in-depth.
  const qbFrame = document.getElementById('qb-frame');
  if (!qbFrame || e.source !== qbFrame.contentWindow) return;
  let { type, payload } = e.data || {};
  const { docId, collection } = e.data || {};
  if (!payload || !currentUser || !db) return;

  // QUOTE-BUILDER-CONFIGURATOR-SPEC §6.5: "Open request" in the builder's hand-off bar. No write, so it needs no costSidecar / collection;
  // openQuoteSource re-validates the ref (kind-pinned pattern).
  if (type === 'QB_OPEN_SOURCE') {
    try { await window.openQuoteSource(payload.sourceRef); }
    catch (err) { console.warn('[QB bridge] QB_OPEN_SOURCE failed', err); }
    return;
  }

  // QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §5.1 — the "Pending Approval" badge of the builder asks for the approval link again. No write. The bridge remembers the quote it
  // just sent for approval on THIS builder page (_qbLastApproval); a page that did not send one (a reopened pending quote) may name its own doc, which showQuoteApprovalLink
  // validates like any other (collection allowlist, id pattern). Anything else is told where to find the link.
  if (type === 'QB_SHOW_APPROVAL_LINK') {
    const last = window._qbLastApproval;
    const fromPayload = (payload.docId && window.QUOTE_COLLECTIONS.includes(payload.collection)) ? { coll: payload.collection, id: String(payload.docId), quoteNumber: String(payload.quoteNumber || ''), clientName: String(payload.clientName || '') } : null;
    const info = last || fromPayload;
    if (info) window.showQuoteApprovalLink(info); else Notifs.showToast('Open this quote from the Quotes list to copy its approval link.', 'info');
    return;
  }

  // QUOTE-PRESIDENT-FIGURES-SPEC 7.2 — "See comments" in the builder's figures banner: open the quote's review page. No write; the ref is re-validated here (collection allowlist, id pattern).
  if (type === 'QB_OPEN_APPROVAL') {
    const ref = window.parseQuoteApprovalRef(payload.ref) ? String(payload.ref) : '';
    if (ref) navigateTo('quote-approval', { subtab: ref });
    return;
  }

  // QUOTE-COSTS (owner ruling 2026-09-21): the builder ships the cost basis
  // its payload strip removes (BOM rows, lump materials, crew-days, capital
  // costs) as e.data.costSidecar — persist it PRIVATELY in
  // quote_costs/<coll>_<docId> (internal-only firestore.rules) so an internal
  // reopen/resume can graft the costing back onto the quote. Best-effort by
  // design: it never blocks or fails the quote write it rides with
  // (pre-rules-deploy just skips).
  const saveCostSidecar = async (coll, id) => {
    const sc = e.data.costSidecar;
    if (!sc || !Array.isArray(sc.items) || !sc.items.length || !coll || !id) return;
    await window.qbSaveCostSidecar(coll, id, sc, { parentId: payload && payload.parentQuoteId });   // the writer is window.qbSaveCostSidecar (above the bridge): the decision on the review page uses it too
  };
  // Companion cleanup for the draft-deletion paths below — a deleted draft's
  // sidecar goes with it (best-effort; an orphan is harmless but untidy).
  const deleteCostSidecar = async (coll, id) => {
    if (!coll || !id) return;
    try { await db.collection('quote_costs').doc(coll + '_' + id).delete(); } catch(_){}
  };

  // Wave 3 Q6 — cloud draft. Debounced (5s idle, builder-side) autosave into a
  // single deterministic slot per user per collection, so a closed tab doesn't
  // lose unfiled work. NOTE: requires firestore.rules to allow this user to
  // create/update/delete their own draft_{uid} doc in bk_quotes/bs_quotes —
  // that rule is deployed separately by the main session, so this whole branch
  // is wrapped to fail silently (nothing else in the app breaks) until then.
  if (type === 'QUOTE_DRAFT') {
    try {
      const coll = window.quoteCollectionFor(payload.company);
      // QB-DRAFTS-SPEC-2026-09-11 — once the builder has named a real draft
      // doc (savedDraftDocId), autosave keeps updating THAT doc instead of
      // the crash-recovery slot; null preserves the old slot behavior.
      const namedId = e.data.draftDocId;
      const slotRef = db.collection(coll).doc('draft_' + currentUser.uid);
      const body = {
        ...payload,
        status: 'draft',
        draftBy: currentUser.uid,
        draftAt: firebase.firestore.FieldValue.serverTimestamp(),
      };
      let sidecarDocId = 'draft_' + currentUser.uid;   // QUOTE-COSTS — tracks whichever doc actually took this autosave
      if (namedId) {
        // QB-DRAFTS-MULTI-FIX-SPEC-2026-09-11 §5 — update(), never set(): a
        // set() on the named doc would RESURRECT a draft the user already
        // deleted from Quotes → Drafts while the builder still holds its
        // (now stale) id. If the doc is gone, or rules refuse it, fall back
        // to the draft_{uid} crash-recovery slot exactly like the no-named-id
        // path below — the autosave must never be lost, just re-homed.
        try {
          await db.collection(coll).doc(namedId).update(body);
          sidecarDocId = namedId;
        } catch (updateErr) {
          await slotRef.set(body, { merge: true });
        }
      } else {
        await slotRef.set(body, { merge: true });
      }
      await saveCostSidecar(coll, sidecarDocId);
      try { e.source && e.source.postMessage({ type: 'QUOTE_DRAFT_SAVED', at: Date.now() }, e.origin); } catch(_){}
    } catch (err) {
      console.warn('[QB bridge] QUOTE_DRAFT save failed (draft_{uid} firestore.rules likely not deployed yet)', err);
    }
    return;
  }

  // QB-DRAFTS-SPEC-2026-09-11 — explicit "Save draft" (💾 Save draft button,
  // any time — even with zero items/amounts). Unlike the autosave slot above,
  // this is an ORDINARY doc with createdAt (so the Quotes → Drafts list's
  // orderBy('createdAt') query returns it) the user can find, resume or
  // delete on demand. No client CRM upsert, no owner notification, no
  // version/fileName stamping — those are filed-quote concerns only.
  if (type === 'QUOTE_SAVE_DRAFT') {
    try {
      const agentName = userProfile?.displayName || currentUser.email;
      const coll = window.quoteCollectionFor(payload.company);
      const base = {
        ...payload, status: 'draft',
        agentName, createdByName: agentName,
        draftAt: firebase.firestore.FieldValue.serverTimestamp(),
      };
      let id = e.data.draftDocId || null;
      if (id) {
        // Refuse to clobber a doc that was filed meanwhile (e.g. another tab).
        const cur = await db.collection(coll).doc(id).get().catch(() => null);
        if (!cur || !cur.exists || (cur.data().status || 'draft') !== 'draft') id = null;
      }
      if (id) {
        await db.collection(coll).doc(id).set(base, { merge: true });
      } else {
        const ref = await db.collection(coll).add({
          ...base,
          createdBy: currentUser.uid,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
        id = ref.id;
      }
      await saveCostSidecar(coll, id);   // QUOTE-COSTS — the named draft keeps its cost basis privately
      dbCacheInvalidate && dbCacheInvalidate('all-quotes');
      try { e.source && e.source.postMessage({ type: 'QUOTE_DRAFT_SAVED_OK', docId: id }, e.origin); } catch(_){}
    } catch (err) {
      console.error('[QB bridge] QUOTE_SAVE_DRAFT failed', err);
      try { e.source && e.source.postMessage({ type: 'QUOTE_DRAFT_SAVE_FAILED' }, e.origin); } catch(_){}
    }
    return;
  }

  // QUOTE-TEMPLATES-SPEC.md — save the current product/pricing/terms config
  // as a reusable template. The builder already stripped the client/identity
  // fields (stripTemplateState()) before posting — this is not the data-safety
  // boundary, just persistence; never write payload.state through as-is
  // without the name/shape checks below.
  if (type === 'QUOTE_SAVE_TEMPLATE') {
    try {
      const name = String(payload.name || '').trim().slice(0, 80);
      const state = payload.state;
      // Narrow to a KNOWN company code (the registry in js/config.js) so a
      // template can't be tagged with an arbitrary string; anything else still
      // falls back to 'BK' exactly as before. 'BI' (Barro Industries / general
      // fabrication) now survives.
      const co = window.QUOTE_COMPANIES[payload.co] ? payload.co : 'BK';
      if (!name || !state || typeof state !== 'object') {
        Notifs?.showToast && Notifs.showToast('Could not save template — missing a name or quote data.', 'error');
        return;
      }
      const agentName = userProfile?.displayName || currentUser.email || '';
      await db.collection('quote_templates').add({
        name,
        co,
        editableState: state,
        itemCount: Array.isArray(state.items) ? state.items.length : 0,
        createdBy: currentUser.uid,
        createdByName: agentName,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate('quote-templates');
      try { e.source && e.source.postMessage({ type: 'QUOTE_TEMPLATE_SAVED', name }, e.origin); } catch(_){}
      if (typeof Notifs?.success === 'function') Notifs.success('Template saved: ' + name);
    } catch (err) {
      console.error('[QB bridge] QUOTE_SAVE_TEMPLATE failed', err);
      Notifs?.showToast && Notifs.showToast('Could not save template: ' + (err.message || err.code), 'error');
    }
    return;
  }

  // QUOTE-TEMPLATES-SPEC.md — builder asked to see the template library; show
  // the native picker (openQuoteTemplatesPicker, defined below this listener).
  if (type === 'QUOTE_REQUEST_TEMPLATES') {
    openQuoteTemplatesPicker();
    return;
  }

  // Wave 3 Q4 — edit-in-place. Builder-driven equivalent of the president's
  // saveReviewedPartnerQuote() .update() path above: the user reopened an
  // existing quote and chose "update original" at File time instead of filing
  // a new copy. Only known quote collections are ever touched.
  // P1 (SALES-FLOW-SPEC §6.6, Q65): an APPROVED quote is never edited in place — that would change the price Neil approved without the gate. The save is filed as a new revision
  // instead (R2, R3… from the highest suffix in the chain) and falls through to the QUOTE_FILED path below, where the gate carries or re-approves it. A source that cannot be read counts as approved.
  if (type === 'QUOTE_UPDATE' && docId && window.QUOTE_COLLECTIONS.includes(collection)) {
    try {
      let src = null, srcReadFailed = false;
      try { const sn = await db.collection(collection).doc(docId).get(); src = sn && sn.exists ? sn.data() : null; } catch (_) { srcReadFailed = true; }
      // QUOTE-PRESIDENT-FIGURES-SPEC §8: a quote RETURNED WITH HIS PRICES is converted the same way (the in-place save would leave it returned, with his offer on a doc that changed, and nothing would reach anyone)
      const pfLines = src && src.approvalStatus === 'needs_revision' && src.presidentFigures && Array.isArray(src.presidentFigures.lines) ? src.presidentFigures.lines : [];
      const figuresSrc = pfLines.some(r => r && r.to !== null && r.to !== undefined);
      if (srcReadFailed || (src && src.approvalStatus === 'approved') || figuresSrc) {
        const root = (src && src.rootQuoteId) || (payload && payload.rootQuoteId) || docId;
        let chain = []; try { chain = await _qbChainQuotes(collection, root); } catch (_) {}
        const base = String((payload && payload.quoteNumber) || (src && src.quoteNumber) || '').replace(/R\d+\s*(?:\(\d+\))?$/i, '');
        const next = Math.max(_qbRevOf(payload && payload.quoteNumber), _qbRevOf(src && src.quoteNumber), ...chain.map(c => _qbRevOf(c.quoteNumber))) + 1;
        payload = Object.assign({}, payload, { quoteNumber: base + 'R' + next, rootQuoteId: root, parentQuoteId: docId, company: (payload && payload.company) || (src && src.company) || 'BK' });
        type = 'QUOTE_FILED';
        try { Notifs.showToast(figuresSrc ? 'This quote was returned with the President\'s prices, so your changes were filed as a new revision (R' + next + ').' : 'This quote is approved, so your changes were filed as a new revision (R' + next + ').', 'info'); } catch (_) {}
      }
    } catch (err) { console.error('[QB bridge] approved-source check failed', err); type = 'QUOTE_FILED'; }
  }
  if (type === 'QUOTE_UPDATE') {
    try {
      if (!docId || !window.QUOTE_COLLECTIONS.includes(collection)) return;
      const agentName = userProfile?.displayName || currentUser.email;
      const update = {
        quoteNumber:    payload.quoteNumber || '',
        clientId:       payload.clientId || null,
        clientName:     payload.clientName || '',
        clientCompany:  payload.clientCompany || '',
        clientAddress:  payload.clientAddress || '',
        clientPhone:    payload.clientPhone || '',
        clientEmail:    payload.clientEmail || '',
        salesperson:    payload.salesperson || agentName,
        purpose:        payload.purpose || '',
        subject:        payload.subject || '',
        location:       payload.location || '',
        leadSource:     payload.leadSource || '',
        quoteDate:      payload.quoteDate || '',
        items:          payload.items || [],
        photos:         payload.photos || [],
        subtotal:       payload.subtotal || 0,
        total:          payload.total || 0,
        grandTotal:     payload.grandTotal || 0,
        // Options quote (quote-builder-v2): when optionsMode is true the quote
        // offers alternatives the client picks ONE of, so total/grandTotal are
        // the nominated option's figures, not a quote-wide sum. `options` is
        // the per-option breakdown. Both are on this allowlist deliberately —
        // it is exhaustive, anything absent is dropped on the way to Firestore.
        optionsMode:    payload.optionsMode || false,
        options:        payload.options || null,
        optionsBasis:   payload.optionsBasis || '',
        vatIncluded:    payload.vatIncluded || false,
        vatAmount:      payload.vatAmount || 0,
        discountPct:    payload.discountPct || 0,
        discountAmount: payload.discountAmount || 0,
        netAmount:      payload.netAmount || 0,
        deliveryInstall:payload.deliveryInstall || null,
        timeline:       payload.timeline || null,
        remarks:        payload.remarks || '',
        bankDetails:    payload.bankDetails || '',
        validUntil:     payload.validUntil || '',
        commissionPct:  payload.commissionPct || 0,
        commissionAmount:payload.commissionAmount || 0,
        payment:        payload.payment || null,
        editableState:  payload.editableState || null,
        // QUOTE-BUILDER-CONFIGURATOR-SPEC §3.2 — the link to the website request / brief this quote came from, and the estimate-range check
        // filed with it. Written ONLY when the builder sent the key (a builder page still cached from before this feature sends neither, and
        // must not blank a link the quote already has — respondToQuote reads it to move the request to 'converted'); both pass through the
        // allowlist sanitisers.
        ...(Object.prototype.hasOwnProperty.call(payload, 'sourceRef') ? { sourceRef: _qbCleanSourceRef(payload.sourceRef) } : {}),
        ...(Object.prototype.hasOwnProperty.call(payload, 'estimateCheck') ? { estimateCheck: _qbCleanEstimateCheck(payload.estimateCheck) } : {}),
        ...(Object.prototype.hasOwnProperty.call(payload, 'priceCheck') ? { priceCheck: _qbCleanPriceCheck(payload.priceCheck) } : {}),   // §6.3, same rule as estimateCheck
        // rootQuoteId/parentQuoteId are deliberately NOT touched here — this is
        // the SAME doc being edited, its place in the revision chain doesn't change.
        editedAt:       firebase.firestore.FieldValue.serverTimestamp(),
        editedBy:       currentUser.uid,
        editedByName:   agentName,
      };
      await db.collection(collection).doc(docId).update(update);
      await saveCostSidecar(collection, docId);   // QUOTE-COSTS — in-place edit refreshes the private cost basis
      // §8.1 — best-effort, never fails the update: refresh this quote's entry on the request / brief it came from (no status / version /
      // number given: the entry keeps what filing recorded).
      await window.linkQuoteToRequest(payload.sourceRef, { docId, coll: collection, quoteNumber: payload.quoteNumber, total: payload.total, byName: agentName });
      if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate('all-quotes');
      // QB-DRAFTS-SPEC-2026-09-11 — this session may have also picked up a
      // NAMED draft doc along the way (e.g. saved a draft, then reopened and
      // filed "update original"); clean it up now that it's superseded by
      // the in-place update above.
      if (e.data.draftDocId) { try { await db.collection(collection).doc(e.data.draftDocId).delete(); } catch(_){} }
      window.logAudit && window.logAudit('update', 'quote', docId, { source: 'quote-builder-v2', inPlaceEdit: true });
      if (typeof Notifs?.success === 'function') Notifs.success('Quote updated in place.');

      // CLIENT-QUOTE-PAGE-SPEC.md §5.2/§6.3 — if a client link was already
      // shared for this quote (quote.shareToken set), best-effort re-project
      // the public mirror so an in-place edit doesn't leave the client
      // looking at a stale offer. Preserves clientResponse/status/sharedAt
      // (window.resyncPublicQuoteMirror, js/screens/sales.js) — never mints
      // a new token, never resurrects a revoked mirror, and NEVER blocks or
      // fails this handler: the mirror is a convenience snapshot, not the
      // system of record, so any error here is only logged.
      try {
        const freshSnap = await db.collection(collection).doc(docId).get();
        const freshQuote = freshSnap.exists ? { id: docId, ...freshSnap.data() } : null;
        if (freshQuote && freshQuote.shareToken && typeof window.resyncPublicQuoteMirror === 'function') {
          await window.resyncPublicQuoteMirror(collection, docId, freshQuote);
        }
      } catch (mirrorErr) {
        console.warn('[QB bridge] public quote mirror re-sync failed (non-blocking)', mirrorErr);
      }
    } catch (err) {
      console.error('[QB bridge] QUOTE_UPDATE failed', err);
      Notifs?.showToast && Notifs.showToast('Update failed: ' + (err.message || err.code), 'error');
    }
    return;
  }

  if (type !== 'QUOTE_FILED' && type !== 'QUOTE_APPROVAL_REQUESTED') return;

  try {
    const agentName = userProfile?.displayName || currentUser.email;
    const data = {
      quoteNumber:    payload.quoteNumber || '',
      company:        payload.company || 'BK',
      clientId:       payload.clientId || null,
      clientName:     payload.clientName || '',
      clientCompany:  payload.clientCompany || '',
      clientAddress:  payload.clientAddress || '',
      clientPhone:    payload.clientPhone || '',
      clientEmail:    payload.clientEmail || '',
      salesperson:    payload.salesperson || agentName,
      purpose:        payload.purpose || '',
      subject:        payload.subject || '',
      location:       payload.location || '',
      leadSource:     payload.leadSource || '',
      quoteDate:      payload.quoteDate || '',
      items:          payload.items || [],
      photos:         payload.photos || [],
      subtotal:       payload.subtotal || 0,
      total:          payload.total || 0,
      grandTotal:     payload.grandTotal || 0,
      // See the QUOTE_UPDATE handler above — an options quote's total is the
      // nominated option's, and `options` carries the alternatives.
      optionsMode:    payload.optionsMode || false,
      options:        payload.options || null,
      optionsBasis:   payload.optionsBasis || '',
      vatIncluded:    payload.vatIncluded || false,
      vatAmount:      payload.vatAmount || 0,
      discountPct:    payload.discountPct || 0,
      discountAmount: payload.discountAmount || 0,
      netAmount:      payload.netAmount || 0,
      deliveryInstall:payload.deliveryInstall || null,
      timeline:       payload.timeline || null,
      remarks:        payload.remarks || '',
      bankDetails:    payload.bankDetails || '',
      validUntil:     payload.validUntil || '',
      commissionPct:  payload.commissionPct || 0,
      commissionAmount:payload.commissionAmount || 0,
      payment:        payload.payment || null,
      // Full editable snapshot — lets the quote be re-opened and edited from the Quotations tab
      editableState:  payload.editableState || null,
      // QUOTE-BUILDER-CONFIGURATOR-SPEC §3.2 — which website request / project brief this quote came from, and the estimate-range check
      // filed with it (null when there is none). Sanitised to the exact keys. The same `data`
      // serves QUOTE_FILED and QUOTE_APPROVAL_REQUESTED below, so both paths carry them.
      sourceRef:      _qbCleanSourceRef(payload.sourceRef),
      estimateCheck:  _qbCleanEstimateCheck(payload.estimateCheck),
      // §6.3 — the builder's standard-price answer, kept on the quote for the price gate (and for approvedSnapshot at approval). null until the builder sends it.
      priceCheck:     _qbCleanPriceCheck(payload.priceCheck),
      // Wave 3 Q5 — revision-chain links. parentQuoteId is null for a
      // from-scratch quote. rootQuoteId is patched to the new doc's own id
      // below when this is the first-ever filing in its chain (payload didn't
      // carry one from a reopened quote).
      parentQuoteId:  payload.parentQuoteId || null,
      rootQuoteId:    payload.rootQuoteId || null,
      source:         'quote-builder-v2',
      agentName,
      createdBy:      currentUser.uid,
      createdByName:  agentName,
      createdByRole:  currentRole || 'unknown',
      createdAt:      firebase.firestore.FieldValue.serverTimestamp(),
    };

    // Route by company (window.QUOTE_COMPANIES, js/config.js) so Barro Kitchens
    // AND Barro Industries quotes land in bk_quotes — visible in the Sales →
    // Quotations summary, which badges the BI ones — and Brilliant Steel quotes
    // in bs_quotes.
    const coll = window.quoteCollectionFor(data.company);

    // P1 (§6.6): the price gate. `route` is what the quote does: QUOTE_FILED files it, QUOTE_APPROVAL_REQUESTED sends it to Neil. The gate can only move a FILED quote to
    // approval ("needs approval" wins over the tick) or file it as carried; a quote the builder already sent for approval stays with Neil (the builder asked, or disagrees).
    let route = type;
    let gate = { mode: 'none' };
    if (currentRole !== 'president' && data.rootQuoteId) {
      const bc = typeof payload.approvalCovered === 'boolean' ? payload.approvalCovered : (typeof e.data.approvalCovered === 'boolean' ? e.data.approvalCovered : null);
      gate = await _qbChainGate(coll, data, bc);
      if (route === 'QUOTE_FILED' && gate.mode === 'approve') route = 'QUOTE_APPROVAL_REQUESTED';
    }
    const gateText = route === 'QUOTE_APPROVAL_REQUESTED' && gate.mode === 'approve' ? _qbGateText(gate) : '';

    // Versioning: if THIS user re-files a quote with the same number, save a new
    // version named "<quoteNo> (2)", "(3)"… instead of silently duplicating.
    let version = 1;
    try {
      const mine = await db.collection(coll).where('createdBy','==',currentUser.uid).get();
      version = mine.docs.filter(d => (d.data().quoteNumber||'') === data.quoteNumber).length + 1;
    } catch(_) {}
    data.version = version;
    data.fileName = data.quoteNumber + (version > 1 ? ` (${version})` : '');

    // Upsert into the UNIFIED client book and return the clientId to stamp on the
    // quote (decision 3).
    const upsertClient = async () => {
      return await window.Clients.upsertFromQuote(data);
    };

    // Wave 3 Q5 — a fresh (never-reopened) quote has no rootQuoteId yet; once
    // Firestore assigns the doc its id, that id becomes the chain's root.
    // Reopened quotes already carried a resolved rootQuoteId in the payload
    // (see reopenQuoteFromDoc/newRevisionFromDoc), so this only fires once
    // per chain, on its very first filing.
    const stampRoot = async (docRef) => {
      if (!data.rootQuoteId) { try { await docRef.update({ rootQuoteId: docRef.id }); } catch(_){} }
    };
    // Wave 3 Q6 — filing (either path) replaces the need for the cloud draft
    // slot; best-effort cleanup, never blocks the file itself.
    const deleteDraftSlot = async () => { try { await db.collection(coll).doc('draft_' + currentUser.uid).delete(); } catch(_){} await deleteCostSidecar(coll, 'draft_' + currentUser.uid); };
    // QB-DRAFTS-SPEC-2026-09-11 — filing a NAMED draft (savedDraftDocId) also
    // deletes ITS OWN doc, not just the slot above.
    const deleteNamedDraft = async () => { const id0 = e.data.draftDocId; if (id0) { try { await db.collection(coll).doc(id0).delete(); } catch(_){} await deleteCostSidecar(coll, id0); } };

    // QUOTE-PRESIDENT-FIGURES-SPEC §8: the revision carries lines at the President's prices (the builder stamped priceBy; a line only HELD at Sales' price does not count) and its parent holds his figures: ONE
    // "applied" entry in the thread of the new doc. Best-effort: its failure never fails the filing. Never written by the President himself.
    const noteApplied = async (newId) => {
      try {
        if (currentRole === 'president' || !data.parentQuoteId) return;
        const n = (Array.isArray(data.items) ? data.items : []).filter(it => it && it.priceBy && it.priceBy.role === 'president' && !it.priceBy.held).length;
        if (!n) return;
        const ps = await db.collection(coll).doc(String(data.parentQuoteId)).get();
        if (!ps || !ps.exists || !ps.data() || !ps.data().presidentFigures) return;
        const sent = await window.QuoteThread.add({ coll, quoteId: newId, q: { ...data, rootQuoteId: data.rootQuoteId || newId }, kind: 'applied',
          text: 'Applied the President\'s prices on ' + n + (n === 1 ? ' line.' : ' lines.'), uid: currentUser.uid, name: agentName, role: currentRole });
        if (sent && sent.ok === false) console.warn('[QB bridge] the "applied" thread entry was not saved (non-blocking)', sent.error);
      } catch (err) { console.warn('[QB bridge] the "applied" thread entry failed (non-blocking)', err); }
    };

    const carried = route === 'QUOTE_FILED' && gate.mode === 'carry';
    if (route === 'QUOTE_FILED') {
      Object.assign(data, window.quoteStateFields(carried ? 'approved' : 'filed'));
      data.filedAt = firebase.firestore.FieldValue.serverTimestamp();
      // Filed under Neil's earlier approval (§6.6): the doc that approval is on, when it was filed under it, and the date of Neil's own approval (for the "carried" badge). Carried approvals never become
      // the bar for the next revision (PriceGate.lastApprovedFromChain skips approvalCarriedFrom), and no approvedBy / approvedSnapshot is written: this is not a new approval.
      if (carried) { data.approvalCarriedFrom = gate.fromId; data.approvalCarriedAt = firebase.firestore.FieldValue.serverTimestamp(); data.approvalCarriedOn = gate.approvedOn || ''; if (gate.kind === 'figures') data.approvalCarriedKind = 'figures'; }
      data.clientId = await upsertClient();        // FK stamped BEFORE the quote is written
      const docRef = await db.collection(coll).add(data);
      await stampRoot(docRef);
      await _qbSupersedeOlder(coll, { id: docRef.id, quoteNumber: data.quoteNumber });   // owner 2026-11-25: older revisions of this chain are superseded (best-effort)
      // §8.1 — link the filed quote back onto its website request / brief (best-effort: never fails the filing)
      await window.linkQuoteToRequest(data.sourceRef, { docId: docRef.id, coll, quoteNumber: data.fileName, version: data.version, total: data.total, status: data.status, byName: agentName });
      await saveCostSidecar(coll, docRef.id);   // QUOTE-COSTS — the filed quote's cost basis, stored privately
      await deleteDraftSlot();
      await deleteNamedDraft();
      await noteApplied(docRef.id);
      // Notify president so they're aware of filed quotes
      if (carried && gate.kind === 'figures') {
        // QUOTE-PRESIDENT-FIGURES-SPEC §9: filed under HIS OWN figures; the FYI says so, names the date he set them and carries no amount
        const on = gate.approvedOn ? new Date(gate.approvedOn) : null;
        const date = on && !isNaN(on) ? on.toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric' }) : 'earlier';
        const aref = window.quoteApprovalRefOf(coll, docRef.id);
        await Notifs.sendToOwner({
          title: '📋 Quote re-sent at your prices (no action)',
          body: `${agentName}: ${data.fileName} was filed under the prices you set on ${date}. No action needed.`.slice(0, 2000),
          icon: '📋', type: 'quote_carried', link: aref ? 'quote-approval/' + aref : ((coll === 'bk_quotes') ? 'bk-quotations' : 'bs-quotations')
        });
      } else if (carried) {
        // the control behind the carry (§6.6, §12): Neil is told every time, in the R style, and nothing is asked of him
        const rn = _qbRevOf(data.quoteNumber), on = gate.approvedOn ? new Date(gate.approvedOn) : null;
        const date = on && !isNaN(on) ? on.toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric' }) : 'earlier';
        await Notifs.sendToOwner({
          title: '📋 Quote revision filed (no action)',
          body: `${agentName}: ${rn ? 'R' + rn + ' of ' : ''}${data.fileName} filed under your approval of ${date}: ₱${window.fmtN2(gate.approvedTotal||0)} → ₱${window.fmtN2(payload.total||0)}. No action needed.`.slice(0, 2000),
          icon: '📋', type: 'quote_carried', link: (coll === 'bk_quotes') ? 'bk-quotations' : 'bs-quotations'
        });
      } else await Notifs.sendToOwner({
        title: '📋 Quote Filed',
        body: `${agentName} filed "${data.fileName}" for ${payload.clientName} — ₱${window.fmtN2(payload.total||0)}`,
        icon: '📋', type: 'quote_filed', link: (coll === 'bk_quotes') ? 'bk-quotations' : 'bs-quotations'
      });
      if (typeof Notifs?.success === 'function') Notifs.success(`Quote filed${version>1?` as version ${version}`:''} + client saved!`);
    } else {
      // QUOTE_APPROVAL_REQUESTED — route by company like QUOTE_FILED (v12 WS31:
      // fixes "BK quotes stranded in bs_quotes"); the approval_requests doc
      // records WHICH collection the quote lives in so the approve/return
      // handlers update the right doc.
      Object.assign(data, window.quoteStateFields('pending_approval'));
      data.reviewRequestedAt = firebase.firestore.FieldValue.serverTimestamp();
      // QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §3.1 — why it went for approval (this branch only: QUOTE_FILED and QUOTE_UPDATE never write the field).
      data.approvalWhy = _qbCleanApprovalWhy(e.data.approvalWhy);
      // the gate's reasons join the builder's sentence (§6.6): the review page and the notification say WHY it came back to Neil
      if (gateText) data.approvalWhy = _qbCleanApprovalWhy(Object.assign({ reasons: [], text: '', ticked: false }, data.approvalWhy, { text: [data.approvalWhy && data.approvalWhy.text, gateText].filter(Boolean).join(' ') }));
      // Owner 2026-12-07 — sent again after its sender withdrew it: the builder names the withdrawn doc. It must still be this user's withdrawn quote in this collection,
      // else nothing is written (the catch below tells the builder, which goes back to editable).
      let resub = null;
      if (e.data.resubmitDocId) {
        const rid = String(e.data.resubmitDocId);
        if (e.data.resubmitColl && e.data.resubmitColl !== coll) throw new Error('this quote belongs to the other company list — reopen it from the Quotes list');
        const sn = await db.collection(coll).doc(rid).get();
        const src = sn && sn.exists ? sn.data() : null;
        if (!window.QuoteWithdraw.canResubmit(src, currentUser.uid)) throw new Error('this quote is no longer a withdrawn request — reopen it from the Quotes list');
        resub = { id: rid, src };
      }
      data.clientId = await upsertClient();        // FK stamped BEFORE the quote is written
      // Owner 2026-11-25: the quote and its approval request are ONE batch (_qbFileForApproval) — never a pending quote without its request.
      const docRef = await (resub ? _qbResubmitForApproval.bind(null, coll, resub, data) : _qbFileForApproval.bind(null, coll, data))({
        type: 'bs_quote',            // legacy type value kept — readers filter on it
        quoteColl: coll,             // NEW (WS31 decision 14) — 'bk_quotes' | 'bs_quotes'
        quoteNumber: data.quoteNumber,
        clientName: data.clientName,
        total: Number(data.total) || 0,
        agentName,
        agentId: currentUser.uid,
        status: 'pending',
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      await _qbSupersedeOlder(coll, { id: docRef.id, quoteNumber: data.quoteNumber });   // owner 2026-11-25: older revisions of this chain are superseded (best-effort)
      // §8.1 — a quote sent for approval is linked too (status 'pending_approval'); best-effort, never fails the request for approval
      await window.linkQuoteToRequest(data.sourceRef, { docId: docRef.id, coll, quoteNumber: data.fileName, version: data.version, total: data.total, status: data.status, byName: agentName });
      await saveCostSidecar(coll, docRef.id);   // QUOTE-COSTS — same private store on the approval path
      await deleteDraftSlot();
      await deleteNamedDraft();
      await noteApplied(docRef.id);
      // QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §5.1 — the first entry of this quote's approval thread (the builder's own sentence says why it was sent), written
      // best-effort: a refused write (rules not deployed yet) is logged and never fails the request for approval.
      const approvalRef = window.quoteApprovalRefOf(coll, docRef.id);
      try {
        const sent = await window.QuoteThread.add({ coll, quoteId: docRef.id, q: { ...data, rootQuoteId: data.rootQuoteId || docRef.id }, kind: 'submitted',
          text: (data.approvalWhy && data.approvalWhy.text) || '', uid: currentUser.uid, name: agentName, role: currentRole });
        if (sent && sent.ok === false) console.warn('[QB bridge] approval thread entry was not saved (non-blocking)', sent.error);
      } catch (thErr) { console.warn('[QB bridge] approval thread entry failed (non-blocking)', thErr); }
      // QUOTE-PRESIDENT-FIGURES-SPEC §9: a re-send his figures were on offer for says how many lines are below the prices he set, never an amount (approvalWhy.text keeps the detailed reasons for the page)
      const figOffered = gate.mode === 'approve' && gate.offered === true;
      await Notifs.sendToOwner({
        title: resub ? '📤 Quote sent again for approval' : '📤 Quote Awaiting Approval',
        body: (resub ? `${agentName} edited and sent "${data.quoteNumber}" again for ${data.clientName} — ₱${window.fmtN2(data.total||0)} — please review.` : figOffered
          ? `${agentName} submitted "${payload.quoteNumber}" for ${payload.clientName} — please review.${gate.figures ? _qbFiguresNote(gate) : ''}`
          : `${agentName} submitted "${payload.quoteNumber}" for ${payload.clientName} — ₱${window.fmtN2(payload.total||0)} — please review.${gateText ? ' ' + gateText : ''}`).slice(0, 2000),
        icon: '📤', type: 'quote_review_request', link: approvalRef ? 'quote-approval/' + approvalRef : 'approvals'
      });
      // The shell owns the link (D5): the doc id exists only here. Remembered for the builder's "Pending Approval" badge (QB_SHOW_APPROVAL_LINK).
      window._qbLastApproval = { coll, id: docRef.id, quoteNumber: data.fileName, clientName: data.clientName };
      if (typeof Notifs?.success === 'function') Notifs.success('Sent for approval!');
      try { window.showQuoteApprovalLink(window._qbLastApproval); } catch (linkErr) { console.warn('[QB bridge] approval link modal failed (non-blocking)', linkErr); }
    }
  } catch(err) {
    console.error('[QB bridge]', err);
    // Fable review F3 (2026-11-20): a failed write must never be silent. 2026-12-06: the builder is told to undo FILED / Pending.
    const msg = (err && (err.message || err.code)) || 'unknown error';
    try { Notifs.showToast('The quote was NOT saved: ' + msg + '. Try again, or tell Neil.', 'error'); } catch (_) {}
    try { (e.source || document.getElementById('qb-frame')?.contentWindow)?.postMessage({ type: 'QUOTE_SUBMIT_FAILED', kind: type, message: msg }, window.location.origin); } catch(_) {}
  }
});

// QUOTE-APPROVAL-LINK-SPEC-2026-11-20 §5.1 — the "Approval link" window: shown right after Send for approval (the bridge above), from the builder's Pending Approval
// badge (QB_SHOW_APPROVAL_LINK) and from the Quotes list cards (window.bindQuoteApprovalButtons, js/screens/sales.js). info = { coll, id, quoteNumber, clientName }.
// The link comes from window.quoteApprovalUrl (js/config.js: collection allowlist + id pattern, '' for anything else) and the ready-to-paste message carries NO amount
// (D11: the page shows it, and a chat preview stays free of prices). The shell owns this window, not the builder iframe (D5): only the shell knows the new doc id,
// one window serves both companies and both builder modes, and navigator.share runs in the top window. Every id is looked up inside the modal's own node.
// "Open review page" does NOT call closeModal() first: closeModal() is history.back(), which would land after navigateTo's own history write and take the user back
// to the builder; navigateTo tears the open overlays down itself (Overlay.clearAll).
// Owner 2026-12-07 ("cancel request for approval, then edit, then submit for approval") — the sender takes a request back while it still waits. ONE transaction: the quote
// must still be theirs and pending (window.QuoteWithdraw.canWithdraw), then the quote and its pending approval_requests become 'withdrawn' (it leaves the President's
// list at once). Then, best-effort: a 'withdrawn' thread entry, a "no action" note to the President, and the builder (if open on it) is told it can be edited again.
// opts.edit: open it in the builder afterwards. -> true when withdrawn.
window.withdrawQuoteApproval = async function (coll, id, opts) {
  opts = opts || {};
  const QW = window.QuoteWithdraw;
  if (!QW || !id || !window.QUOTE_COLLECTIONS.includes(coll) || !currentUser) return false;
  const ok = await window.confirmDialog({ title: 'Withdraw the request for approval?',
    message: 'It leaves the President\'s list. You can then edit the quote and send it again. It keeps the same number.', confirmLabel: 'Withdraw request' });
  if (!ok) return false;
  const uid = currentUser.uid, agentName = userProfile?.displayName || currentUser.email || '';
  const FV = firebase.firestore.FieldValue;
  const qRef = db.collection(coll).doc(String(id));
  let q = null;
  try {
    // this quote's pending requests (a sender reads only their own, so the query names agentId); read before the transaction, re-read inside it
    let reqs = [];
    try {
      const rs = await db.collection('approval_requests').where('quoteId', '==', String(id)).where('agentId', '==', uid).get();
      reqs = QW.requestsToClose(String(id), coll, rs.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (rqErr) { console.warn('[withdraw] could not read the approval requests (the quote is still withdrawn)', rqErr); }
    q = await db.runTransaction(async t => {
      const sn = await t.get(qRef);
      const cur = sn.exists ? sn.data() : null;
      if (!QW.canWithdraw(cur, uid)) { const er = new Error('not pending'); er.code = 'not-pending'; throw er; }
      const rsn = await Promise.all(reqs.map(r => t.get(db.collection('approval_requests').doc(r.id))));
      t.update(qRef, QW.quotePatch(FV.serverTimestamp(), uid));
      rsn.forEach(r => { if (r.exists && (r.data() || {}).status === 'pending') t.update(r.ref, QW.requestPatch(FV.serverTimestamp(), uid)); });
      return cur;
    });
  } catch (err) {
    if (err && err.code === 'not-pending') Notifs.showToast('This quote is no longer waiting for approval (or it is not yours), so there is nothing to withdraw.', 'error');
    else Notifs.showToast('Could not withdraw: ' + ((err && (err.message || err.code)) || 'unknown error'), 'error');
    return false;
  }
  if (typeof dbCacheInvalidate === 'function') { dbCacheInvalidate('approvals-pending:approval_requests-pending'); dbCacheInvalidate('all-quotes'); }
  if (window._qbLastApproval && window._qbLastApproval.id === String(id)) window._qbLastApproval = null;
  const no = String(q.fileName || q.quoteNumber || ''), client = String(q.clientName || '');
  try {
    const sent = await window.QuoteThread.add({ coll, quoteId: String(id), q: { ...q, rootQuoteId: q.rootQuoteId || String(id) }, kind: 'withdrawn',
      text: 'Withdrew the request to edit the quote.', uid, name: agentName, role: currentRole });
    if (sent && sent.ok === false) console.warn('[withdraw] thread entry not saved (non-blocking)', sent.error);
  } catch (thErr) { console.warn('[withdraw] thread entry failed (non-blocking)', thErr); }
  try {
    const aref = window.quoteApprovalRefOf(coll, String(id));
    await Notifs.sendToOwner({ title: '↩️ Approval request withdrawn (no action)',
      body: `${agentName} withdrew "${no}"${client ? ' for ' + client : ''} to edit it. It comes back to you when it is sent again. No action needed.`.slice(0, 2000),
      icon: '↩️', type: 'quote_withdrawn', link: aref ? 'quote-approval/' + aref : 'approvals' });
  } catch (nErr) { console.warn('[withdraw] the note to the President failed (non-blocking)', nErr); }
  // a builder open on this quote (it was just sent from it, or reopened) becomes editable again and will send it back as the same quote
  try { document.getElementById('qb-frame')?.contentWindow?.postMessage({ type: 'QUOTE_WITHDRAWN', docId: String(id), collection: coll, quoteNumber: String(q.quoteNumber || '') }, window.location.origin); } catch (_) {}
  Notifs.showToast('Request withdrawn. Edit the quote, then send it for approval again.', 'success');
  if (opts.edit) await window.reopenQuoteFromDoc(coll, String(id), coll === 'bk_quotes' ? 'bk-quote-builder' : 'bs-quote-builder');
  else if (typeof opts.onDone === 'function') opts.onDone();
  return true;
};
window.showQuoteApprovalLink = function (info) {
  info = info || {};
  const url = window.quoteApprovalUrl(info.coll, info.id);
  if (!url) { Notifs.showToast('This quote has no approval link.', 'error'); return; }
  const ref = window.quoteApprovalRefOf(info.coll, info.id);
  const no = String(info.quoteNumber || '').trim(), client = String(info.clientName || '').trim();
  const msg = 'Quote ' + no + ' for ' + (client || 'the client') + ' needs your approval: ' + url;
  const canShare = !!(window.navigator && typeof navigator.share === 'function');
  const fld = 'width:100%;padding:10px 12px;border:1.5px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text);font-size:12px';
  openModal('Approval link', `
    <p style="font-size:13px;color:var(--text-2);margin-bottom:12px">Sent to the President for approval. <strong>${escHtml(no || 'This quote')}</strong>${client ? ' for <strong>' + escHtml(client) + '</strong>' : ''}.</p>
    <label for="qal-url" style="font-size:12px;font-weight:600;display:block;margin-bottom:4px">Approval link</label>
    <div style="display:flex;gap:8px;align-items:center">
      <input id="qal-url" readonly value="${escHtml(url)}" style="flex:1;min-width:0;${fld}" onclick="this.select()"/>
      <button type="button" class="btn-primary btn-sm" id="qal-copy" style="white-space:nowrap">Copy link</button>
    </div>
    ${canShare ? '<div style="margin-top:10px"><button type="button" class="btn-secondary btn-sm" id="qal-share">Share…</button></div>' : ''}
    <label for="qal-msg" style="font-size:12px;font-weight:600;display:block;margin:14px 0 4px">Ready to paste</label>
    <textarea id="qal-msg" readonly rows="3" style="${fld};resize:vertical" onclick="this.select()">${escHtml(msg)}</textarea>
    <div style="margin-top:8px"><button type="button" class="btn-secondary btn-sm" id="qal-copy-msg">Copy message</button></div>
    <p style="font-size:11px;color:var(--text-muted);margin-top:14px">Send this link to the President by Messenger or Viber. He opens it, sees the whole quote, and can approve, return or comment.</p>
    <p style="font-size:11px;color:var(--text-muted);margin-top:8px">Need to change something first? <strong>Withdraw request</strong> takes it back from the President; edit the quote, then send it again (same number).</p>
  `, `<button type="button" class="btn-primary" id="qal-open">Open review page</button><button type="button" class="btn-secondary" id="qal-withdraw">Withdraw request</button><button type="button" class="btn-secondary" id="qal-done">Done</button>`);
  const root = document.getElementById('modal-box') || document;
  const copy = async (inp, btn, label) => {
    try { await navigator.clipboard.writeText(inp.value); } catch (_) { try { inp.select(); document.execCommand('copy'); } catch (__) {} }
    const old = btn.textContent; btn.textContent = '✓ Copied'; setTimeout(() => { btn.textContent = old; }, 1600);
    Notifs.showToast(label, 'success');
  };
  root.querySelector('#qal-copy')?.addEventListener('click', () => copy(root.querySelector('#qal-url'), root.querySelector('#qal-copy'), 'Approval link copied'));
  root.querySelector('#qal-copy-msg')?.addEventListener('click', () => copy(root.querySelector('#qal-msg'), root.querySelector('#qal-copy-msg'), 'Message copied'));
  root.querySelector('#qal-share')?.addEventListener('click', async () => {
    try { await navigator.share({ title: 'Quote ' + no + ' for approval', text: msg, url }); } catch (_) { /* cancelled — ignore */ }
  });
  root.querySelector('#qal-open')?.addEventListener('click', () => { navigateTo('quote-approval', { subtab: ref }); });
  root.querySelector('#qal-done')?.addEventListener('click', () => { closeModal(); });
  // owner 2026-12-07: take it back to edit. The modal closes first; withdrawQuoteApproval asks, checks it is still yours and pending, and tells an open builder.
  root.querySelector('#qal-withdraw')?.addEventListener('click', () => { closeModal(); setTimeout(() => { window.withdrawQuoteApproval(info.coll, info.id, { onDone: info.onDone }); }, 0); });
};

// QUOTE-TEMPLATES-SPEC.md — native picker for the Sales quote-template
// library (quote_templates collection). Opened from the QUOTE_REQUEST_TEMPLATES
// bridge branch above. "Use" pushes the template's (already client-stripped)
// editableState straight into the still-open builder iframe as LOAD_TEMPLATE;
// "Delete" is limited to the template's own creator or an admin (president/
// manager/secretary — mirrors firestore.rules' isAdmin()).
function _qtTimeAgo(ts) {
  if (!ts) return '';
  const date = ts.toDate ? ts.toDate() : new Date(ts);
  const diff = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}
async function openQuoteTemplatesPicker() {
  // Skeleton, not a "Loading…" text sink (v14.0.68). This call site already
  // does the right structural thing — it pushes the window SYNCHRONOUSLY and
  // fills the body when the read lands, so the window exists in the tap frame
  // instead of after a round trip — but it announced that wait with centred
  // text, which reads as an error/empty state and gives no hint of the shape
  // that is coming. skeletonHtml('rows') matches what renderList() actually
  // paints (a vertical stack of template cards) and is the same primitive every
  // other async screen uses (js/ui-states.js). Purely how it appears while
  // loading — the loaded output is byte-identical.
  const panel = window.openPage('📋 Quote Templates', window.skeletonHtml('rows'));
  const bodyEl = panel.querySelector('.page-panel-body');
  let docs = [];
  try {
    const snap = await dbCachedGet('quote-templates', () => db.collection('quote_templates').orderBy('createdAt', 'desc').get(), 30000);
    docs = (snap && snap.docs) || [];
  } catch (err) {
    console.warn('[quote templates] list fetch failed', err);
    docs = [];
  }
  if (!bodyEl.isConnected) return; // panel was dismissed while the fetch was in flight

  const renderList = () => {
    if (!docs.length) {
      bodyEl.innerHTML = `<div class="empty-state">${emojiIcon('📋', 32)}<div>No templates yet — build a quote and tap 💾 Save as Template.</div></div>`;
      return;
    }
    const canAdminDelete = ['president', 'manager', 'secretary'].includes(currentRole);
    bodyEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;padding:4px">${docs.map(d => {
      const t = d.data() || {};
      const mine = t.createdBy === currentUser.uid;
      const canDelete = mine || canAdminDelete;
      const coColor = t.co === 'BS' ? 'var(--purple,#8E44AD)' : 'var(--accent)';
      return `<div class="card" data-tpl-row="${escHtml(d.id)}" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px">
        <div style="min-width:0;flex:1">
          <div style="font-weight:700;font-size:14px">${escHtml(t.name || 'Untitled template')}
            <span class="badge" style="margin-left:6px;font-size:10px;background:${coColor};color:#fff;padding:2px 6px;border-radius:4px">${escHtml(t.co || 'BK')}</span>
          </div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px">${Number(t.itemCount || 0)} item${t.itemCount === 1 ? '' : 's'} · ${escHtml(t.createdByName || '')} · ${escHtml(_qtTimeAgo(t.createdAt))}</div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button class="btn-primary btn-sm" data-use-tpl="${escHtml(d.id)}">Use</button>
          ${canDelete ? `<button class="btn-danger btn-sm" data-del-tpl="${escHtml(d.id)}">Delete</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
    window.lucide?.createIcons({ nodes: [bodyEl] });

    bodyEl.querySelectorAll('[data-use-tpl]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-use-tpl');
        const t = docs.find(d => d.id === id)?.data();
        if (!t || !t.editableState) { Notifs.showToast('Template data missing.', 'error'); return; }
        const frame = document.getElementById('qb-frame');
        if (!frame?.contentWindow) { Notifs.showToast('Quote Builder is not open.', 'error'); return; }
        try { frame.contentWindow.postMessage({ type: 'LOAD_TEMPLATE', payload: { state: t.editableState } }, window.location.origin); }
        catch (_) {}
        window.closeModal();
      });
    });
    bodyEl.querySelectorAll('[data-del-tpl]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-del-tpl');
        const t = docs.find(d => d.id === id)?.data();
        const ok = await window.confirmDialog({ title: 'Delete template?', message: `Delete "${(t && t.name) || 'this template'}"? This can't be undone.`, danger: true, confirmLabel: 'Delete' });
        if (!ok) return;
        try {
          await db.collection('quote_templates').doc(id).delete();
          if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate('quote-templates');
          window.logAudit && window.logAudit('delete', 'quote_template', id, { name: t?.name || '' });
          Notifs?.success ? Notifs.success('Template deleted.') : Notifs?.showToast?.('Template deleted.');
          docs = docs.filter(d => d.id !== id);
          renderList();
        } catch (err) {
          Notifs?.showToast && Notifs.showToast('Delete failed: ' + (err.message || err.code), 'error');
        }
      });
    });
  };
  renderList();
}

// One-click, idempotent: moves bs_quotes docs misfiled with company:'BK' (the old
// QUOTE_APPROVAL_REQUESTED hardcode) into bk_quotes, PRESERVING each doc id so
// sales_orders.quoteId / approval_requests.quoteId / clients joins stay valid.
// company:'PT' rows are deliberately NOT moved (bs_quotes is the PARTNER bucket).
// Nothing analogous exists for company:'BI' (Barro Industries): that identity was
// added after quote filing was routed through window.quoteCollectionFor, so a BI
// quote has never had a path into bs_quotes to be stranded in.
window.migrateStrandedBKQuotes = async function () {
  const FV = firebase.firestore.FieldValue;
  const out = { moved: 0, reqsPatched: 0 };
  const snap = await db.collection('bs_quotes').where('company', '==', 'BK').get();
  for (const d of snap.docs) {
    await db.collection('bk_quotes').doc(d.id).set({ ...d.data(),
      migratedFrom: 'bs_quotes', migratedAt: FV.serverTimestamp() });
    const reqs = await db.collection('approval_requests').where('quoteId', '==', d.id).get().catch(() => ({ docs: [] }));
    for (const r of reqs.docs) { await r.ref.update({ quoteColl: 'bk_quotes' }); out.reqsPatched++; }
    await db.collection('bs_quotes').doc(d.id).delete();   // copy-first ordering: a crash mid-loop leaves a duplicate (re-run cleans it), never a loss
    out.moved++;
  }
  if (typeof dbCacheInvalidate === 'function') dbCacheInvalidate('all-quotes');
  return out;
};

// ── Service Worker ────────────────────────────────
// A new SW is installed in the background whenever CACHE_VER bumps. Rather than
// swapping code out from under a live session (silent mid-session breakage — H14),
// we let it sit "waiting" and prompt the user to reload — unless nobody's signed
// in yet (login screen), in which case there's no session to disrupt.
// No "update available" banner (owner preference). New versions apply silently
// at the login screen (no session to disrupt); mid-session, the new SW simply
// waits and activates on the next natural full load — the network-first strategy
// already serves fresh JS/CSS on navigation, so the user is never nagged and
// never interrupted by a forced mid-work reload.
let _swReloading = false; // set only when WE trigger a silent login-screen apply
function _atLoginScreen() {
  // "No session to disrupt": the login screen, the splash that precedes it, or the public
  // website (a silent SW apply reloads a visitor at most once per deploy). PUBLIC-WEBSITE-SPEC.md §5.2.
  const v = document.documentElement.getAttribute('data-view');
  return v === 'login' || v === 'site' || v === 'boot';
}
// Re-audit 2026-08-03 (item d) — "Mid-session: do nothing" above meant a
// long-lived kiosk session (up to the 10-day AUTO_LOGOUT_MS window, per
// firebase-config.js's LOCAL auth persistence) that never revisits the login
// screen NEVER got a chance to apply a waiting update — the ONLY apply path
// was gated behind _atLoginScreen(). This adds a small, non-blocking,
// dismissible pill for that case: tap to apply+reload now, or ignore and it
// still applies silently next time the login screen IS reached. Never
// auto-reloads on its own — same "never interrupt a mid-task user" intent the
// v14: mid-session SW-update PILL removed (owner: no update banner —
// silent updates, standing preference from commit c554c09). Updates apply
// silently on the next login-screen visit / reload; no mid-session prompt.
// ── 2026-08-07 — SILENT AUTO-APPLY AT A SAFE MOMENT (owner-chosen) ──────────
// The login-screen-only rule above left a real hole, and it cost a full day:
// Pages deploys had ALSO been failing silently, and once that was fixed the
// owner's browser was still running a build EIGHT versions old. Firebase auth
// uses 10-day LOCAL persistence so background push survives, so a signed-in user
// can go days without ever seeing the login screen — the only apply path there
// was. Three separate fixes for a reported mobile defect were debugged at length
// while never actually running on his device.
// The standing preference (commit c554c09) is NO BANNER, and that stands. The
// remedy is not to nag but to apply at a moment where a reload costs nothing:
// when the app is HIDDEN. Reloading a backgrounded tab is invisible — the user
// returns to the new version with no interruption and nothing to dismiss.
// Guarded so it can never eat work in progress: nothing applies while any
// overlay/panel/modal is open, or while a composer or textarea holds typed text.
// When neither holds, the update simply waits for the next hidden moment.
function _swWorkInProgress() {
  try {
    const st = window.Overlay && window.Overlay._stack;
    if (Array.isArray(st) && st.length) return true;        // a panel/modal/dialog is open
  } catch (_) {}
  try {
    // Typed-but-unsent text is the other thing a reload would destroy. Only
    // free-text sinks — filters and selects carry values constantly and are
    // reconstructed on load, so they must not block an update forever.
    const sinks = document.querySelectorAll('textarea, [contenteditable="true"]');
    for (const el of sinks) {
      // getClientRects(), NOT offsetParent: offsetParent is null for any
      // position:fixed element, and this app's composers live inside fixed
      // panels — an offsetParent check silently skipped exactly the fields
      // worth protecting. (Caught by the verification harness for this change.)
      if (!el.getClientRects().length) continue;             // genuinely not on screen
      const v = (el.value != null ? el.value : el.textContent) || '';
      if (v.trim()) return true;
    }
  } catch (_) {}
  return false;
}
function _swApplyWaiting(reg) {
  if (!reg || !reg.waiting || !navigator.serviceWorker.controller) return false;
  _swReloading = true;                                       // controllerchange below reloads us
  reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  return true;
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(reg => {
    // A new SW that finished installing before this page loaded is already waiting.
    if (reg.waiting && navigator.serviceWorker.controller && _atLoginScreen()) {
      _swApplyWaiting(reg);                                  // no session to disrupt
    }
    reg.addEventListener('updatefound', () => {
      const newWorker = reg.installing;
      if (!newWorker) return;
      newWorker.addEventListener('statechange', () => {
        // installed + already controlled → an UPDATE (not first install).
        if (newWorker.state === 'installed' && navigator.serviceWorker.controller && _atLoginScreen()) {
          _swReloading = true;
          newWorker.postMessage({ type: 'SKIP_WAITING' });   // silent apply, login screen
        }
        // else mid-session: left waiting for the hidden-tab apply below. Still
        // no banner, still no forced mid-work reload.
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        // Back in front: ask the network whether a newer build exists, so the
        // next time this tab is hidden there is something ready to apply. This
        // is what makes a deploy reachable the same day instead of whenever a
        // login screen next happens to appear.
        reg.update().catch(() => {});
        return;
      }
      // Hidden — the safe moment. Apply only if nothing is in progress.
      if (reg.waiting && !_swWorkInProgress()) _swApplyWaiting(reg);
    });
  }).catch(console.warn);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Reload only for an apply WE triggered (login screen, or the hidden-tab
    // path above). A controllerchange we did not initiate — e.g. a waiting SW
    // activating because another tab closed — must never force-reload a user
    // who may be mid-task.
    if (_swReloading) location.reload();
  });
}
