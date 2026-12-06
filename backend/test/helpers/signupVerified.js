/**
 * Helper for the real-app integration tests (they need the real dependencies and a database, like before).
 *
 * Since TIKBOZ, POST /api/auth/signup no longer returns tokens: the account is created UNVERIFIED and a one-time
 * code is e-mailed. This helper captures that code in-process (it wraps the mailer, so no inbox / Brevo is needed),
 * completes POST /api/auth/verify-email and returns the shape the old single-step signup had
 * ({ response, body } with user / accessToken / refreshToken), so existing tests keep their structure.
 */
const mailer = require('../../src/services/mailer.service');

const codes = new Map();
if (!mailer.__captureInstalled) {
  mailer.sendVerificationCode = async (to, code) => {
    codes.set(String(to).trim().toLowerCase(), String(code));
    return { delivered: true, provider: 'test-capture' };
  };
  mailer.__captureInstalled = true;
}

const verificationCodeFor = (email) => codes.get(String(email).trim().toLowerCase());

/** `api(path, init)` is the calling test file's own fetch helper: it returns { response, body }. */
async function signupVerified(api, payload) {
  // `clientFeatures` = what the current app declares (older app versions are asked to update, see requireEmailOtpClient)
  const signup = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify({ clientFeatures: ['email-otp'], ...payload }) });
  if (signup.response.status !== 201) return signup; // let the test assert on the failure itself (400, 409 ...)
  const code = verificationCodeFor(payload.email);
  if (!code) throw new Error(`no verification code captured for ${payload.email}`);
  const verified = await api('/api/auth/verify-email', {
    method: 'POST',
    body: JSON.stringify({ email: payload.email, code, deviceId: payload.deviceId }),
  });
  return { ...verified, signup };
}

module.exports = { signupVerified, verificationCodeFor };
