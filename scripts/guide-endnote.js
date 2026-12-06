#!/usr/bin/env node
'use strict';
/* scripts/guide-endnote.js — The Kitchen Guide informs; it does not sell (owner ruling 2026-12-06).
 *
 * Every article ends with ONE small note about Barro Kitchens (<aside class="art-endnote">, just before </article>), and
 * nowhere else in the article text do we promote ourselves: no "How Barro Kitchens can help" section, no links to our
 * product, service, catalogue, project or quote pages in the body. Those links move into the note (so the product and
 * service pages keep their links from the guides). Links to other guides stay where they are: they inform.
 *
 * RUN:   node scripts/guide-endnote.js           rewrite every guide (idempotent)
 *        node scripts/guide-endnote.js --check   exit 1 if a guide breaks the rule (CHECK in scripts/ci-invariants.sh)
 * The equipment cards (scripts/build-equipment-lineups.js) carry their own, equally quiet, wording.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BRIEF = '/sales/clientinformationrequest/';
// a link in the article text that sells rather than informs
const PROMO = /^\/(products|services|catalogue|work|sales|areas-we-serve|after-sales)\//;

// what the note calls each page (short, lower case, as it reads mid-sentence)
const LABEL = {
  '/products/stainless-steel-work-tables/': 'work tables',
  '/products/stainless-steel-sinks/': 'sinks',
  '/products/stainless-steel-dish-tables/': 'dish tables',
  '/products/stainless-steel-racks/': 'racks',
  '/products/stainless-steel-shelving/': 'shelving',
  '/products/stainless-steel-cabinets/': 'cabinets',
  '/products/commercial-gas-stoves/': 'gas stoves',
  '/products/commercial-wok-ranges/': 'wok ranges',
  '/products/commercial-griddles-grillers-and-fryers/': 'griddles, grillers and fryers',
  '/products/stainless-steel-range-hoods/': 'range hoods',
  '/products/rear-pitch-range-hood/': 'rear-pitch hoods',
  '/products/pugon-pandesal-oven/': 'pugon ovens',
  '/products/inasal-charcoal-grill/': 'inasal grills',
  '/products/teppanyaki-grill/': 'teppanyaki grills',
  '/services/commercial-kitchen-fit-out/': 'complete kitchens',
  '/services/exhaust-and-fresh-air-systems/': 'exhaust systems',
  '/services/fresh-air-systems/': 'fresh-air systems',
  '/services/lpg-gas-line-installation/': 'LPG gas lines',
  '/services/kitchen-fire-suppression/': 'fire suppression',
  '/services/stainless-steel-fabrication/': 'custom stainless work',
  '/services/institutional-and-government-supply/': 'school and government kitchens',
  '/services/': 'kitchen services',
};

const START = '<aside class="art-endnote"';
const NOTE_RE = /\s*<aside class="art-endnote"[\s\S]*?<\/aside>/;
const LINEUP_RE = /<!-- EQUIPMENT-LINEUP START -->[\s\S]*?<!-- EQUIPMENT-LINEUP END -->/g;

const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function guideFiles() {
  return fs.readdirSync(path.join(ROOT, 'guides'))
    .map((d) => path.join('guides', d, 'index.html'))
    .filter((f) => fs.existsSync(path.join(ROOT, f)) && fs.readFileSync(path.join(ROOT, f), 'utf8').includes('<article class="art">'));
}

// the article column, minus the generated equipment cards and the note itself
function bounds(html) {
  const a = html.indexOf('<article class="art">');
  const b = html.indexOf('</article>', a);
  return [a, b];
}

const MAX = 4;   // the note names at most four things we make: it stays a footnote, not a sales list

function noteHtml(hrefs) {
  const made = hrefs.filter((h) => LABEL[h]).slice(0, MAX).map((h) => `<a href="${h}">${LABEL[h]}</a>`);
  let p = 'The Kitchen Guide is written by Barro Kitchens, a stainless-steel kitchen fabricator in Metro Manila';
  p += made.length ? ` that makes ${list(made)}.` : '.';
  p += ` Planning a kitchen? <a href="${BRIEF}">Send us a brief</a>.`;
  return `\n      <aside class="art-endnote" aria-label="About The Kitchen Guide">\n        <p>${p}</p>\n      </aside>`;
}

function rewrite(html) {
  let [a, b] = bounds(html);
  if (a < 0 || b < 0) return html;
  let art = html.slice(a, b);
  const hrefs = [];
  const add = (h) => { if (PROMO.test(h) && h !== BRIEF && !hrefs.includes(h)) hrefs.push(h); };

  // 1. the old note, if this runs twice
  const old = art.match(NOTE_RE);
  if (old) { for (const m of old[0].matchAll(/href="([^"]+)"/g)) add(m[1]); art = art.replace(NOTE_RE, ''); }

  // 2. "How Barro Kitchens can help": its links go to the note; a checklist in it stays as plain advice
  const help = art.match(/\s*<section id="help"[\s\S]*?<\/section>/);
  let keep = '';
  if (help) {
    for (const m of help[0].matchAll(/href="([^"]+)"/g)) add(m[1]);
    const ul = help[0].match(/<ul class="art-check">[\s\S]*?<\/ul>/);
    if (ul) keep = `\n      <section id="before-you-buy" aria-labelledby="before-you-buy-h">\n        <h2 id="before-you-buy-h">What to settle before you buy</h2>\n        ${ul[0]}\n      </section>`;
    art = art.replace(help[0], keep);
  }

  // 3. promotional links in the text become plain words (the cards are generated elsewhere)
  const cards = [];
  art = art.replace(LINEUP_RE, (m) => { cards.push(m); return `\u0000${cards.length - 1}\u0000`; });
  art = art.replace(/<a href="([^"]+)"(?: [^>]*)?>([\s\S]*?)<\/a>/g, (m, h, t) => {
    if (!PROMO.test(h)) return m;
    add(h.startsWith('/catalogue/') ? h : h.split('#')[0]);
    return t;
  });
  art = art.replace(/\u0000(\d+)\u0000/g, (m, i) => cards[Number(i)]);

  // the note closes the article's own text: before the copyright line where there is one, else at the very end
  art = art.replace(/\s*$/, '');
  const copy = art.search(/\s*<p class="art-copy">/);
  art = copy >= 0 ? art.slice(0, copy) + noteHtml(hrefs) + art.slice(copy) + '\n    ' : art + noteHtml(hrefs) + '\n    ';
  let out = html.slice(0, a) + art + html.slice(b);

  // 4. the contents list follows the sections
  out = out.replace(/\s*<li><a href="#help">[^<]*<\/a><\/li>/, keep ? '\n          <li><a href="#before-you-buy">Before you buy</a></li>' : '');

  // 5. no sales buttons around the article: the hero keeps only its in-page button, and the big "Tell us about your project"
  //    band before the footer goes (the site header's "Get a quote" and the phone contact bar are the site's, and stay)
  out = out.replace(/(<p class="pg-hero-cta">)<a class="site-btn site-btn-primary" href="\/(?:catalogue|sales)\/[^"]*">[^<]*<\/a>/, '$1');
  out = out.replace(/<p class="pg-hero-cta"><\/p>\s*/, '');
  out = out.replace(HERO_BTN_RE, '$1site-btn-primary$2');
  out = out.replace(CTA_RE, '\n');
  return out;
}

