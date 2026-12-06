import 'package:flutter/material.dart' hide Text;
import '../i18n/tr_text.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../config/app_theme.dart';
import '../services/api_client.dart';
import '../config/app_config.dart';
import '../services/sound_service.dart';

class ReferralsScreen extends ConsumerStatefulWidget {
  const ReferralsScreen({super.key});
  @override
  ConsumerState<ReferralsScreen> createState() => _ReferralsScreenState();
}

class _ReferralsScreenState extends ConsumerState<ReferralsScreen> {
  Map<String, dynamic>? data;
  bool loading = true;

  @override
  void initState() { super.initState(); load(); }

  String? error;

  Future<void> load() async {
    setState(() { loading = data == null; error = null; });
    try {
      final r = await ApiClient.instance.dio.get('/referrals');
      if (mounted) setState(() => data = Map<String, dynamic>.from(r.data as Map));
    } catch (e) {
      if (mounted) setState(() => error = userFriendlyApiError(e));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Widget _stat(String value, String label, Color color) => Expanded(
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 12),
          decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.border)),
          child: Column(children: [
            Text(value, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: color)),
            const SizedBox(height: 2),
            Text(label, style: const TextStyle(fontSize: 11.5, color: AppColors.textMuted)),
          ]),
        ),
      );

  String _statusLabel(String s) => s == 'QUALIFIED' ? 'مؤهلة' : s == 'PENDING' ? 'قيد الانتظار' : s == 'REJECTED' ? 'مرفوضة' : s;

  @override
  Widget build(BuildContext context) {
    if (loading) {
      return Scaffold(appBar: AppBar(title: const Text('الإحالات')), body: const Center(child: CircularProgressIndicator()));
    }
    if (data == null) {
      return Scaffold(
        appBar: AppBar(title: const Text('الإحالات')),
        body: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.wifi_off_rounded, size: 48, color: AppColors.textMuted),
            const SizedBox(height: 10),
            Text(error ?? 'تعذر تحميل البيانات', textAlign: TextAlign.center),
            const SizedBox(height: 12),
            ElevatedButton(onPressed: load, child: const Text('إعادة المحاولة')),
          ]),
        ),
      );
    }
    final d = data ?? {};
    final referees = (d['referrals'] as List?) ?? const [];
    final next = d['nextMilestone'] is Map ? Map<String, dynamic>.from(d['nextMilestone'] as Map) : null;
    final progress = ((d['progressPct'] as num?)?.toDouble() ?? 0) / 100;
    final adminAdjusted = (d['adminAdjusted'] as num?)?.toInt() ?? 0;
    final code = d['code'] ?? '';
    final link = d['link'] ?? '';
    final downloadUrl = '${d['downloadUrl'] ?? AppConfig.downloadUrl ?? ''}';
    return Scaffold(
      appBar: AppBar(title: const Text('الإحالات')),
      body: RefreshIndicator(
        onRefresh: load,
        child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              gradient: const LinearGradient(
                colors: [AppColors.blue, Color(0xFF1E40AF)],
                begin: Alignment.topLeft, end: Alignment.bottomRight,
              ),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Column(children: [
              const Icon(Icons.card_giftcard, color: Colors.white, size: 50),
              const SizedBox(height: 8),
              Text('${d['friends'] ?? 0}',
                style: const TextStyle(color: Colors.white, fontSize: 36, fontWeight: FontWeight.w900)),
              const Text('صديق انضم عبر رابطك',
                style: TextStyle(color: Colors.white70)),
              const SizedBox(height: 12),
              Text('ربحت ${d['earned'] ?? 0} نقطة',
                style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
            ]),
          ),
          const SizedBox(height: 12),
          Row(children: [
            _stat('${d['successful'] ?? d['friends'] ?? 0}', 'إحالات ناجحة', AppColors.success),
            const SizedBox(width: 8),
            _stat('${d['pending'] ?? 0}', 'قيد الانتظار', AppColors.warning),
            const SizedBox(width: 8),
            _stat('${d['rewardCount'] ?? 0}', 'تُحتسب للمكافآت', AppColors.blue),
          ]),
          if (adminAdjusted != 0) ...[
            const SizedBox(height: 8),
            Text('يشمل العدد تعديلاً من الإدارة: $adminAdjusted', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
          if (next != null) ...[
            const SizedBox(height: 14),
            Card(child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('المكافأة القادمة: ${next['points'] ?? 0} نقطة عند ${next['count'] ?? 0} إحالة', style: const TextStyle(fontWeight: FontWeight.w800)),
                const SizedBox(height: 10),
                ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: LinearProgressIndicator(value: progress.clamp(0.0, 1.0), minHeight: 10, backgroundColor: AppColors.border, color: AppColors.success),
                ),
              ]),
            )),
          ],
          const SizedBox(height: 20),
          Card(child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('كود الدعوة',
                style: TextStyle(fontWeight: FontWeight.w800)),
              const SizedBox(height: 6),
              Row(children: [
                Expanded(child: SelectableText(code,
                  style: const TextStyle(fontSize: 18, color: AppColors.red, fontWeight: FontWeight.w900))),
                IconButton(
                  onPressed: () {
                    SoundService.instance.playTap(); Clipboard.setData(ClipboardData(text: code));
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text('تم النسخ')));
                  },
                  icon: const Icon(Icons.copy, color: AppColors.blue)),
              ]),
              if (link.toString().isNotEmpty) ...[
                const SizedBox(height: 10),
                Row(children: [
                  Expanded(child: SelectableText(link, style: const TextStyle(color: AppColors.textMuted, fontSize: 12))),
                  IconButton(onPressed: () { SoundService.instance.playTap(); Clipboard.setData(ClipboardData(text: link)); ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تم نسخ رابط الإحالة'))); }, icon: const Icon(Icons.copy, color: AppColors.blue)),
                ]),
              ],
              if (downloadUrl.trim().isNotEmpty) ...[
                const SizedBox(height: 8),
                Row(children: [
                  Expanded(child: SelectableText(downloadUrl, style: const TextStyle(color: AppColors.textMuted, fontSize: 12))),
                  IconButton(onPressed: () { SoundService.instance.playTap(); Clipboard.setData(ClipboardData(text: downloadUrl)); ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('تم نسخ رابط تحميل التطبيق'))); }, icon: const Icon(Icons.download, color: AppColors.blue)),
                ]),
              ],
            ]),
          )),
          const SizedBox(height: 10),
          Card(child: ExpansionTile(
            leading: const Icon(Icons.person_add, color: AppColors.blue),
            title: const Text('قائمة الأصدقاء'),
            subtitle: Text('عدد الأصدقاء: ${referees.length}'),
            children: [
              for (final r in referees.take(100))
                if (r is Map)
                  ListTile(
                    dense: true,
                    title: Text('${r['name'] ?? ''}'.trim().isEmpty ? '${r['email'] ?? ''}' : '${r['name']}'),
                    subtitle: Text('${r['email'] ?? ''}', textDirection: TextDirection.ltr),
                    trailing: Text(_statusLabel('${r['status'] ?? ''}'), style: TextStyle(color: '${r['status']}' == 'QUALIFIED' ? AppColors.success : AppColors.textMuted, fontWeight: FontWeight.w700)),
                  ),
            ],
          )),
          const SizedBox(height: 10),
          Card(child: ListTile(
            leading: const Icon(Icons.casino_rounded, color: AppColors.purple),
            title: const Text('عجلة الإحالة'),
            subtitle: const Text('حوّل دعواتك المؤهلة إلى لفّات وجوائز'),
            onTap: () { SoundService.instance.playTap(); context.push('/referral-wheel'); },
          )),
          Card(child: ListTile(
            leading: const Icon(Icons.emoji_events_rounded, color: AppColors.warning),
            title: const Text('المتصدرون'),
            subtitle: const Text('ترتيب أكثر المستخدمين دعوةً في المسابقة الحالية'),
            onTap: () { SoundService.instance.playTap(); context.push('/leaderboard'); },
          )),
          const SizedBox(height: 8),
          const Text(
            'تُحتسب الدعوة عندما يسجّل صديقك ويؤكد بريده الإلكتروني ويستوفي شروط المسابقة. الدعوات المكررة أو الذاتية لا تُحتسب.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.6),
          ),
        ],
      ),
      ),
    );
  }
}
