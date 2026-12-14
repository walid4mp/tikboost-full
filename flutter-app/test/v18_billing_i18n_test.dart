// TIKBOZ v1.8: Google Play Billing decisions of the app, the VIP source, referral reasons and the AR/EN/FR texts.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:tikboz/i18n/i18n.dart';
import 'package:tikboz/i18n/translations_v18.dart';
import 'package:tikboz/screens/referrals_screen.dart' show referralRejectReason;
import 'package:tikboz/services/play_billing.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));
  tearDown(() async => I18n.instance.setLang('ar'));

  group('Google Play catalog from GET /billing/google-play/config', () {
    test('one-time products and subscriptions are told apart, the account id is kept', () {
      final c = PlayCatalog.fromJson({
        'configured': true, 'billingAccountId': 'a' * 64,
        'inapp': ['points_1000', ' offer_x ', ''], 'subs': ['vip_month', 'vip_month_20off'],
      });
      expect(c.configured, isTrue);
      expect(c.accountId, 'a' * 64);
      expect(c.inapp, {'points_1000', 'offer_x'});
      expect(c.isSubscription('vip_month_20off'), isTrue);
      expect(c.isSubscription('points_1000'), isFalse);
    });
    test('a server without Google Play keys: nothing can be bought, nothing crashes', () {
      final c = PlayCatalog.fromJson({'configured': false, 'billingAccountId': null});
      expect(c.configured, isFalse);
      expect(c.accountId, isNull);
      expect(PlayCatalog.fromJson(null).inapp, isEmpty);
    });
  });

  group('the verify request', () {
    test('a points package sends its package id, not a plan', () {
      expect(playVerifyBody(productId: 'points_1000', purchaseToken: 't', subscription: false, packageId: 'p1', planKey: 'ignored'),
          {'productId': 'points_1000', 'purchaseToken': 't', 'type': 'inapp', 'packageId': 'p1'});
    });
    test('an offer sends its offer id', () {
      expect(playVerifyBody(productId: 'offer_x', purchaseToken: 't', subscription: false, offerId: 'o1')['offerId'], 'o1');
    });
    test('a VIP subscription bought with a wheel discount sends the plan and the coupon', () {
      expect(playVerifyBody(productId: 'vip_month_20off', purchaseToken: 't', subscription: true, planKey: 'vip_month', discountRewardId: 'r1', packageId: 'x'),
          {'productId': 'vip_month_20off', 'purchaseToken': 't', 'type': 'subs', 'planKey': 'vip_month', 'discountRewardId': 'r1'});
    });
  });

  group('what the app does with the server answer (the phone result alone is never trusted)', () {
    test('granted now or before: the purchase is completed on the device', () {
      expect(playOutcome(201, {'status': 'GRANTED'}), PlayOutcome.granted);
      expect(playOutcome(201, {'status': 'ACTIVE'}), PlayOutcome.granted);
      expect(playOutcome(200, {'status': 'ALREADY_PROCESSED', 'alreadyProcessed': true}), PlayOutcome.alreadyDone);
      expect(playShouldComplete(PlayOutcome.granted), isTrue);
      expect(playShouldComplete(PlayOutcome.alreadyDone), isTrue);
    });
    test('pending payment: nothing granted, not completed', () {
      expect(playOutcome(202, {'status': 'PENDING'}), PlayOutcome.pending);
      expect(playShouldComplete(PlayOutcome.pending), isFalse);
    });
    test('refused (another account, already claimed, not our product, not paid): never completed', () {
      for (final code in ['PURCHASE_ACCOUNT_MISMATCH', 'PURCHASE_ALREADY_CLAIMED', 'PRODUCT_MISMATCH', 'PURCHASE_NOT_VERIFIED', 'VIP_SUBSCRIPTION_INACTIVE']) {
        final o = playOutcome(code == 'PURCHASE_ACCOUNT_MISMATCH' || code == 'PURCHASE_ALREADY_CLAIMED' ? 409 : 400, {'code': code});
        expect(o, PlayOutcome.refused, reason: code);
        expect(playShouldComplete(o), isFalse);
      }
    });
    test('network / server not configured: kept on the device to retry, never completed', () {
      expect(playOutcome(null, null), PlayOutcome.retry);
      expect(playOutcome(503, {'code': 'GOOGLE_PLAY_NOT_CONFIGURED'}), PlayOutcome.retry);
      expect(playOutcome(500, null), PlayOutcome.retry);
      expect(playShouldComplete(PlayOutcome.retry), isFalse);
    });
  });

  group('VIP: a free (reward) VIP is never asked to pay', () {
    test('canPurchase from the server decides', () {
      expect(vipCanPurchase({'active': true, 'source': 'LUCKY_WHEEL', 'canPurchase': false}), isFalse);
      expect(vipCanPurchase({'active': false, 'canPurchase': true}), isTrue);
      expect(vipCanPurchase({'active': false, 'canPurchase': false}), isFalse, reason: 'VIP sales disabled by the admin');
    });
    test('an older server without canPurchase: only when not active', () {
      expect(vipCanPurchase({'active': true}), isFalse);
      expect(vipCanPurchase({}), isTrue);
    });
    test('the source of the current VIP in AR / EN / FR', () async {
      expect(vipSourceLabel('PLAY'), 'اشتراك مدفوع عبر Google Play');
      expect(vipSourceLabel('REFERRAL_WHEEL'), 'جائزة من عجلة الإحالات');
      await I18n.instance.setLang('en');
      expect(tr(vipSourceLabel('LUCKY_WHEEL')), 'Prize from the lucky wheel');
      expect(tr(vipSourceLabel('ADMIN')), 'Granted by the TIKBOZ team');
      await I18n.instance.setLang('fr');
      expect(tr(vipSourceLabel('PLAY')), 'Abonnement payé via Google Play');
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

  test('no other payment method is left in the app (Google Play only)', () {
    final lib = Directory('lib');
    final banned = RegExp(r'manual_transfer|/packages/buy|/vip/subscribe|/offers/[^\s]*/buy|paypal|binance|redotpay|baridimob|usdt|receiptImageData', caseSensitive: false);
    final hits = <String>[];
    for (final f in lib.listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      final lines = f.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        // the admin screen may still OPEN the receipt of an old manual payment (records are kept, never deleted)
        if (f.path.endsWith('admin_screen.dart') && lines[i].contains("r.data['receiptImageData']")) continue;
        if (banned.hasMatch(lines[i])) hits.add('${f.path}:${i + 1}: ${lines[i].trim()}');
      }
    }
    expect(hits, isEmpty);
  });
}
