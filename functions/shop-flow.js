// functions/shop-flow.js — one website inquiry from "send" to a filed quotation, and one turn of the shop assistant.
// Firestore and the network come in through `deps`, so tests run all of it against tests/fixtures/fake-firestore.cjs, and the test page
// runs the same code against an in-memory store. functions/index.js only wires the real ones in.
//
// deps: { tester():Promise<{uid,name}|null> (the signed-in office staff member, if any), db, FV, now():ms, token():{token,tokenHash}, hash(s), link(token), rateLimit(name):Promise, notify(doc):Promise, send(mail):Promise, claude|null }
'use strict';

const core = require('./shop-core');
const qr = require('./qr-core');
const portal = require('./portal-core');
const mail = require('./shop-mail');
const chat = require('./shop-chat');
const NOTICE = require('./shop-notice');
const NOTICE_SHA = require('crypto').createHash('sha256').update(JSON.stringify(NOTICE.sections)).digest('hex');

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const CHAT_KEEP_MS = 90 * 24 * 3600e3;
/** code: a Firebase callable error code; index.js turns it into an HttpsError. */
class ShopError extends Error { constructor(code, message) { super(message); this.code = code; } }
const WRONG = 'Something went wrong on our side. Your list is saved on this device. Please try again in a moment.';
const EXPIRED = 'This page has been open too long. Please reload it. Your list is saved on this device.';
const ms = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0);

async function read(p, what) { try { return await p; } catch (e) { console.error('[shop] ' + what + ' read failed:', e.message); throw new ShopError('unavailable', WRONG); } }
async function loadSettings(db) { const s = await read(db.collection('kc_config').doc('shop').get(), 'settings'); return core.settingsOf(s.exists ? s.data() : null); }
/** The Standard Price List. It fails closed: no list, no automatic quotation. */
async function loadPrices(db) { const s = await read(db.collection('kc_config').doc('list_prices').get(), 'price list'); const d = s.exists ? s.data() : {}; return d && d.rows && typeof d.rows === 'object' ? d.rows : {}; }

/** While the shop is closed, only office staff get past here. -> the tester, or null when it is open to clients. A client is told nothing but "not open yet". */
async function gate(deps, settings) {
  if (settings.open) return null;
  const t = deps.tester ? await read(deps.tester(), 'account') : null;
  if (!t) throw new ShopError('permission-denied', 'This page is not open yet.');
  return t;
}

async function start(deps) {
  const settings = await loadSettings(deps.db), tester = await gate(deps, settings);
  await deps.rateLimit('start', tester);
  const { token, tokenHash } = deps.token();
  await read(deps.db.collection('qr_sessions').doc(tokenHash).create({ createdAt: deps.FV.serverTimestamp(), kind: 'shop', submittedAt: null, refNo: null, ...(tester ? { test: true } : {}) }), 'session');
  try {   // best-effort: chats older than 90 days are swept out a few at a time
    const old = await deps.db.collection('shop_chats').orderBy('createdAt', 'asc').limit(5).get();
    for (const d of old.docs) if (deps.now() - ms(d.data().createdAt) > CHAT_KEEP_MS) await d.ref.delete();
  } catch (e) { console.error('[shopStart] chat purge failed:', e.message); }
  return { ok: true, sessionToken: token, waitMs: qr.QR_DEF.LIMITS.minFillMs, shop: core.pageSettings(settings), noticeVersion: NOTICE.version, test: !!tester };
}

