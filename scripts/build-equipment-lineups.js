#!/usr/bin/env node
/**
 * build-equipment-lineups.js — writes the "equipment, at a glance" photo cards into business-type guides (owner request 2026-12-06:
 * for each type of food business, the equipment to consider, with a photo of each, what it is, and suggestions).
 *
 *   node scripts/build-equipment-lineups.js            write every guide named in scripts/equipment-lineups.json (reports each file it touched)
 *   node scripts/build-equipment-lineups.js --check    exit 1 and name what is stale (CHECK 9 of scripts/ci-invariants.sh runs this)
 *
 * It owns exactly two regions of a guide, idempotently:
 *   1. <section id="equipment"> between <!-- EQUIPMENT-LINEUP START --> and <!-- EQUIPMENT-LINEUP END -->, placed (the first time) just before
 *      <section id="<before>">: an H2, an intro, one card per item (photo, tag, name, what it does, "Look for", an optional link, the photo credit);
 *   2. its contents entry <li><a href="#equipment">…</a></li>, just before the entry of <before>.
 * The cards reuse the site's existing .pg-cards / .pg-card styles (pages.css), so no CSS is added to the guides' inline budget.
 *
 * Photos: "eq:<key>"     → scripts/equipment-photos.json (site/img/equipment/<key>.webp 600 x 450 and <key>-320.webp)
 *         "guide:<slug>" → that guide's headline photo (scripts/guide-photos-*.json: its 600 w "-thumb" file and its -320 file)
 * Every photo is a credited free-licence stock photo; the intro says once that the photos illustrate the equipment and are not Barro Kitchens work.
 *
 * Run order after a change: node scripts/build-equipment-lineups.js && node scripts/apply-guide-template.js && node scripts/build-guides-hub.js && node scripts/inline-page-css.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const L = require('./guides-lib.js');

const START = '<!-- EQUIPMENT-LINEUP START -->';
const END = '<!-- EQUIPMENT-LINEUP END -->';
// The cards inform (owner ruling 2026-12-06): the tag says how the item is usually sourced, never who sells it. The one quiet
// mention of us is a small "Barro Kitchens makes these" credit line on a made-to-order card that links to our product page.
const TAGS = { make: 'Made to order by a fabricator', catalogue: 'Bought ready-made', around: 'Bought ready-made', supplier: 'Bought ready-made' };
const MAKER = 'Barro Kitchens makes these';
const SELLS = /^\/(products|services|catalogue)\//;
const NOTE = 'The photos are stock photos that show the kind of equipment; they are not Barro Kitchens projects.';
const SIZES = '(min-width:1024px) 340px, (min-width:700px) 45vw, 90vw';

function loadLineups() { return JSON.parse(L.read('scripts/equipment-lineups.json')).guides; }
function loadEqPhotos() { return JSON.parse(L.read('scripts/equipment-photos.json')); }

// one photo, whichever library it comes from: { s600, s320, alt, photographer, source_page }
function photo(ref, eq, guides) {
  const [kind, key] = ref.split(':');
  if (kind === 'eq') {
    const e = eq[key];
    if (!e) throw new L.GuidesError(`equipment photo "${key}" is not in scripts/equipment-photos.json`);
    return { s600: e.src, s320: e.src320, alt: e.alt, photographer: e.photographer, source_page: e.source_page };
  }
  if (kind === 'guide') {
    const p = L.photoOf(key, guides);
    if (!p || p.own || p.render) throw new L.GuidesError(`guide photo "${key}" is not a stock photo in scripts/guide-photos-*.json`);
    return { s600: p.s600, s320: p.s320, alt: p.alt, photographer: p.entry.photographer, source_page: p.entry.source_page };
  }
  throw new L.GuidesError(`unknown photo reference "${ref}"`);
}

function card(item, eq, guides) {
  const ph = photo(item.photo, eq, guides);
  for (const f of [ph.s600, ph.s320]) if (!L.exists(f.slice(1))) throw new L.GuidesError(`${item.name}: ${f} is missing`);
  if (!TAGS[item.tag]) throw new L.GuidesError(`${item.name}: unknown tag "${item.tag}"`);
  const img = L.imgTag({ src: ph.s600, srcset: [[ph.s320, L.dims(ph.s320).w], [ph.s600, L.dims(ph.s600).w]], sizes: SIZES, alt: ph.alt });
  const src = { s: L.sourceName({ source_page: ph.source_page }) };
  const lines = [
    '<div class="pg-card">',
    `  <div class="pg-card-media">${img}</div>`,
    '  <div class="pg-card-body">',
    `    <p class="pg-card-tag">${TAGS[item.tag]}</p>`,
    `    <h3>${L.esc(item.name)}</h3>`,
    `    <p>${L.esc(item.what)}</p>`,
    `    <p><strong>Look for:</strong> ${L.esc(item.look)}</p>`,
  ];
  const h = item.link && item.link.href;
  if (h && !SELLS.test(h)) lines.push(`    <p><a class="link-arrow" href="${L.esc(h)}">${L.esc(item.link.text)}</a></p>`);
  if (h && SELLS.test(h) && item.tag === 'make') lines.push(`    <p><small class="art-credit"><a href="${L.esc(h)}">${MAKER}</a></small></p>`);
  lines.push(`    <p><small class="art-credit">Photo: <a href="${L.esc(ph.source_page)}" rel="noopener nofollow" target="_blank">${L.esc(ph.photographer)}</a> / ${src.s}</small></p>`);
  lines.push('  </div>', '</div>');
  return lines;
}

function section(g, eq, guides) {
  const ind = (n, arr) => arr.map((x) => ' '.repeat(n) + x);
  const out = [
    START,
    '<section id="equipment" aria-labelledby="equipment-h">',
    `  <h2 id="equipment-h">${L.esc(g.title)}</h2>`,
    `  <p>${L.esc(g.intro)} ${NOTE}</p>`,
    '  <div class="pg-cards eq-cards">',
    ...g.items.flatMap((it) => ind(4, card(it, eq, guides))),
    '  </div>',
    '</section>',
    END,
  ];
  return out.map((x, i) => (i === 0 ? x : '        ' + x)).join('\n');
}

function apply(html, slug, g, eq, guides) {
  const block = section(g, eq, guides);
  let out = html;
  const a = out.indexOf(START), b = out.indexOf(END);
  if (a >= 0 && b > a) out = out.slice(0, a) + block + out.slice(b + END.length);
  else {
    const anchor = `<section id="${g.before}"`;
    const i = out.indexOf(anchor);
    if (i < 0) throw new L.GuidesError(`${slug}: no ${anchor} to place the line-up before`);
    out = out.slice(0, i) + block + '\n\n        ' + out.slice(i);
  }
  // the contents entry, just before the entry of the section it precedes
  const li = `<li><a href="#equipment">${L.esc(g.toc)}</a></li>`;
  out = out.replace(/\n\s*<li><a href="#equipment">[^<]*<\/a><\/li>/, '');
  const m = out.match(new RegExp(`(\\n(\\s*))<li><a href="#${g.before}">`));
  if (!m) throw new L.GuidesError(`${slug}: the contents have no entry for #${g.before}`);
  out = out.replace(m[0], `${m[1]}${li}${m[1]}<li><a href="#${g.before}">`);
  return out;
}

function main() {
  const check = process.argv.includes('--check');
  const eq = loadEqPhotos(), guides = L.loadManifests(), lineups = loadLineups();
  const stale = [];
  for (const [slug, g] of Object.entries(lineups)) {
    const rel = L.articleFile(slug);
    const html = L.read(rel);
    const next = apply(html, slug, g, eq, guides);
    if (next !== html) {
      if (check) stale.push(rel);
      else { fs.writeFileSync(path.join(L.ROOT, rel), next); console.log('updated', rel); }
    }
  }
  if (check && stale.length) { console.error('equipment line-ups are stale (run node scripts/build-equipment-lineups.js):\n  ' + stale.join('\n  ')); process.exit(1); }
  if (check) console.log('equipment line-ups: in sync');
}

if (require.main === module) {
  try { main(); } catch (e) { if (e instanceof L.GuidesError) { console.error(e.message); process.exit(1); } throw e; }
}
module.exports = { START, END, TAGS, NOTE, MAKER, SELLS, apply, section, loadLineups, loadEqPhotos };
