const functions = require('firebase-functions');
const admin     = require('firebase-admin');
const crypto    = require('crypto');
// CLIENT-PORTAL-CHIBABS-SPEC.md §7.1/§7.2 — pure helpers for the four portal
// callables appended at the end of this file. Zero Firebase deps, so it is
// also required directly (no emulator) by tests/client-portal.test.mjs.
const portal    = require('./portal-core');
// CLIENT-INFO-REQUEST-SPEC.md §2.0 — pure helpers for the five cir* callables
// appended at the end of this file. Zero Firebase deps (like portal-core),
// so it is also required directly (no emulator) by
// tests/client-info-request.test.mjs.
const cir       = require('./cir-core');
// PUBLIC-QUOTE-REQUEST-SPEC.md §5.0 — pure helpers for the four qr* callables
// appended at the end of this file (intake / item validation, the server-side
// estimate, the response key set). Zero Firebase deps, so it is also required
// directly (no emulator) by tests/quote-request.test.mjs. It pulls in
// ./pricing-core (the Quote Builder's pricing math, byte-mirrored from
// js/pricing-core.js), ./qr-def (the shared definitions) and ./qr-published.json
// (the generated allowlist of published product ids).
const qr        = require('./qr-core');
// STATUS.md Open ruling #13 — pure authorization/shape helpers for the
// createStaffAccount callable below. Zero Firebase deps; required directly by
// tests/staff-account.test.mjs.
const staff     = require('./staff-core');
admin.initializeApp();

// v14 re-audit fix — real per-sender enforcement (see the block inside
// sendPushOnNotification below). Kept in its OWN bucket collection
// (notif_push_quota), separate from sendNotificationQuota's observe-only
// notif_quota bucket further down this file — both functions trigger on the
// SAME onCreate event, and Cloud Functions gives no ordering guarantee
// between two independent triggers on one document, so sharing one counter
// would double-count every notification.
const NOTIF_PUSH_QUOTA_PER_HOUR = 200;

/**
 * Fires whenever a notification doc is written to notifications/{uid}/items/{itemId}.
 * Looks up the user's FCM token and sends a device push.
 */
exports.sendPushOnNotification = functions
  .region('asia-east1')
  .firestore
  .document('notifications/{uid}/items/{itemId}')
  .onCreate(async (snap, context) => {
    const { uid } = context.params;
    const raw = snap.data() || {};

    // Defensive coercion/clamping: a forged or oversized notification doc
    // must not spam users or push an oversized FCM payload. Coerce to strings,
    // clamp to sane lengths, and treat an empty title+body as malformed.
    const asStr = (v) => (v == null ? '' : String(v));
    const title  = asStr(raw.title).slice(0, 200);
    const body   = asStr(raw.body).slice(0, 1000);
    const type   = asStr(raw.type).slice(0, 64);
    const link   = asStr(raw.link).slice(0, 300);
    const chatId = asStr(raw.chatId).slice(0, 200);
    const taskId = asStr(raw.taskId).slice(0, 200);
    const meetingId = asStr(raw.meetingId).slice(0, 200);

    // Malformed doc (no real content) — nothing worth pushing.
    if (!title.trim() && !body.trim()) {
      console.warn('[FCM] Skipping malformed notification (empty title and body) for', uid);
      return null;
    }

    // v14 re-audit fix — REAL enforcement of the per-sender send rate, not
    // just an observed warning (sendNotificationQuota further down this file
    // logs but never blocked anything). A signed-in account attributed via
    // senderUid that blows past a sane per-hour rate has THIS notification
    // deleted and its push skipped — stopping a real-device push-bomb of
    // another user. senderUid is optional/attacker-omittable on the doc
    // itself (system/scheduled sends never set it), so this only throttles
    // attributed sends; every real client call site (js/notifications.js
    // send/sendToDept/sendToAll/sendToOwner) always includes it when the
    // caller has a live session, which is the case for any account capable of
    // triggering this in the first place. Fails OPEN on a bucket-read/write
    // error — a quota-check bug must never block a legitimate push.
    const senderUid = raw.senderUid || raw.fromUid || raw.createdBy || raw.senderId || raw.authorUid || null;
    if (senderUid) {
      try {
        const hourBucket = manilaDate().replace(/-/g, '') + '_' + new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCHours();
        const bucketRef = admin.firestore().collection('notif_push_quota').doc(`${senderUid}_${hourBucket}`);
        const count = await admin.firestore().runTransaction(async (tx) => {
          const doc = await tx.get(bucketRef);
          const next = (doc.exists ? (doc.data().count || 0) : 0) + 1;
          tx.set(bucketRef, {
            senderUid, hourBucket, count: next,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          }, { merge: true });
          return next;
        });
        if (count > NOTIF_PUSH_QUOTA_PER_HOUR) {
          console.warn(`[sendPushOnNotification] sender ${senderUid} exceeded push quota (${count}/${NOTIF_PUSH_QUOTA_PER_HOUR} in ${hourBucket}) — blocking push and removing notification ${uid}/${context.params.itemId}`);
          await snap.ref.delete().catch(() => {});
          await admin.firestore().collection('system_health').doc('sendPushOnNotification').set({
            job: 'sendPushOnNotification',
            lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
            lastStatus: 'warn',
            errors: 0, notified: 0,
            label: `sender ${senderUid} blocked at ${count}/${NOTIF_PUSH_QUOTA_PER_HOUR} in ${hourBucket} (enforced)`
          }, { merge: true }).catch(() => {});
          return null;
        }
      } catch (e) {
        console.error('[sendPushOnNotification] quota check failed (failing open):', e.message);
      }
    }

    // Collapse tag: bursts of the same "kind" of push should collapse into one
    // OS notification instead of stacking N of them. Default is per-type
    // ('deadline', 'low_stock', ...). Chat messages are the obvious exception —
    // different conversations must stack separately, so tag by chatId when
    // present. The SW (firebase-messaging-sw.js) uses data.tag verbatim.
    const tag = chatId ? `chat-${chatId}` : (type.trim() || 'general');

    // v14 wave5 M4: per-conversation mute — a chat push is skipped when the
    // recipient has muted that conversation (conversations/{chatId}.mutedBy[uid]).
    // Best-effort: a failed/missing conv read never blocks the push.
    if (chatId && type === 'chat_message') {
      try {
        const conv = await admin.firestore().collection('conversations').doc(chatId).get();
        if (conv.exists && conv.data().mutedBy && conv.data().mutedBy[uid] === true) {
          console.log('[FCM] Skipping muted-conversation push for', uid, 'conv', chatId);
          return null;
        }
      } catch (e) { /* fall through — deliver rather than silently drop */ }
    }

    const userDoc = await admin.firestore().collection('users').doc(uid).get();
    if (!userDoc.exists) return null;
    const fcmToken = userDoc.data().fcmToken;
    if (!fcmToken) return null;

    const { itemId } = context.params;
    // DATA-ONLY message — no top-level `notification` block.
    //
    // If a `notification` block is present, the FCM web SDK auto-displays a
    // notification AND firebase-messaging-sw.js's onBackgroundMessage ALSO
    // calls showNotification() → the same alert rendered twice per delivery.
    // FCM is at-least-once, so redeliveries multiplied that into the
    // "same notif up to 5x" the user was seeing on mobile. Sending data-only
    // makes the service worker the single render path; it dedupes by notifId.
    const message = {
      token: fcmToken,
      data: {
        // BRAND MIRROR — window.BRAND.name in js/config.js (keep in sync by hand;
        // this deploys separately via `cd functions && npm run deploy`).
        title:   title.trim() || 'Barro Industries',
        body:    body.trim()  || 'You have a new notification.',
        type:    type.trim()  || 'general',
        notifId: itemId,               // unique per notification doc — SW dedupes on this
        uid:     uid,
        // Everything the SW needs for click-through — data-only messages mean
        // the SW owns display AND click handling, so the deep-link target and
        // collapse tag both have to ride in `data` (no top-level `notification`
        // block; see the comment above on why that must stay true).
        link:    link,                 // in-app nav target, e.g. 'projects-lifecycle', 'dept:Sales' — same string js/notifications.js already writes on the doc
        chatId:  chatId,               // present for chat message notifs — lets the SW/app open the right conversation
        taskId:  taskId,               // present for task/deadline notifs
        meetingId: meetingId,          // present for meeting invites/reminders — opens the ONE meeting, not the month
        tag:     tag,                  // OS-level collapse key: per-type by default, per-conversation for chat
      },
      webpush: {
        headers: { Urgency: 'high' },
        fcmOptions: { link: '/' }
      }
    };

    try {
      await admin.messaging().send(message);
    } catch (err) {
      if (err.code === 'messaging/registration-token-not-registered' ||
          err.code === 'messaging/invalid-registration-token') {
        // Stale/invalid token — remove it so we don't keep retrying
        await admin.firestore()
          .collection('users').doc(uid)
          .update({ fcmToken: admin.firestore.FieldValue.delete() });
      } else {
        // Re-throw transient errors (network, quota) so Cloud Functions
        // retries with its built-in exponential backoff
        console.error('[FCM] Send error:', err.code, err.message);
        throw err;
      }
    }
    return null;
  });

// ──────────────────────────────────────────────────────────────────────────
//  PLACEHOLDER ADOPTION SAFETY (v14 re-audit ROUND 2 — CRITICAL)
//
//  createUserDocOnAuthCreate below runs on the Admin SDK, so it bypasses every
//  rule in firestore.rules. Its "claim an approved signup placeholder" path used
//  to trust two things it should never have trusted:
//    • that a users doc carrying `pendingPasswordSetup: true` IS a placeholder,
//    • and that whatever role/departments that doc carries may be copied
//      verbatim onto the brand-new account (`t.set(userRef, { ...p, ... })`).
//
//  It does not take a forged placeholder to break that. An attacker CONVERTS a
//  live one: any isAdmin() (manager OR Corporate Secretary) could update the
//  PRESIDENT's users doc with { email:'attacker@…', pendingPasswordSetup:true }
//  — role/department/employeeId untouched, so the rules' privileged-field freeze
//  passed — then register a Firebase Auth account at that address (Email/Password
//  is enabled and the web apiKey is public, js/firebase-config.js). This trigger
//  then copied role:'president' onto the attacker's uid, syncUserClaims stamped
//  it into the Auth custom claims storage.rules trusts, and `t.delete(pendingRef)`
//  DESTROYED the real President's users doc — taking the force-logout switch,
//  finance_delete_requests, finance_periods and ~40 delete rules with it.
//  firestore.rules now freezes both fields, but that alone is not sufficient:
//  a privileged doc whose email has no matching Auth account could still be
//  claimed, and the rules cannot constrain the Admin SDK at all. This is the
//  load-bearing half.
//
//  WHAT ACTUALLY DISTINGUISHES A PLACEHOLDER FROM A LIVE ACCOUNT
//  A live account's users doc is ALWAYS keyed by its Firebase Auth uid — every
//  writer does users.doc(<authUid>).set(...): createStaffAccount (Invite Team
//  Member / Create Worker Account — it picks the uid itself and writes the doc
//  just before the Auth account) and both paths of this function. The ONLY writer
//  of a placeholder, signupApprove (js/svc-approvals.js), uses
//  users.doc() — a random Firestore auto-ID with no Auth account behind it —
//  and hardcodes role:'employee', departments:[], no `uid` field.
//  So the authoritative, UNFORGEABLE test is: does an Auth account exist whose
//  uid equals the candidate doc's ID? An attacker cannot arrange one —
//  createUserWithEmailAndPassword mints a random uid; only the Admin SDK may
//  choose one. Everything else below is corroborating shape.
//
//  Fails CLOSED: an unreadable/erroring Auth lookup is treated as "this IS a
//  live account". Worst case a genuine placeholder goes unclaimed and the person
//  gets a fresh default doc alongside it — visible, and fixable by hand. The
//  other direction is an unrecoverable account takeover.
// ──────────────────────────────────────────────────────────────────────────

// Roles a signup-approval placeholder may legitimately carry. signupApprove only
// ever writes 'employee'; 'agent' is allowed for headroom. Deliberately mirrors
// the non-senior isAdmin() create allowlist in firestore.rules, so a placeholder
// that a non-president could not have CREATED is never adopted either.
const PLACEHOLDER_ADOPTABLE_ROLES = ['employee', 'agent'];
// Finance/Design membership grants canFinance()/canDesign() in firestore.rules
// and department claims in storage.rules — same freeze the create rule applies.
// 'Ventures' added 2026-08-08 — it must stay in step with
// noPrivilegedDeptOnCreate() in firestore.rules. A placeholder that could not
// legitimately have been CREATED carrying a privileged department must not be
// ADOPTED carrying one either, or the claim path becomes the way around the rule.
// 'IT' added 2026-08-09 alongside noPrivilegedDeptOnCreate() in firestore.rules.
// These two lists MUST stay identical: a placeholder that could not legitimately
// have been CREATED carrying a privileged department must not be ADOPTED carrying
// one either, or the claim path becomes the way around the rule.
const PLACEHOLDER_PRIVILEGED_DEPTS = ['Finance', 'Design', 'Ventures', 'IT'];
// Explicit copy allowlist. The old code spread the whole doc ({ ...p }), which
// would carry ANY field an attacker had parked on it — hrManagedAccount,
// username, removed, salary — onto the new account. Only these are adopted;
// role and departments are handled separately and validated, never spread.
const PLACEHOLDER_COPY_FIELDS = [
  'displayName', 'phone', 'title', 'company', 'employeeId', 'photoUrl', 'startDate'
];

/**
 * Returns null when `data` is a genuine unclaimed placeholder that is safe to
 * adopt and delete, or a human-readable reason string when it is not.
 * `hasAuthAccount` must be TRUE unless it has been positively established that
 * no Firebase Auth account exists with this doc's ID.
 */
function placeholderRejectReason(data, hasAuthAccount) {
  if (!data) return 'document no longer exists';
  if (data.pendingPasswordSetup !== true) return 'not flagged pendingPasswordSetup';
  // ── the load-bearing check ──
  if (hasAuthAccount) return 'doc ID is a live Firebase Auth uid — this is a real account, not a placeholder';
  // corroborating shape: none of these appear on a signupApprove placeholder,
  // and each of them means a real account flow wrote this doc
  if (typeof data.uid === 'string' && data.uid) return 'doc carries a uid field (written by a real-account flow)';
  if (data.claimedAt) return 'already claimed once';
  if (data.createdVia) return 'createdVia is set (minted by an account flow)';
  if (data.hrManagedAccount) return 'hrManagedAccount is set (worker login account)';
  if (data.username) return 'username is set (worker login account)';
  if (data.removed === true) return 'account is offboarded';
  const role = typeof data.role === 'string' && data.role ? data.role : 'employee';
  if (!PLACEHOLDER_ADOPTABLE_ROLES.includes(role)) {
    return `role '${role}' is not adoptable (a placeholder is only ever created as ${PLACEHOLDER_ADOPTABLE_ROLES.join('/')})`;
  }
  const depts = Array.isArray(data.departments) ? data.departments : [];
  const legacyDept = typeof data.department === 'string' ? data.department : '';
  if (depts.some(d => PLACEHOLDER_PRIVILEGED_DEPTS.includes(d)) ||
      PLACEHOLDER_PRIVILEGED_DEPTS.includes(legacyDept)) {
    return 'carries a privileged department (Finance/Design)';
  }
  return null;
}

/** Build the adopted users doc from an explicit allowlist — never a spread. */
function buildAdoptedUserDoc(p, uid, email, FieldValue) {
  const out = {
    uid,
    email: email || p.email || '',
    role: (typeof p.role === 'string' && PLACEHOLDER_ADOPTABLE_ROLES.includes(p.role)) ? p.role : 'employee',
    departments: Array.isArray(p.departments)
      ? p.departments.filter(d => typeof d === 'string' && !PLACEHOLDER_PRIVILEGED_DEPTS.includes(d))
      : [],
    createdAt: p.createdAt || FieldValue.serverTimestamp(),
    claimedAt: FieldValue.serverTimestamp(),
    createdVia: 'signup-approval'
  };
  if (typeof p.department === 'string' && p.department && !PLACEHOLDER_PRIVILEGED_DEPTS.includes(p.department)) {
    out.department = p.department;
  }
  for (const f of PLACEHOLDER_COPY_FIELDS) {
    if (p[f] !== undefined) out[f] = p[f];
  }
  return out;
}

/**
 * Fires whenever a new Firebase Auth account is created — including accounts
 * added by hand in the Firebase Console → Authentication. Mirrors the
 * first-sign-in bootstrap in loadUserProfile() (js/app.js) so a Firestore
 * users/{uid} doc exists immediately, instead of only after the person logs in.
 *
 * Idempotent: the whole thing runs in a transaction that no-ops if the doc
 * already exists, so it never clobbers the richer docs written by the in-app
 * "Invite Team Member" / "Create Worker Account" flows (which create the Auth
 * account and the users doc back-to-back). Firestore's optimistic transactions
 * also detect a concurrent client write and retry, so there is no race.
 *
 * Signup-approval reconciliation: the approvals screen (js/departments.js)
 * approves a signup by writing a PLACEHOLDER users doc with a random id and
 * `pendingPasswordSetup: true` (no uid yet), then tells the admin to create the
 * Auth account by hand. Without this, that console step would leave TWO docs
 * for one person. So before falling back to a default doc, we look for a pending
 * placeholder matching this email and "claim" it: copy its ALLOWLISTED profile
 * fields onto users/{uid} (reusing its already-allocated employeeId) and delete
 * the orphan — but ONLY after placeholderRejectReason() proves the candidate is
 * an unclaimed placeholder and not a live account someone has re-pointed at
 * this address. See the PLACEHOLDER ADOPTION SAFETY block above; that check is
 * a security boundary, not a tidiness check.
 */
exports.createUserDocOnAuthCreate = functions.auth.user().onCreate(async (user) => {
  const db = admin.firestore();
  const userRef    = db.collection('users').doc(user.uid);
  let pathB = false;   // set inside the transaction: no approved profile for this account
  const email = (user.email || '').trim();

  try {
    // Look for a pending placeholder doc for this email (single-field equality →
    // no composite index needed; we filter the pending flag in code). Done
    // outside the transaction; the ref is re-read inside it to stay consistent.
    //
    // v14 re-audit ROUND 2 — every candidate must now PROVE it is an unclaimed
    // placeholder before it is eligible to be adopted OR deleted (see the block
    // above). The Auth lookup is done here rather than inside the transaction
    // because a transaction callback can be re-invoked on contention and an
    // external call does not belong in it; the answer cannot change for a given
    // uid anyway. Candidates are examined in turn instead of taking the first
    // pendingPasswordSetup hit, so one poisoned doc can no longer mask a real
    // placeholder for the same address.
    let pendingRef = null;
    if (email) {
      const matches = await db.collection('users')
        .where('email', '==', email)
        .limit(10)
        .get();
      for (const d of matches.docs) {
        if (d.id === user.uid) continue;
        if (d.data().pendingPasswordSetup !== true) continue;
        let hasAuthAccount = true;               // fail CLOSED
        try {
          await admin.auth().getUser(d.id);
          hasAuthAccount = true;
        } catch (e) {
          if (e && e.code === 'auth/user-not-found') hasAuthAccount = false;
          else console.error('[createUserDocOnAuthCreate] auth lookup failed for users/' + d.id +
            ' — treating it as a LIVE account and refusing to claim it:', (e && (e.code || e.message)) || e);
        }
        const reason = placeholderRejectReason(d.data(), hasAuthAccount);
        if (reason) {
          console.error('[createUserDocOnAuthCreate] REFUSING to claim users/' + d.id +
            ' for new uid ' + user.uid + ' (' + email + ') — ' + reason +
            '. Leaving that document untouched.');
          continue;
        }
        pendingRef = d.ref;
        break;
      }
    }

    await db.runTransaction(async (t) => {
      pathB = false;   // a retried transaction starts clean
      const existing = await t.get(userRef);
      if (existing.exists) {
        // Real doc already created by an in-app flow. If a stale pending
        // placeholder also exists, drop it so we don't leave a duplicate.
        // Only a VALIDATED placeholder ever reaches this line — pendingRef is
        // null otherwise — and it is re-checked on the transactional read, so
        // this branch can no longer be used to delete a live account's doc.
        if (pendingRef) {
          const s = await t.get(pendingRef);
          const why = placeholderRejectReason(s.exists ? s.data() : null, false);
          if (!why) t.delete(pendingRef);
          else console.error('[createUserDocOnAuthCreate] NOT deleting users/' + pendingRef.id + ' — ' + why);
        }
        return;
      }

      // Path A — claim an approved signup placeholder (preserves the
      // employeeId allocated at approval time; no counter burn). role and
      // departments are re-validated and rebuilt, never spread verbatim.
      if (pendingRef) {
        const pendingSnap = await t.get(pendingRef);
        // Re-validate against the transactional read: the doc may have been
        // rewritten between the query above and this transaction. hasAuthAccount
        // is false here because that was positively established before the
        // transaction and cannot change for an existing uid.
        const why = placeholderRejectReason(pendingSnap.exists ? pendingSnap.data() : null, false);
        if (!why) {
          t.set(userRef, buildAdoptedUserDoc(
            pendingSnap.data(), user.uid, email, admin.firestore.FieldValue));
          t.delete(pendingRef);
          return;
        }
        console.error('[createUserDocOnAuthCreate] placeholder users/' + pendingRef.id +
          ' failed re-validation inside the transaction — ' + why +
          '. Falling back to a default profile and leaving it in place.');
      }

      // Path B — an Auth account nobody approved (SEC-2026-12-06). It used to get
      // a default 'employee' profile here, which meant that if the project's
      // email sign-up was ever switched on, ANY stranger holding the public web
      // API key could create an account and read every hasProfile()-gated
      // collection (clients, orders, projects, tasks). Every legitimate route
      // writes users/{uid} BEFORE the Auth account exists (createStaffAccount,
      // the approved-signup placeholder → Path A), so nothing real lands here.
      // Now: no profile, and the account is disabled below. Staff are added in
      // the app, never straight in the Auth console.
      pathB = true;
    });
    if (pathB) {
      console.error('[createUserDocOnAuthCreate] SEC: Auth account ' + user.uid + ' (' + (email || 'no email') +
        ') has no approved profile — NOT creating one, disabling the account. Add staff from the app.');
      try { await admin.auth().updateUser(user.uid, { disabled: true }); }
      catch (e) { console.error('[createUserDocOnAuthCreate] could not disable ' + user.uid, (e && (e.code || e.message)) || e); }
    }
  } catch (err) {
    console.error('[createUserDocOnAuthCreate] failed for', user.uid, err);
  }
  return null;
});

/**
 * Callable: lets an admin/finance user — or a President-flagged account admin
 * (TEAM-PAGE-ORG-SPEC-2026-08-25 "designated personnel", the firestore.rules
 * isAccountAdminFlag() predicate) — reset an HR-managed worker's password
 * WITHOUT the app ever storing a recoverable copy of any password.
 *
 * Replaces the old client-side flow that stashed btoa(password) in a
 * world-readable `hrPwToken` field on the user doc (effectively plaintext
 * passwords readable by every signed-in user). The Admin SDK can set a new
 * password directly, so nothing sensitive is ever persisted.
 */
exports.adminResetPassword = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  // Caller must hold an admin/finance role, OR carry the accountAdmin flag
  // (verified server-side off the caller's OWN doc, never trusted from
  // client input — this callable runs with the Admin SDK and bypasses
  // firestore.rules entirely, so the flag check has to be re-done here to
  // mean anything). Every target-side guard below — HR-managed accounts
  // only, never an admin/finance-tier target — is UNCHANGED: this widens
  // WHO may call the function, not what it may be pointed at.
  const callerSnap = await admin.firestore().collection('users').doc(context.auth.uid).get();
  const callerRole = callerSnap.exists ? callerSnap.data().role : null;
  const callerIsAccountAdmin = callerSnap.exists && callerSnap.data().accountAdmin === true;
  if (!['president', 'manager', 'finance'].includes(callerRole) && !callerIsAccountAdmin) {
    throw new functions.https.HttpsError('permission-denied', 'Not authorized to reset passwords.');
  }

  const targetUid   = (data && typeof data.targetUid === 'string') ? data.targetUid.trim() : '';
  const newPassword = (data && typeof data.newPassword === 'string') ? data.newPassword : '';
  if (!targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'targetUid is required.');
  }
  if (newPassword.length < 6) {
    throw new functions.https.HttpsError('invalid-argument', 'Password must be at least 6 characters.');
  }

  // Only reset HR-managed worker accounts (defense-in-depth: don't let this
  // become a way to take over arbitrary auth accounts).
  const targetSnap = await admin.firestore().collection('users').doc(targetUid).get();
  if (!targetSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found.');
  }
  if (!targetSnap.data().hrManagedAccount) {
    throw new functions.https.HttpsError('failed-precondition', 'Only HR-managed worker accounts can be reset here.');
  }
  // v14 re-audit fix — hrManagedAccount alone is not sufficient proof the
  // target is a low-privilege worker account: firestore.rules previously let
  // any isAdmin() (manager/secretary) flip that flag onto an ALREADY-EXISTING
  // doc via a plain update (now closed separately — see
  // userPrivilegedFieldsUnchanged() in firestore.rules), which combined with
  // this function's caller list (president/manager/finance) would have let a
  // manager silently reset the President's own password. Defense-in-depth:
  // never let this callable touch an admin/finance-tier account regardless of
  // the flag, since "HR-managed worker account" is never legitimately one of
  // these roles in the first place.
  const targetRole = targetSnap.data().role;
  if (['president', 'manager', 'secretary', 'finance'].includes(targetRole)) {
    throw new functions.https.HttpsError('permission-denied', 'This function cannot reset passwords for admin/finance-tier accounts.');
  }

  await admin.auth().updateUser(targetUid, { password: newPassword });

  // v14 re-audit fix — a successful reset used to leave zero trace anywhere
  // in the app's own data model (no audit_log entry, no notice to the
  // affected user). Best-effort: never let a logging failure undo an
  // already-completed password reset.
  try {
    await admin.firestore().collection('audit_log').add({
      ts: admin.firestore.FieldValue.serverTimestamp(),
      action: 'password-reset',
      entity: 'user',
      entityId: targetUid,
      details: { targetRole: targetRole || null, targetEmail: targetSnap.data().email || null },
      actorUid: context.auth.uid,
      actorName: callerSnap.exists ? (callerSnap.data().displayName || callerSnap.data().email || 'unknown') : 'unknown',
      actorRole: callerRole,
    });
  } catch (e) {
    console.error('[adminResetPassword] audit log write failed:', e.message);
  }

  return { ok: true };
});

/**
 * setUserDisabled — AUTHORITATIVE offboarding / reinstatement.
 *
 * The client "removed" gate (js/app.js showRemovedUserScreen) only flips a
 * Firestore flag. But a removed user's EXISTING session keeps a valid ID token
 * (auth persistence is LOCAL / 10-day), so they could bypass the client screen
 * by hitting Firestore directly or disabling the page JS — for up to 10 days.
 * The only authoritative lock is DISABLING the Firebase Auth account (blocks
 * token refresh + re-login) plus revoking refresh tokens (kills any live
 * session within ~1h). This callable performs BOTH the auth disable/enable AND
 * the users/{uid} flag write in one server-side admin-SDK action, so offboarding
 * can never land half-applied (flag set but account still usable, or vice-versa).
 */
