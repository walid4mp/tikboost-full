import 'package:flutter_test/flutter_test.dart';
import 'package:tikboz/services/play_billing.dart';

void main() {
  group('v1.9 Google Play variants', () {
    test('base plan only: buy and show the base plan', () {
      final c = choosePlayVariant([null])!;
      expect(c.buyIndex, 0);
      expect(c.priceIndex, 0);
    });
    test('eligible trial offer is bought, base plan price is shown', () {
      final c = choosePlayVariant(['trial-3d', null])!;
      expect(c.buyIndex, 0);
      expect(c.priceIndex, 1);
    });
    test('no variants: nothing to sell', () {
      expect(choosePlayVariant(const []), isNull);
    });
    test('intro labels from Google Play phases', () {
      expect(playIntroLabel(priceMicros: 0, formattedPrice: 'Free', billingPeriod: 'P3D'), 'تجربة مجانية لمدة 3 يوم');
      expect(playIntroLabel(priceMicros: 4990000, formattedPrice: r'$4.99', billingPeriod: 'P1M'), r'أول شهر بسعر $4.99');
    });
  });

  group('v1.9 catalog from the server', () {
    test('storeChecked and all ids', () {
      final c = PlayCatalog.fromJson({'configured': true, 'accountId': 'a', 'inapp': ['points_100k'], 'subs': ['vip_weekly'], 'storeChecked': true});
      expect(c.storeChecked, isTrue);
      expect(c.all, {'points_100k', 'vip_weekly'});
    });
    test('offer refusals are final (not retried)', () {
      expect(playOutcome(409, {'code': 'OFFER_LIMIT_REACHED'}), PlayOutcome.refused);
      expect(playOutcome(409, {'code': 'OFFER_NOT_AVAILABLE'}), PlayOutcome.refused);
    });
  });
}
