import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart' hide Text;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/request_id.dart';
import '../services/sound_service.dart';
import '../widgets/countdown_text.dart';

int _n(dynamic v) => int.tryParse('${v ?? ''}') ?? 0;
double _d(dynamic v) => double.tryParse('${v ?? ''}') ?? 0;
Map<String, dynamic> _m(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
List<Map<String, dynamic>> _l(dynamic v) =>
    v is List ? v.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : <Map<String, dynamic>>[];

/// "dd/MM/yyyy HH:mm" in the phone's time zone, or '' for a missing date.
String formatLocalDateTime(dynamic iso) {
  final t = DateTime.tryParse('${iso ?? ''}');
  if (t == null) return '';
  final l = t.toLocal();
  String p(int x) => x.toString().padLeft(2, '0');
  return '${p(l.day)}/${p(l.month)}/${l.year} ${p(l.hour)}:${p(l.minute)}';
}

const Map<String, String> _stateText = {
  'OPEN': 'مفتوحة الآن',
  'CLOSED': 'مغلقة حالياً',
  'NOT_STARTED': 'لم تبدأ بعد',
  'ENDED': 'انتهت الفعالية',
  'DISABLED': 'متوقفة حالياً',
};

/// The referral wheel: a spin costs the number of QUALIFIED invites set by the
/// admin; the historical total is never reduced. Opening times come from the
/// server schedule (it runs even when nobody opens the app).
class ReferralWheelScreen extends ConsumerStatefulWidget {
  const ReferralWheelScreen({super.key});

  @override
  ConsumerState<ReferralWheelScreen> createState() => _ReferralWheelScreenState();
}

class _ReferralWheelScreenState extends ConsumerState<ReferralWheelScreen> {
  Map<String, dynamic>? data;
  bool loading = true;
  bool spinning = false;
  String? error;
  DateTime? _openAt;
  DateTime? _closeAt;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final r = await ApiClient.instance.dio.get('/referral-wheel');
      final d = _m(r.data);
      final s = _m(d['schedule']);
      final now = DateTime.now();
      // targets from the server's "seconds left": immune to a wrong phone clock
      final toOpen = s['secondsToNextOpen'];
      final toClose = s['secondsToClose'];
      if (!mounted) return;
      setState(() {
        data = d;
        error = null;
        _openAt = toOpen == null ? null : now.add(Duration(seconds: _n(toOpen)));
        _closeAt = toClose == null ? null : now.add(Duration(seconds: _n(toClose)));
      });
    } catch (e) {
      if (mounted) setState(() => error = userFriendlyApiError(e, fallback: 'تعذر تحميل عجلة الإحالة. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _spin() async {
    if (spinning) return;
    setState(() => spinning = true);
    SoundService.instance.playSpinStart();
    final requestId = newRequestId(); // one id per tap, reused by the retry
    Map<String, dynamic>? res;
    Object? failure;
    for (var attempt = 0; attempt < 2 && res == null; attempt++) {
      try {
        final r = await ApiClient.instance.dio.post(
          '/referral-wheel/spin',
          data: {'requestId': requestId},
          options: Options(receiveTimeout: const Duration(seconds: 45)),
        );
        res = _m(r.data);
      } catch (e) {
        failure = e;
        if (!isNoResponseError(e)) break; // the server answered: never retry
      }
    }
    if (!mounted) return;
    setState(() => spinning = false);
    if (res == null) {
      SoundService.instance.playError();
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        backgroundColor: AppColors.red,
        content: Text(userFriendlyApiError(failure ?? Exception('spin'), fallback: 'تعذرت المشاركة الآن. حاول مرة أخرى.')),
      ));
      await load();
      return;
    }
    final prize = _m(res['prize']);
    final points = _n(res['points'] ?? prize['points']);
    final label = '${prize['label'] ?? ''}'.trim();
    final gift = '${prize['giftText'] ?? ''}'.trim();
    if (points > 0 || gift.isNotEmpty) {
      SoundService.instance.playSuccess();
    } else {
      SoundService.instance.playWheelNoWin();
    }
    unawaited(ref.read(authProvider).refreshCurrentUser().catchError((_) {}));
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(points > 0 || gift.isNotEmpty ? '🎉 مبروك!' : '💫 هذه المرة لم تربح'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          if (label.isNotEmpty) Text(label, textAlign: TextAlign.center, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
          if (points > 0) ...[const SizedBox(height: 6), Text('حصلت على $points نقطة', textAlign: TextAlign.center)],
          if (gift.isNotEmpty) ...[const SizedBox(height: 6), Text(gift, textAlign: TextAlign.center)],
        ]),
        actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('حسناً'))],
      ),
    );
    await load();
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    final cfg = _m(d?['config']);
    final title = '${cfg['title'] ?? ''}'.trim();
    return Scaffold(
      appBar: AppBar(title: Text(title.isEmpty ? 'عجلة الإحالة' : title)),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : d == null
              ? _ErrorView(message: error ?? 'تعذر تحميل عجلة الإحالة. حاول مرة أخرى.', onRetry: () {
                  setState(() => loading = true);
                  load();
                })
              : RefreshIndicator(onRefresh: load, child: _content(d)),
    );
  }

  Widget _content(Map<String, dynamic> d) {
    final cfg = _m(d['config']);
    final s = _m(d['schedule']);
    final me = _m(d['me']);
    final prizes = _l(d['prizes']);
    final wins = _l(me['wins']);
    final enabled = d['enabled'] != false;
    final state = enabled ? '${s['state'] ?? 'CLOSED'}' : 'DISABLED';
    final isOpen = enabled && s['isOpen'] == true;
    final canSpin = me['canSpin'] == true;
    final required = _n(me['requiredInvites'] ?? cfg['requiredInvites']);
    final available = _n(me['availableInvites']);
    final missing = required - available;
    final description = '${cfg['description'] ?? ''}'.trim();
    final label = '${s['label'] ?? ''}'.trim();

    String? blocked;
    if (!enabled) {
      blocked = 'عجلة الإحالة متوقفة حالياً.';
    } else if (state == 'ENDED') {
      blocked = 'انتهت فعالية عجلة الإحالة.';
    } else if (!isOpen) {
      blocked = 'العجلة مغلقة الآن. تُفتح في الموعد القادم.';
    } else if (!canSpin) {
      blocked = 'اجمع دعوات مؤهلة كافية للمشاركة.';
    }

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
      children: [
        // ---- status + schedule
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(gradient: AppColors.aurora, borderRadius: BorderRadius.circular(22)),
          child: Column(children: [
            const Icon(Icons.casino_rounded, color: Colors.white, size: 44),
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
              decoration: BoxDecoration(color: Colors.black.withValues(alpha: .25), borderRadius: BorderRadius.circular(99)),
              child: Text(_stateText[state] ?? state, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800)),
            ),
            if (label.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(label, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
            ],
            const SizedBox(height: 8),
            if (isOpen && _closeAt != null)
              CountdownText(target: _closeAt!, prefix: 'تُغلق بعد', onDone: load,
                  style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w900))
            else if (!isOpen && _openAt != null && state != 'ENDED' && state != 'DISABLED')
              CountdownText(target: _openAt!, prefix: 'الفتح القادم بعد', onDone: load,
                  style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w900)),
            if (description.isNotEmpty) ...[
              const SizedBox(height: 10),
              Text(description, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70, height: 1.5)),
            ],
          ]),
        ),
        const SizedBox(height: 14),
        // ---- my invites
        Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const Text('دعواتك', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
              const SizedBox(height: 10),
              Wrap(spacing: 8, runSpacing: 8, children: [
                _Stat(label: 'إجمالي الدعوات المؤهلة', value: _n(me['totalInvites'] ?? me['qualifiedInvites'])),
                _Stat(label: 'المستهلكة', value: _n(me['consumedInvites'])),
                _Stat(label: 'المتاحة', value: available, highlight: true),
                _Stat(label: 'المطلوبة لكل لفة', value: required),
                _Stat(label: 'بانتظار التأكيد', value: _n(me['pendingInvites'])),
                _Stat(label: 'عدد لفّاتك', value: _n(me['spinsCount'])),
              ]),
              const SizedBox(height: 12),
              ClipRRect(
                borderRadius: BorderRadius.circular(99),
                child: LinearProgressIndicator(
                  value: (_n(me['progressPct']).clamp(0, 100)) / 100,
                  minHeight: 10,
                  backgroundColor: AppColors.border,
                  color: AppColors.success,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                canSpin ? 'لديك دعوات كافية للمشاركة' : 'تحتاج $missing دعوة مؤهلة إضافية للّفة التالية',
                style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5),
              ),
            ]),
          ),
        ),
        const SizedBox(height: 12),
        // ---- spin
        SizedBox(
          height: 56,
          child: FilledButton.icon(
            onPressed: spinning || !isOpen || !canSpin ? null : _spin,
            icon: spinning
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Icon(Icons.casino_rounded),
            label: Text(spinning ? 'جاري الدوران...' : 'لف عجلة الإحالة', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
            style: FilledButton.styleFrom(shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17))),
          ),
        ),
        if (blocked != null) ...[
          const SizedBox(height: 6),
          Text(blocked, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
        ],
        const SizedBox(height: 16),
        // ---- prizes (transparent odds, computed by the server)
        if (prizes.isNotEmpty)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Text('الجوائز ونسبة الفوز', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
                const SizedBox(height: 6),
                for (final p in prizes)
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: CircleAvatar(radius: 8, backgroundColor: _hexColor('${p['color'] ?? ''}')),
                    title: Text('${p['label'] ?? ''}', style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: _n(p['points']) > 0
                        ? Text('${_n(p['points'])} نقطة')
                        : ('${p['giftText'] ?? ''}'.trim().isNotEmpty ? Text('${p['giftText']}') : null),
                    trailing: Text('${_pct(_d(p['chancePct']))}%', textDirection: TextDirection.ltr,
                        style: const TextStyle(fontWeight: FontWeight.w800)),
                  ),
              ]),
            ),
          ),
        // ---- past wins
        if (wins.isNotEmpty) ...[
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Text('جوائزك السابقة', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
                for (final w in wins)
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.emoji_events_rounded, color: AppColors.warning),
                    title: Text('${w['prizeLabel'] ?? ''}'),
                    subtitle: Text(formatLocalDateTime(w['at']), textDirection: TextDirection.ltr),
                    trailing: _n(w['points']) > 0 ? Text('+${_n(w['points'])}', style: const TextStyle(fontWeight: FontWeight.w800)) : null,
                  ),
              ]),
            ),
          ),
        ],
        const SizedBox(height: 12),
        const Text(
          'تُحتسب الدعوة عندما يسجّل صديقك ويؤكد بريده الإلكتروني ويستوفي شروط المسابقة. الدعوات المكررة أو الذاتية لا تُحتسب.',
          style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.6),
        ),
        const SizedBox(height: 16),
        LeaderboardView(board: _m(d['leaderboard'])),
      ],
    );
  }
}