exports.setUserDisabled = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  // Parsed BEFORE the authorization gate: which DIRECTION is being asked for
  // is part of who is allowed to ask (see the HR carve-out below).
  const targetUid = (data && typeof data.targetUid === 'string') ? data.targetUid.trim() : '';
  const disabled  = !!(data && data.disabled);

  // Caller role AND departments verified server-side (never trusted from the
  // client). Departments matter here because HR is a DEPARTMENT, not a role.
  const callerSnap = await admin.firestore().collection('users').doc(context.auth.uid).get();
  const callerData = callerSnap.exists ? (callerSnap.data() || {}) : {};
  const callerRole = callerSnap.exists ? callerData.role : null;
  const callerDepts = Array.isArray(callerData.departments)
    ? callerData.departments
    : (callerData.department ? [callerData.department] : []);
  const callerIsHR = callerDepts.indexOf('HR') !== -1;
  const isAdminTier = ['president', 'manager'].includes(callerRole);

  // Owner ruling 2026-08-12: "hr should be able to reinstate those offboarded".
  // HR gets the REINSTATE direction ONLY (disabled === false). Offboarding
  // stays with the President and Managers, deliberately: the two directions
  // are not symmetric risks. Reinstating restores an account the company
  // already decided to create, and a mistake is visible and instantly
  // reversible. Offboarding locks a person out of their livelihood and revokes
  // their live sessions — that is the direction that would be abused, and
  // widening it was not asked for.
  if (!isAdminTier && !(callerIsHR && disabled === false)) {
    throw new functions.https.HttpsError('permission-denied',
      callerIsHR
        ? 'HR can reinstate an account, but only the President or a Manager can offboard one.'
        : 'Not authorized to offboard accounts.');
  }

  if (!targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'targetUid is required.');
  }
  if (targetUid === context.auth.uid) {
    throw new functions.https.HttpsError('failed-precondition', 'You cannot offboard your own account.');
  }

  const targetSnap = await admin.firestore().collection('users').doc(targetUid).get();
  if (!targetSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found.');
  }
  const targetRole = targetSnap.data().role;
  // The President account can never be locked out.
  if (targetRole === 'president') {
    throw new functions.https.HttpsError('permission-denied', 'The President account cannot be offboarded.');
  }
  // A manager can offboard regular employees but NOT lateral admin/finance
  // peers — only the President may offboard an admin/finance-tier account.
  // This applies to HR's new reinstate leg too, and deliberately so: putting an
  // admin/finance account back is a privilege restoration, and HR is not the
  // tier that decides who holds finance or management access. The wording
  // follows the direction actually being attempted, because "cannot offboard"
  // on a Reinstate press reads as a bug.
  if (callerRole !== 'president' && ['manager', 'secretary', 'finance'].includes(targetRole)) {
    throw new functions.https.HttpsError('permission-denied', disabled
      ? 'Only the President can offboard admin/finance-tier accounts.'
      : 'Only the President can reinstate an admin/finance-tier account.');
  }

  // 1. Authoritative auth lock (idempotent). Tolerate a user doc with no
  //    matching Auth account (placeholder/imported record) — the Firestore
  //    flag below is still the app-visible gate.
  let authNote = null;
  try {
    await admin.auth().updateUser(targetUid, { disabled });
    if (disabled) await admin.auth().revokeRefreshTokens(targetUid);
  } catch (e) {
    if (e && e.code === 'auth/user-not-found') {
      authNote = 'no-auth-account';
    } else {
      throw new functions.https.HttpsError('internal', 'Could not update the auth account: ' + (e.message || e.code));
    }
  }

  // 2. App-visible flag (admin SDK — bypasses rules), so the client gate and
  //    Firestore rules see the same state the auth lock enforces.
  const flag = disabled
    ? { removed: true,  removedAt: admin.firestore.FieldValue.serverTimestamp(), removedBy: context.auth.uid }
    : { removed: false, reinstatedAt: admin.firestore.FieldValue.serverTimestamp(), reinstatedBy: context.auth.uid };
  await admin.firestore().collection('users').doc(targetUid).set(flag, { merge: true });

  // 3. Audit (best-effort — never undo a completed offboarding over a log write).
  try {
    await admin.firestore().collection('audit_log').add({
      ts: admin.firestore.FieldValue.serverTimestamp(),
      action: disabled ? 'offboard-user' : 'reinstate-user',
      entity: 'user',
      entityId: targetUid,
      details: { targetRole: targetRole || null, targetEmail: targetSnap.data().email || null, authNote },
      actorUid: context.auth.uid,
      actorName: callerSnap.exists ? (callerSnap.data().displayName || callerSnap.data().email || 'unknown') : 'unknown',
      actorRole: callerRole,
    });
  } catch (e) {
    console.error('[setUserDisabled] audit log write failed:', e.message);
  }

  return { ok: true, authNote };
});

/**
 * createStaffAccount — the ONLY way staff/worker logins are created in-app
 * (STATUS.md Open ruling #13). Replaces the browser-side
 * createUserWithEmailAndPassword calls in Invite Team Member
 * (js/screens/people.js) and Create Worker Account (js/screens/dashboards.js),
 * which needed Firebase Auth sign-up left OPEN to the public apiKey. Who may
 * mint which role/department is functions/staff-core.js authorizeStaffCreate()
 * — the same tiers as the admin branches of the users create rule.
 *
 * Order matters. The uid is chosen HERE (Admin SDK only — a browser can never
 * pick one) and users/{uid} (+ usernames/{u}) is written BEFORE the Auth
 * account exists, so createUserDocOnAuthCreate finds the doc and no-ops instead
 * of racing in a default 'employee' profile and burning an employee id. If the
 * Auth create then fails, the docs are rolled back. syncUserClaims cannot stamp
 * claims on a doc whose Auth account does not exist yet, so the claims are set
 * here, in the same { role, departments } shape it mints.
 *
 * kind 'invite': email address; a random password nobody sees — the client
 * then sends the password-reset email (unchanged UX). kind 'worker': username
 * login on the synthetic <username>@bi.barroindustries address with the
 * HR-chosen password. Payroll / worker_profiles writes stay client-side, under
 * their own rules.
 */
exports.createStaffAccount = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const parsed = staff.parseStaffRequest(data);
  if (parsed.error) throw new functions.https.HttpsError('invalid-argument', parsed.error);
  const req = parsed.req;

  const db = admin.firestore();
  const callerSnap = await db.collection('users').doc(context.auth.uid).get();
  const caller = callerSnap.exists ? (callerSnap.data() || {}) : null;
  const denied = staff.authorizeStaffCreate(caller, req);
  if (denied) throw new functions.https.HttpsError('permission-denied', denied);

  // Cheap pre-check so the common "already has an account" case never writes.
  try {
    await admin.auth().getUserByEmail(req.email);
    throw new functions.https.HttpsError('already-exists',
      req.kind === 'worker' ? 'Username already taken. Choose another.' : `${req.email} already has an account.`);
  } catch (e) {
    if (e instanceof functions.https.HttpsError) throw e;
    if (!e || e.code !== 'auth/user-not-found') {
      throw new functions.https.HttpsError('internal', 'Could not check the address: ' + ((e && (e.code || e.message)) || e));
    }
  }

  const userRef = db.collection('users').doc();     // random id — becomes the Auth uid
  const uid = userRef.id;
  const unameRef = req.kind === 'worker' ? db.collection('usernames').doc(req.username) : null;
  const counterRef = db.collection('_counters').doc('employees');
  let userDoc;
  await db.runTransaction(async (t) => {
    if (unameRef && (await t.get(unameRef)).exists) {
      throw new functions.https.HttpsError('already-exists', 'Username already taken. Choose another.');
    }
    let employeeId = req.employeeId || '';
    if (req.kind === 'invite') {
      // Same counter and format the client transaction used, but never behind a number already in use (nextEmployeeNumber).
      const c = await t.get(counterRef);
      const inUse = await t.get(db.collection('users').select('employeeId'));
      const n = staff.nextEmployeeNumber(c.exists ? c.data().count : 0, inUse.docs.map((d) => d.get('employeeId')), manilaDate().slice(0, 4));
      t.set(counterRef, { count: n.next }, { merge: true });
      employeeId = n.employeeId;
    }
    userDoc = staff.buildStaffUserDoc(req, uid, context.auth.uid, employeeId, manilaDate(), admin.firestore.FieldValue);
    t.create(userRef, userDoc);
    if (unameRef) t.create(unameRef, { email: req.email, uid });
  });

  try {
    await admin.auth().createUser({
      uid,
      email: req.email,
      password: req.kind === 'worker' ? req.password : crypto.randomBytes(24).toString('base64url'),
      displayName: userDoc.displayName,
      disabled: false
    });
  } catch (e) {
    await userRef.delete().catch(() => {});
    if (unameRef) await unameRef.delete().catch(() => {});
    if (e && (e.code === 'auth/email-already-exists' || e.code === 'auth/uid-already-exists')) {
      throw new functions.https.HttpsError('already-exists',
        req.kind === 'worker' ? 'Username already taken. Choose another.' : `${req.email} already has an account.`);
    }
    throw new functions.https.HttpsError('internal', 'Could not create the login: ' + ((e && (e.code || e.message)) || e));
  }

  try {
    await admin.auth().setCustomUserClaims(uid, staff.claimsFor(userDoc));
  } catch (e) {
    // Not fatal: the next role/department edit re-mints them via syncUserClaims,
    // and backfillUserClaims covers everyone. Firestore rules do not read claims.
    console.error('[createStaffAccount] setCustomUserClaims failed for', uid, (e && (e.code || e.message)) || e);
  }

  try {
    await db.collection('audit_log').add({
      ts: admin.firestore.FieldValue.serverTimestamp(),
      action: req.kind === 'worker' ? 'create-worker-account' : 'invite-user',
      entity: 'user',
      entityId: uid,
      details: { role: req.role, departments: req.departments, email: req.email },
      actorUid: context.auth.uid,
      actorName: caller.displayName || caller.email || 'unknown',
      actorRole: caller.role || null,
    });
  } catch (e) {
    console.error('[createStaffAccount] audit log write failed:', e.message);
  }

  return { ok: true, uid, email: req.email, employeeId: userDoc.employeeId };
});

// ──────────────────────────────────────────────────────────────────────────
//  CUSTOM CLAIMS — carry role + departments onto the Firebase Auth token
//
//  Cloud Storage Security Rules CANNOT call get()/exists() against Firestore,
//  so they can't read a user's role/department from users/{uid}. The only way
//  to gate storage by role/dept is to mint those values as Firebase Auth custom
//  claims (request.auth.token.role / .departments) and check them in
//  storage.rules. These two functions keep the claims in sync with the users
//  doc and let an admin backfill every existing account once.
// ──────────────────────────────────────────────────────────────────────────

// Departments can be stored as the array `departments` (current) or the legacy
// string `department`. Normalize to a string array for the claim.
function deptsOf(data) {
  if (!data) return [];
  if (Array.isArray(data.departments)) return data.departments.filter(d => typeof d === 'string');
  if (typeof data.department === 'string' && data.department) return [data.department];
  return [];
}

/**
 * Mirror users/{uid}.role + .departments onto that user's Auth custom claims so
 * storage.rules can scope sensitive folders (Finance/payslips, receipts) and
 * department folders by request.auth.token.role / .departments.
 *
 * Fires on every users/{uid} write, but only re-mints claims when the
 * claim-relevant fields actually changed (so routine profile edits — lastSeen
 * heartbeat, photo, phone — don't burn Admin SDK calls). After updating claims
 * it stamps `claimsUpdatedAt` so the owner's client can force an ID-token
 * refresh (getIdToken(true)) and pick up the new claims without re-login.
 *
 * No infinite loop: stamping claimsUpdatedAt re-fires this trigger, but on that
 * pass role/departments are unchanged, so it returns before writing again.
 */
exports.syncUserClaims = functions
  .region('asia-east1')
  .firestore
  .document('users/{uid}')
  .onWrite(async (change, context) => {
    const { uid } = context.params;
    const before = change.before.exists ? change.before.data() : null;
    const after  = change.after.exists  ? change.after.data()  : null;

    // Doc deleted — best-effort clear of claims (the Auth user may already be
    // gone, in which case setCustomUserClaims throws; that's fine).
    if (!after) {
      try { await admin.auth().setCustomUserClaims(uid, null); }
      catch (e) { /* auth user already removed — nothing to clear */ }
      return null;
    }

    // Approval placeholders use a random doc id with no matching Auth account
    // (see createUserDocOnAuthCreate). setCustomUserClaims would throw, and the
    // real doc gets claims when the account is claimed — so skip placeholders.
    if (after.pendingPasswordSetup === true) return null;

    const role  = typeof after.role === 'string' ? after.role : '';
    const depts = deptsOf(after);

    // Only act when role/departments changed (or this is the first write).
    if (before) {
      const sameRole  = role === (typeof before.role === 'string' ? before.role : '');
      const sameDepts = JSON.stringify([...depts].sort()) === JSON.stringify([...deptsOf(before)].sort());
      if (sameRole && sameDepts) return null;
    }

    try {
      await admin.auth().setCustomUserClaims(uid, { role, departments: depts });
      // Signal the owner's client to refresh its ID token (picks up new claims
      // live, no re-login). Unchanged role/departments on the re-fire → no loop.
      await admin.firestore().collection('users').doc(uid).update({
        claimsUpdatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (err) {
      // A users doc can legitimately exist with no Auth account yet (e.g. a
      // worker profile created before the login account). Log, don't crash.
      console.error('[syncUserClaims] failed for', uid, err.code || err.message);
    }
    return null;
  });

/**
 * One-time backfill: stamp custom claims onto EVERY existing user (the onWrite
 * trigger only covers docs written after deploy). President-only. Idempotent —
 * safe to run repeatedly. Stamps claimsUpdatedAt so any signed-in client
 * refreshes its token without re-login.
 *
 * Run once after deploy, signed in as president, e.g. from the browser console:
 *   firebase.functions().httpsCallable('backfillUserClaims')().then(r => console.log(r.data));
 */
exports.backfillUserClaims = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const callerSnap = await admin.firestore().collection('users').doc(context.auth.uid).get();
  if (!callerSnap.exists || callerSnap.data().role !== 'president') {
    throw new functions.https.HttpsError('permission-denied', 'President only.');
  }

  const snap = await admin.firestore().collection('users').get();
  let ok = 0, skipped = 0, failed = 0;
  for (const doc of snap.docs) {
    const d = doc.data();
    if (d.pendingPasswordSetup === true) { skipped++; continue; }
    const role  = typeof d.role === 'string' ? d.role : '';
    const depts = deptsOf(d);
    try {
      await admin.auth().setCustomUserClaims(doc.id, { role, departments: depts });
      await doc.ref.update({ claimsUpdatedAt: admin.firestore.FieldValue.serverTimestamp() });
      ok++;
    } catch (e) {
      // No Auth account for this users doc (worker profile, stale doc) — skip.
      failed++;
    }
  }
  return { total: snap.size, ok, skipped, failed };
});

// ──────────────────────────────────────────────────────────────────────────
//  SCHEDULED REMINDERS (v13 Phase 67) — H11: reminders fire whether or not a
//  tab is open. These write notification docs to notifications/{uid}/items/*;
//  sendPushOnNotification (above) picks up each new doc and relays the FCM
//  push, so these functions never touch messaging directly.
//
//  DEPLOY NOTE (loud, per instructions): these are net-new `functions.pubsub
//  .schedule(...)` (v1) exports. They are NOT live until Neil runs
//  `cd functions && npm run deploy` (== `firebase deploy --only functions`).
//  On first deploy, Cloud Scheduler auto-creates one job per schedule in the
//  GCP project (asia-east1), named:
//    - firebase-schedule-scheduledAttendanceReminder-asia-east1
//    - firebase-schedule-scheduledDailyDigestChecks-asia-east1
//  Verify them under Cloud Scheduler in GCP console (or `gcloud scheduler jobs
//  list`) after deploy, and watch the first firing in Cloud Functions logs.
//
//  DEDUP CONTRACT: js/notifications.js's client-side checks (checkDeadlines,
//  checkAttendanceReminder, checkLowStock, checkAECFollowups) stay in place
//  for one release as belt-and-braces. `send()` there dedups by querying
//  `.where('dedupKey', '==', dedupKey)` before writing — it does NOT depend
//  on a particular doc id. So as long as the *value* written to the
//  `dedupKey` field matches exactly what the client computes, client and
//  server can never double-send regardless of which one runs first or what
//  doc id either uses. The functions below reproduce each client dedupKey
//  string byte-for-byte:
//    - attendance reminder : `bi-att-remind-${uid}-${todayStr}`
//    - deadline (tomorrow) : `deadline-tmrw-${task.id}-${tomorrowStr}`
//    - deadline (today)    : `deadline-today-${task.id}-${todayStr}`
//    - low stock digest    : `lowstock-${uid}-${todayStr}`
//    - AEC follow-up digest: `aec-fu-${uid}-${todayStr}`
//  where todayStr/tomorrowStr are Manila "YYYY-MM-DD" (see manilaDate() below,
//  matching window.bizDate() in js/config.js).
// ──────────────────────────────────────────────────────────────────────────

/**
 * Manila-local calendar date as "YYYY-MM-DD", independent of the Cloud
 * Functions runner's own timezone (Cloud Functions run in UTC). Mirrors
 * window.bizDate() in js/config.js: standard shift-then-slice using a fixed
 * +08:00 offset (Asia/Manila has no DST, so this never drifts).
 *
 * RUNNER TZ ASSUMPTION: Cloud Functions v1 always execute in UTC regardless
 * of the `timeZone()` set on the pubsub schedule — that setting only controls
 * *when* Cloud Scheduler fires the job, not what `new Date()` returns inside
 * it. So every date computation in these functions must go through this
 * helper rather than a bare `new Date().toISOString()`.
 */
function manilaDate(date) {
  const d = date || new Date();
  const shifted = new Date(d.getTime() + 8 * 60 * 60 * 1000); // UTC+8, no DST
  return shifted.toISOString().slice(0, 10);
}

/** Deterministic item id from a dedupKey (mirrors the client's _dedupDocId /
 *  scripts/daily-digest.js writeDigest). Scheduled triggers are at-least-once
 *  (and get re-run by hand), so a random .doc() id would mint a brand-new item
 *  each run — a genuinely new onCreate → a duplicate push to every recipient.
 *  Same-id set() is an overwrite: no onCreate, no duplicate. */
function dedupDocId(key) {
  return 'dedup_' + String(key).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 400);
}

/** Firestore batches cap at 500 writes; chunk and commit in groups of <=500. */
async function commitInChunks(db, refs, dataFn, chunkSize = 499) {
  const items = refs.slice();
  let written = 0;
  while (items.length) {
    const chunk = items.splice(0, chunkSize);
    const batch = db.batch();
    chunk.forEach(({ ref, notifData }) => {
      const target = (notifData && notifData.dedupKey)
        ? ref.parent.doc(dedupDocId(notifData.dedupKey))
        : ref;
      batch.set(target, {
        ...notifData,
        read: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });
    await batch.commit();
    written += chunk.length;
  }
  return written;
}

/** Heartbeat write, mirrors scripts/sync-to-drive.js's reportHealth() shape. */
async function reportHealth(db, job, stats, label) {
  try {
    await db.collection('system_health').doc(job).set({
      job, lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
      lastStatus: stats.errors > 0 ? 'error' : 'ok',
      errors: stats.errors || 0, notified: stats.notified || 0,
      ...(stats.govBidsFlagged !== undefined ? { govBidsFlagged: stats.govBidsFlagged } : {}),
      label: label || ''
    }, { merge: true });
  } catch (e) { console.warn(`[${job}] system_health write failed:`, e.message); }
}

/**
 * OFFICE-KPI-PAY-SPEC-2026-08-25 §2 (removal site R4) — this job was ENTIRELY
 * the office attendance morning reminder: it queried attendance/{uid}/records
 * (the OFFICE collection the spec retires) and targeted office/admin users
 * about timing in. There is no separate worker-side half to preserve here —
 * the Operations geofenced flow (attendance_worker/**, recordAttendancePunch,
 * WeeklyRun/computeWeeklyLine) is a wholly separate code path elsewhere in
 * this file and is untouched by this change, byte-for-byte.
 *
 * Historic attendance/{uid}/records documents are PRESERVED (spec §2 data
 * ruling) — only the writer/reminder is retired, not the history. Gutted to
 * a no-op rather than deleted so the deployed Cloud Functions set (and its
 * Cloud Scheduler job, firebase-schedule-scheduledAttendanceReminder-
 * asia-east1) stays stable across this deploy instead of being torn down and
 * requiring `--force`; the schedule still fires but does no reads/writes.
 */
exports.scheduledAttendanceReminder = functions
  .region('asia-east1')
  .pubsub.schedule('30 7 * * 1-6')
  .timeZone('Asia/Manila')
  .onRun(async () => {
    console.log('[scheduledAttendanceReminder] no-op — office attendance retired, OFFICE-KPI-PAY-SPEC-2026-08-25 R4');
    return null;
  });

/**
 * Daily 08:30 Manila — deadline / low-stock / AEC follow-up digest.
 * Ports checkDeadlines, checkLowStock, checkAECFollowups from
 * js/notifications.js server-side, each reusing the client's exact dedupKey
 * scheme so the still-live client-side checks (fired on next login/open tab)
 * are no-ops when this job already sent the same notification.
 */
exports.scheduledDailyDigestChecks = functions
  .region('asia-east1')
  .pubsub.schedule('30 8 * * *')
  .timeZone('Asia/Manila')
  .onRun(async () => {
    const db = admin.firestore();
    const stats = { errors: 0, notified: 0 };
    const toNotify = [];
    const todayStr = manilaDate();
    const tomorrowStr = manilaDate(new Date(Date.now() + 24 * 60 * 60 * 1000));

    // ── 1. Deadlines — port of checkDeadlines(uid) per assignee ──
    try {
      const DONE_STATUSES = ['done', 'approved', 'archived'];
      const [tomorrowSnap, todaySnap] = await Promise.all([
        db.collection('tasks').where('dueDate', '==', tomorrowStr).get(),
        db.collection('tasks').where('dueDate', '==', todayStr).get()
      ]);
      const pushTaskNotifs = (snap, when, key, title, bodyFn) => {
        snap.docs.forEach(d => {
          const task = { id: d.id, ...d.data() };
          if (DONE_STATUSES.includes(task.status)) return;
          const assignees = Array.isArray(task.assignedTo) ? task.assignedTo : [];
          assignees.forEach(uid => {
            toNotify.push({
              ref: db.collection('notifications').doc(uid).collection('items').doc(),
              notifData: {
                title, body: bodyFn(task), icon: '⏰', type: 'deadline', taskId: task.id, link: null,
                dedupKey: `${key}-${task.id}-${when}`
              }
            });
          });
        });
      };
      pushTaskNotifs(tomorrowSnap, tomorrowStr, 'deadline-tmrw', '⏰ Due Tomorrow',
        (task) => `"${task.title}" is due tomorrow.`);
      pushTaskNotifs(todaySnap, todayStr, 'deadline-today', '🚨 Due Today',
        (task) => `"${task.title}" is due today! Complete and submit it.`);
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] deadlines failed:', e.message);
    }

    // ── 1b. Meetings today (+ follow-ups falling due today) ──────────────
    // Rides this EXISTING job rather than adding a Scheduler job: it already
    // runs 08:30 Manila and its notification docs already relay to FCM web
    // push through sendPushOnNotification, so a reminder reaches a phone with
    // the app closed at no extra cost.
    //
    // Cloud Functions v1 always run in UTC — .timeZone() only decides WHEN
    // Scheduler fires, not what `new Date()` says inside — so the day window
    // is built from manilaDate(), never from a raw toISOString().
    try {
      const dayStart = new Date(todayStr + 'T00:00:00+08:00');
      const dayEnd   = new Date(todayStr + 'T23:59:59+08:00');
      const [startSnap, followSnap] = await Promise.all([
        db.collection('meetings')
          .where('status', '==', 'scheduled')
          .where('startAt', '>=', dayStart).where('startAt', '<=', dayEnd).get(),
        db.collection('meetings')
          .where('status', '==', 'scheduled')
          .where('followUpAt', '>=', dayStart).where('followUpAt', '<=', dayEnd).get()
          .catch(() => ({ docs: [] }))   // followUpAt is optional; a missing index must not kill the whole digest
      ]);

      const hhmmManila = (ts) => {
        try {
          const d = ts && ts.toDate ? ts.toDate() : new Date(ts);
          const shifted = new Date(d.getTime() + 8 * 60 * 60 * 1000);
          return shifted.toISOString().slice(11, 16);
        } catch (_) { return ''; }
      };

      // One notification PER PERSON PER MEETING, deduped on a deterministic id
      // so a re-run is a same-id set() — no onCreate, therefore no second push.
      const pushMeeting = (doc, isFollowUp) => {
        const m = doc.data() || {};
        const invitees = Array.isArray(m.invitees) ? m.invitees : [];
        const title = String(m.title || 'Meeting').slice(0, 120);
        invitees.forEach(uid => {
          if (!uid) return;
          toNotify.push({
            ref: db.collection('notifications').doc(uid).collection('items').doc(),
            notifData: {
              // PLAIN emoji: this is a notification title/body, a text sink.
              title: isFollowUp ? '↩ Follow-up today' : '📅 Meeting today',
              body: isFollowUp
                ? `Follow up on "${title}".`
                : `${hhmmManila(m.startAt)} — "${title}"${m.location ? ' · ' + String(m.location).slice(0, 80) : ''}`,
              icon: '📅',
              type: isFollowUp ? 'meeting_followup' : 'meeting_today',
              meetingId: doc.id,
              link: null,
              dedupKey: `meet-${isFollowUp ? 'fu' : 'day'}-${doc.id}-${todayStr}`
            }
          });
        });
      };
      (startSnap.docs || []).forEach(d => pushMeeting(d, false));
      (followSnap.docs || []).forEach(d => pushMeeting(d, true));
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] meetings failed:', e.message);
    }

    // ── 2. Low stock — port of checkLowStock(uid, role): daily digest to
    //      president/manager/finance and Purchasing-dept members ──
    try {
      const [invSnap, usersSnap] = await Promise.all([
        db.collection('inventory_items').get(),
        db.collection('users').get()
      ]);
      const low = invSnap.docs.map(d => d.data())
        .filter(i => (i.reorderLevel || 0) > 0 && (i.qty || 0) <= (i.reorderLevel || 0));
      if (low.length) {
        const names = low.slice(0, 5).map(i => i.name).filter(Boolean).join(', ');
        const more = low.length > 5 ? ` +${low.length - 5} more` : '';
        usersSnap.docs.forEach(doc => {
          const u = doc.data();
          if (u.status === 'inactive' || u.pendingPasswordSetup) return;
          const depts = Array.isArray(u.departments) ? u.departments
            : (typeof u.department === 'string' && u.department ? [u.department] : []);
          const isPurchasing = depts.includes('Purchasing');
          if (!['president', 'manager', 'finance'].includes(u.role) && !isPurchasing) return;
          toNotify.push({
            ref: db.collection('notifications').doc(doc.id).collection('items').doc(),
            notifData: {
              title: `📦 ${low.length} item${low.length > 1 ? 's' : ''} low on stock`,
              body: isPurchasing
                ? `At/below reorder level: ${names}${more}. Open Purchasing → RFQ → "From low stock".`
                : `At/below reorder level: ${names}${more}. Tap to review Inventory.`,
              icon: '📦', type: 'low_stock', link: isPurchasing ? 'dept:Purchasing' : 'inventory',
              dedupKey: `lowstock-${doc.id}-${todayStr}`
            }
          });
        });
      }
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] low stock failed:', e.message);
    }

    // ── 3. AEC follow-ups — port of checkAECFollowups(uid, role): daily
    //      digest to president/manager and Sales-dept members ──
    try {
      const [aecSnap, usersSnap] = await Promise.all([
        db.collection('aec_contacts').get(),
        db.collection('users').get()
      ]);
      const terminal = ['partner', 'dormant'];
      const due = aecSnap.docs.map(d => d.data())
        .filter(c => c.followUpDate && c.followUpDate <= todayStr && !terminal.includes(c.stage || 'new'));
      if (due.length) {
        const names = due.slice(0, 5).map(c => c.company || c.contactPerson).filter(Boolean).join(', ');
        const more = due.length > 5 ? ` +${due.length - 5} more` : '';
        usersSnap.docs.forEach(doc => {
          const u = doc.data();
          if (u.status === 'inactive' || u.pendingPasswordSetup) return;
          const depts = Array.isArray(u.departments) ? u.departments
            : (typeof u.department === 'string' && u.department ? [u.department] : []);
          const isSales = depts.includes('Sales');
          if (!['president', 'manager'].includes(u.role) && !isSales) return;
          toNotify.push({
            ref: db.collection('notifications').doc(doc.id).collection('items').doc(),
            notifData: {
              title: `📇 ${due.length} AEC follow-up${due.length > 1 ? 's' : ''} due`,
              body: `Overdue: ${names}${more}. Open Sales → AEC to follow up.`,
              icon: '📇', type: 'aec_followup', link: 'dept:Sales',
              dedupKey: `aec-fu-${doc.id}-${todayStr}`
            }
          });
        });
      }
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] AEC follow-ups failed:', e.message);
    }

    // ── 4. Gov bidding deadlines (Phase 76) — 7/3/1 days out, dept-targeted ──
    // Schema note: gov_philgeps/gov_active_bids/gov_archive docs today only
    // carry {title, description, status, fileUrl, addedBy, createdAt} — no
    // closing/deadline date field exists yet (that lands with the Phase 76
    // PhilGEPS parse-paste helper, which is NOT part of this change). This
    // check reads `closingDate` (falling back to `deadline`) defensively so
    // it activates automatically once that field starts being written, and
    // is a safe no-op (0 notified) until then. Accepts either a Firestore
    // Timestamp or a 'YYYY-MM-DD' string, per the instruction to handle both.
    // Bids "in play" live in gov_philgeps (intake/tracked) and gov_active_bids
    // (actively pursued) — gov_archive is closed/done and excluded.
    let govDeadlineCount = 0;
    try {
      const GOV_COLLECTIONS = ['gov_philgeps', 'gov_active_bids'];
      const TERMINAL_GOV_STATUSES = ['won', 'lost', 'cancelled', 'archived'];
      const DAY_MS = 24 * 60 * 60 * 1000;

      const toDateStr = (v) => {
        if (!v) return null;
        if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
        if (typeof v.toDate === 'function') return manilaDate(v.toDate());
        if (v instanceof Date) return manilaDate(v);
        return null;
      };
      const daysBetween = (fromStr, toStr) => {
        const from = new Date(fromStr + 'T00:00:00Z').getTime();
        const to = new Date(toStr + 'T00:00:00Z').getTime();
        return Math.round((to - from) / DAY_MS);
      };

      const [usersSnap, ...govSnaps] = await Promise.all([
        db.collection('users').get(),
        ...GOV_COLLECTIONS.map(c => db.collection(c).get())
      ]);

      const recipients = usersSnap.docs.filter(doc => {
        const u = doc.data();
        if (u.status === 'inactive' || u.pendingPasswordSetup) return false;
        const depts = Array.isArray(u.departments) ? u.departments
          : (typeof u.department === 'string' && u.department ? [u.department] : []);
        return ['president', 'manager'].includes(u.role) || depts.includes('Government Biddings');
      });

      GOV_COLLECTIONS.forEach((colName, ci) => {
        govSnaps[ci].docs.forEach(d => {
          const bid = { id: d.id, ...d.data() };
          if (TERMINAL_GOV_STATUSES.includes(bid.status)) return;
          const closingStr = toDateStr(bid.closingDate) || toDateStr(bid.deadline);
          if (!closingStr) return;
          const daysOut = daysBetween(todayStr, closingStr);
          if (![7, 3, 1].includes(daysOut)) return;
          const bidName = bid.title || bid.name || 'Untitled bid';
          govDeadlineCount++;
          recipients.forEach(doc => {
            toNotify.push({
              ref: db.collection('notifications').doc(doc.id).collection('items').doc(),
              notifData: {
                title: `🏛️ Bid closing in ${daysOut} day${daysOut > 1 ? 's' : ''}`,
                body: `"${bidName}" closes ${closingStr}. Open Government Biddings to review.`,
                icon: '🏛️', type: 'gov_deadline', link: 'dept:Government Biddings',
                dedupKey: `gov-deadline-${bid.id}-${daysOut}-${todayStr}`
              }
            });
          });
        });
      });
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] gov bidding deadlines failed:', e.message);
    }

    // ── 5. Quote-expiry follow-ups — LATEST-revision, in-play (filed/approved,
    //      not yet converted) quotes whose validUntil is within HORIZON_DAYS
    //      (or already lapsed), so Sales chases them before they die — with
    //      priority messaging for ones shared via the /q/ client page that the
    //      client hasn't answered. Ports js/screens/sales.js latestQuoteRevisions
    //      (window.* unavailable here) with the dash-OPTIONAL /-?R\d+/ so the
    //      compact "…013R1" numbers group correctly and superseded R1s are
    //      excluded. Dept-targeted: president/manager + Sales.
    let quoteFollowupCount = 0;
    try {
      const HORIZON_DAYS = 3;
      const horizonStr = new Date(Date.parse(todayStr + 'T00:00:00Z') + HORIZON_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const IN_PLAY = ['filed', 'approved'];
      const revOf = q => { const m = String(q.quoteNumber || (q.editableState && q.editableState.quoteNo) || '').match(/-?R(\d+)\s*$/i); return m ? parseInt(m[1], 10) : 1; };
      const lineageOf = q => {
        const base = String(q.quoteNumber || (q.editableState && q.editableState.quoteNo) || '').replace(/-?R\d+\s*$/i, '').trim();
        const client = (q.clientName || '').trim().toLowerCase();
        return base ? (base + '||' + client) : ('id::' + q.id);
      };
      const latestOf = (quotes) => {
        const best = new Map();
        quotes.forEach(q => {
          const k = lineageOf(q), cur = best.get(k);
          const better = !cur || revOf(q) > revOf(cur) ||
            (revOf(q) === revOf(cur) && ((q.createdAt && q.createdAt.seconds) || 0) >= ((cur.createdAt && cur.createdAt.seconds) || 0));
          if (better) best.set(k, q);
        });
        return [...best.values()];
      };

      const [qUsersSnap, bsSnap, bkSnap] = await Promise.all([
        db.collection('users').get(),
        db.collection('bs_quotes').get(),
        db.collection('bk_quotes').get()
      ]);
      const allQuotes = [...bsSnap.docs, ...bkSnap.docs].map(d => ({ id: d.id, ...d.data() }));
      const due = latestOf(allQuotes).filter(q =>
        IN_PLAY.includes(q.status) &&
        typeof q.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}/.test(q.validUntil) &&
        q.validUntil <= horizonStr &&   // expiring within the horizon (or already past)
        !q.salesOrderId                  // not already converted to an order
      );
      quoteFollowupCount = due.length;

      if (due.length) {
        const awaiting = due.filter(q => q.shareToken && (!q.clientResponse || q.clientResponse.status === 'pending'));
        const label = q => `${q.quoteNumber || String(q.id).slice(-6).toUpperCase()} · ${q.clientName || 'client'}`;
        const shown = (awaiting.length ? awaiting : due).slice(0, 4).map(label).join(', ');
        const more = due.length > 4 ? ` +${due.length - 4} more` : '';
        const title = `🔔 ${due.length} quote${due.length > 1 ? 's' : ''} to follow up`;
        const body = awaiting.length
          ? `${awaiting.length} shared quote${awaiting.length > 1 ? 's' : ''} awaiting a client reply & expiring soon: ${shown}${more}. Follow up before they lapse.`
          : `${due.length} quote${due.length > 1 ? 's' : ''} expiring soon: ${shown}${more}. Follow up or re-quote.`;
        qUsersSnap.docs.forEach(doc => {
          const u = doc.data();
          if (u.status === 'inactive' || u.pendingPasswordSetup) return;
          const depts = Array.isArray(u.departments) ? u.departments
            : (typeof u.department === 'string' && u.department ? [u.department] : []);
          if (!['president', 'manager'].includes(u.role) && !depts.includes('Sales')) return;
          toNotify.push({
            ref: db.collection('notifications').doc(doc.id).collection('items').doc(),
            notifData: {
              title, body, icon: '🔔', type: 'quote_followup', link: 'dept:Sales',
              dedupKey: `quote-fu-${doc.id}-${todayStr}`
            }
          });
        });
      }
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] quote follow-ups failed:', e.message);
    }

    // ── 6. AR aging — job_projects with a PAST-DUE billing invoice (invoice.due
    //      before today) and a still-outstanding balance, so Finance chases
    //      collection instead of letting receivables silently age. AR is DERIVED
    //      (contractAmount − amountCollected, clamped ≥0) — never the stored
    //      arBalance, which is known to drift (see production.js renderProject-
    //      Lifecycle). Dept-targeted: president/manager/finance + Finance dept.
    //      Links to projects-lifecycle, where Record Payment lives.
    let arAgingCount = 0;
    try {
      const DAY_MS = 24 * 60 * 60 * 1000;
      const [arUsersSnap, projSnap] = await Promise.all([
        db.collection('users').get(),
        db.collection('job_projects').get()
      ]);
      const overdue = [];
      projSnap.docs.forEach(d => {
        const p = { id: d.id, ...d.data() };
        if (p.stage === 'cancelled') return;
        const ar = Math.max(0, (Number(p.contractAmount) || 0) - (Number(p.amountCollected) || 0));
        if (ar <= 0) return;
        const pastDues = (Array.isArray(p.invoices) ? p.invoices : [])
          .map(iv => (iv && typeof iv.due === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iv.due)) ? iv.due.slice(0, 10) : null)
          .filter(due => due && due < todayStr);
        if (!pastDues.length) return;
        const oldest = pastDues.sort()[0];
        const daysOverdue = Math.round((Date.parse(todayStr + 'T00:00:00Z') - Date.parse(oldest + 'T00:00:00Z')) / DAY_MS);
        overdue.push({ p, ar, daysOverdue });
      });

      arAgingCount = overdue.length;
      if (overdue.length) {
        overdue.sort((a, b) => b.daysOverdue - a.daysOverdue);
        const totalAr = overdue.reduce((s, o) => s + o.ar, 0);
        const label = o => `${o.p.clientName || o.p.projectNo || 'project'} (₱${(Number(o.ar) || 0).toLocaleString('en-PH')}, ${o.daysOverdue}d)`;
        const shown = overdue.slice(0, 4).map(label).join(', ');
        const more = overdue.length > 4 ? ` +${overdue.length - 4} more` : '';
        const title = `💰 ${overdue.length} overdue receivable${overdue.length > 1 ? 's' : ''}`;
        const body = `₱${totalAr.toLocaleString('en-PH')} past due across ${overdue.length} project${overdue.length > 1 ? 's' : ''}: ${shown}${more}. Open Projects to record collection.`;
        arUsersSnap.docs.forEach(doc => {
          const u = doc.data();
          if (u.status === 'inactive' || u.pendingPasswordSetup) return;
          const depts = Array.isArray(u.departments) ? u.departments
            : (typeof u.department === 'string' && u.department ? [u.department] : []);
          if (!['president', 'manager', 'finance'].includes(u.role) && !depts.includes('Finance')) return;
          toNotify.push({
            ref: db.collection('notifications').doc(doc.id).collection('items').doc(),
            notifData: {
              title, body, icon: '💰', type: 'ar_aging', link: 'projects-lifecycle',
              dedupKey: `ar-aging-${doc.id}-${todayStr}`
            }
          });
        });
      }
    } catch (e) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] AR aging failed:', e.message);
    }

    try {
      stats.notified = await commitInChunks(db, toNotify, null);
      console.log(`[scheduledDailyDigestChecks] ${stats.notified} notification(s) queued for ${todayStr} (gov bids flagged: ${govDeadlineCount}, quotes to follow up: ${quoteFollowupCount}, overdue receivables: ${arAgingCount})`);
    } catch (err) {
      stats.errors++;
      console.error('[scheduledDailyDigestChecks] commit failed:', err);
    }
    stats.govBidsFlagged = govDeadlineCount;
    await reportHealth(db, 'scheduledDailyDigestChecks', stats, 'Server-side deadline/low-stock/AEC/gov-bid digest');
    return null;
  });

