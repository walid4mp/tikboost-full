import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:tikboz/config/app_config.dart';
import 'package:tikboz/i18n/i18n.dart';
import 'package:tikboz/i18n/translations_extra.dart';
import 'package:tikboz/services/api_client.dart';
import 'package:tikboz/services/request_id.dart';
import 'package:tikboz/widgets/countdown_text.dart';

DioException _err(int status, Map<String, dynamic> body) {
  final req = RequestOptions(path: '/x');
  return DioException(requestOptions: req, response: Response(requestOptions: req, statusCode: status, data: body));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  group('spin request ids', () {
    test('are RFC 4122 v4 UUIDs (36 chars, accepted by the server 8-64 rule)', () {
      final re = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
      for (var i = 0; i < 200; i++) {
        final id = newRequestId();
        expect(re.hasMatch(id), isTrue, reason: id);
        expect(id.length, 36);
      }
    });
    test('are unique', () {
      final ids = {for (var i = 0; i < 5000; i++) newRequestId()};
      expect(ids.length, 5000);
    });
  });

  group('countdown format', () {
    test('hours, minutes, seconds', () {
      expect(formatRemaining(const Duration(seconds: 0)), '00:00:00');
      expect(formatRemaining(const Duration(seconds: 59)), '00:00:59');
      expect(formatRemaining(const Duration(hours: 1, minutes: 2, seconds: 3)), '01:02:03');
      expect(formatRemaining(const Duration(hours: 23, minutes: 59, seconds: 59)), '23:59:59');
    });
    test('days above 24 hours, never negative', () {
      expect(formatRemaining(const Duration(days: 3, hours: 4, minutes: 5, seconds: 6)), '3 يوم 04:05:06');
      expect(formatRemaining(const Duration(days: 1), day: 'd'), '1 d 00:00:00');
      expect(formatRemaining(const Duration(seconds: -30)), '00:00:00');
    });
  });

  group('server errors shown to the user', () {
    test('coded 429 keeps the precise server message; uncoded 429 stays generic', () {
      expect(userFriendlyApiError(_err(429, {'message': 'انتظر 42 ثانية قبل طلب رمز جديد.', 'code': 'RESEND_COOLDOWN'})),
          'انتظر 42 ثانية قبل طلب رمز جديد.');
      expect(userFriendlyApiError(_err(429, {'message': 'Too many requests'})), 'عدد المحاولات كبير. حاول مرة أخرى بعد قليل.');
    });
    test('English validation messages become Arabic', () {
      expect(userFriendlyApiError(_err(400, {'message': 'Invalid code', 'code': 'VALIDATION'})), 'الرمز يتكون من 6 أرقام.');
      expect(userFriendlyApiError(_err(400, {'message': 'Passwords do not match', 'code': 'VALIDATION'})), 'كلمتا المرور غير متطابقتين.');
    });
    test('a revoked session explains why the user is signed out', () {
      expect(userFriendlyApiError(_err(401, {'message': 'x', 'code': 'SESSION_REVOKED'})), contains('سجّل الدخول من جديد'));
    });
    test('code and extra data are readable', () {
      final e = _err(403, {'message': 'm', 'code': 'EMAIL_NOT_VERIFIED', 'data': {'email': 'a@b.c', 'resendAfterSeconds': 60}});
      expect(apiErrorCode(e), 'EMAIL_NOT_VERIFIED');
      expect(apiErrorData(e)['email'], 'a@b.c');
      expect(apiErrorCode(Exception('x')), '');
    });
    test('only answer-less failures are retried', () {
      final req = RequestOptions(path: '/wheel/spin');
      expect(isNoResponseError(DioException(requestOptions: req, type: DioExceptionType.receiveTimeout)), isTrue);
      expect(isNoResponseError(DioException(requestOptions: req, type: DioExceptionType.connectionError)), isTrue);
      expect(isNoResponseError(_err(429, {'code': 'DAILY_SPIN_LIMIT'})), isFalse);
    });
  });

  group('contact details from whsto.com', () {
    test('the published site values replace the API ones (empty = hidden channel)', () {
      AppConfig.email = 'old@example.test';
      AppConfig.whatsapp = '+10000000000';
      final applied = AppConfig.applySiteContact({
        'ok': true,
        'email': 'support@example.test',
        'whatsapp': '+213 555 12 34 56',
        'whatsapp_link': 'https://wa.me/213555123456',
        'tiktok': '',
        'instagram': 'https://www.instagram.com/example.test/',
        'facebook': '',
      });
      expect(applied, isTrue);
      expect(AppConfig.email, 'support@example.test');
      expect(AppConfig.whatsappChatUrl, 'https://wa.me/213555123456');
      expect(AppConfig.whatsappDisplayValue, '213555123456');
      final keys = AppConfig.enabledContactLinks.map((l) => l['key']).toList();
      expect(keys, containsAll(<String>['whatsapp', 'instagram', 'email']));
      expect(keys.contains('tiktok'), isFalse);
      expect(keys.contains('facebook'), isFalse);
    });
    test('anything but an ok answer changes nothing', () {
      AppConfig.email = 'kept@example.test';
      expect(AppConfig.applySiteContact({'ok': false, 'email': 'x@example.test'}), isFalse);
      expect(AppConfig.applySiteContact(null), isFalse);
      expect(AppConfig.email, 'kept@example.test');
    });
  });

  group('translations of the new screens', () {
    test('every added string has English and French', () {
      for (final e in kTrExtra.entries) {
        expect(e.value.length, 2, reason: e.key);
        expect(e.value[0].trim(), isNotEmpty, reason: e.key);
        expect(e.value[1].trim(), isNotEmpty, reason: e.key);
      }
    });
    test('strings with numbers are translated by rules', () async {
      await I18n.instance.setLang('en');
      expect(tr('إعادة إرسال الرمز بعد 00:42'), 'Resend the code in 00:42');
      expect(tr('الرمز غير صحيح. المحاولات المتبقية: 3'), 'Wrong code. Attempts left: 3');
      expect(tr('تحتاج 100 دعوة مؤهلة للمشاركة. المتاح لديك: 50.'), 'You need 100 qualified invites to take part. You have 50.');
      await I18n.instance.setLang('fr');
      expect(tr('عجلة الإحالة'), 'Roue de parrainage');
      expect(tr('ترتيبك: 7 — دعواتك المؤهلة: 42'), 'Votre rang : 7 — vos invitations validées : 42');
      await I18n.instance.setLang('ar');
      expect(tr('عجلة الإحالة'), 'عجلة الإحالة');
    });
  });
}
