import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:tikboz/config/app_config.dart';
import 'package:tikboz/i18n/i18n.dart';
import 'package:tikboz/providers/auth_provider.dart';
import 'package:tikboz/services/app_state_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  Map<String, dynamic> userJson({Map<String, dynamic>? vip, String? until}) => <String, dynamic>{
        'id': 'u1',
        'email': 'a@example.com',
        'name': 'A',
        'points': '120',
        'vipProUntil': until,
        if (vip != null) 'vip': vip,
      };

  test('VIP badge follows the server state and disappears at expiry', () {
    final future = DateTime.now().add(const Duration(days: 3)).toIso8601String();
    final past = DateTime.now().subtract(const Duration(days: 1)).toIso8601String();
    final active = AuthUser.fromJson(userJson(until: future, vip: {
      'active': true,
      'badge': {'icon': '💎', 'label': 'VIP PRO', 'color': '#123456'},
    }));
    expect(active.isVipPro, isTrue);
    expect(active.vipIcon, '💎');
    expect(active.vipLabel, 'VIP PRO');
    expect(AuthUser.fromJson(userJson(until: future, vip: {'active': false})).isVipPro, isFalse, reason: 'suspended by an admin');
    expect(AuthUser.fromJson(userJson(until: past, vip: {'active': true})).isVipPro, isFalse, reason: 'expired');
    expect(AuthUser.fromJson(userJson(until: future)).isVipPro, isTrue, reason: 'older server: the date decides');
  });

  test('app state: maintenance, forced / optional update and localized texts', () async {
    final c = AppStateController();
    c.apply(<String, dynamic>{
      'maintenance': {
        'active': true,
        'titleAr': 'صيانة',
        'titleEn': 'Maintenance',
        'messageAr': 'نعود قريباً',
        'endsAt': DateTime.now().add(const Duration(hours: 1)).toUtc().toIso8601String(),
        'serverNow': DateTime.now().toUtc().toIso8601String(),
      },
      'update': {'available': true, 'required': false, 'allowLater': true, 'latestBuild': AppConfig.appBuild + 1},
      'links': {'privacyUrl': 'https://whsto.com/tikboz/privacy/', 'termsUrl': 'https://whsto.com/tikboz/terms/'},
    });
    expect(c.maintenanceActive, isTrue);
    expect(c.updateAvailable, isTrue);
    expect(c.updateRequired, isFalse);
    expect(c.expectedEnd, isNotNull);
    await I18n.instance.setLang('en');
    expect(c.text(c.maintenance, 'title'), 'Maintenance');
    expect(c.text(c.maintenance, 'message'), 'نعود قريباً', reason: 'falls back to Arabic when EN is empty');
    await I18n.instance.setLang('ar');
    expect(AppConfig.privacyUrl, 'https://whsto.com/tikboz/privacy/');
    c.apply(<String, dynamic>{'maintenance': {'active': false}, 'update': {'available': true, 'required': true}});
    expect(c.maintenanceActive, isFalse);
    expect(c.updateRequired, isTrue);
    c.dispose();
  });

  test('update / support buttons only open https links', () {
    expect(isSafeUpdateLink('https://play.google.com/store/apps/details?id=com.tikboost.wh.app'), isTrue);
    expect(isSafeUpdateLink('http://whsto.com'), isFalse);
    expect(isSafeUpdateLink('javascript:alert(1)'), isFalse);
    expect(isSafeUpdateLink(''), isFalse);
  });

  test('v1.6 strings are translated', () async {
    await I18n.instance.setLang('en');
    expect(tr('لاحقاً'), 'Later');
    expect(tr('تحديث الآن'), 'Update now');
    expect(tr('المكافأة القادمة: 500 نقطة عند 5 إحالة'), 'Next reward: 500 points at 5 referrals');
    await I18n.instance.setLang('fr');
    expect(tr('تحديث جديد متاح'), 'Une nouvelle mise à jour est disponible');
    await I18n.instance.setLang('ar');
  });
}
