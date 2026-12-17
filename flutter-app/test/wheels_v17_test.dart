// v1.7 wheels in the app: the geometry that lands the wheel on the SERVER's result, the words shown for each
// delivered prize type, the referral-wheel rules, and the three screens on a small (320x568) and a large
// (430x932) phone. The screens talk to a stand-in HTTP adapter that answers like the server (no network).
// A RenderFlex overflow fails a widget test by itself, so "no overflow" is checked on both sizes.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:tikboz/config/app_config.dart';
import 'package:tikboz/screens/lucky_wheel_screen.dart';
import 'package:tikboz/screens/my_rewards_screen.dart';
import 'package:tikboz/screens/referral_wheel_screen.dart';
import 'package:tikboz/screens/vip_screen.dart';
import 'package:tikboz/services/api_client.dart';
import 'package:tikboz/services/sound_service.dart';
import 'package:tikboz/widgets/prize_wheel.dart';
import 'package:tikboz/widgets/wheel_result_dialog.dart';

class Reply {
  final int status;
  final Object body;
  const Reply(this.status, this.body);
}

/// Answers like the server for the paths of one test; anything else is a 404.
class FakeServer implements HttpClientAdapter {
  final Map<String, Object Function(RequestOptions o)> routes;
  final List<RequestOptions> calls = [];
  FakeServer(this.routes);

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    calls.add(options);
    final handler = routes['${options.method} ${options.path}'];
    final out = handler == null ? const Reply(404, {'success': false, 'message': 'not found'}) : handler(options);
    final reply = out is Reply ? out : Reply(200, out);
    return ResponseBody.fromString(jsonEncode(reply.body), reply.status, headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

const sizes = <String, Size>{'small phone 320x568': Size(320, 568), 'large phone 430x932': Size(430, 932)};

Future<void> useSize(WidgetTester t, Size s) async {
  t.view.devicePixelRatio = 3;
  t.view.physicalSize = Size(s.width * 3, s.height * 3);
  addTearDown(t.view.reset);
}

Widget app(Widget home) => ProviderScope(
      child: MaterialApp(
        theme: ThemeData.dark(useMaterial3: true),
        builder: (context, child) => Directionality(textDirection: TextDirection.rtl, child: child!),
        home: home,
      ),
    );

Future<void> settleFrames(WidgetTester t, {int frames = 70}) async {
  for (var i = 0; i < frames; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> closeTree(WidgetTester t) async {
  await t.pumpWidget(const SizedBox());
  await t.pump(const Duration(seconds: 1));
}

/// Brings [f] on screen the way a user reaches it: scroll until it is built, then into view.
Future<void> reach(WidgetTester t, Finder f, {double delta = 120}) async {
  await t.scrollUntilVisible(f, delta, scrollable: find.byType(Scrollable).first);
  await t.ensureVisible(f);
  await t.pump();
}

Map<String, dynamic> prize(String id, String label, String type, {Object? points, int? vipDays, int? discountPct, String color = '#7C3AED', bool offer = false, num? chance}) => {
      'id': id, 'label': label, 'type': type, 'points': '${points ?? 0}', 'vipDays': vipDays, 'discountPct': discountPct, 'color': color,
      'isOffer': offer, if (chance != null) 'chancePct': chance,
    };

final luckyPrizes = [
  prize('p-pts', '50 نقطة', 'POINTS', points: 50, color: '#ff3b5c'),
  prize('p-vip', 'VIP 7 أيام', 'VIP_DAYS', vipDays: 7, color: '#f5b300', offer: true),
  prize('p-disc', 'خصم 20%', 'VIP_DISCOUNT', discountPct: 20, color: '#2d7bff', offer: true),
  prize('p-gift', 'قسيمة متجر', 'CUSTOM', color: '#22c55e'),
  prize('p-none', 'حظ أوفر', 'NOTHING', color: '#555555'),
];

Map<String, dynamic> luckyPayload({int plays = 1, int credits = 2, String state = 'OPEN'}) => {
      'success': true,
      'prizes': luckyPrizes,
      'rewards': {'wheel': {'dailyRemaining': plays, 'extraAvailableToUse': 0, 'extraEarnedRemaining': 3}},
      'status': {'state': state, 'playsRemaining': plays, 'creditsAvailable': credits, 'spinsAvailable': plays + credits, 'extraSpinsAvailable': 0},
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    // the API client reads the saved token from the phone's secure storage before every request:
    // answer it inside the test (no token), or the request would wait for a platform that is not there
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'), (call) async => null);
    SharedPreferences.setMockInitialValues({});
    // no audio or haptics in tests (the players are created only when a sound plays)
    SoundService.instance.enabled = false;
    SoundService.instance.hapticsEnabled = false;
  });

  test('the build says which channel it was made for (Play by default)', () {
    expect(AppConfig.distributionChannel, anyOf('play', 'direct'));
    expect(AppConfig.isPlayBuild, AppConfig.distributionChannel != 'direct');
    expect(AppConfig.appBuild, 19);
  });

  group('wheel geometry: the wheel stops on the segment the server chose', () {
    test('every segment of 1- to 12-segment wheels, from any angle, with the natural jitter', () {
      final rng = Random(7);
      for (var count = 1; count <= 12; count++) {
        final seg = 2 * pi / count;
        for (var index = 0; index < count; index++) {
          for (var k = 0; k < 25; k++) {
            final from = (rng.nextDouble() - .5) * 60;
            final jitter = (rng.nextDouble() - .5) * seg * .56;
            final theta = wheelLandingAngle(from: from, index: index, count: count, jitter: jitter);
            expect(wheelIndexUnderPointer(theta, count), index, reason: 'count=$count index=$index from=$from');
            expect(theta - from, greaterThanOrEqualTo(4 * pi - seg), reason: 'at least two full turns');
          }
        }
      }
    });
  });

  group('the words of the result come from the reward the server delivered', () {
    test('points', () {
      final v = WheelResultView.from({'prize': luckyPrizes[0], 'reward': {'type': 'POINTS', 'status': 'DELIVERED', 'points': '50'}});
      expect([v.won, v.headline, v.cta], [true, '+50 نقطة', null]);
    });
    test('VIP days: a real subscription, with its end date', () {
      final v = WheelResultView.from({'prize': luckyPrizes[1], 'reward': {'type': 'VIP_DAYS', 'status': 'DELIVERED', 'vipDays': 7, 'policyApplied': 'NEW', 'vipUntilAfter': '2026-12-14T10:00:00.000Z'}});
      expect(v.title, 'مبروك! VIP مفعّل');
      expect(v.headline, 'اشتراك VIP • 7 يوم');
      expect(v.detail, contains('ينتهي في 14/12/2026'));
      expect(v.cta, WheelResultAction.rewards);
    });
    test('VIP added to the end of a current subscription', () {
      final v = WheelResultView.from({'reward': {'type': 'VIP_DAYS', 'status': 'DELIVERED', 'vipDays': 3, 'policyApplied': 'ADD_TO_END'}});
      expect(v.detail, contains('أُضيفت الأيام إلى اشتراكك الحالي'));
    });
    test('VIP converted to points for a current subscriber', () {
      final v = WheelResultView.from({'reward': {'type': 'VIP_DAYS', 'status': 'CONVERTED', 'points': '300', 'vipDays': 30}});
      expect([v.title, v.headline], ['تحوّلت جائزتك إلى نقاط', '+300 نقطة']);
    });
    test('v2.0: an old VIP discount never sends the user to a shop (there is none)', () {
      final v = WheelResultView.from({'reward': {'type': 'VIP_DISCOUNT', 'status': 'EXPIRED', 'discountPct': 20}});
      expect(v.cta, anyOf(isNull, WheelResultAction.rewards, WheelResultAction.close));
      expect(WheelResultAction.values.map((e) => e.name), isNot(contains('shop')));
    });
    test('custom gift: delivered by the team', () {
      final v = WheelResultView.from({'prize': luckyPrizes[3], 'reward': {'type': 'CUSTOM', 'status': 'PENDING', 'giftText': 'قسيمة 5\$'}});
      expect([v.title, v.headline], ['ربحت هدية', 'قسيمة 5\$']);
    });
    test('no win', () {
      final v = WheelResultView.from({'prize': luckyPrizes[4], 'reward': null});
      expect([v.won, v.title], [false, 'هذه المرة لم تربح']);
    });
  });

  group('referral wheel: what is enabled and how it is explained', () {
    Map<String, dynamic> data({bool enabled = true, bool open = true, int spins = 0, int missing = 8, int nextSpins = 5, bool exhausted = false, bool limit = false, bool prizes = true}) => {
          'enabled': enabled,
          'schedule': {'state': open ? 'OPEN' : 'CLOSED', 'isOpen': open},
          'me': {'spinsAvailable': spins, 'roundLimitReached': limit, 'referrals': {'qualified': 12, 'pending': 2, 'exhausted': exhausted, if (!exhausted) 'nextLevel': {'needed': 10, 'have': 10 - missing, 'missing': missing, 'spins': nextSpins}}},
          'prizes': prizes ? [prize('r1', '10 نقاط', 'POINTS', points: 10)] : <Object>[],
        };
    test('a disabled wheel says so, the referrals are kept, no spin', () {
      final v = ReferralWheelView.from(data(enabled: false, spins: 3));
      expect([v.canSpin, v.state], [false, 'DISABLED']);
      expect(v.blockedReason, contains('إحالاتك محفوظة'));
    });
    test('open with participations: the user can spin', () {
      final v = ReferralWheelView.from(data(spins: 3, missing: 8));
      expect([v.canSpin, v.blockedReason, v.qualified, v.spinsAvailable], [true, null, 12, 3]);
    });
    test('no participation yet: how many referrals are missing', () {
      final v = ReferralWheelView.from(data(spins: 0, missing: 8));
      expect(v.canSpin, false);
      expect(v.blockedReason, 'تحتاج 8 إحالة مؤهلة أخرى للحصول على مشاركة.');
      expect(v.progress, closeTo(.2, 1e-9));
    });
    test('closed, no prizes, round limit, levels completed', () {
      expect(ReferralWheelView.from(data(open: false, spins: 2)).blockedReason, contains('مغلقة'));
      expect(ReferralWheelView.from(data(prizes: false, spins: 2)).blockedReason, contains('لا توجد جوائز'));
      expect(ReferralWheelView.from(data(limit: true, spins: 2)).blockedReason, contains('الحد الأقصى'));
      expect(ReferralWheelView.from(data(exhausted: true)).blockedReason, contains('اكتملت مستويات الإحالة'));
    });
    test('a server before 1.7 (legacy fields only) still works', () {
      final v = ReferralWheelView.from({
        'enabled': true, 'schedule': {'state': 'OPEN', 'isOpen': true}, 'prizes': [prize('r1', '10', 'POINTS', points: 10)],
        'me': {'requiredInvites': 3, 'availableInvites': 1, 'canSpin': false, 'qualifiedInvites': 4},
      });
      expect([v.canSpin, v.missing, v.qualified], [false, 2, 4]);
    });
  });

  test('plays left in the lucky wheel = plays of the period + participations given by the team', () {
    expect(luckyPlaysLeft({'playsRemaining': 1, 'creditsAvailable': 2}, const {}), 3);
    expect(luckyPlaysLeft(const {}, {'dailyRemaining': 1}), 1, reason: 'older server');
  });

  test('reward values in words', () {
    expect(rewardValueText({'type': 'POINTS', 'points': '50'}), '+50 نقطة');
    expect(rewardValueText({'type': 'VIP_DAYS', 'vipDays': 7, 'status': 'DELIVERED'}), 'VIP 7 يوم');
    expect(rewardValueText({'type': 'VIP_UPGRADE', 'vipDays': 3, 'status': 'CONVERTED', 'points': '200'}), '+200 نقطة');
    expect(rewardValueText({'type': 'VIP_DISCOUNT', 'discountPct': 50}), 'خصم 50%');
  });

  testWidgets('a wheel taken off the screen while it turns still finishes: nothing waits for it forever', (t) async {
    final key = GlobalKey<PrizeWheelState>();
    Widget host() => MaterialApp(home: Scaffold(body: Center(child: PrizeWheel(key: key, segments: luckyPrizes, size: 240, onTick: (_) {}))));

    await t.pumpWidget(host());
    key.currentState!.startFree();
    await t.pump(const Duration(milliseconds: 300));
    var landed = false;
    unawaited(key.currentState!.landOn(2).then((_) => landed = true));
    await t.pump(const Duration(milliseconds: 500));
    await t.pumpWidget(const SizedBox()); // mid-landing: the wheel is scrolled away or the screen is closed
    await t.pump(const Duration(seconds: 5));
    expect(landed, isTrue, reason: 'the spin goes on to show the result instead of staying "spinning"');

    await t.pumpWidget(host());
    key.currentState!.startFree();
    await t.pump(const Duration(milliseconds: 300));
    var stopped = false;
    unawaited(key.currentState!.coastToStop().then((_) => stopped = true));
    await t.pump(const Duration(milliseconds: 200));
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 2));
    expect(stopped, isTrue, reason: 'a failed spin also ends when the wheel is gone');
  });

