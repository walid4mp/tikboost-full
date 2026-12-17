#!/usr/bin/env node
/**
 * TIKBOZ — puts back the data of a snapshot taken by pre-migrate-snapshot.js (tikboz_backup_<time>).
 *
 *   node src/scripts/restore-snapshot.js --schema tikboz_backup_20261217_120000            (dry run: shows counts)
 *   node src/scripts/restore-snapshot.js --schema tikboz_backup_20261217_120000 --confirm RESTORE
 *
 * In ONE transaction: for every table saved in the snapshot that still exists in public, empties it and copies the
 * saved rows back (the columns both have; a column added by a later migration takes its default). Triggers are
 * disabled for the copy only (append-only audit tables), and the row counts are checked against the snapshot before
 * the transaction commits: any difference rolls everything back. _prisma_migrations is left as it is.
 * Use it only by a deliberate decision: every change made after the snapshot is replaced by the saved data.
 */
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

/** Orders tables so that a referenced table is filled before the tables that point to it (foreign keys). */
async function parentsFirst(prisma, tables) {
  const edges = await prisma.$queryRawUnsafe(
    `SELECT c.relname AS child, p.relname AS parent FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE k.contype = 'f' AND n.nspname = 'public' AND c.relname <> p.relname`,
  );
  const set = new Set(tables);
  const deps = new Map(tables.map((t) => [t, new Set()]));
  for (const e of edges) if (set.has(e.child) && set.has(e.parent)) deps.get(e.child).add(e.parent);
  const out = []; const done = new Set();
  while (out.length < tables.length) {
    const ready = tables.filter((t) => !done.has(t) && [...deps.get(t)].every((d) => done.has(d)));
    if (!ready.length) throw new Error(`circular foreign keys between: ${tables.filter((t) => !done.has(t)).join(', ')}`);
    for (const t of ready) { done.add(t); out.push(t); }
  }
  return out;
}

async function restore(prisma, schema, { confirm = false, log = console.log } = {}) {
  if (!/^tikboz_backup_[0-9_]+$/.test(schema)) throw new Error('--schema must be a tikboz_backup_<time> schema');
  const [meta] = await prisma.$queryRawUnsafe(`SELECT counts FROM ${ident(schema)}._snapshot LIMIT 1`);
  const counts = meta.counts;
  const tables = Object.keys(counts).filter((t) => t !== '_prisma_migrations');
  const present = new Set((await prisma.$queryRawUnsafe(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).map((r) => r.tablename));
  const todo = await parentsFirst(prisma, tables.filter((t) => present.has(t)));
  log(`[restore] ${schema}: ${todo.length} tables, ${todo.reduce((x, t) => x + counts[t], 0)} rows`);
  if (!confirm) { log('[restore] dry run (pass --confirm RESTORE to restore)'); return { dryRun: true, tables: todo.length }; }
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`TRUNCATE ${todo.map((t) => `public.${ident(t)}`).join(', ')} CASCADE`);
    for (const t of todo) {
      const cols = (await tx.$queryRawUnsafe(
        `SELECT a.column_name FROM information_schema.columns a JOIN information_schema.columns b
           ON b.table_schema = $1 AND b.table_name = a.table_name AND b.column_name = a.column_name
         WHERE a.table_schema = 'public' AND a.table_name = $2 ORDER BY a.ordinal_position`, schema, t,
      )).map((r) => ident(r.column_name)).join(', ');
      await tx.$executeRawUnsafe(`ALTER TABLE public.${ident(t)} DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`INSERT INTO public.${ident(t)} (${cols}) SELECT ${cols} FROM ${ident(schema)}.${ident(t)}`);
      await tx.$executeRawUnsafe(`ALTER TABLE public.${ident(t)} ENABLE TRIGGER USER`);
      const [n] = await tx.$queryRawUnsafe(`SELECT COUNT(*)::bigint AS n FROM public.${ident(t)}`);
      if (Number(n.n) !== Number(counts[t])) throw new Error(`count mismatch on ${t}: ${n.n} vs ${counts[t]}`);
    }
  }, { timeout: 10 * 60 * 1000, maxWait: 60 * 1000 });
  log('[restore] done: every table has the saved row count');
  return { restored: todo.length };
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const arg = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  restore(prisma, String(arg('--schema') || ''), { confirm: arg('--confirm') === 'RESTORE' })
    .catch((e) => { console.error(`[restore] FAILED (nothing changed): ${e.message}`); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}

module.exports = { restore };
