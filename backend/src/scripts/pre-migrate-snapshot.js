#!/usr/bin/env node
/**
 * TIKBOZ — restorable snapshot of the production database, taken BEFORE pending Prisma migrations are applied.
 *
 * Why here: the Render build command is `npm ci && prisma generate && prisma migrate deploy && npm run build`, and
 * `npm ci` runs this package's postinstall first. So this runs before every migration on Render, and when it fails
 * the build stops: `migrate deploy` never runs and the live service keeps serving the previous version.
 *
 * What it does (only on Render, only when a migration is pending):
 *   1. lists the migrations in prisma/migrations that are not in _prisma_migrations yet; none -> nothing to do;
 *   2. copies EVERY table of the public schema (data + row counts) into a new schema tikboz_backup_<UTC time>,
 *      in ONE transaction, then compares the row count of every table with the original (any difference = failure);
 *   3. records what it saved in <schema>._snapshot (pending migrations, tables, counts).
 * It only reads public tables and writes the new schema: nothing in public is changed. Restore with
 * src/scripts/restore-snapshot.js (documented in DB_BACKUP_RESTORE_AR.md).
 *
 * Env: RENDER=true (set by Render) or FORCE_PRE_MIGRATE_SNAPSHOT=1; SKIP_PRE_MIGRATE_SNAPSHOT=1 to opt out;
 *      SNAPSHOT_MAX_MB (default 400): above this size of public, it stops the build instead of filling the disk.
 */
const fs = require('fs');
const path = require('path');

const MIGRATIONS = path.join(__dirname, '..', '..', 'prisma', 'migrations');
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

function enabled(env = process.env) {
  if (env.SKIP_PRE_MIGRATE_SNAPSHOT === '1') return false;
  if (!env.DATABASE_URL) return false;
  return env.RENDER === 'true' || env.FORCE_PRE_MIGRATE_SNAPSHOT === '1';
}

function localMigrations() {
  if (!fs.existsSync(MIGRATIONS)) return [];
  return fs.readdirSync(MIGRATIONS).filter((d) => fs.statSync(path.join(MIGRATIONS, d)).isDirectory()).sort();
}

async function snapshot(prisma, { now = new Date(), maxMb = Number(process.env.SNAPSHOT_MAX_MB || 400), log = console.log } = {}) {
  const hasTable = await prisma.$queryRawUnsafe(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok`);
  const applied = hasTable[0].ok
    ? new Set((await prisma.$queryRawUnsafe(`SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)).map((r) => r.migration_name))
    : new Set();
  const pending = localMigrations().filter((m) => !applied.has(m));
  if (!pending.length) { log('[snapshot] no pending migration: nothing to back up'); return { skipped: true, pending }; }
  const tables = (await prisma.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  )).map((r) => r.tablename);
  if (!tables.length) { log('[snapshot] empty database: nothing to back up'); return { skipped: true, pending }; }
  const size = await prisma.$queryRawUnsafe(
    `SELECT COALESCE(SUM(pg_total_relation_size(format('%I.%I', schemaname, tablename))), 0)::bigint AS bytes FROM pg_tables WHERE schemaname = 'public'`,
  );
  const mb = Number(size[0].bytes) / 1048576;
  if (mb > maxMb) throw new Error(`public schema is ${mb.toFixed(1)} MB (> SNAPSHOT_MAX_MB=${maxMb}): take the GitHub backup (db-backup-verify) instead`);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const schema = `tikboz_backup_${stamp}`;
  log(`[snapshot] ${pending.length} pending migration(s): ${pending.join(', ')}`);
  log(`[snapshot] copying ${tables.length} tables (${mb.toFixed(1)} MB) to ${schema}`);
  const counts = {};
  await prisma.$transaction(async (tx) => {
    // one consistent view of every table
    await tx.$executeRawUnsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await tx.$executeRawUnsafe(`CREATE SCHEMA ${ident(schema)}`);
    for (const t of tables) {
      await tx.$executeRawUnsafe(`CREATE TABLE ${ident(schema)}.${ident(t)} AS TABLE public.${ident(t)}`);
      const [a] = await tx.$queryRawUnsafe(`SELECT COUNT(*)::bigint AS n FROM public.${ident(t)}`);
      const [b] = await tx.$queryRawUnsafe(`SELECT COUNT(*)::bigint AS n FROM ${ident(schema)}.${ident(t)}`);
      if (String(a.n) !== String(b.n)) throw new Error(`row count mismatch on ${t}: ${a.n} vs ${b.n}`);
      counts[t] = Number(a.n);
    }
    await tx.$executeRawUnsafe(`CREATE TABLE ${ident(schema)}._snapshot (taken_at timestamptz NOT NULL, pending jsonb NOT NULL, counts jsonb NOT NULL)`);
    await tx.$executeRawUnsafe(`INSERT INTO ${ident(schema)}._snapshot VALUES ($1::timestamptz, $2::jsonb, $3::jsonb)`, now.toISOString(), JSON.stringify(pending), JSON.stringify(counts));
  }, { timeout: 10 * 60 * 1000, maxWait: 60 * 1000 });
  const total = Object.values(counts).reduce((x, y) => x + y, 0);
  log(`[snapshot] verified: ${tables.length} tables, ${total} rows, every count identical -> ${schema}`);
  return { schema, pending, counts, tables: tables.length, rows: total };
}

async function main() {
  if (!enabled()) return;
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    await snapshot(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[snapshot] FAILED — the deploy stops here, no migration is applied: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { snapshot, enabled, localMigrations };