String _rankPrizeText(Map<String, dynamic> p) {
  final label = '${p['label'] ?? ''}'.trim();
  final who = label.isEmpty ? '#${_n(p['rank'])}' : label;
  return '$who • ${_n(p['points'])} نقطة';
}

String _pct(double v) {
  final s = v.toStringAsFixed(2);
  return s.replaceFirst(RegExp(r'\.?0+$'), '');
}

Color _hexColor(String hex) {
  final h = hex.replaceAll('#', '').trim();
  final v = int.tryParse(h.length == 6 ? 'FF$h' : h, radix: 16);
  return v == null ? AppColors.purple : Color(v);
}

class _Stat extends StatelessWidget {
  final String label;
  final int value;
  final bool highlight;
  const _Stat({required this.label, required this.value, this.highlight = false});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 150,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: highlight ? AppColors.success : AppColors.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('$value', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: highlight ? AppColors.success : null)),
        Text(label, style: const TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
      ]),
    );
  }
}

class _ErrorView extends StatelessWidget {
  final String message;
  final VoidCallback onRetry;
  const _ErrorView({required this.message, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.cloud_off_rounded, size: 44, color: AppColors.textMuted),
          const SizedBox(height: 10),
          Text(message, textAlign: TextAlign.center),
          const SizedBox(height: 12),
          OutlinedButton(onPressed: onRetry, child: const Text('إعادة المحاولة')),
        ]),
      ),
    );
  }
}

