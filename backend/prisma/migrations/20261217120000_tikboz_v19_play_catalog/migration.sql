-- TIKBOZ v1.9: Google Play Billing catalog (generated from tools/play/catalog.json by tools/play/catalog-sql.mjs).
-- Additive and history-safe: no user, balance, purchase or subscription row is deleted or changed. Old point packages
-- and VIP plans are only switched off for NEW sales (their rows stay, so past purchases keep their package).

-- 1) the server can re-read a Google Play subscription on its own (encrypted purchase token)
ALTER TABLE "VipSubscription" ADD COLUMN IF NOT EXISTS "tokenEnc" TEXT;

-- 2) old point packages: no longer sold (kept for the history of past purchases)
UPDATE "PointPackage" SET "isActive" = false WHERE "slug" IN ('starter', 'basic', 'pro', 'elite', 'vip');

-- 3) new point packages (slug = Google Play product id). An existing row with the same slug is left as the admin set it.
INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, 'باقة البداية', 'points_100k', 99, 'USD', 100000, 0, true, 10, 'Starter pack', NULL, 0)
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, 'الباقة الصغيرة', 'points_350k', 299, 'USD', 300000, 50000, true, 20, 'Small pack', '+17%', 0)
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, 'الباقة المتوسطة', 'points_650k', 499, 'USD', 500000, 150000, true, 30, 'Medium pack', '+30%', 0)
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, 'الباقة الكبيرة', 'points_1500k', 999, 'USD', 1000000, 500000, true, 40, 'Large pack', 'الأكثر طلباً', 0)
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, 'باقة المحترفين', 'points_3500k', 1999, 'USD', 2000000, 1500000, true, 50, 'Pro pack', '+75%', 0)
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "PointPackage" ("id","name","slug","priceCents","currency","points","bonusPoints","isActive","sortOrder","description","badge","discountPct")
VALUES (gen_random_uuid()::text, 'الباقة الضخمة', 'points_10m', 4999, 'USD', 5000000, 5000000, true, 60, 'Mega pack', 'أفضل قيمة', 0)
ON CONFLICT ("slug") DO NOTHING;

-- 4) promotional offers, each sold with its own Google Play one-time product (created once)
INSERT INTO "Offer" ("id","title","description","oldPriceCents","newPriceCents","discountPct","currency","packageId","audience","maxClaimsPerUser","pointsOverride","playProductId","isActive","sortOrder","showNotification","notificationSent","updatedAt")
SELECT gen_random_uuid()::text, 'عرض الترحيب', 'مرة واحدة للحسابات الجديدة: 300 ألف نقطة بسعر رمزي.', 299, 99, 67, 'USD', p."id", 'NEW_USERS', 1, 300000, 'offer_welcome', true, 1, false, true, CURRENT_TIMESTAMP
FROM "PointPackage" p WHERE p."slug" = 'points_350k'
  AND NOT EXISTS (SELECT 1 FROM "Offer" x WHERE x."playProductId" = 'offer_welcome');
INSERT INTO "Offer" ("id","title","description","oldPriceCents","newPriceCents","discountPct","currency","packageId","audience","maxClaimsPerUser","pointsOverride","playProductId","isActive","sortOrder","showNotification","notificationSent","updatedAt")
SELECT gen_random_uuid()::text, 'عرض الأسبوع', '500 ألف نقطة بخصم 60%.', 499, 199, 60, 'USD', p."id", 'ALL', 4, 500000, 'offer_weekly', true, 2, false, true, CURRENT_TIMESTAMP
FROM "PointPackage" p WHERE p."slug" = 'points_650k'
  AND NOT EXISTS (SELECT 1 FROM "Offer" x WHERE x."playProductId" = 'offer_weekly');
INSERT INTO "Offer" ("id","title","description","oldPriceCents","newPriceCents","discountPct","currency","packageId","audience","maxClaimsPerUser","pointsOverride","playProductId","isActive","sortOrder","showNotification","notificationSent","updatedAt")
SELECT gen_random_uuid()::text, 'عرض الشهر', 'مليون ونصف نقطة بخصم 53%.', 1499, 699, 53, 'USD', p."id", 'ALL', 2, 1500000, 'offer_monthly', true, 3, false, true, CURRENT_TIMESTAMP
FROM "PointPackage" p WHERE p."slug" = 'points_1500k'
  AND NOT EXISTS (SELECT 1 FROM "Offer" x WHERE x."playProductId" = 'offer_monthly');
