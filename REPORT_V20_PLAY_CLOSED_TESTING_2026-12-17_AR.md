# TIKBOZ 2.0.0 (19) — الرفع إلى Closed Testing ومراجعة إعدادات Google Play (17 ديسمبر 2026)

كل ما في هذا التقرير مأخوذ من ردود Google Play Developer API الفعلية في سجلات GitHub Actions.

## 1. البناء والرفع (تم ✅)
التشغيل: [50137527121](https://github.com/walid4mp/tikboost-full/actions/runs/50137527121).
- **مصدر البناء:** الفرع `claude/funny-maxwell-coew78`، الـ commit `5dcc04c`.
- **الاختبارات:** خادم + Postgres، وFlutter analyze/test، واختبار أداة Play. كلها نجحت.

| البند | النتيجة (من Google / bundletool) |
|---|---|
| بناء AAB موقّع | نجح (67.2 MB). sha256 `28fef622cdcb7286ffe8d9fae4cc07a8de857419de25d4561495a294a0c036e5` |
| اسم الحزمة | `com.whsto.tikboz` (لم يتغيّر) |
| الإصدار | versionName **2.0.0**، versionCode **19**. أكبر رمز سابق في كل المسارات كان 18 |
| targetSdk | 36 |
| التوقيع | مفتاح الرفع نفسه: `CN=tikboost.wh`، SHA-256 `50:6D:C1:86:…:C4:59`. `jarsigner`: verified |
| الأذونات | لا يوجد `com.android.vending.BILLING`. الموجود: INTERNET، الإشعارات، AD_ID / AdServices (AdMob)، FOREGROUND_SERVICE، WAKE_LOCK، VIBRATE، RECEIVE_BOOT_COMPLETED، ACCESS_NETWORK_STATE |
| الرفع | `bundle accepted: versionCode 19` |
| الإصدار على المسار | track **alpha** (Closed testing)، release «2.0.0 (19)»، status **completed**، `committed: true` |
| التحقق بعد الرفع | قراءة المسار من جديد: `found: true`، مسار alpha يحمل versionCodes `[19]` |
| الإرسال للمراجعة | **لم يُرسل تلقائياً.** ردّ Google: هذا الحساب لا يقبل إرسال التغييرات للمراجعة من الـ API، فحُفظت بـ `changesNotSentForReview=true` |

- **لم يُلمس:** Production، وOpen testing (`beta`).
  - أداة الرفع ترفض الاثنين: production منذ البداية، وbeta أُضيف الآن.
  - لم تُعدَّل قوائم المختبرين: الـ API لا يغيّرها عند الرفع.
- **رابط Play Console:** https://play.google.com/console/developers → TIKBOZ → Test and release → Testing → Closed testing.
  - الرابط المباشر يحتاج معرّف المطوّر الرقمي، وهو غير متاح للـ API.

## 2. منتجات الشراء (تحقّق ✅)
`products` قرأ من Play Console النتيجة: `oneTimeProducts: []`، `subscriptions: []`، `none: true`.
لا توجد أي منتجات أو اشتراكات مدفوعة.

## 3. نص المتجر (تغيّر ✅)
- **النص القديم:** كان النص العربي موضوعاً تحت اللغة en-US. وكان يذكر «طلب متابعين/إعجابات/مشاهدات» و«استبدال النقاط بالخدمات».
- **النص الجديد:** طُبّق من `tools/play/listing.json`.
  - التشغيل التجريبي [50140179198](https://github.com/walid4mp/tikboost-full/actions/runs/50140179198) نجح.
  - الحفظ الفعلي [50140457573](https://github.com/walid4mp/tikboost-full/actions/runs/50140457573): `committed: true`.
- **القراءة بعد الحفظ:**
  - en-US (إنجليزي): «Free app: earn points with tasks, promote your content, win free VIP.»
  - ar (عربي، أُنشئ): «تطبيق مجاني: اكسب نقاطاً بالمهام، روّج لمحتواك، واربح VIP مجاناً.»
  - الوصف الكامل يقول: «completely free: no purchases, subscriptions or payments»، والنقاط بلا قيمة نقدية ولا تُسحب.
- **الفيديو الحالي** بقي كما هو.
- **المراجعة:** حُفظ النص بلا إرسال للمراجعة. يُرسل مع الإصدار من «Publishing overview».

## 4. لم يمكن تغييره عبر الـ API — يجب أن تغيّره يدوياً
لا يتوفر هنا متصفّح مسجَّل الدخول في Play Console. الـ API لا يقرأ ولا يغيّر التسعير، ولا إعلان الميزات المالية، ولا Data safety (لـ Data safety واجهة كتابة فقط، ولا تُستخدم دون مراجعتك).

### أ. سياسة الخصوصية والشروط على whsto.com — **قبل الإرسال للمراجعة**
قرأتُ الصفحتين المنشورتين الآن (17 ديسمبر 2026). **ما زالتا تصفان الدفع:**
- **الخصوصية (آخر تحديث 5 ديسمبر 2026):**
  - «بيانات الدفع… عند الدفع اليدوي نحفظ… صورة الإثبات».
  - «معالجة المشتريات والاشتراكات (VIP)».
  - «Google Play Billing».
  - «PayPal إذا فعّلنا الدفع به».
- **الشروط (آخر تحديث 21 نوفمبر 2026):**
  - القسم «6. الاشتراكات والمدفوعات».
  - «شراء باقات النقاط».
  - «الدفع اليدوي».

هذا لم يعد صحيحاً. الصفحتان ليستا في المستودع، فلا أستطيع تعديلهما.
النصوص البديلة الجاهزة في `docs/legal/PRIVACY_TERMS_CHANGES_AR.md`.
**انشرها قبل الضغط على «Send for review»**، حتى لا يجد المراجع تعارضاً بين السياسة والتطبيق.

### ب. Monetize ← App pricing
- تحقّق أن السعر **Free**.
- التطبيق لا يحتوي على أي منتج، لكن لا أستطيع قراءة إعداد السعر من الـ API، فلا أؤكد أنه مُدرج «مجاني» إلا بعد أن تراه.
- ملاحظة: بعد أن يصبح التطبيق مجانياً لا يمكن جعله مدفوعاً لاحقاً. هذا متوافق مع ما طلبته.

### ج. Policy and programs ← App content ← Financial features
- الخيار الصادق الآن: **«My app doesn't provide any financial features»**.
- السبب: لا يوجد في التطبيق دفع، ولا تحويل أموال، ولا محفظة، ولا قروض، ولا عملات مشفّرة، ولا تداول.
- النقاط والجوائز والإحالات مجانية، ولا قيمة نقدية لها، ولا تُشترى ولا تُسحب ولا تُحوَّل. هذه ليست «ميزات مالية» بتعريف Google.

### د. App content ← Data safety
الجمع الفعلي في الإصدار 2.0، بحسب الكود:

| النوع | الحالة |
|---|---|
| Personal info | البريد، والاسم، ومعرّفات المستخدم. وإن أدخلها المستخدم: الجنس والدولة |
| App activity | التفاعلات داخل التطبيق: المهام، والحملات، ونتائج العجلة |
| Device or other IDs | معرّف الإعلانات (AdMob)، ورمز FCM، ومعرّف التثبيت |
| Purchase history | **أزلها**: الإصدار 2.0 لا يجمعها. السجلات القديمة محفوظة للمحاسبة فقط، ولا يُجمع جديد |
| Financial info | لا يُجمع |
| Data deletion | يبقى «نعم»: داخل التطبيق + الصفحة `docs/delete-account.html` |

- **التوقيت:** عدّل Purchase history بعد أن يصبح الإصدار 2.0 هو المنشور على المسار، وليس قبله.
- **الإجابات الأخرى:** راجعها على هذا الأساس. لم أغيّر شيئاً منها.

### هـ. Ads
يبقى **«Yes, my app contains ads»** (AdMob).
- **تنبيه من البناء:** الـ secret `ADMOB_APP_ID` غير مضبوط في GitHub، لذلك يحمل هذا الـ AAB معرّف AdMob **التجريبي** من Google.
  - النتيجة: لا إيرادات إعلانات في هذا البناء.
  - هذا مقبول في Closed Testing، لكن أضِف المعرّف الحقيقي قبل أي إنتاج.

### و. Monetization setup
- لا توجد منتجات تُحذف (0).
- **Payments profile:** لا تحذفه. هو مرتبط بحساب المطوّر لا بالتطبيق، وحذفه تغيير في حساب المطوّر.

### ز. الإرسال للمراجعة
افتح: Publishing overview ← راجع التغييرات (الإصدار 2.0.0 (19) على alpha، ونص المتجر) ← **Send changes for review**.
افعل ذلك بعد الخطوة (أ).

## 5. الخادم
- **لم يُنشر على Render** إصدار الخادم الجديد.
- التطبيق 2.0 يعمل مع الخادم الحالي: يستخدم واجهات موجودة فيه (`/vip/status`، `/vip/rewards/claim`، العجلات، المهام).
- لكن الخادم الحالي ما زال يقبل طلبات الشراء من الإصدارات القديمة. نشره ينتظر موافقتك.
