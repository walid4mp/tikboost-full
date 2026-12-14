/**
 * Core data seeding — runs on EVERY boot (server.js), so it must be idempotent and must never
 * overwrite what an administrator changed in the panel.
 *
 * Security rules (TIKBOZ):
 *  - no password is stored in the source tree or in render.yaml: the production admin comes from the
 *    SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD secrets that are set in the hosting dashboard
 *  - a weak / publicly known SEED_ADMIN_PASSWORD never creates or changes an account
 *  - in production, any admin whose password is still one of the publicly known defaults that used to be
 *    committed to the repository is rotated at boot (to the private env secret for the env admin, to a random
 *    unknown value for the others) and its sessions are revoked
 *  - existing accounts are never reset on boot (password, points, status, role are left alone)
 *  - default wheel prizes / packages are created once; later edits made in the admin panel are never reverted
 */
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const prisma = require('../config/db');
const env = require('../config/env');
const { randomCode } = require('../utils/helpers');

const ADMIN_POINTS = 1000000n;
const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MODERATOR', 'FINANCE'];
// passwords that were published in the old repository / defaults: never acceptable in production
const KNOWN_DEFAULT_PASSWORDS = ['Admin@123456', 'ChangeMeBeforeProduction_2026!'];
const isProd = () => env.NODE_ENV === 'production';

function isStrongSecret(pw) {
  const v = String(pw || '');
  if (v.length < 12) return false;
  if (KNOWN_DEFAULT_PASSWORDS.some((d) => d.toLowerCase() === v.toLowerCase())) return false;
  return new Set(v).size >= 6;
}

// development / test convenience accounts. NEVER created in production.
const DEV_ADMIN_USERS = [
  { email: 'admin1@tikboost.app', role: 'SUPER_ADMIN', name: 'Admin 1' },
  { email: 'admin2@tikboost.app', role: 'ADMIN', name: 'Admin 2' },
];

const PACKAGES = [
  { slug: 'starter', name: 'Starter', priceCents: 100, points: 100000n, bonusPoints: 0n, sortOrder: 1 },
  { slug: 'basic', name: 'Basic', priceCents: 500, points: 500000n, bonusPoints: 50000n, sortOrder: 2 },
  { slug: 'pro', name: 'Pro', priceCents: 1000, points: 1000000n, bonusPoints: 120000n, sortOrder: 3 },
  { slug: 'elite', name: 'Elite', priceCents: 2500, points: 2800000n, bonusPoints: 400000n, sortOrder: 4 },
  { slug: 'vip', name: 'VIP', priceCents: 5000, points: 6000000n, bonusPoints: 1000000n, sortOrder: 5 },
];

const WHEEL = [
  { label: '500', points: 500n, weight: 28, color: '#38bdf8', sortOrder: 0 },
  { label: '1,000', points: 1000n, weight: 22, color: '#22c55e', sortOrder: 1 },
  { label: '2,500', points: 2500n, weight: 15, color: '#a855f7', sortOrder: 2 },
  { label: '5,000', points: 5000n, weight: 10, color: '#f59e0b', sortOrder: 3 },
  { label: '10,000', points: 10000n, weight: 7, color: '#ef4444', sortOrder: 4 },
  { label: '25,000', points: 25000n, weight: 4, color: '#ec4899', sortOrder: 5 },
  { label: '50,000', points: 50000n, weight: 2, color: '#ffd700', sortOrder: 6 },
  { label: '100,000', points: 100000n, weight: 1, color: '#f97316', sortOrder: 7 },
  { label: 'حاول مجددًا', points: 0n, weight: 7, color: '#64748b', sortOrder: 8 },
  { label: 'لم تربح شيئًا', points: 0n, weight: 4, color: '#334155', sortOrder: 9 },
];

