import 'dart:io';

import 'package:flutter/material.dart' hide Text;
import 'package:flutter_test/flutter_test.dart';
import 'package:tikboz/i18n/translations_v110.dart';
import 'package:tikboz/widgets/odds_sheet.dart';

void main() {
  final answer = <String, dynamic>{
    'wheels': {
      'LUCKY': {'standard': [{'label': 'عام', 'chancePct': 60}, {'label': 'ب', 'chancePct': 40}]},
    },
    'mine': {
      'LUCKY': {'isVip': true, 'rows': [{'label': 'أ', 'chancePct': 30}, {'label': 'VIP', 'chancePct': 70}, {'label': 'صفر', 'chancePct': 0}]},
      'REFERRAL': {'isVip': false, 'rows': []},
    },
    'chest': {'rows': [{'label': '50 نقطة', 'labelEn': '50 points', 'chancePct': 75}, {'label': 'محاولة', 'labelEn': '1 extra spin(s)', 'chancePct': 25}]},
  };

  test('personal odds are used first, highest chance first, zero-chance rows hidden', () {
    final r = oddsRowsFor(answer, 'LUCKY');
    expect(r.map((e) => e.label).toList(), ['VIP', 'أ']);
    expect(r.first.chancePct, 70);
  });

  test('falls back to the public standard table without a personal answer', () {
    final pub = Map<String, dynamic>.from(answer)..remove('mine');
    expect(oddsRowsFor(pub, 'LUCKY').map((e) => e.chancePct).toList(), [60, 40]);
    expect(oddsRowsFor(pub, 'REFERRAL'), isEmpty);
  });

  test('chest rows, English labels when the app is not in Arabic', () {
    expect(oddsRowsFor(answer, 'CHEST', english: true).map((e) => e.label).toList(), ['50 points', '1 extra spin(s)']);
    expect(oddsRowsFor(answer, 'CHEST').first.label, '50 نقطة');
  });

  test('percent format and public page address', () {
    expect(formatChance(12.5), '12.50%');
    expect(formatChance(100), '100.00%');
    final u = publicOddsUri();
    expect(u.path, '/odds');
    expect(u.scheme, 'https');
  });

  test('every new string has English and French', () {
    for (final e in kTrV110.entries) {
      expect(e.value.length, 2, reason: e.key);
      expect(e.value.every((v) => v.trim().isNotEmpty), isTrue, reason: e.key);
    }
  });

  test('both wheels and the chest expose the odds before the user plays', () {
    expect(File('lib/screens/lucky_wheel_screen.dart').readAsStringSync(), contains("OddsButton(source: 'LUCKY')"));
    expect(File('lib/screens/referral_wheel_screen.dart').readAsStringSync(), contains("OddsButton(source: 'REFERRAL')"));
    expect(File('lib/screens/home_screen.dart').readAsStringSync(), contains("showOddsSheet(context, 'CHEST')"));
    expect(File('lib/screens/missions_screen.dart').readAsStringSync(), contains("showOddsSheet(context, 'CHEST')"));
  });

  testWidgets('the odds button renders', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Scaffold(body: OddsButton(source: 'LUCKY'))));
    expect(find.byKey(const Key('oddsButton_LUCKY')), findsOneWidget);
    expect(find.text('الاحتمالات وطريقة الاختيار'), findsOneWidget);
  });
}
