import 'dart:async';

import 'package:flutter/material.dart' hide Text;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../config/app_config.dart';
import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../services/app_state_service.dart';

/// Opens an official link outside the app (browser / Google Play). The app never downloads or installs
/// anything by itself: the user decides in the store / browser.
Future<void> openOfficialLink(BuildContext context, String url) async {
  if (!isSafeUpdateLink(url)) return;
  final ok = await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
  if (!ok && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('تعذر فتح الرابط.'))));
  }
}

class _Backdrop extends StatelessWidget {
  final Widget child;
  const _Backdrop({required this.child});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Container(
        width: double.infinity,
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0xFF1A1033), AppColors.black, AppColors.black],
          ),
        ),
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 32),
              child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 460), child: child),
            ),
          ),
        ),
      ),
    );
  }
}

class _Logo extends StatelessWidget {
  final IconData badge;
  final Color badgeColor;
  const _Logo({required this.badge, required this.badgeColor});

  @override
  Widget build(BuildContext context) {
    return Stack(clipBehavior: Clip.none, alignment: Alignment.center, children: [
      Container(
        width: 112,
        height: 112,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(30),
          boxShadow: const [BoxShadow(color: Color(0x668B6CFF), blurRadius: 40, spreadRadius: 2)],
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(30),
          child: Image.asset('assets/icons/tikboz_master_icon.png', fit: BoxFit.cover,
              errorBuilder: (_, __, ___) => Container(color: AppColors.card, child: const Icon(Icons.bolt_rounded, size: 56, color: AppColors.blue))),
        ),
      ),
      Positioned(
        bottom: -10,
        right: -10,
        child: Container(
          padding: const EdgeInsets.all(8),
          decoration: BoxDecoration(color: AppColors.dark, shape: BoxShape.circle, border: Border.all(color: badgeColor, width: 2)),
          child: Icon(badge, color: badgeColor, size: 22),
        ),
      ),
    ]);
  }
}

/// Full-screen maintenance page: logo, title, message, reason, expected return + live countdown and the
/// buttons the admin enabled (labels and links come from the server).
class MaintenanceScreen extends ConsumerStatefulWidget {
  const MaintenanceScreen({super.key});

  @override
  ConsumerState<MaintenanceScreen> createState() => _MaintenanceScreenState();
}

class _MaintenanceScreenState extends ConsumerState<MaintenanceScreen> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  String _two(int v) => v.toString().padLeft(2, '0');

  @override
  Widget build(BuildContext context) {
    final app = ref.watch(appStateProvider);
    final m = app.maintenance;
    final title = app.text(m, 'title').isNotEmpty ? app.text(m, 'title') : tr('التطبيق تحت الصيانة');
    final message = app.text(m, 'message').isNotEmpty ? app.text(m, 'message') : tr('نعمل على تحسين TIKBOZ. سنعود قريباً، شكراً لصبرك.');
    final reason = app.text(m, 'reason');
    final end = app.expectedEnd;
    final showCountdown = m['showCountdown'] != false && end != null;
    final left = end == null ? Duration.zero : end.difference(DateTime.now());
    final buttons = m['buttons'] is Map ? Map<String, dynamic>.from(m['buttons'] as Map) : <String, dynamic>{};

    Map<String, dynamic> btn(String key) => buttons[key] is Map ? Map<String, dynamic>.from(buttons[key] as Map) : <String, dynamic>{};
    bool shown(String key, {bool fallback = true}) => buttons.isEmpty ? fallback : btn(key)['show'] == true;
    String label(String key, String fallbackAr) {
      final t = app.text(btn(key), 'label');
      return t.isNotEmpty ? t : tr(fallbackAr);
    }
    String url(String key, String fallback) {
      final u = '${btn(key)['url'] ?? ''}'.trim();
      return u.isNotEmpty ? u : fallback;
    }

    return _Backdrop(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const _Logo(badge: Icons.build_rounded, badgeColor: AppColors.warning),
        const SizedBox(height: 28),
        Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w900, height: 1.3)),
        const SizedBox(height: 12),
        Text(message, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.textMuted, fontSize: 15, height: 1.7)),
        if (reason.isNotEmpty) ...[
          const SizedBox(height: 14),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.border)),
            child: Row(children: [
              const Icon(Icons.info_outline_rounded, color: AppColors.blue, size: 20),
              const SizedBox(width: 10),
              Expanded(child: Text(reason, style: const TextStyle(fontSize: 13.5, height: 1.5))),
            ]),
          ),
        ],
        if (showCountdown) ...[
          const SizedBox(height: 22),
          Text(left.isNegative || left == Duration.zero ? 'نعود خلال لحظات' : 'العودة المتوقعة خلال', style: const TextStyle(color: AppColors.textMuted, fontWeight: FontWeight.w700)),
          const SizedBox(height: 10),
          if (!left.isNegative && left > Duration.zero)
            Directionality(
              textDirection: TextDirection.ltr,
              child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                for (final part in [
                  if (left.inDays > 0) ('${left.inDays}', tr('يوم')),
                  (_two(left.inHours % 24), tr('ساعة')),
                  (_two(left.inMinutes % 60), tr('دقيقة')),
                  (_two(left.inSeconds % 60), tr('ثانية')),
                ])
                  Container(
                    margin: const EdgeInsets.symmetric(horizontal: 5),
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    decoration: BoxDecoration(gradient: AppColors.aurora, borderRadius: BorderRadius.circular(14)),
                    child: Column(children: [
                      Text(part.$1, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w900, color: Colors.white)),
                      Text(part.$2, style: const TextStyle(fontSize: 11, color: Colors.white70)),
                    ]),
                  ),
              ]),
            ),
        ],
        const SizedBox(height: 28),
        if (shown('retry'))
          SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              onPressed: app.checking ? null : () => ref.read(appStateProvider).refresh(),
              icon: app.checking
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.refresh_rounded),
              label: Text(label('retry', 'إعادة المحاولة')),
              style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
            ),
          ),
        const SizedBox(height: 10),
        Wrap(alignment: WrapAlignment.center, spacing: 10, runSpacing: 10, children: [
          if (shown('update', fallback: false))
            OutlinedButton.icon(
              onPressed: () => openOfficialLink(context, url('update', '${app.update['playUrl'] ?? ''}')),
              icon: const Icon(Icons.system_update_rounded),
              label: Text(label('update', 'تحميل التحديث')),
            ),
          if (shown('website'))
            OutlinedButton.icon(
              onPressed: () => openOfficialLink(context, url('website', AppConfig.officialSiteUrl)),
              icon: const Icon(Icons.language_rounded),
              label: Text(label('website', 'الموقع الرسمي')),
            ),
          if (shown('support'))
            OutlinedButton.icon(
              onPressed: () => openOfficialLink(context, url('support', '${AppConfig.officialSiteUrl}/contact/')),
              icon: const Icon(Icons.support_agent_rounded),
              label: Text(label('support', 'تواصل مع الدعم')),
            ),
        ]),
        const SizedBox(height: 22),
        const Text('TIKBOZ by WHSTO', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ]),
    );
  }
}

