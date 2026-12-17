// TIKBOZ v1.8 / v2.0: the (free) VIP source, referral reasons, the AR/EN/FR texts, and no payment code left.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:tikboz/i18n/i18n.dart';
import 'package:tikboz/i18n/translations_v18.dart';
import 'package:tikboz/screens/referrals_screen.dart' show referralRejectReason;
import 'package:tikboz/services/vip_status.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));
  tearDown(() async => I18n.instance.setLang('ar'));

  group('VIP is free (v2.0)', () {
    test('the source of the current VIP in AR / EN / FR; an old paid period is never shown as a purchase', () async {
      expect(vipSourceLabel('REFERRAL_WHEEL'), 'جائزة من عجلة الإحالات');
      expect(vipSourceLabel('PLAY'), 'فترة VIP سابقة');
      expect(vipSourceLabel(null), 'VIP مجاني');
      await I18n.instance.setLang('en');
      expect(tr(vipSourceLabel('LUCKY_WHEEL')), 'Prize from the lucky wheel');
      expect(tr(vipSourceLabel('ADMIN')), 'Granted by the TIKBOZ team');
      expect(tr(vipSourceLabel(null)), 'Free VIP');
      await I18n.instance.setLang('fr');
      expect(tr(vipSourceLabel('PLAY')), 'Période VIP précédente');
    });
  });

  test('why a referral did not count', () async {
    expect(referralRejectReason('SAME_DEVICE'), 'سُجّل الحساب من نفس جهازك');
    expect(referralRejectReason('NO_OWN_DEVICE'), 'الجهاز مستخدم مسبقاً لحساب آخر');
    expect(referralRejectReason(null), '');
    expect(referralRejectReason('حساب وهمي'), 'حساب وهمي', reason: 'a reason typed by the team is shown as is');
    await I18n.instance.setLang('en');
    expect(tr(referralRejectReason('SAME_DEVICE')), 'The account was created on your own device');
  });

  test('every v1.8 text has an English and a French translation', () {
    for (final e in kTrV18.entries) {
      expect(e.value.length, 2, reason: e.key);
      expect(e.value[0].trim(), isNotEmpty, reason: 'EN ${e.key}');
      expect(e.value[1].trim(), isNotEmpty, reason: 'FR ${e.key}');
      expect(RegExp(r'[؀-ۿ]').hasMatch(e.value[0] + e.value[1]), isFalse, reason: 'no Arabic left in ${e.key}');
    }
  });

  test('the default fair-draw rules of the server are translated (published in the 3 languages)', () async {
    // the exact text of backend/src/services/wheelEngine.js DEFAULT_TERMS
    final backend = File('../backend/src/services/wheelEngine.js');
    if (!backend.existsSync()) return; // the app checked out alone
    final src = backend.readAsStringSync();
    final parts = RegExp(r"const DEFAULT_TERMS = ([^;]+);").firstMatch(src)!.group(1)!;
    final text = RegExp(r"'([^']*)'").allMatches(parts).map((m) => m.group(1)).join();
    await I18n.instance.setLang('en');
    expect(tr(text), startsWith('The prize is decided only on the TIKBOZ server'));
    await I18n.instance.setLang('fr');
    expect(tr(text), startsWith('Le prix est déterminé uniquement sur le serveur TIKBOZ'));
  });

  test('pattern rules of v1.8', () async {
    await I18n.instance.setLang('en');
    expect(tr('ينتهي في 05/01/2027 • متبقٍ 22 يوم'), 'Ends on 05/01/2027 • 22 days left');
    expect(tr('30 يوم • +25 نقطة لكل مهمة'), '30 days • +25 points per task');
    await I18n.instance.setLang('fr');
    expect(tr('عجلة الإحالات • 14/12/2026'), 'Roue des parrainages • 14/12/2026');
  });

  test('v2.0: no purchase, payment, store or billing code is left in the app', () {
    final banned = RegExp(r'in_app_purchase|InAppPurchase|BillingClient|play_billing|/packages|/offers|/billing|/payments|/vip/subscribe|/user/purchases|manual_transfer|paypal|binance|redotpay|baridimob|usdt|receiptImageData|priceCents|ShopScreen|PaymentHistory|/shop', caseSensitive: false);
    final hits = <String>[];
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      if (f.path.contains('${Platform.pathSeparator}i18n${Platform.pathSeparator}')) continue; // old translation keys are harmless text
      final lines = f.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        if (banned.hasMatch(lines[i])) hits.add('${f.path}:${i + 1}: ${lines[i].trim()}');
      }
    }
    expect(hits, isEmpty);
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(pubspec.contains('in_app_purchase'), isFalse, reason: 'no Google Play Billing library (no BILLING permission)');
  });
}