// the hero's remaining in-page button becomes the primary one
const HERO_BTN_RE = /(<p class="pg-hero-cta"><a class="site-btn )site-btn-outline(" href="#)/;
const CTA_RE = /\n<section class="pg-cta" id="get-a-quote"[\s\S]*?<\/section>\n/;

// what --check (and the tests) hold every guide to
function problems(html) {
  const bad = [];
  const [a, b] = bounds(html);
  if (a < 0) return bad;
  const art = html.slice(a, b);
  const notes = art.match(/<aside class="art-endnote"/g) || [];
  if (notes.length !== 1) bad.push(`${notes.length} end notes`);
  if (/<section id="help"/.test(art)) bad.push('a "How Barro Kitchens can help" section');
  const text = art.replace(NOTE_RE, '').replace(LINEUP_RE, '');
  for (const m of text.matchAll(/href="([^"]+)"/g)) if (PROMO.test(m[1])) bad.push(`a link to ${m[1]} outside the end note`);
  const hero = html.match(/<p class="pg-hero-cta">[\s\S]*?<\/p>/);
  if (hero && /href="\/(catalogue|sales)\//.test(hero[0])) bad.push('a sales button in the hero');
  if (CTA_RE.test(html)) bad.push('the "Tell us about your project" band');
  return bad;
}

module.exports = { rewrite, problems, guideFiles, LABEL, PROMO };

if (require.main === module) {
  const check = process.argv[2] === '--check';
  let n = 0, fail = 0;
  for (const f of guideFiles()) {
    const p = path.join(ROOT, f), html = fs.readFileSync(p, 'utf8');
    if (check) { const bad = problems(html); if (bad.length) { fail++; console.error(`${f}: ${bad.join('; ')}`); } continue; }
    const out = rewrite(html);
    if (out !== html) { fs.writeFileSync(p, out); n++; }
  }
  if (check) { if (fail) { console.error(`guide end notes: ${fail} guide(s) break the rule. FIX: node scripts/guide-endnote.js`); process.exit(1); } console.log('guide end notes: every guide informs, with one end note'); }
  else console.log(`guide end notes: ${n} guide(s) rewritten`);
}