INSERT INTO "Offer" ("id","title","description","oldPriceCents","newPriceCents","discountPct","currency","packageId","audience","maxClaimsPerUser","pointsOverride","playProductId","isActive","sortOrder","showNotification","notificationSent","updatedAt")
SELECT gen_random_uuid()::text, 'عرض السنة', '8 ملايين نقطة بخصم 62%، مرة واحدة.', 7999, 2999, 63, 'USD', p."id", 'ALL', 1, 8000000, 'offer_yearly', true, 4, false, true, CURRENT_TIMESTAMP
FROM "PointPackage" p WHERE p."slug" = 'points_10m'
  AND NOT EXISTS (SELECT 1 FROM "Offer" x WHERE x."playProductId" = 'offer_yearly');

-- 5) VIP plans = Google Play subscriptions (key = product id). Other plans stay in the list switched off (enabled=false):
--    a user who has one keeps its perks until it ends, it is just not sold any more.
UPDATE "AppSetting"
SET "valueJson" = jsonb_set(
      "valueJson"::jsonb, '{vipPro}',
      COALESCE("valueJson"::jsonb -> 'vipPro', '{}'::jsonb) || jsonb_build_object(
        'plansSeeded', true,
        'plans', '[{"key": "vip_weekly", "productId": "vip_weekly", "name": "VIP أسبوعي", "priceCents": 199, "currency": "USD", "durationDays": 7, "bonusPerTask": 25, "enabled": true, "sortOrder": 0, "period": "WEEKLY", "badge": "", "perks": ["مكافأة إضافية على كل مهمة", "أولوية ظهور الحملات", "استهداف حسب الدولة والجنس", "شارة VIP"], "icon": "👑", "color": "#F5B300", "description": "VIP Weekly"},{"key": "vip_monthly", "productId": "vip_monthly", "name": "VIP شهري", "priceCents": 499, "currency": "USD", "durationDays": 30, "bonusPerTask": 50, "enabled": true, "sortOrder": 1, "period": "MONTHLY", "badge": "3 أيام مجاناً", "perks": ["مكافأة إضافية على كل مهمة", "أولوية ظهور الحملات", "استهداف حسب الدولة والجنس", "شارة VIP"], "icon": "👑", "color": "#F5B300", "description": "VIP Monthly"},{"key": "vip_pro_monthly", "productId": "vip_pro_monthly", "name": "VIP PRO شهري", "priceCents": 999, "currency": "USD", "durationDays": 30, "bonusPerTask": 100, "enabled": true, "sortOrder": 2, "period": "MONTHLY", "badge": "الأكثر طلباً", "perks": ["مكافأة إضافية على كل مهمة", "أولوية ظهور الحملات", "استهداف حسب الدولة والجنس", "شارة VIP"], "icon": "👑", "color": "#F5B300", "description": "VIP PRO Monthly"},{"key": "vip_quarterly", "productId": "vip_quarterly", "name": "VIP ثلاثة أشهر", "priceCents": 1299, "currency": "USD", "durationDays": 90, "bonusPerTask": 50, "enabled": true, "sortOrder": 3, "period": "QUARTERLY", "badge": "وفّر 13%", "perks": ["مكافأة إضافية على كل مهمة", "أولوية ظهور الحملات", "استهداف حسب الدولة والجنس", "شارة VIP"], "icon": "👑", "color": "#F5B300", "description": "VIP 3 months"},{"key": "vip_yearly", "productId": "vip_yearly", "name": "VIP سنوي", "priceCents": 3999, "currency": "USD", "durationDays": 365, "bonusPerTask": 50, "enabled": true, "sortOrder": 4, "period": "YEARLY", "badge": "وفّر 33%", "perks": ["مكافأة إضافية على كل مهمة", "أولوية ظهور الحملات", "استهداف حسب الدولة والجنس", "شارة VIP"], "icon": "👑", "color": "#F5B300", "description": "VIP Yearly"},{"key": "vip_pro_yearly", "productId": "vip_pro_yearly", "name": "VIP PRO سنوي", "priceCents": 7999, "currency": "USD", "durationDays": 365, "bonusPerTask": 100, "enabled": true, "sortOrder": 5, "period": "YEARLY", "badge": "وفّر 33%", "perks": ["مكافأة إضافية على كل مهمة", "أولوية ظهور الحملات", "استهداف حسب الدولة والجنس", "شارة VIP"], "icon": "👑", "color": "#F5B300", "description": "VIP PRO Yearly"}]'::jsonb || COALESCE((
          SELECT jsonb_agg(e || '{"enabled": false}'::jsonb)
          FROM jsonb_array_elements(COALESCE("valueJson"::jsonb #> '{vipPro,plans}', '[]'::jsonb)) e
          WHERE e ->> 'key' NOT IN ('vip_weekly', 'vip_monthly', 'vip_pro_monthly', 'vip_quarterly', 'vip_yearly', 'vip_pro_yearly')
        ), '[]'::jsonb)
      ), true),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'system_config';
