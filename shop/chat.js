// shop/chat.js — the chat panel. The assistant lives on the server (functions/shop-chat.js); this only shows the conversation.
// With the assistant switched off, the same panel is a plain message form to the team.
// When the assistant has an inquiry ready, a summary with a Send button appears here, and only the visitor's own press sends it.
(function () {
  'use strict';
  const { $, esc, session, submit, friendly, check, details, privacy, fields, assistant } = window.ShopUI;
  const HELLO = 'Good day po! 😊 Ano po ang kailangan nyo for your kitchen?', PHONE = 'Pwede po kayong tumawag sa 0927 683 6300, or press My inquiry to send us your list.';
  const log = $('#log'); let busy = false, token = null;
  const add = (el) => { log.append(el); log.scrollTop = log.scrollHeight; return el; };
  const say = (t, c) => { const p = document.createElement('p'); p.className = c || ''; p.textContent = t; return add(p); };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  function openChat() { $('#chat').hidden = false; $('#chat-open').hidden = true; if (log.children.length) return;
    const dots = say('…');
    session().then((s) => { token = token || s.token; dots.remove(); if (assistant()) { mode(true); say(HELLO); $('#msg').focus(); } else leaveMessage(); }, () => { dots.textContent = 'Sorry po, hindi kami maka-connect ngayon. ' + PHONE; });
  }
  function mode(on) { $('#chat-form').hidden = !on; $('.logohint').hidden = !on; $('#chat header b').textContent = on ? 'Barro Kitchens assistant' : 'Message our team'; $('#chat header small').textContent = on ? 'Automated. Ask for a person anytime.' : 'A person reads this and replies.'; }
  function leaveMessage() { mode(false); say('Good day po! 😊 Leave your message here, and our team will get back to you.'); showDraft({ kind: 'person' }); const t = $('.ask textarea', log); if (t) t.focus(); }


  function showDraft(d) {
    const old = $('.ask', log); if (old) old.remove();
    const r = d.kind === 'inquiry' ? check(d.lines, d.notes) : null, f = document.createElement('form'); f.className = 'ask';
    f.innerHTML = `<b>${d.kind === 'person' ? 'Your message to our team' : 'Your inquiry'}</b>${r && r.ok ? r.lines.map((l) => `<div class="line"><div><b>${l.qty} × ${esc(l.name)}</b>${details(l)}</div></div>`).join('') : ''}${d.message || d.notes ? `<p class="muted">${esc(d.message || d.notes)}</p>` : ''}${d.kind === 'person' && !d.message ? '<label class="f" for="c-message">What do you need?</label><textarea class="field" id="c-message" name="message" maxlength="1000" required></textarea>' : ''}
      <div class="two">${fields('c', { ...window.ShopUI.form, ...Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v === 'string' && v)) })}${privacy()}</div><div class="hp" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div><p class="err" role="alert"></p><button class="btn dark" type="submit">Send</button>`;
    f.onsubmit = async (e) => {
      e.preventDefault(); const b = $('button', f), v = (k) => f.elements[k].value.trim(); if (b.disabled) return; b.disabled = true; b.textContent = 'Sending…'; $('.err', f).textContent = '';
      try {
        const mail = v('email'), x = await submit({ kind: d.kind, lines: d.lines, notes: d.notes, message: d.message || (f.elements.message ? v('message') : ''), government: d.government === true, contact: { name: v('name'), mobile: v('mobile'), email: v('email'), company: v('company') }, city: v('city'), via: assistant() ? 'assistant' : 'form', chatToken: token }, f);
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
  $('#chat-form').onsubmit = (e) => { e.preventDefault(); const m = $('#msg'), t = m.value; if (busy) return; m.value = ''; ask(t); };
})();
