import 'dart:async';
import 'dart:math';

import 'package:confetti/confetti.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart' hide Text;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/request_id.dart';
import '../services/sound_service.dart';
import '../widgets/countdown_text.dart';
import '../widgets/prize_wheel.dart';
import '../widgets/odds_sheet.dart';
import '../widgets/wheel_result_dialog.dart';

int _n(dynamic v) => int.tryParse('${v ?? ''}') ?? 0;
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

/// What the referral wheel screen shows, computed from the server's answer (GET /referral-wheel).
/// Pure, so the rules of what is enabled and what is explained are unit-tested.
class ReferralWheelView {
  final bool enabled;
  final String state;
  final bool isOpen;
  final int qualified;
  final int pending;
  final int spinsAvailable;
  final int have;
  final int needed;
  final int missing;
  final int nextSpins;
  final bool exhausted;
  final bool roundLimitReached;
  final bool hasPrizes;
  const ReferralWheelView({required this.enabled, required this.state, required this.isOpen, required this.qualified, required this.pending, required this.spinsAvailable, required this.have, required this.needed, required this.missing, required this.nextSpins, required this.exhausted, required this.roundLimitReached, required this.hasPrizes});

  factory ReferralWheelView.from(Map<String, dynamic> d) {
    final s = _m(d['schedule']);
    final me = _m(d['me']);
    final refs = _m(me['referrals']);
    final next = _m(refs['nextLevel']);
    final enabled = d['enabled'] != false;
    // apps before 1.7 got only the legacy fields: keep them working
    final legacyRequired = _n(me['requiredInvites']);
    final legacyAvailable = _n(me['availableInvites']);
    final hasV17 = refs.isNotEmpty;
    return ReferralWheelView(
      enabled: enabled,
      state: enabled ? '${s['state'] ?? 'CLOSED'}' : 'DISABLED',
      isOpen: enabled && s['isOpen'] == true,
      qualified: hasV17 ? _n(refs['qualified']) : _n(me['qualifiedInvites'] ?? me['totalInvites']),
      pending: hasV17 ? _n(refs['pending']) : _n(me['pendingInvites']),
      spinsAvailable: me.containsKey('spinsAvailable') ? _n(me['spinsAvailable']) : (me['canSpin'] == true ? 1 : 0),
      have: hasV17 ? _n(next['have'] ?? refs['availableTowardNext']) : legacyAvailable,
      needed: hasV17 ? _n(next['needed']) : legacyRequired,
      missing: hasV17 ? _n(next['missing']) : max(0, legacyRequired - legacyAvailable),
      nextSpins: hasV17 ? _n(next['spins']) : 1,
      exhausted: hasV17 && (refs['exhausted'] == true || next.isEmpty),
      roundLimitReached: me['roundLimitReached'] == true,
      hasPrizes: _l(d['prizes']).isNotEmpty,
    );
  }

  bool get canSpin => enabled && isOpen && hasPrizes && spinsAvailable > 0 && !roundLimitReached;

  /// Why the spin button is disabled (null when it is enabled).
  String? get blockedReason {
    if (!enabled) return 'عجلة الإحالات متوقفة حالياً. تابع دعوة أصدقائك: إحالاتك محفوظة.';
    if (state == 'ENDED') return 'انتهت فعالية عجلة الإحالات.';
    if (state == 'NOT_STARTED') return 'لم تبدأ عجلة الإحالات بعد.';
    if (!isOpen) return 'العجلة مغلقة الآن. تُفتح في الموعد القادم.';
    if (!hasPrizes) return 'لا توجد جوائز متاحة في عجلة الإحالات حالياً.';
    if (roundLimitReached) return 'وصلت إلى الحد الأقصى من اللفات في هذه الجولة.';
    if (spinsAvailable <= 0) {
      if (exhausted) return 'استخدمت كل مشاركاتك، واكتملت مستويات الإحالة الحالية.';
      return 'تحتاج $missing إحالة مؤهلة أخرى للحصول على مشاركة.';
    }
    return null;
  }

  double get progress => needed <= 0 ? 1 : (have / needed).clamp(0.0, 1.0).toDouble();
}

/// The referral wheel: real qualified referrals become participations (levels set by the admin); each spin uses
/// one participation and the SERVER picks and delivers the prize. The referral history is never reduced.
class ReferralWheelScreen extends ConsumerStatefulWidget {
  const ReferralWheelScreen({super.key});

  @override
  ConsumerState<ReferralWheelScreen> createState() => _ReferralWheelScreenState();
}

