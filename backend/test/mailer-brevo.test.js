/**
 * Brevo request-format tests. `fetch` is replaced by a recorder, so these tests prove WHAT the server sends to
 * Brevo (URL, api-key header, sender, recipient, code, branding, no secret leakage). They do NOT prove that Brevo
 * accepts the key / the sender domain or that the message reaches an inbox: that needs the real key and network.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const KEY = 'xkeysib-TEST-0123456789abcdef-SECRET';
process.env.EMAIL_PROVIDER = 'brevo';
process.env.EMAIL_API_KEY = KEY;
process.env.MAIL_FROM = 'TIKBOZ Security <security@whsto.com>';
process.env.NODE_ENV = 'test';

// `dotenv` is not installed in this sandbox: use a no-op only when the real package is missing.
const origLoad = Module._load;
Module._load = function patched(request, ...rest) {
  if (request === 'dotenv') { try { return origLoad.call(this, request, ...rest); } catch (e) { if (e.code === 'MODULE_NOT_FOUND') return { config() {} }; throw e; } }
  return origLoad.call(this, request, ...rest);
};

const mailer = require('../src/services/mailer.service');
const realFetch = global.fetch;
const realLog = console.log; const realWarn = console.warn;

function stubFetch(handler) {
  const calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null }); return handler(url, init, calls.length); };
  return calls;
}
const ok = (json = { messageId: '<abc@brevo>' }) => ({ ok: true, status: 201, text: async () => JSON.stringify(json) });
test.afterEach(() => { global.fetch = realFetch; console.log = realLog; console.warn = realWarn; });

test('verification e-mail: exact Brevo request (endpoint, api-key header, sender, recipient, code)', async () => {
  await mailer.initMailer();
  assert.equal(mailer._internals.providerReady, true);
  const calls = stubFetch(() => ok());
  const res = await mailer.sendVerificationCode('user@example.com', '482913', 10);
  assert.deepEqual(res, { delivered: true, provider: 'brevo', id: '<abc@brevo>' });
  assert.equal(calls.length, 1);
  const { url, init, body } = calls[0];
  assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['api-key'], KEY, 'Brevo authenticates with the api-key header');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers.Authorization, undefined, 'no Bearer header for Brevo');
  assert.deepEqual(body.sender, { email: 'security@whsto.com', name: 'TIKBOZ Security' });
  assert.deepEqual(body.to, [{ email: 'user@example.com' }]);
  assert.match(body.subject, /^TIKBOZ/);
  assert.ok(body.htmlContent.includes('482913') && body.textContent.includes('482913'), 'the code is in both HTML and text parts');
  assert.ok(body.htmlContent.includes('10') && body.textContent.includes('10 دقيقة'), 'validity period is shown');
  assert.equal(Object.keys(body).sort().join(), 'htmlContent,sender,subject,textContent,to');
});

test('all three templates are branded TIKBOZ (bilingual) and contain no old brand name', async () => {
  await mailer.initMailer();
  const calls = stubFetch(() => ok());
  await mailer.sendVerificationCode('a@example.com', '111111', 10);
  await mailer.sendPasswordResetCode('a@example.com', '222222', 15);
  await mailer.sendAccountDeletionCode('a@example.com', '333333', 10);
  assert.equal(calls.length, 3);
  for (const { body } of calls) {
    const all = `${body.subject}\n${body.htmlContent}\n${body.textContent}`;
    assert.ok(all.includes('TIKBOZ'));
    assert.ok(all.includes('WHSTO'));
    assert.ok(!/tik\s*boost|tikboost/i.test(all), 'old brand must not appear in any e-mail');
    assert.match(body.htmlContent, /[؀-ۿ]/, 'Arabic part present');
    assert.match(body.textContent, /Valid for \d+ minutes/, 'English part present');
  }
  assert.deepEqual(calls.map((c) => c.body.subject.split('—')[1].trim().split(' / ')[1]), ['Verification code', 'Password reset code', 'Account deletion code']);
});

test('a Brevo error response becomes EMAIL_SEND_HTTP_ERROR and never leaks the API key', async () => {
  await mailer.initMailer();
  stubFetch(() => ({ ok: false, status: 401, text: async () => JSON.stringify({ code: 'unauthorized', message: 'Key not found' }) }));
  await assert.rejects(mailer.sendVerificationCode('a@example.com', '123456', 10), (e) => {
    assert.equal(e.code, 'EMAIL_SEND_HTTP_ERROR'); assert.equal(e.providerStatus, 401);
    assert.ok(!e.message.includes(KEY), 'error message must not contain the key');
    assert.ok(!e.message.includes('123456'), 'error message must not contain the one-time code');
    return true;
  });
  stubFetch(() => { throw new TypeError('fetch failed'); }); // network down: surfaces to the caller, which cleans up the OTP
  await assert.rejects(mailer.sendVerificationCode('a@example.com', '123456', 10), /fetch failed/);
});

test('startup logs redact the key; a missing key leaves the provider not ready and sends nothing', async () => {
  const lines = [];
  console.log = (...a) => lines.push(a.join(' ')); console.warn = (...a) => lines.push(a.join(' '));
  await mailer.initMailer();
  assert.ok(lines.some((l) => l.includes('provider=brevo')));
  assert.ok(lines.every((l) => !l.includes(KEY)), 'the full key never appears in logs');

  const env = require('../src/config/env');
  const saved = env.EMAIL_API_KEY; env.EMAIL_API_KEY = '';
  try {
    await mailer.initMailer();
    assert.equal(mailer._internals.providerReady, false);
    const calls = stubFetch(() => ok());
    await assert.rejects(mailer.sendVerificationCode('a@example.com', '123456', 10), (e) => e.code === 'EMAIL_PROVIDER_NOT_READY');
    assert.equal(calls.length, 0, 'nothing is sent without a configured provider');
  } finally { env.EMAIL_API_KEY = saved; await mailer.initMailer(); }
});

test('sender parsing and HTML escaping of the code', () => {
  const env = require('../src/config/env');
  const saved = env.MAIL_FROM;
  try {
    env.MAIL_FROM = 'TIKBOZ Security <security@whsto.com>';
    assert.deepEqual(mailer.parseFrom(), { name: 'TIKBOZ Security', email: 'security@whsto.com' });
    env.MAIL_FROM = '"TIKBOZ Security" <security@whsto.com>';
    assert.deepEqual(mailer.parseFrom(), { name: 'TIKBOZ Security', email: 'security@whsto.com' });
    env.MAIL_FROM = 'security@whsto.com';
    assert.deepEqual(mailer.parseFrom(), { name: 'TIKBOZ Security', email: 'security@whsto.com' });
  } finally { env.MAIL_FROM = saved; }
  const { html } = mailer.renderCodeEmail({ titleAr: 'ع', titleEn: 'T', introAr: 'ع', introEn: 'I', code: '<img src=x onerror=alert(1)>', ttlMin: 5 });
  assert.ok(!html.includes('<img src=x'), 'markup in the code is escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the code is shown as text');
  // the only image is the TIKBOZ logo served by whsto.com
  assert.deepEqual(html.match(/<img [^>]*>/g).map((t) => /src="([^"]+)"/.exec(t)[1]), ['https://whsto.com/assets/img/tikboz-icon-192.png']);
});
