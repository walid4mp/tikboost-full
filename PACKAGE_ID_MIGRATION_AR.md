# معرّف الحزمة (Android applicationId) — TIKBOZ v1.8

| البناء | الأمر | applicationId |
|---|---|---|
| Google Play (AAB) | `flutter build appbundle` | `com.whsto.tikboz` (المسجّل في Play Console) |
| نسخة الموقع (APK) | `flutter build apk` | `com.tikboost.wh.app` (تبقى كي تصل التحديثات لمن ثبّتها) |

- الاختيار تلقائي في `flutter-app/android/app/build.gradle`: كل بناء `bundle` يأخذ `com.whsto.tikboz`. يمكن فرض قيمة أخرى بالمتغير `TIKBOZ_APPLICATION_ID`.
- مساحة الأسماء (`namespace`) ومسارات Kotlin/Java ما زالت `com.tikboost.wh.app`. هذا لا يؤثر على معرّف التطبيق.
- Firebase (المشروع `tikboost-df79c`) فيه تطبيقا Android للحزمتين، و`google-services.json` يحتوي الاثنين.
- الخادم (Render): `GOOGLE_PLAY_PACKAGE_NAME=com.whsto.tikboz`، لأن التحقق من مشتريات Google Play يتم لتطبيق Play.
- مطلوب يدوياً: أضف بصمتَي SHA-1 وSHA-256 لمفتاح الرفع ولمفتاح Play App Signing إلى تطبيق Firebase `com.whsto.tikboz`، قبل تفعيل تسجيل الدخول بـGoogle في نسخة Play.