class _ReferralWheelScreenState extends ConsumerState<ReferralWheelScreen> {
  final GlobalKey<PrizeWheelState> _wheel = GlobalKey<PrizeWheelState>();
  late final ConfettiController _confetti = ConfettiController(duration: const Duration(seconds: 3));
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

  @override
  void dispose() {
    _confetti.dispose();
    super.dispose();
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
      if (mounted) setState(() => error = userFriendlyApiError(e, fallback: 'تعذر تحميل عجلة الإحالات. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  void _snack(String text) {
    if (!mounted) return;
    SoundService.instance.playError();
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(backgroundColor: AppColors.red, content: Text(text)));
  }

  Future<void> _spin(List<Map<String, dynamic>> prizes) async {
    if (spinning) return;
    setState(() => spinning = true);
    SoundService.instance.playSpinStart();
    _wheel.currentState?.startFree();
    final requestId = newRequestId(); // one id per tap, reused by the retry
    Map<String, dynamic>? res;
    Object? failure;
    for (var attempt = 0; attempt < 2 && res == null; attempt++) {
      try {
        final r = await ApiClient.instance.dio.post('/referral-wheel/spin', data: {'requestId': requestId}, options: Options(receiveTimeout: const Duration(seconds: 45)));
        res = _m(r.data);
      } catch (e) {
        failure = e;
        if (!isNoResponseError(e)) break; // the server answered: never retry
      }
    }
    if (res == null) {
      await _wheel.currentState?.coastToStop();
      if (mounted) setState(() => spinning = false);
      _snack(userFriendlyApiError(failure ?? Exception('spin'), fallback: 'تعذرت المشاركة الآن. حاول مرة أخرى.'));
      await load();
      return;
    }
    final out = res;
    try {
      final prize = _m(out['prize']);
      final index = prizes.indexWhere((p) => '${p['id']}' == '${prize['id']}');
      if (index >= 0) {
        await _wheel.currentState?.landOn(index);
      } else {
        await _wheel.currentState?.coastToStop(); // the wheel changed meanwhile: the result below is still the server's
      }
      final view = WheelResultView.from(out);
      if (view.won) {
        SoundService.instance.playSuccess();
        _confetti.play();
      } else {
        SoundService.instance.playWheelNoWin();
      }
      unawaited(ref.read(authProvider).refreshCurrentUser().catchError((_) {}));
      if (!mounted) return;
      final action = await showWheelResultDialog(context, out, accent: const [Color(0xff34d399), Color(0xff0ea5e9)]);
      if (!mounted) return;
      if (action == WheelResultAction.rewards) context.push('/my-rewards');
      if (action == WheelResultAction.shop) context.push('/shop');
    } catch (_) {
      _snack('تعذرت المشاركة الآن. حاول مرة أخرى.');
    } finally {
      if (mounted) setState(() => spinning = false);
      await load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    final title = '${_m(d?['config'])['title'] ?? ''}'.trim();
    return Scaffold(
      appBar: AppBar(
        title: Text(title.isEmpty ? 'عجلة الإحالات' : title),
        actions: [
          IconButton(
            tooltip: tr(SoundService.instance.enabled ? 'كتم الصوت' : 'تشغيل الصوت'),
            onPressed: () async { await SoundService.instance.setEnabled(!SoundService.instance.enabled); if (mounted) setState(() {}); },
            icon: Icon(SoundService.instance.enabled ? Icons.volume_up_rounded : Icons.volume_off_rounded),
          ),
          IconButton(tooltip: tr('جوائزي'), onPressed: () => context.push('/my-rewards'), icon: const Icon(Icons.card_giftcard_rounded)),
        ],
      ),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : d == null
              ? _ErrorView(key: const Key('referralLoadError'), message: error ?? 'تعذر تحميل عجلة الإحالات. حاول مرة أخرى.', onRetry: () {
                  setState(() => loading = true);
                  load();
                })
              : Stack(fit: StackFit.expand, children: [
                  RefreshIndicator(onRefresh: load, child: _content(d)),
                  Align(
                    alignment: Alignment.topCenter,
                    child: ConfettiWidget(confettiController: _confetti, blastDirectionality: BlastDirectionality.explosive, shouldLoop: false, numberOfParticles: 26, gravity: .25,
                        colors: const [Color(0xff34d399), Color(0xff0ea5e9), Color(0xffffd166), Colors.white]),
                  ),
                ]),
    );
  }

  Widget _content(Map<String, dynamic> d) {
    final v = ReferralWheelView.from(d);
    final cfg = _m(d['config']);
    final s = _m(d['schedule']);
    final me = _m(d['me']);
    final part = _m(d['participation']);
    final prizes = _l(d['prizes']);
    final wins = _l(me['wins']);
    final description = '${cfg['description'] ?? ''}'.trim();
    final label = '${s['label'] ?? ''}'.trim();
    final blocked = v.blockedReason;

    return LayoutBuilder(builder: (context, box) {
      final size = min(box.maxWidth - 76, 330.0).clamp(200.0, 330.0).toDouble(); // list 32 + card 36 of padding
      // Not a lazy ListView: a lazy list throws the wheel away once it is scrolled ~250 px out of sight,
      // and a wheel thrown away while it turns never lands on the server's prize.
      return SingleChildScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          // ---- state + schedule
          Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xff064e3b), Color(0xff0f172a), Color(0xff0c4a6e)]),
              borderRadius: BorderRadius.circular(26),
              border: Border.all(color: const Color(0xff34d399).withValues(alpha: .25)),
            ),
            child: Column(children: [
              Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                const Icon(Icons.groups_rounded, color: Color(0xff6ee7b7)),
                const SizedBox(width: 8),
                Flexible(child: Container(
                  key: const Key('referralState'),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                  decoration: BoxDecoration(color: Colors.black.withValues(alpha: .25), borderRadius: BorderRadius.circular(99)),
                  child: Text(_stateText[v.state] ?? v.state, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800)),
                )),
              ]),
              if (label.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(label, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
              ],
              if (v.isOpen && _closeAt != null) ...[
                const SizedBox(height: 6),
                CountdownText(target: _closeAt!, prefix: 'تُغلق بعد', onDone: load, style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w900)),
              ] else if (!v.isOpen && _openAt != null && v.state != 'ENDED' && v.state != 'DISABLED') ...[
                const SizedBox(height: 6),
                CountdownText(target: _openAt!, prefix: 'الفتح القادم بعد', onDone: load, style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w900)),
              ],
              if (description.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(description, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70, height: 1.5)),
              ],
              const SizedBox(height: 14),
              if (prizes.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 24),
                  child: Text(v.enabled ? 'لا توجد جوائز متاحة في عجلة الإحالات حالياً.' : 'عجلة الإحالات متوقفة حالياً.', key: const Key('referralNoWheel'), textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
                )
              else
                Center(child: PrizeWheel(
                  key: _wheel, segments: prizes, size: size, spinning: spinning,
                  rimColors: const [Color(0xff34d399), Color(0xffffffff), Color(0xff38bdf8), Color(0xff34d399)], hubColor: const Color(0xff34d399),
                )),
            ]),
          ),
          const SizedBox(height: 14),
          // ---- my referrals and participations
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Text('إحالاتك ومشاركاتك', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
                const SizedBox(height: 10),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  _Stat(key: const Key('statQualified'), label: 'إحالات مؤهلة', value: v.qualified),
                  _Stat(key: const Key('statSpins'), label: 'مشاركات متاحة', value: v.spinsAvailable, highlight: true),
                  _Stat(label: 'بانتظار التأكيد', value: v.pending),
                  _Stat(label: 'عدد لفّاتك', value: _n(me['spinsCount'])),
                ]),
                const SizedBox(height: 12),
                if (!v.exhausted) ...[
                  ClipRRect(
                    borderRadius: BorderRadius.circular(99),
                    child: LinearProgressIndicator(value: v.progress, minHeight: 10, backgroundColor: AppColors.border, color: AppColors.success),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    v.missing > 0 ? 'تحتاج ${v.missing} إحالة مؤهلة أخرى للحصول على ${v.nextSpins} مشاركة' : 'المستوى التالي مكتمل: ${v.nextSpins} مشاركة',
                    key: const Key('referralNextLevel'),
                    style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5),
                  ),
                ] else
                  const Text('اكتملت مستويات الإحالة الحالية.', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
              ]),
            ),
          ),
          const SizedBox(height: 12),
          // ---- spin
          SizedBox(
            height: 56,
            child: FilledButton.icon(
              key: const Key('referralSpinButton'),
              onPressed: spinning || !v.canSpin ? null : () => _spin(prizes),
              icon: spinning
                  ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Icon(Icons.casino_rounded),
              label: Text(spinning ? 'جاري الدوران...' : 'لف عجلة الإحالات', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
              style: FilledButton.styleFrom(backgroundColor: const Color(0xff10b981), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17))),
            ),
          ),
          if (blocked != null) ...[
            const SizedBox(height: 6),
            Text(blocked, key: const Key('referralBlocked'), textAlign: TextAlign.center, style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
          ],
          const SizedBox(height: 16),
          // ---- how participations are earned (admin rules)
          _LevelsCard(part: part),
          // ---- prizes (v1.10: the odds are in the «الاحتمالات» sheet below)
          if (prizes.isNotEmpty) ...[
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  const Text('الجوائز الممكنة', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
                  const SizedBox(height: 6),
                  for (final p in prizes)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 5),
                      child: Row(children: [
                        Text(prizeIcon(p), style: const TextStyle(fontSize: 20)),
                        const SizedBox(width: 10),
                        Expanded(child: Text('${p['label'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700))),
                      ]),
                    ),
                ]),
              ),
            ),
          ],
          // ---- v1.10: the published odds (computed on the server from the prizes it draws from)
          const SizedBox(height: 12),
          const OddsButton(source: 'REFERRAL'),
          // ---- the published fair-draw rules (written by the team)
          if ('${cfg['terms'] ?? ''}'.trim().isNotEmpty) ...[
            const SizedBox(height: 12),
            WheelTermsCard(terms: '${cfg['terms']}'),
          ],
          // ---- my prizes from this wheel
          if (wins.isNotEmpty) ...[
            const SizedBox(height: 12),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Row(children: [
                    const Expanded(child: Text('جوائزك السابقة', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16))),
                    TextButton(onPressed: () => context.push('/my-rewards'), child: const Text('جوائزي')),
                  ]),
                  for (final w in wins.take(10))
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: Text(prizeIcon({'type': '${w['type'] ?? 'POINTS'}'}), style: const TextStyle(fontSize: 20)),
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
            'تُحتسب الإحالة عندما يسجّل صديقك ويؤكد بريده الإلكتروني ويستوفي شروط المسابقة. الإحالات المكررة أو الذاتية لا تُحتسب.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.6),
          ),
          const SizedBox(height: 16),
          LeaderboardView(board: _m(d['leaderboard'])),
        ]),
      );
    });
  }
}

