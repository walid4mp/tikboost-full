// TIKBOZ v1.8 — Google Play Billing is the only way to pay in the app (points, offers, VIP subscriptions).
//
// This file holds the decisions of the purchase flow as pure functions (tested in test/play_billing_test.dart):
//  - which product ids are one-time products and which are subscriptions (from GET /billing/google-play/config),
//  - the body sent to POST /billing/google-play/verify,
//  - what the app does with the server's answer. A purchase is completed (acknowledged) on the device ONLY after
//    the server verified it with the Google Play Developer API and granted it. Nothing is granted from the result
//    the phone reports, and no Google Play secret is in the app.

/// What GET /billing/google-play/config returned.
class PlayCatalog {
  /// The server has a Google Play service account (it can verify purchases).
  final bool configured;

  /// The value passed to Google Play as obfuscatedAccountId (a hash, never the user id itself): it binds the
  /// purchase to this TIKBOZ account, so a token bought here cannot be credited to someone else.
  final String? accountId;
  final Set<String> inapp;
  final Set<String> subs;

  /// v1.9: the server read Play Console and only lists products that are ACTIVE there.
  final bool storeChecked;

  const PlayCatalog({this.configured = false, this.accountId, this.inapp = const {}, this.subs = const {}, this.storeChecked = false});

  factory PlayCatalog.fromJson(Map<String, dynamic>? json) {
    final j = json ?? const <String, dynamic>{};
    Set<String> ids(Object? v) => v is List ? v.map((e) => '$e'.trim()).where((e) => e.isNotEmpty).toSet() : <String>{};
    final account = '${j['billingAccountId'] ?? ''}'.trim();
    return PlayCatalog(
      configured: j['configured'] == true,
      accountId: account.isEmpty ? null : account,
      inapp: ids(j['inapp']),
      subs: ids(j['subs']),
      storeChecked: j['storeChecked'] == true,
    );
  }

  /// Everything the server allows to sell now.
  Set<String> get all => {...inapp, ...subs};

  bool isSubscription(String productId) => subs.contains(productId);
}

/// The body of POST /billing/google-play/verify (the server decides everything else from Google's answer).
Map<String, dynamic> playVerifyBody({
  required String productId,
  required String purchaseToken,
  required bool subscription,
  String? packageId,
  String? offerId,
  String? planKey,
  String? discountRewardId,
}) {
  final body = <String, dynamic>{'productId': productId, 'purchaseToken': purchaseToken, 'type': subscription ? 'subs' : 'inapp'};
  void put(String k, String? v) { if (v != null && v.trim().isNotEmpty) body[k] = v.trim(); }
  if (subscription) {
    put('planKey', planKey);
    put('discountRewardId', discountRewardId);
  } else {
    put('packageId', packageId);
    put('offerId', offerId);
  }
  return body;
}

enum PlayOutcome {
  /// Verified and granted now (points added / VIP active).
  granted,

  /// The same purchase was already verified and granted before (nothing added twice).
  alreadyDone,

  /// Google Play has not charged yet (slow payment method): nothing is granted until it completes.
  pending,

  /// The server refused it for good (another account's purchase, not our product, not paid…). The purchase is
  /// left unacknowledged, so Google Play refunds it automatically if it was charged.
  refused,

  /// Network or server error: keep the purchase on the device and try again later (never lost, never doubled).
  retry,
}

// The definitive refusals of the server (backend/src/services/googlePlay.service.js).
const _refusedCodes = <String>{
  'PURCHASE_ACCOUNT_MISMATCH', 'PURCHASE_ALREADY_CLAIMED', 'VIP_PURCHASE_ALREADY_CLAIMED', 'PRODUCT_MISMATCH',
  'PURCHASE_PRODUCT_MISMATCH', 'VIP_PRODUCT_MISMATCH', 'PURCHASE_NOT_VERIFIED', 'VIP_PURCHASE_NOT_VERIFIED',
  'VIP_SUBSCRIPTION_INACTIVE', 'DISCOUNT_NOT_ON_PLAY', 'DISCOUNT_WRONG_PLAN', 'DISCOUNT_NOT_FOUND', 'DISCOUNT_NOT_ACTIVE',
  'OFFER_NOT_AVAILABLE', 'OFFER_LIMIT_REACHED',
};

