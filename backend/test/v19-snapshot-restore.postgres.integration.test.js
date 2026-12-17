/**
 * TIKBOZ v1.9 — the pre-migration snapshot taken in the Render build, and its restore, on a REAL PostgreSQL database.
 *
 * A separate database is created at the v1.8 state (every migration before v1.9, with the v1.8 schema), filled with
 * users, balances, old manual purchases, VIP rows and the old settings; then:
 *   S1  the snapshot copies every table with identical row counts, and refuses to run twice for nothing
 *   S2  the real v1.9 migration keeps every balance, purchase and subscription row (history kept), switches the old
 *       packages / plans off and adds the Google Play catalog
 *   S3  restoring the snapshot brings the exact pre-migration data back (counts and contents)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { PrismaClient } = require('@prisma/client');
const { snapshot } = require('../src/scripts/pre-migrate-snapshot');
const { restore } = require('../src/scripts/restore-snapshot');

const BASE = new URL(process.env.DATABASE_URL);
const DB = 'tikboz_snapshot_test';
const url = (db) => { const u = new URL(BASE); u.pathname = `/${db}`; u.search = '?schema=public'; return u.toString(); };
const MIG = path.join(__dirname, '..', 'prisma', 'migrations');
const V19 = '20261217120000_tikboz_v19_play_catalog';
const quiet = () => {};
let db;

function migrate(schemaFile) {
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', schemaFile], { env: { ...process.env, DATABASE_URL: url(DB) }, stdio: 'pipe' });
}

test.before(async () => {
  const admin = new PrismaClient({ datasources: { db: { url: url('postgres') } } });
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.$executeRawUnsafe(`CREATE DATABASE ${DB}`);
  await admin.$disconnect();
  // the v1.8 state: every migration before v1.9, with the schema of that time (tokenEnc did not exist)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tikboz-v18-'));
  fs.mkdirSync(path.join(dir, 'migrations'));
  for (const m of fs.readdirSync(MIG)) {
    if (m === V19) continue;
    fs.cpSync(path.join(MIG, m), path.join(dir, 'migrations', m), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, 'schema.prisma'), fs.readFileSync(path.join(MIG, '..', 'schema.prisma'), 'utf8').replace(/\n\s+tokenEnc\s+String\?\n/, '\n'));
  migrate(path.join(dir, 'schema.prisma'));
  db = new PrismaClient({ datasources: { db: { url: url(DB) } } });
  await db.$executeRawUnsafe(`INSERT INTO "User" (id,email,name,password,"referralCode",points,"updatedAt") VALUES
    ('u1','a@x.io','A','x','R1',123456,now()), ('u2','b@x.io','B','x','R2',99,now())`);
  await db.$executeRawUnsafe(`INSERT INTO "PointPackage" (id,name,slug,"priceCents",points,"bonusPoints") VALUES
    ('pk1','Starter','starter',100,100000,0), ('pk2','Pro','pro',1000,1000000,120000)`);
  await db.$executeRawUnsafe(`INSERT INTO "Purchase" (id,"userId","packageId","pointsGiven","priceCents",currency,method,status) VALUES
    ('pu1','u1','pk1',100000,100,'USD','baridimob','APPROVED'), ('pu2','u2','pk2',1120000,1000,'USD','paypal','PENDING')`);
  await db.$executeRawUnsafe(`INSERT INTO "VipSubscription" (id,"userId",status,method,"planKey","updatedAt") VALUES ('v1','u1','ACTIVE','manual_transfer','vip_pro',now())`);
  await db.$executeRawUnsafe(`INSERT INTO "AppSetting" (id,key,"valueJson","updatedAt") VALUES ('s1','system_config',
    '{"vipPro":{"enabled":true,"plans":[{"key":"vip_starter","priceCents":199},{"key":"vip_monthly","priceCents":499},{"key":"vip_pro","priceCents":999}]},"rewards":{"pointsPerRewardedAd":200}}', now())`);
});
test.after(async () => {
  if (db) await db.$disconnect();
  const admin = new PrismaClient({ datasources: { db: { url: url('postgres') } } });
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await admin.$disconnect();
});

const state = async () => ({
  users: await db.$queryRawUnsafe(`SELECT id, points::text FROM "User" ORDER BY id`),
  purchases: await db.$queryRawUnsafe(`SELECT id, method, status, "pointsGiven"::text FROM "Purchase" ORDER BY id`),
  vip: await db.$queryRawUnsafe(`SELECT id, "planKey", status FROM "VipSubscription" ORDER BY id`),
  packages: await db.$queryRawUnsafe(`SELECT slug, "isActive" FROM "PointPackage" ORDER BY slug`),
  offers: Number((await db.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "Offer"`))[0].n),
  settings: (await db.$queryRawUnsafe(`SELECT "valueJson" FROM "AppSetting" WHERE key = 'system_config'`))[0].valueJson,
});

let schemaName; let before;
test('S1. snapshot: every table copied with identical counts; nothing to do when no migration is pending', async () => {
  before = await state();
  const r = await snapshot(db, { log: quiet, now: new Date('2026-12-17T12:00:00Z') });
  assert.deepEqual(r.pending, [V19]);
  assert.equal(r.counts.User, 2); assert.equal(r.counts.Purchase, 2); assert.equal(r.counts.VipSubscription, 1);
  schemaName = r.schema;
  const copied = await db.$queryRawUnsafe(`SELECT id, points::text FROM "${schemaName}"."User" ORDER BY id`);
  assert.deepEqual(copied, before.users);
});

test('S2. the v1.9 migration keeps balances, purchases and VIP rows; old offers switched off; Play catalog added', async () => {
  migrate(path.join(MIG, '..', 'schema.prisma'));
  const after = await state();
  assert.deepEqual(after.users, before.users, 'balances unchanged');
  assert.deepEqual(after.purchases, before.purchases, 'purchase history unchanged');
  assert.deepEqual(after.vip, before.vip, 'VIP rows unchanged');
  const pk = Object.fromEntries(after.packages.map((p) => [p.slug, p.isActive]));
  assert.equal(pk.starter, false); assert.equal(pk.pro, false); assert.equal(pk.points_100k, true); assert.equal(pk.points_10m, true);
  assert.equal(after.offers, 4);
  const plans = after.settings.vipPro.plans;
  assert.equal(plans.find((p) => p.key === 'vip_pro').enabled, false, 'an old plan is kept switched off (its holders keep perks)');
  assert.equal(plans.find((p) => p.key === 'vip_pro_yearly').enabled, true);
  assert.equal(after.settings.rewards.pointsPerRewardedAd, 200, 'other settings untouched');
  const again = await snapshot(db, { log: quiet });
  assert.equal(again.skipped, true);
});

test('S3. restore brings the exact pre-migration data back', async () => {
  const dry = await restore(db, schemaName, { log: quiet });
  assert.equal(dry.dryRun, true);
  assert.equal((await state()).offers, 4, 'a dry run changes nothing');
  await restore(db, schemaName, { confirm: true, log: quiet });
  const back = await state();
  assert.deepEqual(back.users, before.users);
  assert.deepEqual(back.purchases, before.purchases);
  assert.deepEqual(back.packages, before.packages);
  assert.equal(back.offers, 0);
  assert.deepEqual(back.settings, before.settings);
  await assert.rejects(() => restore(db, 'public', { confirm: true, log: quiet }), /tikboz_backup_/);
});
