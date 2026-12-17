// tests/kc-builder-port.test.mjs — the Barro Kitchens configurators in the LIVE quote builder, the page side (packet A of specs/BK-LIVE-INTEGRATION-SPEC-2026-11-19.md).
//
// quote-builder-v2.html carries the D7 prototype's edits (marked D7:E<n> / D7:R4) and the live-only edits (marked KC:L<n>) behind ONE gate:
//     d7On() = the layer is loaded and complete (D7.live) && the quote's engine stamp is 'kc1' && not Brilliant Steel && not a quotation "as issued".
// With the stamp 'legacy' (the office switch off, qb/ missing or broken, Brilliant Steel, every quote, draft and template made before the switch) the page runs the code that ran before.
//
//   1. STATIC     the file itself: the shim before every other statement, the four conditions of d7On(), the engine stamp in the four places the spec names, the storage keys still bkqb_*, no D7.post(), every
//                 window.parent.postMessage and both window.parent===window guards kept, the products-database.json fallback kept, every direct D7.pricing call behind d7On() &&, the Workforce Copy rules
//                 still addressing columns 5 and 6 and the KC table still seven columns, the second loader (and that the first one, pinned by tests/lazy-script-versioning.test.mjs, is untouched), the tutorial
//                 (TUTORIAL_VERSION 51: Q70 took 50 first) and every TOUR_STEPS target, and the two words no document of ours may carry.
//   2. BEHAVIOUR the real inline script in a node:vm context against a small DOM stub: the engine stamp across every state-load path, the blank-quote adoption, the Brilliant Steel guard, the sections of a
//                 KC line, the header and the PDF name, the cost sidecar, the approval wiring, whole pesos in legacy / centavos in KC mode, and that a legacy quote never reaches a KC hook that could change a price.
//
// This file states no peso figure (tests/kc-no-prices.test.mjs scans it): the currency sign is built from its code point and every amount is a bare number.
// Mutation-tested in a scratch copy of the page (each must fail here): the shim moved after `const CO`; d7On() without its D7.live / quoteEngine / BS / as-issued condition; the engine missing from
// getPricingFields / applyPricingFields / the clearForm defaults / kept by stripTemplateState; the early stamp missing from a loader; `engine` deleted from a template; the Brilliant Steel guard removed;
// kcAdoptEngineIfBlank adopting over lines / a reopen source; a direct D7.pricing call without d7On() &&; formatPeso in centavos for legacy; the thead rewritten in legacy; D7.post back in.
// Fable review round (2026-11-20; coordinator's two edits and the findings F5 F8 F10 F13 F15), each killed in a scratch copy of the page: clearForm without its reset of the quote number to auto / after buildQuoteNo / to manual / unconditional;
// F5 the calculator price not kept by addFixedItemDirect or addItemFromCalc, kept in legacy, kept at 0; F8 the print buttons' wrapper no longer display:contents / the menu button shown in legacy / the drop-down outside body.d7-on or
// below 769 px / a button of the menu with another handler or gone / no handler on the menu button / aria-expanded not kept / the outside click not a capture listener, not closing on an item, closing on the menu button / Escape
// not closing or not giving the focus back / the tour step without its KC target or the engine ignoring it / a mode flip that does not redraw the Estimator link; F10 no notice, notice before the status line, no toast, another sentence;
// F13 "Approved by", "and revision", "<quote no.> Rev. 1" back in Help, the tour or What's New, a bumped TUTORIAL_VERSION, a printed label that drifts from Help; F15 manilaToday on UTC, a +7 fallback, and each of the eight
// places that make "today" (New, a new revision, the number's fallback, the page's first date, the project start, the customer-number count, the number reservation, addDays) on UTC again.
// Addendum 2 (owner answers B4 and B5, 2026-11-19 night), each killed in a scratch copy of the page: B4 the letterhead name, the signature title, the footer line or the top-bar logo of Brilliance Steel back to the old
// spelling; B5 the What's New list not filtered, the version constant recorded instead of the visible version, initUI not measuring the tutorial again, a seen version that can go down, a Help list that is not redrawn,
// kcWhatsNewOn() always true, a dismissal that records the constant, a banner left showing when the tutorial boot runs again.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(ROOT, 'quote-builder-v2.html'), 'utf8');
const SCRIPT = (HTML.match(/<script>\n([\s\S]*?)<\/script>/) || [])[1];
assert.ok(SCRIPT && SCRIPT.length > 100000, 'could not find the builder\'s inline <script>');
const PESO = '₱';                                   // the currency sign, from its code point (this file must hold no sign-and-digit)
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const fnSource = (name) => { const i = SCRIPT.indexOf(`function ${name}(`); assert.ok(i >= 0, `function ${name} not found`); let d = 0, j = SCRIPT.indexOf('{', i); const s = j; for (; j < SCRIPT.length; j++) { if (SCRIPT[j] === '{') d++; else if (SCRIPT[j] === '}' && --d === 0) break; } return SCRIPT.slice(i, j + 1) + ''.padEnd(0, s + ''); };

