import 'package:flutter/material.dart' hide Text;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/vip_status.dart';

/// TIKBOZ v2.0 — VIP is completely free: it is won on the lucky wheel / the referral wheel or granted by the TIKBOZ
/// team. This screen shows the current VIP, its daily rewards and how to win it. Nothing can be bought here.
class VipScreen extends ConsumerStatefulWidget {
  const VipScreen({super.key});
  @override
  ConsumerState<VipScreen> createState() => _VipScreenState();
}

class _VipScreenState extends ConsumerState<VipScreen> {
  Map<String, dynamic> vipStatus = {};
  bool loading = true;
  bool claiming = false;
  String? loadError;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    if (mounted) setState(() => loadError = null);
    try {
      final r = await ApiClient.instance.dio.get('/vip/status');
      if (!mounted) return;
      setState(() => vipStatus = Map<String, dynamic>.from(r.data['vip'] ?? {}));
    } catch (e) {
      if (mounted) setState(() => loadError = userFriendlyApiError(e, fallback: 'تعذر تحميل حالة VIP. تحقق من الاتصال وحاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _claim(String kind) async {
    if (claiming) return;
    setState(() => claiming = true);
    try {
      final r = await ApiClient.instance.dio.post('/vip/rewards/claim', data: {'kind': kind});
      _message('تمت إضافة ${r.data['points'] ?? ''} نقطة إلى رصيدك.');
      await ref.read(authProvider).refreshCurrentUser();
      await load();
    } catch (e) {
      _message(userFriendlyApiError(e), error: true);
    } finally {
      if (mounted) setState(() => claiming = false);
    }
  }

  void _message(String text, {bool error = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text), backgroundColor: error ? AppColors.redDeep : AppColors.success));
  }

  @override
  Widget build(BuildContext context) {
    if (loading) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    final active = vipStatus['active'] == true;
    return Scaffold(
      appBar: AppBar(title: const Text('VIP'), centerTitle: true, actions: [IconButton(onPressed: load, icon: const Icon(Icons.refresh_rounded))]),
      body: RefreshIndicator(
        onRefresh: load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 30),
          children: [
            _hero(),
            if (loadError != null) ...[const SizedBox(height: 14), _errorBox(loadError!)],
            const SizedBox(height: 16),
            if (active) ...[_statusCard(), const SizedBox(height: 12), ..._rewardCards()] else _notActiveCard(),
            const SizedBox(height: 16),
            _howToWin(),
          ],
        ),
      ),
    );
  }

  Widget _hero() => Container(
        key: const Key('vipFreeHero'),
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(gradient: AppColors.aurora, borderRadius: BorderRadius.circular(28)),
        child: const Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 34),
          SizedBox(height: 14),
          Text('VIP مجاني', style: TextStyle(color: Colors.white, fontSize: 25, fontWeight: FontWeight.w900)),
          SizedBox(height: 5),
          Text('اربح VIP مجاناً من العجلات أو كهدية من فريق TIKBOZ. لا يوجد أي شراء أو دفع في التطبيق.', style: TextStyle(color: Colors.white70, fontSize: 12)),
        ]),
      );

  Widget _statusCard() {
    final until = DateTime.tryParse('${vipStatus['until'] ?? ''}')?.toLocal();
    final days = (vipStatus['daysLeft'] as num?)?.toInt() ?? 0;
    final badge = vipStatus['badge'] is Map ? Map<String, dynamic>.from(vipStatus['badge'] as Map) : const <String, dynamic>{};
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
        ]),
        const SizedBox(height: 8),
        Text(vipSourceLabel(vipStatus['source'] as String?), style: const TextStyle(fontWeight: FontWeight.w800)),
        if (until != null) Text('ينتهي في ${d(until)} • متبقٍ $days يوم', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ]),
    );
  }

  List<Widget> _rewardCards() {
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
            onPressed: claiming ? null : () => _claim(kind),
            child: claiming ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('استلام'),
          ),
        ),
      ));
    }
    return cards;
  }

  Widget _notActiveCard() => Container(
        key: const Key('vipNotActive'),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(22), border: Border.all(color: AppColors.border)),
        child: const Text('ليس لديك VIP حالياً. يمكنك ربحه مجاناً من عجلة الحظ أو عجلة الإحالات.', style: TextStyle(fontWeight: FontWeight.w700)),
      );

  Widget _howToWin() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Text('كيف أحصل على VIP مجاناً؟', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
        const SizedBox(height: 10),
        Card(child: ListTile(leading: const Icon(Icons.casino_rounded, color: AppColors.purple), title: const Text('عجلة الحظ'), trailing: const Icon(Icons.chevron_left_rounded), onTap: () => context.push('/wheel'))),
        Card(child: ListTile(leading: const Icon(Icons.group_add_rounded, color: AppColors.purple), title: const Text('عجلة الإحالات'), trailing: const Icon(Icons.chevron_left_rounded), onTap: () => context.push('/referral-wheel'))),
      ]);

  Widget _errorBox(String text) => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.redDeep.withValues(alpha: .12), borderRadius: BorderRadius.circular(18)),
        child: Row(children: [
          const Icon(Icons.error_outline_rounded, color: AppColors.redDeep),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: const TextStyle(fontSize: 12.5))),
          TextButton(onPressed: load, child: const Text('إعادة المحاولة')),
        ]),
      );
}
