/**
 * Test bootstrap: makes the backend loadable WITHOUT npm packages / a database.
 *  - every `config/db` import resolves to the in-memory fake Prisma
 *  - bcrypt / jsonwebtoken / express-validator / dotenv / @prisma/client / socket.io are replaced by tiny
 *    functional stubs ONLY when the real package is not installed (real ones win on a normal checkout)
 *  - mailer and notifications are replaced by recorders so tests can read the e-mailed codes
 */
const Module = require('module');
const path = require('path');
const crypto = require('crypto');
const { createFakePrisma } = require('./fakePrisma');

const SRC = path.join(__dirname, '..', '..', 'src');
const fake = createFakePrisma();
const outbox = []; const pushes = [];

const stubs = {
  dotenv: { config() {} },
  '@prisma/client': { PrismaClient: class {} },
  'socket.io': { Server: class {} },
  bcrypt: {
    async hash(pw, rounds) { const salt = crypto.randomBytes(8).toString('hex'); return `$stub$${salt}$${crypto.createHash('sha256').update(salt + pw).digest('hex')}`; },
    async compare(pw, h) { const [, , salt, digest] = String(h).split('$'); return crypto.createHash('sha256').update(salt + pw).digest('hex') === digest; },
  },
  jsonwebtoken: {
    sign(payload, secret, opts = {}) { const body = Buffer.from(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + (opts.expiresIn === '15m' ? 900 : 2592000) })).toString('base64url'); return `${body}.${crypto.createHmac('sha256', secret).update(body).digest('base64url')}`; },
    verify(token, secret) { const [body, sig] = String(token).split('.'); if (!sig || crypto.createHmac('sha256', secret).update(body).digest('base64url') !== sig) { const e = new Error('invalid'); e.name = 'JsonWebTokenError'; throw e; } const p = JSON.parse(Buffer.from(body, 'base64url').toString()); if (p.exp * 1000 < Date.now()) { const e = new Error('expired'); e.name = 'TokenExpiredError'; throw e; } return p; },
  },
  'express-validator': { body: () => { const chain = () => new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : () => chain()) }); return chain(); } },
};

const origLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (/(^|\/)config\/db(\.js)?$/.test(request) && parent && parent.filename.startsWith(SRC)) return fake;
  if (stubs[request]) { try { return origLoad.call(this, request, parent, isMain); } catch (e) { if (e.code === 'MODULE_NOT_FOUND') return stubs[request]; throw e; } }
  return origLoad.call(this, request, parent, isMain);
};

// same global JSON rule as src/app.js (BigInt -> string), so responses serialise like in production
if (typeof BigInt.prototype.toJSON !== 'function') {
  // eslint-disable-next-line no-extend-native
  BigInt.prototype.toJSON = function toJSON() { return this.toString(); };
}
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret'; process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.BCRYPT_ROUNDS = '4'; process.env.RESET_OTP_ENCRYPTION_KEY = 'test-otp-key';

// recorders (installed into the require cache before any service loads them)
const mailerPath = path.join(SRC, 'services', 'mailer.service.js');
const notifPath = path.join(SRC, 'services', 'notifications.service.js');
function install(file, exportsObj) { require.cache[file] = { id: file, filename: file, loaded: true, exports: exportsObj, children: [], paths: [] }; }
const mail = {
  failNext: false,
  async sendVerificationCode(to, code, ttl) { if (mail.failNext) { mail.failNext = false; throw Object.assign(new Error('provider down'), { code: 'EMAIL_SEND_HTTP_ERROR' }); } outbox.push({ kind: 'verify', to, code, ttl }); return { delivered: true }; },
  async sendAccountDeletionCode(to, code, ttl) { outbox.push({ kind: 'delete', to, code, ttl }); return { delivered: true }; },
  async sendPasswordResetCode(to, code, ttl) { outbox.push({ kind: 'reset', to, code, ttl }); return { delivered: true }; },
};
install(mailerPath, mail);
install(notifPath, {
  async notify(userId, title, body) { pushes.push({ userId, title, body }); return {}; },
  async broadcast(title, body) { pushes.push({ userId: '*', title, body }); return {}; },
  async notifyAdmins(title, body) { pushes.push({ userId: 'admins', title, body }); return {}; },
});

const lastCode = (kind, to) => { for (let i = outbox.length - 1; i >= 0; i--) if (outbox[i].kind === kind && outbox[i].to === to) return outbox[i].code; return null; };
module.exports = { fake, outbox, pushes, mail, lastCode, SRC, reset() { fake._reset(); outbox.length = 0; pushes.length = 0; require(path.join(SRC, 'services', 'referralWheel.service.js'))._resetCacheForTests(); } };