async function submit(deps, data, client) {
  const { db, FV } = deps, now = deps.now(), d = data && typeof data === 'object' ? data : {};
  let size; try { size = JSON.stringify(d).length; } catch (_) { size = Infinity; }
  if (size > core.LIMITS.payloadBytes) throw new ShopError('invalid-argument', 'Your inquiry is too large to send.');
  if (!TOKEN_RE.test(d.sessionToken || '')) throw new ShopError('unauthenticated', 'Please reload the page.');
  const agreed = d.consent && d.consent.agreed === true;
  if (!agreed) throw new ShopError('invalid-argument', 'Please tick the box about your details.');
  if (d.consent.noticeVersion !== NOTICE.version) throw new ShopError('failed-precondition', 'The privacy notice was updated. Please reload the page and read it again.');
  let settings = await loadSettings(db);
  const tester = await gate(deps, settings);
  if (tester && settings.mail.mode === 'live') settings = { ...settings, mail: { ...settings.mail, mode: 'test' } };   // a test never emails anyone but the test address
  await deps.rateLimit('submit', tester);

  const { errors, clean: inq } = core.readInquiry(d);
  if (errors.length) throw new ShopError('invalid-argument', errors.slice(0, 3).join(' '));

  const sHash = portal.tokenHash(d.sessionToken), sRef = db.collection('qr_sessions').doc(sHash);
  const sSnap = await read(sRef.get(), 'session'), sess = sSnap.exists ? sSnap.data() : null;
  if (!qr.sessionUsable(sess, ms(sess && sess.createdAt), now)) throw new ShopError('failed-precondition', EXPIRED);
  // A bot gets a normal-looking answer and nothing is written.
  if (qr.botCheck({ honeypot: d.honeypot, sessionCreatedMs: ms(sess.createdAt), nowMs: now }).bot) return core.publicResult({ refNo: qr.refNo(now), emailed: false });

  const prices = await loadPrices(db);
  let r = null;
  if (inq.kind === 'inquiry' || (Array.isArray(d.lines) && d.lines.length)) {
    r = core.decide(d.lines, inq, prices, settings);
    if (!r.ok) throw new ShopError('invalid-argument', r.errors.slice(0, 3).join(' '));
  }
  const auto = !!r && r.mode === 'auto' && inq.kind === 'inquiry';

  // A test carries no fingerprint: staff can send several a day, and their number never blocks a real inquiry.
  const day = portal.manilaDateFrom(now), fingerprintDay = tester ? '' : qr.fingerprintDay(inq.contact.email, inq.contact.mobile, day);
  if (inq.kind === 'inquiry' && !tester) {
    const dup = await read(db.collection('quote_requests').where('fingerprintDay', '==', fingerprintDay).limit(1).get(), 'duplicate check');
    if (!dup.empty) throw new ShopError('already-exists', 'We already have an inquiry from this email and number today. Call 0927 683 6300 to add to it.');
  }
  let transcript = [];
  if (TOKEN_RE.test(d.chatToken || '')) { try { const c = await db.collection('shop_chats').doc(portal.tokenHash(d.chatToken)).get(); if (c.exists) transcript = (c.data().turns || []).slice(-60); } catch (e) { console.error('[shopSubmit] chat not attached:', e.message); } }

  const refNo = qr.refNo(now), loc = core.locationCode(inq.city), stamp = FV.serverTimestamp();
  const base = { refNo, day, now: stamp, iso: new Date(now).toISOString(), chat: transcript, sessionHash: sHash, fingerprintDay, tester, client: client || {},
    consent: { agreed: true, noticeVersion: d.consent.noticeVersion, noticeSha256: NOTICE_SHA, consentedAt: stamp } };
  let made;
  try {
    // Everything one inquiry creates is written together or not at all. The callback returns a verdict; it never throws.
    made = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(sRef);
      if (!fresh.exists || fresh.data().submittedAt != null) return { expired: true };
      let quote = null, qDoc = null, message = null;
      if (auto) {
        const cRef = db.collection('_counters').doc(core.counterKey(loc, day)), c = await tx.get(cRef), seq = ((c.exists && Number(c.data().count)) || 0) + 1;
        const share = deps.token().token.replace(/[^2-9a-zA-Z]/g, '').slice(0, 20), id = 'web-' + refNo, number = core.quoteNumber(loc, day, seq);
        qDoc = core.quoteDoc(r, inq, settings, { id, number, refNo, loc, day, token: share });
        message = { to: inq.contact.email, ...mail.quotationEmail(qDoc, core.BRAND, deps.link(share)) };
        quote = { id, number, total: qDoc.total };
        tx.set(cRef, { count: seq }, { merge: true });
        tx.create(db.collection('bk_quotes').doc(id), { ...qDoc, createdAt: stamp, filedAt: stamp, sharedAt: stamp });
        tx.create(db.collection('public_quotes').doc(share), core.mirrorOf(qDoc, { id, now: stamp }));
        tx.create(db.collection('shop_mail').doc(id), { status: 'queued', to: inq.contact.email, subject: message.subject, quoteNumber: number, refNo, createdAt: stamp, updatedAt: stamp });
      }
      const doc = core.requestDoc(r, inq, prices, { ...base, quote });
      tx.create(db.collection('quote_requests').doc(refNo), doc);
      tx.update(sRef, { submittedAt: stamp, refNo });
      return { doc, quote, message };
    });
  } catch (e) { console.error('[shopSubmit] commit failed:', e.message); throw new ShopError('internal', 'We could not record your inquiry. Please try again.'); }
  if (made.expired) throw new ShopError('failed-precondition', EXPIRED);

  // From here the inquiry is saved. Nothing below may fail the call.
  let emailed = false;
  if (made.quote) {
    const status = await mail.deliver({ db, FV, send: deps.send, settings }, made.quote.id, made.message);
    emailed = status === 'sent';
    try { await db.collection('quote_requests').doc(refNo).update({ 'shop.mail': status, ...(emailed ? { status: 'quoted' } : {}) }); } catch (e) { console.error('[shopSubmit] mail status not saved:', e.message); }
  }
  try { await deps.notify(made.doc); } catch (e) { console.error('[shopSubmit] notify failed:', e.message); }
  return core.publicResult({ refNo, quoteNumber: made.quote && made.quote.number, emailed, reasons: r && !auto ? core.forVisitor(r).reasons : [] });
}