/// The admin's participation rules, in words.
class _LevelsCard extends StatelessWidget {
  final Map<String, dynamic> part;
  const _LevelsCard({required this.part});

  @override
  Widget build(BuildContext context) {
    final levels = _l(part['levels']);
    if (levels.isEmpty) return const SizedBox.shrink();
    final from = formatLocalDateTime(part['countFrom']);
    return Card(
      key: const Key('referralLevels'),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('كيف تحصل على مشاركات', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
          const SizedBox(height: 8),
          for (final l in levels)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(children: [
                const Icon(Icons.check_circle_rounded, size: 18, color: AppColors.success),
                const SizedBox(width: 8),
                Expanded(child: Text('عند ${_n(l['referrals'])} إحالة مؤهلة: ${_n(l['spins'])} مشاركة')),
              ]),
            ),
          const SizedBox(height: 6),
          Text(part['repeat'] == false ? 'تُمنح المستويات مرة واحدة.' : 'بعد آخر مستوى تبدأ دورة جديدة بالمستويات نفسها.', style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
          if (part['newReferralsOnly'] == true && from.isNotEmpty)
            Text('تُحتسب الإحالات الجديدة فقط ابتداءً من $from', style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
          if (part['keepUnusedSpins'] == false)
            Text('المشاركة غير المستخدمة تنتهي بعد ${_n(part['unusedSpinsValidDays'])} يوم أو بنهاية الجولة.', style: const TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
        ]),
      ),
    );
  }
}

