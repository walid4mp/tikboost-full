/**
 * TIKBOZ v1.6 — e-mail delivery fix (root cause: Brevo HTTP 400 "email is not valid in to").
 * Part A runs the REAL mailer with `fetch` replaced by a recorder (what we send to Brevo + what we log).
 * It does NOT prove inbox delivery: that is the live test with the real key (see the final report).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

process.env.EMAIL_PROVIDER = 'brevo';
process.env.EMAIL_API_KEY = 'xkeysib-TEST-v16-SECRET';
process.env.MAIL_FROM = 'TIKBOZ Security <security@whsto.com>';
process.env.NODE_ENV = 'test';
const origLoad = Module._load;
Module._load = function patched(request, ...rest) {
  if (request === 'dotenv') { try { return origLoad.call(this, request, ...rest); } catch (e) { if (e.code === 'MODULE_NOT_FOUND') return { config() {} }; throw e; } }
  return origLoad.call(this, request, ...rest);
};

const addr = require('../src/utils/emailAddress');
const mailer = require('../src/services/mailer.service');

const realFetch = global.fetch;
const logs = [];
mailer.setEmailLogger(async (e) => { logs.push(e); });
function stubFetch(handler) {
  const calls = [];
  global.fetch = async (url, init) => { calls.push({ url, body: init && init.body ? JSON.parse(init.body) : null }); return handler(calls.length); };
  return calls;
}
const brevoOk = () => ({ ok: true, status: 201, text: async () => JSON.stringify({ messageId: '<ok@brevo>' }) });
const brevo400 = () => ({ ok: false, status: 400, text: async () => JSON.stringify({ code: 'invalid_parameter', message: 'email is not valid in to' }) });
test.afterEach(() => { global.fetch = realFetch; logs.length = 0; });

test('A1. input cleaning: invisible direction marks removed, Arabic/Persian digits -> ASCII, Unicode rejected for new accounts', () => {
  assert.equal(addr.cleanEmailInput('‏ali.b@gmail.com‎ '), 'ali.b@gmail.com');
  assert.equal(addr.cleanEmailInput('ali١٢٣@gmail.com'), 'ali123@gmail.com');
  assert.equal(addr.cleanEmailInput('ali۴۵@gmail.com'), 'ali45@gmail.com');
  assert.equal(addr.isDeliverableAddress('ali123@gmail.com'), true);
  assert.equal(addr.isDeliverableAddress('محمد@gmail.com'), false);
  assert.equal(addr.addressProblem('محمد@gmail.com'), 'NON_ASCII');
  assert.equal(addr.isDeliverableAddress('a..b@gmail.com'), false);
  assert.equal(addr.isDeliverableAddress('ab@gmail'), false);
  assert.equal(addr.maskEmail('walid.b@gmail.com'), 'wa***@g***.com');
});

test('A2. stored address with invisible marks: the e-mail goes to the clean address and is logged SENT (no code in the log)', async () => {
  await mailer.initMailer();
  const calls = stubFetch(() => brevoOk());
  await mailer.sendPasswordResetCode('ali‎@gmail.com', '123456', 10, { userId: 'u1', refType: 'PasswordResetToken', refId: 't1' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.to, [{ email: 'ali@gmail.com' }]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, 'SENT');
  assert.equal(logs[0].purpose, 'PASSWORD_RESET');
  assert.equal(logs[0].refId, 't1');
  assert.ok(!JSON.stringify(logs[0]).includes('123456'), 'the code is never logged');
  assert.ok(!JSON.stringify(logs[0]).includes('ali@gmail.com'), 'the full address is never logged');
});

test('A3. stored address with Arabic digits: NOT guessed, no provider call, SKIPPED + INVALID_RECIPIENT, caller gets an error', async () => {
  await mailer.initMailer();
  const calls = stubFetch(() => brevoOk());
  await assert.rejects(() => mailer.sendPasswordResetCode('ali١٢@gmail.com', '654321', 10, { refType: 'PasswordResetToken', refId: 't2' }), (e) => e.emailErrorCode === 'INVALID_RECIPIENT');
  assert.equal(calls.length, 0, 'a code is never sent to a guessed mailbox');
  assert.equal(logs[0].status, 'SKIPPED');
  assert.equal(logs[0].errorCode, 'INVALID_RECIPIENT');
});

test('A4. Brevo 400 "email is not valid in to" is classified INVALID_RECIPIENT, logged FAILED, and thrown (no fake success)', async () => {
  await mailer.initMailer();
  stubFetch(() => brevo400());
  await assert.rejects(() => mailer.sendVerificationCode('valid.but.rejected@example.com', '111222', 10, { userId: 'u3' }), (e) => e.emailErrorCode === 'INVALID_RECIPIENT');
  assert.equal(logs[0].status, 'FAILED');
  assert.equal(logs[0].errorCode, 'INVALID_RECIPIENT');
  assert.ok(!logs[0].errorMessage.includes('valid.but.rejected@example.com'), 'addresses are removed from provider messages');
});

test('A5. provider down (HTTP 503) -> PROVIDER_UNAVAILABLE; bad key (401) -> PROVIDER_AUTH', async () => {
  assert.equal(mailer.classifyEmailError(Object.assign(new Error('x'), { providerStatus: 503 })).code, 'PROVIDER_UNAVAILABLE');
  assert.equal(mailer.classifyEmailError(Object.assign(new Error('x'), { providerStatus: 401 })).code, 'PROVIDER_AUTH');
  assert.equal(mailer.classifyEmailError(Object.assign(new Error('x'), { providerStatus: 429 })).code, 'PROVIDER_RATE_LIMIT');
  assert.equal(mailer.classifyEmailError(Object.assign(new Error('x'), { code: 'EMAIL_PROVIDER_NOT_READY' })).code, 'NOT_CONFIGURED');
});

test('A6. the template: logo, title, code, validity, security advice, "not you?" warning, AR + EN', () => {
  const { html, text } = mailer.renderCodeEmail({ titleAr: 'إعادة تعيين كلمة المرور', titleEn: 'Password reset', introAr: 'x', introEn: 'y', code: '482913', ttlMin: 10 });
  for (const needle of ['tikboz-icon-192.png', 'إعادة تعيين كلمة المرور', 'Password reset', '482913', '10 دقيقة', 'مرة واحدة فقط', 'لن يطلبه منك', 'إن لم تطلب', 'Valid for 10 minutes']) {
    assert.ok(html.includes(needle) || text.includes(needle), `missing: ${needle}`);
  }
});
