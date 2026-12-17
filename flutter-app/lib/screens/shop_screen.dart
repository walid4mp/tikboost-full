import 'dart:async';
import 'package:dio/dio.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:flutter/material.dart' hide Text;
import '../i18n/tr_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../config/app_theme.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/play_billing.dart';

/// TIKBOZ v1.9 shop (only items Google Play returns as active are shown, at Google Play's price): Google Play Billing is the only way to pay (points packages, offers, VIP subscriptions).
/// The server verifies every purchase with the Google Play Developer API before adding points or activating VIP;
/// the result the phone reports is never trusted alone (lib/services/play_billing.dart).
class ShopScreen extends ConsumerStatefulWidget {
  const ShopScreen({super.key});
  @override
  ConsumerState<ShopScreen> createState() => _ShopScreenState();
}

/// What the app was buying when Google Play answered (so the server gets the package / offer / plan too).
class _Intent {
  final bool subscription;
  final String? packageId, offerId, planKey, discountRewardId;
  const _Intent({required this.subscription, this.packageId, this.offerId, this.planKey, this.discountRewardId});
}

class _ShopScreenState extends ConsumerState<ShopScreen> {
  List<dynamic> packages = [];
  List<dynamic> vipPlans = [];
  List<dynamic> offers = [];
  Map<String, dynamic> vip = {};
  Map<String, dynamic> vipStatus = {};
  /// v1.7: VIP discounts won on the wheels (ACTIVE coupons from the server, with the Google Play product per plan).
  List<Map<String, dynamic>> discounts = [];
  PlayCatalog catalog = const PlayCatalog();
  bool claimingVipReward = false;
  bool loading = true;
  String? loadError;
  bool submitting = false;
  bool restoring = false;
  StreamSubscription<List<PurchaseDetails>>? _purchaseSubscription;
  final InAppPurchase _billing = InAppPurchase.instance;
  final Map<String, _Intent> _intents = {};
  /// v1.9: product details Google Play returned for this device/account. Only these can be bought.
  final Map<String, ProductDetails> _buyDetails = {};
  final Map<String, ProductDetails> _priceDetails = {};
  final Map<String, String> _introLabel = {};
  /// null = still asking Google Play; false = Google Play Billing unavailable on this device.
  bool? billingReady;

  @override
  void initState() {
    super.initState();
    _purchaseSubscription = _billing.purchaseStream.listen(
      _handlePurchaseUpdates,
      onError: (Object error) { if (mounted) _message('تعذر إكمال عملية الشراء من Google Play.', error: true); },
    );
    load();
  }

