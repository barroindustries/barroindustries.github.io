// functions/shop-notice.js — the privacy notice shown on the website shop: the quote request page's notice (qr-def.js) plus the lines the
// owner approved for the shop on 2026-12-31. It is kept apart so the live quote request page, its notice version and its functions don't
// change when the shop goes online. (shop/notice.js is a byte-identical copy for the page; tests/shop.test.mjs fails when they differ.)
// VERSION: raise it on ANY wording change here or in qr-def.js. The page sends it, and the server refuses an older one.
(function (root, factory) {
  if (typeof module === 'object' && module && module.exports) module.exports = factory(require('./qr-def').PRIVACY_NOTICE);
  else if (root && root.QR_DEF) root.SHOP_NOTICE = factory(root.QR_DEF.PRIVACY_NOTICE);
})(typeof window !== 'undefined' ? window : null, function (base) {
  'use strict';
  var ADD = {
    'What we collect on this page': ' If you chat with our assistant, we also keep the messages in that chat.',
    'Who we share it with': ' We also share it with Microsoft, whose Microsoft 365 service sends our email, and Anthropic, whose Claude service answers the website chat.',
    'How long we keep it': ' Website chats are deleted after about 90 days. A chat that becomes an inquiry is kept with that inquiry.',
  };
  var sections = [];
  base.sections.forEach(function (s) {
    sections.push({ heading: s.heading, body: s.body + (ADD[s.heading] || '') });
    if (s.heading === 'Why') sections.push({ heading: 'How your quotation is made', body: 'Quotations for standard items are prepared automatically. You can ask for a person at any time.' });
  });
  return { version: '2026-12-31.shop.1', base: base.version, consentLine: base.consentLine, sections: sections };
});