  for (final e in sizes.entries) {
    testWidgets('the wheel widget lands on the server\'s segment (${e.key})', (t) async {
      await useSize(t, e.value);
      final key = GlobalKey<PrizeWheelState>();
      var ticks = 0;
      await t.pumpWidget(MaterialApp(home: Scaffold(body: Center(child: PrizeWheel(key: key, segments: luckyPrizes, size: min(e.value.width - 64, 340.0), onTick: (_) => ticks++)))));
      for (final target in [3, 0, 4, 1]) {
        key.currentState!.startFree();
        await t.pump(const Duration(milliseconds: 600));
        final done = key.currentState!.landOn(target);
        await settleFrames(t, frames: 50);
        await done;
        expect(key.currentState!.indexUnderPointer, target);
      }
      expect(ticks, greaterThan(10), reason: 'the pointer ticks as segments pass');
      await closeTree(t);
    });

    testWidgets('lucky wheel (${e.key}): prizes and plays from the server; the spin shows the SERVER\'s VIP result', (t) async {
      await useSize(t, e.value);
      final server = FakeServer({
        'GET /wheel/prizes': (_) => luckyPayload(),
        'POST /wheel/spin': (_) => {
              'success': true, 'replayed': false, 'confetti': false, 'source': 'DAILY',
              'prize': luckyPrizes[1],
              'reward': {'id': 'rw1', 'type': 'VIP_DAYS', 'status': 'DELIVERED', 'label': 'VIP 7 أيام', 'vipDays': 7, 'policyApplied': 'NEW', 'vipUntilAfter': '2026-12-14T10:00:00.000Z'},
              'status': {'state': 'OPEN', 'playsRemaining': 0, 'creditsAvailable': 2, 'spinsAvailable': 2, 'extraSpinsAvailable': 0},
            },
      });
      ApiClient.instance.dio.httpClientAdapter = server;
      await t.pumpWidget(app(const LuckyWheelScreen()));
      await settleFrames(t, frames: 5);
      expect(find.byType(PrizeWheel), findsOneWidget);
      expect(find.text('3 محاولات متبقية'), findsOneWidget, reason: '1 play of the period + 2 participations');
      await reach(t, find.byKey(const Key('luckySpinButton')));
      await t.tap(find.byKey(const Key('luckySpinButton')));
      await settleFrames(t);
      expect(find.text('مبروك! VIP مفعّل'), findsOneWidget);
      expect(find.text('اشتراك VIP • 7 يوم'), findsOneWidget);
      final post = server.calls.singleWhere((c) => c.method == 'POST');
      final body = Map<String, dynamic>.from(post.data as Map);
      expect(body.keys.toSet(), {'useExtraSpin', 'requestId'}, reason: 'the app never sends a prize or a result');
      expect('${post.headers['X-TIKBOZ-Features']}', contains('wheel-v2'));
      expect('${post.headers['X-TIKBOZ-Channel']}', AppConfig.distributionChannel);
      expect(t.state<PrizeWheelState>(find.byType(PrizeWheel)).indexUnderPointer, 1, reason: 'stopped on the VIP segment');
      await t.tap(find.byKey(const Key('wheelResultContinue')));
      await settleFrames(t, frames: 5);
      expect(find.text('2 محاولات متبقية'), findsOneWidget, reason: 'the counters follow the server');
      await t.scrollUntilVisible(find.text('جوائز العجلة'), 200);
      expect(find.text('جوائز العجلة'), findsOneWidget);
      await closeTree(t);
    });

    testWidgets('lucky wheel (${e.key}): a refusal of the server is shown, nothing is "won"', (t) async {
      await useSize(t, e.value);
      ApiClient.instance.dio.httpClientAdapter = FakeServer({
        'GET /wheel/prizes': (_) => luckyPayload(),
        'POST /wheel/spin': (_) => const Reply(429, {'success': false, 'message': 'استخدمت لفّاتك لهذه الفترة.', 'code': 'NO_PLAYS'}),
      });
      await t.pumpWidget(app(const LuckyWheelScreen()));
      await settleFrames(t, frames: 5);
      await reach(t, find.byKey(const Key('luckySpinButton')));
      await t.tap(find.byKey(const Key('luckySpinButton')));
      await settleFrames(t, frames: 30);
      expect(find.byKey(const Key('wheelResultTitle')), findsNothing);
      expect(find.text('استخدمت لفّاتك لهذه الفترة.'), findsWidgets);
      await closeTree(t);
    });

    testWidgets('lucky wheel (${e.key}): scrolled away while it turns, it still stops on the server\'s prize and shows the result', (t) async {
      await useSize(t, e.value);
      // a full wheel (12 prizes) makes the page long enough to scroll the wheel far out of sight
      final many = [...luckyPrizes, for (var i = 1; i <= 7; i++) prize('p-x$i', '${i * 10} نقطة', 'POINTS', points: i * 10)];
      ApiClient.instance.dio.httpClientAdapter = FakeServer({
        'GET /wheel/prizes': (_) => {...luckyPayload(), 'prizes': many},
        'POST /wheel/spin': (_) => {
              'success': true, 'replayed': false, 'confetti': false, 'source': 'DAILY',
              'prize': many[1],
              'reward': {'id': 'rw2', 'type': 'VIP_DAYS', 'status': 'DELIVERED', 'label': 'VIP 7 أيام', 'vipDays': 7, 'policyApplied': 'NEW', 'vipUntilAfter': '2026-12-14T10:00:00.000Z'},
              'status': {'state': 'OPEN', 'playsRemaining': 0, 'creditsAvailable': 2, 'spinsAvailable': 2, 'extraSpinsAvailable': 0},
            },
      });
      await t.pumpWidget(app(const LuckyWheelScreen()));
      await settleFrames(t, frames: 5);
      final button = find.byKey(const Key('luckySpinButton'));
      await reach(t, button);
      await t.tap(button);
      await t.pump(const Duration(milliseconds: 400)); // turning; the server has answered
      await t.drag(find.byType(Scrollable).first, const Offset(0, -3000)); // meanwhile the user scrolls down to the prizes
      await settleFrames(t);
      expect(find.text('مبروك! VIP مفعّل'), findsOneWidget, reason: 'the result is shown with the wheel out of sight');
      await t.tap(find.byKey(const Key('wheelResultContinue')));
      await settleFrames(t, frames: 5);
      expect(find.text('لف الآن'), findsOneWidget, reason: 'the screen does not stay "spinning"');
      await t.ensureVisible(find.byType(PrizeWheel));
      await t.pump();
      expect(t.state<PrizeWheelState>(find.byType(PrizeWheel)).indexUnderPointer, 1, reason: 'back at the wheel: it shows the prize the server chose');
      await closeTree(t);
    });

    testWidgets('referral wheel (${e.key}): a disabled wheel explains itself instead of a blank screen', (t) async {
      await useSize(t, e.value);
      ApiClient.instance.dio.httpClientAdapter = FakeServer({
        'GET /referral-wheel': (_) => {
              'success': true, 'enabled': false, 'config': {'title': 'عجلة الإحالات'}, 'schedule': {'state': 'DISABLED', 'isOpen': false},
              'me': {'spinsAvailable': 0, 'referrals': {'qualified': 4, 'pending': 1, 'nextLevel': {'needed': 3, 'have': 1, 'missing': 2, 'spins': 1}}},
              'prizes': <Object>[], 'participation': {'levels': [{'referrals': 3, 'spins': 1}], 'repeat': true}, 'leaderboard': <String, Object>{},
            },
      });
      await t.pumpWidget(app(const ReferralWheelScreen()));
      await settleFrames(t, frames: 5);
      expect(find.byKey(const Key('referralNoWheel')), findsOneWidget);
      await t.scrollUntilVisible(find.byKey(const Key('referralBlocked')), 200);
      expect(find.textContaining('إحالاتك محفوظة'), findsOneWidget);
      expect(t.widget<FilledButton>(find.byKey(const Key('referralSpinButton'))).onPressed, isNull);
      await closeTree(t);
    });

    testWidgets('referral wheel (${e.key}): real counts, levels, the spin uses a participation and shows the server\'s result', (t) async {
      await useSize(t, e.value);
      var spins = 3;
      Map<String, dynamic> status() => {
            'success': true, 'enabled': true, 'config': {'title': 'عجلة الإحالات', 'showOdds': true}, 'schedule': {'state': 'OPEN', 'isOpen': true, 'label': 'متاحة دائماً'},
            'me': {'spinsAvailable': spins, 'spinsCount': 2, 'referrals': {'qualified': 12, 'pending': 2, 'nextLevel': {'needed': 10, 'have': 2, 'missing': 8, 'spins': 5}}, 'wins': <Object>[]},
            'prizes': [prize('r1', '10 نقاط', 'POINTS', points: 10, chance: 60), prize('r2', '100 نقطة', 'POINTS', points: 100, chance: 30), prize('r3', 'حظ أوفر', 'NOTHING', chance: 10)],
            'participation': {'levels': [{'referrals': 3, 'spins': 1}, {'referrals': 5, 'spins': 1}, {'referrals': 10, 'spins': 3}, {'referrals': 20, 'spins': 5}], 'repeat': true, 'keepUnusedSpins': true},
            'leaderboard': <String, Object>{},
          };
      final server = FakeServer({
        'GET /referral-wheel': (_) => status(),
        'POST /referral-wheel/spin': (_) {
          spins -= 1;
          return {'success': true, 'prize': prize('r3', 'حظ أوفر', 'NOTHING'), 'reward': null, 'points': 0};
        },
      });
      ApiClient.instance.dio.httpClientAdapter = server;
      await t.pumpWidget(app(const ReferralWheelScreen()));
      await settleFrames(t, frames: 5);
      expect(find.byType(PrizeWheel), findsOneWidget);
      final wheel = t.state<PrizeWheelState>(find.byType(PrizeWheel));
      await reach(t, find.byKey(const Key('referralSpinButton')));
      await t.tap(find.byKey(const Key('referralSpinButton')));
      await settleFrames(t);
      expect(find.text('هذه المرة لم تربح'), findsOneWidget);
      final post = server.calls.singleWhere((c) => c.method == 'POST');
      expect(Map<String, dynamic>.from(post.data as Map).keys.toSet(), {'requestId'});
      expect(wheel.indexUnderPointer, 2, reason: 'stopped on the segment the server returned');
      await t.tap(find.byKey(const Key('wheelResultContinue')));
      await settleFrames(t, frames: 5);
      await reach(t, find.byKey(const Key('statSpins')), delta: -120);
      expect(find.descendant(of: find.byKey(const Key('statSpins')), matching: find.text('2')), findsOneWidget, reason: 'reloaded from the server');
      await t.scrollUntilVisible(find.byKey(const Key('referralNextLevel')), 200);
      expect(find.text('تحتاج 8 إحالة مؤهلة أخرى للحصول على 5 مشاركة'), findsOneWidget);
      await t.scrollUntilVisible(find.byKey(const Key('referralLevels')), 200);
      expect(find.text('عند 10 إحالة مؤهلة: 3 مشاركة'), findsOneWidget);
      await closeTree(t);
    });

    testWidgets('referral wheel (${e.key}): scrolled away while it turns, it still stops on the server\'s prize and shows the result', (t) async {
      await useSize(t, e.value);
      // ten prizes with their chances make the page long enough to scroll the wheel far out of sight
      final prizes = [for (var i = 1; i <= 9; i++) prize('r$i', '${i * 10} نقطة', 'POINTS', points: i * 10, chance: 10), prize('r10', 'حظ أوفر', 'NOTHING', chance: 10)];
      var spins = 2;
      ApiClient.instance.dio.httpClientAdapter = FakeServer({
        'GET /referral-wheel': (_) => {
              'success': true, 'enabled': true, 'config': {'title': 'عجلة الإحالات', 'showOdds': true}, 'schedule': {'state': 'OPEN', 'isOpen': true},
              'me': {'spinsAvailable': spins, 'spinsCount': 0, 'referrals': {'qualified': 5, 'pending': 0, 'nextLevel': {'needed': 10, 'have': 5, 'missing': 5, 'spins': 3}}, 'wins': <Object>[]},
              'prizes': prizes,
              'participation': {'levels': [{'referrals': 3, 'spins': 1}, {'referrals': 5, 'spins': 1}, {'referrals': 10, 'spins': 3}, {'referrals': 20, 'spins': 5}], 'repeat': true},
              'leaderboard': <String, Object>{},
            },
        'POST /referral-wheel/spin': (_) {
          spins -= 1;
          return {'success': true, 'prize': prizes[6], 'reward': {'id': 'rr1', 'type': 'POINTS', 'status': 'DELIVERED', 'label': '70 نقطة', 'points': '70'}, 'points': 70};
        },
      });
      await t.pumpWidget(app(const ReferralWheelScreen()));
      await settleFrames(t, frames: 5);
      final button = find.byKey(const Key('referralSpinButton'));
      await reach(t, button);
      await t.tap(button);
      await t.pump(const Duration(milliseconds: 400)); // turning; the server has answered
      await t.drag(find.byType(Scrollable).first, const Offset(0, -3000)); // meanwhile the user scrolls down
      await settleFrames(t);
      expect(find.byKey(const Key('wheelResultTitle')), findsOneWidget, reason: 'the result is shown with the wheel out of sight');
      expect(find.text('+70 نقطة'), findsOneWidget);
      await t.tap(find.byKey(const Key('wheelResultContinue')));
      await settleFrames(t, frames: 5);
      await t.ensureVisible(find.byType(PrizeWheel));
      await t.pump();
      expect(t.state<PrizeWheelState>(find.byType(PrizeWheel)).indexUnderPointer, 6, reason: 'back at the wheel: it shows the prize the server chose');
      expect(find.descendant(of: find.byKey(const Key('statSpins')), matching: find.text('1')), findsOneWidget, reason: 'one participation used, as the server says');
      await closeTree(t);
    });

    testWidgets('referral wheel (${e.key}): a load error offers a retry', (t) async {
      await useSize(t, e.value);
      ApiClient.instance.dio.httpClientAdapter = FakeServer({'GET /referral-wheel': (_) => const Reply(500, {'success': false, 'message': 'خطأ مؤقت'})});
      await t.pumpWidget(app(const ReferralWheelScreen()));
      await settleFrames(t, frames: 5);
      expect(find.byKey(const Key('referralLoadError')), findsOneWidget);
      expect(find.text('إعادة المحاولة'), findsOneWidget);
      await closeTree(t);
    });

    testWidgets('my rewards (${e.key}): every prize with its status, expiry and VIP end, from the server', (t) async {
      await useSize(t, e.value);
      final server = FakeServer({
        'GET /my-rewards': (o) => {
              'success': true,
              'summary': {'pointsWon': '250', 'vipDaysWon': 7, 'activeCoupons': 0, 'pendingGifts': 1, 'spinsAvailable': {'lucky': 2, 'referral': 3}},
              'items': [
                {'id': 'a', 'wheel': 'LUCKY', 'type': 'VIP_DAYS', 'label': 'VIP 7 أيام', 'status': 'DELIVERED', 'vipDays': 7, 'vipUntilAfter': '2026-12-14T10:00:00.000Z', 'createdAt': '2026-12-07T10:00:00.000Z'},
                {'id': 'b', 'wheel': 'LUCKY', 'type': 'VIP_DISCOUNT', 'label': 'خصم 20% على VIP', 'status': 'EXPIRED', 'discountPct': 20, 'expiresAt': '2027-01-06T10:00:00.000Z', 'createdAt': '2026-12-07T10:00:00.000Z'},
                {'id': 'c', 'wheel': 'LUCKY', 'type': 'CUSTOM', 'label': 'قسيمة متجر', 'status': 'PENDING', 'giftText': 'قسيمة 5\$', 'createdAt': '2026-12-07T10:00:00.000Z'},
                {'id': 'd', 'wheel': 'REFERRAL', 'type': 'POINTS', 'label': '100 نقطة', 'status': 'DELIVERED', 'points': '100', 'createdAt': '2026-12-07T10:00:00.000Z'},
              ],
              'history': [{'wheel': 'REFERRAL', 'label': '100 نقطة', 'type': 'POINTS', 'points': '100', 'at': '2026-12-07T10:00:00.000Z'}],
            },
      });
      ApiClient.instance.dio.httpClientAdapter = server;
      await t.pumpWidget(app(const MyRewardsScreen()));
      await settleFrames(t, frames: 5);
      expect(find.descendant(of: find.byKey(const Key('kpiPoints')), matching: find.text('250')), findsOneWidget);
      await t.scrollUntilVisible(find.byKey(const Key('reward-a')), 200);
      expect(find.text('VIP حتى 14/12/2026'), findsOneWidget);
      await t.scrollUntilVisible(find.byKey(const Key('reward-b')), 200);
      expect(find.text('انتهت في 06/01/2027'), findsOneWidget, reason: 'v2.0: an old discount reads as expired');
      expect(find.byKey(const Key('useDiscount-b')), findsNothing, reason: 'there is no shop to use it in');
      await t.scrollUntilVisible(find.byKey(const Key('reward-c')), 200);
      expect(find.text('بانتظار التسليم'), findsOneWidget);
      await t.scrollUntilVisible(find.byKey(const Key('filter-REFERRAL')), -200);
      await t.ensureVisible(find.byKey(const Key('filter-REFERRAL')));
      await t.pump();
      await t.tap(find.byKey(const Key('filter-REFERRAL')));
      await settleFrames(t, frames: 5);
      expect(server.calls.last.queryParameters['wheel'], 'REFERRAL');
      await closeTree(t);
    });
  }

