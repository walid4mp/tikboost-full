import 'package:flutter/material.dart' hide Text;
import 'package:go_router/go_router.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../services/api_client.dart';
import '../widgets/prize_wheel.dart';
import '../widgets/wheel_result_dialog.dart' show formatLocalDate;

int _n(dynamic v) => int.tryParse('${v ?? ''}') ?? 0;
Map<String, dynamic> _m(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
List<Map<String, dynamic>> _l(dynamic v) => v is List ? v.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : <Map<String, dynamic>>[];

const Map<String, String> kRewardStatusText = {
  'DELIVERED': 'سُلِّمت',
  'ACTIVE': 'فعّالة',
  'RESERVED': 'محجوزة لطلب VIP',
  'USED': 'استُخدمت',
  'EXPIRED': 'انتهت صلاحيتها',
  'PENDING': 'بانتظار التسليم',
  'CONVERTED': 'استُبدلت بنقاط',
  'CANCELLED': 'أُلغيت',
};
const Map<String, String> kWheelText = {'LUCKY': 'عجلة الحظ', 'REFERRAL': 'عجلة الإحالات', 'ADMIN': 'هدية من الإدارة'};

Color rewardStatusColor(String s) {
  switch (s) {
    case 'DELIVERED':
    case 'ACTIVE':
      return AppColors.success;
    case 'PENDING':
    case 'RESERVED':
      return AppColors.warning;
    case 'CONVERTED':
      return AppColors.blue;
    case 'CANCELLED':
      return AppColors.red;
    default:
      return AppColors.textMuted;
  }
}

/// The value of a reward in words (from the server's reward row).
String rewardValueText(Map<String, dynamic> r) {
  final t = '${r['type'] ?? ''}';
  if (t == 'POINTS' || t == 'BONUS_POINTS') return '+${_n(r['points'])} نقطة';
  if (t == 'VIP_DAYS' || t == 'VIP_UPGRADE') {
    if ('${r['status']}' == 'CONVERTED') return '+${_n(r['points'])} نقطة';
    return 'VIP ${_n(r['vipDays'])} يوم';
  }
  if (t == 'VIP_DISCOUNT') return 'خصم ${_n(r['discountPct'])}%';
  if (t == 'CUSTOM') return '${r['giftText'] ?? r['label'] ?? ''}';
  return '';
}

/// «جوائزي – My Rewards»: every prize won on both wheels (and gifts from the team), with its delivery status,
/// expiry and VIP end date — read from the server, never computed by the app.
class MyRewardsScreen extends StatefulWidget {
  const MyRewardsScreen({super.key});

  @override
  State<MyRewardsScreen> createState() => _MyRewardsScreenState();
}

class _MyRewardsScreenState extends State<MyRewardsScreen> {
  Map<String, dynamic>? data;
  String? error;
  bool loading = true;
  String wheel = '';

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final r = await ApiClient.instance.dio.get('/my-rewards', queryParameters: {if (wheel.isNotEmpty) 'wheel': wheel, 'limit': 50});
      if (mounted) setState(() { data = _m(r.data); error = null; });
    } catch (e) {
      if (mounted) setState(() => error = userFriendlyApiError(e, fallback: 'تعذر تحميل جوائزك. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  void _filter(String w) {
    if (w == wheel) return;
    setState(() { wheel = w; loading = true; });
    load();
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    return Scaffold(
      appBar: AppBar(title: const Text('جوائزي'), actions: [IconButton(onPressed: () { setState(() => loading = true); load(); }, icon: const Icon(Icons.refresh_rounded))]),
      body: loading && d == null
          ? const Center(child: CircularProgressIndicator())
          : d == null
              ? Center(
                  key: const Key('myRewardsError'),
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      const Icon(Icons.cloud_off_rounded, size: 44, color: AppColors.textMuted),
                      const SizedBox(height: 10),
                      Text(error ?? 'تعذر تحميل جوائزك. حاول مرة أخرى.', textAlign: TextAlign.center),
                      const SizedBox(height: 12),
                      OutlinedButton(onPressed: () { setState(() => loading = true); load(); }, child: const Text('إعادة المحاولة')),
                    ]),
                  ),
                )
              : RefreshIndicator(onRefresh: load, child: _content(d)),
    );
  }

  Widget _content(Map<String, dynamic> d) {
    final sum = _m(d['summary']);
    final spins = _m(sum['spinsAvailable']);
    final items = _l(d['items']);
    final history = _l(d['history']);
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 30),
      children: [
        Wrap(spacing: 8, runSpacing: 8, children: [
          _Kpi(key: const Key('kpiPoints'), icon: '🪙', label: 'النقاط المكسوبة', value: '${sum['pointsWon'] ?? 0}'),
          _Kpi(key: const Key('kpiVip'), icon: '👑', label: 'أيام VIP من العجلات', value: '${_n(sum['vipDaysWon'])}'),
          _Kpi(icon: '🏷️', label: 'خصومات فعّالة', value: '${_n(sum['activeCoupons'])}'),
          _Kpi(icon: '🎁', label: 'هدايا بانتظار التسليم', value: '${_n(sum['pendingGifts'])}'),
          _Kpi(icon: '🎡', label: 'مشاركات عجلة الحظ', value: '${_n(spins['lucky'])}'),
          _Kpi(icon: '🤝', label: 'مشاركات عجلة الإحالات', value: '${_n(spins['referral'])}'),
        ]),
        const SizedBox(height: 14),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final f in const [['', 'الكل'], ['LUCKY', 'عجلة الحظ'], ['REFERRAL', 'عجلة الإحالات'], ['ADMIN', 'هدايا الإدارة']])
            ChoiceChip(key: Key('filter-${f[0]}'), label: Text(f[1]), selected: wheel == f[0], onSelected: (_) => _filter(f[0])),
        ]),
        const SizedBox(height: 12),
        if (items.isEmpty)
          Container(
            key: const Key('myRewardsEmpty'),
            padding: const EdgeInsets.all(24),
            decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
            child: Column(children: [
              const Text('🎡', style: TextStyle(fontSize: 34)),
              const SizedBox(height: 8),
              const Text('لم تربح جوائز بعد. جرّب عجلة الحظ أو ادعُ أصدقاءك لعجلة الإحالات.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.textMuted)),
              const SizedBox(height: 10),
              Wrap(spacing: 8, children: [
                OutlinedButton(onPressed: () => context.push('/wheel'), child: const Text('عجلة الحظ')),
                OutlinedButton(onPressed: () => context.push('/referral-wheel'), child: const Text('عجلة الإحالات')),
              ]),
            ]),
          )
        else
          for (final r in items) _RewardCard(reward: r),
        if (history.isNotEmpty) ...[
          const SizedBox(height: 18),
          const Text('سجل اللفات', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
          const SizedBox(height: 6),
          for (final h in history)
            ListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              leading: Text(prizeIcon({'type': '${h['type'] ?? 'POINTS'}'}), style: const TextStyle(fontSize: 20)),
              title: Text('${h['label'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text('${tr(kWheelText['${h['wheel']}'] ?? '')} • ${formatLocalDate(h['at'])}'),
              trailing: _n(h['points']) > 0 ? Text('+${_n(h['points'])}', style: const TextStyle(fontWeight: FontWeight.w800, color: AppColors.success)) : null,
            ),
        ],
      ],
    );
  }
}