/// Shown when the installed build is below the minimum supported build (or the admin forced the update).
class UpdateRequiredScreen extends ConsumerWidget {
  const UpdateRequiredScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final app = ref.watch(appStateProvider);
    final u = app.update;
    final title = app.text(u, 'title').isNotEmpty ? app.text(u, 'title') : tr('تحديث جديد متاح');
    final message = app.text(u, 'message');
    final notes = app.text(u, 'notes');
    return _Backdrop(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const _Logo(badge: Icons.system_update_rounded, badgeColor: AppColors.blue),
        const SizedBox(height: 28),
        Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 25, fontWeight: FontWeight.w900)),
        const SizedBox(height: 10),
        Text(tr('هذا الإصدار لم يعد مدعوماً. حدّث التطبيق للمتابعة.'), textAlign: TextAlign.center, style: const TextStyle(color: AppColors.warning, fontWeight: FontWeight.w700)),
        if (message.isNotEmpty) ...[
          const SizedBox(height: 10),
          Text(message, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.textMuted, height: 1.6)),
        ],
        _versions(u),
        if (notes.isNotEmpty) _notes(notes),
        const SizedBox(height: 24),
        _updateButtons(context, app),
        const SizedBox(height: 8),
        TextButton(onPressed: app.checking ? null : () => ref.read(appStateProvider).refresh(), child: Text(tr('إعادة المحاولة'))),
      ]),
    );
  }
}

Widget _versions(Map<String, dynamic> u) {
  return Padding(
    padding: const EdgeInsets.only(top: 14),
    child: Directionality(
      textDirection: TextDirection.ltr,
      child: Text('v${AppConfig.appVersion} (${AppConfig.appBuild})  →  v${u['latestVersion'] ?? ''} (${u['latestBuild'] ?? ''})',
          style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
    ),
  );
}

Widget _notes(String notes) {
  return Container(
    margin: const EdgeInsets.only(top: 14),
    width: double.infinity,
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.border)),
    child: Text(notes, style: const TextStyle(fontSize: 13.5, height: 1.6)),
  );
}

Widget _updateButtons(BuildContext context, AppStateController app) {
  final play = '${app.update['playUrl'] ?? ''}'.trim();
  final direct = '${app.update['downloadUrl'] ?? ''}'.trim();
  return Column(children: [
    if (play.isNotEmpty)
      SizedBox(
        width: double.infinity,
        child: FilledButton.icon(
          onPressed: () => openOfficialLink(context, play),
          icon: const Icon(Icons.shop_rounded),
          label: Text(tr('تحديث الآن')),
          style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
        ),
      ),
    if (direct.isNotEmpty) ...[
      const SizedBox(height: 10),
      SizedBox(
        width: double.infinity,
        child: OutlinedButton.icon(
          onPressed: () => openOfficialLink(context, direct),
          icon: const Icon(Icons.download_rounded),
          label: Text(play.isEmpty ? tr('تحديث الآن') : tr('تحميل من الموقع الرسمي')),
        ),
      ),
    ],
  ]);
}

/// Optional update: "Update now" / "Later" (later = until the next start of the app).
Future<void> showOptionalUpdateDialog(BuildContext context, AppStateController app) {
  final u = app.update;
  final title = app.text(u, 'title').isNotEmpty ? app.text(u, 'title') : tr('تحديث جديد متاح');
  final message = app.text(u, 'message');
  final notes = app.text(u, 'notes');
  return showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: SingleChildScrollView(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (message.isNotEmpty) Text(message, style: const TextStyle(height: 1.6)),
          _versions(u),
          if (notes.isNotEmpty) _notes(notes),
          const SizedBox(height: 16),
          _updateButtons(ctx, app),
        ]),
      ),
      actions: [
        TextButton(
          onPressed: () {
            app.chooseLater();
            Navigator.of(ctx).pop();
          },
          child: Text(tr('لاحقاً')),
        ),
      ],
    ),
  );
}
