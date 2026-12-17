/// TIKBOZ v2.0: VIP is free. It is only won on the wheels or granted by the TIKBOZ team; nothing is ever sold.

/// Where the user's current VIP comes from, in words (GET /vip/status → vip.source).
/// An old paid period (before v2.0) is shown as "a previous VIP period", never as a purchase.
String vipSourceLabel(String? source) {
  switch (source) {
    case 'LUCKY_WHEEL':
      return 'جائزة من عجلة الحظ';
    case 'REFERRAL_WHEEL':
      return 'جائزة من عجلة الإحالات';
    case 'ADMIN':
      return 'منحة من فريق TIKBOZ';
    case 'PLAY':
    case 'LEGACY_MANUAL':
    case 'LEGACY':
      return 'فترة VIP سابقة';
    default:
      return 'VIP مجاني';
  }
}