/// Maps the HTTP answer of /billing/google-play/verify to what the app does.
PlayOutcome playOutcome(int? httpStatus, Map<String, dynamic>? body) {
  final status = '${body?['status'] ?? ''}';
  final code = '${body?['code'] ?? ''}';
  if (httpStatus == 202 || status == 'PENDING') return PlayOutcome.pending;
  if (httpStatus != null && httpStatus >= 200 && httpStatus < 300) {
    return status == 'ALREADY_PROCESSED' || body?['alreadyProcessed'] == true ? PlayOutcome.alreadyDone : PlayOutcome.granted;
  }
  if (_refusedCodes.contains(code)) return PlayOutcome.refused;
  if (httpStatus == null || httpStatus >= 500 || httpStatus == 401 || httpStatus == 429) return PlayOutcome.retry;
  if (httpStatus == 400 || httpStatus == 403 || httpStatus == 404 || httpStatus == 409 || httpStatus == 410) return PlayOutcome.refused;
  return PlayOutcome.retry;
}

/// The purchase is completed on the device only when the server granted it (now or before).
bool playShouldComplete(PlayOutcome o) => o == PlayOutcome.granted || o == PlayOutcome.alreadyDone;

/// Where the user's current VIP comes from, in words (GET /vip/status → vip.source).
String vipSourceLabel(String? source) {
  switch (source) {
    case 'PLAY':
      return 'اشتراك مدفوع عبر Google Play';
    case 'LUCKY_WHEEL':
      return 'جائزة من عجلة الحظ';
    case 'REFERRAL_WHEEL':
      return 'جائزة من عجلة الإحالات';
    case 'ADMIN':
      return 'منحة من فريق TIKBOZ';
    case 'LEGACY_MANUAL':
      return 'اشتراك سابق';
    default:
      return 'اشتراك VIP';
  }
}

/// A user whose VIP is active (paid or free) is never asked to pay for VIP; the subscribe buttons come back when
/// the server says so (`canPurchase`). Old servers without the field: only when not active.
bool vipCanPurchase(Map<String, dynamic> vipStatus) {
  final v = vipStatus['canPurchase'];
  if (v is bool) return v;
  return vipStatus['active'] != true;
}

/// v1.9: which variant of a Google Play subscription to show and to buy.
/// Google Play returns one entry per offer the user is ELIGIBLE for, plus the base plan (offerId null).
/// The price shown is the base plan's; the purchase uses the introductory offer (free trial / first-period
/// discount) when Google offered one to this user, otherwise the base plan.
class PlayVariantChoice {
  final int buyIndex;
  final int priceIndex;
  const PlayVariantChoice(this.buyIndex, this.priceIndex);
}

PlayVariantChoice? choosePlayVariant(List<String?> offerIds) {
  if (offerIds.isEmpty) return null;
  final base = offerIds.indexWhere((o) => o == null || o.isEmpty);
  final offer = offerIds.indexWhere((o) => o != null && o.isNotEmpty);
  final price = base >= 0 ? base : 0;
  return PlayVariantChoice(offer >= 0 ? offer : price, price);
}

/// Short label of an introductory offer phase (free trial or first-period price), from Google Play's data.
String? playIntroLabel({required int priceMicros, required String formattedPrice, required String billingPeriod}) {
  final m = RegExp(r'^P(\d+)([DWMY])$').firstMatch(billingPeriod);
  String? period;
  if (m != null) {
    final n = int.parse(m.group(1)!);
    period = switch (m.group(2)) { 'D' => '$n يوم', 'W' => n == 1 ? 'أسبوع' : '$n أسابيع', 'M' => n == 1 ? 'شهر' : '$n أشهر', _ => n == 1 ? 'سنة' : '$n سنوات' };
  }
  if (priceMicros == 0) return period == null ? 'تجربة مجانية' : 'تجربة مجانية لمدة $period';
  return period == null ? 'سعر أول فترة: $formattedPrice' : 'أول $period بسعر $formattedPrice';
}