class _RewardCard extends StatelessWidget {
  final Map<String, dynamic> reward;
  const _RewardCard({required this.reward});

  @override
  Widget build(BuildContext context) {
    final r = reward;
    final status = '${r['status'] ?? ''}';
    final type = '${r['type'] ?? ''}';
    final color = rewardStatusColor(status);
    final expires = formatLocalDate(r['expiresAt']);
    final vipUntil = formatLocalDate(r['vipUntilAfter']);
    final canUseDiscount = type == 'VIP_DISCOUNT' && status == 'ACTIVE';
    return Container(
      key: Key('reward-${r['id']}'),
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          width: 46,
          height: 46,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: color.withValues(alpha: .12), borderRadius: BorderRadius.circular(14)),
          child: Text(prizeIcon({'type': type}), style: const TextStyle(fontSize: 22)),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${r['label'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 15)),
            const SizedBox(height: 3),
            Text(rewardValueText(r), style: const TextStyle(color: Color(0xffffd166), fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(color: color.withValues(alpha: .14), borderRadius: BorderRadius.circular(99)),
                child: Text(kRewardStatusText[status] ?? status, style: TextStyle(color: color, fontSize: 11.5, fontWeight: FontWeight.w800)),
              ),
              Text(kWheelText['${r['wheel']}'] ?? '', style: const TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
              Text(formatLocalDate(r['createdAt']), style: const TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
            ]),
            if (vipUntil.isNotEmpty && status == 'DELIVERED') ...[
              const SizedBox(height: 4),
              Text('VIP حتى $vipUntil', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ],
            if (expires.isNotEmpty && (status == 'ACTIVE' || status == 'EXPIRED')) ...[
              const SizedBox(height: 4),
              Text(status == 'EXPIRED' ? 'انتهت في $expires' : 'صالحة حتى $expires', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ],
            if (type == 'CUSTOM' && status == 'PENDING') ...[
              const SizedBox(height: 4),
              const Text('سيتواصل معك فريق TIKBOZ لتسليم الهدية.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ],
            if (canUseDiscount) ...[
              const SizedBox(height: 8),
              FilledButton.tonal(key: Key('useDiscount-${r['id']}'), onPressed: () => context.push('/shop'), child: const Text('استخدم الخصم')),
            ],
          ]),
        ),
      ]),
    );
  }
}

class _Kpi extends StatelessWidget {
  final String icon;
  final String label;
  final String value;
  const _Kpi({super.key, required this.icon, required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(minWidth: 140),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.border)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Text(icon, style: const TextStyle(fontSize: 20)),
        const SizedBox(width: 8),
        Flexible(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(value, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
            Text(label, style: const TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
          ]),
        ),
      ]),
    );
  }
}
