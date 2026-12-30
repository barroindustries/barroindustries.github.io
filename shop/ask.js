// shop/ask.js — "Ask us" while the assistant is off: a fixed set of questions, asked one at a time like a chat. No AI and no person writes these lines,
// and the panel says so. It only collects the message and the contact details; shop/chat.js shows the summary, and the visitor's own press sends it.
// Pure logic, no page: tests/shop-ask.test.mjs runs it as it is.
(function (root, factory) {
  const api = factory(); if (typeof module === 'object' && module && module.exports) module.exports = api; else root.ShopAsk = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PHONE = '0927 683 6300', KEYS = ['name', 'mobile', 'email', 'city'];
  const english = (t) => /\b(the|is|how|much|can|you|your|what|where|for|need|do|does|are|want|looking|hello|hi|with|and|have)\b/i.test(t) && !/\b(po|ang|yung|ng|sa|ba|kayo|nyo|namin|magkano|lang|may|kailangan|gusto|saan|paano|pwede)\b/i.test(t);
  const mobileOk = (t) => /^(\+?63|0)9\d{9}$/.test(t.replace(/[\s().-]/g, ''));
  const emailOk = (t) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t);
  // [Taglish, English]
  const L = {
    hello: ['Good day po! 😊 Ano po ang kailangan nyo for your kitchen?', 'Good day! 😊 What do you need for your kitchen?'],
    what: ['Ano po ang kailangan nyo?', 'What do you need?'],
    name: ['Noted po. Ano po ang name nyo?', 'Noted. What is your name?'],
    mobile: ['Thank you po. Ano po ang mobile number nyo?', 'Thank you. What is your mobile number?'],
    email: ['Saang email po namin pwede i-send ang sagot?', 'Which email can we reply to?'],
    city: ['Last na po, saang city po ang project?', 'Last one, which city is the project in?'],
    badMobile: ['Parang kulang po yung number. Pwede po paulit? Example: 0917 555 0123', 'That number looks incomplete. Could you type it again? Example: 0917 555 0123'],
    badEmail: ['Pa-check po ng email, parang may kulang. Example: name@email.com', 'Please check the email, something is missing. Example: name@email.com'],
    badShort: ['Pakibuo po, medyo maikli.', 'Please type it in full.'],
    added: ['Sige po, isasama ko yan sa message nyo.', 'Okay, I will add that to your message.'],
    same: ['Noted po. Same details pa rin po ba?', 'Noted. Are these details still right?'],
    ready: ['Ito po ang ipapadala natin. Paki-check, then press Send.', 'This is what we will send. Please check it, then press Send.'],
    after: ['Para po may idagdag, tumawag po sa ' + PHONE + ' at sabihin ang reference nyo.', 'To add something, please call ' + PHONE + ' and give your reference.'],
  };
  // Answers the shop may always give: no price, no address, no promise of a date.
  const FAQ = [
    { chip: 'How much?', re: /\b(magkano|mag ?kano|hm|how much|price|presyo|pricing|cost)\b/i, say: ['Nasa quotation po yung price, depende po sa size at specs.', 'The price is in the quotation. It depends on the size and specs.'] },
    { chip: 'Where are you?', re: /\b(saan (po )?(kayo|ang|yung|location|shop|store|office)|location|address|showroom|where are you|where is your)\b/i, say: ['Metro Manila po kami, wala po kaming showroom.', 'We are in Metro Manila. We have no showroom.'] },
    { chip: 'How long does it take?', re: /\b(gaano (po )?katagal|ilang (araw|days)|lead ?time|how long|on ?hand|ready stock|in stock|stocks?)\b/i, say: ['Made to order po lahat, usually 14 to 28 days, depende sa items.', 'Everything is made to order, usually 14 to 28 days, depending on the items.'] },
    { chip: 'Talk to a person', re: /\b(makausap|tao po|real person|a person|human|agent|sales ?rep)\b/i, say: ['Tao po ang magbabasa ng message nyo at sasagot. Pwede rin po tumawag sa ' + PHONE + '.', 'A person reads your message and replies. You can also call ' + PHONE + '.'] },
  ];
  const FILLER = /^(po|opo|ba|ang|yung|ng|sa|at|na|naman|lang|din|rin|kayo|nyo|niyo|kami|ito|to|this|that|the|a|an|is|it|are|do|does|you|your|of|for|and|can|i|me|we|will|would|to|have|what|how|much|long|take|get|hi|hello|good|day|exact|full)$/i;
  /** Is there anything of the visitor's own beside the question the shop just answered? "Magkano po" has nothing, "Magkano po 3 burner stove" has. */
  const more = (text, faq) => !faq || text.replace(new RegExp(faq.re.source, 'gi'), ' ').split(/[^\p{L}\d]+/u).some((x) => x && !FILLER.test(x));
  const GREETING = /^(hi+|hello+|hey+|good (day|morning|afternoon|evening|noon)|magandang \w+( \w+)?)[\s!.,po]*$/i;

  /** saved: contact details already typed on this device. -> a chat; every call returns { say: [lines], chips, card } for the page to show. */
  function start(saved) {
    const s = { step: 'need', message: [], en: false, d: {} };
    KEYS.forEach((k) => { const v = String((saved && saved[k]) || '').trim(); if (valid(k, v)) s.d[k] = v; });
    const t = (k) => L[k][s.en ? 1 : 0], out = (say, more) => ({ say, chips: [], card: false, ...more });
    /** The same question a second time, without its opening words. */
    const again = (k) => t(k).replace(/^(Noted|Thank you|Last)[^.,]*[.,] /, '').replace(/^./, (c) => c.toUpperCase());
    const missing = () => KEYS.find((k) => !s.d[k]);
    function next(first) {
      const k = missing(); if (k) { s.step = k; return out([...first, t(k)]); }
      s.step = 'ready'; return out([...first, t('ready')], { card: true });
    }
    /** What was typed, or a chip that was pressed. */
    function hear(raw) {
      const text = String(raw || '').trim().slice(0, 1000); if (!text) return out([]);
      const faq = FAQ.find((f) => f.chip === text || f.re.test(text)), words = text.split(/\s+/).length, chip = !!faq && faq.chip === text;
      if (s.step === 'need' && !chip) s.en = english(text);
      const answer = faq ? [faq.say[s.en ? 1 : 0]] : [];
      if (s.step === 'sent') return out([...answer, t('after')]);
      if (s.step === 'need') {
        if (chip || GREETING.test(text) || !more(text, faq)) return out([...answer, t('what')], { chips: chip ? [] : chips() });
        if (text.length < 2) return out([t('what')], { chips: chips() });
        s.message.push(text);
        if (KEYS.every((k) => s.d[k])) { s.step = 'same'; return out([...answer, t('same')], { chips: ['Yes', 'Change them'], known: true }); }
        return next(answer);
      }
      if (s.step === 'same') {
        if (/^(yes|yes po|oo|opo|oo po|same|same po|yep|ok|okay|sige)\b/i.test(text)) return next([]);
        if (/^(change them|no|hindi|change|palitan|iba)\b/i.test(text)) { s.d = {}; return next([]); }
        const own = more(text, faq); if (own) s.message.push(text); return out([...answer, ...(own ? [t('added')] : []), t('same').replace('Noted po. ', '').replace('Noted. ', '')], { chips: ['Yes', 'Change them'] });
      }
      if (s.step === 'ready') { const own = more(text, faq); if (own) s.message.push(text); return out([...answer, ...(own ? [t('added')] : []), t('ready')], { card: true }); }
      const k = s.step, v = tidy(k, text);
      if (valid(k, v)) { s.d[k] = v; return next([]); }
      // A question or more about the item, typed in the middle: keep it with the message, then ask the same thing again.
      if (faq || /\?$/.test(text) || words > 6) { const own = more(text, faq); if (own) s.message.push(text); return out([...answer, ...(own ? [t('added')] : []), again(k)]); }
      return out([t(k === 'mobile' ? 'badMobile' : k === 'email' ? 'badEmail' : 'badShort')]);
    }
    const chips = () => FAQ.map((f) => f.chip);
    return {
      hello: () => out([L.hello[0]], { chips: chips() }), hear,
      change: (k) => { delete s.d[k]; s.step = k; return out([again(k)]); },
      sent: (ref) => { s.step = 'sent'; return out([s.en ? `Sent! Your reference is ${ref}.` : `Sent na po! Your reference is ${ref}.`, s.en ? 'Our team will call, text or email you, Monday to Saturday, 7 AM to 5 PM.' : 'Tatawag, magte-text or mag-e-email po ang team namin, Monday to Saturday, 7 AM to 5 PM.']); },
      get step() { return s.step; }, get english() { return s.en; },
      draft: () => ({ message: s.message.join('\n').slice(0, 1000), ...s.d }),
    };
  }
  /** The detail itself, out of the way people say it: "ako po si Ana" -> Ana, "sa Imus po" -> Imus. */
  function tidy(k, text) {
    if (k === 'mobile') { const m = text.match(/(\+?63|0)[\s().-]*9(?:[\s().-]*\d){9}(?!\d)/); return m ? m[0].trim() : text; }
    if (k === 'email') { const m = text.match(/[^\s@<>,;:]+@[^\s@<>,;:]+\.[^\s@<>,;:]{2,}/); return m ? m[0].replace(/[.]+$/, '') : text; }
    const v = text.replace(/[\s.,!]+$/, '').replace(/\s+po$/i, '').replace(k === 'name' ? /^((ako|this|my name|name ko|ang name ko|i|i'm|i’m)\s+)?(po\s+)?(is|am|ay|si)\s+(?=\S)/i : /^(sa|in|dito sa|here in|city of the project is)\s+(po\s+)?(?=\S)/i, '');
    return k === 'name' ? v.replace(/^(i'm|i’m)\s+/i, '') : v;
  }
  function valid(k, v) {
    if (!v || v.length > 120) return false;
    if (k === 'mobile') return mobileOk(v);
    if (k === 'email') return emailOk(v);
    if (/[?@]|\d{4}/.test(v) || v.split(/\s+/).length > 6) return false;
    return v.replace(/[^\p{L}]/gu, '').length >= 2 && !FAQ.some((f) => f.re.test(v));
  }
  return { start, FAQ, KEYS, valid };
});