// v1.8: the referral wheel had no default prize at all, so a fresh install showed "no prizes / stopped" instead of a
// wheel. Weights are basis points (1/100 %), total 100 %. Points + VIP days, as the referral programme promises.
const REFERRAL_WHEEL = [
  { label: '500 نقطة', type: 'POINTS', points: 500n, weight: 3000, color: '#38bdf8', icon: '💎', sortOrder: 0 },
  { label: '1,000 نقطة', type: 'POINTS', points: 1000n, weight: 2200, color: '#22c55e', icon: '💎', sortOrder: 1 },
  { label: '2,500 نقطة', type: 'POINTS', points: 2500n, weight: 1400, color: '#a855f7', icon: '💎', sortOrder: 2 },
  { label: '5,000 نقطة', type: 'POINTS', points: 5000n, weight: 700, color: '#f59e0b', icon: '💰', sortOrder: 3 },
  { label: 'VIP يوم واحد', type: 'VIP_DAYS', points: 0n, vipDays: 1, existingVipPolicy: 'ADD_TO_END', weight: 1000, color: '#F5B300', icon: '👑', sortOrder: 4 },
  { label: 'VIP 7 أيام', type: 'VIP_DAYS', points: 0n, vipDays: 7, existingVipPolicy: 'ADD_TO_END', weight: 300, color: '#eab308', icon: '👑', sortOrder: 5 },
  { label: 'حظ أوفر', type: 'NOTHING', points: 0n, weight: 1400, color: '#334155', icon: '🍀', sortOrder: 6 },
];

