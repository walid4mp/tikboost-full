#!/usr/bin/env node
// Prints the SQL of backend/prisma/migrations/20261217120000_tikboz_v19_play_catalog from tools/play/catalog.json.
//   node tools/play/catalog-sql.mjs > backend/prisma/migrations/20261217120000_tikboz_v19_play_catalog/migration.sql
// (a migration never changes once deployed: a later catalog change needs a NEW migration)
import fs from 'node:fs';
const cat = JSON.parse(fs.readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
const cents = (p) => { const [u, f = ''] = String(p).split('.'); return Number(u) * 100 + Number((f + '00').slice(0, 2)); };
const PERIOD = { P1W: 'WEEKLY', P1M: 'MONTHLY', P3M: 'QUARTERLY', P1Y: 'YEARLY' };
const L = [];
L.push(`-- TIKBOZ v1.9: Google Play Billing catalog (generated from tools/play/catalog.json by tools/play/catalog-sql.mjs).
-- Additive and history-safe: no user, balance, purchase or subscription row is deleted or changed. Old point packages
-- and VIP plans are only switched off for NEW sales (their rows stay, so past purchases keep their package).

-- 1) the server can re-read a Google Play subscription on its own (encrypted purchase token)
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "tokenEnc" TEXT;

-- 2) old point packages: no longer sold (kept for the history of past purchases)
UPDATE "PointPackage" SET "isActive" = false WHERE "slug" IN (${cat.retiredPointPackages.map(q).join(', ')});

-- 3) new point packages (slug = Google Play product id). An existing row with the same slug is left as the admin set it.`);
for (const p of cat.points) {
  L.push(`INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, ${q(p.nameAr)}, ${q(p.productId)}, ${cents(p.priceUsd)}, 'USD', ${p.points}, ${p.bonusPoints}, true, ${p.sortOrder}, ${q(p.nameEn)}, ${p.badge ? q(p.badge) : 'NULL'}, 0)
ON CONFLICT ("slug") DO NOTHING;`);
}
L.push('\n-- 4) promotional offers, each sold with its own Google Play one-time product (created once)');
for (const o of cat.offers) {
  const old = cents(o.oldPriceUsd); const nw = cents(o.priceUsd); const pct = Math.round(((old - nw) * 100) / old);
  L.push(`INSERT INTO "Offer" ("id","title","description","oldPriceCents","newPriceCents","discountPct","currency","packageId","audience","maxClaimsPerUser","pointsOverride","playProductId","isActive","sortOrder","showNotification","notificationSent","updatedAt")
SELECT gen_random_uuid()::text, ${q(o.titleAr)}, ${q(o.descriptionAr)}, ${old}, ${nw}, ${pct}, 'USD', p."id", ${q(o.audience)}, ${o.maxClaimsPerUser}, ${o.points}, ${q(o.productId)}, true, ${o.sortOrder}, false, true, CURRENT_TIMESTAMP
FROM "PointPackage" p WHERE p."slug" = ${q(o.packageId)}
  AND NOT EXISTS (SELECT 1 FROM "Offer" x WHERE x."playProductId" = ${q(o.productId)});`);
}
const plans = cat.vip.map((v) => ({ key: v.productId, productId: v.productId, name: v.nameAr, priceCents: cents(v.priceUsd), currency: 'USD', durationDays: v.durationDays, bonusPerTask: v.bonusPerTask, enabled: true, sortOrder: v.sortOrder, period: PERIOD[v.period], badge: v.badge, perks: cat.vipBenefitsAr, icon: '👑', color: '#F5B300', description: v.nameEn }));
const pj = JSON.stringify(plans).replace(/'/g, "''").replace(/","/g, '", "').replace(/":/g, '": ').replace(/,"/g, ', "');
L.push(`
-- 5) VIP plans = Google Play subscriptions (key = product id). Other plans stay in the list switched off (enabled=false):
--    a user who has one keeps its perks until it ends, it is just not sold any more.
UPDATE "AppSetting"
SET "valueJson" = jsonb_set(
      "valueJson"::jsonb, '{vipPro}',
      COALESCE("valueJson"::jsonb -> 'vipPro', '{}'::jsonb) || jsonb_build_object(
        'plansSeeded', true,
        'plans', '${pj}'::jsonb || COALESCE((
          SELECT jsonb_agg(e || '{"enabled": false}'::jsonb)
          FROM jsonb_array_elements(COALESCE("valueJson"::jsonb #> '{vipPro,plans}', '[]'::jsonb)) e
          WHERE e ->> 'key' NOT IN (${cat.vip.map((v) => q(v.productId)).join(', ')})
        ), '[]'::jsonb)
      ), true),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'system_config';
`);
process.stdout.write(L.join('\n'));
