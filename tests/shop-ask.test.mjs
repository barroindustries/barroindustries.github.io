// The "Ask us" chat of the shop while the assistant is off (shop/ask.js): fixed questions, one at a time, that never claim a person is typing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const Ask = createRequire(import.meta.url)('../shop/ask.js');
const run = (chat, ...lines) => lines.map((l) => chat.hear(l)).pop();
const DETAILS = ['Ana Sample', '0917 555 0123', 'ana@example.com', 'Imus'];

test('asks one thing at a time, then shows what will be sent', () => {
  const c = Ask.start({}); assert.equal(c.step, 'need'); assert.ok(c.hello().chips.length >= 3);
  assert.equal(c.hear('Pa-quote po ng prep table 1.8m').say.length, 1); assert.equal(c.step, 'name');
  assert.equal(c.hear(DETAILS[0]).say.length, 1); assert.equal(c.step, 'mobile');
  c.hear(DETAILS[1]); assert.equal(c.step, 'email'); c.hear(DETAILS[2]); assert.equal(c.step, 'city');
  const last = c.hear(DETAILS[3]); assert.equal(last.card, true); assert.equal(c.step, 'ready');
  assert.deepEqual(c.draft(), { message: 'Pa-quote po ng prep table 1.8m', name: 'Ana Sample', mobile: '0917 555 0123', email: 'ana@example.com', city: 'Imus' });
});
test('takes the detail out of the way people say it', () => {
  const c = Ask.start({}); run(c, 'Kailangan ko ng lababo', 'Ako po si Ana Sample', 'eto po 0917-555-0123 po', 'ana@example.com po.', 'Sa Imus po');
  assert.deepEqual(Object.values(c.draft()).slice(1), ['Ana Sample', '0917-555-0123', 'ana@example.com', 'Imus']);
  const e = Ask.start({}); run(e, 'I need a sink', "I'm Ben Sample"); assert.equal(e.draft().name, 'Ben Sample');
  const n = Ask.start({}); run(n, 'I need a sink', 'Simon Isidro'); assert.equal(n.draft().name, 'Simon Isidro');
});
test('a wrong number or email is asked again, never kept', () => {
  const c = Ask.start({}); run(c, 'sink po', 'Ana Sample'); const r = c.hear('0917 555'); assert.equal(c.step, 'mobile'); assert.match(r.say[0], /number/);
  c.hear('09175550123'); c.hear('ana@example'); assert.equal(c.step, 'email'); assert.equal(c.draft().email, undefined);
});
test('a bare question gets its answer and is not taken as the message; a question with an item is both', () => {
  const c = Ask.start({}); const r = c.hear('magkano po'); assert.equal(c.step, 'need'); assert.match(r.say[0], /quotation/); assert.equal(c.draft().message, '');
  const q = c.hear('magkano 3 burner stove'); assert.match(q.say[0], /quotation/); assert.equal(c.step, 'name'); assert.equal(c.draft().message, 'magkano 3 burner stove');
  const m = c.hear('Saan po kayo?'); assert.match(m.say[0], /Metro Manila/); assert.equal(c.step, 'name'); assert.equal(c.draft().name, undefined); assert.equal(c.draft().message, 'magkano 3 burner stove');
});
test('anything more about the job, typed in the middle or at the end, is kept', () => {
  const c = Ask.start({}); run(c, 'Kailangan ko ng hood', 'May kasama po ba yung installation sa mall?'); assert.equal(c.step, 'name');
  run(c, ...DETAILS); const r = c.hear('Pakisama rin po ang ducting'); assert.equal(r.card, true); assert.equal(c.draft().message.split('\n').length, 3);
});
test('every button works, and each answer has no price, no address and no promise', () => {
  Ask.FAQ.forEach((f) => { const c = Ask.start({}), r = c.hear(f.chip); assert.equal(r.say.length, 2, f.chip); assert.equal(c.draft().message, ''); f.say.forEach((x) => assert.doesNotMatch(x, /₱|php|peso|capricorn|valenzuela|quezon|caloocan|guarantee/i)); });
});
test('answers in the language the visitor writes', () => {
  const e = Ask.start({}); assert.equal(e.hear('I need a sink for my restaurant').say[0], 'Noted. What is your name?');
  const t = Ask.start({}); assert.match(t.hear('Kailangan ko po ng sink').say[0], /po/);
});
test('details typed before are offered, not asked again, and can be changed', () => {
  const saved = { name: 'Ana Sample', mobile: '09175550123', email: 'ana@example.com', city: 'Imus' };
  const c = Ask.start(saved), r = c.hear('Need ko po ng rack'); assert.equal(r.known, true); assert.deepEqual(r.chips, ['Yes', 'Change them']); assert.equal(c.hear('Yes').card, true);
  const d = Ask.start(saved); run(d, 'Need ko po ng rack', 'Change them'); assert.equal(d.step, 'name'); assert.equal(d.draft().name, undefined);
  const b = Ask.start({ ...saved, mobile: '12345' }); b.hear('Need ko po ng rack'); assert.equal(b.step, 'mobile', 'a bad saved number is asked again');
});
test('one detail can be changed from the summary', () => {
  const c = Ask.start({}); run(c, 'rack po', ...DETAILS); assert.equal(c.change('email').say.length, 1); assert.equal(c.step, 'email');
  assert.equal(c.hear('new@example.com').card, true); assert.equal(c.draft().email, 'new@example.com'); assert.equal(c.draft().name, 'Ana Sample');
});
test('after sending it gives the reference and says how the team replies', () => {
  const c = Ask.start({}); run(c, 'rack po', ...DETAILS); const r = c.sent('BI-1'); assert.match(r.say.join(' '), /BI-1.*Monday to Saturday/); assert.match(c.hear('may dagdag po ako').say.pop(), /0927 683 6300/);
});
test('the page says it is automatic and loads the questions before the chat', () => {
  const html = fs.readFileSync(new URL('../shop/index.html', import.meta.url), 'utf8'), js = fs.readFileSync(new URL('../shop/chat.js', import.meta.url), 'utf8');
  assert.ok(html.indexOf('/shop/ask.js') > 0 && html.indexOf('/shop/ask.js') < html.indexOf('/shop/chat.js')); assert.match(js, /Automatic chat\. Our team reads your message and replies\./); assert.doesNotMatch(js, /A person reads this and replies/);
});