function buildAvatarUrl(name) {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=ff3b5c&color=ffffff&bold=true`;
}

async function uniqueReferralCode(preferred) {
  const first = (preferred || '').trim().toUpperCase();
  if (first) {
    const existing = await prisma.user.findUnique({
      where: { referralCode: first },
      select: { id: true },
    });
    if (!existing) return first;
  }

  for (let i = 0; i < 30; i += 1) {
    const code = randomCode(10);
    const existing = await prisma.user.findUnique({
      where: { referralCode: code },
      select: { id: true },
    });
    if (!existing) return code;
  }

  throw new Error('Failed to generate a unique referral code');
}

/** Development / test only: create the convenience admins when missing, with a private random password. */
async function ensureDevAdmins() {
  if (isProd()) return { created: [] };
  const created = [];
  for (const cfg of DEV_ADMIN_USERS) {
    const existing = await prisma.user.findUnique({ where: { email: cfg.email }, select: { id: true } });
    if (existing) continue;
    const password = process.env.DEV_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
    await prisma.user.create({
      data: {
        email: cfg.email, password: await bcrypt.hash(password, env.BCRYPT_ROUNDS), name: cfg.name, role: cfg.role, status: 'ACTIVE',
        avatarUrl: buildAvatarUrl(cfg.name), referralCode: await uniqueReferralCode(), points: ADMIN_POINTS, totalEarned: ADMIN_POINTS, totalSpent: 0n,
        emailVerified: true, emailVerifiedAt: new Date(), authProvider: 'PASSWORD',
      },
    });
    created.push(cfg.email);
    if (!process.env.DEV_ADMIN_PASSWORD) console.log(`  [dev only] ${cfg.email} password: ${password}`);
  }
  return { created };
}

/**
 * Production: rotate admin accounts that still have a publicly known default password.
 * The env admin gets the private SEED_ADMIN_PASSWORD (when it is strong); the others get an unknown random password
 * (a super admin can reset them from the panel). Sessions are revoked. Nothing is deleted.
 */
async function remediateDefaultAdminCredentials() {
  if (!isProd()) return { rotated: [] };
  const admins = await prisma.user.findMany({ where: { role: { in: ADMIN_ROLES }, deletedAt: null }, select: { id: true, email: true, password: true } });
  const envEmail = String(env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
  const rotated = [];
  for (const u of admins) {
    let weak = false;
    for (const pw of KNOWN_DEFAULT_PASSWORDS) {
      if (await bcrypt.compare(pw, u.password).catch(() => false)) { weak = true; break; }
    }
    if (!weak) continue;
    const useEnv = u.email === envEmail && isStrongSecret(env.SEED_ADMIN_PASSWORD);
    const next = useEnv ? env.SEED_ADMIN_PASSWORD : crypto.randomBytes(24).toString('base64url');
    const hash = await bcrypt.hash(next, env.BCRYPT_ROUNDS);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: u.id }, data: { password: hash, sessionVersion: { increment: 1 } } });
      await tx.refreshToken.updateMany({ where: { userId: u.id, revoked: false }, data: { revoked: true } });
    });
    rotated.push({ email: u.email, replacedWithEnvSecret: useEnv });
  }
  for (const r of rotated) {
    console.warn(`[security] ${r.email}: password was a publicly known default -> ${r.replacedWithEnvSecret ? 'replaced with the private SEED_ADMIN_PASSWORD' : 'DISABLED (random password). A super admin must reset it'}`);
  }
  return { rotated };
}

/** The one admin that comes from the hosting secrets. Created when missing; never reset on later boots. */
async function ensureEnvAdmin() {
  const email = String(env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = env.SEED_ADMIN_PASSWORD;
  const name = env.SEED_ADMIN_NAME;
  if (!email || !password || !name) return { skipped: 'NOT_CONFIGURED' };
  if (isProd() && !isStrongSecret(password)) {
    console.error('[security] SEED_ADMIN_PASSWORD is missing, shorter than 12 characters or a publicly known default: the admin account is NOT created or changed. Set a private value in the hosting dashboard.');
    return { skipped: 'WEAK_PASSWORD' };
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (!existing) {
    await prisma.user.create({
      data: {
        email, password: await bcrypt.hash(password, env.BCRYPT_ROUNDS), name, role: 'SUPER_ADMIN', status: 'ACTIVE', avatarUrl: buildAvatarUrl(name),
        referralCode: await uniqueReferralCode(), points: ADMIN_POINTS, totalEarned: ADMIN_POINTS, totalSpent: 0n,
        emailVerified: true, emailVerifiedAt: new Date(), authProvider: 'PASSWORD',
      },
    });
    console.log(`✓ Admin account created: ${email}`);
    return { created: true };
  }
  const data = {};
  if (!ADMIN_ROLES.includes(existing.role)) data.role = 'SUPER_ADMIN';
  if (!existing.emailVerified) { data.emailVerified = true; data.emailVerifiedAt = new Date(); }
  if (env.SEED_ADMIN_RESET_PASSWORD && !(await bcrypt.compare(password, existing.password).catch(() => false))) {
    data.password = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
    data.sessionVersion = { increment: 1 };
  }
  if (Object.keys(data).length) await prisma.user.update({ where: { id: existing.id }, data });
  return { created: false, updated: Object.keys(data) };
}

async function markSeeded(key) {
  await prisma.appSetting.upsert({ where: { key }, create: { key, valueJson: { at: new Date().toISOString() } }, update: {} });
}
async function wasSeeded(key) {
  return !!(await prisma.appSetting.findUnique({ where: { key } }));
}

async function ensurePackages() {
  const MARK = 'seed.packages.v1';
  if (await wasSeeded(MARK)) return;
  if ((await prisma.pointPackage.count()) === 0) {
    for (const pkg of PACKAGES) {
      await prisma.pointPackage.create({ data: { ...pkg, currency: 'USD', isActive: true } });
    }
    console.log(`✓ Packages created: ${PACKAGES.length}`);
  }
  await markSeeded(MARK); // from now on the admin panel owns these rows
}

/** Default wheel prizes: created once on an empty table. Admin edits/deletions are never reverted at boot. */
async function ensureWheel() {
  const MARK = 'seed.wheel.v1';
  if (await wasSeeded(MARK)) return;
  if ((await prisma.wheelPrize.count()) === 0) {
    for (const prize of WHEEL) await prisma.wheelPrize.create({ data: { ...prize, isActive: true } });
    console.log(`✓ Wheel prizes created: ${WHEEL.length}`);
  }
  await markSeeded(MARK);
}

/** Default referral-wheel prizes: created once on an empty table (never re-created after the admin deletes them). */
async function ensureReferralWheel() {
  const MARK = 'seed.referral_wheel.v1';
  if (await wasSeeded(MARK)) return;
  if ((await prisma.referralWheelPrize.count()) === 0) {
    for (const prize of REFERRAL_WHEEL) await prisma.referralWheelPrize.create({ data: { ...prize, isActive: true, audience: 'ALL' } });
    console.log(`✓ Referral wheel prizes created: ${REFERRAL_WHEEL.length}`);
  }
  await markSeeded(MARK);
}

async function seedCoreData() {
  console.log('▶ Seeding TIKBOZ core data...');
  await remediateDefaultAdminCredentials();
  await ensureEnvAdmin();   // before the dev admins: an env admin that reuses a dev address keeps the env password
  await ensureDevAdmins();
  await ensurePackages();
  await ensureWheel();
  await ensureReferralWheel();
  console.log('✔ Seed finished successfully.');
}

module.exports = {
  seedCoreData, ensureEnvAdmin, ensureDevAdmins, remediateDefaultAdminCredentials, ensureWheel, ensureReferralWheel, ensurePackages, REFERRAL_WHEEL,
  isStrongSecret, KNOWN_DEFAULT_PASSWORDS,
};

if (require.main === module) {
  seedCoreData()
    .then(async () => {
      await prisma.$disconnect();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error(error);
      await prisma.$disconnect().catch(() => {});
      process.exit(1);
    });
}
