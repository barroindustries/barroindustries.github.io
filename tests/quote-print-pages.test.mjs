// Owner 2026-12-06: "when printing, images won't show" + "minimize the pages … all content must be preserved".
// Pins (1) the print waits for photos before window.print(), (2) a failed File / Submit undoes the builder's FILED state,
// (3) the print CSS: no forced page before Our Standard / the photo annex (Brilliant Steel keeps its own page), and the
// Terms section breaks between its parts while no part splits.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const HTML = readFileSync(new URL('../quote-builder-v2.html', import.meta.url), 'utf8');
const APP = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');

function fnSource(name) {
  const start = HTML.indexOf('function ' + name + '(');
  assert.ok(start > 0, name + ' missing');
  let i = HTML.indexOf('{', start), depth = 0;
  for (; i < HTML.length; i++) { if (HTML[i] === '{') depth++; else if (HTML[i] === '}' && --depth === 0) break; }
  return HTML.slice(start, i + 1);
}

function fakeImg({ complete, w }) {
  const ls = {};
  return { complete, naturalWidth: w, loading: 'lazy', getAttribute: () => 'x.webp',
    addEventListener: (t, f) => { ls[t] = f; }, fire(t) { this.complete = true; this.naturalWidth = t === 'load' ? 800 : 0; ls[t]?.(); },
    decode: () => Promise.resolve() };
}

function sandbox(imgs) {
  const toasts = [];
  const ctx = { document: { querySelectorAll: () => imgs }, showToast: (m, k) => toasts.push([m, k]), Promise, setTimeout, Array };
  vm.createContext(ctx);
  vm.runInContext(fnSource('pendingPrintImages') + '\n' + fnSource('printWhenImagesReady'), ctx);
  return { ctx, toasts };
}

describe('quote print waits for photos (owner 2026-12-06)', () => {
  it('prints at once when every photo has loaded', () => {
    const { ctx, toasts } = sandbox([fakeImg({ complete: true, w: 640 })]);
    let ran = 0; ctx.printWhenImagesReady(() => ran++);
    assert.equal(ran, 1); assert.equal(toasts.length, 0);
  });
  it('waits for a loading photo, shows "Preparing", then prints', async () => {
    const img = fakeImg({ complete: false, w: 0 });
    const { ctx, toasts } = sandbox([img]);
    let ran = 0; ctx.printWhenImagesReady(() => ran++);
    assert.equal(ran, 0, 'printed before the photo loaded');
    assert.match(toasts[0][0], /Preparing 1 photo for the PDF/);
    assert.equal(img.loading, 'eager');
    img.fire('load'); await new Promise(r => setTimeout(r, 10));
    assert.equal(ran, 1);
  });
  it('a photo that fails still prints the quote, and says so', async () => {
    const img = fakeImg({ complete: false, w: 0 });
    const { ctx, toasts } = sandbox([img]);
    let ran = 0; ctx.printWhenImagesReady(() => ran++);
    img.fire('error'); await new Promise(r => setTimeout(r, 10));
    assert.equal(ran, 1); assert.match(toasts.at(-1)[0], /could not load/);
  });
  it('every print path goes through the wait', () => {
    assert.equal((HTML.match(/printWhenImagesReady\(\(\)=>\{/g) || []).length, 3);
    assert.match(fnSource('pendingPrintImages'), /#photoAnnex img/);
  });
});

describe('a failed File / Submit is undone in the builder', () => {
  it('the app tells the builder, and the builder returns to draft', () => {
    assert.match(APP, /postMessage\(\{ type: 'QUOTE_SUBMIT_FAILED', kind: type, message: msg \}, window\.location\.origin\)/);
    const block = HTML.slice(HTML.indexOf("if(d.type==='QUOTE_SUBMIT_FAILED'){"), HTML.indexOf('// Host (president review mode)'));
    assert.match(block, /quoteStatus='draft'; filedAt=''; _isFiling=false;/);
    assert.match(block, /fbtn\.disabled=false/);
    assert.match(block, /try again/);
  });
});

describe('print pages: fewer, nothing left out (owner 2026-12-06)', () => {
  it('Our Standard and the photo annex follow on; only Brilliant Steel keeps the annex on its own page', () => {
    assert.match(HTML, /#standardPage\.has-std\{display:block!important;margin-top:14px;\}/);
    assert.doesNotMatch(HTML, /#standardPage\.has-std\{[^}]*page-break-before:always/);
    assert.match(HTML, /\n#photoAnnex\.has-photos\{margin-top:14px;\}/);
    assert.match(HTML, /body\.co-bs #photoAnnex\.has-photos\{page-break-before:always;\}/);
    assert.equal((HTML.match(/page-break-before:always/g) || []).length, 1, 'a new forced page break crept in');
  });
  it('headings stay with what follows; Terms breaks between parts, each part whole', () => {
    assert.match(HTML, /#standardPage \.std-hdr,\.photo-annex-hdr\{page-break-after:avoid;break-after:avoid;\}/);
    assert.match(HTML, /body:not\(\.co-bs\) #termsSection\{page-break-inside:auto;break-inside:auto;\}/);
    assert.match(HTML, /body:not\(\.co-bs\) \.sec-title\{page-break-after:avoid;break-after:avoid;\}/);
    assert.match(HTML, /body:not\(\.co-bs\) \.terms-block\{page-break-inside:avoid;break-inside:avoid;\}/);
    assert.match(HTML, /\.section\{[^}]*page-break-inside:avoid;break-inside:avoid;\}/, 'every other section still never splits');
  });
});