  // v2.0: VIP is free — the VIP tab shows the status, the VIP rewards and how to win it; nothing can be bought.
  for (final e in sizes.entries) {
    testWidgets('free VIP screen (${e.key}): active VIP from a wheel, no price and no buy button', (t) async {
      await useSize(t, e.value);
      final server = FakeServer({
        'GET /vip/status': (o) => {
              'success': true,
              'vipPro': {'enabled': true, 'purchasable': false},
              'vip': {'active': true, 'source': 'LUCKY_WHEEL', 'free': true, 'until': '2026-12-24T10:00:00.000Z', 'daysLeft': 7, 'badge': {'icon': '👑', 'label': 'VIP'},
                'rewards': {'dailyAvailable': true, 'dailyPoints': 50}},
            },
      });
      ApiClient.instance.dio.httpClientAdapter = server;
      await t.pumpWidget(app(const VipScreen()));
      await settleFrames(t, frames: 5);
      expect(find.byKey(const Key('vipFreeHero')), findsOneWidget);
      expect(find.byKey(const Key('vipStatusCard')), findsOneWidget);
      expect(find.text('جائزة من عجلة الحظ'), findsOneWidget);
      expect(find.textContaining(RegExp(r'\$|USD|اشترِ|اشتراك مدفوع|اشتر الآن|ادفع|Google Play|متجر')), findsNothing);
      expect(find.text('مكافأة VIP اليومية'), findsOneWidget);
      expect(server.calls.map((c) => c.path), everyElement(isNot(matches(RegExp('packages|offers|billing|payments|subscribe')))));
      await closeTree(t);
    });
  }

  testWidgets('free VIP screen: without VIP it explains how to win it for free', (t) async {
    await useSize(t, const Size(430, 932));
    ApiClient.instance.dio.httpClientAdapter = FakeServer({
      'GET /vip/status': (o) => {'success': true, 'vipPro': {'purchasable': false}, 'vip': {'active': false, 'free': true}},
    });
    await t.pumpWidget(app(const VipScreen()));
    await settleFrames(t, frames: 5);
    expect(find.byKey(const Key('vipNotActive')), findsOneWidget);
    expect(find.text('عجلة الحظ'), findsOneWidget);
    expect(find.text('عجلة الإحالات'), findsOneWidget);
    await closeTree(t);
  });
}
