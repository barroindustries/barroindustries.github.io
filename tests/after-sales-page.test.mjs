// tests/after-sales-page.test.mjs — the public /after-sales/ page (owner, 2026-12-04: after-sales is the priority).
// Pinned: the owner's rulings — "we reply within 24 hours" (no visit-time promise), "12-month warranty on workmanship",
// KitchenShield™ PMS is an ADD-ON ("can add"), nothing is "free", no hype words; every way to report a problem; the team
// photos; listed in sitemap.xml; and an "After-sales" link in the footer of every public page.
//
// Run with: node --test tests/*.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'after-sales/index.html'), 'utf8');
const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
const text = main.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('/after-sales/', () => {
  it('promises a reply within 24 hours and nothing more about time', () => {
    assert.ok(/reply within 24 hours/.test(text));
    assert.deepEqual([...new Set(text.match(/\b\d+ (?:hours?|days?|minutes?)\b/g))], ['24 hours']);
  });
  it('states the warranty and the KitchenShield add-on exactly as ruled, and never "free" or hype', () => {
    assert.ok(text.includes('A 12-month warranty on workmanship.'));
    assert.ok(text.includes('Full-kitchen projects can add 12 months of preventive maintenance service (PMS) with KitchenShield™.'));
    assert.ok(!/\b(free|includes? 12 months|24 months|lifetime|premium|world-class|best|#1|leading)\b/i.test(text));
  });
  it('offers every way to report a problem: Messenger, both phone lines and email', () => {
    assert.ok(main.includes('https://m.me/barrokitchens?text='));
    assert.ok(main.includes('tel:+639208018475') && main.includes('tel:+639276836300'));
    assert.ok(main.includes('mailto:hello@barroindustries.com'));
  });
  it('shows the team and the fabrication floor, and the images exist', () => {
    for (const f of ['team.webp', 'team-thumb.webp', 'workshop.webp', 'workshop-thumb.webp', 'og-after-sales.webp']) assert.ok(fs.existsSync(path.join(ROOT, 'site/img/team', f)), f);
    assert.ok(main.includes('/site/img/team/team.webp') && main.includes('/site/img/team/workshop.webp'));
    assert.ok(!/our own (shop|factory|plant)/i.test(text), 'never "our own shop" (cutting/bending happen at a partner plant)');
  });
  it('is in the sitemap, and every public page footer links to it', () => {
    assert.ok(fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8').includes('<loc>https://barroindustries.com/after-sales/</loc>'));
    const pages = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', 'private', 'archive', '.git'].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.html')) pages.push(p); } })(ROOT);
    const withFooter = pages.filter((p) => fs.readFileSync(p, 'utf8').includes('<p class="foot-links">'));
    assert.ok(withFooter.length > 100);
    for (const p of withFooter) assert.ok(fs.readFileSync(p, 'utf8').includes('<a href="/faq/">FAQ</a><a href="/after-sales/">After-sales</a>'), path.relative(ROOT, p));
  });
});