String _rankPrizeText(Map<String, dynamic> p) {
  final label = '${p['label'] ?? ''}'.trim();
  final who = label.isEmpty ? '#${_n(p['rank'])}' : label;
  return '$who • ${_n(p['points'])} نقطة';
}

class _Stat extends StatelessWidget {
  final String label;
  final int value;
  final bool highlight;
  const _Stat({super.key, required this.label, required this.value, this.highlight = false});

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(minWidth: 120),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(borderRadius: BorderRadius.circular(12), border: Border.all(color: highlight ? AppColors.success : AppColors.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Text('$value', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: highlight ? AppColors.success : null)),
        Text(label, style: const TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
      ]),
    );
  }
}

class _ErrorView extends StatelessWidget {
  final String message;
  final VoidCallback onRetry;
  const _ErrorView({super.key, required this.message, required this.onRetry});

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
            Text('${from.isEmpty ? '…' : from} → ${to.isEmpty ? '…' : to}', textDirection: TextDirection.ltr, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
          if (prizes.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final p in prizes) Chip(visualDensity: VisualDensity.compact, label: Text(_rankPrizeText(p))),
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
                  SizedBox(width: 38, child: Text(_medal(_n(e['rank'])), style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 16))),
                  Expanded(child: Text(e['isMe'] == true ? '${e['name'] ?? ''} (أنت)' : '${e['name'] ?? ''}', overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700))),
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
                  child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.all(16), children: [LeaderboardView(board: board!)]),
                ),
    );
  }
}