/// Top inviters of the current contest (qualified invites only). Users see a
/// shortened public name, never an e-mail or an id.
class LeaderboardView extends StatelessWidget {
  final Map<String, dynamic> board;
  const LeaderboardView({super.key, required this.board});

  @override
  Widget build(BuildContext context) {
    if (board.isEmpty) return const SizedBox.shrink();
    final entries = _l(board['entries']);
    final prizes = _l(board['rankPrizes']);
    final visible = board['visible'] != false;
    final myRank = _n(board['myRank']);
    final myInvites = _n(board['myInvites']);
    final from = formatLocalDateTime(board['periodStart']);
    final to = formatLocalDateTime(board['periodEnd']);
    final meListed = entries.any((e) => e['isMe'] == true);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('🏆 المتصدرون في الدعوات', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
          if (from.isNotEmpty || to.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text('${from.isEmpty ? '…' : from} → ${to.isEmpty ? '…' : to}', textDirection: TextDirection.ltr,
                style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
          if (prizes.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final p in prizes)
                Chip(visualDensity: VisualDensity.compact, label: Text(_rankPrizeText(p))),
            ]),
          ],
          const SizedBox(height: 8),
          if (!visible)
            const Text('لوحة المتصدرين تظهر للمشاركين في المسابقة فقط.', style: TextStyle(color: AppColors.textMuted))
          else if (entries.isEmpty)
            const Text('لا توجد دعوات مؤهلة في هذه المسابقة بعد. كن الأول!', style: TextStyle(color: AppColors.textMuted))
          else
            for (final e in entries)
              Container(
                margin: const EdgeInsets.only(top: 6),
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(12),
                  color: e['isMe'] == true ? AppColors.success.withValues(alpha: .12) : null,
                  border: Border.all(color: e['isMe'] == true ? AppColors.success : AppColors.border),
                ),
                child: Row(children: [
                  SizedBox(
                    width: 38,
                    child: Text(_medal(_n(e['rank'])), style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
                  ),
                  Expanded(
                    child: Text(
                      e['isMe'] == true ? '${e['name'] ?? ''} (أنت)' : '${e['name'] ?? ''}',
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
                  Text('${_n(e['invites'])}', style: const TextStyle(fontWeight: FontWeight.w900)),
                  const SizedBox(width: 4),
                  const Icon(Icons.person_add_alt_1_rounded, size: 16, color: AppColors.textMuted),
                ]),
              ),
          if (visible && myRank > 0 && !meListed) ...[
            const SizedBox(height: 10),
            Text('ترتيبك: $myRank — دعواتك المؤهلة: $myInvites', style: const TextStyle(fontWeight: FontWeight.w800)),
          ],
        ]),
      ),
    );
  }

  static String _medal(int rank) {
    switch (rank) {
      case 1:
        return '🥇';
      case 2:
        return '🥈';
      case 3:
        return '🥉';
      default:
        return '#$rank';
    }
  }
}

/// Standalone leaderboard (from the referrals screen).
class LeaderboardScreen extends StatefulWidget {
  const LeaderboardScreen({super.key});

  @override
  State<LeaderboardScreen> createState() => _LeaderboardScreenState();
}

class _LeaderboardScreenState extends State<LeaderboardScreen> {
  Map<String, dynamic>? board;
  String? error;
  bool loading = true;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final r = await ApiClient.instance.dio.get('/referral-wheel/leaderboard');
      final d = _m(r.data);
      if (mounted) setState(() { board = d['leaderboard'] is Map ? _m(d['leaderboard']) : d; error = null; });
    } catch (e) {
      if (mounted) setState(() => error = userFriendlyApiError(e, fallback: 'تعذر تحميل المتصدرين. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('المتصدرون')),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : board == null
              ? _ErrorView(message: error ?? 'تعذر تحميل المتصدرين. حاول مرة أخرى.', onRetry: () {
                  setState(() => loading = true);
                  load();
                })
              : RefreshIndicator(
                  onRefresh: load,
                  child: ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.all(16),
                    children: [LeaderboardView(board: board!)],
                  ),
                ),
    );
  }
}
