// shop/chat.js — the chat panel. The assistant lives on the server (functions/shop-chat.js); this only shows the conversation.
// With the assistant switched off, the same panel asks a fixed set of questions one at a time (shop/ask.js), says that it is automatic, and passes the message to the team.
// When there is something to send, a summary with a Send button appears here, and only the visitor's own press sends it.
(function () {
  'use strict';
  const { $, esc, session, submit, friendly, check, details, privacy, fields, assistant } = window.ShopUI;
  const HELLO = 'Good day po! 😊 Ano po ang kailangan nyo for your kitchen?', PHONE = 'Pwede po kayong tumawag sa 0927 683 6300, or press My inquiry to send us your list.';
  const $$ = (q, r) => [...r.querySelectorAll(q)], log = $('#log'); let busy = false, token = null;
  const add = (el) => { log.append(el); log.scrollTop = log.scrollHeight; return el; };
  const say = (t, c) => { const p = document.createElement('p'); p.className = c || ''; p.textContent = t; return add(p); };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  function openChat() { $('#chat').hidden = false; $('#chat-open').hidden = true; if (log.children.length) return;
    const dots = say('…');
    session().then((s) => { token = token || s.token; dots.remove(); if (assistant()) { mode(true); say(HELLO); } else { mode(false); guide = window.ShopAsk.start(window.ShopUI.form); tell(guide.hello()); } $('#msg').focus(); }, () => { dots.textContent = 'Sorry po, hindi kami maka-connect ngayon. ' + PHONE; });
  }
  function mode(on) { $('.logohint').textContent = on ? 'We keep this chat so our team can help you.' : 'Nothing is sent until you press Send.'; $('#chat header b').textContent = on ? 'Barro Kitchens assistant' : 'Ask Barro Kitchens'; $('#chat header small').textContent = on ? 'Automated. Ask for a person anytime.' : 'Automatic chat. Our team reads your message and replies.'; }

  // ---------- no assistant: the questions of shop/ask.js, one at a time ----------
  const HINT = { need: ['Type your message', 'text', 'off'], name: ['Your name', 'text', 'name'], mobile: ['0917 555 0123', 'tel', 'tel'], email: ['name@email.com', 'email', 'email'], city: ['City of the project', 'text', 'address-level2'], ready: ['Type here to add more', 'text', 'off'] };
  let guide = null;
  async function tell(r) {
    busy = true; $$('.quick, .ask', log).forEach((x) => x.remove());
    for (const line of r.say) { const dots = say('…'); await pause(450); dots.textContent = line; log.scrollTop = log.scrollHeight; }
    if (r.known) say(known());
    if (r.chips.length) { const q = document.createElement('div'); q.className = 'quick'; q.innerHTML = r.chips.map((c) => `<button type="button">${esc(c)}</button>`).join(''); q.onclick = (e) => { const b = e.target.closest('button'); if (b && !busy) heard(b.textContent); }; add(q); }
    if (r.card) summary();
    const [hint, kind, fill] = HINT[guide.step] || HINT.need, m = $('#msg'); m.placeholder = hint; m.inputMode = kind; m.autocomplete = fill;
    busy = false;
  }
  const known = () => { const d = guide.draft(); return [d.name, d.mobile, d.email, d.city].join('\n'); };
  function heard(text) { if (busy || !text.trim()) return; say(text, 'me'); const r = guide.hear(text); keep(); tell(r); $('#msg').focus(); }
  function keep() { const d = guide.draft(); window.ShopUI.remember({ name: d.name, mobile: d.mobile, email: d.email, city: d.city }); }
  function summary() {
    const d = guide.draft(), f = document.createElement('form'), one = (k, t) => `<div class="sum"><span><small>${t}</small>${esc(d[k])}</span><button class="link" type="button" data-k="${k}">Change</button></div>`; f.className = 'ask';
    f.innerHTML = `<div class="sum"><span><small>Message</small>${esc(d.message)}</span></div>${one('name', 'Name')}${one('mobile', 'Mobile')}${one('email', 'Email')}${one('city', 'City')}${privacy()}<div class="hp" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div><p class="err" role="alert"></p><button class="btn dark" type="submit">Send</button>`;
    f.onclick = (e) => { const b = e.target.closest('[data-k]'); if (b && !busy) tell(guide.change(b.dataset.k)); };
    f.onsubmit = async (e) => {
      e.preventDefault(); const b = $('button[type=submit]', f); if (busy) return; busy = true; b.disabled = true; b.textContent = 'Sending…'; $('.err', f).textContent = '';
      try {
        const x = await submit({ kind: 'person', lines: [], notes: '', message: d.message, government: false, contact: { name: d.name, mobile: d.mobile, email: d.email, company: '' }, city: d.city, via: 'form', chatToken: token }, f);
        $('.logohint').hidden = true; await tell(guide.sent(x.refNo));
      } catch (err) { $('.err', f).textContent = friendly(err); b.disabled = false; b.textContent = 'Send'; busy = false; }
    };
    add(f);
  }

  function showDraft(d) {
    const old = $('.ask', log); if (old) old.remove();
    const r = d.kind === 'inquiry' ? check(d.lines, d.notes) : null, f = document.createElement('form'); f.className = 'ask';
    f.innerHTML = `<b>${d.kind === 'person' ? 'Your message to our team' : 'Your inquiry'}</b>${r && r.ok ? r.lines.map((l) => `<div class="line"><div><b>${l.qty} × ${esc(l.name)}</b>${details(l)}</div></div>`).join('') : ''}${d.message || d.notes ? `<p class="muted">${esc(d.message || d.notes)}</p>` : ''}
      <div class="two">${fields('c', { ...window.ShopUI.form, ...Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v === 'string' && v)) })}${privacy()}</div><div class="hp" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div><p class="err" role="alert"></p><button class="btn dark" type="submit">Send</button>`;
    f.onsubmit = async (e) => {
      e.preventDefault(); const b = $('button', f), v = (k) => f.elements[k].value.trim(); if (b.disabled) return; b.disabled = true; b.textContent = 'Sending…'; $('.err', f).textContent = '';
      try {
        const mail = v('email'), x = await submit({ kind: d.kind, lines: d.lines, notes: d.notes, message: d.message || '', government: d.government === true, contact: { name: v('name'), mobile: v('mobile'), email: v('email'), company: v('company') }, city: v('city'), via: 'assistant', chatToken: token }, f);
        f.remove();
        say(x.emailed ? `Sent na po! Quotation ${x.quoteNumber} goes to ${mail} now.` : `Sent na po! Your reference is ${x.refNo}. Our team will ${d.kind === 'person' ? 'contact you' : 'check it and email your quotation'}.`);
      } catch (err) { $('.err', f).textContent = friendly(err); b.disabled = false; b.textContent = 'Send'; }
    };
    add(f);
  }
  async function ask(text) {
    if (busy || !text.trim()) return; busy = true; say(text, 'me'); const dots = say('…');
    try {
      const s = await session(); token = token || s.token;
      const r = await window.ShopBackend.chat({ sessionToken: token, text }); dots.remove();
      if (r.off) say('Hindi po available ang assistant ngayon. ' + PHONE);
      for (let i = 0; i < r.parts.length; i++) { if (i) await pause(700); say(r.parts[i]); }
      if (r.draft) showDraft(r.draft);
    } catch (e) { dots.textContent = 'Sorry po, hindi ako makasagot ngayon. ' + PHONE; }
    busy = false;
  }
  $('#chat-open').onclick = openChat;
  $('#chat-close').onclick = () => { $('#chat').hidden = true; $('#chat-open').hidden = false; $('#chat-open').focus(); };
  $('#chat-form').onsubmit = (e) => { e.preventDefault(); const m = $('#msg'), t = m.value; if (busy || !t.trim()) return; m.value = ''; if (guide) heard(t); else ask(t); };
})();