/**
 * Phase 68 (V13-PLAN Part E, H3 completion) — server-side approval execution
 * for ca_deduct requests.
 *
 * Client-side, CashAdvance.planFor() (js/config.js ~L1663) reads the most
 * recent approved `approval_requests` doc of type 'ca_deduct' for
 * {userId, month} and trusts that doc's own `amount` field (clamped against
 * the user's live cash_advances balance at read time) to build the payroll
 * deduction plan. That is a request-doc field, not an authoritative
 * server-derived number — this trigger re-derives it the moment the request
 * flips to 'approved' and stamps the outcome back onto the request so a
 * tampered/stale `amount` can never reach payroll un-checked.
 *
 * ca_deduct request docs (client-created, js/departments.js Approvals flow)
 * carry no caId — CashAdvance.planFor() itself resolves the user's advances
 * by querying cash_advances where userId==uid && status=='approved' and
 * summing `balance` across them (oldest-first). We mirror that exact lookup
 * here rather than trusting any caId on the request.
 *
 * Idempotency: guarded by `appliedBy`. Once set (to 'server'), a re-fire of
 * this trigger (e.g. an unrelated field update on the same doc, or a retry)
 * is a no-op — the deduction is never re-applied or re-evaluated.
 */
exports.executeApprovalOnUpdate = functions
  .region('asia-east1')
  .firestore
  .document('approval_requests/{id}')
  .onUpdate(async (change, context) => {
    const db = admin.firestore();
    const { id } = context.params;
    const before = change.before.data() || {};
    const after  = change.after.data() || {};
    const stats  = { errors: 0, notified: 0 };

    try {
      // Only act on a fresh approval of a ca_deduct request that hasn't
      // already been server-applied.
      const justApproved = before.status !== 'approved' && after.status === 'approved';
      if (!justApproved || after.type !== 'ca_deduct' || after.appliedBy) {
        return null;
      }

      const uid   = after.userId;
      const month = after.month;
      const requestedAmount = Number(after.amount) || 0;

      if (!uid || !requestedAmount) {
        // Nothing sane to apply — flag for human review, but still guard so
        // we don't keep re-firing on this malformed doc.
        await change.after.ref.update({
          status: 'needs-review',
          appliedBy: 'server',
          appliedAmount: 0,
          appliedAt: admin.firestore.FieldValue.serverTimestamp(),
          reviewNote: 'ca_deduct approved with missing userId/amount — server declined to apply.'
        });
        stats.errors++;
        await reportHealth(db, 'executeApprovalOnUpdate', stats, 'ca_deduct server re-derivation');
        return null;
      }

      // Re-derive the authoritative balance the same way
      // CashAdvance.planFor() does: every approved cash_advances doc for
      // this user, balance summed (no caId trust).
      const caSnap = await db.collection('cash_advances')
        .where('userId', '==', uid).where('status', '==', 'approved').get();
      const caBalance = caSnap.docs.reduce((s, d) => s + (Number(d.data().balance) || 0), 0);
      const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

      if (requestedAmount > caBalance + 0.01) {
        // Requested more than the authoritative balance covers — reject
        // rather than over-deduct. Reviewer can re-submit a corrected amount.
        await change.after.ref.update({
          status: 'rejected',
          appliedBy: 'server',
          appliedAmount: 0,
          appliedAt: admin.firestore.FieldValue.serverTimestamp(),
          reviewNote: `Auto-rejected: requested ₱${requestedAmount.toFixed(2)} exceeds authoritative CA balance ₱${caBalance.toFixed(2)} for ${month || 'this month'}.`
        });
        console.warn(`[executeApprovalOnUpdate] ${id} rejected — requested ${requestedAmount} > balance ${caBalance} (uid ${uid})`);
      } else {
        const appliedAmount = round2(Math.min(requestedAmount, caBalance));
        await change.after.ref.update({
          appliedBy: 'server',
          appliedAmount,
          appliedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        stats.notified = 1;
        console.log(`[executeApprovalOnUpdate] ${id} applied ${appliedAmount} for uid ${uid} (${month || 'no month'})`);
      }
    } catch (e) {
      stats.errors++;
      console.error(`[executeApprovalOnUpdate] ${id} failed:`, e.message);
    }
    await reportHealth(db, 'executeApprovalOnUpdate', stats, 'ca_deduct server re-derivation');
    return null;
  });

/**
 * Phase 68 item 3 (Phase 30's deferred server half) — per-sender notification
 * rate observation.
 *
 * js/notifications.js `send()` (~L296) writes notifications/{targetUid}/items
 * docs with {title, body, icon, type, link, read, createdAt, dedupKey?,
 * taskId?, chatId?} — there is currently no sender/fromUid/createdBy field on
 * the doc itself, so per-sender attribution isn't available from the
 * notification doc alone in this release. We check a handful of plausible
 * field names defensively (senderUid/fromUid/createdBy/senderId/authorUid)
 * so this activates automatically if a future change adds one, and no-op
 * quietly otherwise rather than guessing.
 *
 * This release is observe-only: it counts sends into an hourly bucket doc
 * per sender and logs a system_health warning past the threshold. It does
 * NOT delete or block notifications — enforcement is an explicit follow-up
 * so we don't risk breaking legitimate broadcasts (digests, approvals) on a
 * first pass.
 */
const NOTIF_QUOTA_PER_HOUR = 200;

exports.sendNotificationQuota = functions
  .region('asia-east1')
  .firestore
  .document('notifications/{uid}/items/{itemId}')
  .onCreate(async (snap, context) => {
    const db = admin.firestore();
    const data = snap.data() || {};
    const stats = { errors: 0, notified: 0 };
    const senderUid = data.senderUid || data.fromUid || data.createdBy || data.senderId || data.authorUid || null;

    if (!senderUid) {
      // No sender attribution on this doc shape yet — nothing to rate-limit.
      return null;
    }

    try {
      const hourBucket = manilaDate().replace(/-/g, '') + '_' + new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCHours();
      const bucketRef = db.collection('notif_quota').doc(`${senderUid}_${hourBucket}`);

      const count = await db.runTransaction(async (tx) => {
        const doc = await tx.get(bucketRef);
        const next = (doc.exists ? (doc.data().count || 0) : 0) + 1;
        tx.set(bucketRef, {
          senderUid, hourBucket, count: next,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        return next;
      });

      if (count > NOTIF_QUOTA_PER_HOUR) {
        stats.errors = 0; // not a job error — a usage warning
        console.warn(`[sendNotificationQuota] sender ${senderUid} sent ${count} notifications in bucket ${hourBucket} (threshold ${NOTIF_QUOTA_PER_HOUR})`);
        await db.collection('system_health').doc('sendNotificationQuota').set({
          job: 'sendNotificationQuota',
          lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
          lastStatus: 'warn',
          errors: 0,
          notified: 0,
          label: `sender ${senderUid} over quota: ${count}/${NOTIF_QUOTA_PER_HOUR} in ${hourBucket} (observe-only, not blocked)`
        }, { merge: true });
      } else {
        stats.notified = 1;
      }
    } catch (e) {
      stats.errors++;
      console.error('[sendNotificationQuota] failed:', e.message);
      await reportHealth(db, 'sendNotificationQuota', stats, 'Per-sender notification rate observation');
    }
    return null;
  });

/**
 * Phase 74 (V13-PLAN, ROADMAP item 4) — quote acceptance -> job costing.
 *
 * Design constraint documented in ROADMAP.md item 4: `job_costs` read is
 * finance/admin-only (margins) and `bk_quotes`/`bs_quotes` read is
 * creator-or-admin only, so a sales user accepting a quote can neither
 * dedup against job_costs nor would finance be able to read the quote
 * client-side. This trigger runs server-side (admin SDK bypasses rules)
 * so no client read friction is introduced and job_costs stays
 * finance-read-only.
 *
 * Won-status evidence (js/departments.js ~L9650, the Sales "Create Sales
 * Order" flow that is the actual quote-acceptance path):
 *   await db.collection(qc).doc(d.id).update({ salesOrderId, projectId, status:'won' })
 * `status: 'won'` is what gets WRITTEN on acceptance for both bk_quotes and
 * bs_quotes. `status === 'accepted'` also appears (js/config.js L512,
 * window.isQuoteWon) but per that same line's comment is "kept for legacy
 * `quotes` docs only" (a different, older collection) — so both values are
 * treated as terminal-win here defensively, matching the app's own
 * canonical isQuoteWon() definition, while 'won' is the one this trigger
 * will actually observe in practice.
 *
 * job_costs field names (js/modules.js jobModal/renderJobs, the only writer
 * of this collection today) are: project, quoteRef, revenue, materialsCost,
 * laborCost, otherCost. This trigger seeds those same field names so the
 * existing Job Costing UI renders the doc with no changes.
 *
 * Idempotency:
 *  - onUpdate guard: only fires when status transitions INTO won/accepted
 *    (before wasn't already won/accepted) - re-fires on unrelated field
 *    edits of an already-won quote are no-ops.
 *  - Finance-data preservation: reads the existing job_costs/{quoteId} doc
 *    first. If it already exists, this trigger updates ONLY the
 *    quote-derived descriptive fields (project/quoteRef/revenue/
 *    needsCosting) and never touches materialsCost/laborCost/otherCost, so
 *    a finance user's entered costs survive any re-fire or re-acceptance.
 *    If the doc doesn't exist yet, it seeds materialsCost/laborCost from
 *    the quote's capitalMaterials/capitalLabor fields when present (else 0,
 *    flagged needsCosting:true).
 */
function makeOnQuoteWonHandler(collectionName) {
  return async (change, context) => {
    const db = admin.firestore();
    const { id } = context.params;
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    const stats = { errors: 0, notified: 0 };
    const WON_VALUES = ['won', 'accepted'];

    try {
      const wasWon = WON_VALUES.includes(before.status);
      const isWon = WON_VALUES.includes(after.status);
      if (wasWon || !isWon) {
        // Only act on a fresh transition INTO won/accepted.
        return null;
      }

      const jobCostsRef = db.collection('job_costs').doc(id);
      const existing = await jobCostsRef.get();

      // 2026-12-06 review Q1: quotes are stored as clientName / quoteNumber (js/app.js QUOTE_FILED). This read only
      // `client` / `qno`, so every job_costs doc seeded on a win had a blank client, project and quote reference.
      // The old names stay as a fallback for any legacy doc; total falls back to grandTotal like window.quoteWinStats.
      const clientName = after.clientName || after.client || '';
      const quoteNo = after.quoteNumber || after.qno || '';
      const revenue = Number(after.total) || Number(after.grandTotal) || 0;
      const project = clientName + (quoteNo ? ' — ' + quoteNo : '');
      const quoteRef = quoteNo;
      const hasCapital = (Number(after.capitalMaterials) || 0) > 0 || (Number(after.capitalLabor) || 0) > 0;

      if (existing.exists) {
        // Preserve any finance-entered costs — never touch cost fields on
        // an existing doc, only the quote-derived descriptive fields.
        await jobCostsRef.set({
          quoteId: id,
          quoteNumber: quoteRef,
          clientName,
          project,
          quoteRef,
          revenue,
          source: 'quote-accept',
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      } else {
        // No existing doc — seed it, including cost fields (0 / from
        // capital fields if the quote carries them).
        await jobCostsRef.set({
          quoteId: id,
          quoteNumber: quoteRef,
          clientName,
          project,
          quoteRef,
          revenue,
          materialsCost: hasCapital ? (Number(after.capitalMaterials) || 0) : 0,
          laborCost: hasCapital ? (Number(after.capitalLabor) || 0) : 0,
          otherCost: 0,
          needsCosting: !hasCapital,
          source: 'quote-accept',
          createdFrom: collectionName,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }

      stats.notified = 1;
      console.log(`[onQuoteWon:${collectionName}] ${id} -> job_costs/${id} (${existing.exists ? 'preserved existing costs' : 'seeded new doc'})`);
    } catch (e) {
      stats.errors++;
      console.error(`[onQuoteWon:${collectionName}] ${id} failed:`, e.message);
    }
    await reportHealth(db, 'onQuoteWon', stats, `Quote acceptance -> job_costs (${collectionName})`);
    return null;
  };
}

exports.onBkQuoteWon = functions
  .region('asia-east1')
  .firestore
  .document('bk_quotes/{id}')
  .onUpdate(makeOnQuoteWonHandler('bk_quotes'));

exports.onBsQuoteWon = functions
  .region('asia-east1')
  .firestore
  .document('bs_quotes/{id}')
  .onUpdate(makeOnQuoteWonHandler('bs_quotes'));

// ──────────────────────────────────────────────────────────────────────────
//  respondToQuote — CLIENT-QUOTE-PAGE-SPEC.md §4.2.
//
//  The public client-facing quote page (/q/?<token>) has NO login and NO
//  Firebase Auth session at all — not even anonymous auth. This callable is
//  therefore the ONLY write path for a client's Accept / Request-changes
//  response: firestore.rules' public_quotes block (see the match block next
//  to order_tracking) has no public create/update/delete rule anywhere, by
//  design (spec §4.1) — a rules-based public write could only ever touch the
//  mirror doc, but this feature also needs the INTERNAL bs_quotes/bk_quotes
//  doc's status flipped and Sales notified, both impossible for an anonymous
//  client under any rules. The Admin SDK bypasses rules entirely, so this one
//  function does all three server-side: validate+clamp untrusted input
//  (mirrors sendPushOnNotification's defensive style above — this is the
//  first Firestore-facing value written by a fully anonymous stranger
//  anywhere in this codebase), a Firestore TRANSACTION on the mirror doc for
//  a database-enforced once-only/replay guard (not just a UI-level check),
//  then a best-effort sync onto the internal quote + notifications.
//
//  Client call site: /q/index.html, via
//    firebase.app().functions('asia-east1').httpsCallable('respondToQuote')({token, action, name, note})
//  The region argument on the client is MANDATORY — without it the SDK
//  targets us-central1 (where this function does not exist) and every call
//  fails. No context.auth check here on purpose: the caller is, by design,
//  never signed in.
// ──────────────────────────────────────────────────────────────────────────
exports.respondToQuote = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    // 1. Validate & clamp. token is the public_quotes/{token} doc id — same
    // 8-24 char unambiguous-alphabet shape /q/index.html itself validates
    // client-side (spec §3.1: 8-24 so a future token-length change never
    // strands an already-shared link).
    const token  = (data && typeof data.token === 'string') ? data.token : '';
    const action = (data && typeof data.action === 'string') ? data.action : '';
    if (!/^[2-9a-zA-Z]{8,24}$/.test(token)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid or missing token.');
    }
    if (action !== 'accept' && action !== 'request_changes') {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid action.');
    }
    const name = ((data && typeof data.name === 'string') ? data.name : '').trim().slice(0, 120);
    // Strip real control characters only (keep \n/\r/\t — this is a
    // free-text note, not a single-line field) then clamp length.
    const stripControlChars = (s) => String(s == null ? '' : s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
    const note = stripControlChars((data && typeof data.note === 'string') ? data.note : '').slice(0, 2000).trim();
    if (action === 'request_changes' && !note) {
      throw new functions.https.HttpsError('invalid-argument', 'A note is required to request changes.');
    }

    const db = admin.firestore();
    const mirrorRef = db.collection('public_quotes').doc(token);
    const newStatus = action === 'accept' ? 'accepted' : 'changes_requested';

    // 2. Transaction on the mirror — not-exists / already-responded / expired
    // are all checked and written atomically so a replayed/parallel call can
    // never double-record a response (the once-only guard lives HERE, at the
    // database, not in the UI).
    let mirrorData;
    try {
      mirrorData = await db.runTransaction(async (tx) => {
        const snap = await tx.get(mirrorRef);
        if (!snap.exists) {
          throw new functions.https.HttpsError('not-found', 'This quote link is no longer available.');
        }
        const cur = snap.data() || {};
        const curResponseStatus = (cur.clientResponse && cur.clientResponse.status) || 'pending';
        if (curResponseStatus !== 'pending') {
          throw new functions.https.HttpsError('failed-precondition', 'A response was already recorded for this quotation.');
        }
        // Accept is blocked past validUntil (server-enforced — client-side
        // hiding of the button is cosmetic only). Request-changes stays open
        // past expiry on purpose: "please re-quote" is exactly the message an
        // expired client sends.
        if (action === 'accept' && cur.validUntil) {
          const todayStr = manilaDate();
          if (todayStr > cur.validUntil) {
            throw new functions.https.HttpsError('failed-precondition', 'This quotation has expired — please request an updated quote.');
          }
        }
        // Reveal-on-accept (go-live decision) — bankDetails are NEVER on the
        // mirror pre-accept (buildPublicQuoteDoc writes ''), so a link-holder
        // cannot read the deposit account from the raw doc before accepting.
        // On ACCEPT only, pull them from the source quote and write them onto
        // the mirror in this same atomic step. Both reads (mirror above, source
        // here) precede the write — valid transaction ordering. shareToken must
        // still match, so a stale/re-shared mirror can't reveal a moved quote's
        // account.
        let revealedBank = '';
        const src = cur.src || {};
        const scoll = (src.coll === 'bs_quotes' || src.coll === 'bk_quotes') ? src.coll : null;
        const qSnap = (scoll && typeof src.id === 'string' && src.id) ? await tx.get(db.collection(scoll).doc(src.id)) : null;
        // 2026-12-06 review Q2: a quote the team marked Lost (or Rejected) is closed. Before, its link still took an
        // answer and flipped the quote to 'accepted' with the lost reason still on it. Checked for BOTH actions, on
        // the source quote this link still belongs to (shareToken match), inside the transaction.
        if (qSnap && qSnap.exists && qSnap.data().shareToken === token
            && ['lost', 'rejected'].includes(qSnap.data().status)) {
          throw new functions.https.HttpsError('failed-precondition', 'This quotation is no longer open. Please contact us for an updated quote.');
        }
        if (action === 'accept' && qSnap && qSnap.exists && qSnap.data().shareToken === token) {
          revealedBank = qSnap.data().bankDetails || '';
        }
        const mirrorUpdate = {
          status: newStatus,
          clientResponse: { status: newStatus, name, note, respondedAt: admin.firestore.FieldValue.serverTimestamp() },
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (revealedBank) mirrorUpdate.bankDetails = revealedBank;
        tx.update(mirrorRef, mirrorUpdate);
        return { ...cur, _revealedBank: revealedBank };
      });
    } catch (e) {
      if (e instanceof functions.https.HttpsError) throw e;
      console.error('[respondToQuote] transaction failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not record your response — please try again.');
    }

    // 3. Best-effort: sync the internal quote + notify Sales/president. Never
    // rolled into the client's response — the transaction above already
    // committed, so any failure here is logged, not surfaced to the caller.
    try {
      const src = (mirrorData && mirrorData.src) || {};
      // Never trust src.coll as a raw path segment — allowlist first.
      const coll = (src.coll === 'bs_quotes' || src.coll === 'bk_quotes') ? src.coll : null;
      const quoteId = (typeof src.id === 'string' && src.id) ? src.id : '';
      if (coll && quoteId) {
        const qRef = db.collection(coll).doc(quoteId);
        const qSnap = await qRef.get();
        // Only flip the internal quote if it still points at THIS mirror — a
        // stale mirror left over from a re-share/revision must never touch a
        // quote that has since moved on.
        if (qSnap.exists && qSnap.data().shareToken === token) {
          const internalStatus = newStatus === 'accepted' ? 'accepted' : 'needs_revision';
          const clientResponse = { status: newStatus, name, note, respondedAt: admin.firestore.FieldValue.serverTimestamp() };
          await qRef.update({
            status: internalStatus,
            clientResponse,
            clientRespondedAt: admin.firestore.FieldValue.serverTimestamp(),
          });

          // QUOTE-BUILDER-CONFIGURATOR-SPEC §8.2 — a quote filed from a website request (kind 'qr') or a project brief (kind 'cir')
          // carries `sourceRef`: write the client's answer back onto THAT request. Own try/catch (Admin SDK, best-effort): a failure
          // here is logged and never reaches the client or the notifications below. The ref is shape-checked before it is used as a
          // document id; the new request status comes from the pure qr.requestStatusAfterResponse (accepted -> converted, never
          // demoting converted / archived; changes_requested leaves the status alone). The matching quotes[] entry always follows
          // the quote's own status. A transaction, so a revision filed in the same instant is not overwritten by this read-modify-write.
          try {
            const sref = qSnap.data().sourceRef;
            if (sref && typeof sref === 'object' && (sref.kind === 'qr' || sref.kind === 'cir')
                && typeof sref.ref === 'string' && /^(QR|CIR)-\d{6}-[A-Z0-9]{6}$/.test(sref.ref)) {
              const reqRef = db.collection(sref.kind === 'qr' ? 'quote_requests' : 'client_info_requests').doc(sref.ref);
              await db.runTransaction(async (tx) => {
                const reqSnap = await tx.get(reqRef);
                if (!reqSnap.exists) return;
                const existing = reqSnap.data() || {};
                const nextStatus = qr.requestStatusAfterResponse(existing.status, newStatus);
                const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
                if (nextStatus !== existing.status) patch.status = nextStatus;
                if (Array.isArray(existing.quotes)) {
                  patch.quotes = existing.quotes.map((q) => (q && q.docId === quoteId ? { ...q, status: internalStatus } : q));
                }
                tx.update(reqRef, patch);
              });
            }
          } catch (e) {
            console.error('[respondToQuote] request link sync failed (client response was already recorded):', e.message);
          }

          // Notify: quote creator + the president (if different).
          const notifyUids = new Set();
          const createdBy = qSnap.data().createdBy;
          if (createdBy) notifyUids.add(createdBy);
          try {
            const presSnap = await db.collection('users').where('role', '==', 'president').limit(1).get();
            presSnap.docs.forEach((d) => notifyUids.add(d.id));
          } catch (e) {
            console.error('[respondToQuote] president lookup failed:', e.message);
          }

          const title = newStatus === 'accepted' ? 'Quote accepted 🎉' : 'Changes requested';
          const clientName = mirrorData.clientName || name || 'Client';
          const quoteNumber = mirrorData.quoteNumber || quoteId;
          const total = Number(mirrorData.total) || 0;
          const noteSuffix = note ? (' — ' + note.slice(0, 140)) : '';
          const body = `${clientName} · ${quoteNumber} · ₱${total.toLocaleString('en-PH')}${noteSuffix}`;

          // Exact Notifs.send shape (js/notifications.js) so the existing
          // in-app inbox/toast pipeline + sendPushOnNotification (above) pick
          // this up with zero client-side changes.
          await Promise.all(Array.from(notifyUids).map((uid) =>
            db.collection('notifications').doc(uid).collection('items').add({
              title, body,
              icon: newStatus === 'accepted' ? '🎉' : '✏️',
              type: 'quote_response',
              link: coll === 'bk_quotes' ? 'bk-quotations' : 'bs-quotations',
              read: false,
              createdAt: admin.firestore.FieldValue.serverTimestamp(),
            }).catch((e) => console.error('[respondToQuote] notify failed for', uid, e.message))
          ));
        }
      }
    } catch (e) {
      console.error('[respondToQuote] internal quote sync failed (client response was already recorded):', e.message);
    }

    // 5. Return.
    return { ok: true, status: newStatus, bankDetails: (mirrorData && mirrorData._revealedBank) || '' };
  });

// ──────────────────────────────────────────────────────────────────────────
//  recordAttendancePunch (v14 P0 attendance-integrity fix)
//
//  THE PROBLEM THIS CLOSES: js/screens/worker.js's Type-B self-service
//  Time In/Out used to write inValid/outValid/timeIn/timeOut/hoursWorked
//  DIRECTLY from the client after doing its own geofence check in the
//  browser. firestore.rules' old self-service write rule trusted that
//  client-computed verdict outright (defaulting inValid/outValid to true with
//  no independent check) and had no server-side bound on which calendar date
//  a record could be written to. A worker with devtools (or a Fake-GPS app)
//  could therefore assert an on-site, valid-looking, or even BACKDATED shift
//  from anywhere — this is real pay, so that trust boundary was the actual
//  bug. This callable moves EVERY decision that determines whether a shift
//  gets paid onto the server, using the Admin SDK (which bypasses
//  firestore.rules entirely, so it works correctly regardless of what the
//  client-side rules currently allow — see the deploy-order note in the
//  accompanying report):
//    • Re-resolves the caller's worker_profiles doc server-side (linkedUid ==
//      auth uid), rejecting if none exists or the profile is inactive — the
//      client's own uid/profile pairing is never trusted as-is.
//    • RECOMPUTES the haversine geofence against geo_sites (active==true)
//      itself (see serverSiteMatch below — a hand-synced mirror of
//      js/geo-core.js's siteMatch/haversineMeters; Cloud Functions deploy
//      only bundles the functions/ directory per firebase.json, so this file
//      can't require() that sibling file directly).
//    • Rejects a GPS accuracy that's missing, non-positive, or coarser than
//      GEO_ACCURACY_FLOOR_M — a fix this unreliable can't be trusted to prove
//      anything about a geofence, no matter what distance it implies.
//    • Verifies the selfie: the URL must parse as this exact worker's own
//      attendance-selfies/{uid}/ Storage path, AND the object must actually
//      exist in the bucket (not just a well-formed URL) — fails CLOSED (an
//      unverifiable selfie is treated as invalid, not waved through) since
//      this is the core anti-fraud check, unlike the lower-stakes
//      fail-open quota checks elsewhere in this file.
//    • Bounds the record to a SERVER-computed Manila calendar day: Time In
//      always targets today; Time Out targets whichever shift the server
//      itself finds still open (today's, or an unclosed prior day's — see
//      resolveActiveRecordServer, a server-side twin of worker.js's
//      _resolveActiveRecord). The device clock is never consulted for either.
//    • Derives hoursWorked for Time Out from its OWN immutable server
//      timestamps (inAt/outAt, both admin.firestore.Timestamp.now() at the
//      moment each call runs) — never the device clock — and stamps
//      needsReview:true whenever the result exceeds MAX_SHIFT_HOURS (a
//      forgotten-clockout style shift is still recorded, but flagged before
//      it can reach payroll unchecked; the sibling HR "Load Kiosk Hours" view
//      surfaces this exact field).
//    • Is the SOLE writer of inValid/outValid/timeIn/timeOut/hoursWorked —
//      js/screens/worker.js's direct client write of these fields has been
//      REMOVED (not kept as a fallback); the only client-direct writes left
//      on this doc are the pre-punch audit `attempts` array and an advisory
//      `pendingPunch` marker for the offline queue UI (see report for the
//      accompanying firestore.rules tightening that makes this enforced,
//      not just voluntary).
//
//  Client call site: js/screens/worker.js _finishClockSubmission, via
//  firebase.functions().httpsCallable('recordAttendancePunch')({kind, lat,
//  lng, accuracy, selfieUrl, recordDate}). No .region() is set here (default
//  us-central1), matching this file's other onCall exports (adminResetPassword,
//  backfillUserClaims) and the client's own un-regioned httpsCallable() calls.
// ──────────────────────────────────────────────────────────────────────────

// Mirrors js/geo-core.js's GEO_ACCURACY_FLOOR_M — kept in sync by hand (see
// that file's own comment on why this can't be a shared import across the
// functions/ deploy boundary).
const GEO_ACCURACY_FLOOR_M = 100;

// A shift still open past this many hours is almost certainly a forgotten
// clock-out, not a real 16+ hour shift — recorded, but flagged for HR review
// rather than silently trusted for pay. Mirrors js/screens/worker.js's
// WB_MAX_SHIFT_HOURS (that copy only gates a client-side confirm dialog; THIS
// copy is what actually determines needsReview on the paid record).
const MAX_SHIFT_HOURS = 16;

// v14 P1.x offline-punch-time fix (OFFLINE-PUNCH-SPEC.md) — the
// `queuedPunchAt` trust contract. Oldest on-site instant a queued offline
// replay may claim. Matches the resolver depth (effective day + 1 prior day
// ≈ 48h): older punches can't land on a resolvable record anyway, and a
// >2-day self-served backdate is an HR manual-entry case, never a
// self-service one.
const QUEUED_PUNCH_MAX_AGE_MS = 48 * 60 * 60 * 1000;
// Device clocks (source of queuedAt = Date.now()) may skew slightly ahead
// of the server. Within this grace the claim is clamped to server-now;
// beyond it the claim is discarded as implausible (see classification).
const QUEUED_PUNCH_FUTURE_GRACE_MS = 2 * 60 * 1000;

// Same great-circle formula as js/geo-core.js's window.haversineMeters,
// hand-copied — see the comment block above on why this file can't
// require() that sibling module.
function haversineMetersServer(lat1, lng1, lat2, lng2) {
  lat1 = Number(lat1); lng1 = Number(lng1); lat2 = Number(lat2); lng2 = Number(lng2);
  if ([lat1, lng1, lat2, lng2].some((n) => !Number.isFinite(n))) return NaN;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return 6371000 * c; // WGS-84 mean Earth radius, meters
}

// Same "nearest-site-wins, accuracy is an anti-fraud-safe margin" semantics
// as js/geo-core.js's window.siteMatch (see that file's header) — hand-synced
// server twin, not a shared import (see comment block above).
function serverSiteMatch(lat, lng, accuracy, sites) {
  const active = (Array.isArray(sites) ? sites : []).filter((s) => s && s.active);
  const withDistance = active.map((s) => ({
    siteId: s.id,
    name: s.name || '',
    distanceM: haversineMetersServer(lat, lng, s.lat, s.lng),
    radiusM: Number(s.radiusM) || 0
  })).filter((s) => Number.isFinite(s.distanceM));
  if (!withDistance.length) return { inRange: false, nearest: null };
  const inRangeSites = withDistance.filter((s) => (s.distanceM + accuracy) <= s.radiusM);
  const pool = inRangeSites.length ? inRangeSites : withDistance;
  const nearest = pool.reduce((best, s) => (!best || s.distanceM < best.distanceM) ? s : best, null);
  return { inRange: inRangeSites.length > 0, nearest };
}

// Manila "HH:MM" — same UTC+8 shift-then-read trick as manilaDate() above
// (Asia/Manila has no DST, so a fixed offset never drifts). Mirrors
// js/screens/worker.js's _workerBizTimeHM.
function manilaTimeHM(date) {
  const shifted = new Date((date || new Date()).getTime() + 8 * 60 * 60 * 1000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

// Extract the attendance-selfies object path from a Storage download URL and
// confirm it belongs to THIS uid's own folder — never trust a client-supplied
// selfieUrl string at face value. Returns the decoded object path, or null if
// the URL doesn't parse as a Firebase Storage download URL under
// attendance-selfies/{uid}/.
function parseOwnSelfiePath(url, uid) {
  try {
    const u = new URL(url);
    if (!/(^|\.)firebasestorage\.googleapis\.com$/i.test(u.hostname)
      && !/(^|\.)storage\.googleapis\.com$/i.test(u.hostname)) {
      return null;
    }
    const m = u.pathname.match(/\/o\/([^/?]+(?:%2F[^/?]+)*)/i) || u.pathname.match(/\/o\/(.+)$/);
    if (!m) return null;
    const objectPath = decodeURIComponent(m[1]);
    const expectedPrefix = `attendance-selfies/${uid}/`;
    return objectPath.startsWith(expectedPrefix) ? objectPath : null;
  } catch (e) {
    return null;
  }
}

// Server-side twin of js/screens/worker.js's _resolveActiveRecord — same
// cross-midnight semantics, same reasoning (see that function's header):
// Time Out must close whichever shift is still open, today's or an unclosed
// prior day's, or the Manila-day boundary silently splits one shift into two
// broken records.
async function resolveActiveRecordServer(base, todayStr) {
  const todayRef = base.doc(todayStr);
  const todaySnap = await todayRef.get();
  const todayData = todaySnap.exists ? todaySnap.data() : null;
  if (todayData && todayData.timeIn && !todayData.timeOut) {
    return { dateStr: todayStr, ref: todayRef, data: todayData };
  }
  if (!todayData || !todayData.timeIn) {
    // v14 P1.x offline-punch-time fix — "yesterday" must be relative to the
    // EFFECTIVE day (todayStr, which for a queued replay can itself be a
    // past Manila day), never the server's own clock. Pure calendar-string
    // decrement, TZ-independent (Asia/Manila has no DST). For a live punch
    // todayStr === the server's own Manila day, so this yields the identical
    // result as the old Date.now()-based computation — one code path, no
    // branch needed.
    const yestStr = new Date(Date.parse(todayStr + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    const yestRef = base.doc(yestStr);
    const yestSnap = await yestRef.get();
    const yestData = yestSnap.exists ? yestSnap.data() : null;
    if (yestData && yestData.timeIn && !yestData.timeOut) {
      return { dateStr: yestStr, ref: yestRef, data: yestData };
    }
  }
  return { dateStr: todayStr, ref: todayRef, data: todayData || {} };
}

exports.recordAttendancePunch = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const uid = context.auth.uid;
  const db = admin.firestore();

  const kind = data && data.kind;
  if (kind !== 'in' && kind !== 'out') {
    throw new functions.https.HttpsError('invalid-argument', 'kind must be "in" or "out".');
  }

  // v14 P1.x offline-punch-time fix (OFFLINE-PUNCH-SPEC.md §1.2) —
  // `queuedPunchAt` trust contract. Parsed/classified immediately, BEFORE any
  // Firestore/Storage work, so a hard reject (too-old) costs nothing. Exactly
  // one of four states: absent (live punch — byte-identical to pre-fix
  // behavior), valid, degraded (malformed/future — claim discarded, punch
  // kept), too-old (hard reject, nothing written).
  const rawQueuedAt = data && data.queuedPunchAt;          // epoch ms, optional
  const nowMs = Date.now();                                 // one server "now" for classification

  let queuedReplay = false;      // true for BOTH valid and degraded claims
  let effectiveMs = nowMs;       // the instant that gets RECORDED
  let claimDegraded = null;      // 'malformed' | 'future' | null

  if (rawQueuedAt !== undefined && rawQueuedAt !== null) {
    queuedReplay = true;
    const isPositiveFiniteNumber = typeof rawQueuedAt === 'number' && Number.isFinite(rawQueuedAt) && rawQueuedAt > 0;

    if (isPositiveFiniteNumber && rawQueuedAt < nowMs - QUEUED_PUNCH_MAX_AGE_MS) {
      // too-old — HARD REJECT before any doc writes. Honoring it is a 48h+
      // backdating hole; recording it at server-now would fabricate a shift
      // on today's date the worker never punched. HR kiosk hand-entry is the
      // designed correction path.
      throw new functions.https.HttpsError('failed-precondition',
        'This queued punch is more than 48 hours old and can no longer be self-submitted — ask HR/Finance to enter this shift manually.',
        { permanent: true, reason: 'queued-punch-too-old' });
    }

    if (isPositiveFiniteNumber && rawQueuedAt <= nowMs + QUEUED_PUNCH_FUTURE_GRACE_MS) {
      // valid — never a future time (future-skew clamp).
      effectiveMs = Math.min(rawQueuedAt, nowMs);
    } else {
      // degraded — malformed (non-number/NaN/±Infinity/<=0) or >2min future.
      // Why not reject: rejecting turns a client bug / bad device clock into
      // a lost punch for an honest worker, while accepting-at-server-now
      // gives an attacker exactly what they'd get with no parameter at all —
      // nothing. Never backdates.
      claimDegraded = isPositiveFiniteNumber ? 'future' : 'malformed';
      effectiveMs = nowMs;
    }
  }

  // Derived values used everywhere below. For a live punch (queuedReplay ===
  // false) effectiveTs is a fresh Timestamp.now() — same call, same spot,
  // same behavior as before this fix; the live path is unchanged.
  const effectiveTs = queuedReplay ? admin.firestore.Timestamp.fromMillis(effectiveMs)
                                    : admin.firestore.Timestamp.now();
  const lagMin = queuedReplay ? Math.max(0, Math.round((nowMs - effectiveMs) / 60000)) : 0;

  const lat = Number(data && data.lat);
  const lng = Number(data && data.lng);
  const accuracy = Number(data && data.accuracy);
  const selfieUrl = (data && typeof data.selfieUrl === 'string') ? data.selfieUrl.trim() : '';
  // NOTE: the client also sends `data.recordDate` (a UX hint matching what its
  // own clock card is showing) — deliberately never read here. The whole
  // point of this function is that the record's date is a SERVER-derived
  // value (see resolveActiveRecordServer/manilaDate below), never a
  // client-supplied one; trusting it would reopen the exact backdating hole
  // this callable exists to close.

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new functions.https.HttpsError('invalid-argument', 'A valid position is required.');
  }
  if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > GEO_ACCURACY_FLOOR_M) {
    throw new functions.https.HttpsError('failed-precondition', 'GPS accuracy too weak to verify — move to open air and try again.');
  }
  if (!selfieUrl) {
    throw new functions.https.HttpsError('invalid-argument', 'A selfie is required.');
  }

  // Selfie must be this worker's OWN attendance-selfies object, and must
  // actually exist in the bucket — fails CLOSED on any doubt (see header).
  const objectPath = parseOwnSelfiePath(selfieUrl, uid);
  if (!objectPath) {
    throw new functions.https.HttpsError('invalid-argument', 'Selfie is missing or not recognized as yours.');
  }
  try {
    const [exists] = await admin.storage().bucket().file(objectPath).exists();
    if (!exists) {
      throw new functions.https.HttpsError('invalid-argument', 'Selfie upload could not be verified — try again.');
    }
  } catch (e) {
    if (e instanceof functions.https.HttpsError) throw e;
    console.error('[recordAttendancePunch] storage existence check failed:', e.message);
    throw new functions.https.HttpsError('internal', 'Could not verify the selfie upload — try again.');
  }

  // Resolve the caller's linked, active worker_profiles doc — the
  // linkedUid bridge documented in js/screens/worker.js's file header.
  const profSnap = await db.collection('worker_profiles').where('linkedUid', '==', uid).limit(1).get();
  if (profSnap.empty) {
    throw new functions.https.HttpsError('failed-precondition', 'Your account is not linked to a Worker Profile. Ask HR to link it.');
  }
  const profileDoc = profSnap.docs[0];
  const profileId = profileDoc.id;
  const profile = profileDoc.data();
  if (profile.status === 'inactive') {
    throw new functions.https.HttpsError('permission-denied', 'Your worker profile is inactive.');
  }

  // RECOMPUTE the geofence server-side — the client's own verdict (which ran
  // this same check first, for fast UI feedback) is never trusted as final.
  const sitesSnap = await db.collection('geo_sites').where('active', '==', true).get();
  const sites = sitesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (!sites.length) {
    throw new functions.https.HttpsError('failed-precondition', 'No active work sites are configured.');
  }
  const match = serverSiteMatch(lat, lng, accuracy, sites);
  if (!match.inRange) {
    const msg = match.nearest
      ? `You are ${Math.round(match.nearest.distanceM)}m from ${match.nearest.name} — outside the allowed radius.`
      : 'Not within range of any active work site.';
    throw new functions.https.HttpsError('failed-precondition', msg);
  }

  const base = db.collection('attendance_worker').doc(profileId).collection('records');
  // v14 P1.x offline-punch-time fix — serverTodayStr is the server's own
  // Manila calendar day (for guards/audit); todayStr is the punch's
  // EFFECTIVE Manila day and drives all record targeting. For a live punch
  // these are identical (effectiveTs === a fresh Timestamp.now()), so the
  // live path is unchanged. For a queued replay, todayStr can be up to 2
  // calendar days before serverTodayStr and never after it (future clamp).
  const serverTodayStr = manilaDate();
  const todayStr = manilaDate(effectiveTs.toDate());

  let targetDateStr, targetRef, existingData;
  let laterShiftOpen = false;
  let outBeforeIn = false;
  if (kind === 'in') {
    // Block a second concurrent Time In while a shift — today's, or an
    // unclosed prior day's — is already open. Evaluated against the
    // EFFECTIVE day, so a queued past-day replay is checked against ITS own
    // day, not the server's calendar today. Covers the duplicate-replay case
    // too: if a replay's first attempt actually landed server-side but the
    // client saw a network error and retries, the retry hits this guard and
    // the client drops the dupe (worker.js §3.3).
    const active = await resolveActiveRecordServer(base, todayStr);
    if (active.data && active.data.timeIn && !active.data.timeOut) {
      throw new functions.https.HttpsError('failed-precondition',
        `You already have an open shift from ${active.dateStr} (timed in ${active.data.timeIn}) — time out first.`,
        { permanent: true, reason: 'shift-already-open' });
    }

    // NEW (OFFLINE-PUNCH-SPEC §1.5.2) — already-recorded guard: a Time In
    // already on file for the effective day, open OR closed, can never be
    // overwritten by a second 'in' — otherwise a crafted queued replay could
    // move an already-recorded timeIn EARLIER (the clobber-backdate attack).
    // Reuses this read as existingData below rather than re-fetching after
    // field assembly. Applied to live punches too — deliberate tightening
    // that also fixes the latent quirk where a second live 'in' on a
    // completed day silently overwrote timeIn.
    targetDateStr = todayStr;
    targetRef = base.doc(todayStr);
    const freshSnap = await targetRef.get();
    existingData = freshSnap.exists ? freshSnap.data() : {};
    if (existingData.timeIn) {
      throw new functions.https.HttpsError('failed-precondition',
        `A Time In is already recorded for ${todayStr}.`,
        { permanent: true, reason: 'already-recorded' });
    }

    // NEW (OFFLINE-PUNCH-SPEC §1.5.3) — later-open-shift check, queued
    // past-day 'in' only: a queued 'in' landing on a PAST effective day must
    // not be rejected just because the worker has since punched in again
    // live on a later day — that's real, separate history (e.g. Monday's
    // queued 'in' never synced; Tuesday's live 'in' is legitimate).
    // needsReview is already forced for a queued claim, so HR sees the
    // dangling open pair. Never redirects the target — the record still
    // lands on todayStr (the effective day). At most 2 doc reads (48h max
    // window).
    if (queuedReplay && todayStr < serverTodayStr) {
      let cursor = todayStr;
      while (cursor < serverTodayStr) {
        cursor = new Date(Date.parse(cursor + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
        const laterSnap = await base.doc(cursor).get();
        const laterData = laterSnap.exists ? laterSnap.data() : null;
        if (laterData && laterData.timeIn && !laterData.timeOut) { laterShiftOpen = true; break; }
      }
    }
  } else {
    // Effective todayStr — a punch queued 23:50 that replays 00:10 next
    // Manila day has effective day = the PRIOR day and resolves that day's
    // open shift directly; a shift that crossed midnight before the punch
    // still resolves via the resolver's own prior-day branch (now
    // effective-relative, see resolveActiveRecordServer above).
    const active = await resolveActiveRecordServer(base, todayStr);
    if (!active.data || !active.data.timeIn || active.data.timeOut) {
      throw new functions.https.HttpsError('failed-precondition', 'No open shift found to time out.',
        { permanent: true, reason: 'no-open-shift' });
    }
    targetDateStr = active.dateStr;
    targetRef = active.ref;
    existingData = active.data;
  }

  // effectiveTs (classified above) is used for BOTH the stored inAt/outAt and
  // the hoursWorked math below — a concrete Timestamp value (not the
  // FieldValue.serverTimestamp() sentinel) because we need its actual value
  // immediately, in this same invocation, not just once Firestore resolves
  // the write. For a live punch it's the same Timestamp.now() this used to
  // be inline here; nowMs (classification-time Date.now()) is the separate
  // provenance/audit "now" used below.
  const timeStr = manilaTimeHM(effectiveTs.toDate());
  const distanceM = Math.round(match.nearest.distanceM);
  const accuracyRounded = Math.round(accuracy);

  const fields = { pendingPunch: admin.firestore.FieldValue.delete() };
  let needsReview = false;
  let hoursWorked = null;

  if (kind === 'in') {
    fields.timeIn = timeStr;
    fields.inLat = lat;
    fields.inLng = lng;
    fields.inDistanceM = distanceM;
    fields.inAccuracyM = accuracyRounded;
    fields.inSiteId = match.nearest.siteId;
    fields.inSelfieUrl = selfieUrl;
    fields.inValid = true;
    fields.inAt = effectiveTs;
    if (queuedReplay) {
      // Per-kind provenance (OFFLINE-PUNCH-SPEC §1.7) — absent entirely on
      // live punches (see the `if (queuedReplay)` guard).
      fields.inPunchSource = 'queued';
      fields.inSyncLagMin = lagMin;
      if (claimDegraded) fields.inClaimDegraded = claimDegraded;
    }
  } else {
    fields.timeOut = timeStr;
    fields.outLat = lat;
    fields.outLng = lng;
    fields.outDistanceM = distanceM;
    fields.outAccuracyM = accuracyRounded;
    fields.outSiteId = match.nearest.siteId;
    fields.outSelfieUrl = selfieUrl;
    fields.outValid = true;
    fields.outAt = effectiveTs;
    if (queuedReplay) {
      fields.outPunchSource = 'queued';
      fields.outSyncLagMin = lagMin;
      if (claimDegraded) fields.outClaimDegraded = claimDegraded;
    }

    // hoursWorked from IMMUTABLE SERVER timestamps — never the device clock.
    let inMs = null;
    if (existingData.inAt && typeof existingData.inAt.toMillis === 'function') {
      inMs = existingData.inAt.toMillis();
    } else if (existingData.timeIn) {
      // Legacy/pre-fix open shift with no server inAt (predates this
      // deploy) — fall back to the device-clock HH:MM the old client wrote,
      // anchored to the shift's own date. Lower-trust input, so always
      // flagged for review regardless of the resulting duration.
      const fallback = new Date(`${targetDateStr}T${existingData.timeIn}:00+08:00`);
      if (!isNaN(fallback.getTime())) { inMs = fallback.getTime(); needsReview = true; }
    }
    if (inMs != null) {
      hoursWorked = Math.max(0, (effectiveTs.toMillis() - inMs) / 3600000);
      // Claimed out before the recorded in (OFFLINE-PUNCH-SPEC §1.6) — the
      // Math.max(0, …) above already clamps to 0 hours (can never overpay);
      // this just flags it for HR. Review is already forced whenever this
      // matters (queuedReplay), but the flag is harmless to compute either way.
      if (effectiveTs.toMillis() < inMs) outBeforeIn = true;
    } else {
      hoursWorked = 0;
      needsReview = true; // couldn't derive a trustworthy in-time at all
    }
    if (hoursWorked > MAX_SHIFT_HOURS) needsReview = true;
    fields.hoursWorked = Math.round(hoursWorked * 100) / 100;
    if (needsReview) fields.needsReview = true;
  }

  // Forced review (OFFLINE-PUNCH-SPEC §1.7) — ANY claimed time, both kinds,
  // is always lower-trust: every request carrying queuedPunchAt gets
  // needsReview:true, even a 30-second lag. Never set to false here — this
  // only ever ADDS the flag, never clobbers a prior true from the branch
  // above.
  if (queuedReplay) fields.needsReview = true;

  const writeFields = { ...fields };
  if (queuedReplay) {
    // Server-written audit entry (OFFLINE-PUNCH-SPEC §1.7) — appended to the
    // same attempts[] array the client and geofence-failure paths already
    // use, inside this one write. ISO strings only — FieldValue.
    // serverTimestamp() is illegal inside arrayUnion, never a sentinel here.
    const corroborated = !!(existingData && existingData.pendingPunch &&
      existingData.pendingPunch.queuedAt === rawQueuedAt);
    writeFields.attempts = admin.firestore.FieldValue.arrayUnion({
      kind, valid: true, queuedReplay: true,
      claimedPunchAt: new Date(effectiveMs).toISOString(),      // what got recorded
      rawQueuedPunchAt: Number.isFinite(rawQueuedAt) ? new Date(rawQueuedAt).toISOString() : String(rawQueuedAt),
      serverSyncAt: new Date(nowMs).toISOString(),
      syncLagMin: lagMin,
      ...(claimDegraded ? { claimDegraded } : {}),
      ...(laterShiftOpen ? { laterShiftOpen: true } : {}),
      ...(outBeforeIn ? { outBeforeIn: true } : {}),
      // Soft corroboration only — an HR signal, never gates acceptance (the
      // client's advisory pendingPunch marker write is best-effort and can
      // legitimately be absent).
      corroborated,
      note: 'Offline queued replay — recorded at the claimed on-site time; flagged for HR review.',
      atServer: new Date(nowMs).toISOString()
    });
  }

  await targetRef.set({
    workerId: profileId,
    date: targetDateStr,
    recordedBy: uid,
    recordedByName: profile.name || '',
    recordedAt: admin.firestore.FieldValue.serverTimestamp(),
    // v14 attendance — explicit provenance: a record written by THIS callable is
    // geofence+selfie server-verified (js/screens/hr.js _hrVerifiedBadge reads it).
    // HR-kiosk hand-entries never set it, so they correctly show no verified badge.
    serverVerified: true,
    ...writeFields
  }, { merge: true });

  let message = kind === 'in'
    ? `Timed in at ${timeStr} — ${match.nearest.name}`
    : `Timed out at ${timeStr}`;
  if (queuedReplay) {
    message += ` (${targetDateStr}, synced ${lagMin} min late — flagged for HR review)`;
  }

  return {
    ok: true,
    message,
    timeStr,
    siteName: match.nearest.name,
    hoursWorked: kind === 'out' ? fields.hoursWorked : null,
    needsReview: !!fields.needsReview,
    queuedReplay,
    lagMin,
    recordedDate: targetDateStr,
    ...(claimDegraded ? { claimDegraded } : {})
  };
});

// ──────────────────────────────────────────────────────────────────────────
//  META (FACEBOOK) LEAD ADS WEBHOOK — specs/META-ADS-SPEC-2026-08-30.md
//
//  Meta calls this on every new Lead Ad submission (Page → leadgen webhook
//  subscription, set up per docs/META-ADS-SETUP.md). It also calls it once,
//  as a plain GET, to verify the subscription at setup time.
//
//  Three secrets, set via `firebase functions:secrets:set <NAME>` (never
//  committed — this repo is PUBLIC):
//    META_APP_SECRET   — the Meta app's secret, used to verify the
//                         X-Hub-Signature-256 HMAC on every POST delivery.
//    META_PAGE_TOKEN    — a Page access token with leads_retrieval, used to
//                         fetch the actual lead fields (Meta's webhook
//                         payload carries only a leadgen_id, never the PII).
//    META_VERIFY_TOKEN  — an arbitrary string Meta echoes back on the GET
//                         subscribe handshake; proves the callback URL is
//                         under our control. Generated at deploy time and
//                         handed to Neil out of band — see the setup doc.
//
//  Idempotency: meta_leads/{leadgenId}.create() is the ONLY claim on a given
//  delivery — a concurrent or Meta-retried redelivery of the same leadgen_id
//  loses the create() race (ALREADY_EXISTS) and is skipped. A processing
//  error after the claim is taken deletes the claim doc so a genuine Meta
//  retry (same leadgen_id, non-2xx response) can reprocess it from scratch.
//
//  PII handling: the claim/audit doc (meta_leads) never stores field_data —
//  only status + the resulting clientId. The clients doc IS the record.
// ──────────────────────────────────────────────────────────────────────────

const GRAPH_VER = 'v22.0';

/** HMAC-SHA256 hex digest — verifies Meta's X-Hub-Signature-256 header. */
function metaHmacHex(buf, secret) {
  return crypto.createHmac('sha256', secret).update(buf).digest('hex');
}

/** Constant-time string compare (length check first — timingSafeEqual throws
 *  on mismatched buffer lengths, which would itself leak a length signal). */
function metaSafeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Extracts name/email/phone/notes from Meta's field_data array
 * ([{name, values:[...]}, ...]) — mirrors the shape openLeadCaptureModal
 * (js/departments.js ~1493) builds by hand for a manually-captured lead.
 * Every field Meta sends that isn't name/email/phone becomes a "Label: value"
 * line in notes instead of being dropped.
 */
function parseMetaLeadFields(fieldData, leadgenId, formId, adName, campaignName) {
  const byName = {};
  (Array.isArray(fieldData) ? fieldData : []).forEach((f) => {
    const key = f && f.name;
    if (!key) return;
    const val = (f.values && f.values.length) ? String(f.values[0]) : '';
    byName[key] = val;
  });

  let name = byName.full_name
    || [byName.first_name, byName.last_name].filter(Boolean).join(' ').trim()
    || `Facebook Lead ${leadgenId}`;
  name = name.trim().slice(0, 200);

  const email = (byName.email || '').trim().slice(0, 120);
  const phone = (byName.phone_number || byName.phone || '').trim().slice(0, 120);

  const HANDLED = new Set(['full_name', 'first_name', 'last_name', 'email', 'phone_number', 'phone']);
  const extraLines = Object.keys(byName)
    .filter((k) => !HANDLED.has(k))
    .map((k) => `${k}: ${byName[k]}`);

  const prefix = `Facebook Lead Ad — form ${formId || '—'}, ad "${adName || '—'}", campaign "${campaignName || '—'}"`;
  const notes = [prefix, ...extraLines].join('\n').slice(0, 2000);

  return { name, email, phone, notes };
}

/**
 * Processes one leadgen change entry AFTER its meta_leads claim doc has been
 * created: fetches the lead's real fields from the Graph API, maps it onto an
 * app campaign (if the campaign's metaCampaignId matches), upserts the
 * clients doc (mirroring openLeadCaptureModal's dedupe/first-touch rules),
 * notifies Sales, and finalizes the claim doc. Throws on any failure so the
 * caller can roll back the claim for a retry.
 */
async function processMetaLead(db, leadgenId, claimRef) {
  const FieldValue = admin.firestore.FieldValue;

  // 4. Fetch the lead. NEVER log this URL — it embeds META_PAGE_TOKEN.
  const url = `https://graph.facebook.com/${GRAPH_VER}/${leadgenId}?fields=created_time,field_data,campaign_id,campaign_name,ad_id,ad_name,form_id&access_token=${process.env.META_PAGE_TOKEN}`;
  const resp = await fetch(url);
  if (!resp.ok) {
    console.error('[metaLeadWebhook] lead fetch failed — status', resp.status, 'leadgenId', leadgenId);
    throw new Error(`Graph API lead fetch returned ${resp.status}`);
  }
  const lead = await resp.json();

  // 5. Parse field_data into name/email/phone/notes.
  const { name, email, phone, notes: newNotes } = parseMetaLeadFields(
    lead.field_data, leadgenId, lead.form_id, lead.ad_name, lead.campaign_name);

  // 6. Campaign mapping (guard campaign_id absent).
  const metaCampaignId = lead.campaign_id != null ? String(lead.campaign_id) : '';
  let appCampaignId = null;
  let appCampaignName = '';
  if (metaCampaignId) {
    const campSnap = await db.collection('campaigns')
      .where('metaCampaignId', '==', metaCampaignId).limit(1).get();
    if (!campSnap.empty) {
      appCampaignId = campSnap.docs[0].id;
      appCampaignName = campSnap.docs[0].data().name || '';
    }
  }

  // 7. Client upsert — mirrors openLeadCaptureModal (js/departments.js ~1493).
  const nameKey = name.trim().toLowerCase().replace(/\s+/g, ' ');
  const clientsRef = db.collection('clients');
  const existingSnap = await clientsRef.where('nameKey', '==', nameKey).limit(1).get();

  let clientId;
  let company = '';
  if (!existingSnap.empty) {
    const existingDoc = existingSnap.docs[0];
    const existing = existingDoc.data() || {};
    const upd = {
      updatedAt: FieldValue.serverTimestamp(),
      leadOrigin: existing.leadOrigin || 'marketing',
      source: existing.source || 'FB',
      brands: FieldValue.arrayUnion('sales'),
    };
    if (!existing.campaignId && appCampaignId) upd.campaignId = appCampaignId;   // first-touch only
    // Fill-empty-only, same rule as openLeadCaptureModal. A Meta lead form's
    // field_data never yields a structured "company" value here (anything
    // beyond name/email/phone lands in notes instead), so there is nothing
    // to fill for company on this path.
    if (!existing.phone && phone) upd.phone = phone;
    if (!existing.email && email) upd.email = email;
    const merged = existing.notes ? (existing.notes + '\n\n' + newNotes) : newNotes;
    upd.notes = merged.slice(0, 4000);
    await existingDoc.ref.update(upd);
    clientId = existingDoc.id;
    company = existing.company || '';
  } else {
    const ref = await clientsRef.add({
      name, nameKey, brands: ['sales'], stage: 'lead', company: '', phone, email,
      address: '', notes: newNotes, followUpDate: '', lastContact: '', contactLog: [],
      leadOrigin: 'marketing', source: 'FB', campaignId: appCampaignId || null,
      handedOffAt: null, addedBy: 'meta-webhook', createdBy: 'meta-webhook',
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    clientId = ref.id;
  }

  // 8. Notify Sales — server-side sendToDept equivalent (legacy `department`
  // string field + current `departments` array field both queried and
  // merged/deduped by uid, same as every other department-wide notify).
  const [byLegacyDept, byDeptArray] = await Promise.all([
    db.collection('users').where('department', '==', 'Sales').get(),
    db.collection('users').where('departments', 'array-contains', 'Sales').get(),
  ]);
  const salesUids = new Set();
  byLegacyDept.docs.forEach((d) => salesUids.add(d.id));
  byDeptArray.docs.forEach((d) => salesUids.add(d.id));

  const body = `${name}${company ? ' · ' + company : ''} — Facebook Lead Ad`
    + `${appCampaignName ? ' · ' + appCampaignName : ''}. Open the Sales CRM to follow up.`;
  const toNotify = [];
  salesUids.forEach((uid) => {
    toNotify.push({
      ref: db.collection('notifications').doc(uid).collection('items').doc(),
      notifData: {
        title: '📥 New Facebook lead',
        body,
        icon: '📥',
        type: 'lead_handoff',
        link: 'dept:Sales',
        dedupKey: `meta_lead_${leadgenId}_${uid}`,
        // NO senderUid — this is a system send, deliberately exempt from the
        // per-sender push quota enforced in sendPushOnNotification above.
      },
    });
  });
  if (toNotify.length) await commitInChunks(db, toNotify, null);

  // 9. Finalize the claim doc. Never store field_data — the clients doc is
  // the record (PII duplication avoided).
  await claimRef.update({
    status: 'done',
    clientId,
    name,
    campaignId: appCampaignId || null,
    metaCampaignId: metaCampaignId || null,
    processedAt: FieldValue.serverTimestamp(),
  });
}

exports.metaLeadWebhook = functions
  .region('asia-east1')
  .runWith({ secrets: ['META_APP_SECRET', 'META_PAGE_TOKEN', 'META_VERIFY_TOKEN'] })
  .https.onRequest(async (req, res) => {
    // ── GET — subscription verification handshake ──
    if (req.method === 'GET') {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      if (mode === 'subscribe' && typeof token === 'string' && metaSafeEqual(token, process.env.META_VERIFY_TOKEN)) {
        res.status(200).send(req.query['hub.challenge']);
      } else {
        // Never log the expected token — even on a failed handshake.
        console.warn('[metaLeadWebhook] GET handshake rejected (mode/verify_token mismatch)');
        res.status(403).send('Forbidden');
      }
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).send('Method Not Allowed');
      return;
    }

    // ── POST — signature verification (req.rawBody is the v1 https runtime's
    // raw request buffer, needed for an exact HMAC over the wire bytes) ──
    const signatureHeader = req.get('x-hub-signature-256') || '';
    const expected = 'sha256=' + metaHmacHex(req.rawBody, process.env.META_APP_SECRET);
    if (!signatureHeader || !metaSafeEqual(signatureHeader, expected)) {
      console.warn('[metaLeadWebhook] signature missing or mismatched — rejecting delivery (body not logged)');
      res.status(401).send('Invalid signature');
      return;
    }

    const db = admin.firestore();
    // Meta ONLY redelivers on a non-2xx response — a 200 is a final ack. So a
    // per-entry failure (transient Graph blip, Firestore hiccup) must surface
    // as a 500 or the lead is silently lost forever. Safe to fail the WHOLE
    // delivery for one bad entry: successfully processed entries keep their
    // meta_leads claim doc, so the redelivery's create() loses ALREADY_EXISTS
    // and skips them — only the rolled-back entry actually reprocesses.
    let anyFailure = false;
    try {
      if (req.body && req.body.object === 'page' && Array.isArray(req.body.entry)) {
        for (const entry of req.body.entry) {
          const changes = Array.isArray(entry && entry.changes) ? entry.changes : [];
          for (const change of changes) {
            if (!change || change.field !== 'leadgen') continue;
            const value = change.value || {};
            const leadgenId = value.leadgen_id != null ? String(value.leadgen_id) : '';
            const pageId = value.page_id != null ? String(value.page_id) : '';
            if (!leadgenId) continue;

            const claimRef = db.collection('meta_leads').doc(leadgenId);
            try {
              await claimRef.create({
                status: 'processing',
                pageId,
                receivedAt: admin.firestore.FieldValue.serverTimestamp(),
              });
            } catch (claimErr) {
              // ALREADY_EXISTS (grpc status code 6) — a concurrent/retried
              // delivery already claimed this leadgen_id. Skip silently.
              if (claimErr && claimErr.code === 6) continue;
              console.error('[metaLeadWebhook] claim write failed for', leadgenId, claimErr && (claimErr.code || claimErr.message));
              anyFailure = true;
              continue;
            }

            try {
              await processMetaLead(db, leadgenId, claimRef);
            } catch (procErr) {
              console.error('[metaLeadWebhook] processing failed for', leadgenId, '—', procErr && procErr.message);
              await claimRef.delete().catch(() => {});
              anyFailure = true;
            }
          }
        }
      }
    } catch (err) {
      // Defensive — an unexpected top-level error must never leave Meta
      // without a response.
      console.error('[metaLeadWebhook] unexpected error processing delivery:', err && err.message);
      anyFailure = true;
    }

    // 10. Ack 2xx only when every entry landed; a 500 makes Meta redeliver
    // (with backoff), and the claim docs above make that redelivery exactly-
    // once per lead.
    if (anyFailure) res.status(500).send('Retry');
    else res.status(200).send('OK');
  });

// ──────────────────────────────────────────────────────────────────────────
//  Client portal callables — CLIENT-PORTAL-CHIBABS-SPEC.md §2 / §7.1.
//
//  Same shape as respondToQuote above: the public portal page
//  (barroindustries.com/projects/chibabs/projectconfirmation/) has no
//  Firebase Auth session at all, by owner ruling — the access CODE is the
//  gate, not the URL. firestore.rules therefore has no public read/write for
//  client_portals or any of its subcollections (see the §7.3 rules hunk),
//  and the three no-match collections (client_portal_secrets/_sessions/
//  _ratelimit) have no rules block at all — Firestore denies unmatched
//  paths, so those are Admin-SDK-only by construction. These four callables
//  are consequently the ONLY way any of this data moves: portalUnlock (code
//  → viewer token), portalState (token → current state, for revisits),
//  portalSign (the once-only signature guard), and portalAdminRotateCode
//  (staff-authenticated code rotation). All pure decision logic (code
//  hashing, rate-limit math, milestone/signature validation, the client
//  payload shape) lives in ./portal-core.js so it can be unit-tested without
//  an emulator; these functions are thin Admin-SDK/Firestore glue around it.
//
//  Region is asia-east1 on all four — MANDATORY on the client:
//    firebase.app().functions('asia-east1').httpsCallable('portalUnlock')(…)
//  No context.auth check on portalUnlock/portalState/portalSign — the
//  caller is anonymous by design. portalAdminRotateCode is the one
//  exception (staff-only, checked below).
// ──────────────────────────────────────────────────────────────────────────

const PORTAL_ID_RE = /^[a-z0-9-]{2,40}__[a-z0-9-]{2,40}$/;
const VIEWER_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The caller's address, derived ANTI-SPOOF. Returns portal-core's
 * `{ ip, family, trusted, source }` — never a bare string, so no call site
 * can accidentally use an untrusted value as if it were a real address.
 *
 * Was: "first entry of x-forwarded-for, else rawRequest.ip, else '0.0.0.0'".
 * That was spoofable end-to-end — Google APPENDS the address it saw to the
 * caller's XFF instead of replacing it, so the first entry is whatever the
 * caller typed, and a direct caller could mint a fresh per-IP rate-limit
 * bucket on every single request. See portal-core.js `clientIpFrom` for the
 * full write-up and the hop-count rule.
 *
 * FAIL CLOSED at every call site: `trusted === false` is a deny, never an
 * "unlimited" fall-through. The old '0.0.0.0' sentinel is gone — it was a
 * single shared bucket that any caller could opt into.
 */
function portalClientIp(context) {
  return portal.clientIpFrom(context && context.rawRequest);
}

/** Strip real control chars only (keep \n/\r/\t is NOT needed here — every
 *  portal text field is single-line — so this clamps to printable text,
 *  mirroring respondToQuote's stripControlChars but single-line-strict). */
function portalStripText(s) {
  return String(s == null ? '' : s).replace(/[\x00-\x1F\x7F]/g, '').trim();
}

function portalSha256Hex(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

// ── portalUnlock — §2.1 ─────────────────────────────────────────────────
exports.portalUnlock = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();

    const portalId = (data && typeof data.portalId === 'string') ? data.portalId : '';
    if (!PORTAL_ID_RE.test(portalId)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid portal link.');
    }
    const rawCode = (data && typeof data.code === 'string') ? data.code.slice(0, 32) : '';
    const code = portal.normalizeCode(rawCode);
    if (code.length !== 8) {
      throw new functions.https.HttpsError('invalid-argument', 'Enter your 8-character access code.');
    }

    const ipInfo = portalClientIp(context);
    const ipKey = portal.rateLimitIpKey(ipInfo);
    const userAgent = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['user-agent']) || '';
    // FAIL CLOSED. No trustworthy address ⇒ no per-IP bucket can be keyed,
    // so this attempt gets the SAME answer a locked-out caller gets (same
    // code, same wording — an attacker must not be able to tell the two
    // apart, or stripping the header would become an oracle). On the live
    // deployment this branch is unreachable: Google always appends the peer
    // to x-forwarded-for.
    if (!ipKey) {
      console.error('[portalUnlock] no trustworthy client IP — denying (source=%s)', ipInfo.source);
      throw new functions.https.HttpsError('resource-exhausted', 'Too many attempts. Try again in 15 minutes.');
    }
    const ip = ipInfo.ip;
    const ipBucketRef = db.collection('client_portal_ratelimit').doc(portalSha256Hex(portalId + '|' + ipKey));
    const secretsRef  = db.collection('client_portal_secrets').doc(portalId);
    const portalRef   = db.collection('client_portals').doc(portalId);

    // IMPORTANT — Firestore transaction semantics, not just control flow:
    // throwing INSIDE a runTransaction callback aborts the WHOLE transaction
    // and discards every tx.set/tx.create/tx.update staged before the throw.
    // An earlier version of this function staged the rate-limit-bucket
    // increment + the unlock_fail event and then threw permission-denied in
    // the same breath — which silently rolled back the very counter meant to
    // stop the brute force, so the lockout never engaged (found in
    // production end-to-end testing). The fix: the transaction callback
    // below NEVER throws — every path (locked / not-found / bad-code / ok)
    // instead RETURNS a verdict, so any writes it staged actually commit
    // when the callback resolves. The HttpsError is thrown AFTER
    // db.runTransaction has resolved, once we know the write (if any) is
    // already durable.
    let result;
    try {
      result = await db.runTransaction(async (tx) => {
        // 1. All reads first (transaction requirement) — secrets (which
        // carries the per-portal fail bucket), the per-IP bucket, and the
        // portal doc itself.
        const [secretsSnap, ipSnap, portalSnap] = await Promise.all([
          tx.get(secretsRef), tx.get(ipBucketRef), tx.get(portalRef),
        ]);
        const secretsData = secretsSnap.exists ? secretsSnap.data() : null;
        const ipBucketData = ipSnap.exists ? ipSnap.data() : null;
        const portalData = portalSnap.exists ? portalSnap.data() : null;

        // 2. Rate-limit gate on BOTH buckets, fail CLOSED. Checked before
        // the portal-existence check and before verifyCode — a caller
        // already locked out never learns anything more (§2.1 order). No
        // writes are staged on this path (a still-locked bucket's `next`
        // from rateLimitDecision is the bucket unchanged), so returning
        // without writing is correct here.
        const ipDecision = portal.rateLimitDecision(ipBucketData, nowMs, portal.RATE.ip);
        const portalDecision = portal.rateLimitDecision(secretsData ? secretsData.fail : null, nowMs, portal.RATE.portal);
        if (!ipDecision.allowed || !portalDecision.allowed) {
          const retryMs = Math.max(ipDecision.retryAfterMs || 0, portalDecision.retryAfterMs || 0);
          return { outcome: 'locked', retryMs };
        }

        // 3. Portal must exist and be reachable. Also no writes staged yet.
        if (!portalData || !['live', 'signed'].includes(portalData.status)) {
          return { outcome: 'not_found' };
        }

        const failWrite = (nextIp, nextPortalFail) => {
          tx.set(ipBucketRef, Object.assign({}, nextIp, { updatedAt: admin.firestore.FieldValue.serverTimestamp() }));
          if (secretsSnap.exists) tx.update(secretsRef, { fail: nextPortalFail });
          else tx.set(secretsRef, { fail: nextPortalFail }, { merge: true });
          tx.create(portalRef.collection('events').doc(), {
            at: admin.firestore.FieldValue.serverTimestamp(), kind: 'unlock_fail',
            actor: { type: 'client' }, ipHash: portalSha256Hex(ip), detail: {},
          });
        };

        // 4. No secrets doc means no code has ever been generated for this
        // portal — never distinguish this from "wrong code" to the caller,
        // but still bucket-count the attempt. Stage the writes, then RETURN
        // (not throw) so they commit.
        if (!secretsData) {
          failWrite(ipDecision.next, portalDecision.next);
          return { outcome: 'bad_code' };
        }

        const codeOk = portal.verifyCode(code, secretsData.codeSalt, secretsData.codeHash);
        if (!codeOk) {
          failWrite(ipDecision.next, portalDecision.next);
          return { outcome: 'bad_code' };
        }

        // 5. Success — reset both buckets, mint + store the viewer token,
        // log the event, bump lastViewedAt.
        const { token, tokenHash: tHash } = portal.newViewerToken();
        const expiresAtMs = nowMs + portal.SESSION_TTL_MS;
        tx.set(ipBucketRef, Object.assign({}, portal.bucketAfterSuccess(nowMs), { updatedAt: admin.firestore.FieldValue.serverTimestamp() }));
        tx.update(secretsRef, { fail: portal.bucketAfterSuccess(nowMs) });
        tx.set(db.collection('client_portal_sessions').doc(tHash), {
          portalId,
          generation: portalData.sessionsGeneration || 1,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          expiresAt: admin.firestore.Timestamp.fromMillis(expiresAtMs),
          lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
          uaHash: portalSha256Hex(userAgent),
          ipHash: portalSha256Hex(ip),
        });
        tx.create(portalRef.collection('events').doc(), {
          at: admin.firestore.FieldValue.serverTimestamp(), kind: 'unlock_ok',
          actor: { type: 'client' }, ipHash: portalSha256Hex(ip), detail: {},
        });
        tx.update(portalRef, { lastViewedAt: admin.firestore.FieldValue.serverTimestamp() });

        return { outcome: 'ok', token, expiresAtMs, portalData };
      });
    } catch (e) {
      console.error('[portalUnlock] transaction failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }

    // Only NOW — after any writes the verdict warranted have already
    // committed — do we raise the caller-facing error. Messages are
    // unchanged from before the fix: an attacker still cannot tell a locked
    // portal from a wrong code, or a wrong code from "no code ever issued".
    if (result.outcome === 'locked') {
      const minutes = Math.max(1, Math.ceil(result.retryMs / 60000));
      throw new functions.https.HttpsError('resource-exhausted', `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    }
    if (result.outcome === 'not_found') {
      throw new functions.https.HttpsError('not-found', "This link isn't active. Please check with Barro Kitchens.");
    }
    if (result.outcome === 'bad_code') {
      throw new functions.https.HttpsError('permission-denied', "That access code isn't right.");
    }

    // Assemble the response payload OUTSIDE the transaction — reading the
    // acceptance/updates docs isn't security-critical (the atomic guard
    // above already committed), just needed to build `state`.
    let acceptanceDoc = null;
    let updatesList = [];
    try {
      if (result.portalData.status === 'signed' && result.portalData.acceptance && result.portalData.acceptance.refNo) {
        const accSnap = await portalRef.collection('acceptances').doc(result.portalData.acceptance.refNo).get();
        if (accSnap.exists) acceptanceDoc = accSnap.data();
      }
      const updSnap = await portalRef.collection('updates').orderBy('at', 'desc').get();
      updatesList = updSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    } catch (e) {
      console.error('[portalUnlock] response payload assembly failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Something went wrong on our side — please try again in a moment.');
    }

    const state = portal.publicProjection(Object.assign({ id: portalId }, result.portalData), updatesList, { nowMs, acceptanceDoc });
    return { ok: true, viewerToken: result.token, expiresAt: new Date(result.expiresAtMs).toISOString(), state };
  });

// ── portalState — §2.2 ──────────────────────────────────────────────────
exports.portalState = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();

    const portalId = (data && typeof data.portalId === 'string') ? data.portalId : '';
    const viewerToken = (data && typeof data.viewerToken === 'string') ? data.viewerToken : '';
    if (!PORTAL_ID_RE.test(portalId) || !VIEWER_TOKEN_RE.test(viewerToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please enter your access code again.');
    }

    const tHash = portal.tokenHash(viewerToken);
    const sessionRef = db.collection('client_portal_sessions').doc(tHash);
    const portalRef = db.collection('client_portals').doc(portalId);

    let sessionData, portalData;
    try {
      const [sessionSnap, portalSnap] = await Promise.all([sessionRef.get(), portalRef.get()]);
      sessionData = sessionSnap.exists ? sessionSnap.data() : null;
      portalData = portalSnap.exists ? portalSnap.data() : null;
    } catch (e) {
      console.error('[portalState] read failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }

    const valid = !!(sessionData && portalData
      && sessionData.portalId === portalId
      && portal.sessionValid(sessionData, { nowMs, generation: portalData.sessionsGeneration || 1, portalId })
      && ['live', 'signed'].includes(portalData.status));
    if (!valid) {
      throw new functions.https.HttpsError('unauthenticated', 'Please enter your access code again.');
    }

    // Best-effort: throttle lastSeenAt bump (only if stale >10 min) and log
    // at most one `view` event per session per hour via a deterministic doc
    // id (same dedup-by-id idiom as dedupDocId above) — never fails the call.
    try {
      const lastSeenMs = sessionData.lastSeenAt && typeof sessionData.lastSeenAt.toMillis === 'function'
        ? sessionData.lastSeenAt.toMillis() : 0;
      const writes = [];
      if (!lastSeenMs || (nowMs - lastSeenMs) > 10 * 60 * 1000) {
        writes.push(sessionRef.update({ lastSeenAt: admin.firestore.FieldValue.serverTimestamp() }));
      }
      const hourBucket = Math.floor(nowMs / 3600000);
      const viewEventId = dedupDocId(`view_${tHash}_${hourBucket}`);
      writes.push(portalRef.collection('events').doc(viewEventId).set({
        at: admin.firestore.FieldValue.serverTimestamp(), kind: 'view', actor: { type: 'client' }, detail: {},
      }));
      await Promise.all(writes);
    } catch (e) {
      console.error('[portalState] best-effort view/lastSeen update failed:', e.message);
    }

    let acceptanceDoc = null;
    let updatesList = [];
    try {
      if (portalData.status === 'signed' && portalData.acceptance && portalData.acceptance.refNo) {
        const accSnap = await portalRef.collection('acceptances').doc(portalData.acceptance.refNo).get();
        if (accSnap.exists) acceptanceDoc = accSnap.data();
      }
      const updSnap = await portalRef.collection('updates').orderBy('at', 'desc').get();
      updatesList = updSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    } catch (e) {
      console.error('[portalState] response payload assembly failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Something went wrong on our side — please try again in a moment.');
    }

    const state = portal.publicProjection(Object.assign({ id: portalId }, portalData), updatesList, { nowMs, acceptanceDoc });
    return { ok: true, state };
  });

// ── portalSign — §2.3. The once-only guard — same pattern as
// respondToQuote's transaction above: asserts acceptance == null &&
// status === 'live' and writes both in the SAME commit, at the database,
// never trusting a UI-level "already signed" check. ──────────────────────
exports.portalSign = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();

    const portalId = (data && typeof data.portalId === 'string') ? data.portalId : '';
    const viewerToken = (data && typeof data.viewerToken === 'string') ? data.viewerToken : '';
    if (!PORTAL_ID_RE.test(portalId) || !VIEWER_TOKEN_RE.test(viewerToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please enter your access code again.');
    }

    // 1. Validate & clamp every untrusted field before touching Firestore —
    // exactly respondToQuote's style.
    const rawSigner = (data && data.signer) || {};
    const signer = {
      name: portalStripText(rawSigner.name).slice(0, 120),
      email: portalStripText(rawSigner.email).slice(0, 160),
      phone: portalStripText(rawSigner.phone).slice(0, 32),
      designation: portalStripText(rawSigner.designation).slice(0, 80),
      company: portalStripText(rawSigner.company).slice(0, 120),
    };
    if (signer.name.length < 2) throw new functions.https.HttpsError('invalid-argument', 'Enter your full name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signer.email)) throw new functions.https.HttpsError('invalid-argument', 'Enter a valid e-mail address.');
    if (!/^[0-9+\-\s]{6,32}$/.test(signer.phone)) throw new functions.https.HttpsError('invalid-argument', 'Enter a valid mobile number.');
    if (!signer.company) throw new functions.https.HttpsError('invalid-argument', 'Enter the company name.');

    const typedName = portalStripText(data && data.typedName).slice(0, 120);
    if (typedName.length < 2) throw new functions.https.HttpsError('invalid-argument', 'Type your full name to confirm.');

    const signatureMode = data && data.signatureMode;
    if (signatureMode !== 'drawn' && signatureMode !== 'typed') {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid signature mode.');
    }
    const signaturePngIn = (data && typeof data.signaturePng === 'string') ? data.signaturePng : null;
    if (signatureMode === 'drawn') {
      const check = portal.validateSignaturePng(signaturePngIn);
      if (!check.ok) throw new functions.https.HttpsError('invalid-argument', check.error || 'Invalid signature image.');
    } else {
      if (signaturePngIn !== null) throw new functions.https.HttpsError('invalid-argument', 'Invalid signature payload.');
      const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (norm(typedName) !== norm(signer.name)) throw new functions.https.HttpsError('invalid-argument', 'Typed name must match your full name.');
    }

    const rawAgreements = (data && data.agreements) || {};
    const agreements = {
      scope: rawAgreements.scope === true,
      price: rawAgreements.price === true,
      terms: rawAgreements.terms === true,
      payment: rawAgreements.payment === true,
    };

    const rawPrivacy = (data && data.privacy) || {};
    if (rawPrivacy.consent !== true) {
      throw new functions.https.HttpsError('invalid-argument', 'Please accept the privacy notice.');
    }
    if (rawPrivacy.noticeVersion !== portal.PRIVACY_NOTICE.version) {
      throw new functions.https.HttpsError('failed-precondition', 'The privacy notice was updated — please reload and review it again.');
    }

    // Forensic only — portalSign is gated by a valid viewer token, not by a
    // per-IP bucket, so there is nothing here to fail closed ON. An
    // untrusted address is therefore RECORDED AS NULL (with the flag below)
    // rather than blocking a legitimate contract signature. Before this fix
    // the acceptance record stored whatever string the caller put in its own
    // x-forwarded-for header, silently, as if it were evidence.
    const ipInfo = portalClientIp(context);
    const ip = ipInfo.trusted ? ipInfo.ip : null;
    const userAgent = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['user-agent']) || '';
    const acceptLanguage = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['accept-language']) || '';

    const sessionRef = db.collection('client_portal_sessions').doc(portal.tokenHash(viewerToken));
    const portalRef = db.collection('client_portals').doc(portalId);

    let txResult;
    try {
      txResult = await db.runTransaction(async (tx) => {
        const [sessionSnap, portalSnap] = await Promise.all([tx.get(sessionRef), tx.get(portalRef)]);
        const sessionData = sessionSnap.exists ? sessionSnap.data() : null;
        const portalData = portalSnap.exists ? portalSnap.data() : null;

        if (!portalData || !sessionData || sessionData.portalId !== portalId
            || !portal.sessionValid(sessionData, { nowMs, generation: portalData.sessionsGeneration || 1, portalId })) {
          throw new functions.https.HttpsError('unauthenticated', 'Please enter your access code again.');
        }
        // The once-only guard: status AND acceptance checked together,
        // written together below — never separately.
        if (portalData.status !== 'live') {
          const msg = portalData.status === 'signed'
            ? 'A signature was already recorded for this proposal.'
            : 'This proposal is closed.';
          throw new functions.https.HttpsError('failed-precondition', msg);
        }
        if (portalData.acceptance != null) {
          throw new functions.https.HttpsError('failed-precondition', 'A signature was already recorded for this proposal.');
        }

        const requiredKeys = Array.isArray(portalData.agreementsRequired) && portalData.agreementsRequired.length
          ? portalData.agreementsRequired : ['scope', 'price', 'terms', 'payment'];
        if (!requiredKeys.every((k) => agreements[k] === true)) {
          throw new functions.https.HttpsError('invalid-argument', 'Please accept all four agreements before signing.');
        }

        const validUntil = portalData.proposal && portalData.proposal.validUntil;
        const today = manilaDate();
        if (validUntil && today > validUntil) {
          throw new functions.https.HttpsError('failed-precondition', "This proposal's validity period has ended — please contact Barro Kitchens for an updated one.");
        }

        // Generate refNo, retrying once on a same-day collision.
        let ref = portal.refNo(nowMs);
        let acceptanceRef = portalRef.collection('acceptances').doc(ref);
        let acceptanceSnap = await tx.get(acceptanceRef);
        if (acceptanceSnap.exists) {
          ref = portal.refNo(nowMs);
          acceptanceRef = portalRef.collection('acceptances').doc(ref);
          acceptanceSnap = await tx.get(acceptanceRef);
          if (acceptanceSnap.exists) {
            throw new functions.https.HttpsError('internal', 'Could not record your signature — please try again.');
          }
        }

        const milestonesFrozen = (Array.isArray(portalData.milestones) ? portalData.milestones : [])
          .map((m) => ({ key: m.key, pct: m.pct, amount: m.amount }));
        const signedOnManila = manilaDate();

        tx.create(acceptanceRef, {
          refNo: ref, portalId,
          signedAt: admin.firestore.FieldValue.serverTimestamp(),
          signedOnManila,
          signer, typedName, signatureMode,
          signaturePng: signatureMode === 'drawn' ? signaturePngIn : null,
          agreements,
          privacy: { consent: true, noticeVersion: rawPrivacy.noticeVersion, noticeSha256: portal.privacyNoticeSha256(), consentedAt: admin.firestore.FieldValue.serverTimestamp() },
          figuresAtSigning: {
            contractTotal: portalData.figures && portalData.figures.contractTotal,
            milestones: milestonesFrozen,
            validUntil,
            proposalNumber: portalData.proposal && portalData.proposal.number,
          },
          client: { ip, ipTrusted: ipInfo.trusted === true, userAgent: String(userAgent).slice(0, 512), acceptLanguage: String(acceptLanguage).slice(0, 64) },
          sessionTokenHash: portal.tokenHash(viewerToken),
          codeVersion: portalData.codeVersion || 1,
        });

        // Once-only guard: acceptance summary + status flip in the SAME commit.
        tx.update(portalRef, {
          status: 'signed',
          acceptance: { refNo: ref, signedAt: admin.firestore.FieldValue.serverTimestamp(), signerName: signer.name, signerEmail: signer.email, signatureMode },
          'progress.currentStep': 1,
          'progress.steps.1': { state: 'current', on: signedOnManila, note: '' },
        });

        return { ref, portalData, signedOnManila };
      });
    } catch (e) {
      if (e instanceof functions.https.HttpsError) throw e;
      console.error('[portalSign] transaction failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not record your signature — please try again.');
    }

    // 3. Best-effort post-commit work — NEVER fails the client's call, the
    // transaction above already committed: sign_ok event, outbox doc,
    // President notification (exact notifications/{uid}/items shape so
    // sendPushOnNotification + the in-app inbox pick it up with zero
    // client-side changes).
    try {
      const acceptanceForOutbox = { refNo: txResult.ref, signer, signedOnManila: txResult.signedOnManila };
      const body = portal.buildOutboxBody(Object.assign({ id: portalId }, txResult.portalData), acceptanceForOutbox);
      const proposalNumber = (txResult.portalData.proposal && txResult.portalData.proposal.number) || '';
      const subject = `Confirmation received — Proposal ${proposalNumber} (Ref ${txResult.ref})`;

      await portalRef.collection('events').add({
        at: admin.firestore.FieldValue.serverTimestamp(), kind: 'sign_ok',
        actor: { type: 'client' }, detail: { refNo: txResult.ref },
      });
      await db.collection('client_portal_outbox').doc(txResult.ref).set({
        portalId, refNo: txResult.ref,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        to: signer.email, toName: signer.name,
        subject, body, status: 'pending',
      });

      const clientName = (txResult.portalData.client && txResult.portalData.client.name) || '';
      const presSnap = await db.collection('users').where('role', '==', 'president').limit(1).get();
      await Promise.all(presSnap.docs.map((d) =>
        db.collection('notifications').doc(d.id).collection('items').add({
          title: `✍️ Proposal signed — ${clientName}`,
          body: `${signer.name} · ${proposalNumber} · Ref ${txResult.ref}`,
          icon: '✍️', type: 'client_portal_signed', link: 'client-portals', read: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        }).catch((e) => console.error('[portalSign] notify failed for', d.id, e.message))
      ));
    } catch (e) {
      console.error('[portalSign] post-commit best-effort work failed (signature already recorded):', e.message);
    }

    // 4. Response payload assembly (not security-critical — the commit above
    // already happened).
    let refreshedPortalData = txResult.portalData;
    let updatesList = [];
    let acceptanceDocForState = null;
    try {
      const freshSnap = await portalRef.get();
      if (freshSnap.exists) refreshedPortalData = freshSnap.data();
      const updSnap = await portalRef.collection('updates').orderBy('at', 'desc').get();
      updatesList = updSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
      const accSnap = await portalRef.collection('acceptances').doc(txResult.ref).get();
      if (accSnap.exists) acceptanceDocForState = accSnap.data();
    } catch (e) {
      console.error('[portalSign] response payload assembly failed:', e.message);
    }

    const state = portal.publicProjection(Object.assign({ id: portalId }, refreshedPortalData), updatesList, { nowMs, acceptanceDoc: acceptanceDocForState });

    return {
      ok: true,
      receipt: {
        refNo: txResult.ref,
        signedAt: new Date().toISOString(),
        signerName: signer.name,
        signerEmail: signer.email,
        proposalNumber: (txResult.portalData.proposal && txResult.portalData.proposal.number) || '',
        contractTotal: (txResult.portalData.figures && txResult.portalData.figures.contractTotal) || 0,
        noticeVersion: rawPrivacy.noticeVersion,
      },
      state,
    };
  });

// ── portalAdminRotateCode — §2.4 (staff-authenticated) ──────────────────
exports.portalAdminRotateCode = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
    }
    const db = admin.firestore();
    const uid = context.auth.uid;

    let role = null;
    try {
      const uSnap = await db.collection('users').doc(uid).get();
      role = uSnap.exists ? (uSnap.data().role || null) : null;
    } catch (e) {
      console.error('[portalAdminRotateCode] role lookup failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not verify your account — please try again.');
    }
    if (role !== 'president' && role !== 'manager') {
      throw new functions.https.HttpsError('permission-denied', 'You do not have permission to do this.');
    }

    const portalId = (data && typeof data.portalId === 'string') ? data.portalId : '';
    if (!PORTAL_ID_RE.test(portalId)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid portal.');
    }

    const portalRef = db.collection('client_portals').doc(portalId);
    const secretsRef = db.collection('client_portal_secrets').doc(portalId);

    let code, newVersion;
    try {
      await db.runTransaction(async (tx) => {
        const [portalSnap, secretsSnap] = await Promise.all([tx.get(portalRef), tx.get(secretsRef)]);
        if (!portalSnap.exists) {
          throw new functions.https.HttpsError('not-found', 'Portal not found.');
        }
        code = portal.generateCode();
        const hashed = portal.hashCode(code.replace(/-/g, ''));
        const prevVersion = secretsSnap.exists ? (secretsSnap.data().codeVersion || 0) : 0;
        newVersion = prevVersion + 1;
        tx.set(secretsRef, {
          codeHash: hashed.hashHex, codeSalt: hashed.saltHex, codeAlgo: hashed.algo,
          codeVersion: newVersion,
          codeRotatedAt: admin.firestore.FieldValue.serverTimestamp(), codeRotatedBy: uid,
          fail: portal.bucketAfterSuccess(Date.now()),
        });
        tx.update(portalRef, { codeVersion: newVersion });
        tx.create(portalRef.collection('events').doc(), {
          at: admin.firestore.FieldValue.serverTimestamp(), kind: 'code_rotated',
          actor: { type: 'staff', uid }, detail: { codeVersion: newVersion },
        });
      });
    } catch (e) {
      if (e instanceof functions.https.HttpsError) throw e;
      console.error('[portalAdminRotateCode] transaction failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not rotate the code — please try again.');
    }

    return { ok: true, code, codeVersion: newVersion };
  });

// ──────────────────────────────────────────────────────────────────────────
//  Client Information Request callables — CLIENT-INFO-REQUEST-SPEC.md §2.
//
//  Sibling of the client-portal callables directly above: a public, no-account
//  intake form (barroindustries.com/sales/clientinformationrequest/) with NO
//  Firebase Auth session for the four public callables (cirStartDraft/
//  cirUploadPhoto/cirRemovePhoto/cirSubmit) — cirAdminDelete is the one
//  staff-authenticated exception, mirroring portalAdminRotateCode. All pure
//  decision logic (form validation, JPEG magic-byte check, bot/duplicate
//  guards, refNo/photoId minting, the notification/summary shape) lives in
//  ./cir-core.js — required as `cir` at the top of this file — so it can be
//  unit-tested without an emulator; these functions are thin Admin-SDK glue
//  around it, reusing portal-core.js's rateLimitDecision/manilaDateFrom/
//  tokenHash/newViewerToken and this file's own portalClientIp/
//  portalSha256Hex/manilaDate/dedupDocId/commitInChunks helpers rather than
//  reimplementing any of them.
//
//  cir_drafts / cir_ratelimit / cir_abuse have NO firestore.rules match block
//  at all (Admin-SDK only, see the §3.1 rules hunk) — these five callables
//  are consequently the ONLY way any of this data moves, and Storage writes
//  for photos are Admin-SDK-only too (storage.rules §3.2: `allow write: if
//  false` on the client-info-requests/{ref}/{fileName} block; the 4-segment
//  drafts/ path matches no block at all).
//
//  Region is asia-east1 on all five — MANDATORY on the client:
//    firebase.app().functions('asia-east1').httpsCallable('cirStartDraft')(…)
// ──────────────────────────────────────────────────────────────────────────

function cirIpBucketRef(db, scope, ipKey) {
  return db.collection('cir_ratelimit').doc(portalSha256Hex(scope + '|' + ipKey));
}

/**
 * The rate-limit bucket key for this caller, or a FAIL-CLOSED throw.
 *
 * `portalClientIp()` returns portal-core's `{ip, family, trusted, source}` —
 * an OBJECT, deliberately, so that an untrusted address cannot be used as if
 * it were a real one. Passing it straight into a doc-id string (which is what
 * `scope + '|' + ip` did while the anti-spoof change and this feature were in
 * flight at the same time) stringifies to the literal '[object Object]',
 * collapsing EVERY caller into one shared bucket — 20 starts/hour, 80
 * photos/hour and 5 submits/DAY for the whole internet combined, i.e. the
 * first five submitters lock out everyone else for 24 hours.
 *
 * The denial below is byte-identical to cirRateLimit's own wording, so a
 * caller can't tell "no trustworthy IP" from "actually rate limited".
 */
function cirRequireIpKey(db, ipInfo) {
  const key = portal.rateLimitIpKey(ipInfo);
  if (!key) {
    console.error('[cir] no trustworthy client IP — denying (source=%s)', ipInfo && ipInfo.source);
    cirLogAbuse(db, 'rate_limited', '', { reason: 'untrusted_ip' }).catch(() => {});
    throw new functions.https.HttpsError('resource-exhausted', 'Too many requests from this connection. Try again in 15 minutes.');
  }
  return key;
}
function cirGlobalSubmitBucketRef(db) {
  return db.collection('cir_ratelimit').doc('global_submit');
}
// Same shape/collection as the global_submit bucket above — IP-independent
// fallbacks for cirStartDraft/cirUploadPhoto (see cir.RATE.globalStart/
// globalPhoto for the chosen limits and their justification). Defence in
// depth alongside the per-IP buckets, not a replacement for them.
function cirGlobalStartBucketRef(db) {
  return db.collection('cir_ratelimit').doc('global_start');
}
function cirGlobalPhotoBucketRef(db) {
  return db.collection('cir_ratelimit').doc('global_photo');
}

/** Best-effort abuse log — cir_abuse has no rules match (Admin SDK only).
 *  NEVER throws; a logging failure must never affect the caller-facing
 *  outcome of whatever check is logging it. */
async function cirLogAbuse(db, kind, ipHash, detail) {
  try {
    await db.collection('cir_abuse').add({
      at: admin.firestore.FieldValue.serverTimestamp(),
      kind, ipHash: ipHash || '', detail: detail || {},
    });
  } catch (e) {
    console.error('[cirAbuse] log failed:', e.message);
  }
}

/**
 * §2.5 step 9/10 double-failure recovery — called only when a photo move AND
 * its compensating move-back both fail, leaving an object stranded under the
 * FINAL client-info-requests/{ref}/ prefix with no Firestore doc ever
 * created (cirAdminDelete can't reach it without a doc). Best-effort and
 * NEVER throws (reuses cirLogAbuse, which already never throws) — a human
 * finds the stranded paths either in logs (one clearly-tagged console.error
 * naming every path) or in cir_abuse (kind:'photo_orphan'), and deletes them
 * by hand. No automatic sweeper — deliberately out of scope.
 */
async function cirLogStrandedPhotos(db, ipHash, ref, strandedPaths) {
  try {
    console.error('[cirSubmit] STRANDED PHOTO OBJECTS — move-back failed, no Firestore doc will reference these — ref', ref, 'paths:', JSON.stringify(strandedPaths));
  } catch (e) {
    // JSON.stringify practically cannot throw here, but this path must never throw regardless.
  }
  await cirLogAbuse(db, 'photo_orphan', ipHash, { ref, paths: strandedPaths }).catch(() => {});
}

/**
 * §2.1 — one Firestore transaction: read every bucket, decide via
 * portal.rateLimitDecision (reused, not reimplemented), and — matching
 * portalUnlock's hard-won lesson just above — the transaction callback NEVER
 * throws (a throw inside runTransaction discards every staged write,
 * including the very lockout counter meant to stick). Every bucket is
 * written on EVERY call (unlike the portal, there is no "success reset" —
 * a window simply expires), so the write happens whether this attempt is
 * allowed or not. A transaction/read error is the one case that DOES throw,
 * straight to `unavailable` — fail CLOSED, never fall through to allow.
 */
async function cirRateLimit(db, buckets, nowMs) {
  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      const snaps = await Promise.all(buckets.map((b) => tx.get(b.ref)));
      const decisions = snaps.map((snap, i) => portal.rateLimitDecision(snap.exists ? snap.data() : null, nowMs, buckets[i].cfg));
      const anyBlocked = decisions.some((d) => !d.allowed);
      if (anyBlocked) {
        const retryAfterMs = decisions.reduce((mx, d) => Math.max(mx, d.retryAfterMs || 0), 0);
        return { allowed: false, retryAfterMs };
      }
      decisions.forEach((d, i) => {
        tx.set(buckets[i].ref, Object.assign({}, d.next, { updatedAt: admin.firestore.FieldValue.serverTimestamp() }));
      });
      return { allowed: true };
    });
  } catch (e) {
    console.error('[cirRateLimit] transaction failed — failing CLOSED:', e.message);
    throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
  }
  if (!result.allowed) {
    const minutes = Math.max(1, Math.ceil(result.retryAfterMs / 60000));
    cirLogAbuse(db, 'rate_limited', '', {}).catch(() => {});
    throw new functions.https.HttpsError('resource-exhausted', `Too many requests from this connection. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }
}

/** The photo groups a form defines (walks FORMS[formId].sections for its one
 *  `type:'photos'` field) — used to validate `group` on upload, independent
 *  of cir-core's internal copy of the same walk (validatePhotoList) so an
 *  upload can be checked before a photo list even exists. */
function cirGroupKeysOf(formDef) {
  const out = [];
  (formDef && formDef.sections ? formDef.sections : []).forEach((sec) => {
    (sec.fields || []).forEach((f) => { if (f.type === 'photos') (f.groups || []).forEach((g) => out.push(g.key)); });
  });
  return out;
}

/**
 * §2.2/§2.5-11c — best-effort purge of up to 5 stale drafts, oldest first.
 * A composite index (submittedAt == null AND orderBy createdAt) would be
 * needed to filter server-side on submission state, so instead this queries
 * only `orderBy('createdAt','asc').limit(5)` (single-field, no index) and
 * age-filters in code. AMBIGUITY NOTE (flagged in the WS-B report): §2.2's
 * own text is internally inconsistent — it first says to additionally keep
 * only docs matching `submittedAt == null`, then in the same breath notes
 * "submitted drafts older than the TTL are also deleted (their photos were
 * moved; deleteFiles on an empty prefix is a no-op)". This implementation
 * follows the SECOND, more complete sentence: age is the only test, whether
 * or not the draft was ever submitted — a submitted draft's own Storage
 * prefix is already empty (photos moved to client-info-requests/{ref}/ by
 * cirSubmit), so deleting it here is a safe no-op, and it lets old submitted
 * drafts stop accumulating in cir_drafts forever.
 */
async function cirPurgeStaleDrafts(db, nowMs) {
  let snap;
  try {
    snap = await db.collection('cir_drafts').orderBy('createdAt', 'asc').limit(5).get();
  } catch (e) {
    console.error('[cirPurgeStaleDrafts] query failed:', e.message);
    return;
  }
  const bucket = admin.storage().bucket();
  for (const doc of snap.docs) {
    const data = doc.data() || {};
    const createdMs = data.createdAt && typeof data.createdAt.toMillis === 'function' ? data.createdAt.toMillis() : 0;
    if (!createdMs || (nowMs - createdMs) <= cir.LIMITS.draftTtlMs) continue; // not stale — and later docs are even younger (orderBy asc), but keep scanning the small page rather than assuming strict monotonicity of clock skew.
    try {
      await bucket.deleteFiles({ prefix: `client-info-requests/drafts/${doc.id}/` });
    } catch (e) {
      console.error('[cirPurgeStaleDrafts] deleteFiles failed for', doc.id, e.message);
    }
    try {
      await doc.ref.delete();
    } catch (e) {
      console.error('[cirPurgeStaleDrafts] doc delete failed for', doc.id, e.message);
    }
  }
}

/**
 * Recipient resolution shared by cirNotifyStaff and qrNotifyStaff (PUBLIC-QUOTE-REQUEST-SPEC.md §5.0 — a pure
 * extraction of the three-query union that used to live inline in cirNotifyStaff; CIR behaviour, including every log
 * line, is unchanged: `logTag` is '[cirSubmit]' for CIR).
 *
 * §2.5 step 11b — owner ruling R1 (amended): union of Sales-department users
 * (legacy `department` string field + current `departments` array field,
 * same dual-query idiom processMetaLead uses for the same reason) AND an
 * INDEPENDENT role=='president' query, deduped by uid. Each of the
 * three queries is caught individually so one failing never drops the other
 * two's recipients (spec: "still send to whoever the others returned").
 * Returns { allUids: Set<string> }.
 */
async function resolveSalesAndPresidentUids(db, logTag) {
  const salesUids = new Set();
  const presidentUids = new Set();

  const q1 = db.collection('users').where('department', '==', 'Sales').get()
    .then((s) => s.docs.forEach((d) => { salesUids.add(d.id); }))
    .catch((e) => console.error(`${logTag} notify: Sales(department) query failed:`, e.message));
  const q2 = db.collection('users').where('departments', 'array-contains', 'Sales').get()
    .then((s) => s.docs.forEach((d) => { salesUids.add(d.id); }))
    .catch((e) => console.error(`${logTag} notify: Sales(departments[]) query failed:`, e.message));
  const q3 = db.collection('users').where('role', '==', 'president').get()
    .then((s) => s.docs.forEach((d) => { presidentUids.add(d.id); }))
    .catch((e) => console.error(`${logTag} notify: president query failed:`, e.message));
  await Promise.all([q1, q2, q3]);

  return { allUids: new Set([...salesUids, ...presidentUids]) };
}

/**
 * §2.5 step 11b — notify the Sales department + the President (owner ruling R1) of a new client brief.
 * Recipient resolution lives in resolveSalesAndPresidentUids above.
 */
async function cirNotifyStaff(db, doc, refNo) {
  const { allUids } = await resolveSalesAndPresidentUids(db, '[cirSubmit]');
  if (allUids.size === 0) {
    console.error('[cirSubmit] notify: no recipients resolved (all three lookups empty or failed) for', refNo);
    return;
  }

  const toNotify = [];
  allUids.forEach((uid) => {
    toNotify.push({
      ref: db.collection('notifications').doc(uid).collection('items').doc(),
      notifData: Object.assign({}, cir.buildNotification(doc), { dedupKey: `cir_${refNo}_${uid}` }),
      // NO senderUid — system send, exempt from sendPushOnNotification's
      // per-sender push quota, same as metaLeadWebhook above.
    });
  });
  if (toNotify.length) await commitInChunks(db, toNotify, null);
}

// ── cirStartDraft — §2.2, anonymous ─────────────────────────────────────
exports.cirStartDraft = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();

    const formId = (data && typeof data.formId === 'string') ? data.formId : '';
    const formDef = cir.getForm(formId);   // own-key lookup: 'constructor' / '__proto__' are not forms
    if (!formDef) {
      throw new functions.https.HttpsError('invalid-argument', 'Unknown form.');
    }

    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;
    const userAgent = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['user-agent']) || '';

    await cirRateLimit(db, [
      { ref: cirIpBucketRef(db, 'start', ipKey), cfg: cir.RATE.start },
      { ref: cirGlobalStartBucketRef(db), cfg: cir.RATE.globalStart },
    ], nowMs);

    const { token, tokenHash: tHash } = portal.newViewerToken();
    const draftRef = db.collection('cir_drafts').doc(tHash);
    try {
      await draftRef.create({
        formId,
        formVersion: formDef.formVersion,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        ipHash: portalSha256Hex(ip),
        uaHash: portalSha256Hex(userAgent),
        photoCount: 0,
        bytesTotal: 0,
        photos: {},
        submittedAt: null,
        refNo: null,
      });
    } catch (e) {
      console.error('[cirStartDraft] draft create failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }

    // Best-effort stale-draft purge (§2.2 step 4) — never fails the call.
    try {
      await cirPurgeStaleDrafts(db, nowMs);
    } catch (e) {
      console.error('[cirStartDraft] stale-draft purge failed:', e.message);
    }

    return { ok: true, draftToken: token, formVersion: formDef.formVersion, serverNow: new Date(nowMs).toISOString() };
  });

// ── cirUploadPhoto — §2.3, anonymous ────────────────────────────────────
exports.cirUploadPhoto = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;

    const draftToken = (data && typeof data.draftToken === 'string') ? data.draftToken : '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(draftToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please reload the page.');
    }
    const dataUrl = (data && typeof data.dataUrl === 'string') ? data.dataUrl : '';
    if (dataUrl.length > 1300000) {
      throw new functions.https.HttpsError('invalid-argument', 'Photo is too large.');
    }

    await cirRateLimit(db, [
      { ref: cirIpBucketRef(db, 'photo', ipKey), cfg: cir.RATE.photo },
      { ref: cirGlobalPhotoBucketRef(db), cfg: cir.RATE.globalPhoto },
    ], nowMs);

    const jpegCheck = cir.validateJpegDataUrl(dataUrl);
    if (!jpegCheck.ok) {
      cirLogAbuse(db, 'photo_reject', portalSha256Hex(ip), { error: jpegCheck.error }).catch(() => {});
      throw new functions.https.HttpsError('invalid-argument', jpegCheck.error);
    }

    const tHash = portal.tokenHash(draftToken);
    const draftRef = db.collection('cir_drafts').doc(tHash);
    const sessionExpiredMsg = 'Your upload session expired — reload the page.';

    // Pre-check OUTSIDE the transaction (fail fast before the Storage write
    // below) — re-validated for real, atomically, inside the transaction.
    let draftSnap;
    try {
      draftSnap = await draftRef.get();
    } catch (e) {
      console.error('[cirUploadPhoto] draft read failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }
    const draftData = draftSnap.exists ? draftSnap.data() : null;
    const createdMs0 = draftData && draftData.createdAt && typeof draftData.createdAt.toMillis === 'function' ? draftData.createdAt.toMillis() : 0;
    if (!draftData || draftData.submittedAt != null || !createdMs0 || (nowMs - createdMs0) > cir.LIMITS.draftTtlMs) {
      throw new functions.https.HttpsError('failed-precondition', sessionExpiredMsg);
    }
    const groupKeys = cirGroupKeysOf(cir.getForm(draftData.formId));
    const group = (data && typeof data.group === 'string') ? data.group : '';
    if (!groupKeys.includes(group)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid photo group.');
    }
    if ((draftData.photoCount || 0) + 1 > cir.LIMITS.maxPhotos) {
      throw new functions.https.HttpsError('resource-exhausted', 'Up to 20 photos per brief.');
    }
    if ((draftData.bytesTotal || 0) + jpegCheck.bytes > cir.LIMITS.maxTotalPhotoBytes) {
      throw new functions.https.HttpsError('resource-exhausted', 'Photos total is over the limit — remove one and try again.');
    }

    const id = cir.photoId();
    const path = cir.draftPath(tHash, id);
    const width = Math.max(1, Math.min(10000, Math.round(Number(data && data.width)) || 1));
    const height = Math.max(1, Math.min(10000, Math.round(Number(data && data.height)) || 1));

    // Write the Storage object BEFORE the Firestore update — a failed
    // upload must never leave a phantom Firestore record.
    const bucket = admin.storage().bucket();
    try {
      await bucket.file(path).save(jpegCheck.buf, {
        contentType: 'image/jpeg',
        resumable: false,
        metadata: { cacheControl: 'private, max-age=0', metadata: { firebaseStorageDownloadTokens: crypto.randomUUID(), group, photoId: id } },
      });
    } catch (e) {
      console.error('[cirUploadPhoto] Storage save failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Could not save your photo — please try again in a moment.');
    }

    // Transaction re-checks everything atomically (never throws inside —
    // portalUnlock's lesson: a throw here would roll back nothing-staged
    // anyway on the reject paths, but returning a verdict keeps the shape
    // consistent and lets the caller clean up the just-saved object on ANY
    // non-'ok' outcome, not only a hard transaction error).
    let txResult;
    try {
      txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(draftRef);
        const cur = snap.exists ? snap.data() : null;
        if (!cur || cur.submittedAt != null) return { outcome: 'expired' };
        const curCreatedMs = cur.createdAt && typeof cur.createdAt.toMillis === 'function' ? cur.createdAt.toMillis() : 0;
        if (!curCreatedMs || (nowMs - curCreatedMs) > cir.LIMITS.draftTtlMs) return { outcome: 'expired' };
        if (!cirGroupKeysOf(cir.getForm(cur.formId)).includes(group)) return { outcome: 'bad_group' };
        const curPhotoCount = cur.photoCount || 0;
        const curBytesTotal = cur.bytesTotal || 0;
        if (curPhotoCount + 1 > cir.LIMITS.maxPhotos) return { outcome: 'too_many' };
        if (curBytesTotal + jpegCheck.bytes > cir.LIMITS.maxTotalPhotoBytes) return { outcome: 'too_big' };
        const nextPhotoCount = curPhotoCount + 1;
        const nextBytesTotal = curBytesTotal + jpegCheck.bytes;
        tx.update(draftRef, {
          [`photos.${id}`]: { group, bytes: jpegCheck.bytes, width, height, path, uploadedAt: admin.firestore.FieldValue.serverTimestamp() },
          photoCount: nextPhotoCount,
          bytesTotal: nextBytesTotal,
        });
        return { outcome: 'ok', photoCount: nextPhotoCount, bytesTotal: nextBytesTotal };
      });
    } catch (e) {
      console.error('[cirUploadPhoto] transaction failed — cleaning up the just-saved object:', e.message);
      await bucket.file(path).delete().catch(() => {});
      throw new functions.https.HttpsError('unavailable', 'Could not save your photo — please try again in a moment.');
    }

    if (txResult.outcome !== 'ok') {
      // No path leaves a Storage object without a Firestore record: every
      // non-'ok' verdict here cleans up the object this call itself just
      // wrote, best-effort, before reporting the failure.
      await bucket.file(path).delete().catch(() => {});
      if (txResult.outcome === 'expired') throw new functions.https.HttpsError('failed-precondition', sessionExpiredMsg);
      if (txResult.outcome === 'bad_group') throw new functions.https.HttpsError('invalid-argument', 'Invalid photo group.');
      if (txResult.outcome === 'too_many') throw new functions.https.HttpsError('resource-exhausted', 'Up to 20 photos per brief.');
      throw new functions.https.HttpsError('resource-exhausted', 'Photos total is over the limit — remove one and try again.');
    }

    return { ok: true, photoId: id, bytes: jpegCheck.bytes, photoCount: txResult.photoCount, bytesTotal: txResult.bytesTotal };
  });

// ── cirRemovePhoto — §2.4, anonymous ────────────────────────────────────
exports.cirRemovePhoto = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;

    const draftToken = (data && typeof data.draftToken === 'string') ? data.draftToken : '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(draftToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please reload the page.');
    }
    const targetPhotoId = (data && typeof data.photoId === 'string') ? data.photoId : '';
    if (!/^p_[0-9a-f]{12}$/.test(targetPhotoId)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid photo id.');
    }

    await cirRateLimit(db, [{ ref: cirIpBucketRef(db, 'photo', ipKey), cfg: cir.RATE.photo }], nowMs);

    const tHash = portal.tokenHash(draftToken);
    const draftRef = db.collection('cir_drafts').doc(tHash);

    let txResult;
    try {
      txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(draftRef);
        const cur = snap.exists ? snap.data() : null;
        if (!cur || cur.submittedAt != null) return { outcome: 'expired' };
        const photos = cur.photos || {};
        const removed = photos[targetPhotoId];
        if (!removed) return { outcome: 'not_found' }; // idempotent — already removed.
        const nextPhotoCount = Math.max(0, (cur.photoCount || 0) - 1);
        const nextBytesTotal = Math.max(0, (cur.bytesTotal || 0) - (removed.bytes || 0));
        tx.update(draftRef, {
          [`photos.${targetPhotoId}`]: admin.firestore.FieldValue.delete(),
          photoCount: nextPhotoCount,
          bytesTotal: nextBytesTotal,
        });
        return { outcome: 'ok', path: removed.path, photoCount: nextPhotoCount, bytesTotal: nextBytesTotal };
      });
    } catch (e) {
      console.error('[cirRemovePhoto] transaction failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }

    if (txResult.outcome === 'expired') {
      throw new functions.https.HttpsError('failed-precondition', 'Your upload session expired — reload the page.');
    }
    if (txResult.outcome === 'not_found') {
      return { ok: true, removed: false };
    }

    // Best-effort Storage delete AFTER the Firestore record is gone — a
    // missing object is fine (never fails the call).
    admin.storage().bucket().file(txResult.path).delete()
      .catch((e) => console.error('[cirRemovePhoto] Storage delete failed (record already removed):', e.message));

    return { ok: true, removed: true, photoCount: txResult.photoCount, bytesTotal: txResult.bytesTotal };
  });

// ── cirSubmit — §2.5, anonymous ─────────────────────────────────────────
exports.cirSubmit = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;
    const userAgent = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['user-agent']) || '';
    const acceptLanguage = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['accept-language']) || '';
    const referer = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['referer']) || '';

    // 1. Shape + size.
    let payloadLen;
    try { payloadLen = JSON.stringify(data == null ? {} : data).length; } catch (e) { payloadLen = Infinity; }
    if (!(payloadLen <= cir.LIMITS.maxPayloadBytes)) {
      throw new functions.https.HttpsError('invalid-argument', 'The form is too large to send.');
    }
    const draftToken = (data && typeof data.draftToken === 'string') ? data.draftToken : '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(draftToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please reload the page.');
    }
    const formId = (data && typeof data.formId === 'string') ? data.formId : '';
    const formDef = cir.getForm(formId);
    if (!formDef) {
      throw new functions.https.HttpsError('invalid-argument', 'Unknown form.');
    }
    if ((data && data.formVersion) !== formDef.formVersion) {
      throw new functions.https.HttpsError('failed-precondition', 'This form was updated — please reload the page. Your answers are saved on this device.');
    }
    const consent = (data && data.consent) || {};
    if (consent.agreed !== true) {
      throw new functions.https.HttpsError('invalid-argument', 'Please tick the data privacy consent.');
    }
    // Any notice version the server still knows (the current one, or a kept legacy one: a page opened before the
    // 2026-10-22 redesign still sends the original) — recorded below against the text that version names.
    const notice = cir.noticeFor(consent.noticeVersion);
    if (!notice) {
      throw new functions.https.HttpsError('failed-precondition', 'The privacy notice was updated — please reload and review it again.');
    }

    // 2. Rate limit — submit|ip AND global_submit, one transaction.
    await cirRateLimit(db, [
      { ref: cirIpBucketRef(db, 'submit', ipKey), cfg: cir.RATE.submit },
      { ref: cirGlobalSubmitBucketRef(db), cfg: cir.RATE.global },
    ], nowMs);

    // 3. Validate answers.
    const av = cir.validateAnswers(formDef, data && data.answers);
    if (!av.ok) {
      if (av.errors.some((e) => e.indexOf('Unknown field') === 0 || / does not apply to this project type$/.test(e))) {
        cirLogAbuse(db, 'bad_payload', portalSha256Hex(ip), { errors: av.errors.slice(0, 5) }).catch(() => {});
      }
      throw new functions.https.HttpsError('invalid-argument', av.errors.slice(0, 5).join(' '));
    }
    const clean = av.clean;

    // 4. Read draft.
    const tHash = portal.tokenHash(draftToken);
    const draftRef = db.collection('cir_drafts').doc(tHash);
    const sessionExpiredMsg = 'Your session expired — reload the page and send again (your answers are saved on this device).';
    let draftSnap;
    try {
      draftSnap = await draftRef.get();
    } catch (e) {
      console.error('[cirSubmit] draft read failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }
    const draftData = draftSnap.exists ? draftSnap.data() : null;
    const draftCreatedMs = draftData && draftData.createdAt && typeof draftData.createdAt.toMillis === 'function' ? draftData.createdAt.toMillis() : 0;
    if (!draftData || draftData.formId !== formId || draftData.submittedAt != null
        || !draftCreatedMs || (nowMs - draftCreatedMs) > cir.LIMITS.draftTtlMs) {
      throw new functions.https.HttpsError('failed-precondition', sessionExpiredMsg);
    }

    // 5. Bot check — plausible fake success, nothing written, nothing moved,
    // no notification. The honest client is never this fast (15s floor).
    const bot = cir.botCheck({ honeypot: data && data.honeypot, draftCreatedMs, nowMs });
    if (bot.bot) {
      cirLogAbuse(db, bot.reason, portalSha256Hex(ip), {}).catch(() => {});
      return { ok: true, refNo: cir.refNo(nowMs), receivedAt: new Date(nowMs).toISOString() };
    }

    // 6. Validate photos (ownership against the draft's OWN recorded group —
    // never the client's claimed group).
    const pv = cir.validatePhotoList(formDef, data && data.photos, draftData.photos);
    if (!pv.ok) {
      throw new functions.https.HttpsError('invalid-argument', pv.errors.slice(0, 5).join(' '));
    }
    const submittedPhotoIds = new Set(pv.clean.map((p) => p.photoId));
    const omittedPhotoIds = Object.keys(draftData.photos || {}).filter((id) => !submittedPhotoIds.has(id));

    // 7. Duplicate guard.
    const todayManila = manilaDate();
    const fpDay = cir.fingerprintDay(clean.email, clean.phone, todayManila);
    let dupSnap;
    try {
      dupSnap = await db.collection('client_info_requests').where('fingerprintDay', '==', fpDay).limit(1).get();
    } catch (e) {
      console.error('[cirSubmit] duplicate-guard query failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }
    if (!dupSnap.empty) {
      cirLogAbuse(db, 'duplicate', portalSha256Hex(ip), {}).catch(() => {});
      throw new functions.https.HttpsError('already-exists', 'We already received a brief from this e-mail and number today. Call 0927 683 6300 if you need to change something.');
    }

    // 8. Mint refNo, retry once on a same-day collision.
    let ref = cir.refNo(nowMs);
    let refSnap;
    try {
      refSnap = await db.collection('client_info_requests').doc(ref).get();
      if (refSnap.exists) {
        ref = cir.refNo(nowMs);
        refSnap = await db.collection('client_info_requests').doc(ref).get();
        if (refSnap.exists) {
          throw new functions.https.HttpsError('internal', 'Could not record your brief — please try again.');
        }
      }
    } catch (e) {
      if (e instanceof functions.https.HttpsError) throw e;
      console.error('[cirSubmit] refNo collision check failed:', e.message);
      throw new functions.https.HttpsError('unavailable', 'Something went wrong on our side — please try again in a moment.');
    }

    // 9. Move photos to the final prefix, sequentially. On ANY failure, move
    // everything already moved back best-effort, then fail — no path leaves
    // a photo recorded in Firestore without a matching Storage object, nor a
    // Storage object outside both the draft prefix and its own final prefix.
    const bucket = admin.storage().bucket();
    const moved = [];
    const finalPhotos = [];
    try {
      for (const p of pv.clean) {
        const from = p.path;
        const to = cir.finalPath(ref, p.photoId);
        await bucket.file(from).move(to);
        moved.push({ from, to });
        finalPhotos.push(Object.assign({}, p, { path: to }));
      }
    } catch (e) {
      console.error('[cirSubmit] photo move failed — moving back:', e.message);
      const strandedPaths = [];
      for (let i = moved.length - 1; i >= 0; i--) {
        const m = moved[i];
        await bucket.file(m.to).move(m.from).catch((e2) => {
          console.error('[cirSubmit] move-back failed for', m.to, e2.message);
          strandedPaths.push(m.to);
        });
      }
      if (strandedPaths.length) {
        await cirLogStrandedPhotos(db, portalSha256Hex(ip), ref, strandedPaths).catch(() => {});
      }
      throw new functions.https.HttpsError('unavailable', 'Could not save your photos — please try again in a moment.');
    }

    // 10. Transaction: create the submission doc + flip the draft, atomically.
    const summary = cir.buildSummary(formDef, clean, finalPhotos.length);
    const docBody = {
      refNo: ref,
      formId,
      formVersion: formDef.formVersion,
      status: 'new',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      submittedOnManila: todayManila,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      summary,
      answers: clean,
      photos: finalPhotos,
      consent: {
        agreed: true,
        noticeVersion: notice.version,
        noticeSha256: notice.sha256,
        consentedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      client: {
        ip,
        ipHash: portalSha256Hex(ip),
        userAgent: String(userAgent).slice(0, 512),
        acceptLanguage: String(acceptLanguage).slice(0, 64),
        referer: String(referer).slice(0, 300),
        fillMs: Number.isFinite(Number(data && data.fillMs)) ? Math.max(0, Math.round(Number(data.fillMs))) : 0,
      },
      fingerprintDay: fpDay,
      draftHash: tHash,
    };
    try {
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(draftRef);
        const fresh = freshSnap.exists ? freshSnap.data() : null;
        if (!fresh || fresh.submittedAt != null) {
          throw new functions.https.HttpsError('failed-precondition', sessionExpiredMsg);
        }
        tx.create(db.collection('client_info_requests').doc(ref), docBody);
        tx.update(draftRef, { submittedAt: admin.firestore.FieldValue.serverTimestamp(), refNo: ref });
      });
    } catch (e) {
      const strandedPaths2 = [];
      for (let i = moved.length - 1; i >= 0; i--) {
        const m = moved[i];
        await bucket.file(m.to).move(m.from).catch((e2) => {
          console.error('[cirSubmit] move-back failed for', m.to, e2.message);
          strandedPaths2.push(m.to);
        });
      }
      if (strandedPaths2.length) {
        await cirLogStrandedPhotos(db, portalSha256Hex(ip), ref, strandedPaths2).catch(() => {});
      }
      if (e instanceof functions.https.HttpsError) throw e;
      console.error('[cirSubmit] commit transaction failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not record your brief — please try again.');
    }

    // 11. Post-commit — best-effort, NEVER fails the call (the transaction
    // above already committed); each of a/b/c is its own try/catch so one
    // failing best-effort step never skips the others.
    try {
      await Promise.all(omittedPhotoIds.map((id) => {
        const p = (draftData.photos || {})[id];
        if (!p || !p.path) return null;
        return bucket.file(p.path).delete().catch((e) => console.error('[cirSubmit] omitted-photo delete failed:', id, e.message));
      }));
    } catch (e) {
      console.error('[cirSubmit] post-commit (a) omitted-photo cleanup failed:', e.message);
    }
    try {
      await cirNotifyStaff(db, docBody, ref);
    } catch (e) {
      console.error('[cirSubmit] post-commit (b) notify failed:', e.message);
    }
    try {
      await cirPurgeStaleDrafts(db, nowMs);
    } catch (e) {
      console.error('[cirSubmit] post-commit (c) stale-draft purge failed:', e.message);
    }

    return { ok: true, refNo: ref, receivedAt: new Date(nowMs).toISOString(), submittedOnManila: todayManila };
  });

// ── cirAdminDelete — §2.6, staff-authenticated (President/Manager — R2) ──
exports.cirAdminDelete = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
    }
    const db = admin.firestore();
    const uid = context.auth.uid;

    // Role comes from users/{uid}.role (Firestore), NOT a custom claim —
    // custom claims here would need a token refresh to reflect a same-
    // session promotion/demotion, same reasoning portalAdminRotateCode uses.
    let role = null;
    let actorName = '';
    try {
      const uSnap = await db.collection('users').doc(uid).get();
      const uData = uSnap.exists ? (uSnap.data() || {}) : {};
      role = uData.role || null;
      actorName = uData.displayName || uData.email || '';
    } catch (e) {
      console.error('[cirAdminDelete] role lookup failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not verify your account — please try again.');
    }
    if (role !== 'president' && role !== 'manager') {
      throw new functions.https.HttpsError('permission-denied', 'You do not have permission to do this.');
    }

    const ref = (data && typeof data.refNo === 'string') ? data.refNo : '';
    if (!/^CIR-\d{6}-[A-Z2-9]{6}$/.test(ref)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid reference number.');
    }

    const docRef = db.collection('client_info_requests').doc(ref);
    let docSnap;
    try {
      docSnap = await docRef.get();
    } catch (e) {
      console.error('[cirAdminDelete] doc read failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not read the brief — please retry.');
    }
    if (!docSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'This brief no longer exists.');
    }
    const docData = docSnap.data() || {};

    try {
      // The trailing '/' is load-bearing: without it 'CIR-260926-ABCDEF'
      // would ALSO match every object under a different, longer refNo that
      // merely starts with these same characters (e.g. an 'ABCDEFG' suffix
      // sharing the 'ABCDEF' prefix) — deleteFiles({prefix}) is a plain
      // string prefix match, not a path-segment match.
      await admin.storage().bucket().deleteFiles({ prefix: `client-info-requests/${ref}/` });
    } catch (e) {
      console.error('[cirAdminDelete] Storage delete failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not delete the photos — please retry (this operation is safe to repeat).');
    }

    try {
      const notesSnap = await docRef.collection('notes').get();
      if (!notesSnap.empty) {
        const batch = db.batch();
        notesSnap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      await docRef.delete();
    } catch (e) {
      console.error('[cirAdminDelete] doc/notes delete failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not finish deleting the brief — please retry (this operation is safe to repeat).');
    }

    try {
      await db.collection('audit_log').add({
        ts: admin.firestore.FieldValue.serverTimestamp(),
        action: 'delete',
        entity: 'client_info_request',
        entityId: ref,
        actorUid: uid,
        actorName,
        actorRole: role,
        // Company only — no further PII in the audit trail (spec §2.6).
        details: { company: (docData.summary && docData.summary.company) || '', photoCount: (docData.summary && docData.summary.photoCount) || 0 },
      });
    } catch (e) {
      console.error('[cirAdminDelete] audit log write failed (delete already committed):', e.message);
    }

    return { ok: true };
  });

// ──────────────────────────────────────────────────────────────────────────
//  Public quote request callables — PUBLIC-QUOTE-REQUEST-SPEC.md §5.
//
//  Sibling of the Client Information Request callables directly above: the public
//  "Get a quote" flow on barroindustries.com/catalogue/ (3-step intake -> "Add to
//  quote" -> a server-computed ESTIMATE RANGE -> submit) has NO Firebase Auth
//  session for the three public callables (qrStartSession / qrEstimate /
//  qrSubmit); qrAdminDelete is the one staff-authenticated exception, mirroring
//  cirAdminDelete. All pure decision logic (intake / item validation, the
//  pricing, the estimate range + gate, the response key set, the notification
//  text) lives in ./qr-core.js — required as `qr` at the top of this file — so it
//  is unit-tested without an emulator; these functions are thin Admin-SDK glue,
//  reusing this file's portalClientIp / cirRequireIpKey / cirRateLimit /
//  portalSha256Hex / manilaDate / commitInChunks / resolveSalesAndPresidentUids
//  rather than reimplementing any of them. (cirRequireIpKey / cirRateLimit log
//  their abuse events to cir_abuse — acceptable, and noted here so nobody hunts
//  for them in qr_abuse.)
//
//  THE RULE: no price, rate, formula, midpoint, exact total or per-line figure is
//  ever returned to the browser. qrEstimate returns ONLY qr.publicEstimate()'s
//  fixed key set; qrSubmit returns the receipt (ref, dates, the rounded {low,high}
//  the client was shown). The exact total and the per-line list prices are stored
//  on the staff-only `internal` block of quote_requests/{ref} and nowhere else —
//  never in a notification, never in a response.
//
//  qr_sessions / qr_ratelimit / qr_abuse have NO firestore.rules match block
//  (Admin-SDK only, spec §9): these callables are the ONLY way that data moves.
//
//  Pricing source: Firestore `products` + `productMeta/config`, read here by the
//  Admin SDK (rules do not apply) and cached per instance — the same docs the
//  Quote Builder prices from (quote-builder-v2.html loadDatabase()). Only
//  PUBLISHED product ids (functions/qr-published.json) are quotable as plain
//  lines. The eleven CONFIGURABLE families (functions/qr-families.js) are quoted as
//  { familyId, config, dims, qty, note } lines and priced from their primary SKU
//  plus the signed option deltas of the PRIVATE sheet `product_pricing/{family}`
//  (same Admin read, same cache; an unapproved sheet or a blank cell = priced
//  after review). The sheet is read here and nowhere near a response.
//
//  Region is asia-east1 on all four — MANDATORY on the client:
//    firebase.app().functions('asia-east1').httpsCallable('qrEstimate')(…)
// ──────────────────────────────────────────────────────────────────────────

function qrIpBucketRef(db, scope, ipKey) {
  return db.collection('qr_ratelimit').doc(portalSha256Hex(scope + '|' + ipKey));
}
// IP-independent fallbacks (defence in depth alongside the per-IP buckets — the
// per-IP key is the right-most XFF entry, which a fresh network path rotates).
function qrGlobalBucketRef(db, name) {
  return db.collection('qr_ratelimit').doc(name);              // 'global_start' | 'global_estimate' | 'global_submit'
}

/** Best-effort abuse / forensic log — qr_abuse has no rules match (Admin SDK only). NEVER throws. */
async function qrLogAbuse(db, kind, ipHash, detail) {
  try {
    await db.collection('qr_abuse').add({
      at: admin.firestore.FieldValue.serverTimestamp(),
      kind, ipHash: ipHash || '', detail: detail || {},
    });
  } catch (e) {
    console.error('[qrAbuse] log failed:', e.message);
  }
}

/**
 * Shape guard for the three PUBLIC callables, run before anything reads the body. firebase-functions decodes the request with
 * bracket assignment, so a wire body {"__proto__":{…}} reaches the handler as an object with NO own keys whose fields live on
 * its prototype: JSON.stringify(data).length reads 2 (the size guard below is blind to it) and every Object.keys() allowlist
 * (unknown / family / config keys) sees nothing. A plain-data check on the decoded tree refuses that outright; the raw body
 * length (when the runtime exposes it) bounds what a request may cost before it is even parsed. UTF-8 can be up to 3 bytes
 * per UTF-16 unit, hence the x3 on the character limit.
 */
function qrAssertWellFormed(data, context) {
  const raw = context && context.rawRequest && context.rawRequest.rawBody;
  const rawLen = raw && typeof raw.length === 'number' ? raw.length : 0;
  if (rawLen > qr.QR_DEF.LIMITS.maxPayloadBytes * 3 + 1024) {
    throw new functions.https.HttpsError('invalid-argument', 'Your request is too large to send.');
  }
  if (!qr.isPlainJsonTree(data)) {
    throw new functions.https.HttpsError('invalid-argument', 'Your request is not in the expected format — please reload the page.');
  }
}

const QR_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const QR_SESSION_EXPIRED_MSG = 'Your session expired — reload the page (your list is saved on this device).';
const QR_SOMETHING_WRONG_MSG = 'Something went wrong on our side — your list is saved on this device. Please try again in a moment.';

function qrTsMs(ts) { return ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0; }

/** Best-effort purge of up to 5 sessions older than the TTL, oldest first (single-field order — no index). NEVER throws. */
async function qrPurgeStaleSessions(db, nowMs) {
  let snap;
  try {
    snap = await db.collection('qr_sessions').orderBy('createdAt', 'asc').limit(5).get();
  } catch (e) {
    console.error('[qrPurgeStaleSessions] query failed:', e.message);
    return;
  }
  for (const doc of snap.docs) {
    const createdMs = qrTsMs((doc.data() || {}).createdAt);
    if (!createdMs || (nowMs - createdMs) <= qr.QR_DEF.LIMITS.sessionTtlMs) continue;
    try { await doc.ref.delete(); } catch (e) { console.error('[qrPurgeStaleSessions] delete failed for', doc.id, e.message); }
  }
}

/** Best-effort purge of up to 5 qr_abuse records older than the retention window, oldest first (single-field order — no index). NEVER throws. */
async function qrPurgeStaleAbuse(db, nowMs) {
  let snap;
  try {
    snap = await db.collection('qr_abuse').orderBy('at', 'asc').limit(5).get();
  } catch (e) {
    console.error('[qrPurgeStaleAbuse] query failed:', e.message);
    return;
  }
  for (const doc of snap.docs) {
    const atMs = qrTsMs((doc.data() || {}).at);
    if (!atMs || (nowMs - atMs) <= qr.ABUSE_TTL_MS) continue;
    try { await doc.ref.delete(); } catch (e) { console.error('[qrPurgeStaleAbuse] delete failed for', doc.id, e.message); }
  }
}

// ── product master cache (§5.0) ───────────────────────────────────────────
// One read of `products` (limit 1000, the Quote Builder's own limit) + productMeta/config per instance per 10 minutes.
// A failed refresh may be covered by a cache younger than 24 hours; anything older fails CLOSED ('unavailable').
let _qrProductsCache = null;                                    // { byId: Map, primaries: Map, pricing: Map, constants, estimateEnabled, disabledFamilies, loadedAt }
const _qrEstimateLru = qr.createLru(256, 10 * 60 * 1000);       // basketHash+entity+version+loadedAt -> { basket, range, gate }
let _qrEstimateCalls = 0;                                       // per-instance counter for the every-20th forensic sample

async function qrLoadProducts(db, nowMs) {
  const state = qr.productsCacheState(_qrProductsCache, nowMs);
  if (state === 'fresh') return _qrProductsCache;
  try {
    const [snap, metaSnap, sheetDocs] = await Promise.all([
      db.collection('products').limit(1000).get(),
      db.collection('productMeta').doc('config').get(),
      // The private option sheets of the configurable families, ONE READ PER FAMILY BY ID (never a collection scan: a stray document can
      // never crowd a real sheet out). A failed read must not take the plain products down with it: that family is simply "priced after
      // review" (the safe direction — a line is left out of the figure, never guessed).
      Promise.all(qr.FAMILIES.order.map((fid) => db.collection('product_pricing').doc(fid).get()
        .then((d) => (d.exists ? { id: fid, data: d.data() } : null))
        .catch((e) => { console.error('[qrLoadProducts] product_pricing/' + fid + ' read failed — that family is priced after review:', e.message); return null; }))),
    ]);
    const meta = metaSnap.exists ? metaSnap.data() : {};
    const idx = qr.buildCatalogueIndex(snap.docs.map((d) => ({ id: d.id, data: d.data() })));
    const byId = idx.byId;
    // An empty index means the master (or functions/qr-published.json) is not what we think it is — refuse, never "price nothing".
    if (byId.size === 0) throw new Error('no published products resolved from the product master');
    const pricing = qr.buildPricingIndex(sheetDocs.filter(Boolean));
    _qrProductsCache = { byId, primaries: idx.primaries, pricing, constants: qr.constantsOf(meta), estimateEnabled: qr.estimateEnabledOf(meta), disabledFamilies: qr.disabledFamiliesOf(meta), loadedAt: nowMs };
    return _qrProductsCache;
  } catch (e) {
    console.error('[qrLoadProducts] refresh failed:', e.message);
    if (state === 'stale') {
      // The list prices may be a little old; an APPROVAL may not be: a sheet someone has just un-approved must never keep pricing because a
      // refresh failed. So the cached products are served, the cached option sheets are NOT (every family is priced after review).
      console.error('[qrLoadProducts] serving the cached product master (< 24 h old); option sheets withheld — every family priced after review');
      return Object.assign({}, _qrProductsCache, { pricing: new Map(), degraded: true });
    }
    throw new functions.https.HttpsError('unavailable', QR_SOMETHING_WRONG_MSG);
  }
}

/** §5.4 step 11a — notify the Sales department + the President (R6) of a new quote request. NEVER carries the exact figure. */
async function qrNotifyStaff(db, doc, refNo) {
  const { allUids } = await resolveSalesAndPresidentUids(db, '[qrSubmit]');
  if (allUids.size === 0) {
    console.error('[qrSubmit] notify: no recipients resolved (all three lookups empty or failed) for', refNo);
    return;
  }
  const toNotify = [];
  allUids.forEach((uid) => {
    toNotify.push({
      ref: db.collection('notifications').doc(uid).collection('items').doc(),
      notifData: Object.assign({}, qr.buildNotification(doc), { dedupKey: `qr_${refNo}_${uid}` }),
      // NO senderUid — system send, exempt from sendPushOnNotification's per-sender push quota (same as cirNotifyStaff).
    });
  });
  if (toNotify.length) await commitInChunks(db, toNotify, null);
}

// ── qrStartSession — §5.2, anonymous ────────────────────────────────────
exports.qrStartSession = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();
    qrAssertWellFormed(data, context);
    if (!data || data.defVersion !== qr.QR_DEF.VERSION) {
      throw new functions.https.HttpsError('failed-precondition', 'This page was updated — please reload.');
    }
    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;
    const userAgent = (context.rawRequest && context.rawRequest.headers && context.rawRequest.headers['user-agent']) || '';

    await cirRateLimit(db, [
      { ref: qrIpBucketRef(db, 'start', ipKey), cfg: qr.RATE.start },
      { ref: qrGlobalBucketRef(db, 'global_start'), cfg: qr.RATE.globalStart },
    ], nowMs);

    const { token, tokenHash: tHash } = portal.newViewerToken();
    try {
      await db.collection('qr_sessions').doc(tHash).create({
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        ipHash: portalSha256Hex(ip),
        uaHash: portalSha256Hex(userAgent),
        estimateCount: 0,
        lastEstimateAt: null,
        lastBasketHash: null,
        submittedAt: null,
        refNo: null,
      });
    } catch (e) {
      console.error('[qrStartSession] session create failed:', e.message);
      throw new functions.https.HttpsError('unavailable', QR_SOMETHING_WRONG_MSG);
    }

    try { await qrPurgeStaleSessions(db, nowMs); } catch (e) { console.error('[qrStartSession] stale-session purge failed:', e.message); }
    try { await qrPurgeStaleAbuse(db, nowMs); } catch (e) { console.error('[qrStartSession] stale-abuse purge failed:', e.message); }

    return { ok: true, sessionToken: token, serverNow: new Date(nowMs).toISOString() };
  });

// ── qrEstimate — §5.3, anonymous ────────────────────────────────────────
exports.qrEstimate = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const L = qr.QR_DEF.LIMITS;
    qrAssertWellFormed(data, context);
    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;

    // 1. Shape + size.
    let payloadLen;
    try { payloadLen = JSON.stringify(data == null ? {} : data).length; } catch (e) { payloadLen = Infinity; }
    if (!(payloadLen <= L.maxPayloadBytes)) {
      throw new functions.https.HttpsError('invalid-argument', 'Your list is too large to estimate.');
    }
    const d = (data && typeof data === 'object') ? data : {};
    const sessionToken = typeof d.sessionToken === 'string' ? d.sessionToken : '';
    if (!QR_TOKEN_RE.test(sessionToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please reload the page.');
    }
    if (d.defVersion !== qr.QR_DEF.VERSION) {
      throw new functions.https.HttpsError('failed-precondition', 'This page was updated — please reload.');
    }
    if (d.entityType !== 'private' && d.entityType !== 'government') {
      throw new functions.https.HttpsError('invalid-argument', 'Please choose government or private on the details form.');
    }
    if (!Array.isArray(d.items) || d.items.length < 1 || d.items.length > L.maxItems) {
      throw new functions.https.HttpsError('invalid-argument', 'Add at least one item to your quote.');
    }

    // 2. Rate limit — estimate|ip AND global_estimate, one transaction.
    await cirRateLimit(db, [
      { ref: qrIpBucketRef(db, 'estimate', ipKey), cfg: qr.RATE.estimate },
      { ref: qrGlobalBucketRef(db, 'global_estimate'), cfg: qr.RATE.globalEstimate },
    ], nowMs);

    // 3. Session + the per-session counter (150 / 24 h, independent of the IP). The transaction RETURNS a verdict and
    // never throws inside (STATUS 2026-09-26: a throw from a transaction callback discards every staged write); the
    // error is raised AFTER it commits.
    const tHash = portal.tokenHash(sessionToken);
    const sessRef = db.collection('qr_sessions').doc(tHash);
    let verdict;
    try {
      verdict = await db.runTransaction(async (tx) => {
        const snap = await tx.get(sessRef);
        const cur = snap.exists ? snap.data() : null;
        if (!qr.sessionUsable(cur, qrTsMs(cur && cur.createdAt), nowMs)) return { outcome: 'expired' };
        const dec = qr.sessionEstimateDecision({ estimateCount: cur.estimateCount, lastEstimateMs: qrTsMs(cur.lastEstimateAt) || null }, nowMs, portalSha256Hex(JSON.stringify(d.items)));
        if (!dec.allowed) return { outcome: 'blocked' };
        tx.update(sessRef, Object.assign({}, dec.next, { lastEstimateAt: admin.firestore.FieldValue.serverTimestamp() }));
        return { outcome: 'ok' };
      });
    } catch (e) {
      console.error('[qrEstimate] session transaction failed — failing CLOSED:', e.message);
      throw new functions.https.HttpsError('unavailable', QR_SOMETHING_WRONG_MSG);
    }
    if (verdict.outcome === 'expired') throw new functions.https.HttpsError('failed-precondition', QR_SESSION_EXPIRED_MSG);
    if (verdict.outcome === 'blocked') throw new functions.https.HttpsError('resource-exhausted', 'Estimate paused for today — you can still submit your list.');

    // 4. Products (cached). Kill-switch (O7): no pricing performed at all when the owner has switched the figure off.
    const products = await qrLoadProducts(db, nowMs);
    if (!products.estimateEnabled) {
      return qr.publicEstimate(null, null, { shown: false, reason: 'disabled' }, qr.QR_DEF.ESTIMATE, d.entityType, nowMs);
    }

    // 5. Items against the PUBLISHED master.
    const norm = qr.normaliseItems(d.items, products.byId, { families: qr.FAMILIES, primaries: products.primaries, disabledFamilies: products.disabledFamilies });
    if (!norm.ok) {
      const err = new functions.https.HttpsError('invalid-argument', norm.errors.slice(0, 3).join(' '), norm.badIds.length ? { itemIds: norm.badIds } : undefined);
      throw err;
    }

    // 6. Price (LRU by basket hash + entity + estimate version + master load time, so a master refresh is never served stale).
    const cfg = qr.QR_DEF.ESTIMATE;
    const hash = qr.basketHash(norm.items);
    const key = [hash, d.entityType, cfg.version, products.loadedAt, products.degraded ? 'sheets-withheld' : ''].join('|');
    let hit = _qrEstimateLru.get(key, nowMs);
    if (!hit) {
      const basket = qr.computeBasket(norm.items, products.byId, products.constants, cfg, { families: qr.FAMILIES, primaries: products.primaries, pricing: products.pricing });
      hit = { basket, range: qr.rangeFor(basket.exact, cfg), gate: qr.gateFor(basket, cfg) };
      _qrEstimateLru.set(key, hit, nowMs);
    }

    // 7. Forensic sampling — every 20th estimate per instance, recorded as 'estimate_gate' when that call was gate-denied (no prices,
    // ever). Gate-denied calls are NOT logged individually: whether a basket is gated is attacker-controlled, so "log every gate
    // denial" would let one caller write a qr_abuse document per request; the per-IP / per-session / global limits already throttle them.
    _qrEstimateCalls++;
    if (_qrEstimateCalls % 20 === 0) {
      qrLogAbuse(db, hit.gate.shown ? 'estimate_sample' : 'estimate_gate', portalSha256Hex(ip),
        { basketHash: hash, lines: norm.items.length, shown: !!hit.gate.shown }).catch(() => {});
    }

    return qr.publicEstimate(hit.basket, hit.range, hit.gate, cfg, d.entityType, nowMs);
  });

// ── qrSubmit — §5.4, anonymous ──────────────────────────────────────────
exports.qrSubmit = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const L = qr.QR_DEF.LIMITS;
    qrAssertWellFormed(data, context);
    const ipInfo = portalClientIp(context);
    const ipKey = cirRequireIpKey(db, ipInfo);
    const ip = ipInfo.ip;
    const hdr = (context.rawRequest && context.rawRequest.headers) || {};
    const userAgent = hdr['user-agent'] || '';
    const acceptLanguage = hdr['accept-language'] || '';
    const referer = hdr['referer'] || '';

    // 1. Shape + size, token, definition + notice versions, consent.
    let payloadLen;
    try { payloadLen = JSON.stringify(data == null ? {} : data).length; } catch (e) { payloadLen = Infinity; }
    if (!(payloadLen <= L.maxPayloadBytes)) {
      throw new functions.https.HttpsError('invalid-argument', 'Your request is too large to send.');
    }
    const d = (data && typeof data === 'object') ? data : {};
    const sessionToken = typeof d.sessionToken === 'string' ? d.sessionToken : '';
    if (!QR_TOKEN_RE.test(sessionToken)) {
      throw new functions.https.HttpsError('unauthenticated', 'Please reload the page.');
    }
    if (d.defVersion !== qr.QR_DEF.VERSION) {
      throw new functions.https.HttpsError('failed-precondition', 'This page was updated — please reload.');
    }
    const consent = (d.consent && typeof d.consent === 'object') ? d.consent : {};
    if (consent.agreed !== true) {
      throw new functions.https.HttpsError('invalid-argument', 'Please tick the data privacy consent.');
    }
    if (consent.noticeVersion !== qr.QR_DEF.PRIVACY_NOTICE.version) {
      throw new functions.https.HttpsError('failed-precondition', 'The privacy notice was updated — please reload and review it again.');
    }

    // 2. Rate limit — submit|ip AND global_submit.
    await cirRateLimit(db, [
      { ref: qrIpBucketRef(db, 'submit', ipKey), cfg: qr.RATE.submit },
      { ref: qrGlobalBucketRef(db, 'global_submit'), cfg: qr.RATE.globalSubmit },
    ], nowMs);

    // 3. Validate intake + contact (the server is the authority).
    const iv = qr.validateIntake(d.intake, nowMs);
    const cv = qr.validateContact(d.contact);
    const fieldErrors = iv.errors.concat(cv.errors);
    if (fieldErrors.length) {
      if (fieldErrors.some((e) => e.indexOf('Unknown field') === 0)) {
        qrLogAbuse(db, 'bad_payload', portalSha256Hex(ip), { errors: fieldErrors.slice(0, 5) }).catch(() => {});
      }
      throw new functions.https.HttpsError('invalid-argument', fieldErrors.slice(0, 3).join(' '));
    }
    const intake = iv.clean;
    const contact = cv.clean;

    // 4. Session: exists, unsubmitted, unexpired.
    const tHash = portal.tokenHash(sessionToken);
    const sessRef = db.collection('qr_sessions').doc(tHash);
    let sessSnap;
    try {
      sessSnap = await sessRef.get();
    } catch (e) {
      console.error('[qrSubmit] session read failed:', e.message);
      throw new functions.https.HttpsError('unavailable', QR_SOMETHING_WRONG_MSG);
    }
    const sess = sessSnap.exists ? sessSnap.data() : null;
    const sessCreatedMs = qrTsMs(sess && sess.createdAt);
    if (!qr.sessionUsable(sess, sessCreatedMs, nowMs)) {
      throw new functions.https.HttpsError('failed-precondition', QR_SESSION_EXPIRED_MSG);
    }

    // 5. Bot check — a plausible fake success, NOTHING written, no notification. (The honest page waits out the 20 s floor
    // before it calls this, so a real visitor never trips it.)
    const lastEstimate = (() => {
      const le = d.lastEstimate;
      if (!le || typeof le !== 'object') return null;
      const n = (v) => (Number.isFinite(v) && v >= 0 && v <= 1e10 ? Math.round(v) : null);
      const h = (typeof le.basketHash === 'string' && /^[0-9a-f]{64}$/.test(le.basketHash)) ? le.basketHash : null;
      return (n(le.low) == null && n(le.high) == null && !h) ? null : { low: n(le.low), high: n(le.high), basketHash: h };
    })();
    const bot = qr.botCheck({ honeypot: d.honeypot, sessionCreatedMs: sessCreatedMs, nowMs });
    if (bot.bot) {
      qrLogAbuse(db, bot.reason, portalSha256Hex(ip), {}).catch(() => {});
      return {
        ok: true, refNo: qr.refNo(nowMs), receivedAt: new Date(nowMs).toISOString(), submittedOnManila: manilaDate(),
        estimate: (lastEstimate && lastEstimate.low != null && lastEstimate.high != null) ? { low: lastEstimate.low, high: lastEstimate.high } : null,
      };
    }

    // 6. Items against the PUBLISHED master.
    const products = await qrLoadProducts(db, nowMs);
    const norm = qr.normaliseItems(d.items, products.byId, { families: qr.FAMILIES, primaries: products.primaries, disabledFamilies: products.disabledFamilies });
    if (!norm.ok) {
      throw new functions.https.HttpsError('invalid-argument', norm.errors.slice(0, 3).join(' '), norm.badIds.length ? { itemIds: norm.badIds } : undefined);
    }

    // 7. Price AGAIN, at submit time. This is what is stored — never anything the page reported.
    const cfg = qr.QR_DEF.ESTIMATE;
    const basket = qr.computeBasket(norm.items, products.byId, products.constants, cfg, { families: qr.FAMILIES, primaries: products.primaries, pricing: products.pricing });
    const range = qr.rangeFor(basket.exact, cfg);
    const gate = products.estimateEnabled ? qr.gateFor(basket, cfg) : { shown: false, reason: 'disabled' };
    const pe = qr.publicEstimate(basket, range, gate, cfg, intake.entityType, nowMs);
    // What the page says it displayed is client-reported, so it is checked against what the server computes NOW: a different basket
    // hash, OR a different {low, high} (a hostile page can echo the correct hash next to any figure it likes), OR a figure for a
    // basket the server would no longer show one for.
    const estimateMismatch = !!(lastEstimate && (
      (lastEstimate.basketHash && lastEstimate.basketHash !== basket.basketHash)
      || (lastEstimate.low != null && lastEstimate.high != null && (!pe.shown || lastEstimate.low !== pe.low || lastEstimate.high !== pe.high))
    ));

    // 8. Duplicate guard (same e-mail + mobile on the same Manila day).
    const todayManila = manilaDate();
    const fpDay = qr.fingerprintDay(contact.email, contact.mobile, todayManila);
    let dupSnap;
    try {
      dupSnap = await db.collection('quote_requests').where('fingerprintDay', '==', fpDay).limit(1).get();
    } catch (e) {
      console.error('[qrSubmit] duplicate-guard query failed:', e.message);
      throw new functions.https.HttpsError('unavailable', QR_SOMETHING_WRONG_MSG);
    }
    if (!dupSnap.empty) {
      qrLogAbuse(db, 'duplicate', portalSha256Hex(ip), {}).catch(() => {});
      throw new functions.https.HttpsError('already-exists', 'We already received a quote request from this e-mail and number today. Call 0927 683 6300 to add to it.');
    }

    // 9. Mint the reference number, retry once on a same-day collision.
    let ref = qr.refNo(nowMs);
    try {
      let refSnap = await db.collection('quote_requests').doc(ref).get();
      if (refSnap.exists) {
        ref = qr.refNo(nowMs);
        refSnap = await db.collection('quote_requests').doc(ref).get();
        if (refSnap.exists) throw new functions.https.HttpsError('internal', 'Could not record your request — please try again.');
      }
    } catch (e) {
      if (e instanceof functions.https.HttpsError) throw e;
      console.error('[qrSubmit] refNo collision check failed:', e.message);
      throw new functions.https.HttpsError('unavailable', QR_SOMETHING_WRONG_MSG);
    }

    // 10. Transaction: create the request + flip the session, atomically. It RETURNS a verdict — a throw from a
    // transaction callback would discard the staged writes — and the error is raised after.
    const FV = admin.firestore.FieldValue;
    const fillMsRaw = Number(d.fillMs);
    const docBody = {
      refNo: ref,
      defVersion: qr.QR_DEF.VERSION,
      estimateVersion: cfg.version,
      status: 'new',
      createdAt: FV.serverTimestamp(),
      submittedOnManila: todayManila,
      updatedAt: FV.serverTimestamp(),
      summary: qr.buildSummary({ contact, intake, itemCount: norm.items.length, estimate: pe }),
      contact,
      intake,
      items: norm.items,
      estimate: {
        shown: pe.shown, reason: pe.reason, low: pe.low, high: pe.high, step: pe.step,
        vatBasis: pe.vatBasis, deliveryIncluded: pe.deliveryIncluded,
        pricedCount: pe.pricedCount, reviewCount: pe.reviewCount, customSizeCount: pe.customSizeCount,
        notes: pe.notes, basketHash: pe.basketHash, computedAt: FV.serverTimestamp(),
      },
      lastEstimate,
      estimateMismatch,
      internal: {
        exactTotal: basket.exact,
        lines: basket.lines,
        pricingSource: 'firestore:products',
        productsLoadedAt: new Date(products.loadedAt).toISOString(),
        materialPriceIndexMultiplier: (products.constants && products.constants.materialPriceIndexMultiplier) || 1,
        computedAt: FV.serverTimestamp(),
      },
      consent: {
        agreed: true,
        noticeVersion: consent.noticeVersion,
        noticeSha256: qr.privacyNoticeSha256(),
        consentedAt: FV.serverTimestamp(),
      },
      client: {
        ip,
        ipHash: portalSha256Hex(ip),
        userAgent: String(userAgent).slice(0, 512),
        acceptLanguage: String(acceptLanguage).slice(0, 64),
        referer: String(referer).slice(0, 300),
        fillMs: Number.isFinite(fillMsRaw) ? Math.min(Math.max(0, Math.round(fillMsRaw)), 7 * 24 * 3600e3) : 0,
        estimateCalls: Number.isInteger(sess.estimateCount) ? sess.estimateCount : 0,
      },
      fingerprintDay: fpDay,
      sessionHash: tHash,
    };
    let txVerdict;
    try {
      txVerdict = await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(sessRef);
        const fresh = freshSnap.exists ? freshSnap.data() : null;
        if (!fresh || fresh.submittedAt != null) return { outcome: 'expired' };
        tx.create(db.collection('quote_requests').doc(ref), docBody);
        tx.update(sessRef, { submittedAt: FV.serverTimestamp(), refNo: ref });
        return { outcome: 'ok' };
      });
    } catch (e) {
      console.error('[qrSubmit] commit transaction failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not record your request — please try again.');
    }
    if (txVerdict.outcome !== 'ok') throw new functions.https.HttpsError('failed-precondition', QR_SESSION_EXPIRED_MSG);

    // 11. Post-commit — best-effort, NEVER fails the call (the transaction already committed); each step is its own
    // try/catch so one failing never skips the other.
    try {
      await qrNotifyStaff(db, docBody, ref);
    } catch (e) {
      console.error('[qrSubmit] post-commit (a) notify failed:', e.message);
    }
    try {
      await qrPurgeStaleSessions(db, nowMs);
    } catch (e) {
      console.error('[qrSubmit] post-commit (b) stale-session purge failed:', e.message);
    }
    try {
      await qrPurgeStaleAbuse(db, nowMs);
    } catch (e) {
      console.error('[qrSubmit] post-commit (c) stale-abuse purge failed:', e.message);
    }

    return { ok: true, refNo: ref, receivedAt: new Date(nowMs).toISOString(), submittedOnManila: todayManila, estimate: pe.shown ? { low: pe.low, high: pe.high } : null };
  });

// ── qrAdminDelete — §5.5, staff-authenticated (President/Manager) ───────
exports.qrAdminDelete = functions
  .region('asia-east1')
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
    }
    const db = admin.firestore();
    const uid = context.auth.uid;

    // Role comes from users/{uid}.role (Firestore), NOT a custom claim — same reasoning as cirAdminDelete.
    let role = null;
    let actorName = '';
    try {
      const uSnap = await db.collection('users').doc(uid).get();
      const uData = uSnap.exists ? (uSnap.data() || {}) : {};
      role = uData.role || null;
      actorName = uData.displayName || uData.email || '';
    } catch (e) {
      console.error('[qrAdminDelete] role lookup failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not verify your account — please try again.');
    }
    if (role !== 'president' && role !== 'manager') {
      throw new functions.https.HttpsError('permission-denied', 'You do not have permission to do this.');
    }

    const ref = (data && typeof data.refNo === 'string') ? data.refNo : '';
    if (!/^QR-\d{6}-[A-Z2-9]{6}$/.test(ref)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid reference number.');
    }

    const docRef = db.collection('quote_requests').doc(ref);
    let docSnap;
    try {
      docSnap = await docRef.get();
    } catch (e) {
      console.error('[qrAdminDelete] doc read failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not read the request — please retry.');
    }
    if (!docSnap.exists) {
      // Idempotent: a repeat of a delete that already finished is a success, not an error.
      return { ok: true };
    }
    const docData = docSnap.data() || {};

    try {
      const notesSnap = await docRef.collection('notes').get();
      // Firestore batches cap at 500 writes — delete the notes in chunks of 400.
      for (let i = 0; i < notesSnap.docs.length; i += 400) {
        const batch = db.batch();
        notesSnap.docs.slice(i, i + 400).forEach((nd) => batch.delete(nd.ref));
        await batch.commit();
      }
      await docRef.delete();
    } catch (e) {
      console.error('[qrAdminDelete] doc/notes delete failed:', e.message);
      throw new functions.https.HttpsError('internal', 'Could not finish deleting the request — please retry (this operation is safe to repeat).');
    }

    try {
      await db.collection('audit_log').add({
        ts: admin.firestore.FieldValue.serverTimestamp(),
        action: 'delete',
        entity: 'quote_request',
        entityId: ref,
        actorUid: uid,
        actorName,
        actorRole: role,
        // Company + item count only — no further PII in the audit trail.
        details: { company: (docData.summary && docData.summary.company) || '', items: (docData.summary && docData.summary.itemCount) || 0 },
      });
    } catch (e) {
      console.error('[qrAdminDelete] audit log write failed (delete already committed):', e.message);
    }

    return { ok: true };
  });

// ──────────────────────────────────────────────────────────────────────────
//  WEBSITE SHOP (/shop/) — anonymous, asia-east1. All logic and its tests are in shop-flow.js / shop-core.js; this is only the wiring.
//
//  Closed by default: with no kc_config/shop document (or open !== true) only signed-in office staff can load the shop, and every inquiry they send
//  is stored with test: true. The President opens it to clients in Sales > Quote requests (shopSetOpen).
//  Careful by default: with no such document nothing is quoted, emailed or answered by the assistant either. Every inquiry goes to Sales.
//  Go-live steps, each needing the President's yes: the rules for kc_config/shop, then these functions, then (separately) the secrets
//  GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET and ANTHROPIC_API_KEY with .runWith({ secrets: [...] }) added below.
// ──────────────────────────────────────────────────────────────────────────
const shopFlow = require('./shop-flow');
const SHOP_MAILBOX = 'hello@barroindustries.com';
const SHOP_RATE = {
  start: ['shop_start', qr.RATE.start, qr.RATE.globalStart], submit: ['shop_submit', qr.RATE.submit, qr.RATE.globalSubmit],
  chat: ['shop_chat', { window: 3600e3, max: 60, lock: 1800e3, maxLock: 24 * 3600e3 }, { window: 3600e3, max: 600, lock: 900e3, maxLock: 6 * 3600e3 }],
};
// A tester's own limits, by account: a whole team tests from one office connection, and the visitors' limit of 5 a day would lock it out.
const SHOP_TEST_RATE = { window: 3600e3, max: 60, lock: 900e3, maxLock: 3600e3 };
async function shopAccount(db, context) {
  if (!context.auth) return null;
  const s = await db.collection('users').doc(context.auth.uid).get(), u = s.exists ? s.data() || {} : null;
  return u && u.removed !== true ? { uid: context.auth.uid, name: String(u.displayName || u.email || 'Staff').slice(0, 80), role: u.role || '', worker: u.hrManagedAccount === true } : null;
}
function shopDeps(context) {
  const db = admin.firestore(), ipKey = cirRequireIpKey(db, portalClientIp(context));
  return {
    db, FV: admin.firestore.FieldValue, now: () => Date.now(), token: () => portal.newViewerToken(), link: (t) => 'https://barroindustries.com/q/?' + t,
    // Office staff only, the same people the rules let read quote requests: no sales agents, no worker logins.
    tester: async () => { const a = await shopAccount(db, context); return a && a.role && a.role !== 'agent' && !a.worker ? a : null; },
    president: async () => { const a = await shopAccount(db, context); return a && a.role === 'president' ? a : null; },
    rateLimit: (name, tester) => { const [scope, one, all] = SHOP_RATE[name];
      if (tester) return cirRateLimit(db, [{ ref: db.collection('qr_ratelimit').doc('shop_test_' + tester.uid), cfg: SHOP_TEST_RATE }], Date.now()); return cirRateLimit(db, [{ ref: qrIpBucketRef(db, scope, ipKey), cfg: one }, { ref: qrGlobalBucketRef(db, 'global_' + scope), cfg: all }], Date.now()); },
    notify: async (doc) => {
      const { allUids } = await resolveSalesAndPresidentUids(db, '[shopSubmit]'), data = shopFlow.notification(doc);
      const rows = [...allUids].map((uid) => ({ ref: db.collection('notifications').doc(uid).collection('items').doc(), notifData: { ...data, dedupKey: `shop_${doc.refNo}_${uid}` } }));
      if (rows.length) await commitInChunks(db, rows, null);
    },
    send: require('./shop-mail').graphSender(process.env, SHOP_MAILBOX, fetch),
    claude: require('./shop-chat').claudeFrom(process.env),
  };
}
const shopCall = (run) => functions.region('asia-east1').https.onCall(async (data, context) => {
  qrAssertWellFormed(data, context);
  try { return await run(shopDeps(context), data, context); } catch (e) {
    if (e instanceof functions.https.HttpsError) throw e;
    if (e instanceof shopFlow.ShopError) throw new functions.https.HttpsError(e.code, e.message);
    console.error('[shop] unexpected:', e && e.message);
    throw new functions.https.HttpsError('internal', QR_SOMETHING_WRONG_MSG);
  }
});
exports.shopStart = shopCall((deps) => shopFlow.start(deps));
exports.shopSetOpen = shopCall((deps, data) => shopFlow.setOpen(deps, data));
exports.shopChat = shopCall((deps, data) => shopFlow.talk(deps, data));
exports.shopSubmit = shopCall((deps, data, context) => {
  const h = (context.rawRequest && context.rawRequest.headers) || {}, ip = portalClientIp(context).ip;
  return shopFlow.submit(deps, data, { ip, ipHash: portalSha256Hex(ip), userAgent: String(h['user-agent'] || '').slice(0, 512), acceptLanguage: String(h['accept-language'] || '').slice(0, 64), referer: String(h.referer || '').slice(0, 300), fillMs: 0, estimateCalls: 0 });
});