/** One message to the assistant. The conversation is kept here, not taken from the page, so a visitor can't put words in the assistant's mouth. */
async function talk(deps, data) {
  const { db, FV } = deps, now = deps.now(), d = data && typeof data === 'object' ? data : {};
  if (!TOKEN_RE.test(d.sessionToken || '')) throw new ShopError('unauthenticated', 'Please reload the page.');
  const text = qr.stripText(typeof d.text === 'string' ? d.text : '', { multiline: true }).slice(0, 1000);
  if (!text) throw new ShopError('invalid-argument', 'Type a message first.');
  const settings = await loadSettings(db), tester = await gate(deps, settings);
  if (!settings.assistant.on || !deps.claude) return { ok: true, off: true, parts: [], draft: null };
  await deps.rateLimit('chat', tester);
  const h = portal.tokenHash(d.sessionToken), s = await read(db.collection('qr_sessions').doc(h).get(), 'session'), born = ms(s.exists && s.data().createdAt);
  if (!born || now - born > qr.QR_DEF.LIMITS.sessionTtlMs) throw new ShopError('failed-precondition', EXPIRED);

  // The daily cap is the ceiling on what the assistant can cost, so it is counted before anything is asked, and it fails closed.
  const day = portal.manilaDateFrom(now), capRef = db.collection('qr_ratelimit').doc('shop_chat_' + day), cRef = db.collection('shop_chats').doc(h);
  let room;
  try { room = await db.runTransaction(async (tx) => { const c = await tx.get(capRef), n = (c.exists && c.data().n) || 0; if (n >= settings.assistant.dayCap) return false; tx.set(capRef, { n: n + 1, updatedAt: FV.serverTimestamp() }); return true; }); }
  catch (e) { console.error('[shopChat] cap check failed:', e.message); throw new ShopError('unavailable', WRONG); }
  if (!room) return { ok: true, off: true, parts: [], draft: null };

  const snap = await read(cRef.get(), 'chat'), turns = snap.exists ? snap.data().turns || [] : [];
  if (turns.length >= 80) return { ok: true, off: true, parts: [], draft: null };
  let out;
  try { out = await chat.reply({ claude: deps.claude, model: settings.assistant.model, turns, text, today: day, downPct: settings.downPct, precheck: (lines, notes, gov) => core.precheck(lines, notes, gov, settings), shop: core.SHOP }); }
  catch (e) { console.error('[shopChat] no answer:', e && e.message); return { ok: true, off: true, parts: [], draft: null }; }
  const next = turns.concat([{ r: 'client', t: text }, { r: 'assistant', t: out.text }]);
  try { await cRef.set(snap.exists ? { ...snap.data(), turns: next, updatedAt: FV.serverTimestamp() } : { turns: next, createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp() }); } catch (e) { console.error('[shopChat] chat not saved:', e.message); }
  return { ok: true, off: false, parts: out.text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).slice(0, 3), draft: out.draft };
}

/** The President opens the shop to clients, or closes it again. Nobody else can, and nothing else changes. */
async function setOpen(deps, data) {
  if (!data || typeof data.open !== 'boolean') throw new ShopError('invalid-argument', 'Choose open or closed.');
  const who = await read(deps.president(), 'account');
  if (!who) throw new ShopError('permission-denied', 'Only the President can open or close the shop.');
  try { await deps.db.collection('kc_config').doc('shop').set({ v: 1, open: data.open, openChangedBy: who.uid, openChangedAt: deps.FV.serverTimestamp() }, { merge: true }); }
  catch (e) { console.error('[shopSetOpen] not saved:', e.message); throw new ShopError('unavailable', 'Could not save. Please try again.'); }
  return { ok: true, open: data.open };
}

module.exports = { ShopError, start, submit, talk, setOpen, notification: core.notification };
