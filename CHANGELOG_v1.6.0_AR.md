# TIKBOZ v1.6.0 — التحكم الكامل من لوحة الإدارة + إصلاحات أمنية

الفرع: `dev/tikboz-v1.6` • تطبيق Flutter: `1.6.0+13` • الترحيل: `20261207120000_tikboz_v16_admin_control` (إضافي فقط).

## 1) المشاكل التي وُجدت وأسبابها

| # | المشكلة | السبب الحقيقي | الإصلاح |
|---|---|---|---|
| 1 | رمز الاستعادة يظهر في لوحة الإدارة ولا يصل للبريد | سجلات Render (2026-12-06 02:01): ‏Brevo ردّ `HTTP 400 email is not valid in to`. ‏`isEmail()` يقبل أحرفاً عربية/علامات اتجاه غير مرئية/أرقاماً هندية في العنوان، فيُحفظ عنوان لا يقبله أي مزود. ثم كان الخادم يُظهر «تم الإرسال» رغم الفشل. | تنظيف المدخل (حذف العلامات غير المرئية، تحويل الأرقام)، رفض العناوين غير اللاتينية للحسابات الجديدة، عدم «تخمين» عنوان لحساب قديم، تسجيل كل إرسال في `EmailLog` بدون الرمز، وإرجاع خطأ صريح (503/422) بدل نجاح وهمي. |
| 2 | تصعيد صلاحيات | `PUT /admin/users/:id/role` و`PUT /admin/users/:id` كانا يسمحان لأي مشرف لديه `users` بمنح `SUPER_ADMIN` (حتى لنفسه). | تغيير الأدوار للمشرف العام فقط، منع تغيير الدور الذاتي، تأكيد كلمة المرور لمنح SUPER_ADMIN، منع إزالة آخر مشرف عام، إنهاء الجلسات بعد تغيير الدور. |
| 3 | مشرف بدون قائمة صلاحيات = كل الصلاحيات | `hasAdminPermission` كان يعيد `true` عند قائمة فارغة. | صلاحيات افتراضية حسب الدور (أقل صلاحية)؛ الصلاحيات الخطرة لا تُمنح افتراضياً أبداً. |
| 4 | رمز الاستعادة الاحتياطي متاح لكل من لديه `users` وقائمة الطلبات ترجع `encryptedCode` | تصميم v1.5 | صلاحية مستقلة `password_reset_reveal`، سبب إلزامي، تسجيل كل كشف، القائمة لا تحتوي الرمز أبداً. |
| 5 | فقدان تحديثات النقاط تحت الضغط | `adjustPoints` كان يقرأ ثم يكتب الرصيد (read-modify-write). | تحديث ذري واحد مع شرط عدم السالب + مفتاح idempotency فريد + سجل قبل/بعد. |
| 6 | اعتماد طلب شراء/VIP مرتين = نقاط/مدة مضاعفة | لا يوجد شرط حالة عند الاعتماد. | انتقال شرطي `PENDING → APPROVED` داخل معاملة واحدة + مفتاح `purchase:<id>`. |
| 7 | رفض طلب مدفوع يترك النقاط | `reject` بدون شرط حالة. | الرفض لـ PENDING فقط؛ المدفوع يمر عبر «استرجاع» يسحب النقاط. |
| 8 | ميزة VIP «مكافأة إضافية لكل مهمة» معروضة في المتجر وغير مطبّقة | الخادم لم يستعمل `plan.bonusPerTask`. | قاعدة «+5» في الخادم مع خيار قيمة الباقة لمشتركي VIP. |
| 9 | روابط VIP القديمة للإدارة تتجاوز نظام الصلاحيات | `/api/vip/admin*` بأدوار فقط. | تتطلب صلاحية `vip`. |
| 10 | حذف المستخدم من اللوحة يفشل أو يحذف بيانات | `prisma.user.delete` (FK RESTRICT). | حذف = إخفاء الهوية (نفس حذف المالك) للمشرف العام فقط مع كتابة DELETE. |
| 11 | إعادة إضافة باقات VIP وطرق الدفع المحذوفة تلقائياً | `normalizeSettings` يعيد «الافتراضيات» في كل قراءة. | تُضاف مرة واحدة فقط (`plansSeeded`, `methodsSeeded`). |
| 12 | روابط الخصوصية/الشروط القديمة تبقى | القيم المخزنة تتغلب على الافتراضية. | أي رابط فارغ/HTTP/يحتوي tikboost يُستبدل تلقائياً بالرابط الرسمي. |
| 13 | قائمة الإحالات في التطبيق تُظهر بريد المدعوين كاملاً | `select email` | البريد مُقنّع. |
| 14 | دخول لوحة الإدارة بدون حد للمحاولات | — | 8 محاولات/15 دقيقة لكل بريد+IP. |
| 15 | اختبارات CI القديمة لا تعمل (لم تُشغَّل سابقاً) | `asyncHandler` لا يُرجع الوعد + اختبارات التسجيل بدون `clientFeatures` | إصلاح الاثنين. |

