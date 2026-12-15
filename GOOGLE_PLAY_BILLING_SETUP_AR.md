# إعداد Google Play Billing — TIKBOZ v1.8

منذ الإصدار 1.8 أصبح **Google Play Billing الطريقة الوحيدة للدفع** داخل التطبيق: باقات النقاط والعروض واشتراكات VIP.
أُزيلت طرق الدفع الأخرى (التحويل اليدوي، PayPal، Binance Pay، RedotPay، BaridiMob، USDT) من التطبيق والخادم ولوحة الإدارة.
مساراتها القديمة تجيب الآن `410 PAYMENT_METHOD_REMOVED`. سجلات المعاملات القديمة بقيت كما هي في «المدفوعات».

> ⚠️ **لا يُعتبر الدفع جاهزاً للإنتاج قبل نجاح شراء حقيقي من جهاز Android على مسار اختبار (حساب مختبِر مرخّص).**
> الاختبارات الآلية في المستودع تستخدم نسخة اختبار من Google Play API (`backend/test/helpers/fakeGooglePlay.js`).
> هذه النسخة تثبت منطق الخادم فقط، ولا تثبت صحة إعدادات حسابك في Play Console.

## 1) ما يحتاجه الخادم (Render → Environment) — أسرار، لا تُوضع في التطبيق أبداً

| المتغير | القيمة |
|---|---|
| `GOOGLE_PLAY_PACKAGE_NAME` | `com.whsto.tikboz` (حزمة تطبيق Google Play؛ نسخة الموقع APK تبقى `com.tikboost.wh.app`) |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | محتوى ملف JSON لحساب الخدمة كاملاً |
| `GOOGLE_PLAY_RTDN_AUDIENCE` + `GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT` | (موصى به) لمصادقة إشعارات Pub/Sub عبر OIDC |
| `GOOGLE_PLAY_RTDN_TOKEN` | (بديل) سرّ عشوائي طويل يُضاف إلى رابط الدفع `?token=` |

### خطوات حساب الخدمة
1. Google Cloud: فعّل **Google Play Android Developer API**.
2. أنشئ Service Account وأنشئ له مفتاح JSON.
3. Play Console → **Users and permissions**: ادعُ بريد حساب الخدمة. امنحه صلاحية عرض البيانات المالية وإدارة الطلبات والاشتراكات (View financial data, Manage orders and subscriptions).
4. انتظر حتى تسري الصلاحية، وقد يستغرق ذلك ساعات. بعدها تعرض لوحة الإدارة «▶️ الدفع (Google Play)» حالة «مضبوط».

## 2) المنتجات في Play Console (المعرّفات يجب أن تطابق حرفياً)

| في TIKBOZ | في Play Console | النوع |
|---|---|---|
| باقة نقاط: حقل `slug` | معرّف المنتج | منتج داخل التطبيق (consumable) |
| عرض: حقل «معرّف منتج Google Play» في نموذج العرض | معرّف المنتج (بسعر العرض) | منتج داخل التطبيق، والعرض مرتبط بباقة نقاط |
| باقة VIP: «معرّف Google Play» (`productId`، وإلا يُستخدم `key`) | معرّف الاشتراك | اشتراك (Subscription) مع Base plan |
| خصم VIP من العجلة: «منتجات Google Play المخفّضة» في باقة VIP (`20=vip_month_20off`) | اشتراك منفصل بالسعر المخفّض | اشتراك |

السعر الذي يدفعه المستخدم هو سعر Google Play. اضبط السعر المعروض في لوحة الإدارة ليطابقه.

## 3) إشعارات RTDN (التجديد، الإلغاء، الإيقاف، الاسترداد)
1. Pub/Sub: أنشئ Topic. امنح `google-play-developer-notifications@system.gserviceaccount.com` صلاحية Publisher على هذا الـTopic.
2. أنشئ Subscription من نوع **Push** إلى: `https://<الخادم>/api/billing/google-play/rtdn`
   - مع **Enable authentication**: اختر حساب الخدمة، وضع نفس الـAudience في `GOOGLE_PLAY_RTDN_AUDIENCE`، وضع بريد حساب الخدمة في `GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT`.
   - أو بدون OIDC: أضف `?token=<GOOGLE_PLAY_RTDN_TOKEN>` إلى الرابط.
3. Play Console → **Monetization setup** → Real-time developer notifications: ضع اسم الـTopic، ثم «Send test notification». يُسجَّل الإشعار التجريبي بحالة `IGNORED` في «المدفوعات → الأحداث».

## 4) ما يفعله الخادم (لا يُمنح شيء من نتيجة الهاتف وحدها)
- **التحقق**: `purchases.products.get` للنقاط، و`purchases.subscriptionsv2.get` لـVIP.
- **ربط الحساب**: التطبيق يمرّر `obfuscatedAccountId` = تجزئة لمعرّف المستخدم. شراء لحساب TIKBOZ آخر يُرفض (409).
- **منع التكرار**: رمز الشراء يُخزَّن كبصمة SHA-256، مع قيد فريد وقفل في قاعدة البيانات. الشراء نفسه لا يُمنح مرتين.
- **إنهاء الشراء**: النقاط تُستهلك (consume) بعد إضافتها. الاشتراك يُقَرّ به (acknowledge). الشراء الذي لم يُقَرّ به يستردّه Google تلقائياً خلال 3 أيام.
- **الاشتراك**: التجديد والإلغاء والإيقاف المؤقت والاسترجاع والانتهاء تصل عبر RTDN، ويُعاد حساب تاريخ نهاية VIP. أيام VIP المجانية من العجلات تبقى منفصلة ولا تضيع عند تجديد أو استرداد الاشتراك المدفوع.
- **الاسترداد والإلغاء (voided)**: النقاط المشتراة تُسحب، واشتراك VIP المدفوع يُلغى.
- **استعادة المشتريات**: زر في المتجر يستدعي `POST /api/billing/google-play/restore`.
- **VIP المجاني**: من لديه VIP فعّال (مدفوع أو جائزة أو منحة) لا تظهر له أزرار الدفع (`canPurchase=false`)، ويرى مصدر اشتراكه.

## 5) قائمة التحقق قبل الإطلاق
- [ ] رفع نسخة 1.8.0 (build 15) إلى مسار اختبار داخلي.
- [ ] إضافة حسابات License testers في Play Console.
- [ ] شراء باقة نقاط حقيقي، والتأكد من إضافة النقاط ومن ظهور المعاملة في «المدفوعات».
- [ ] اشتراك VIP، وتجديد سريع (اشتراكات المختبرين تتجدد كل بضع دقائق)، ثم إلغاء وانتهاء.
- [ ] استرداد من Play Console (Orders → Refund)، والتأكد من سحب النقاط وإلغاء VIP عبر RTDN.
- [ ] زر «استعادة المشتريات» على جهاز آخر بنفس حساب Google.