// ═══════════════════════════════════════════════ 1. STATIC ═══════════════════════════════════════════════
describe('the page — static: the loaders, the shim, the gate, the stamp, what was kept', () => {
  it('the first loader is untouched (the seven js/ files, in order); the second loader writes the three stylesheets and the scripts of spec 4.2 as changed by Addendum 1 (ONE minified engine file, qb/kc.min.js, not the 12 engine files; js/forms-pdf.js), with the same ?v= rule', () => {
    const first = (HTML.match(/<script>(\(function\(\)\{var v=new URLSearchParams[^\n]*?)<\/script>\n/) || [])[1];
    assert.ok(first && first.includes("'js/firebase-config.js'") && first.includes("'js/qb-spec-sheet.js'"), 'the regex of tests/lazy-script-versioning.test.mjs must still find the FIRST loader');
    assert.equal(first.includes('forms-pdf') || first.includes('qb/'), false, 'the first loader (pinned by tests/lazy-script-versioning.test.mjs) is untouched');
    const at = HTML.indexOf('<script>/* kc */(function(){');
    assert.ok(at > HTML.indexOf(first) && at < HTML.indexOf('<script>\n'), 'the second loader sits between the first loader and the main inline script');
    const loader = HTML.slice(at + '<script>'.length, HTML.indexOf('</script>', at));
    const run = (search) => { const written = []; vm.runInNewContext(loader, { location: { search }, URLSearchParams, document: { write: (h) => written.push(h) } }); return written; };
    const CSS = ['qb/kc/kc-d7.css', 'qb/d7/d7-doc.css', 'qb/d7/d7-flow.css'];
    const JS = ['qb/kc-rules.js', 'js/forms-pdf.js', 'qb/d7/d7-core.js', 'qb/kc.min.js', 'qb/kc/host-d7.js', 'qb/d7/d7-pricing.js', 'qb/d7/d7-doc.js', 'qb/d7/d7-adapter.js', 'qb/kc/admin-d7.js', 'qb/d7/d7-flow.js', 'qb/kc-live.js'];
    const want = (q) => [...CSS.map((f) => `<link rel="stylesheet" href="${f}${q}">`), ...JS.map((f) => `<script defer src="${f}${q}"></script>`)];
    assert.deepEqual(run('?v=14.0.999&co=BS'), want('?v=14.0.999'));
    assert.deepEqual(run(''), want(''));
    assert.deepEqual(run('?v=%22%3E%3Cimg'), want(''), 'a non-version value is refused');
    assert.equal(JS[JS.length - 1], 'qb/kc-live.js', 'kc-live.js is the last script: it sets D7.live only when every piece is there');
    assert.ok(JS.indexOf('qb/kc-rules.js') < JS.indexOf('qb/kc.min.js') && JS.indexOf('qb/d7/d7-core.js') < JS.indexOf('qb/kc.min.js') && JS.indexOf('qb/kc.min.js') < JS.indexOf('qb/kc/host-d7.js'), 'the engine file comes after the rules and the core, before the host');
    for (const gone of ['core', 'materials', 'library', 'draw-table', 'draw-chef', 'product-table', 'product-sink', 'product-hood', 'product-duct', 'product-storage', 'product-cart', 'product-chef']) {
      assert.equal(loader.includes(`qb/kc/${gone}.js`), false, `qb/kc/${gone}.js is part of the bundle now: the build logic is not committed as sources (Addendum 1, A9)`);
    }
    assert.ok(!/<script defer src="(js|qb)\//.test(HTML), 'a local script tag is back outside the loaders (it would load unversioned; tests/lazy-script-versioning.test.mjs forbids it)');
    assert.ok(!/<link rel="stylesheet" href="(kc|d7|qb)\//.test(HTML), 'a stylesheet tag outside the loader');
  });

  it('js/forms-pdf.js (the Sales flow\'s form engine, merged later) is a plain deferred script of the kc loader: the tag is written with the ?v= rule, and the page does not depend on it (a missing file is a 404, nothing else: nothing in the page reads window.FormsPdf)', () => {
    const at = HTML.indexOf('<script>/* kc */(function(){');
    const loader = HTML.slice(at + '<script>'.length, HTML.indexOf('</script>', at));
    const written = (search) => { const w = []; vm.runInNewContext(loader, { location: { search }, URLSearchParams, document: { write: (h) => w.push(h) } }); return w; };
    assert.ok(written('').includes('<script defer src="js/forms-pdf.js"></script>'), 'the tag exists: <script defer src="js/forms-pdf.js"></script>');
    assert.ok(written('?v=14.0.999').includes('<script defer src="js/forms-pdf.js?v=14.0.999"></script>'), 'and carries the app version like every local script');
    assert.equal(written('').filter((h) => h.includes('forms-pdf')).length, 1, 'once');
    assert.equal(/window\.FormsPdf|\bFormsPdf\b/.test(stripComments(SCRIPT)), false, 'the page itself never touches window.FormsPdf: only the bridge does, behind a guard');
    assert.equal(/<script defer src="js\/forms-pdf/.test(HTML), false, 'no literal tag outside the loader (tests/lazy-script-versioning.test.mjs forbids one)');
  });

  it('the shim precedes every other statement of the main script: window.D7, D7.h / D7.has returning nothing, the five namespaces — and D7.live is NOT created (it is the flag d7On() reads)', () => {
    const code = stripComments(SCRIPT).replace(/^\s+/, '');
    assert.ok(code.startsWith('window.D7 = window.D7 || {};'), 'the first statement of the main script is the shim');
    const head = code.slice(0, code.indexOf('const CO = {'));
    assert.equal(head.replace(/\s+/g, ' ').trim(), "window.D7 = window.D7 || {}; if(!D7.h){ D7.h=function(){ return ''; }; D7.has=function(){ return false; }; } ['adapter','pricing','doc','flow','core'].forEach(function(k){ D7[k]=D7[k]||{}; });");
    assert.equal(/D7\.live\s*=/.test(head) || /['"]live['"]/.test(head), false, 'the shim must not make D7.live truthy: a quote stamped kc1 must fall back to the old layout when the qb/ files are missing');
  });

  it('d7On() has the four conditions: the layer is live (D7.live), the engine is kc1, the company is not Brilliant Steel, the quote is not "as issued"', () => {
    const f = stripComments(fnSource('d7On'));
    assert.ok(/D7\.live/.test(f) && /quoteEngine\s*===\s*'kc1'/.test(f) && /currentCo\s*!==\s*'BS'/.test(f) && /!isLegacyDoc\(\)/.test(f), f);
    assert.equal((f.match(/&&/g) || []).length, 4, 'four conditions, joined by &&: (window.D7 && D7.live) && kc1 && not BS && not as issued');
    assert.match(SCRIPT, /let quoteEngine='legacy';/);
    assert.match(fnSource('kcDefaultEngine'), /KCLive\.allowsNew/);
  });

  it('the engine rides the pricing fields: written by getPricingFields, read first by applyPricingFields, in the clearForm defaults; a template keeps it and drops the approval carry; the three loaders stamp it before setCompany()', () => {
    assert.match(fnSource('getPricingFields'), /o\.engine=quoteEngine;/);
    assert.match(fnSource('getPricingFields'), /o\.approvalCarry=/);
    const ap = fnSource('applyPricingFields');
    assert.ok(ap.indexOf("quoteEngine = (o && o.engine==='kc1') ? 'kc1' : 'legacy';") > 0 && ap.indexOf("quoteEngine = (o && o.engine==='kc1')") < ap.indexOf('_msStash = null'), 'the stamp comes before anything else in applyPricingFields');
    assert.match(ap, /D7\.h\('live\.setCarry'/);
    const cf = fnSource('clearForm');
    assert.match(cf, /const _eng=kcDefaultEngine\(\);/);
    assert.match(cf, /applyPricingFields\(\{engine:_eng,/);
    const st = fnSource('stripTemplateState');
    assert.match(st, /delete pr\.approvalCarry;/);
    assert.equal(/delete pr\.engine/.test(st), false, 'a template keeps the engine it was saved with');
    for (const fn of ['loadEditableState', 'resumeDraft', 'loadFromStorage']) {
      const s = fnSource(fn);
      assert.ok(/kcStampEngine\(/.test(s), `${fn} stamps the engine of the state it loads`);
      assert.ok(s.indexOf('kcStampEngine(') < s.indexOf('normalizeLoadedItems('), `${fn}: before the lines are normalised`);
      assert.ok(s.indexOf('kcStampEngine(') < s.indexOf('setCompany('), `${fn}: before setCompany() re-renders the lines`);
    }
  });

  it('storage keys stay bkqb_*, nothing posts through D7, every window.parent.postMessage and both window.parent===window guards are as they were, the products-database.json fallback is kept', () => {
    assert.equal(/d7qb/.test(HTML), false, 'no d7qb_ string anywhere');
    assert.equal(/D7\.post\(|D7\.reply\(|D7\.onPost\(/.test(SCRIPT), false, 'the page never talks to a local parent');
    const code = stripComments(SCRIPT);
    assert.ok((code.match(/window\.parent\.postMessage\(/g) || []).length >= 10, 'every outbound message goes through window.parent.postMessage (ten of them, as before)');
    for (const type of ['QB_READY', 'QUOTE_FILED', 'QUOTE_UPDATE', 'QUOTE_APPROVAL_REQUESTED', 'QUOTE_DRAFT', 'QUOTE_SAVE_DRAFT', 'QUOTE_SAVE_TEMPLATE', 'QUOTE_REQUEST_TEMPLATES', 'QUOTE_STATE', 'QB_OPEN_SOURCE']) {
      assert.ok(new RegExp(`window\\.parent\\.postMessage\\(\\s*\\{\\s*type:'${type}'`).test(SCRIPT), `${type} is posted with window.parent.postMessage`);
    }
    assert.equal((code.match(/window\.parent\s*===\s*window/g) || []).length, 4, 'the four "open the builder from the app" guards (open source, save draft, file (Fable F2) and the standalone "Preview only" banner (Finalize 1.2))');
    assert.match(SCRIPT, /fetch\('products-database\.json'/, 'the live fallback to products-database.json is still there');
    assert.match(SCRIPT, /localStorage\.setItem\('bkqb_items'/);
    assert.match(SCRIPT, /'qbTutSeenVer'/);
    assert.ok(/window\.addEventListener\('message',ev=>\{[\s\S]*?if\(ev\.origin!==window\.location\.origin\) return;\s*qbOnMessage\(ev\.data\|\|\{\}\);/.test(SCRIPT), 'the message listener keeps its origin pin and hands the body to qbOnMessage');
    assert.equal(/<meta http-equiv="Content-Security-Policy"/.test(HTML), false, 'no CSP tag: the page never had one and gets none');
    assert.equal(/Quote Builder \(D7 prototype\)/.test(HTML), false);
  });

  it('every direct D7.pricing.<fn> call sits behind d7On() && D7.pricing && … (a legacy quote never reaches the KC price engine)', () => {
    const code = stripComments(SCRIPT);
    const calls = [...code.matchAll(/D7\.pricing\.(\w+)\s*\(/g)];
    assert.ok(calls.length >= 8, `expected the eight direct calls, found ${calls.length}`);
    for (const m of calls) {
      const before = code.slice(Math.max(0, m.index - 140), m.index);
      assert.ok(/d7On\(\)\s*&&\s*D7\.pricing\s*&&\s*D7\.pricing\.\w+\s*\)?\s*(return\s*)?$/.test(before) || /d7On\(\)\s*&&\s*D7\.pricing\s*&&\s*D7\.pricing\.\w+\)\s*return\s*$/.test(before), `D7.pricing.${m[1]}( is not behind d7On() && D7.pricing && D7.pricing.${m[1]}`);
    }
    assert.deepEqual([...new Set(calls.map((m) => m[1]))].sort(), ['apply', 'customHasBasis', 'miscMult', 'needsPriceReason', 'panelHtml', 'resetPrices', 'trueCost', 'uncostedReason']);
  });

  it('the Workforce Copy still hides columns 5 and 6 by position, and the table is seven columns in both layouts (the KC header has seven <th>, the page\'s own header seven too)', () => {
    for (const sel of ['th:nth-child(5)', 'td:nth-child(5)', 'th:nth-child(6)', 'td:nth-child(6)']) assert.ok(HTML.includes(`body.body-workforce .items-table ${sel}`), `the Workforce Copy rule for ${sel}`);
    const th = (HTML.match(/th\.innerHTML=`<tr>(.*?)<\/tr>`;/) || [])[1];
    assert.ok(th, 'the KC header template');
    assert.equal((th.match(/<th\b/g) || []).length, 7, 'seven <th> in the KC header');
    const legacy = (HTML.match(/<thead id="itemsThead">([\s\S]*?)<\/thead>/) || [])[1];
    assert.equal((legacy.match(/<th\b/g) || []).length, 7, 'seven <th> in the page\'s own header');
    assert.match(th, /c-no[\s\S]*c-ph[\s\S]*c-desc[\s\S]*c-qty[\s\S]*c-up[\s\S]*c-amt[\s\S]*c-act/);
    assert.ok(HTML.includes('<div class="cat-tabs" id="catTabs">\n    <button class="cat-tab active" onclick="filterCat(\'all\',this)"'), 'the ten legacy tab buttons are in the HTML, not drawn by script');
    assert.equal((HTML.match(/<div class="cat-tabs" id="catTabs">[\s\S]*?<\/div>/)[0].match(/<button/g) || []).length, 10);
  });

  it('the tutorial (repo contract): TUTORIAL_VERSION 52 (the approval link, on top of the configurators\' 51 and Q70\'s 50), What\'s New 51 in plain words, Help has the Configurators section and the device row, every TOUR_STEPS target resolves', () => {
    assert.match(SCRIPT, /const TUTORIAL_VERSION = 62;/);
    const wn52 = new Function(`${SCRIPT.slice(SCRIPT.indexOf('const WHATS_NEW = ['), SCRIPT.indexOf('\n];', SCRIPT.indexOf('const WHATS_NEW = [')) + 3)}\nreturn WHATS_NEW;`)();
    assert.equal(wn52[0].ver, 62, 'owner 2026-12-18: the Photo column is removed'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 61, 'owner 2026-12-17: photos beside their item'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 60, 'owner 2026-12-17: a missing photo no longer stops the PDF'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 59, 'owner 2026-12-17: commission on the equipment and fabrication price'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 58, 'owner 2026-12-17: no repeated text; Print in two columns'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 57, 'owner 2026-12-17: photos always in the PDF, fewer pages'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 56, 'owner 2026-12-07: withdraw a request for approval'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 55, 'owner 2026-12-06: photos print, fewer pages'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 54, 'QUOTE-PRESIDENT-FIGURES-SPEC-2026-11-20: the President\'s figures note is the newest entry'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 53, 'owner 2026-11-20: the 12-month warranty note'); assert.equal(wn52[0].kc, true); wn52.shift();
    assert.equal(wn52[0].ver, 52, 'QUOTE-APPROVAL-LINK-SPEC-2026-11-20: the approval link is the newest entry');
    const wn = wn52.slice(1);   // 51 and below: what this test has always pinned
    assert.equal(wn[0].ver, 51);
    assert.equal(wn[1].ver, 50, 'the Q70 entry stays as history');
    assert.equal(wn[0].date, '2026-11-20');
    assert.ok(/Quotes, drafts and templates made before today open and price exactly as before/.test(wn[0].items.join(' ')));
    const helpKc = (HTML.match(/<div class="d7-only" id="helpKcSection">[\s\S]*?<\/div>/) || [''])[0];
    assert.ok(helpKc.length > 1500 && /<h4>Configurators<\/h4>/.test(helpKc), 'Help carries the Configurators section');
    assert.equal(/prototype/i.test(helpKc + wn[0].items.join(' ')), false, 'no "prototype" in the user words');
    assert.equal(/\d\s*pesos|\bpesos?\b/i.test(helpKc + wn[0].items.join(' ')), false);
    assert.ok(HTML.includes('id="helpKcDevice"') && HTML.includes('id="kcDeviceSel"') && /value="office">Follow the office setting</.test(HTML) && /value="off">Off</.test(HTML), 'the "Configurators on this device" row');
    const steps = vm.runInNewContext(`${SCRIPT.slice(SCRIPT.indexOf('const TOUR_STEPS = ['), SCRIPT.indexOf('\n];\n', SCRIPT.indexOf('const TOUR_STEPS = [')) + 3)}\nTOUR_STEPS`, {});
    for (const s of steps.filter((x) => x.target)) {
      const idm = /^#([A-Za-z][\w-]*)$/.exec(s.target), cm = /^\.([A-Za-z][\w-]*)$/.exec(s.target);
      if (idm) assert.ok(new RegExp(`id="${idm[1]}"`).test(HTML), `${s.target} has no id in the file`);
      else if (cm) assert.ok(new RegExp(`class="[^"]*\\b${cm[1]}\\b`).test(HTML), `${s.target} has no class in the file`);
      else assert.fail(`unrecognised selector ${s.target}`);
    }
    const cards = steps.find((s) => s.target === '#d7Cards');
    assert.ok(cards && cards.needsContent === true && cards.kcOnly === true && cards.needsWorkspace === true, 'the #d7Cards step keeps needsContent and is KC-only');
    const cfg = steps.find((s) => s.target === '#configPanel');
    assert.equal(cfg.legacyOnly, true, 'the website-family configurator step is skipped in KC mode');
    assert.equal(steps.filter((s) => s.kcBody).length, 7, 'seven steps have a KC wording');
    assert.equal(steps.some((s) => /prototype/i.test(`${s.title} ${s.body} ${s.kcBody || ''}`)), false);
    assert.equal(steps.length, 21, 'the 20 legacy steps plus the one KC-only step');
  });

  it('the two words no document of ours may carry are in neither the page nor qb/: "Official Receipt", "Sales Invoice"', () => {
    const files = [path.join(ROOT, 'quote-builder-v2.html')];
    const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|css|html)$/.test(e.name)) files.push(p); } };
    walk(path.join(ROOT, 'qb'));
    for (const f of files) assert.equal(/Official Receipt|Sales Invoice/i.test(fs.readFileSync(f, 'utf8')), false, `${path.relative(ROOT, f)} carries a forbidden document title`);
  });
});

// ═══════════════════════════════════════════════ 2. BEHAVIOUR ═══════════════════════════════════════════════
const PF = require('../js/product-families.js');
const FAM = require('../js/qr-families.js');
const PC = require('../js/pricing-core.js');
const QB = require('../js/qb-configured.js');
const QS = require('../js/qb-spec-sheet.js');
const COMPILED = new vm.Script(SCRIPT, { filename: 'quote-builder-v2.html<script>' });

function makeEnv() {
  const els = new Map(), posted = [], listeners = { window: {}, document: {} }, store = new Map();
  const classList = () => { const s = new Set(); return { add: (...c) => c.forEach((x) => s.add(x)), remove: (...c) => c.forEach((x) => s.delete(x)), toggle: (c, f) => { const on = f === undefined ? !s.has(c) : !!f; if (on) s.add(c); else s.delete(c); return on; }, contains: (c) => s.has(c) }; };
  const mkEl = (id) => ({ id, value: '', checked: false, innerHTML: '', textContent: '', innerText: '', disabled: false, hidden: false, type: '', title: '', min: '', max: '', style: {}, dataset: {}, className: '', options: [], children: [], parentElement: null, offsetParent: {}, scrollTop: 0,
    classList: classList(), addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; }, appendChild(c) { return c; }, insertBefore(c) { return c; }, insertAdjacentElement() {}, setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, remove() {},
    focus() {}, blur() {}, click() {}, scrollIntoView() {}, closest() { return null; }, contains() { return false; }, querySelector() { return null; }, querySelectorAll() { return []; }, cloneNode() { return mkEl(id + '-clone'); },
    getBoundingClientRect() { return { width: 100, height: 20, left: 0, top: 0, right: 100, bottom: 20 }; }, getClientRects() { return [{}]; } });
  const el = (id) => { if (!els.has(id)) els.set(id, mkEl(id)); return els.get(id); };
  const body = mkEl('body');
  const document = { getElementById: el, body, head: mkEl('head'), documentElement: mkEl('html'), activeElement: body, createElement: (tag) => mkEl('new-' + tag), createDocumentFragment: () => mkEl('frag'),
    addEventListener: (t, fn) => { (listeners.document[t] = listeners.document[t] || []).push(fn); }, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => true };
  const win = { document, location: { search: '', protocol: 'http:', hash: '', origin: 'http://localhost' }, navigator: { maxTouchPoints: 0, userAgent: 'node' },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } },
    console, URLSearchParams, setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && t.unref) t.unref(); return t; }, clearTimeout, requestAnimationFrame: (f) => { const t = setTimeout(f, 0); if (t && t.unref) t.unref(); return t; },
    matchMedia: () => ({ matches: false }), confirm: () => true, prompt: () => null, alert() {}, addEventListener: (t, fn) => { (listeners.window[t] = listeners.window[t] || []).push(fn); }, removeEventListener() {}, print() {}, parent: null,
    Event: class { constructor(type) { this.type = type; } } };
  win.window = win; win.self = win; win.parent = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
  win.ProductFamilies = PF; win.QR_FAMILIES = FAM; win.PricingCore = PC; win.QBConfigured = QB; win.QBSpecSheet = QS;
  const ctx = vm.createContext(win);
  COMPILED.runInContext(ctx);
  const run = (code) => vm.runInContext(code, ctx);
  el('warrantyPlan').value = 'service6'; el('showStandardPage').checked = true;
  el('dpMode').options = [{ value: '10' }, { value: '50' }, { value: '60' }, { value: '65' }, { value: 'custom' }]; el('dpMode').value = '50';
  // the KC layer, as a recorder: D7.h(name, ...args) logs the call and answers from `answers`; D7.live is the flag
  run(`globalThis.__calls = []; globalThis.__answers = {};
       D7.h = function (name) { var a = Array.prototype.slice.call(arguments, 1); __calls.push([name].concat(a)); var r = __answers[name]; return typeof r === 'function' ? r.apply(null, a) : (r == null ? '' : r); };
       D7.has = function (name) { return Object.prototype.hasOwnProperty.call(__answers, name); };
       D7.TABS = [{id:'prep',label:'Prep and storage'},{id:'wash',label:'Washing'},{id:'cook',label:'Cooking'},{id:'vent',label:'Ventilation'},{id:'cold',label:'Refrigeration'},{id:'multi',label:'Multi-purpose'},{id:'mech',label:'Mechanical Systems'}];
       D7.sectionFor = function (p) { return 'prep'; }; D7.tabOfProduct = function (p) { return 'prep'; };`);
  const kc = (on = true) => run(`D7.live = ${on ? 'true' : 'false'}; quoteEngine = ${on ? "'kc1'" : "'legacy'"};`);
  return { ctx, run, el, posted, store, listeners, kc, calls: () => run('__calls').map((c) => c.slice()), clear: () => run('__calls.length = 0'), answer: (n, v) => run(`__answers[${JSON.stringify(n)}] = ${typeof v === 'function' ? v.toString() : JSON.stringify(v)};`), plain: (code) => JSON.parse(JSON.stringify(vm.runInContext(code, ctx) ?? null)) };
}
const catalogueLine = (over = {}) => ({ id: 'PW-001', category: 'prep_washing', name: 'Table', dims: '900 x 600', specs: [], specEdit: '', qty: 2, unit: 'pc', unitPrice: 4217.5, amount: 8435, formulaType: 'per_length', priceBasis: 'manual', priceManual: true, ...over });
const kcLine = (over = {}) => ({ id: 'KC', kcKind: 'chef_hp', kcId: 'K1', kcStart: 'hp4', kcVer: 1, category: 'cook', name: 'Chef Mode stove', dims: '1000 x 800', specs: [], specEdit: '', qty: 1, unit: 'pc', unitPrice: 26000, amount: 26000, formulaType: 'configurable', priceBasis: 'configured', ...over });

describe('the engine stamp: a state with no engine is legacy; kc1 only where the layer is live, the company is not Brilliant Steel and the quote is not "as issued"', () => {
  it('d7On(): false without D7.live whatever the stamp says (qb/ missing or broken); true only for kc1 on BK / BI; false on Brilliant Steel and on a quotation "as issued"', () => {
    const b = makeEnv();
    assert.equal(b.run('quoteEngine'), 'legacy');
    assert.equal(b.run('d7On()'), false);
    b.run("quoteEngine = 'kc1'");
    assert.equal(b.run('d7On()'), false, 'kc1 without the layer: the old layout (spec 2.2, 6.5 step 12)');
    b.run('D7.live = true');
    assert.equal(b.run('d7On()'), true);
    b.run("currentCo = 'BI'"); assert.equal(b.run('d7On()'), true, 'Barro Industries follows the new rules too');
    b.run("currentCo = 'BS'"); assert.equal(b.run('d7On()'), false, 'Brilliant Steel never enters KC mode');
    b.run("currentCo = 'BK'"); b.el('warrantyPlan').value = ''; assert.equal(b.run('d7On()'), false, 'a quotation as issued keeps its old rules');
    b.el('warrantyPlan').value = 'service6'; b.run("quoteEngine = 'legacy'"); assert.equal(b.run('d7On()'), false);
  });

  it('applyPricingFields: engine kc1 -> kc1; no engine, an unknown engine, an empty state, null -> legacy; the approval carry goes to the live layer (null clears it)', () => {
    const b = makeEnv(); b.kc(false);
    b.run("applyPricingFields({ engine: 'kc1', approvalCarry: { lastApprovedNet: 7 } })");
    assert.equal(b.run('quoteEngine'), 'kc1');
    const j = (x) => JSON.parse(JSON.stringify(x));
    assert.deepEqual(j(b.calls().filter((c) => c[0] === 'live.setCarry').pop()), ['live.setCarry', { lastApprovedNet: 7 }]);
    for (const state of ['{}', "{ engine: 'legacy' }", "{ engine: 'kc2' }", "{ engine: 'KC1' }", 'null', 'undefined']) {
      b.run("quoteEngine = 'kc1'"); b.clear();
      b.run(`applyPricingFields(${state})`);
      assert.equal(b.run('quoteEngine'), 'legacy', `${state} is a legacy state`);
      assert.deepEqual(j(b.calls().filter((c) => c[0] === 'live.setCarry').pop()), ['live.setCarry', null], `${state} clears the carry`);
    }
  });

  it('getPricingFields: the stamp rides every save; a legacy quote gets engine "legacy" and a null carry and none of the KC fields; a KC quote adds photoCol, the markup and the carry', () => {
    const b = makeEnv();
    const lg = b.plain('getPricingFields()');
    assert.equal(lg.engine, 'legacy'); assert.equal(lg.approvalCarry, null);
    for (const k of ['photoCol', 'markupOvr']) assert.equal(k in lg, false, `${k} is KC-only`);
    b.answer('live.carry', { lastApprovedNet: 9 }); b.answer('pricing.fields', { markupOvr: 1.5 }); b.el('d7PhotoCol').checked = false;
    assert.equal(b.plain('getPricingFields()').approvalCarry, null, 'a legacy quote never carries an approval, whatever the layer answers');
    b.kc(true);
    const kc = b.plain('getPricingFields()');
    assert.equal(kc.engine, 'kc1'); assert.equal('photoCol' in kc, false, 'owner 2026-12-18: no Photo column switch any more'); assert.equal(kc.markupOvr, 1.5); assert.deepEqual(kc.approvalCarry, { lastApprovedNet: 9 });
  });

  it('every state-load path takes the engine of the state it loads BEFORE anything is drawn: a reopen (LOAD_QUOTE), a template, a #quote= link, a resumed draft — a kc1 quote opens in KC mode even with the device switched off, a legacy one never does', () => {
    const states = { kc: { items: [kcLine()], currentCo: 'BK', pricing: { engine: 'kc1', warrantyPlan: 'service6' }, sourceDocId: 'd1', sourceCollection: 'bk_quotes' }, lg: { items: [catalogueLine()], currentCo: 'BK', pricing: { warrantyPlan: 'service6' }, sourceDocId: 'd2', sourceCollection: 'bk_quotes' } };
    for (const via of ['LOAD_QUOTE', 'LOAD_TEMPLATE']) {
      const b = makeEnv(); b.run('D7.live = true');
      b.answer('live.afterLoad', 1);
      const msg = (s) => via === 'LOAD_QUOTE' ? { type: via, payload: { editableState: s } } : { type: via, payload: { state: s } };
      b.run(`qbOnMessage(${JSON.stringify(msg(states.kc))})`);
      assert.equal(b.run('quoteEngine'), 'kc1', `${via}: a kc1 state`); assert.equal(b.run('items.length'), 1);
      assert.ok(b.calls().some((c) => c[0] === 'live.afterLoad'), `${via}: the live layer is told`);
      b.clear();
      b.run(`qbOnMessage(${JSON.stringify(msg(states.lg))})`);
      assert.equal(b.run('quoteEngine'), 'legacy', `${via}: a legacy state over a kc1 quote`);
      assert.equal(b.calls().some((c) => c[0] === 'live.afterLoad'), false, `${via}: a legacy quote is never handed to the live layer`);
    }
    // the early stamp: the engine is the state's when setCompany() draws the lines (it used to be the previous quote's)
    const b = makeEnv(); b.run('D7.live = true; quoteEngine = "legacy"');
    b.run('globalThis.__engineAtDraw = []; const __rI = renderItems; renderItems = function () { __engineAtDraw.push(quoteEngine); return __rI.apply(this, arguments); };');
    b.run(`loadEditableState(${JSON.stringify(states.kc)}, {})`);
    assert.ok(b.plain('__engineAtDraw').length > 0 && b.plain('__engineAtDraw').every((e) => e === 'kc1'), 'every render of a kc1 state saw kc1: ' + b.run('JSON.stringify(__engineAtDraw)'));
    const h = makeEnv(); h.run('D7.live = true; quoteEngine = "kc1"');
    h.run('globalThis.__engineAtDraw = []; const __rI = renderItems; renderItems = function () { __engineAtDraw.push(quoteEngine); return __rI.apply(this, arguments); };');
    h.run(`loadEditableState(${JSON.stringify(states.lg)}, {})`);
    assert.ok(h.plain('__engineAtDraw').length > 0 && h.plain('__engineAtDraw').every((e) => e === 'legacy'), 'every render of a legacy state saw legacy: ' + h.run('JSON.stringify(__engineAtDraw)'));
    // a #quote= link and a resumed draft
    const l = makeEnv(); l.run('D7.live = true'); l.ctx.location.hash = '#quote=' + Buffer.from(encodeURIComponent(JSON.stringify(states.kc))).toString('base64'); l.ctx.atob = (s) => Buffer.from(s, 'base64').toString('binary');
    l.run('loadFromStorage()'); assert.equal(l.run('quoteEngine'), 'kc1', 'a #quote= link');
    const r = makeEnv(); r.run('D7.live = true; _draftSnapshot = ' + JSON.stringify({ client: { currentCo: 'BK' }, items: [kcLine()], pricing: { engine: 'kc1', warrantyPlan: 'service6' } }) + '; resumeDraft()');
    assert.equal(r.run('quoteEngine'), 'kc1', 'a resumed draft');
  });

  it('clearForm: the new blank quote takes the engine the office switch gives it (KCLive.allowsNew), with the 65 % down payment for KC on Barro Kitchens / Barro Industries and 50 otherwise; Brilliant Steel is always legacy', () => {
    const b = makeEnv(); b.run('D7.live = true; globalThis.KCLive = { allowsNew: function () { return globalThis.__allow; } }; __allow = true;');
    b.run('clearForm()'); assert.equal(b.run('quoteEngine'), 'kc1'); assert.equal(b.el('dpMode').value, '65');
    b.run('__allow = false; clearForm()'); assert.equal(b.run('quoteEngine'), 'legacy'); assert.equal(b.el('dpMode').value, '50', 'switch off: today\'s default');
    b.run("__allow = true; currentCo = 'BS'; clearForm()"); assert.equal(b.run('quoteEngine'), 'legacy', 'Brilliant Steel never starts on the configurators'); assert.equal(b.el('dpMode').value, '50');
    b.run('KCLive.allowsNew = function () { throw new Error("boom"); }; currentCo = "BK"; clearForm()'); assert.equal(b.run('quoteEngine'), 'legacy', 'a failing switch read is "off"');
    assert.ok(b.calls().some((c) => c[0] === 'adapter.reset'), 'a new quote resets the layer (panel, markup override)');
    const none = makeEnv(); none.run('clearForm()'); assert.equal(none.run('quoteEngine'), 'legacy', 'no KCLive at all: legacy'); assert.equal(none.el('dpMode').value, '50');
  });

  it('kcAdoptEngineIfBlank: a BLANK quote (no lines, no reopen source, no saved draft) follows the switch and its blank-quote down payment (unless the preparer chose one); a quote with lines, a reopened one or a draft never changes engine', () => {
    const mk = () => { const b = makeEnv(); b.run('D7.live = true; globalThis.KCLive = { allowsNew: function () { return globalThis.__allow; } }; __allow = true;'); return b; };
    let b = mk(); b.run('kcAdoptEngineIfBlank()');
    assert.equal(b.run('quoteEngine'), 'kc1'); assert.equal(b.el('dpMode').value, '65');
    b.run('__allow = false; kcAdoptEngineIfBlank()'); assert.equal(b.run('quoteEngine'), 'legacy'); assert.equal(b.el('dpMode').value, '50', 'back to the legacy default');
    b = mk(); b.run('_dpTouched = true; kcAdoptEngineIfBlank()'); assert.equal(b.run('quoteEngine'), 'kc1'); assert.equal(b.el('dpMode').value, '50', 'the preparer\'s own choice is left alone');
    b = mk(); b.run(`items.push(${JSON.stringify(catalogueLine())}); kcAdoptEngineIfBlank()`); assert.equal(b.run('quoteEngine'), 'legacy', 'a quote with a line keeps its engine');
    b = mk(); b.run("reopenSourceDocId = 'x'; kcAdoptEngineIfBlank()"); assert.equal(b.run('quoteEngine'), 'legacy', 'a reopened quote keeps its engine');
    b = mk(); b.run("savedDraftDocId = 'x'; kcAdoptEngineIfBlank()"); assert.equal(b.run('quoteEngine'), 'legacy', 'a named draft keeps its engine');
    b = mk(); b.run("quoteEngine = 'kc1'; items.push(" + JSON.stringify(kcLine()) + '); __allow = false; kcAdoptEngineIfBlank()'); assert.equal(b.run('quoteEngine'), 'kc1', 'a kc1 quote stays kc1 when the switch is turned off');
  });

  it('the Brilliant Steel guard: while the quote holds a configured line the pill does not move and the toast says why; with none it moves; a state that is being loaded is never refused (its own lines are in place first)', () => {
    const b = makeEnv(); b.kc(true);
    b.run(`items.push(${JSON.stringify(kcLine())})`);
    b.run("setCompany('BS')");
    assert.equal(b.run('currentCo'), 'BK');
    assert.equal(b.el('qbToast').textContent, 'Remove the configured lines first: a Brilliance Steel quote cannot carry them.');
    b.run('items.length = 0; setCompany("BS")'); assert.equal(b.run('currentCo'), 'BS');
    b.run('setCompany("BK"); items.push(' + JSON.stringify(catalogueLine()) + '); setCompany("BS")'); assert.equal(b.run('currentCo'), 'BS', 'catalogue lines may go to Brilliant Steel');
    const l = makeEnv(); l.kc(true); l.run(`items.push(${JSON.stringify(kcLine())})`);
    l.run(`loadEditableState(${JSON.stringify({ items: [catalogueLine()], currentCo: 'BS', pricing: { warrantyPlan: 'service6' } })}, {})`);
    assert.equal(l.run('currentCo'), 'BS', 'loading a Brilliant Steel quote over a kc quote works');
  });
});

describe('what only KC mode changes: whole pesos stay whole in legacy, the items header and tab row are never rewritten for a legacy quote, the sections, the sidecar, the file name, the header', () => {
  it('formatPeso: whole pesos (no centavos) in legacy, two decimals in KC mode', () => {
    const b = makeEnv();
    assert.equal(b.run('formatPeso(7.6)'), PESO + '8'); assert.equal(b.run('formatPeso(0)'), PESO + '0'); assert.equal(b.run('formatPeso(null)'), '—');
    b.kc(true);
    assert.equal(b.run('formatPeso(7.6)'), PESO + '7.60'); assert.equal(b.run('formatPeso(7)'), PESO + '7.00'); assert.equal(b.run('formatPeso(0)'), PESO + '0.00');
    b.run("currentCo = 'BS'"); assert.equal(b.run('formatPeso(7.6)'), PESO + '8', 'Brilliant Steel keeps whole pesos');
  });

  it('renderItems: a legacy quote never gets the KC header or the KC price pass; a KC quote gets the seven-column header with the photo column, the KC row and the price pass; leaving KC mode puts the page\'s own header back', () => {
    const b = makeEnv(); const LEGACY_TABS = '<button class="cat-tab active" onclick="filterCat(\'all\',this)">All</button><button class="cat-tab" id="tabCooking">Cooking Line</button>';
    b.el('catTabs').innerHTML = LEGACY_TABS;
    b.run(`items.push(${JSON.stringify(catalogueLine())}); DB = { products: [], categories: [{id:'prep_washing',label:'Prep'}], laborRoles: [], constants: {} };`);
    b.answer('pricing.autoPrice', true);
    b.run('renderItems()');
    assert.equal(b.el('itemsThead').innerHTML, '', 'legacy: the header is never written');
    assert.equal(b.calls().some((c) => c[0] === 'pricing.autoPrice'), false, 'legacy: the KC price pass is never asked');
    assert.equal(b.el('catTabs').innerHTML, LEGACY_TABS, 'legacy: the page\'s own tab row is never rewritten');
    assert.match(b.el('itemsTbody').innerHTML, /<td style="text-align:center;color:var\(--gray-dark\);font-size:12px;">1<\/td>/, 'the old row template');
    b.kc(true); b.answer('doc.photoCell', ''); b.el('d7PhotoCol').checked = true; b.run('renderItems()');
    assert.notEqual(b.el('catTabs').innerHTML, LEGACY_TABS, 'KC: the tab row is drawn (the provisional row, no adapter hook in this harness)'); assert.match(b.el('catTabs').innerHTML, /Prep and storage/);
    const th = b.el('itemsThead').innerHTML;
    assert.equal((th.match(/<th\b/g) || []).length, 7); assert.match(th, /<th class="c-ph"><\/th>/, 'owner 2026-12-18: the Photo column is removed (its cell stays, empty, at width 0)'); assert.match(th, /<th class="c-qty">Quantity<\/th>/);
    assert.match(b.el('itemsTbody').innerHTML, /<td class="c-ph">/, 'the D7 row');
    assert.ok(b.calls().some((c) => c[0] === 'pricing.autoPrice'), 'KC: the price pass runs');
    b.el('itemsThead')._kcLegacyHtml = '<tr><th>#</th></tr>'; b.kc(false); b.run('renderItems()');
    assert.equal(b.el('itemsThead').innerHTML, '<tr><th>#</th></tr>', 'back to legacy: the markup of the page is restored');
    assert.equal(b.el('catTabs').innerHTML, LEGACY_TABS, 'back to legacy: the ten buttons of the page, byte for byte');
  });

  it('the sections: a legacy quote reads DB.categories untouched; a KC quote gets the seven tab ids first, then the catalogue\'s own categories', () => {
    const b = makeEnv(); b.run("DB = { products: [], categories: [{id:'prep_washing',label:'Prep & Washing'}], laborRoles: [], constants: {} }");
    assert.equal(b.run('qbCategories() === DB.categories'), true, 'legacy: the same array');
    assert.equal(b.run("dbCategory('prep')"), null);
    b.kc(true);
    assert.deepEqual(b.plain('qbCategories().map(c => c.id)'), ['prep', 'wash', 'cook', 'vent', 'cold', 'multi', 'mech', 'prep_washing']);
    assert.equal(b.plain("dbCategory('wash').label"), 'Washing');
    assert.deepEqual(b.plain("(items.length = 0, items.push({ category: 'cook' }, { category: 'prep' }, { category: 'prep_washing' }), sectionKeys())"), ['prep', 'cook', 'prep_washing'], 'tab order first');
  });

  it('buildCostSidecar: a legacy quote with no cost fields has none (as before); a KC quote has a row for EVERY line, the live layer\'s { kcSummary, approval } and the markup override; payloads never carry a KC line\'s runtime figures', () => {
    const b = makeEnv();
    b.run(`items.push(${JSON.stringify(catalogueLine({ priceManual: undefined, priceBasis: undefined }))})`);
    assert.equal(b.run('buildCostSidecar()'), null, 'legacy: nothing to save, as it was');
    b.answer('live.sidecarExtras', { kcSummary: { v: 1 }, approval: null }); b.run('D7.markupOvr = function () { return 1.5; }');
    b.run(`items.push(${JSON.stringify(catalogueLine({ costMat: 400 }))})`);
    const lg = b.plain('buildCostSidecar()');
    assert.deepEqual(Object.keys(lg).sort(), ['items', 'v'], 'legacy: a costed line gives the sidecar it always gave: no kcSummary, no approval, no markup override');
    b.run('items.length = 0');
    b.run(`items.push(${JSON.stringify(catalogueLine({ priceManual: undefined, priceBasis: undefined }))})`);
    b.kc(true);
    b.answer('live.sidecarExtras', { kcSummary: { v: 1 }, approval: null }); b.answer('adapter.sidecarRow', { kind: 'chef_hp' }); b.run('D7.markupOvr = function () { return 1.5; }');
    b.run(`items.push(${JSON.stringify(kcLine())})`);
    const sc = b.plain('buildCostSidecar()');
    assert.equal(sc.items.length, 2, 'one row per line, the one with no cost field included'); assert.deepEqual(sc.items[0].i, 0); assert.equal(sc.items[0].n, 'Table');
    assert.deepEqual(sc.items[1].kc, { kind: 'chef_hp' });
    assert.deepEqual(sc.kcSummary, { v: 1 }); assert.equal('approval' in sc, true); assert.equal(sc.markupOvr, 1.5); assert.equal(sc.v, 1);
    // a payload: _kc is stripped, adapter.publicItem is asked for KC lines only
    b.run(`items[1]._kc = { projectCost: 5, M: 3 }`); b.answer('adapter.publicItem', (x) => ({ ...x, cfg: { cleaned: true } })); b.clear();
    const p = b.plain('buildQuotePayload()');
    assert.equal(JSON.stringify(p.items).includes('projectCost'), false); assert.equal('_kc' in p.items[1], false);
    assert.deepEqual(p.items[1].cfg, { cleaned: true }); assert.equal('cfg' in p.items[0], false, 'a catalogue line is not touched');
    assert.deepEqual(b.calls().filter((c) => c[0] === 'adapter.publicItem').length, 1, 'publicItem is asked for the KC line only');
    assert.equal(p.editableState.pricing.engine, 'kc1');
    const drafts = b.run("JSON.stringify(items, (k, v) => (k === '_cfg' || k === '_kc') ? undefined : v)");
    assert.equal(drafts.includes('projectCost'), false);
  });

  it('the PDF is named by the quote number as is in KC mode (owner: no "Rev." label; the Agent and Workforce copies keep their rule); legacy keeps client name + last segment', () => {
    const b = makeEnv(); b.el('clientName').value = 'Juan Dela Cruz'; b.el('quoteNo').value = 'BKLUFB261119-001R1';
    assert.equal(b.run("quoteFileName('')"), 'Juan Dela Cruz - 001R1');
    b.kc(true);
    assert.equal(b.run("quoteFileName('')"), 'BKLUFB261119-001R1');
    b.el('quoteNo').value = 'BKMLFB261118-002R12'; assert.equal(b.run("quoteFileName('')"), 'BKMLFB261118-002R12');
    b.el('quoteNo').value = 'Q-2026-7'; assert.equal(b.run("quoteFileName('')"), 'Q-2026-7');
    b.el('quoteNo').value = 'BK/LU:1R2'; assert.equal(b.run("quoteFileName('')"), 'BK LU 1R2', 'characters a file name cannot hold are taken out');
    b.el('quoteNo').value = 'BKLUFB261119-001R3'; assert.equal(b.run("quoteFileName('Agent Copy')"), 'Juan Dela Cruz - 001R3 (Agent Copy)');
  });

  it('the printed header: in KC mode the doc layer\'s header (when it answers) replaces the letterhead block, with the quote number, the date and the copy tag; legacy and an empty answer keep the letterhead', () => {
    const b = makeEnv();
    b.ctx.buildLetterhead = (o) => ({ headerHTML: '<div>LETTERHEAD ' + o.docNumber + '</div>', printCSS: '' });
    b.ctx.document.head = { appendChild() {} };
    b.run('buildQuoteNo = function () {}'); b.el('quoteNo').value = 'BKLUFB261119-001R1'; b.el('quoteDate').value = '2026-11-19';
    b.answer('doc.header', (s) => '<div>FORMS ' + s.no + ' ' + s.date + ' [' + s.tags.join(',') + '] ' + s.co + '</div>');
    b.run('applyLetterheadHeader()'); assert.equal(b.el('lhPrintHeader').innerHTML, '<div>LETTERHEAD BKLUFB261119-001R1</div>', 'legacy: the hook is never asked');
    b.kc(true); b.run('applyLetterheadHeader()'); assert.equal(b.el('lhPrintHeader').innerHTML, '<div>FORMS BKLUFB261119-001R1 2026-11-19 [] BK</div>');
    b.ctx.document.body.classList.add('body-workforce'); b.run('applyLetterheadHeader()'); assert.match(b.el('lhPrintHeader').innerHTML, /\[WORKFORCE COPY — NO PRICES\]/);
    b.answer('doc.header', ''); b.run('applyLetterheadHeader()'); assert.equal(b.el('lhPrintHeader').innerHTML, '<div>LETTERHEAD BKLUFB261119-001R1</div>', 'no answer: the letterhead stays');
  });
});

describe('the approval wiring: the reason the layer gives forces the approval tick and the button; Mark all reviewed only while a review is open; the approval link is the app shell\'s window (QUOTE-APPROVAL-LINK-SPEC-2026-11-20), never the layer\'s; a legacy quote is never asked', () => {
  const fillVerify = (b) => { for (const id of ['quoteNo', 'clientName']) b.el(id).value = 'BKLUFB261119-001R1'; b.el('quoteDate').value = '2026-11-19'; b.run('waiveFlags = { salesperson: true, clientPhone: true, clientEmail: true }'); b.run(`items.push(${JSON.stringify(catalogueLine())})`); };

  it('reviewBlockReason() is the layer\'s approvalReason in KC mode and \'\' in legacy; the Verify & File row names the reason, ticks and locks the box, and the button reads "Send for approval (get the link)"', () => {
    const b = makeEnv(); fillVerify(b); b.answer('flow.approvalReason', 'the quote sells below its standard price'); b.answer('flow.reviewReason', '');
    b.run('DB = { products: [], categories: [], laborRoles: [], constants: {} }; globalThis.KC = { can: function (a) { return a === "review"; } };');
    assert.equal(b.run('reviewBlockReason()'), '', 'legacy: never asked');
    b.kc(true);
    assert.equal(b.run('reviewBlockReason()'), 'the quote sells below its standard price');
    b.run('buildVerifyModal()');
    const html = b.el('verifyBody').innerHTML;
    assert.match(html, /<input type="checkbox" id="reqApprovalCheck" checked disabled /); assert.match(html, /Needs the President's approval: the quote sells below its standard price/);
    assert.equal(b.el('fileBtn').textContent, 'Send for approval (get the link)');
    assert.equal(html.includes('markAllReviewedBtn'), false, 'a price reason is not cleared by "Mark all reviewed"');
    b.answer('flow.reviewReason', '1 line(s) need review: #1'); b.run('buildVerifyModal()');
    assert.ok(b.el('verifyBody').innerHTML.includes('markAllReviewedBtn'), 'a review is open and this role may clear it');
    b.run('KC.can = function () { return false; }; buildVerifyModal()'); assert.equal(b.el('verifyBody').innerHTML.includes('markAllReviewedBtn'), false, 'a role that may not review does not get the button');
    b.answer('flow.approvalReason', ''); b.answer('flow.reviewReason', ''); b.run('buildVerifyModal()');
    assert.match(b.el('verifyBody').innerHTML, /<input type="checkbox" id="reqApprovalCheck"\s+style/, 'nothing forces it: the box is free and unticked'); assert.equal(b.el('fileBtn').textContent, '📁 File Quotation');
  });

  it('fileQuotation: a forced approval can never reach QUOTE_FILED — it posts QUOTE_APPROVAL_REQUESTED with the approvalWhy envelope field (both modes), asks the layer for NO link panel (the shell owns it), and the badge reads Pending and is clickable in both modes', async () => {
    for (const kcOn of [true, false]) {
      const b = makeEnv(); fillVerify(b); b.run('DB = { products: [], categories: [], laborRoles: [], constants: {} }');
      b.answer('flow.approvalReason', 'a line needs review'); b.answer('flow.approvalRequired', { required: true, reasons: ['approve-all', 'review', 'review'] }); b.answer('flow.showApprovalLink', 1); b.kc(kcOn);
      b.run('doVerifyAndFile()');
      if (!kcOn) b.el('reqApprovalCheck').checked = true;   // legacy: the preparer's own "send to the president first" tick
      await b.run('fileQuotation()');
      const types = b.posted.map((p) => p.msg.type);
      assert.deepEqual(types, ['QUOTE_APPROVAL_REQUESTED'], kcOn ? 'KC' : 'legacy: only the preparer\'s own tick sends it for approval');
      const env = b.posted[0].msg;
      if (kcOn) {
        assert.equal(b.run('quoteStatus'), 'pending_approval'); assert.equal(b.el('filedBadge').textContent, '⏳ Pending Approval');
        assert.deepEqual(JSON.parse(JSON.stringify(env.approvalWhy)), { reasons: ['approve-all', 'review', 'review'], text: 'a line needs review', ticked: false }, 'KC: the layer\'s codes and sentence ride the envelope as the builder has them (the bridge sanitises)');
      } else {
        assert.deepEqual(JSON.parse(JSON.stringify(env.approvalWhy)), { reasons: [], text: '', ticked: true }, 'legacy: the layer is never asked for a reason; only the preparer\'s own tick is recorded');
        assert.equal(b.calls().some((c) => c[0] === 'flow.approvalRequired' || c[0] === 'flow.approvalReason'), false, 'legacy: the layer is never asked');
      }
      assert.equal('approvalWhy' in env.payload, false, 'approvalWhy is NOT part of the payload (it rides the envelope, like costSidecar)');
      assert.equal(b.calls().some((c) => c[0] === 'flow.showApprovalLink'), false, 'no link panel is asked of the layer in either mode: the app shell shows the link');
      assert.equal(b.el('filedBadge').style.cursor, 'pointer', 'the badge asks for the link again: clickable in both modes');
      assert.ok(b.posted.every((p) => p.origin === 'http://localhost'), 'every message is pinned to the origin');
    }
  });

  it('the badge click asks the app shell for the approval link (QB_SHOW_APPROVAL_LINK, both modes) only for a pending quote, naming the reopened doc and the number / client on the page; the layer\'s approval-covers answer stops the below-floor tick from coming back', () => {
    const b = makeEnv();
    const onclick = HTML.match(/id="filedBadge" onclick="([^"]*)"/)[1];
    const click = () => { b.posted.length = 0; vm.runInContext(onclick, b.ctx); return JSON.parse(JSON.stringify(b.posted.map((p) => ({ type: p.msg.type, payload: p.msg.payload, origin: p.origin })))); };   // plain objects: the page's own realm has its own prototypes
    b.el('quoteNo').value = 'BKLUFB261119-001R1'; b.el('clientName').value = 'Juan Cruz';
    for (const kcOn of [true, false]) {
      b.kc(kcOn);
      b.run("quoteStatus = 'draft'"); assert.deepEqual(click(), [], 'not pending: nothing is asked');
      b.run("quoteStatus = 'pending_approval'");
      assert.deepEqual(click(), [{ type: 'QB_SHOW_APPROVAL_LINK', origin: 'http://localhost',
        payload: { docId: null, collection: null, quoteNumber: 'BKLUFB261119-001R1', clientName: 'Juan Cruz' } }], kcOn ? 'KC' : 'legacy: the badge works in both modes (the old panel was KC-only)');
    }
    b.run("reopenSourceDocId = 'abc123XYZ'; reopenSourceCollection = 'bk_quotes'");
    assert.deepEqual(click()[0].payload.docId, 'abc123XYZ'); assert.deepEqual(click()[0].payload.collection, 'bk_quotes');
    b.kc(true); b.answer('flow.approvalCovers', true); assert.equal(b.run('approvalCoversNow()'), true);
    b.kc(false); assert.equal(b.run('approvalCoversNow()'), false);
  });
});

describe('the guided tour and Help in both modes; the per-device switch', () => {
  it('tourSkips: the website-family configurator step is skipped in KC mode and the cards step in legacy; KC mode says its own wording; the counter counts the steps that are shown', () => {
    const b = makeEnv();
    const steps = b.plain('TOUR_STEPS');
    const cfg = steps.find((s) => s.target === '#configPanel'), cards = steps.find((s) => s.target === '#d7Cards'), add = steps.find((s) => s.target === '#addItemsSection');
    const sk = (s) => b.run(`tourSkips(${JSON.stringify(s)})`);
    assert.equal(sk(cfg), false); assert.equal(sk(cards), true, 'legacy: the KC-only step is skipped');
    assert.equal(b.run(`tourBody(${JSON.stringify(add)})`), add.body);
    b.kc(true);
    assert.equal(sk(cfg), true); assert.equal(sk(cards), false);
    assert.equal(b.run(`tourBody(${JSON.stringify(add)})`), add.kcBody); assert.notEqual(add.kcBody, add.body);
    assert.equal(b.run('TOUR_STEPS.filter(x => !tourSkips(x)).length'), 20); b.kc(false); assert.equal(b.run('TOUR_STEPS.filter(x => !tourSkips(x)).length'), 20, '20 steps in either mode');
    assert.equal(b.run('tourTitle({ title: "a", kcTitle: "b" })'), 'a'); b.kc(true); assert.equal(b.run('tourTitle({ title: "a", kcTitle: "b" })'), 'b');
  });

  it('the device switch: the key is bkqb_kc_force; "off" writes 0, "office" removes it; the Help row shows only to whoever can use the configurators (live layer AND it is on for them, a KC quote is open, or this device turned it off)', () => {
    const b = makeEnv();
    assert.equal(b.run('kcDeviceMode()'), 'office');
    b.run("kcSetDeviceMode('off')"); assert.equal(b.store.get('bkqb_kc_force'), '0'); assert.equal(b.run('kcDeviceMode()'), 'off');
    b.run("kcSetDeviceMode('office')"); assert.equal(b.store.has('bkqb_kc_force'), false);
    const row = () => { b.el('helpKcDevice').style.display = 'x'; b.run('kcSyncHelp()'); return b.el('helpKcDevice').style.display; };
    assert.equal(row(), 'none', 'the layer is not live');
    b.run('D7.live = true'); assert.equal(row(), 'none', 'live, but off for this person and no KC quote open: nothing to switch');
    b.run('globalThis.KCLive = { allowsNew: function () { return true; } }'); assert.equal(row(), '', 'on for this person');
    b.run('KCLive.allowsNew = function () { return false; }; quoteEngine = "kc1"'); assert.equal(row(), '', 'a KC quote is open');
    b.run('quoteEngine = "legacy"; localStorage.setItem("bkqb_kc_force", "0")'); assert.equal(row(), '', 'this device turned it off and may want it back');
  });

  it('switching the device off while a blank quote is open puts that quote back on the old builder at once; a quote with lines keeps its engine', () => {
    const b = makeEnv(); b.run('D7.live = true; globalThis.KCLive = { allowsNew: function () { return localStorage.getItem("bkqb_kc_force") !== "0"; } }; quoteEngine = "kc1";');
    b.run("kcSetDeviceMode('off')"); assert.equal(b.run('quoteEngine'), 'legacy');
    const c = makeEnv(); c.run('D7.live = true; globalThis.KCLive = { allowsNew: function () { return localStorage.getItem("bkqb_kc_force") !== "0"; } }; quoteEngine = "kc1"; items.push(' + JSON.stringify(kcLine()) + ')');
    c.run("kcSetDeviceMode('off')"); assert.equal(c.run('quoteEngine'), 'kc1', 'quotes already made keep opening the way they were made');
  });
});

// ═══════════════════════════════════════════════ 3. ADDENDUM 1: names, words, defaults ═══════════════════════════════════════════════
describe('Addendum 1 (owner-approved): "Brilliance Steel" on screen, no prototype wording, the new-quote defaults', () => {
  const visibleSource = () => stripComments(HTML.replace(/<!--[\s\S]*?-->/g, ''));

  it('A7 and Addendum 2 B4: "Brilliance Steel", not "Brilliant Steel", in every user-visible string of the page — the two company pills, the commission hint, the toast, Help, What\'s New, the guided tour — and the legal name BRILLIANCE STEEL CORPORATION on the letterhead of a Brilliance Steel quotation (CO.BS)', () => {
    const src = visibleSource();
    assert.equal(/Brilliant\s+Steel|BRILLIANT/i.test(src), false, 'a user-visible "Brilliant Steel" is left: ' + (src.match(/.{40}(?:Brilliant\s+Steel|BRILLIANT).{40}/i) || [''])[0]);
    assert.equal((HTML.match(/⚙ Brilliance Steel<\/button>/g) || []).length, 2, 'the desktop and the mobile company pill');
    assert.ok(HTML.includes("showToast('Remove the configured lines first: a Brilliance Steel quote cannot carry them.','error')"));
    assert.ok(/\(never on Brilliance Steel\); your manual choice wins/.test(HTML));
    for (const id of ['coBS', 'mtbCoBS']) assert.ok(new RegExp(`id="${id}"[^>]*onclick="(mtb)?[sS]etCompany\\('BS'\\)"`).test(HTML), `the id and the code of ${id} are internal and unchanged`);
    assert.match(HTML, /QUOTE_COLL=\{ BK:'bk_quotes', BI:'bk_quotes', BS:'bs_quotes' \};/, 'bs_quotes and BS stay');
    assert.match(HTML, /code:'BS'/, 'the internal code BS is unchanged');
  });

  it('Addendum 2 B4: the Brilliance Steel letterhead says BRILLIANCE STEEL CORPORATION everywhere it names the company: the name, the signature title, the thank-you, the footer line and the top-bar logo; nothing else of the identity moved', () => {
    const b = makeEnv(), bs = b.plain('CO.BS');
    assert.equal(bs.name, 'BRILLIANCE STEEL CORPORATION'); assert.equal(bs.sig.title, 'President, Brilliance Steel Corporation'); assert.equal(bs.nav, '<span>BRILLIANCE</span> STEEL');
    assert.equal(bs.thanks, 'Thank you for considering Brilliance Steel Corporation. We are committed to quality steelworks delivered on time.');
    assert.equal(bs.creds, 'Brilliance Steel Corporation  •  SEC / BIR Registered  •  Pasig City, Metro Manila  •  0927 683 6300');
    assert.deepEqual([bs.code, bs.addr, bs.contact, bs.sig.name, bs.logo, bs.sub], ['BS', 'Pasig City, Metro Manila', '09276836300', 'GERALD CHAN', '', ''], 'the internal code, the address, the contact, the signatory and the empty logo are as they were');
    assert.equal(bs.pay, undefined, 'a Brilliance Steel quote never carries Barro\'s account');
    b.run("setCompany('BS')");                                                                   // what the page draws when the Brilliance Steel pill is pressed
    assert.equal(b.el('phName').textContent, 'BRILLIANCE STEEL CORPORATION'); assert.equal(b.el('sigTitle').textContent, 'President, Brilliance Steel Corporation');
    assert.equal(b.el('navLogo').innerHTML, '<span>BRILLIANCE</span> STEEL'); assert.match(b.el('pfThanks').textContent, /^Thank you for considering Brilliance Steel Corporation\./); assert.match(b.el('pfCreds').textContent, /^Brilliance Steel Corporation {2}•/);
    assert.equal(b.run('currentCo'), 'BS');
    for (const other of ['BK', 'BI']) { assert.equal(/Brilli/i.test(JSON.stringify(b.plain(`CO.${other}`))), false, other + ' never names it'); }
  });

  it('A10: no prototype wording anywhere a person can read it (the pages, Help, What\'s New, the tour): no "prototype", no "Prototype:" prefix, no "sample prices", no "made-up"', () => {
    const text = visibleSource().replace(/Object\.prototype/g, 'Object').replace(/\.prototype\b/g, '');
    assert.equal(/prototype/i.test(text), false, 'prototype wording: ' + (text.match(/.{40}prototype.{40}/i) || [''])[0]);
    assert.equal(/sample (material )?prices|made-up|made up costs?/i.test(text), false);
    assert.equal(/D7 prototype|\(prototype\)/i.test(HTML.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*\/\/[^\n]*/g, '')), false);
  });

  it('A10: new-quote defaults — 65 % down payment and a 6-month warranty on a KC quote (Barro Kitchens / Barro Industries), the live defaults (50 % down, the same 6-month warranty) on a legacy quote; balance in one payment after completion in both', () => {
    for (const [kcOn, dp] of [[true, '65'], [false, '50']]) {
      const b = makeEnv(); b.run(`D7.live = true; globalThis.KCLive = { allowsNew: function () { return ${kcOn}; } };`);
      b.run('clearForm()');
      assert.equal(b.run('quoteEngine'), kcOn ? 'kc1' : 'legacy');
      assert.equal(b.el('dpMode').value, dp, `down payment of a new ${kcOn ? 'KC' : 'legacy'} quote`);
      assert.equal(b.el('warrantyPlan').value, 'service6', 'the 12-month service warranty is the plan of every new quote');
      assert.equal(b.el('balMode').value, 'lump', 'the balance in one payment');
      assert.equal(b.run("getPricingFields().warrantyPlan"), 'service6');
    }
    assert.match(HTML, /<select id="warrantyPlan"[^>]*>\s*<option value="service6"/, 'the markup\'s own first (selected) plan is the 12-month service warranty');
    assert.match(HTML, /<option value="65" hidden>65% Down Payment<\/option>/, 'the 65 % option exists and is shown only in KC mode');
  });

  it('A10: a phone in KC mode (KC:L10) — the Verify & File footer wraps with File Quotation on the whole bottom row, the "Lead time" chip sits on its own line, the Save draft label has a background; EVERY rule is scoped to body.d7-on, so the old builder\'s layout is untouched', () => {
    const at = HTML.indexOf('/* KC:L10');
    assert.ok(at > 0, 'the KC:L10 block');
    const css = HTML.slice(at, HTML.indexOf('</style>', at)).replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] })).filter((r) => !r.sel.startsWith('@'));
    assert.ok(rules.length >= 5, 'five rules: the footer, its buttons, the file button, the lead chip and its text, the draft button');
    for (const r of rules) for (const s of r.sel.split(',')) assert.ok(s.trim().startsWith('body.d7-on '), `scoped to the new rules only: "${s.trim()}"`);
    const rule = (sel) => { const r = rules.find((x) => x.sel === sel); assert.ok(r, `a rule for ${sel}`); return r.body; };
    assert.match(css, /@media\(max-width:640px\)\{/, 'phone widths only for the layout rules');
    assert.match(rule('body.d7-on #verifyModal .modal-footer'), /flex-wrap:wrap/);
    assert.match(rule('body.d7-on #verifyModal .modal-footer .btn'), /flex:1 1 calc\(50% - 4px\)/);
    assert.match(rule('body.d7-on #verifyModal .modal-footer .btn'), /min-height:44px/, 'a thumb-sized target');
    assert.match(rule('body.d7-on #verifyModal #fileBtn'), /flex:1 1 100%/);
    assert.match(rule('body.d7-on #verifyModal #fileBtn'), /order:1/, 'File Quotation is the last row');
    assert.match(rule('body.d7-on #d7LeadChip'), /display:block/, 'the chip breaks onto its own line: next to the quality chip it was wider than a 360 px screen');
    assert.match(rule('body.d7-on #d7LeadChip .kc-q-lead'), /margin-left:0/);
    assert.match(rule('body.d7-on #verifyModal #saveDraftBtn'), /background:var\(--dark-blue\)/);
    // the draft button's rule is NOT inside the phone query (the label was invisible at every width)
    assert.ok(css.indexOf('#saveDraftBtn') >= 0 && css.indexOf('#saveDraftBtn') < css.indexOf('@media'), 'the Save draft background applies at every width');
    // the markup the rules address still exists
    for (const id of ['verifyModal', 'fileBtn', 'saveDraftBtn', 'd7LeadChip']) assert.ok(new RegExp(`id="${id}"`).test(HTML), `#${id} is in the page`);
  });
});

// ═══════════════════════════════════════════════ QA: one element id, one element ═══════════════
// The Materials price list (qb/kc/admin-d7.js) wrote id="plSearch" for its search box, the id the page's own Pricelist picker (the old modal) already has.  Once the President or Purchasing had opened the
// Materials list, document.getElementById('plSearch') (what the picker reads) answered the Materials screen's box, and typing in the picker no longer filtered it (549 rows stayed 549).
describe('QA: no element id written by the qb/ files is also written by the page', () => {
  const ids = (text) => { const out = new Set(); const re = /\bid=["']([A-Za-z][\w-]*)["']/g; let m; while ((m = re.exec(text))) out.add(m[1]); return out; };
  const QB_FILES = ['qb/kc/admin-d7.js', 'qb/kc/host-d7.js', 'qb/kc-live.js', 'qb/d7/d7-adapter.js', 'qb/d7/d7-doc.js', 'qb/d7/d7-flow.js', 'qb/d7/d7-pricing.js', 'qb/d7/d7-core.js'];
  it('every id the bridge and the screens write is theirs alone (the page and the qb/ files never share one)', () => {
    const page = ids(HTML);
    for (const f of QB_FILES) {
      const mine = ids(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      const both = [...mine].filter((x) => page.has(x));
      assert.deepEqual(both, [], `${f} writes id(s) the page already has: ${both.join(', ')}`);
    }
  });
  it('the Materials list search box has its own id and its handler listens for that one; the page\'s Pricelist picker keeps plSearch', () => {
    const adm = fs.readFileSync(path.join(ROOT, 'qb/kc/admin-d7.js'), 'utf8');
    assert.match(adm, /id="kcPlSearch"/); assert.match(adm, /e\.target\.id==='kcPlSearch'/);
    assert.equal(/id="plSearch"/.test(adm), false);
    assert.match(HTML, /<input id="plSearch" placeholder="Search the pricelist/);
  });
});

// ═══════════════════════════════════════════════ QA: the approval reason is read as a sentence ═══════════════
describe('QA: the Verify & File approval row (a whole sentence naming the lines and the reason) is not printed in capitals', () => {
  it('in KC mode the labels of the Verify rows are sentence case; the rule is scoped to body.d7-on, so the old builder\'s modal is untouched', () => {
    const at = HTML.indexOf('/* KC:L10');
    const css = HTML.slice(at, HTML.indexOf('</style>', at)).replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] })).filter((r) => !r.sel.startsWith('@'));
    const r = rules.find((x) => x.sel === 'body.d7-on #verifyModal .verify-val label');
    assert.ok(r, 'a rule for the labels inside the Verify rows');
    assert.match(r.body, /text-transform:none/); assert.match(r.body, /letter-spacing:normal/);
    // the sentence really sits in such a label (buildVerifyModal writes it inside .verify-val > label)
    assert.match(SCRIPT, /class="verify-val" style="margin-top:4px">\s*<label[^>]*>\s*<input type="checkbox" id="reqApprovalCheck"/);
  });
});

// ═══════════════════════════════════════════════ QA: the Photo column follows the photo link ═══════════════
describe('QA: linking, unlinking, deleting or reordering a photo redraws the Photo column of a new-rules quote (and only of one)', () => {
  for (const name of ['updatePhotoLink', 'deletePhoto', 'movePhotoUp', 'movePhotoDown']) {
    it(`${name}() redraws the items table when d7On(); the legacy path is unchanged (no extra call without d7On())`, () => {
      const src = stripComments(fnSource(name));
      assert.match(src, /if\(d7On\(\)\)\s*renderItems\(\)/, `${name} must call renderItems() for a quote that follows the new rules`);
      assert.equal((src.match(/renderItems\(\)/g) || []).length, 1, 'one redraw, and only behind the d7On() test');
    });
  }
  it('the Photo cell reads the quote\'s photos (so the redraw is what puts a linked photo in the cell)', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'qb/d7/d7-doc.js'), 'utf8');
    assert.match(doc, /function photoCell\(/); assert.match(doc, /quotePhotos/);
  });
});

// ═══════════════════════════════════════════════ Addendum 2 B5: What's New is held until the switch is on ═══════════════════════════════════════════════
describe('Addendum 2 B5: the configurators\' What\'s New entries (v51, and v52 the approval link, QUOTE-APPROVAL-LINK-SPEC-2026-11-20) show only while the configurators are on for this person, and a person who sees the builder with the switch off is never marked as having seen them', () => {
  const mk = (allow) => { const b = makeEnv(); b.run(`D7.live = true; globalThis.KCLive = { allowsNew: function () { return globalThis.__allow; } }; globalThis.__allow = ${allow};`); return b; };
  const switchTo = (b, allow) => b.run(`globalThis.__allow = ${allow}`);
  const list = (b) => b.el('helpWhatsNew').innerHTML;
  const vers = (b) => [...list(b).matchAll(/<span class="wn-ver">v(\d+)<\/span>/g)].map((m) => +m[1]);
  const dot = (b) => b.el('helpDot').classList.contains('show');
  const bannerText = (b) => (b.el('qbTutBanner').style.display === 'flex' ? b.el('qbTutBannerText').innerHTML : '');
  const seen = (b) => b.store.get('qbTutSeenVer') || null;

  it('static: the v51 and v52 entries are the two flagged kc:true (nothing else is), the version constant is 52, the helpers exist, and initUI measures the tutorial again once the switch has been read', () => {
    assert.match(SCRIPT, /const TUTORIAL_VERSION = 62;/);
    const wn = new Function(`${SCRIPT.slice(SCRIPT.indexOf('const WHATS_NEW = ['), SCRIPT.indexOf('\n];', SCRIPT.indexOf('const WHATS_NEW = [')) + 3)}\nreturn WHATS_NEW;`)();
    assert.deepEqual(wn.filter((e) => e.kc).map((e) => e.ver), [62, 61, 60, 59, 58, 57, 56, 55, 54, 53, 52, 51], 'only the Photo-column note, the photos-beside note, the photo-fallback note, the commission note, the 2026-12-17 repeats note, the 2026-12-17 photos/pages note, the withdraw note, the print note, the configurators\' entry, the approval-link entry, the warranty note and the President\'s figures note are held');
    assert.equal(wn.shift().ver, 62);
    assert.equal(wn.shift().ver, 61);
    assert.equal(wn.shift().ver, 60);
    assert.equal(wn.shift().ver, 59);
    assert.equal(wn.shift().ver, 58);
    assert.equal(wn.shift().ver, 57);
    assert.equal(wn[0].ver, 56); assert.equal(wn[1].ver, 55); assert.equal(wn[2].ver, 54); assert.equal(wn[3].ver, 53); assert.equal(wn[4].ver, 52); assert.equal(wn[5].ver, 51); assert.equal(wn[6].ver, 50); assert.equal(wn[6].kc, undefined);
    for (const f of ['kcWhatsNewOn', 'whatsNewList', 'tutorialVersion', 'tutMarkSeen']) assert.ok(SCRIPT.includes(`function ${f}(`), f);
    assert.match(fnSource('kcWhatsNewOn'), /KCLive\.allowsNew\(\)/, 'the one question the page already asks for a new quote');
    const ui = stripComments(fnSource('initUI')); assert.ok(ui.indexOf('kcAdoptEngineIfBlank()') > 0 && ui.indexOf('initTutorial()') > ui.indexOf('kcAdoptEngineIfBlank()'), 'initTutorial runs again after the switch was read');
    for (const fn of ['openHelpModal', 'startTour', 'initTutorial', 'dismissTutBanner']) assert.equal(/localStorage\.setItem\('qbTutSeenVer', String\(TUTORIAL_VERSION\)\)|localStorage\.setItem\('qbTutDismissedVer', String\(TUTORIAL_VERSION\)\)/.test(stripComments(fnSource(fn))), false, `${fn} no longer stores the constant: it stores the version the person can see`);
    assert.match(stripComments(fnSource('renderWhatsNew')), /whatsNewList\(\)/, 'the list is the filtered one');
  });

  it('switch OFF: the list ends at 50 (no v51 or v52, no word of the configurators), and the version people are measured against is 50', () => {
    const b = mk(false); b.run('initTutorial()');
    assert.deepEqual(vers(b)[0], 50); assert.equal(vers(b).includes(51), false, 'no v51 entry'); assert.equal(vers(b).includes(52), false, 'no v52 entry'); assert.equal(/seven tabs|configurator/i.test(list(b)), false, 'nothing about the configurators');
    assert.equal(b.run('tutorialVersion()'), 50); assert.equal(b.run('kcWhatsNewOn()'), false);
    assert.equal(b.run('whatsNewList().length'), b.run('WHATS_NEW.length') - 12);   // 51-62 are held while the switch is off
  });
  it('switch ON (kcMode "on", or "president" for the President, or the device force: all of them are KCLive.allowsNew()): the list starts at 52 and the version is 52', () => {
    const b = mk(true); b.run('initTutorial()');
    assert.equal(vers(b)[0], 62); assert.equal(vers(b)[1], 61); assert.equal(vers(b)[2], 60); assert.equal(vers(b)[3], 59); assert.ok(/seven tabs/.test(list(b))); assert.equal(b.run('tutorialVersion()'), 62); assert.equal(b.run('kcWhatsNewOn()'), true);
    assert.equal(b.run('whatsNewList().length'), b.run('WHATS_NEW.length'));
  });
  it('the question is asked of the live layer and nothing else: no layer (D7.live off), no KCLive, no allowsNew, one that throws, or one that says no: all of these hold the entry back', () => {
    const none = makeEnv(); none.run('initTutorial()'); assert.equal(none.run('kcWhatsNewOn()'), false); assert.equal(none.run('tutorialVersion()'), 50);
    const dead = mk(true); dead.run('D7.live = false'); assert.equal(dead.run('kcWhatsNewOn()'), false, 'the files did not load: the configurators are not on');
    const noFn = mk(true); noFn.run('globalThis.KCLive = {}'); assert.equal(noFn.run('kcWhatsNewOn()'), false);
    const boom = mk(true); boom.run('KCLive.allowsNew = function () { throw new Error("boom"); }'); assert.equal(boom.run('kcWhatsNewOn()'), false); assert.equal(boom.run('tutorialVersion()'), 50);
    const ro = mk(true); ro.run('KCLive.allowsNew = function () { return false; }'); assert.equal(ro.run('kcWhatsNewOn()'), false, 'prices not loaded / switch off / device off');
    const quirk = mk('"yes"'); assert.equal(quirk.run('kcWhatsNewOn()'), true, 'any truthy answer is a yes; the real allowsNew only ever answers a boolean');
  });

  it('a first-time user with the switch off gets the first-run banner and the dot as before; opening Help marks 50 as seen, never 51', () => {
    const b = mk(false); b.run('initTutorial()');
    assert.equal(dot(b), true, 'unseen: the gold dot'); assert.equal(b.el('qbTutBanner').style.display, 'none', 'owner 2026-11-20: no first-run banner (the demo stays under Help)');
    b.run('openHelpModal()');
    assert.equal(seen(b), '50', 'seen 50, not 51'); assert.equal(dot(b), false, 'the dot clears'); assert.equal(b.el('qbTutBanner').style.display, 'none');
    assert.equal(vers(b).includes(51), false, 'the Help list has no v51 while the switch is off');
  });
  it('the person who saw the builder with the switch off still gets the news once it is turned on: dot and the "updated" banner for 52, the list shows v52, and seeing it then marks 52', () => {
    const b = mk(false); b.run('initTutorial()'); b.run('openHelpModal()'); assert.equal(seen(b), '50'); b.run('closeHelpModal()');
    b.run('initTutorial()'); assert.equal(dot(b), false, 'switch still off: nothing new'); assert.equal(bannerText(b), '');
    switchTo(b, true); b.run('initTutorial()');
    assert.equal(dot(b), true, 'the switch is on: v52 is news'); assert.match(bannerText(b), /The quote builder was updated/); assert.equal(seen(b), '50', 'initTutorial does not mark anything as seen');
    assert.equal(vers(b)[0], 62);
    b.run('openHelpModal()'); assert.equal(seen(b), '62'); assert.equal(dot(b), false); assert.equal(b.el('qbTutBanner').style.display, 'none');
    b.run('initTutorial()'); assert.equal(dot(b), false, 'once seen, it stays seen'); assert.equal(bannerText(b), '');
  });
  it('the update banner and the Help button are measured against what the person can see: with the switch off and 50 seen, nothing is pending; a person who last saw 49 is told, and Dismiss is remembered for the version they could see', () => {
    const b = mk(false); b.store.set('qbTutSeenVer', '49'); b.run('initTutorial()');
    assert.equal(dot(b), true, 'seen 49 < 50'); assert.match(bannerText(b), /updated/);
    b.run('dismissTutBanner()'); assert.equal(b.store.get('qbTutDismissedVer'), '50', 'dismissed at 50, not 51'); assert.equal(b.el('qbTutBanner').style.display, 'none');
    b.run('initTutorial()'); assert.equal(bannerText(b), '', 'not shown again at 50'); assert.equal(dot(b), true, 'the dot stays until it is seen');
    switchTo(b, true); b.run('initTutorial()'); assert.match(bannerText(b), /updated/, 'dismissing 50 does not hide 52');
  });
  it('what a person has seen only grows: a person who saw 52 while it was on keeps 52 when it is switched off, and Help or the tour with the switch off never lowers it', () => {
    const b = mk(true); b.run('openHelpModal()'); assert.equal(seen(b), '62'); b.run('closeHelpModal()');
    switchTo(b, false); b.run('openHelpModal()'); assert.equal(seen(b), '62', 'never lowered to 50'); b.run('closeHelpModal()');
    b.run('initTutorial()'); assert.equal(dot(b), false);
    b.run('showTourStep = function () {}; startTour()'); assert.equal(seen(b), '62', 'the tour does not lower it either');
    b.run('endTour()');
    const t = mk(false); t.run('showTourStep = function () {}; startTour()'); assert.equal(seen(t), '50', 'the tour with the switch off marks 50, not 52'); assert.equal(dot(t), false);
    switchTo(t, true); t.run('initTutorial()'); assert.equal(dot(t), true, 'and 52 is still news the day it is on');
    const d = mk(true); d.run('dismissTutBanner()'); assert.equal(d.store.get('qbTutDismissedVer'), '62'); switchTo(d, false); d.run('dismissTutBanner()'); assert.equal(d.store.get('qbTutDismissedVer'), '62', 'a dismissal is not lowered either');
  });
  it('initTutorial is a pure function of the state it reads: run again after the switch is read, a banner that no longer applies goes away (it is never left showing)', () => {
    const b = mk(true); b.store.set('qbTutSeenVer', '49'); b.run('initTutorial()'); assert.match(bannerText(b), /updated/);
    b.store.set('qbTutSeenVer', '62'); b.run('initTutorial()'); assert.equal(b.el('qbTutBanner').style.display, 'none', 'seen 62 with the switch on: nothing to tell');
    b.store.set('qbTutSeenVer', '49'); b.run('initTutorial()'); assert.match(bannerText(b), /updated/); b.store.set('qbTutDismissedVer', '62'); b.run('initTutorial()'); assert.equal(b.el('qbTutBanner').style.display, 'none', 'dismissed at this version');
  });
  it('the Help list is redrawn every time Help opens, so it follows the switch as it is then (and the device row of Help, which can turn it off)', () => {
    const b = mk(true); b.run('initTutorial()'); assert.equal(vers(b)[0], 62);
    switchTo(b, false); b.run('openHelpModal()'); assert.equal(vers(b)[0], 50, 'off now: the v51 and v52 entries are gone from the list');
    switchTo(b, true); b.run('openHelpModal()'); assert.equal(vers(b)[0], 62);
  });
  it('the keys are the same (qbTutSeenVer, qbTutDismissedVer) and are never renamed or cleared by the gate', () => {
    for (const k of ['qbTutSeenVer', 'qbTutDismissedVer']) assert.ok(SCRIPT.includes(`'${k}'`), k);
    const b = mk(false); b.store.set('qbTutSeenVer', '44'); b.run('initTutorial()'); b.run('openHelpModal()'); assert.deepEqual([...b.store.keys()].filter((k) => /^qbTut/.test(k)).sort(), ['qbTutSeenVer']);
  });
});

// ═══════════════════════════════════════════════ Addendum 2 B2: the item code reaches the printed line only for a quote on the new rules ═══════════════════════════════════════════════
describe('Addendum 2 B2: the line block (with the item code at its start) is drawn in the print slot of a quote on the new rules, and a legacy quote never asks the document layer for one', () => {
  it('KC mode: the slot of each row is the doc layer\'s block; legacy: the old spec sheet, the hook is never called, no item code anywhere in the row', () => {
    const b = makeEnv();
    b.run(`items.push(${JSON.stringify(catalogueLine({ id: 'GR-LR-900', name: 'Lava rock griller' }))}); DB = { products: [], categories: [{id:'prep_washing',label:'Prep'}], laborRoles: [], constants: {} };`);
    b.answer('doc.printBlock', '<div class="kc-d d7-blk"><div class="kc-d-code">GR-LR-900</div><div class="kc-d-title">Lava rock griller</div></div>');
    b.run('renderItems()');
    assert.equal(b.calls().some((c) => c[0] === 'doc.printBlock'), false, 'legacy: the document layer is never asked for a block');
    assert.equal(/kc-d-code|d7-blk/.test(b.el('itemsTbody').innerHTML), false, 'legacy: no item code in the row');
    b.run("currentCo = 'BS'; quoteEngine = 'kc1'; D7.live = true"); b.run('renderItems()');
    assert.equal(b.calls().some((c) => c[0] === 'doc.printBlock'), false, 'Brilliance Steel: never');
    b.run("currentCo = 'BK'"); b.answer('doc.photoCell', ''); b.el('d7PhotoCol').checked = true; b.clear(); b.run('renderItems()');
    assert.ok(b.calls().some((c) => c[0] === 'doc.printBlock'), 'KC: the block is asked for');
    assert.match(b.el('itemsTbody').innerHTML, /<div class="print-only sheet-slot"><div class="kc-d d7-blk"><div class="kc-d-code">GR-LR-900<\/div><div class="kc-d-title">Lava rock griller<\/div><\/div><\/div>/, 'KC: the print slot holds it, so the Client preview, the A4 pages and every copy that clones the slot carry it');
    assert.equal((b.el('itemsTbody').innerHTML.match(/<th\b/g) || []).length, 0, 'no new header cell in the row');
    assert.equal((b.el('itemsThead').innerHTML.match(/<th\b/g) || []).length, 7, 'still seven columns: no column for the code');
  });
});

describe('Fable review 2026-11-20: filing never lies and never waits forever', () => {
  const code = stripComments(SCRIPT);
  const fileFn = code.slice(code.indexOf('async function fileQuotation(){'), code.indexOf('async function fileQuotation(){') + 600);
  it('F2: opened on its own page, File refuses with a plain message before anything is marked FILED', () => {
    assert.match(fileFn, /if\(window\.parent===window\)\{\s*showToast\('Filing needs the app[^']*','error'\);\s*return;\s*\}/);
    assert.ok(fileFn.indexOf('window.parent===window') < fileFn.indexOf('canFile') || fileFn.indexOf('canFile') < 0, 'the guard comes first');
  });
  it('F3: when the app fails to save a filed quote, the person is told (the bridge catch shows a toast, it does not only log)', () => {
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const i = app.indexOf("console.error('[QB bridge]', err);");
    assert.ok(i > 0); assert.match(app.slice(i, i + 400), /Notifs\.showToast\('The quote was NOT saved: '/);
  });
  it('F9: the quote-number reservation gives up after 8 s and falls back, so Verify & File cannot hang', () => {
    const r = code.slice(code.indexOf('async function reserveAtomicQnoSeq(){'), code.indexOf('async function fileQuotation(){'));
    assert.match(r, /Promise\.race\(\[\s*db\.runTransaction\(/); assert.match(r, /setTimeout\(\(\)=>rej\(new Error\('quote-number reservation timed out'\)\),8000\)/);
    assert.match(r, /\}catch\(e\)\{ console\.warn\('\[reserveAtomicQnoSeq\]',e\); \}/, 'a timeout lands in the existing fallback');
  });
});

describe('live test 2026-11-20: a reopened filing filed as a new revision takes the next revision number (owner Q65), never the same number again', () => {
  const code = stripComments(SCRIPT);
  const f = code.slice(code.indexOf('async function fileQuotation(){'), code.indexOf('const quotePayload = buildQuotePayload();', code.indexOf('async function fileQuotation(){')));
  it('the R suffix is bumped once, before the payload is built, only for a reopen filed as a revision (not for update in place)', () => {
    assert.match(f, /if\(reopenSourceDocId && !reopenAsRevisionFlag && fileMode!=='update' && !reopenWithdrawn\)\{[^\n]*\n\s*const _rq=document\.getElementById\('quoteNo'\); if\(_rq && _rq\.value\)\{ _rq\.value=bumpRevisionNo\(_rq\.value\); \}\s*reopenAsRevisionFlag=true;\s*\}/);
    assert.ok(f.indexOf('bumpRevisionNo') > f.indexOf('await reserveAtomicQnoSeq()'), 'after the number reservation');
  });
});

describe('live test 2026-11-20: "New" goes back to an automatic quote number (a reopened quote leaves the number on manual; the next quote must not reuse it)', () => {
  const code = stripComments(SCRIPT);
  const at = code.indexOf('function clearForm(){');
  const cf = code.slice(at, code.indexOf('\n}\n', at) + 2);
  it('static: clearForm resets qnoMode to auto (only when it is not auto already), immediately before buildQuoteNo — once', () => {
    assert.ok(at > 0 && cf.includes('dismissCalc();'), 'the slice is the whole function');
    assert.match(cf, /if\(typeof setQnoMode==='function' && qnoMode!=='auto'\) setQnoMode\('auto'\);\s*buildQuoteNo\(\);/);
    assert.equal((cf.match(/setQnoMode\('auto'\)/g) || []).length, 1);
    assert.ok(cf.indexOf("setQnoMode('auto')") < cf.indexOf('buildQuoteNo();'), 'the mode is reset before the number is built');
  });
  it('behaviour: a quote left on manual numbering is back on auto after New (button state and a freshly built number), and one that is already auto is left as it is', () => {
    const b = makeEnv(); b.run("setQnoMode('manual'); document.getElementById('quoteNo').value = 'BKLUFB261119-001R1'");
    assert.equal(b.run('qnoMode'), 'manual'); assert.equal(b.el('qnoBtnManual').classList.contains('active'), true);
    b.run('clearForm()');
    assert.equal(b.run('qnoMode'), 'auto', 'New puts the number back on auto');
    assert.equal(b.el('qnoBtnAuto').classList.contains('active'), true); assert.equal(b.el('qnoBtnManual').classList.contains('active'), false);
    assert.match(b.el('quoteNo').value, /^BKXXXX\d{6}-001R1$/, 'the number was built again');
    assert.notEqual(b.el('quoteNo').value, 'BKLUFB261119-001R1', 'the old number is not reused');
    const a = makeEnv(); a.run('clearForm()'); assert.equal(a.run('qnoMode'), 'auto'); assert.ok(a.el('quoteNo').value.length > 0, 'an auto quote still gets its number');
  });
});

describe('Fable review F5 (2026-11-20): a catalogue line added in KC mode keeps the price the calculator gave (basisUnitPrice), so a typed price is held against it; a legacy quote gets no such field', () => {
  const prod = (over = {}) => ({ id: 'PW-099', category: 'prep_washing', name: 'Per length table', formulaType: 'per_length', basePrice: 4217.5, unit: 'pc', specs: [], capitalMaterials: 0, capitalLabor: 0, defaultDimensions: { W: 1200, D: 600, H: 850 },
    formula: { baseLengthMm: 900, pricePerExtraMm: 3.5 }, ...over });
  const mk = (kc) => { const b = makeEnv(); b.ctx.priceCatalogItem = PC.priceCatalogItem; b.run("DB = { products: [], categories: [], laborRoles: [], constants: {} }; currentCatFilter = 'all';"); if (kc) b.kc(true); return b; };
  it('the one-tap path (a fixed product): KC mode records the calculator price on the line; legacy records nothing', () => {
    for (const kc of [true, false]) {
      const b = mk(kc); b.run(`addFixedItemDirect(${JSON.stringify(prod({ formulaType: 'fixed' }))})`);
      const it = b.plain('items[0]'); assert.ok(it.unitPrice > 0, 'priced by the calculator');
      if (kc) assert.equal(it.basisUnitPrice, it.unitPrice, 'KC: the calculator price is kept'); else assert.equal('basisUnitPrice' in it, false, 'legacy: the line is exactly what it was');
    }
  });
  it('the calculator path (a size-priced product): KC mode records the price the calculator gave, which is what the line was added at; legacy records nothing', () => {
    for (const kc of [true, false]) {
      const b = mk(kc); b.run(`selectedProduct = ${JSON.stringify(prod())}; dimsMm = { W: 1500, D: 600, H: 850 }; addItemFromCalc()`);
      const it = b.plain('items[0]'); assert.ok(it.unitPrice > 0, 'priced by the calculator');
      if (kc) assert.equal(it.basisUnitPrice, it.unitPrice, 'KC: the calculator price is kept'); else assert.equal('basisUnitPrice' in it, false, 'legacy: the line is exactly what it was');
    }
  });
  it('a calculator that gives no price (the pricing engine did not load) leaves no basis: the line is neutral, as before', () => {
    const b = makeEnv(); b.kc(true); b.run("DB = { products: [], categories: [], laborRoles: [], constants: {} }; currentCatFilter = 'all';");
    b.run(`addFixedItemDirect(${JSON.stringify(prod({ formulaType: 'fixed' }))})`);
    assert.equal(b.run('items[0].unitPrice'), 0); assert.equal('basisUnitPrice' in b.plain('items[0]'), false);
  });
  it('the stamp rides the payload and a reopen (it is not a cost: it is not stripped), and typing over the price leaves it alone', () => {
    const b = mk(true); b.run(`addFixedItemDirect(${JSON.stringify(prod({ formulaType: 'fixed' }))})`);
    const basis = b.run('items[0].basisUnitPrice');
    b.el('x').value = '100'; b.run("updatePrice(0, document.getElementById('x'))");
    assert.equal(b.run('items[0].unitPrice'), 100); assert.equal(b.run('items[0].priceManual'), true); assert.equal(b.run('items[0].basisUnitPrice'), basis, 'the calculator price stays');
    assert.equal(b.plain('buildQuotePayload().items[0].basisUnitPrice'), basis, 'it is in the payload');
    assert.equal('priceManual' in b.plain('buildQuotePayload().items[0]'), false, 'priceManual is still stripped (it rides the private sidecar)');
  });
});

describe('Fable review F15 (2026-11-20): a new quote and a new revision are dated the Manila day, not the UTC day', () => {
  // `new Date()` with no argument is a fixed instant inside the page's context (the real clock is never used)
  const at = (iso) => `(function(){ const R = Date; const FIXED = new R(${JSON.stringify(iso)}).getTime(); class D extends R { constructor(...a){ if(a.length===0) super(FIXED); else super(...a); } static now(){ return FIXED; } } globalThis.Date = D; })()`;
  const THREE_AM = '2026-11-19T19:00:00Z';                   // 03:00 on Nov 20 in Manila: Nov 19 in UTC
  it('manilaToday: Manila midnight is the day line (15:59:59 UTC is still the 19th there, 16:00:00 UTC is the 20th); without Intl it is UTC+8', () => {
    const b = makeEnv();
    assert.equal(b.run("manilaToday(new Date('2026-11-19T15:59:59Z'))"), '2026-11-19');
    assert.equal(b.run("manilaToday(new Date('2026-11-19T16:00:00Z'))"), '2026-11-20');
    assert.equal(b.run(`manilaToday(new Date('${THREE_AM}'))`), '2026-11-20', 'the owner\'s 3 AM run: the 20th, not the 19th');
    assert.equal(b.run("manilaToday(new Date('2026-12-31T16:30:00Z'))"), '2027-01-01', 'across a year end too');
    b.run('globalThis.Intl = undefined');
    assert.equal(b.run("manilaToday(new Date('2026-11-19T19:00:00Z'))"), '2026-11-20', 'no Intl: +8 hours');
    assert.equal(b.run("manilaToday(new Date('2026-11-19T15:59:59Z'))"), '2026-11-19', 'no Intl: one second before Manila midnight'); assert.equal(b.run("manilaToday(new Date('2026-11-19T16:00:00Z'))"), '2026-11-20', 'no Intl: Manila midnight (+7 would say the 19th, +9 would have said the 20th an hour earlier)');
    assert.equal(b.run("manilaToday(new Date('2026-11-19T15:00:00Z'))"), '2026-11-19', 'no Intl: an hour before (a +9 fallback would say the 20th)');
    assert.equal(/^\d{4}-\d{2}-\d{2}$/.test(b.run('manilaToday()')), true, 'no argument: now');
    assert.match(b.run("manilaToday(new Date('not a date'))"), /^\d{4}-\d{2}-\d{2}$/, 'an invalid date, or junk, is now (never "NaN-NaN-NaN")'); assert.match(b.run("manilaToday('2026-11-19')"), /^\d{4}-\d{2}-\d{2}$/);
  });
  it('a new quote (New): the date is the Manila day and the number carries it (…261120, not …261119)', () => {
    const b = makeEnv(); b.run(at(THREE_AM)); b.run('clearForm()');
    assert.equal(b.el('quoteDate').value, '2026-11-20'); assert.match(b.el('quoteNo').value, /^BKXXXX261120-001R1$/);
    assert.equal(b.el('projStart').value, '2026-11-20', 'the project start follows the quote date');
  });
  it('a new revision of a reopened quote is dated the Manila day too, and the number keeps its original date segment (only the R suffix moves)', () => {
    const b = makeEnv(); b.run(at(THREE_AM));
    b.run(`loadEditableState({ items: [], quoteNo: 'BKLUFB261118-004R1', quoteDate: '2026-11-18', sourceDocId: 'd1', sourceCollection: 'bk_quotes', pricing: {} }, { asRevision: true })`);
    assert.equal(b.el('quoteDate').value, '2026-11-20'); assert.equal(b.el('quoteNo').value, 'BKLUFB261118-004R2');
  });
  it('the number\'s own fallbacks, the customer / revision count and the project start use it as well', () => {
    const b = makeEnv(); b.run(at(THREE_AM));
    b.el('quoteDate').value = ''; b.run('buildQuoteNo()'); assert.match(b.el('quoteNo').value, /261120-001R1$/);
    assert.equal(b.run('getStartDate()'), '2026-11-20'); b.el('projStart').value = '2026-12-01'; assert.equal(b.run('getStartDate()'), '2026-12-01', 'a chosen start wins');
    assert.equal(b.run('addDays(null, 0).getDate()'), 20, 'addDays starts from the Manila day');
  });
  it('no UTC "today" is left in the builder: every new Date().toISOString().split(\'T\')[0] became manilaToday() (the two addDays(…) conversions are date arithmetic on a noon date, not "today")', () => {
    const code = stripComments(SCRIPT);
    assert.equal(/new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\]/.test(code), false);
    assert.equal(/t\.toISOString\(\)\.slice\(0,10\)/.test(code), false, 'the customer-number count compares the Manila day of a stored quote');
    assert.equal((code.match(/manilaToday\(/g) || []).length >= 10, true);
    assert.ok(code.includes("addDays(getStartDate(),getLeadDays()).toISOString().split('T')[0]"), 'the arithmetic on a noon date is as it was');
  });
});

describe('Fable review F10 (2026-11-20): when the switch allows this person but the prices did not load, the page says so', () => {
  const MSG = 'The configurators did not load. Tap Reload DB.';
  const kcLive = (b, failed) => b.run(`globalThis.KCLive = { failedForUser: function () { return ${failed}; } }; globalThis.__toasts = []; showToast = function (m, t) { __toasts.push([m, t]); }`);
  it('failed: the status line keeps the live-database words and adds the sentence; a toast says it once; nothing is changed when the load worked or the switch does not give this person the configurators', () => {
    const b = makeEnv(); kcLive(b, true); b.el('statusMsg').textContent = '✅ Live database — 183 products in 9 categories';
    assert.equal(b.run('kcNoticeIfFailed()'), true);
    assert.equal(b.el('statusMsg').textContent, '✅ Live database — 183 products in 9 categories — ⚠️ ' + MSG);
    assert.deepEqual(b.plain('__toasts'), [['⚠️ ' + MSG, 'error']]);
    const ok = makeEnv(); kcLive(ok, false); ok.el('statusMsg').textContent = 'live';
    assert.equal(ok.run('kcNoticeIfFailed()'), false); assert.equal(ok.el('statusMsg').textContent, 'live'); assert.deepEqual(ok.plain('__toasts'), []);
    const none = makeEnv(); none.run('globalThis.__t = []; showToast = function () { __t.push(1); }'); assert.equal(none.run('kcNoticeIfFailed()'), false, 'no KCLive at all (the files did not load): nothing to say'); assert.deepEqual(none.plain('__t'), []);
    const boom = makeEnv(); boom.run('globalThis.KCLive = { failedForUser: function () { throw new Error("x"); } }'); assert.equal(boom.run('kcNoticeIfFailed()'), false, 'never throws');
  });
  it('it is said after the live database is announced and before the catalogue is drawn (loadDatabase), and the sentence is the owner\'s', () => {
    const code = stripComments(SCRIPT);
    assert.ok(code.includes(`const KC_FAILED_MSG='${MSG}';`));
    const ld = code.slice(code.indexOf('async function loadDatabase(force)'), code.indexOf('function reloadDatabase()'));
    const i = ld.indexOf("setStatus('online',`✅ Live database"); assert.ok(i > 0);
    assert.ok(ld.indexOf('kcNoticeIfFailed();', i) > i && ld.indexOf('kcNoticeIfFailed();', i) < ld.indexOf('initUI();', i), 'after the status line, before initUI()');
    assert.equal((ld.match(/kcNoticeIfFailed\(\)/g) || []).length, 1, 'once: the fallback branches (the catalogue file, the embedded one) never reached the configurators');
  });
});

describe('Fable review F8 (2026-11-20): the three print buttons fold into one "📄 PDF ▾" menu in KC mode on a desktop; every action, id and handler is kept; legacy and phone are as before', () => {
  const bar = (HTML.match(/<div class="topbar-right">[\s\S]*?\n<\/div>\n/) || [''])[0];
  it('the markup: the menu button, then the list holding the three original buttons in their original order, ids and handlers', () => {
    assert.ok(bar.length > 500, 'found the bar');
    assert.match(bar, /<div class="pdf-menu no-print" id="pdfMenu">\s*<button class="btn btn-outline" id="btnPdfMenu" type="button" onclick="togglePdfMenu\(\)" aria-haspopup="true" aria-expanded="false" aria-controls="pdfMenuList"/);
    const list = (bar.match(/<div class="pdf-menu-list" id="pdfMenuList">([\s\S]*?)<\/div>/) || [])[1] || '';
    const btns = [...list.matchAll(/<button class="btn btn-outline" id="(\w+)" onclick="(\w+)\(\)"/g)].map((m) => m.slice(1));
    assert.deepEqual(btns, [['btnPrint', 'doPrint'], ['btnAgentPrint', 'doPrintAgent'], ['btnWorkforcePrint', 'doPrintWorkforce']]);
    assert.ok(list.includes('📄 Save PDF') && list.includes('🧾 Agent Copy') && list.includes('🛠 Workforce Copy'), 'the legacy labels are the buttons\' own text (the doc layer relabels the first in KC mode)');
    for (const id of ['btnHelp', 'btnNew', 'btnVerify']) assert.ok(bar.includes(`id="${id}"`), id + ' is still in the bar, outside the menu');
    assert.equal(/id="btnVerify"[\s\S]*id="pdfMenu"/.test(bar), true, 'Verify & File comes before the PDF menu');
    for (const fn of ['doPrint', 'doPrintAgent', 'doPrintWorkforce', 'togglePdfMenu', 'closePdfMenu']) assert.ok(new RegExp(`function ${fn}\\(`).test(SCRIPT), fn + ' is defined: no dead button');
  });
  it('the phone menu sheet keeps its own three rows, calling the same functions (nothing in it moved)', () => {
    const sheet = (HTML.match(/<div class="mtb-sheet" id="mtbSheet"[\s\S]*?<div class="mtb-divider">/) || [''])[0];
    for (const [id, fn] of [['', 'doPrint'], ['mtbAgentPrint', 'doPrintAgent'], ['mtbWorkforcePrint', 'doPrintWorkforce']]) assert.ok(sheet.includes(`onclick="mtbRun('${fn}')"`), fn);
    assert.ok(sheet.includes('📄 Save PDF'));
  });
  it('the CSS: wrapper and list are display:contents and the menu button hidden unless body.d7-on on a desktop (>= 769px), so the legacy bar and the phone bar draw exactly what they drew', () => {
    const css = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>'));
    assert.match(css, /\.pdf-menu,\.pdf-menu-list\{display:contents;\}\s*#btnPdfMenu\{display:none;\}/);
    const block = (css.match(/@media\(min-width:769px\)\{\s*body\.d7-on \.pdf-menu\{[\s\S]*?\n\}/) || [''])[0];
    assert.ok(block.length > 300, 'the desktop KC block');
    for (const sel of ['body.d7-on .pdf-menu{display:block;position:relative;}', 'body.d7-on #btnPdfMenu{display:inline-flex;}', 'body.d7-on .pdf-menu.open .pdf-menu-list{display:flex;}']) assert.ok(block.includes(sel), sel);
    assert.match(block, /body\.d7-on \.pdf-menu-list\{display:none;position:absolute;/);
    const outside = css.replace(block, '');
    assert.equal(/\.pdf-menu[^{]*\{[^}]*display:(block|flex|none)/.test(outside.replace('.pdf-menu,.pdf-menu-list{display:contents;}', '')), false, 'no other rule shows or hides the menu: only the desktop KC block');
    assert.ok(css.includes('.topbar-right .btn{display:none!important;}'), 'the phone rule that hides the bar buttons (the nested ones too) is still there');
  });
  it('the toggle: opens and closes the list, keeps aria-expanded true to it, puts the focus on the first item; Escape and a click anywhere else close it (a click on the button itself is the toggle\'s)', () => {
    const b = makeEnv(); const m = b.el('pdfMenu'), t = b.el('btnPdfMenu');
    let focused = null; b.el('btnPrint').focus = () => { focused = 'btnPrint'; }; t.focus = () => { focused = 'btnPdfMenu'; };
    const attrs = {}; t.setAttribute = (k, v) => { attrs[k] = v; };                              // the stub's setAttribute records nothing: this one does
    b.run('togglePdfMenu()'); assert.equal(m.classList.contains('open'), true); assert.equal(focused, 'btnPrint'); assert.equal(attrs['aria-expanded'], 'true', 'aria-expanded follows the menu: open');
    b.run('togglePdfMenu()'); assert.equal(m.classList.contains('open'), false); assert.equal(attrs['aria-expanded'], 'false', 'and closed');
    const click = (target) => (b.listeners.document.click || []).forEach((fn) => fn({ target }));
    const key = (k) => (b.listeners.document.keydown || []).forEach((fn) => fn({ key: k }));
    const inside = (id) => ({ closest: (sel) => (sel === '#' + id ? {} : null) });
    b.run('togglePdfMenu()'); click(inside('btnPdfMenu')); assert.equal(m.classList.contains('open'), true, 'the menu button\'s own click is left to the toggle');
    click(inside('btnPrint')); assert.equal(m.classList.contains('open'), false, 'a click on an item closes it (the item\'s own handler still runs: the capture listener does not stop the click)');
    b.run('togglePdfMenu()'); click({ closest: () => null }); assert.equal(m.classList.contains('open'), false, 'a click elsewhere closes it');
    b.run('togglePdfMenu()'); focused = null; key('Enter'); assert.equal(m.classList.contains('open'), true, 'other keys do nothing'); key('Escape'); assert.equal(m.classList.contains('open'), false); assert.equal(focused, 'btnPdfMenu', 'Escape gives the focus back');
    click({ closest: () => null }); key('Escape');
    assert.equal(b.run('typeof togglePdfMenu === "function" && (togglePdfMenu(false), true)'), true, 'a forced close is harmless');
  });
  it('the click listener is a capture listener (the Download PDF handler of the document layer stops its click, and the menu must still close), registered before the document layer\'s', () => {
    assert.match(stripComments(SCRIPT), /document\.addEventListener\('click',e=>\{\s*const m=document\.getElementById\('pdfMenu'\);[\s\S]*?closePdfMenu\(\);\s*\},true\);/);
  });
  it('the tour: the PDF step points at the menu button on a KC quote and at Save PDF on a legacy one, and both ids exist; its KC words name the menu and carry no "Rev. 1"', () => {
    const steps = vm.runInNewContext(`${SCRIPT.slice(SCRIPT.indexOf('const TOUR_STEPS = ['), SCRIPT.indexOf('\n];\n', SCRIPT.indexOf('const TOUR_STEPS = [')) + 3)}\nTOUR_STEPS`, {});
    const st = steps.find((x) => x.target === '#btnPrint');
    assert.equal(st.kcTarget, '#btnPdfMenu'); assert.ok(HTML.includes('id="btnPdfMenu"') && HTML.includes('id="btnPrint"'));
    assert.match(st.kcBody, /📄 PDF button opens a small menu/); assert.equal(/Rev\. 1/.test(st.kcBody + st.body), false); assert.match(st.kcBody, /named by its quote number and nothing else/);
    const b = makeEnv(); const sel = (kc) => { b.kc(kc); return b.run(`tourTargetSel(${JSON.stringify(st)})`); };
    assert.equal(sel(true), '#btnPdfMenu'); assert.equal(sel(false), '#btnPrint');
    assert.equal(b.run('tourTargetSel({ target: "#x" })'), '#x', 'a step without a KC target is unchanged');
    assert.match(stripComments(SCRIPT), /target=document\.querySelector\(tourTargetSel\(step\)\);/);
  });
  it('a mode flip redraws the screen links of the flow layer: d7SyncMode asks for flow.syncButtons when the quote changes between KC and legacy', () => {
    const b = makeEnv(); b.run('d7SyncMode(true)'); b.clear();
    b.kc(true); b.run('d7SyncMode()');
    assert.ok(b.calls().some((c) => c[0] === 'flow.syncButtons'), 'KC: the Estimator link is drawn');
    b.clear(); b.run('d7SyncMode()'); assert.equal(b.calls().some((c) => c[0] === 'flow.syncButtons'), false, 'no flip, no call');
    b.kc(false); b.clear(); b.run('d7SyncMode()'); assert.ok(b.calls().some((c) => c[0] === 'flow.syncButtons'), 'and it goes again when the quote is legacy');
  });
});

describe('Fable review F13 (2026-11-20): Help and the tour say what the page prints', () => {
  const printed = (HTML.match(/<div class="sig-role">([^<]*Approved by)<\/div>/) || [])[1];
  const help = (HTML.match(/<div class="d7-only" id="helpKcSection">[\s\S]*?<\/div>/) || [''])[0];
  it('the signature the page prints is "Reviewed & Approved by"; the KC Help and the v51 What\'s New entry name it the same way', () => {
    assert.equal(printed, 'Reviewed &amp; Approved by');
    assert.ok(help.includes(`The signatures read Prepared by, ${printed} and Client conforme.`), 'Help');
    const wn = new Function(`${SCRIPT.slice(SCRIPT.indexOf('const WHATS_NEW = ['), SCRIPT.indexOf('\n];', SCRIPT.indexOf('const WHATS_NEW = [')) + 3)}\nreturn WHATS_NEW;`)();
    const e51 = wn.find((x) => x.ver === 51).items.join(' ');
    assert.ok(e51.includes('the signatures read Prepared by, Reviewed & Approved by and Client conforme'), 'What\'s New');
    assert.equal(/Prepared by, Approved by/.test(help + e51), false, 'the old wording is gone');
  });
  it('the PDF is named by the quote number and nothing else: no "revision" in the file name wording and no "Rev. 1" anywhere in Help, the tour or What\'s New', () => {
    assert.equal(/named by its quote number and revision/.test(HTML), false);
    assert.ok(help.includes('named by its quote number and nothing else'));
    assert.equal(/"<quote no\.> Rev\. 1"|Rev\. 1"/.test(HTML), false);
  });
  it('the tutorial version is NOT bumped by these copy fixes (a bump would pop the "updated" banner for everyone on launch day); it moved to 52 only for the approval link (QUOTE-APPROVAL-LINK-SPEC-2026-11-20)', () => {
    assert.match(SCRIPT, /const TUTORIAL_VERSION = 62;/);
    const wn = new Function(`${SCRIPT.slice(SCRIPT.indexOf('const WHATS_NEW = ['), SCRIPT.indexOf('\n];', SCRIPT.indexOf('const WHATS_NEW = [')) + 3)}\nreturn WHATS_NEW;`)();
    assert.equal(wn[0].ver, 62); assert.equal(wn[1].ver, 61); assert.equal(wn[2].ver, 60); assert.equal(wn[3].ver, 59); assert.equal(wn.length, wn.filter((x, i, a) => a.findIndex((y) => y.ver === x.ver) === i).length);
  });
});

describe('owner Finalize Step 1 (2026-11-20): the standalone banner and the "every quote needs approval" switch', () => {
  it('the standalone page shows a "Preview only" banner (only when the page is its own parent)', () => {
    const code = stripComments(SCRIPT);
    assert.match(code, /if\(window\.parent===window && !document\.getElementById\('qbStandaloneBar'\)\)\{[^}]*b\.textContent='Preview only: quotes filed here are not saved\. Open the builder from Sales › Quote Builder\.'/);
  });
  it('Pricing settings has a President-only "Every quote needs the President\'s approval" checkbox that saves approveAll through KCLive.saveSwitch', () => {
    const A = fs.readFileSync(path.join(ROOT, 'qb/kc/admin-d7.js'), 'utf8');
    assert.match(A, /<input type="checkbox" style="[^"]*" data-approveall \$\{approveAllNow\(\)\?'checked':''\}/);
    assert.match(A, /await viaLive\('saveSwitch', \{ approveAll: !!on \}\);/);
    assert.match(A, /if\('approveall' in d\) return setApproveAll\(!!el\.checked\);/);
  });
});

describe('owner 2026-11-20 "Start at no discount": a new quote never pre-selects the month-pace discount; the calculator still shows the suggestion', () => {
  const code = stripComments(SCRIPT);
  it('PACE_AUTO_DISCOUNT is false and gates both places that used to pre-select (boot and New)', () => {
    assert.match(code, /const PACE_AUTO_DISCOUNT = false;/);
    assert.match(code, /if\(PACE_AUTO_DISCOUNT&&_sd\.live&&_sd\.tier>0&&_de&&\(_de\.value==='0'\|\|!_de\.value\)\) _de\.value=String\(_sd\.tier\);/);
    assert.match(code, /if\(PACE_AUTO_DISCOUNT&&_sd\.live&&_sd\.tier>0\)\{ const el=document\.getElementById\('discountPct'\); if\(el\) el\.value=String\(_sd\.tier\); \}/);
    assert.equal((code.match(/el\.value=String\(_sd\.tier\)|_de\.value=String\(_sd\.tier\)/g) || []).length, 2, 'no other place pre-selects it');
  });
  it('the hint stays: "Month pace: offer up to n% discount"', () => { assert.match(code, /Month pace: offer up to \$\{_sd\.tier\}% discount/); });
});

describe('owner 2026-11-20 "make the approved quote PDF one tap": a quote reopened as filed downloads at once; a change after filing asks to file again', () => {
  it('filedChangedSinceFiling: false right after the baseline, true after a price, quantity or client change, false again after a new baseline; never for a draft', () => {
    const b = makeEnv();
    b.run(`items.length = 0; items.push({ name: 'Prep table', qty: 1, unit: 'pc', unitPrice: 28500 }); quoteStatus = 'filed'; _filedBaseline = filedSig();`);
    assert.equal(b.run('filedChangedSinceFiling()'), false, 'nothing changed: one tap');
    b.run('items[0].unitPrice = 25000'); assert.equal(b.run('filedChangedSinceFiling()'), true, 'a price change');
    b.run('items[0].unitPrice = 28500'); assert.equal(b.run('filedChangedSinceFiling()'), false, 'back to as filed');
    b.run('items[0].qty = 2'); assert.equal(b.run('filedChangedSinceFiling()'), true, 'a quantity change');
    b.run('_filedBaseline = filedSig()'); assert.equal(b.run('filedChangedSinceFiling()'), false, 're-filed');
    b.run("quoteStatus = 'draft'"); assert.equal(b.run('filedChangedSinceFiling()'), false, 'a draft is gated by the old rule, not this one');
  });
  it('the baseline is taken when the quote is filed and when a filed quote is loaded, cleared by New; both PDF gates check it first', () => {
    const code = stripComments(SCRIPT);
    assert.match(code, /quoteStatus='filed';\s*filedAt=new Date\(\)\.toISOString\(\);\s*_filedBaseline=filedSig\(\);/);
    assert.match(code, /_filedBaseline = \(quoteStatus==='filed'\) \? filedSig\(\) : null;/);
    assert.match(code, /filedAt='';_filedBaseline=null;/);
    assert.match(code, /if\(filedChangedSinceFiling\(\)\)\{\s*showToast\('You changed this quote after it was filed\./);
    const doc = fs.readFileSync(path.join(ROOT, 'qb/d7/d7-doc.js'), 'utf8');
    assert.ok(doc.indexOf("filedChangedSinceFiling()") > 0 && doc.indexOf("filedChangedSinceFiling()") < doc.indexOf("quoteStatus !== 'filed'"), 'the KC gate checks for changes first');
  });
  it('the app reopens a filed (or approved) quote as filed, never one waiting for or refused approval', () => {
    const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    // (QUOTE-PRESIDENT-FIGURES-SPEC 2.3: the preparation moved into window.qbStateForDoc, which reopenQuoteFromDoc and the review page's engine frame both call; a pending quote has status 'pending_approval', so it is never stamped)
    assert.match(app, /if \(!state\.filedAt && q\.status === 'filed' && !\['pending_review', 'returned', 'rejected'\]\.includes\(appr\)\)/);
    assert.match(app, /window\._qbReopenState = await window\.qbStateForDoc\(collection, id, q\);/);
    assert.match(app, /const t = q\.approvedAt \|\| q\.filedAt \|\| q\.createdAt;/);
  });
});