## 2) قاعدة البيانات (ترحيل إضافي فقط — لا حذف ولا Reset)
- جداول جديدة: `PointBatch`, `PaymentEvent`, `VipRewardClaim`, `EmailLog`, `ReferralAdjustment`, `ReferralMilestoneAward`, `AppRelease`.
- أعمدة جديدة: `User(referralAdjustTotal, referralAdjustReward, vipPlanKey)`، `PointLog(actorId, balanceBefore, kind, idempotencyKey UNIQUE, batchId)`، `Purchase(providerRef UNIQUE, failedAt, cancelledAt, refundedAt, refundShortfall, updatedAt)`، `PointPackage(description, badge, discountPct, offerStartsAt, offerEndsAt)`، `VipSubscription(kind, durationDays, actorId, suspendedAt, remainingMs, cancelledAt)`.
- قيم enum جديدة: `PurchaseStatus(FAILED, CANCELLED)`, `VipSubscriptionStatus(SUSPENDED, CANCELLED)`.
- Triggers: `PointLog`, `AdminLog`, `ReferralAdjustment` لا تقبل UPDATE/DELETE (إلا حذف تتابعي لمستخدم محذوف، أو جلسة صيانة صريحة `SET LOCAL app.allow_ledger_maintenance='on'`).
- الترحيل idempotent ويُطبَّق أيضاً عند الإقلاع (`self-heal-schema.js`). تم اختباره على PostgreSQL 16 حقيقي (محلياً وفي CI).
- **التراجع:** إعادة نشر الإصدار السابق تعمل مع القاعدة الجديدة (الأعمدة الجديدة اختيارية/لها قيم افتراضية والكود القديم لا يعدّل السجلات).

## 3) واجهات API الجديدة (كلها بصلاحية صريحة)
- `/api/admin/me` • `/maintenance` (+`/history`) • `/updates` (+`/releases`) • `/settings/links` • `/links/check`
- `/email/status|test|logs` • `/points/users[/:id[/adjust]]` • `/points/bulk[/preview]` • `/points/batches[/:id[/resume]]` • `/points/ledger` • `/points/task-bonus`
- `/referrals/users/:id[/adjust]` • `/referrals/adjustments` • `/referrals/program`
- `/vip/settings` • `/vip/subscribers` • `/vip/users/:id[/action]`
- `/payments/methods` • `/payments/transactions[/:id/action]` • `/payments/events` • `/audit`
- عامة: `GET /api/app/state?build=N` • `POST /api/vip/rewards/claim` • `GET /api/referrals/history` • `POST /api/payments/paypal/webhook`

## 4) الصلاحيات
`dashboard users campaigns purchases reports notifications logs ads packages offers rewards wheels admins settings analytics points points_bulk referrals referrals_reset vip payments maintenance email password_reset_reveal audit`.
الافتراضي: ADMIN = الكل عدا (admins, points_bulk, referrals_reset, password_reset_reveal) • MODERATOR = dashboard, users, campaigns, reports, notifications, logs • FINANCE = dashboard, purchases, packages, offers, payments, vip, points, logs, analytics.

## 5) إعدادات يجب إضافتها/تصحيحها في Render
| المتغير | الحالة | المطلوب |
|---|---|---|
| `PAYPAL_CLIENT_SECRE` | اسم خاطئ (ينقصه T) | أعد تسميته `PAYPAL_CLIENT_SECRET` |
| `PAYPAL_MODE` | غير موجود ⇒ sandbox | `live` عند تفعيل حساب PayPal Business حقيقي |
| `PAYPAL_WEBHOOK_ID` | جديد | معرّف الـ Webhook من PayPal Developer (Event: PAYMENT.CAPTURE.*) ورابطه `https://tikboost-api-v2.onrender.com/api/payments/paypal/webhook` |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | غير موجود | مفتاح Service Account مربوط بـ Play Console (للتحقق من مشتريات Google Play) |
| `schema` | متغير زائد | يمكن حذفه |
| `EMAIL_API_KEY`, `MAIL_FROM` | موجودان | يُفضّل `MAIL_FROM="TIKBOZ Security <security@whsto.com>"` مع نطاق موثّق (SPF/DKIM) في Brevo |
| `PASSWORD_RESET_TTL_MIN` | اختياري | بين 10 و15 (بدونه تكون المدة 15 دقيقة) |

## 6) الاختبارات
- Backend offline: 129 اختباراً (منها 49 جديدة لـ v1.6).
- PostgreSQL + HTTP حقيقي (CI): `test/v16-postgres.integration.test.js` (Triggers، التزامن، المفاتيح الفريدة، API الإدارة، الإحالات 20+10=30، الصيانة، الروابط).
- Flutter: `test/v16_logic_test.dart` + analyze + build APK/AAB في GitHub Actions.
- فحص البريد الحقيقي: `.github/workflows/live-email-check.yml` (صندوق mail.tm مؤقت؛ لا يطبع أي رمز).
