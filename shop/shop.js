// shop/shop.js — browse, pick a size and specs, add notes, send the inquiry. It never holds, asks for or shows a price: the server
// looks prices up when the inquiry is sent and puts them only in the emailed quotation. The list is kept on this device until it is sent.
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), IQ = window.InstantQuote, SHOP = window.SHOP, NOTICE = window.SHOP_NOTICE, API = () => window.ShopBackend;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CAT = SHOP.catalogue(), PROD = {};
  SHOP.products.forEach((p) => p.v.forEach((v) => { PROD[v[0]] = p; }));
  const hasSizes = (p) => p.std === true && !IQ.PROJECT_FAMILIES.includes(p.family);

  // ---------- saved list ----------
  const KEY = 'bk_shop_v1';
  const S = { lines: [], form: {}, cat: 'all', q: '', session: null, shop: null, sending: false };
  try { const d = JSON.parse(localStorage.getItem(KEY) || '{}'); if (Array.isArray(d.lines) && d.lines.every((l) => l && CAT[l.code])) S.lines = d.lines.slice(0, 40); if (d.form && typeof d.form === 'object') S.form = d.form; } catch (_) { /* a private window: the list lives in memory */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ lines: S.lines, form: S.form })); } catch (_) { /* same */ } };

  // ---------- session: opened when the visitor first looks at a product or opens the chat ----------
  let opening = null;
  function session() {
    if (S.session) return Promise.resolve(S.session);
    opening = opening || API().start().then((r) => { S.session = { token: r.sessionToken, readyAt: Date.now() + r.waitMs }; S.shop = r.shop; opening = null; $('#testbar').hidden = !r.test; hint(); showVerdict(); return S.session; }, (e) => { opening = null; throw e; });
    return opening;
  }
  const known = () => S.shop;
  const check = (lines, notes) => { const s = known(); return IQ.precheck({ lines, notes: notes || '', buyer: { entityType: S.form.gov ? 'government' : 'private' } }, { catalogue: CAT, settings: s ? { enabled: s.on, maxQty: s.maxQty, familiesOff: s.familiesOff } : {} }); };

  // ---------- the grid ----------
  const pic = (p) => (p.img ? `<span class="pic"><img src="/shop/img/${p.img}.webp" alt="${esc(p.name)}" loading="lazy"></span>` : '<span class="pic none">Photo to follow</span>');
  function grid() {
    const words = S.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = SHOP.products.filter((p) => (S.cat === 'all' || p.cat === S.cat) && words.every((w) => (p.name + ' ' + p.text + ' ' + p.v.map((v) => v[0] + ' ' + v[1]).join(' ')).toLowerCase().includes(w)));
    $('#chips').innerHTML = SHOP.cats.map(([k, t]) => `<button type="button" data-cat="${k}" aria-pressed="${S.cat === k}">${t}</button>`).join('');
    $('#found').textContent = list.length ? `${list.length} product${list.length > 1 ? 's' : ''}` : 'No product matches. Tell us what you need in the chat.';
    $('#grid').innerHTML = list.map((p) => `<button class="card" type="button" data-p="${p.id}">${pic(p)}<h3>${esc(p.name)}</h3><span class="muted d">${esc(p.text)}</span><span class="tag ${hasSizes(p) ? '' : 'w'}">${hasSizes(p) ? 'Standard sizes' : 'Made to your kitchen'}</span><span class="add">Add to inquiry</span></button>`).join('');
    count();
  }
  const count = () => { $('#count').textContent = S.lines.reduce((a, l) => a + l.qty, 0); };

  // ---------- one product ----------
  const dlg = $('#dlg');
  function open(title, html) { dlg.innerHTML = `<div class="bar"><h2>${esc(title)}</h2><button class="x" type="button" data-close aria-label="Close">×</button></div><div class="pad">${html}</div>`; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; }
  let cur = null;
  const blank = (p) => ({ p, i: 0, qty: 1, own: !hasSizes(p), change: '', specs: {}, note: '', changes: true, at: -1 });
  function product(id) { cur = blank(SHOP.products.find((x) => x.id === id)); drawProduct(); session().catch(() => {}); }
  function edit(at) { const l = S.lines[at], p = PROD[l.code]; cur = { p, i: p.v.findIndex((v) => v[0] === l.code), qty: l.qty, own: !!l.change || !hasSizes(p), change: l.change || '', specs: { ...l.specs }, note: l.note || '', changes: l.infoOnly !== true, at }; drawProduct(); }
  // The line as it goes into the inquiry: only what differs from the standard is kept.
  function lineOf(c) {
    const l = { code: c.p.v[c.i][0], qty: c.qty }, sp = Object.fromEntries((c.p.specs || []).filter(([k, , o]) => c.specs[k] && c.specs[k] !== o[0]).map(([k]) => [k, c.specs[k]]));
    if (Object.keys(sp).length) l.specs = sp;
    if (c.own && c.change.trim()) l.change = c.change.trim();
    if (c.note.trim()) { l.note = c.note.trim(); if (!c.changes) l.infoOnly = true; }
    return l;
  }
  const optionRow = (title, list, on, attr) => `<fieldset><legend>${esc(title)}</legend><div class="opts">${list.map((t, k) => `<button type="button" ${attr}="${k}" aria-pressed="${on === k}">${esc(t)}</button>`).join('')}</div></fieldset>`;
  function hint() {
    const el = $('#hint'); if (!el || !cur) return;
    $('#kind').hidden = !cur.note.trim() || !hasSizes(cur.p);
    const r = check([lineOf(cur)]), waiting = cur.own && !cur.change.trim();
    el.innerHTML = r.mode === 'auto' && !waiting && known() ? '<div class="note"><b>This is a standard item.</b> We can email your quotation right away.</div>'
      : r.mode === 'auto' && !waiting ? '<div class="note"><b>This is a standard item.</b></div>' : '<div class="note w"><b>Our team quotes this one.</b> We check the details and email you.</div>';
  }
  // Redraw in place, so picking a spec keeps the scroll position and the focus.
  function redraw() { const y = dlg.scrollTop, a = document.activeElement && document.activeElement.closest('[data-v],[data-s],[data-q]'), q = a && (a.dataset.s ? `[data-s="${a.dataset.s}"][data-o="${a.dataset.o}"]` : a.dataset.v ? `[data-v="${a.dataset.v}"]` : `[data-q="${a.dataset.q}"]`); drawProduct(); const f = q && $(q, dlg); if (f) f.focus({ preventScroll: true }); dlg.scrollTop = y; }
  function drawProduct() {
    const { p, i, qty, own, change, note } = cur, v = p.v[i], std = hasSizes(p);
    open(p.name, `<div class="prod"><div>${pic(p)}${p.img ? '<p class="muted">The photo may show options that are not part of the standard item.</p>' : ''}</div><div><p>${esc(p.text)}</p><ul>${p.feats.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      ${std ? optionRow(p.pick, [...p.v.map((x) => x[1]), 'My own size'], own ? p.v.length : i, 'data-v') : ''}
      ${own || !std ? `<label class="f" for="change">${std ? 'Your size' : 'Your size or layout'}</label><input class="field" id="change" maxlength="240" value="${esc(change)}" placeholder="Example: 1,350 mm long, 700 mm wide">` : `<p class="muted">${esc(v[2])}</p>`}
      ${(p.specs || []).map(([k, t, o]) => optionRow(t, o, Math.max(0, o.indexOf(cur.specs[k])), `data-s="${k}" data-o`)).join('')}
      <label class="f" for="note">Notes for this item</label><textarea class="field" id="note" maxlength="500" placeholder="Anything we should know about this item">${esc(note)}</textarea>
      <label class="check" id="kind" hidden><input type="checkbox" id="changes" ${cur.changes ? 'checked' : ''}> My note asks for a change to the item</label>
      <div id="hint"></div>
      <div class="row"><span class="qty"><button type="button" data-q="-1" aria-label="Fewer">−</button><output>${qty}</output><button type="button" data-q="1" aria-label="More">+</button></span><button class="btn dark" type="button" id="add">${cur.at < 0 ? 'Add to inquiry' : 'Save changes'}</button></div></div></div>`);
    hint();
  }

  // ---------- the inquiry ----------
  const verdict = (r) => (!r.ok ? `<div class="note w"><b>Please check your list.</b><ul>${r.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`
    : !known() ? '<div class="note">Send your inquiry and we will email your quotation.</div>'
      : r.mode === 'auto' ? '<div class="note"><b>Every item is standard.</b> Your quotation is emailed after you send this.</div>'
        : `<div class="note w"><b>Our team will quote this inquiry and email you.</b><ul>${r.reasons.filter((x) => x.key !== 'switched_off').map((x) => `<li>${esc(x.text)}</li>`).join('')}</ul></div>`);
  function showVerdict() { const el = $('#verdict'); if (el) el.innerHTML = verdict(check(S.lines, S.form.notes)); }
  const details = (l) => `<span class="muted">${esc(l.change ? 'Own size: ' + l.change : l.size)}</span>${l.specs.length ? `<span class="muted">${l.specs.map((x) => (x.standard ? esc(x.label + ': ' + x.value) : `<b class="chg">${esc(x.label + ': ' + x.value)}</b>`)).join(' · ')}</span>` : ''}${l.note ? `<span class="muted">Note: ${esc(l.note)}</span>` : ''}`;
  const privacy = () => `<label class="check wide"><input type="checkbox" name="ok" required> ${esc(NOTICE.consentLine)}</label><details class="privacy wide"><summary>Read the privacy notice</summary>${NOTICE.sections.map((s) => `<h3>${esc(s.heading)}</h3><p>${esc(s.body)}</p>`).join('')}</details>`;
  const FIELDS = [['name', 'Name', 'text', 1, 'name'], ['mobile', 'Mobile number', 'tel', 1, 'tel'], ['email', 'Email', 'email', 1, 'email'], ['city', 'City of the site', 'text', 1, 'address-level2'], ['company', 'Business name (optional)', 'text', 0, 'organization']];
  const fields = (pre, v) => FIELDS.map(([k, t, ty, rq, ac]) => `<div><label class="f" for="${pre}-${k}">${t}</label><input class="field" id="${pre}-${k}" name="${k}" type="${ty}" maxlength="120" autocomplete="${ac}" ${rq ? 'required' : ''} value="${esc(v[k] || '')}"></div>`).join('');
  function inquiry() {
    if (!S.lines.length) return open('My inquiry', '<p>Your inquiry is empty. Add a table, sink, hood or stove first.</p>');
    session().catch(() => {});
    const r = check(S.lines, S.form.notes), shown = r.ok ? r.lines : S.lines.map((l) => ({ name: CAT[l.code].name, size: '', specs: [], qty: l.qty }));
    open('My inquiry', shown.map((l, i) => `<div class="line"><div><b>${esc(l.name)}</b>${details(l)}</div>
      <span class="qty"><button type="button" data-lq="${i},-1" aria-label="Fewer">−</button><output>${l.qty}</output><button type="button" data-lq="${i},1" aria-label="More">+</button></span><span class="rm"><button class="link" type="button" data-ed="${i}">Edit</button><button class="link" type="button" data-rm="${i}">Remove</button></span></div>`).join('')
      + `<form id="send"><label class="f" for="f-notes">Notes for the whole inquiry (optional)</label><textarea class="field" id="f-notes" name="notes" maxlength="1000" placeholder="Target date, delivery, or anything else">${esc(S.form.notes || '')}</textarea><div id="verdict">${verdict(r)}</div>
      <h2>Your details</h2><div class="two">${fields('f', S.form)}
      <label class="check wide"><input type="checkbox" name="gov" ${S.form.gov ? 'checked' : ''}> This is for a government office or school</label>${privacy()}</div>
      <div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
      <p class="err" role="alert"></p><button class="btn dark" type="submit">Send my inquiry</button></form>`);
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Send any inquiry, from the form or from the chat's summary. -> the server's answer */
  async function submit(p, form) {
    const s = await session(); if (s.readyAt > Date.now()) await wait(s.readyAt - Date.now() + 300);
    const r = await API().submit({ ...p, sessionToken: s.token, consent: { agreed: true, noticeVersion: NOTICE.version }, honeypot: form.website ? form.website.value : '' });
    S.session = null;                    // one session, one inquiry; the next one opens a new session
    return r;
  }
  function done(r, email, person) {
    open(r.emailed ? 'Your quotation is on its way' : 'We got your inquiry', `<p>${r.emailed ? `Quotation <b>${esc(r.quoteNumber)}</b> goes to <b>${esc(email)}</b> now. You can accept it or ask for a change from the email.`
      : `Thank you. Your reference is <b>${esc(r.refNo)}</b>. ${person ? 'Someone from our team will contact you.' : `Our team checks the details, then emails your quotation to <b>${esc(email)}</b>.`}`}</p><p class="muted">Questions? Call 0927 683 6300.</p>`);
  }
  const friendly = (e) => (e && e.message && !/^internal$/i.test(e.message) ? e.message : 'Something went wrong on our side. Your list is saved on this device. Please try again in a moment.');
  async function onSend(form) {
    if (S.sending) return;
    const err = $('.err', form), btn = $('button[type=submit]', form), f = S.form; err.textContent = '';
    if (!/^(\+?63|0)9\d{9}$/.test((f.mobile || '').replace(/[\s().-]/g, ''))) { err.textContent = 'Enter a Philippine mobile number, like 0917 555 0123.'; return; }
    S.sending = true; btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const r = await submit({ lines: S.lines, notes: f.notes || '', government: !!f.gov, contact: { name: f.name || '', mobile: f.mobile || '', email: f.email || '', company: f.company || '' }, city: f.city || '', via: 'form' }, form);
      S.lines = []; S.form.notes = ''; save(); count(); done(r, f.email);
    } catch (e) { err.textContent = friendly(e); btn.disabled = false; btn.textContent = 'Send my inquiry'; }
    S.sending = false;
  }

  // ---------- wiring ----------
  $('#chips').onclick = (e) => { const b = e.target.closest('[data-cat]'); if (b) { S.cat = b.dataset.cat; grid(); } };
  $('#q').oninput = (e) => { S.q = e.target.value; grid(); };
  $('#grid').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) product(b.dataset.p); };
  $('#open-inq').onclick = inquiry;
  dlg.addEventListener('input', (e) => { const t = e.target; if (t.id === 'change') { cur.change = t.value; hint(); } if (t.id === 'note') { cur.note = t.value; hint(); }
    if (t.form && t.form.id === 'send' && t.type !== 'checkbox' && t.name !== 'website') { S.form[t.name] = t.value; save(); if (t.name === 'notes') showVerdict(); } });
  dlg.addEventListener('change', (e) => { if (e.target.id === 'changes') { cur.changes = e.target.checked; hint(); } if (e.target.name === 'gov') { S.form.gov = e.target.checked; save(); showVerdict(); } });
  dlg.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.id === 'send') onSend(e.target); });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) return dlg.close();
    const t = e.target.closest('button'); if (!t || S.sending) return; const d = t.dataset;
    if ('close' in d) return dlg.close();
    if (d.v) { const k = +d.v; cur.own = k === cur.p.v.length; if (!cur.own) cur.i = k; redraw(); }
    if (d.s) { cur.specs[d.s] = cur.p.specs.find((x) => x[0] === d.s)[2][+d.o]; redraw(); }
    if (d.q) { cur.qty = Math.min(99, Math.max(1, cur.qty + +d.q)); redraw(); }
    if (t.id === 'add') {
      if (cur.own && hasSizes(cur.p) && !cur.change.trim()) { $('#change').focus(); return; }
      const l = lineOf(cur), key = (x) => JSON.stringify({ ...x, qty: 0 }), same = S.lines.findIndex((x, k) => k !== cur.at && key(x) === key(l));
      if (cur.at >= 0) S.lines[cur.at] = l;
      if (same >= 0) { S.lines[same].qty = Math.min(99, S.lines[same].qty + l.qty); if (cur.at >= 0) S.lines.splice(cur.at, 1); } else if (cur.at < 0) S.lines.push(l);
      save(); count(); inquiry();
    }
    if (d.ed) edit(+d.ed);
    if (d.lq) { const [i, n] = d.lq.split(',').map(Number); S.lines[i].qty = Math.min(99, Math.max(1, S.lines[i].qty + n)); save(); count(); inquiry(); }
    if (d.rm) { S.lines.splice(+d.rm, 1); save(); count(); inquiry(); }
  });
  window.ShopUI = { $, esc, session, reopen: () => { S.session = null; S.shop = null; }, submit, done, friendly, check, details, privacy, fields, form: S.form, remember: (o) => { Object.assign(S.form, Object.fromEntries(Object.entries(o).filter(([, v]) => v))); save(); }, assistant: () => !!(S.shop && S.shop.assistant) };
  grid();

  // ---------- opening the page: nothing shows until the server says this visitor may see it ----------
  function gate() {
    const el = $('#gate'); el.innerHTML = '<img src="/shop/img/logo.webp" alt="" width="56" height="56"><p>Loading…</p>';
    return session().then(() => { document.body.classList.remove('shut'); }, (e) => {
      const code = String((e && e.code) || 'no-connection').replace(/^functions\//, ''), closed = code === 'permission-denied';
      el.innerHTML = '<img src="/shop/img/logo.webp" alt="" width="56" height="56">' + (closed
        ? '<h1>This page isn\'t open yet</h1><p>You can see our products and ask for a quotation in our catalogue.</p><a class="btn dark" href="/catalogue/">Open the catalogue</a><p class="muted">Barro staff: sign in to the operating system on this browser, then open Sales, Quote requests, Test the shop.</p>'
        : '<h1>We couldn\'t load the shop</h1><p>' + (code === 'resource-exhausted' ? esc(e.message) : 'Please check your connection and try again.') + '</p><button class="btn dark" type="button" id="again">Try again</button><p class="muted">Error code for Barro staff: ' + esc(code) + '</p>');
      const b = $('#again'); if (b) b.onclick = gate;
    });
  }
  window.ShopUI.gate = gate;
  gate();
})();