  Future<void> load() async {
    if (mounted) setState(() { loadError = null; });
    try {
      final results = await Future.wait([
        ApiClient.instance.dio.get('/packages'),
        ApiClient.instance.dio.get('/vip/status'),
        ApiClient.instance.dio.get('/offers/personalized'),
        ApiClient.instance.dio.get('/billing/google-play/config'),
      ]);
      final vipData = Map<String, dynamic>.from(results[1].data['vipPro'] ?? {});
      final vipState = Map<String, dynamic>.from(results[1].data['vip'] ?? {});
      final discountData = results[1].data['discounts'] is List
          ? (results[1].data['discounts'] as List).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
          : <Map<String, dynamic>>[];
      if (!mounted) return;
      setState(() {
        packages = List<dynamic>.from(results[0].data['packages'] ?? const []);
        vip = vipData;
        vipStatus = vipState;
        vipPlans = List<dynamic>.from(vipData['plans'] ?? const []);
        // only the offers sold as a Google Play product can be bought
        offers = List<dynamic>.from(results[2].data['offers'] ?? const [])
            .where((o) => o is Map && '${o['playProductId'] ?? ''}'.trim().isNotEmpty)
            .toList();
        catalog = PlayCatalog.fromJson(Map<String, dynamic>.from(results[3].data as Map));
        discounts = discountData;
      });
      await _loadStoreProducts();
    } catch (e) {
      if (mounted) setState(() => loadError = userFriendlyApiError(e, fallback: 'تعذر تحميل المتجر. تحقق من الاتصال وحاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  /// v1.9: asks Google Play which of the server's products exist and are active for this user, with their local price.
  Future<void> _loadStoreProducts() async {
    final ids = <String>{
      ...catalog.all,
      for (final d in discounts)
        if (d['plans'] is List)
          for (final p in (d['plans'] as List).whereType<Map>()) '${p['playProductId'] ?? ''}'.trim(),
    }..remove('');
    if (!catalog.configured || ids.isEmpty) {
      if (mounted) setState(() { _buyDetails.clear(); _priceDetails.clear(); _introLabel.clear(); billingReady = catalog.configured; });
      return;
    }
    try {
      if (!await _billing.isAvailable()) { if (mounted) setState(() => billingReady = false); return; }
      final response = await _billing.queryProductDetails(ids);
      final buy = <String, ProductDetails>{}, price = <String, ProductDetails>{}, intro = <String, String>{};
      final byId = <String, List<ProductDetails>>{};
      for (final d in response.productDetails) { byId.putIfAbsent(d.id, () => []).add(d); }
      byId.forEach((id, list) {
        if (list.length == 1 || list.first is! GooglePlayProductDetails) { buy[id] = list.first; price[id] = list.first; return; }
        final offers = <String?>[];
        for (final d in list) {
          final g = d as GooglePlayProductDetails;
          final i = g.subscriptionIndex;
          final all = g.productDetails.subscriptionOfferDetails;
          offers.add(i != null && all != null && i < all.length ? all[i].offerId : null);
        }
        final choice = choosePlayVariant(offers);
        if (choice == null) return;
        buy[id] = list[choice.buyIndex];
        price[id] = list[choice.priceIndex];
        if (choice.buyIndex != choice.priceIndex) {
          final g = list[choice.buyIndex] as GooglePlayProductDetails;
          final phases = g.productDetails.subscriptionOfferDetails?[g.subscriptionIndex!].pricingPhases;
          if (phases != null && phases.isNotEmpty) {
            final f = phases.first;
            final label = playIntroLabel(priceMicros: f.priceAmountMicros, formattedPrice: f.formattedPrice, billingPeriod: f.billingPeriod);
            if (label != null) intro[id] = label;
          }
        }
      });
      if (!mounted) return;
      setState(() {
        _buyDetails..clear()..addAll(buy);
        _priceDetails..clear()..addAll(price);
        _introLabel..clear()..addAll(intro);
        billingReady = true;
      });
    } catch (_) {
      if (mounted) setState(() { _buyDetails.clear(); _priceDetails.clear(); billingReady = false; });
    }
  }

  bool _onSale(String productId) => _buyDetails.containsKey(productId.trim());
  String? _playPrice(String productId) => _priceDetails[productId.trim()]?.price;

  /// Opens Google Play for a one-time product (points package or offer) or a subscription (VIP plan).
  Future<void> _buy(String productId, _Intent intent) async {
    if (submitting) return;
    productId = productId.trim();
    if (productId.isEmpty) { _message('هذا المنتج غير مرتبط بمنتج Google Play بعد.', error: true); return; }
    final accountId = catalog.accountId;
    if (accountId == null) { _message('تعذر تجهيز الشراء. حدّث الصفحة وحاول مرة أخرى.', error: true); return; }
    setState(() => submitting = true);
    try {
      if (!await _billing.isAvailable()) throw Exception(tr('Google Play Billing غير متاح على هذا الجهاز. ثبّت التطبيق من Google Play.'));
      final details = _buyDetails[productId];
      if (details == null) throw Exception(tr('هذا المنتج غير متاح في Google Play حالياً.'));
      _intents[productId] = intent;
      final param = PurchaseParam(productDetails: details, applicationUserName: accountId);
      final started = intent.subscription
          ? await _billing.buyNonConsumable(purchaseParam: param)
          : await _billing.buyConsumable(purchaseParam: param, autoConsume: false);
      if (!started) throw Exception(tr('لم تبدأ نافذة شراء Google Play.'));
    } catch (e) {
      if (mounted) _message(e.toString().replaceFirst('Exception: ', ''), error: true);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  /// Restore purchases: Google Play returns this account's active subscriptions; the server re-checks each one
  /// with Google and re-links it (never grants twice).
  Future<void> _restore() async {
    if (restoring) return;
    setState(() => restoring = true);
    try {
      if (!await _billing.isAvailable()) throw Exception(tr('Google Play Billing غير متاح على هذا الجهاز. ثبّت التطبيق من Google Play.'));
      await _billing.restorePurchases(applicationUserName: catalog.accountId);
      _message('جارٍ استعادة مشترياتك من Google Play…');
    } catch (e) {
      if (mounted) _message(e.toString().replaceFirst('Exception: ', ''), error: true);
    } finally {
      // the purchases arrive on the purchase stream; keep the button busy a moment so it is not tapped twice
      Future<void>.delayed(const Duration(seconds: 2), () { if (mounted) setState(() => restoring = false); });
    }
  }

  Future<void> _handlePurchaseUpdates(List<PurchaseDetails> updates) async {
    final restored = <PurchaseDetails>[];
    for (final purchase in updates) {
      switch (purchase.status) {
        case PurchaseStatus.pending:
          if (mounted) _message('عملية الدفع قيد المعالجة في Google Play. ستُضاف عند اكتمالها.');
          continue;
        case PurchaseStatus.canceled:
          if (purchase.pendingCompletePurchase) await _billing.completePurchase(purchase);
          continue;
        case PurchaseStatus.error:
          if (mounted) _message(purchase.error?.message ?? tr('فشلت عملية الشراء.'), error: true);
          if (purchase.pendingCompletePurchase) await _billing.completePurchase(purchase);
          continue;
        case PurchaseStatus.restored:
          restored.add(purchase);
          continue;
        case PurchaseStatus.purchased:
          await _verify(purchase);
      }
    }
    if (restored.isNotEmpty) await _verifyRestored(restored);
  }

  Future<void> _verify(PurchaseDetails purchase) async {
    final token = purchase.verificationData.serverVerificationData;
    if (token.isEmpty) { if (mounted) _message('لم يرسل Google Play رمز تحقق للشراء.', error: true); return; }
    final intent = _intents[purchase.productID];
    final isSub = intent?.subscription ?? catalog.isSubscription(purchase.productID);
    int? status; Map<String, dynamic>? body;
    try {
      final r = await ApiClient.instance.dio.post('/billing/google-play/verify', data: playVerifyBody(
        productId: purchase.productID, purchaseToken: token, subscription: isSub,
        packageId: intent?.packageId, offerId: intent?.offerId, planKey: intent?.planKey, discountRewardId: intent?.discountRewardId,
      ));
      status = r.statusCode; body = r.data is Map ? Map<String, dynamic>.from(r.data as Map) : null;
    } on DioException catch (e) {
      status = e.response?.statusCode; body = e.response?.data is Map ? Map<String, dynamic>.from(e.response!.data as Map) : null;
    } catch (_) { /* retry later */ }
    final outcome = playOutcome(status, body);
    // Completed (acknowledged) on the device only once the server granted it; otherwise it stays retryable, and a
    // purchase the server refused is refunded by Google Play automatically.
    if (playShouldComplete(outcome) && purchase.pendingCompletePurchase) await _billing.completePurchase(purchase);
    if (playShouldComplete(outcome)) _intents.remove(purchase.productID);
    if (!mounted) return;
    switch (outcome) {
      case PlayOutcome.granted:
        _message(isSub ? 'تم التحقق من اشتراك VIP وتفعيله.' : 'تم التحقق من الشراء وإضافة النقاط إلى حسابك.');
        await ref.read(authProvider).refreshCurrentUser();
        await load();
      case PlayOutcome.alreadyDone:
        _message('هذه العملية مسجّلة في حسابك مسبقاً.');
        await load();
      case PlayOutcome.pending:
        _message('عملية الدفع قيد المعالجة في Google Play. ستُضاف عند اكتمالها.');
      case PlayOutcome.refused:
        _message('${body?['message'] ?? tr('رفض الخادم عملية الشراء هذه.')}', error: true);
      case PlayOutcome.retry:
        _message('لم يؤكد الخادم عملية الشراء بعد. لا تُعد الشراء؛ ستُستكمل تلقائياً عند فتح المتجر مجدداً.', error: true);
    }
  }

  Future<void> _verifyRestored(List<PurchaseDetails> restored) async {
    final items = <Map<String, dynamic>>[];
    for (final p in restored) {
      final token = p.verificationData.serverVerificationData;
      if (token.isEmpty) continue;
      items.add({'productId': p.productID, 'purchaseToken': token, 'type': catalog.isSubscription(p.productID) ? 'subs' : 'inapp'});
    }
    if (items.isEmpty) { if (mounted) _message('لا توجد مشتريات لاستعادتها.'); return; }
    try {
      final r = await ApiClient.instance.dio.post('/billing/google-play/restore', data: {'purchases': items});
      final results = r.data['results'] is List ? (r.data['results'] as List).whereType<Map>().toList() : const <Map>[];
      final ok = <String>{for (final x in results) if (x['ok'] == true) '${x['productId']}'};
      for (final p in restored) {
        if (ok.contains(p.productID) && p.pendingCompletePurchase) await _billing.completePurchase(p);
      }
      if (!mounted) return;
      _message(ok.isEmpty ? tr('لم يُعثر على اشتراك فعّال لاستعادته.') : tr('تمت استعادة مشترياتك.'), error: ok.isEmpty);
      await ref.read(authProvider).refreshCurrentUser();
      await load();
    } catch (e) {
      if (mounted) _message(userFriendlyApiError(e, fallback: 'تعذرت استعادة المشتريات. حاول مرة أخرى.'), error: true);
    }
  }

  /// v1.6: VIP daily / sign-in rewards (values and availability decided by the server).
  List<Widget> _vipRewardCards() {
    final rewards = vipStatus['rewards'] is Map ? Map<String, dynamic>.from(vipStatus['rewards'] as Map) : <String, dynamic>{};
    final cards = <Widget>[];
    for (final kind in const ['DAILY', 'LOGIN']) {
      final available = rewards[kind == 'DAILY' ? 'dailyAvailable' : 'loginAvailable'] == true;
      final points = (rewards[kind == 'DAILY' ? 'dailyPoints' : 'loginPoints'] as num?)?.toInt() ?? 0;
      if (!available || points <= 0) continue;
      cards.add(Card(
        child: ListTile(
          leading: const Icon(Icons.card_giftcard_rounded, color: AppColors.warning),
          title: Text(kind == 'DAILY' ? 'مكافأة VIP اليومية' : 'مكافأة VIP لتسجيل الدخول'),
          subtitle: Text('+$points نقطة'),
          trailing: FilledButton(
            onPressed: claimingVipReward ? null : () => _claimVipReward(kind),
            child: claimingVipReward
                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : const Text('استلام'),
          ),
        ),
      ));
    }
    if (cards.isNotEmpty) cards.add(const SizedBox(height: 12));
    return cards;
  }

  Future<void> _claimVipReward(String kind) async {
    if (claimingVipReward) return;
    setState(() => claimingVipReward = true);
    try {
      final r = await ApiClient.instance.dio.post('/vip/rewards/claim', data: {'kind': kind});
      _message('تمت إضافة ${r.data['points'] ?? ''} نقطة إلى رصيدك.');
      await ref.read(authProvider).refreshCurrentUser();
      await load();
    } catch (e) {
      _message(userFriendlyApiError(e), error: true);
    } finally {
      if (mounted) setState(() => claimingVipReward = false);
    }
  }

  void _message(String text, {bool error = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(text), backgroundColor: error ? AppColors.redDeep : AppColors.success),
    );
  }

  @override
  void dispose() {
    _purchaseSubscription?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (loading) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    final plans = vipPlans.where((p) => p is Map && _onSale('${p['productId'] ?? p['key'] ?? ''}')).toList();
    final sellableOffers = offers.where((o) => _onSale('${(o as Map)['playProductId'] ?? ''}')).toList();
    final sellablePackages = packages.where((p) => p is Map && _onSale('${p['slug'] ?? ''}')).toList();
    final canBuyVip = vipCanPurchase(vipStatus);
    return Scaffold(
      appBar: AppBar(
        title: const Text('المتجر'),
        centerTitle: true,
        actions: [
          IconButton(tooltip: tr('استعادة المشتريات'), key: const Key('restorePurchases'), onPressed: restoring ? null : _restore, icon: const Icon(Icons.restore_rounded)),
          IconButton(onPressed: load, icon: const Icon(Icons.refresh_rounded)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 30),
          children: [
            _hero(),
            if (loadError != null) ...[const SizedBox(height: 14), _ErrorBox(text: loadError!, onRetry: load)],
            if (loadError == null && !catalog.configured) ...[const SizedBox(height: 14), const _ErrorBox(text: 'الشراء عبر Google Play غير متاح مؤقتاً. حاول لاحقاً.')],
            if (loadError == null && catalog.configured && billingReady == false) ...[const SizedBox(height: 14), _ErrorBox(text: 'Google Play Billing غير متاح على هذا الجهاز. ثبّت التطبيق من Google Play وسجّل الدخول بحساب Google.', onRetry: load)],
            if (sellableOffers.isNotEmpty) ...[
              const SizedBox(height: 18),
              _sectionTitle('🎁 عروض خاصة لك', '${sellableOffers.length}'),
              const SizedBox(height: 10),
              ...sellableOffers.map((item) => _offerCard(Map<String, dynamic>.from(item))),
            ],
            const SizedBox(height: 18),
            if (vipStatus['active'] == true) ...[_vipStatusCard(), const SizedBox(height: 12)],
            ..._vipRewardCards(),
            if (canBuyVip) ..._discountCards(),
            if (plans.isNotEmpty && canBuyVip) ...[
              _sectionTitle('👑 VIP PRO', '${plans.length}'),
              const SizedBox(height: 10),
              ...plans.asMap().entries.map((e) => _vipCard(Map<String, dynamic>.from(e.value), e.key)),
              const SizedBox(height: 18),
            ],
            _sectionTitle('💎 باقات النقاط', '${sellablePackages.length}'),
            const SizedBox(height: 10),
            if (sellablePackages.isEmpty)
              const _EmptyShop()
            else
              ...sellablePackages.asMap().entries.map((e) => _packageCard(Map<String, dynamic>.from(e.value), e.key)),
            const SizedBox(height: 16),
            OutlinedButton.icon(
              onPressed: restoring ? null : _restore,
              icon: restoring ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.restore_rounded),
              label: const Text('استعادة المشتريات'),
            ),
            const SizedBox(height: 12),
            _securityNote(),
          ],
        ),
      ),
    );
  }

  Widget _hero() => Container(
    padding: const EdgeInsets.all(20),
    decoration: BoxDecoration(
      gradient: AppColors.aurora,
      borderRadius: BorderRadius.circular(28),
      boxShadow: const [BoxShadow(color: Color(0x331F8FFF), blurRadius: 24, offset: Offset(0, 10))],
    ),
    child: const Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(Icons.account_balance_wallet_rounded, color: Colors.white, size: 34),
      SizedBox(height: 14),
      Text('شحن حسابك', style: TextStyle(color: Colors.white, fontSize: 25, fontWeight: FontWeight.w900)),
      SizedBox(height: 5),
      Text('اشترِ النقاط واشتراكات VIP عبر Google Play.', style: TextStyle(color: Colors.white70, fontSize: 12)),
    ]),
  );

  Widget _sectionTitle(String title, String count) => Row(children: [
    Expanded(child: Text(title, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900))),
    Text(count, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
  ]);

  /// The current VIP: until when, where it comes from (paid on Google Play, won on a wheel, given by the team).
  Widget _vipStatusCard() {
    final until = DateTime.tryParse('${vipStatus['until'] ?? ''}')?.toLocal();
    final days = (vipStatus['daysLeft'] as num?)?.toInt() ?? 0;
    final badge = vipStatus['badge'] is Map ? Map<String, dynamic>.from(vipStatus['badge'] as Map) : const <String, dynamic>{};
    final paid = vipStatus['source'] == 'PLAY';
    final renewing = vipStatus['autoRenewing'] == true;
    String d(DateTime x) => '${x.day.toString().padLeft(2, '0')}/${x.month.toString().padLeft(2, '0')}/${x.year}';
    return Container(
      key: const Key('vipStatusCard'),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        gradient: LinearGradient(colors: [AppColors.warning.withValues(alpha: .18), AppColors.card]),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: AppColors.warning.withValues(alpha: .6)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Text('${badge['icon'] ?? '👑'}', style: const TextStyle(fontSize: 26)),
          const SizedBox(width: 10),
          Expanded(child: Text('${badge['label'] ?? 'VIP'}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900))),
          _Tag(text: tr('نشط')),
        ]),
        const SizedBox(height: 8),
        Text(vipSourceLabel(vipStatus['source'] as String?), style: const TextStyle(fontWeight: FontWeight.w800)),
        if (until != null) Text('ينتهي في ${d(until)} • متبقٍ $days يوم', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
        if (paid) Text(renewing ? 'يتجدد تلقائياً عبر Google Play. يمكنك إلغاء التجديد من متجر Google Play.' : 'التجديد التلقائي متوقف. يبقى VIP فعّالاً حتى تاريخ الانتهاء.', style: const TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
        if (!paid) const Text('اشتراكك الحالي مجاني ولا يتطلب أي دفع. يمكنك الاشتراك المدفوع بعد انتهائه.', style: TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
      ]),
    );
  }

  Widget _offerCard(Map<String, dynamic> offer) {
    final cents = (offer['newPriceCents'] as num?)?.toInt() ?? 0;
    final old = (offer['oldPriceCents'] as num?)?.toInt() ?? 0;
    final currency = '${offer['currency'] ?? 'USD'}';
    final discount = offer['discountPct'];
    final productId = '${offer['playProductId'] ?? ''}';
    return Container(
      margin: const EdgeInsets.only(bottom: 11),
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        gradient: LinearGradient(colors: [AppColors.purple.withValues(alpha: .16), AppColors.card]),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: AppColors.purple.withValues(alpha: .55)),
      ),
      child: Row(children: [
        Container(width: 52, height: 52, decoration: BoxDecoration(color: AppColors.purple.withValues(alpha: .14), borderRadius: BorderRadius.circular(16)), child: const Icon(Icons.local_offer_rounded, color: AppColors.purple)),
        const SizedBox(width: 12),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${offer['title'] ?? 'عرض خاص'}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w900)),
          if ('${offer['description'] ?? ''}'.isNotEmpty) ...[const SizedBox(height: 3), Text('${offer['description']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.textMuted, fontSize: 10))],
          const SizedBox(height: 6),
          Wrap(spacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            if (old > 0 && _playPrice(productId) == null) Text('${(old / 100).toStringAsFixed(2)} $currency', style: const TextStyle(color: AppColors.textMuted, decoration: TextDecoration.lineThrough, fontSize: 10)),
            Text(_playPrice(productId) ?? '${(cents / 100).toStringAsFixed(2)} $currency', style: const TextStyle(color: AppColors.success, fontWeight: FontWeight.w900)),
            if (discount != null) _Tag(text: '-$discount%'),
          ]),
        ])),
        const SizedBox(width: 8),
        FilledButton(
          onPressed: submitting || !catalog.configured ? null : () => _buy(productId, _Intent(subscription: false, offerId: '${offer['id']}')),
          child: const Text('شراء'),
        ),
      ]),
    );
  }

  void _showVipDetails(Map<String, dynamic> plan) {
    final name = '${plan['name'] ?? 'VIP PRO'}';
    final days = (plan['durationDays'] as num?)?.toInt() ?? 30;
    final bonus = (plan['bonusPerTask'] as num?)?.toInt() ?? 0;
    showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Row(children: [
          const Icon(Icons.workspace_premium_rounded, color: AppColors.purple),
          const SizedBox(width: 8),
          Expanded(child: Text(name, style: const TextStyle(fontWeight: FontWeight.w900))),
        ]),
        content: SingleChildScrollView(child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('مدة الاشتراك: $days يوم'),
            const SizedBox(height: 12),
            const Text('مميزات VIP', style: TextStyle(fontWeight: FontWeight.w900)),
            const SizedBox(height: 8),
            _vipFeature(Icons.people_alt_rounded, 'استهداف الحملات حسب الجنس'),
            _vipFeature(Icons.public_rounded, 'اختيار الدولة المستهدفة أو جميع الدول'),
            _vipFeature(Icons.bolt_rounded, 'أولوية ظهور حملات VIP'),
            _vipFeature(Icons.stars_rounded, 'مكافأة إضافية: $bonus نقطة لكل مهمة وفق إعدادات الخادم'),
            _vipFeature(Icons.workspace_premium_rounded, 'شارة VIP أثناء فترة الاشتراك الفعّالة'),
            const SizedBox(height: 8),
            const Text('اشتراك يتجدد تلقائياً عبر Google Play ويمكنك إلغاؤه في أي وقت من متجر Google Play.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
        )),
        actions: [TextButton(onPressed: () => Navigator.of(dialogContext).pop(), child: const Text('إغلاق'))],
      ),
    );
  }

  Widget _vipFeature(IconData icon, String text) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(icon, size: 19, color: AppColors.purple),
      const SizedBox(width: 9),
      Expanded(child: Text(text, style: const TextStyle(height: 1.3))),
    ]),
  );

  Widget _vipCard(Map<String, dynamic> plan, int index) {
    final key = '${plan['key'] ?? 'vip_$index'}';
    final name = '${plan['name'] ?? 'VIP PRO'}';
    final cents = (plan['priceCents'] as num?)?.toInt() ?? 0;
    final days = (plan['durationDays'] as num?)?.toInt() ?? 30;
    final bonus = (plan['bonusPerTask'] as num?)?.toInt() ?? 0;
    final popular = key == 'vip_pro_monthly';
    final productId = '${plan['productId'] ?? plan['key'] ?? ''}';
    return Container(
      margin: const EdgeInsets.only(bottom: 11),
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: AppColors.card,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: popular ? AppColors.purple : AppColors.border, width: popular ? 1.5 : 1),
      ),
      child: Row(children: [
        Container(
          width: 52, height: 52,
          decoration: BoxDecoration(color: AppColors.purple.withValues(alpha: .14), borderRadius: BorderRadius.circular(16)),
          child: const Icon(Icons.workspace_premium_rounded, color: AppColors.purple),
        ),
        const SizedBox(width: 12),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 7, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text(name, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w900)),
            if (popular) const _Tag(text: 'الأكثر طلباً'),
          ]),
          const SizedBox(height: 4),
          Text('$days يوم • +$bonus نقطة لكل مهمة', style: const TextStyle(color: AppColors.textMuted, fontSize: 11)),
          const SizedBox(height: 8),
          Text(_playPrice(productId) ?? '${(cents / 100).toStringAsFixed(2)} ${plan['currency'] ?? vip['currency'] ?? 'USD'}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
          if (_introLabel[productId] != null) ...[const SizedBox(height: 4), _Tag(text: _introLabel[productId]!)],
        ])),
        IconButton(
          tooltip: tr('عرض مميزات VIP'),
          onPressed: () => _showVipDetails(plan),
          icon: const Icon(Icons.info_outline_rounded, color: AppColors.purple),
        ),
        FilledButton(
          key: Key('subscribe-$key'),
          onPressed: submitting || !catalog.configured ? null : () => _buy(productId, _Intent(subscription: true, planKey: key)),
          child: const Text('اشترك'),
        ),
      ]),
    );
  }

  /// v1.7: the VIP discounts won on the wheels, paid with the discounted Google Play product mapped to the plan.
  List<Widget> _discountCards() {
    if (discounts.isEmpty) return const [];
    final out = <Widget>[_sectionTitle('🏷️ خصوماتك على VIP', '${discounts.length}'), const SizedBox(height: 10)];
    for (final d in discounts) {
      final pct = (d['discountPct'] as num?)?.toInt() ?? 0;
      final until = DateTime.tryParse('${d['expiresAt'] ?? ''}')?.toLocal();
      final plans = d['plans'] is List ? (d['plans'] as List).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : <Map<String, dynamic>>[];
      out.add(Container(
        key: Key('discount-${d['id']}'),
        margin: const EdgeInsets.only(bottom: 11),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(20), border: Border.all(color: AppColors.warning.withValues(alpha: .6))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const Text('🏷️', style: TextStyle(fontSize: 22)),
            const SizedBox(width: 8),
            Expanded(child: Text('${d['label'] ?? 'خصم VIP'}', style: const TextStyle(fontWeight: FontWeight.w900))),
            _Tag(text: '-$pct%'),
          ]),
          if (until != null) ...[
            const SizedBox(height: 4),
            Text('صالح حتى ${until.day.toString().padLeft(2, '0')}/${until.month.toString().padLeft(2, '0')}/${until.year}', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
          for (final p in plans) _discountPlanRow(d, p),
        ]),
      ));
    }
    out.add(const SizedBox(height: 8));
    return out;
  }

  Widget _discountPlanRow(Map<String, dynamic> d, Map<String, dynamic> p) {
    final key = '${p['key'] ?? ''}';
    Map<String, dynamic> plan = {'key': key, 'name': key};
    for (final x in vipPlans) {
      if (x is Map && '${x['key']}' == key) { plan = Map<String, dynamic>.from(x); break; }
    }
    final price = (p['priceCents'] as num?)?.toInt() ?? 0;
    final discounted = (p['discountedPriceCents'] as num?)?.toInt() ?? price;
    final currency = '${plan['currency'] ?? vip['currency'] ?? 'USD'}';
    final playProduct = '${p['playProductId'] ?? ''}'.trim();
    final Widget action = playProduct.isEmpty || !_onSale(playProduct)
        ? const Text('غير متاح عبر Google Play بعد', style: TextStyle(color: AppColors.textMuted, fontSize: 11.5))
        : FilledButton(
            onPressed: submitting || !catalog.configured ? null : () => _buy(playProduct, _Intent(subscription: true, planKey: key, discountRewardId: '${d['id']}')),
            child: const Text('اشترك بالخصم'),
          );
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Row(children: [
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${plan['name'] ?? key}', style: const TextStyle(fontWeight: FontWeight.w800)),
          Wrap(spacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text('${(price / 100).toStringAsFixed(2)} $currency', style: const TextStyle(color: AppColors.textMuted, decoration: TextDecoration.lineThrough, fontSize: 11)),
            Text(_playPrice(playProduct) ?? '${(discounted / 100).toStringAsFixed(2)} $currency', style: const TextStyle(color: AppColors.success, fontWeight: FontWeight.w900)),
          ]),
        ])),
        const SizedBox(width: 8),
        Flexible(child: action),
      ]),
    );
  }

  Widget _packageCard(Map<String, dynamic> pkg, int index) {
    final points = BigInt.tryParse('${pkg['points'] ?? 0}') ?? BigInt.zero;
    final bonus = BigInt.tryParse('${pkg['bonusPoints'] ?? 0}') ?? BigInt.zero;
    final total = points + bonus;
    final cents = (pkg['priceCents'] as num?)?.toInt() ?? 0;
    return Container(
      margin: const EdgeInsets.only(bottom: 11),
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(
        color: AppColors.card,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(children: [
        Container(
          width: 52, height: 52,
          decoration: BoxDecoration(color: AppColors.blue.withValues(alpha: .12), borderRadius: BorderRadius.circular(16)),
          child: const Icon(Icons.diamond_rounded, color: AppColors.blue),
        ),
        const SizedBox(width: 12),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${pkg['name'] ?? 'باقة'}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w900)),
          const SizedBox(height: 3),
          Text('${total.toString()} نقطة', style: const TextStyle(color: AppColors.blue, fontWeight: FontWeight.w800)),
          const SizedBox(height: 5),
          Text(_playPrice('${pkg['slug'] ?? ''}') ?? '${(cents / 100).toStringAsFixed(2)} ${pkg['currency'] ?? 'USD'}', style: const TextStyle(fontWeight: FontWeight.w900)),
        ])),
        FilledButton.icon(
          key: Key('buy-${pkg['id']}'),
          onPressed: submitting || !catalog.configured ? null : () => _buy('${pkg['slug'] ?? ''}', _Intent(subscription: false, packageId: '${pkg['id']}')),
          icon: const Icon(Icons.shop_rounded, size: 17),
          label: const Text('Google Play'),
        ),
      ]),
    );
  }

  Widget _securityNote() => Container(
    padding: const EdgeInsets.all(15),
    decoration: BoxDecoration(
      color: AppColors.blue.withValues(alpha: .06),
      borderRadius: BorderRadius.circular(20),
      border: Border.all(color: AppColors.border),
    ),
    child: const Row(children: [
      Icon(Icons.verified_user_rounded, color: AppColors.success),
      SizedBox(width: 10),
      Expanded(child: Text('كل عملية شراء يتحقق منها خادم TIKBOZ لدى Google Play قبل إضافة النقاط أو تفعيل VIP. النقاط المشتراة منفصلة عن المكافآت المجانية.', style: TextStyle(color: AppColors.textMuted, fontSize: 12))),
    ]),
  );
}

class _ErrorBox extends StatelessWidget {
  final String text;
  final VoidCallback? onRetry;
  const _ErrorBox({required this.text, this.onRetry});
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(color: AppColors.redDeep.withValues(alpha: .12), borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.redDeep.withValues(alpha: .5))),
    child: Row(children: [
      const Icon(Icons.error_outline_rounded, color: AppColors.redDeep),
      const SizedBox(width: 10),
      Expanded(child: Text(text, style: const TextStyle(fontSize: 12.5))),
      if (onRetry != null) TextButton(onPressed: onRetry, child: const Text('إعادة المحاولة')),
    ]),
  );
}

class _Tag extends StatelessWidget {
  final String text;
  const _Tag({required this.text});
  @override Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
    decoration: BoxDecoration(color: AppColors.purple.withValues(alpha: .14), borderRadius: BorderRadius.circular(8)),
    child: Text(text, style: const TextStyle(color: AppColors.purple, fontSize: 9, fontWeight: FontWeight.w900)),
  );
}

class _EmptyShop extends StatelessWidget {
  const _EmptyShop();
  @override Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(30),
    decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(20)),
    child: const Center(child: Text('لا توجد باقات متاحة حالياً', style: TextStyle(color: AppColors.textMuted))),
  );
}
