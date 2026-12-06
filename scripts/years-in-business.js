#!/usr/bin/env node
'use strict';
/* scripts/years-in-business.js — keeps "N years in business" true on every public page (owner, 2026-12-06).
 *
 * The figure goes up by one each year on the company's anniversary (Philippine time). The site only ever shows the
 * number of years: never the anniversary itself (owner ruling), so the day lives here and in the yearly workflow only
 * (neither is published: scripts/ and .github/ are on the DENY list of scripts/build-public-site.js).
 *
 * RUN:   node scripts/years-in-business.js           rewrite every public page (and the company-profile source) to today's figure
 *        node scripts/years-in-business.js --check   exit 1 and list the files that show another figure (CHECK in scripts/ci-invariants.sh)
 *        node scripts/years-in-business.js --print   print today's figure
 * WHO RUNS IT: .github/workflows/years-in-business.yml, at 00:05 Manila time on the anniversary; it commits through the version
 *        hook and redeploys the site. Run it by hand only to catch up after a failed run.
 * The tests import years() so their pins move with the figure.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const START = { y: 2003, m: 1, d: 8 };   // the anniversary: the count rises at 00:00 Manila time on this month and day

// today's date in Manila, as numbers
function manilaDate(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(now).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day };
}

function years(now = new Date()) {
  const t = manilaDate(now);
  const before = t.m < START.m || (t.m === START.m && t.d < START.d);
  return t.y - START.y - (before ? 1 : 0);
}

// every way the site states the figure (each is pinned by a test); group 2 is the number
const PATTERNS = [
  /(\b)(\d{1,3})( years in business)/g,
  /(in business for )(\d{1,3})( years)/g,
  /(<span class="hero-years-num">)(\d{1,3})(<\/span>)/g,
  /(<span class="about-years-num">)(\d{1,3})(<\/span>)/g,
  /(<span class="proof-num">)(\d{1,3})(<\/span> years)/g,
  /(<b>)(\d{1,3})( years<\/b> in business)/g,
];

// the published files (the deploy's own rule) plus the PDF sources, text only
function files() {
  const { isDenied } = require('./build-public-site.js');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }).toString().split('\0').filter(Boolean);
  const pub = tracked.filter((f) => /\.(html|js|json|xml|txt)$/.test(f) && (!isDenied(f) || f.startsWith('scripts/downloads/')));
  return pub.filter((f) => fs.existsSync(path.join(ROOT, f)));
}

function rewrite(text, n) {
  let out = text;
  for (const re of PATTERNS) out = out.replace(re, (m, a, num, b) => `${a}${n}${b}`);
  return out;
}

function stale(n = years()) {
  const bad = [];
  for (const f of files()) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    if (rewrite(t, n) !== t) bad.push(f);
  }
  return bad;
}

module.exports = { years, rewrite, stale, PATTERNS };

if (require.main === module) {
  const n = years();
  const arg = process.argv[2];
  if (arg === '--print') { console.log(n); process.exit(0); }
  if (arg === '--check') {
    const bad = stale(n);
    if (bad.length) { console.error(`years in business: ${bad.length} file(s) do not say ${n} years\n  ${bad.join('\n  ')}\n  FIX: node scripts/years-in-business.js`); process.exit(1); }
    console.log(`years in business: every page says ${n}`);
    process.exit(0);
  }
  let changed = 0;
  for (const f of stale(n)) { const p = path.join(ROOT, f); fs.writeFileSync(p, rewrite(fs.readFileSync(p, 'utf8'), n)); console.log('updated', f); changed++; }
  console.log(`years in business: ${n} (${changed} file(s) updated)`);
}
