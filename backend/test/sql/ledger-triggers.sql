-- TIKBOZ v1.6 — manual check of the append-only ledger triggers on a scratch PostgreSQL database.
-- Usage (NEVER on production): createdb tikboz_scratch; for each folder in prisma/migrations (sorted) run
--   psql -d tikboz_scratch -f prisma/migrations/<folder>/migration.sql ; then: psql -d tikboz_scratch -f test/sql/ledger-triggers.sql
-- Expected: 1,2,3,4,6,8 fail with an error; 5 and 7 succeed.
\set ON_ERROR_STOP 0
INSERT INTO "User"(id,email,password,name,"referralCode","updatedAt") VALUES ('u1','a@x.io','h','A','R1',now()),('u2','b@x.io','h','B','R2',now());
INSERT INTO "PointLog"(id,"userId",delta,"balanceAfter",reason) VALUES ('p1','u1',5,5,'ADMIN_GRANT');
INSERT INTO "ReferralAdjustment"(id,"userId",delta,type,reason,"countBefore","countAfter","actorId","idempotencyKey") VALUES ('r1','u2',10,'ADMIN_ADJUSTMENT','t',20,30,'u1','k1');
\echo == 1 update ledger (must fail)
UPDATE "PointLog" SET delta=500 WHERE id='p1';
\echo == 2 delete ledger (must fail)
DELETE FROM "PointLog" WHERE id='p1';
\echo == 3 update referral adjustment (must fail)
UPDATE "ReferralAdjustment" SET delta=99 WHERE id='r1';
\echo == 4 duplicate idempotency key (must fail)
INSERT INTO "ReferralAdjustment"(id,"userId",delta,type,reason,"countBefore","countAfter","actorId","idempotencyKey") VALUES ('r2','u2',10,'ADMIN_ADJUSTMENT','t',30,40,'u1','k1');
\echo == 5 maintenance session may fix a row
BEGIN; SET LOCAL app.allow_ledger_maintenance = 'on'; UPDATE "PointLog" SET note='fixed' WHERE id='p1'; COMMIT;
SELECT 'note=' || note FROM "PointLog" WHERE id='p1';
\echo == 6 after the maintenance transaction the protection is back (must fail)
UPDATE "PointLog" SET note='again' WHERE id='p1';
\echo == 7 deleting user u2 cascades its referral adjustments (parent gone => allowed)
DELETE FROM "User" WHERE id='u2';
SELECT 'adjust rows left for u2=' || count(*) FROM "ReferralAdjustment" WHERE "userId"='u2';
\echo == 8 user u1 with ledger rows cannot be hard-deleted (FK RESTRICT, unchanged)
DELETE FROM "User" WHERE id='u1';
