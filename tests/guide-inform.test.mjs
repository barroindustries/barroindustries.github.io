// The Kitchen Guide informs; it does not sell (owner ruling 2026-12-06: "we don't want to be promoting ourselves here, we just
// want to inform", with "a subtle small promotion at every end of the article"). Pins, for every guide:
//   - one small end note about Barro Kitchens (<aside class="art-endnote">, scripts/guide-endnote.js), at most four things we make
//     and one link to the project brief; no "How Barro Kitchens can help" section;
//   - no link to our product, service, catalogue, project or quote pages in the article text (only in the note and, as one quiet
//     "Barro Kitchens makes these" line, on a made-to-order equipment card);
//   - no first-person company voice (we / our / us) and no "Barro" in the article text, the quick answer or the FAQ answers;
//   - the equipment cards' tags say how an item is sourced, never who sells it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const E = require(path.join(ROOT, 'scripts/guide-endnote.js'));
const B = require(path.join(ROOT, 'scripts/build-equipment-lineups.js'));
const GUIDES = E.guideFiles();
const ANSWERS = JSON.parse(read('scripts/guide-answers.json'));
const ANS = ANSWERS.answers || ANSWERS;
const SELF = /\b(we|We|our|Our|ours|Ours|us)\b|\bBarro\b/;
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

// the article text a reader takes as the guide's own words
function articleText(html) {
  const a = html.indexOf('<article class="art">'), b = html.indexOf('</article>', a);
  return html.slice(a, b)
    .replace(/<!-- EQUIPMENT-LINEUP START -->[\s\S]*?<!-- EQUIPMENT-LINEUP END -->/g, '')
    .replace(/<aside class="art-endnote"[\s\S]*?<\/aside>/g, '')
    .replace(/<small class="art-credit">[\s\S]*?<\/small>/g, '')
    .replace(/<p class="art-byline">[\s\S]*?<\/p>/g, '')
    .replace(/<div class="art-meta">[\s\S]*?<\/div>/g, '')
    .replace(/<p class="art-copy">[\s\S]*?<\/p>/g, '')
    .replace(/<figcaption>[\s\S]*?<\/figcaption>/g, '');
}

describe('the Kitchen Guide informs: one quiet end note, no selling in the text', () => {
  it('covers every guide (more than 140 articles)', () => assert.ok(GUIDES.length > 140, `${GUIDES.length} guides`));

  for (const f of GUIDES) {
    const slug = f.split('/')[1];
    it(`${slug}: one end note, no help section, no selling link or first-person company voice in the text`, () => {
      const html = read(f);
      assert.deepEqual(E.problems(html), [], 'run node scripts/guide-endnote.js');
      assert.equal(E.rewrite(html), html, 'stale: run node scripts/guide-endnote.js');
      const note = html.match(/<aside class="art-endnote"[\s\S]*?<\/aside>/)[0];
      assert.ok(note.includes('The Kitchen Guide is written by Barro Kitchens'), 'the note names who writes the guide');
      assert.ok(note.includes('href="/sales/clientinformationrequest/"'), 'one way to get in touch');
      assert.ok((note.match(/href="\/(products|services)\//g) || []).length <= 4, 'at most four things we make');
      assert.ok(html.indexOf(note) > html.indexOf('<section id="faq"') || !html.includes('<section id="faq"'), 'the note comes last, after the FAQ');
      if (slug === 'editorial-standards') return;   // the publisher's disclosure page: it says who we are and how we work, in our own voice
      const t = text(articleText(html));
      const m = t.match(new RegExp(`[^.?!]*(${SELF.source})[^.?!]*[.?!]?`));
      assert.ok(!m, `promotes us: "${m && m[0].trim()}"`);
      assert.ok(!/warranty|KitchenShield|PhilGEPS|project brief/i.test(t), 'a sales claim in the text');
    });
  }

  it('says nothing about us in the quick answers or the FAQ answers (page and JSON-LD)', () => {
    for (const [slug, a] of Object.entries(ANS)) if (a && a.answer) assert.ok(!SELF.test(a.question + ' ' + a.answer), `${slug}: quick answer`);
    for (const f of GUIDES) {
      const html = read(f);
      const ld = html.match(/"FAQPage"[\s\S]*?<\/script>/);
      if (ld) for (const m of ld[0].matchAll(/"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) assert.ok(!SELF.test(m[1]), `${f}: FAQ JSON-LD "${m[1].slice(0, 80)}"`);
    }
  });

  it('tags the equipment cards by how an item is sourced, with one quiet "Barro Kitchens makes these" line on made-to-order cards only', () => {
    for (const t of Object.values(B.TAGS)) assert.ok(!SELF.test(t), t);
    assert.equal(B.MAKER, 'Barro Kitchens makes these');
    const LINEUPS = B.loadLineups();
    for (const [slug, g] of Object.entries(LINEUPS)) {
      assert.ok(!SELF.test(g.intro), `${slug}: intro`);
      for (const it of g.items) for (const k of ['name', 'what', 'look']) assert.ok(!SELF.test(it[k]), `${slug}: ${it.name} ${k}`);
      const html = read(`guides/${slug}/index.html`);
      const block = html.match(/<!-- EQUIPMENT-LINEUP START -->[\s\S]*?<!-- EQUIPMENT-LINEUP END -->/)[0];
      for (const card of block.split('<div class="pg-card">').slice(1)) {
        const made = card.includes(`<p class="pg-card-tag">${B.TAGS.make}</p>`);
        if (card.includes(B.MAKER)) assert.ok(made, `${slug}: the maker line on a card that is not made to order`);
        assert.ok(!/class="link-arrow" href="\/(products|services|catalogue)\//.test(card), `${slug}: a selling link on a card`);
      }
    }
  });
});
