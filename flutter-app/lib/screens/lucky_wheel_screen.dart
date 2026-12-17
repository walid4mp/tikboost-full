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
import '../services/admob_service.dart';
import '../services/api_client.dart';
import '../services/request_id.dart';
import '../services/rewards_repository.dart';
import '../services/sound_service.dart';
import '../widgets/countdown_text.dart';
import '../widgets/prize_wheel.dart';
import '../widgets/odds_sheet.dart';
import '../widgets/wheel_result_dialog.dart';

int _n(dynamic v) => int.tryParse('${v ?? ''}') ?? 0;
Map<String, dynamic> _m(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
List<Map<String, dynamic>> _l(dynamic v) => v is List ? v.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : <Map<String, dynamic>>[];

/// Plays left in the lucky wheel, as the server counts them (plays of the period + participations given by the
/// team; ad extra spins are separate). The SERVER decides which one a spin uses.
int luckyPlaysLeft(Map<String, dynamic> status, Map<String, dynamic> legacyWheel) {
  final plays = status.containsKey('playsRemaining') ? _n(status['playsRemaining']) : _n(legacyWheel['dailyRemaining']);
  return plays + _n(status['creditsAvailable']);
}

/// The lucky wheel. The segments are the prizes THIS user can win now (from the server); the server draws the
/// prize with a secure random generator, delivers it (points, a real VIP subscription, a coupon …) and answers;
/// the wheel only shows that answer.
class LuckyWheelScreen extends ConsumerStatefulWidget {
  const LuckyWheelScreen({super.key});

  @override
  ConsumerState<LuckyWheelScreen> createState() => _LuckyWheelScreenState();
}

class _LuckyWheelScreenState extends ConsumerState<LuckyWheelScreen> {
  final GlobalKey<PrizeWheelState> _wheel = GlobalKey<PrizeWheelState>();
  late final ConfettiController _confetti = ConfettiController(duration: const Duration(seconds: 3));
  List<Map<String, dynamic>> prizes = const [];
  /// v1.8: the published fair-draw rules (no odds are ever sent to the app)
  String terms = '';
  Map<String, dynamic> rewards = const {};
  Map<String, dynamic> status = const {};
  bool loading = true;
  String? loadError;
  bool spinning = false;
  bool watchingExtraAd = false;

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
      final r = await ApiClient.instance.dio.get('/wheel/prizes');
      final d = _m(r.data);
      if (!mounted) return;
      setState(() {
        prizes = _l(d['prizes']);
        rewards = _m(d['rewards']);
        status = _m(d['status']);
        terms = '${d['terms'] ?? ''}'.trim();
        loadError = null;
      });
    } catch (e) {
      if (mounted) setState(() => loadError = userFriendlyApiError(e, fallback: 'تعذر تحميل عجلة الحظ. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  void _message(String text, {bool error = true}) {
    if (!mounted) return;
    if (error) SoundService.instance.playError();
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(backgroundColor: error ? AppColors.red : AppColors.success, content: Text(text)));
  }

  Future<void> _watchExtraSpinAd() async {
    if (spinning || watchingExtraAd) return;
    final wheel = _m(rewards['wheel']);
    if (_n(wheel['extraEarnedRemaining']) <= 0) {
      _message('لقد وصلت إلى الحد الأقصى لللفات الإضافية اليوم.');
      return;
    }
    if (!AdMobService.instance.rewardedEnabled) {
      _message('الإعلانات بالمكافأة غير مفعّلة حالياً.');
      return;
    }
    setState(() => watchingExtraAd = true);
    try {
      final session = await RewardsRepository.instance.startExtraSpinAd();
      final rewarded = await AdMobService.instance.showRewardedAd();
      if (!rewarded) {
        _message('لم يكتمل الإعلان، لذلك لم تتم إضافة اللفة.');
        return;
      }
      await RewardsRepository.instance.claimExtraSpinAd('${session['sessionId']}');
      await load();
      SoundService.instance.playCoin();
      _message('تمت إضافة لفة إضافية 🎁', error: false);
    } catch (e) {
      _message(userFriendlyApiError(e, fallback: 'تعذر الحصول على اللفة الإضافية'));
    } finally {
      if (mounted) setState(() => watchingExtraAd = false);
    }
  }

  Future<void> spin({bool useExtraSpin = false}) async {
    if (spinning || prizes.isEmpty) return;
    setState(() => spinning = true);
    SoundService.instance.playSpinStart();
    _wheel.currentState?.startFree();

    // One id per tap: if the answer is lost (timeout, network drop) the retry sends the SAME id and the server
    // replays the first result — a prize is never delivered twice.
    final requestId = newRequestId();
    Map<String, dynamic>? res;
    Object? failure;
    for (var attempt = 0; attempt < 2 && res == null; attempt++) {
      try {
        final r = await ApiClient.instance.dio.post('/wheel/spin',
            data: {'useExtraSpin': useExtraSpin, 'requestId': requestId}, options: Options(receiveTimeout: const Duration(seconds: 45)));
        res = _m(r.data);
      } catch (e) {
        failure = e;
        if (!isNoResponseError(e)) break; // the server answered: never retry
      }
    }
    if (res == null) {
      await _wheel.currentState?.coastToStop();
      if (mounted) setState(() => spinning = false);
      _message(userFriendlyApiError(failure ?? Exception('spin'), fallback: 'فشل الدوران'));
      unawaited(load()); // refresh plays left / wheel state after a refusal
      return;
    }
    final out = res;
    try {
      final prize = _m(out['prize']);
      var index = prizes.indexWhere((p) => '${p['id']}' == '${prize['id']}');
      if (mounted) {
        setState(() {
          if (out['rewards'] is Map) rewards = _m(out['rewards']);
          if (out['status'] is Map) status = _m(out['status']);
        });
      }
      if (index < 0) {
        // the wheel changed since it was loaded (a prize ran out, a new offer…): show the server's result honestly
        await _wheel.currentState?.coastToStop();
        await load();
        index = prizes.indexWhere((p) => '${p['id']}' == '${prize['id']}');
        if (index >= 0) await _wheel.currentState?.landOn(index);
      } else {
        await _wheel.currentState?.landOn(index);
      }
      final view = WheelResultView.from(out);
      if (view.won) {
        SoundService.instance.playSuccess();
        if (out['confetti'] == true) _confetti.play();
      } else {
        SoundService.instance.playWheelNoWin();
      }
      unawaited(ref.read(authProvider).refreshCurrentUser().catchError((_) {}));
      if (!mounted) return;
      final action = await showWheelResultDialog(context, out);
      if (!mounted) return;
      if (action == WheelResultAction.rewards) context.push('/my-rewards');
      if (action == WheelResultAction.shop) context.push('/shop');
    } catch (_) {
      _message('فشل الدوران');
    } finally {
      if (mounted) setState(() => spinning = false);
    }
  }

  /// Why the wheel cannot be played right now (from the server's status).
  Widget _stateBanner(String state, int playsLeft) {
    String? text;
    DateTime? until;
    final starts = DateTime.tryParse('${status['startsAt'] ?? ''}');
    final next = DateTime.tryParse('${status['nextAvailableAt'] ?? ''}');
    if (state == 'DISABLED') {
      text = 'عجلة الحظ متوقفة حالياً.';
    } else if (state == 'ENDED') {
      text = 'انتهت فعالية العجلة.';
    } else if (state == 'NOT_STARTED') {
      text = 'لم تبدأ فعالية العجلة بعد.';
      until = starts?.toLocal();
    } else if (playsLeft == 0) {
      text = 'استخدمت لفّاتك لهذه الفترة.';
      until = next?.toLocal();
    }
    if (text == null) return const SizedBox.shrink();
    return Container(
      key: const Key('luckyStateBanner'),
      margin: const EdgeInsets.only(top: 14),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.warning.withValues(alpha: .1),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.warning.withValues(alpha: .45)),
      ),
      child: Column(children: [
        Text(text, textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w800)),
        if (until != null && until.isAfter(DateTime.now())) ...[
          const SizedBox(height: 4),
          CountdownText(target: until, prefix: 'المتاح التالي بعد', onDone: load, textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w900)),
        ],
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final wheel = _m(rewards['wheel']);
    final extraAvailable = status.containsKey('extraSpinsAvailable') ? _n(status['extraSpinsAvailable']) : _n(wheel['extraAvailableToUse']);
    final plays = status.containsKey('playsRemaining') ? _n(status['playsRemaining']) : _n(wheel['dailyRemaining']);
    final credits = _n(status['creditsAvailable']);
    final playsLeft = luckyPlaysLeft(status, wheel);
    final wheelState = '${status['state'] ?? 'OPEN'}';
    final open = wheelState == 'OPEN';

    return Scaffold(
      appBar: AppBar(
        title: const Text('عجلة الحظ'),
        actions: [
          IconButton(
            key: const Key('wheelSoundToggle'),
            tooltip: tr(SoundService.instance.enabled ? 'كتم الصوت' : 'تشغيل الصوت'),
            onPressed: () async { await SoundService.instance.setEnabled(!SoundService.instance.enabled); if (mounted) setState(() {}); },
            icon: Icon(SoundService.instance.enabled ? Icons.volume_up_rounded : Icons.volume_off_rounded),
          ),
          IconButton(
            key: const Key('openMyRewards'),
            tooltip: tr('جوائزي'),
            onPressed: () => context.push('/my-rewards'),
            icon: const Icon(Icons.card_giftcard_rounded),
          ),
        ],
      ),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : Stack(fit: StackFit.expand, children: [
              RefreshIndicator(
                onRefresh: load,
                child: LayoutBuilder(builder: (context, box) {
                  final size = min(box.maxWidth - 64, 340.0).clamp(220.0, 340.0).toDouble();
                  // Not a lazy ListView: a lazy list throws the wheel away once it is scrolled ~250 px out of
                  // sight, and a wheel thrown away while it turns never lands on the server's prize.
                  return SingleChildScrollView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      Container(
                        padding: const EdgeInsets.fromLTRB(14, 18, 14, 16),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(28),
                          gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xff172554), Color(0xff111827), Color(0xff2e1065)]),
                          border: Border.all(color: Colors.white.withValues(alpha: .09)),
                          boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: .28), blurRadius: 30, offset: const Offset(0, 14))],
                        ),
                        child: Column(children: [
                          const Text('جرّب حظك', style: TextStyle(fontSize: 23, fontWeight: FontWeight.w900)),
                          const SizedBox(height: 4),
                          const Text('جوائز متنوعة • نتيجة واحدة في كل لفة', style: TextStyle(color: Colors.white60, fontSize: 12)),
                          const SizedBox(height: 14),
                          if (loadError != null && prizes.isEmpty)
                            _Problem(key: const Key('luckyLoadError'), text: loadError!, onRetry: () { setState(() => loading = true); load(); })
                          else if (prizes.isEmpty)
                            _Problem(key: const Key('luckyNoPrizes'), text: open ? 'لا توجد جوائز متاحة في العجلة حالياً.' : 'عجلة الحظ غير متاحة الآن.', onRetry: () { setState(() => loading = true); load(); })
                          else
                            Center(child: PrizeWheel(key: _wheel, segments: prizes, size: size, spinning: spinning)),
                          const SizedBox(height: 14),
                          Wrap(alignment: WrapAlignment.center, spacing: 8, runSpacing: 8, children: [
                            _Counter(key: const Key('luckyPlaysLeft'), label: 'محاولات متبقية', value: '$playsLeft', icon: Icons.local_fire_department_rounded),
                            if (credits > 0) _Counter(label: 'منها مشاركات', value: '$credits', icon: Icons.confirmation_number_rounded),
                            _Counter(label: 'إضافية', value: '$extraAvailable', icon: Icons.auto_awesome_rounded),
                          ]),
                          if (plays == 0 && credits > 0) ...[
                            const SizedBox(height: 8),
                            const Text('انتهت لفات الفترة؛ اللفة التالية تستخدم مشاركة من رصيدك.', textAlign: TextAlign.center, style: TextStyle(color: Colors.white60, fontSize: 12)),
                          ],
                        ]),
                      ),
                      _stateBanner(wheelState, playsLeft),
                      const SizedBox(height: 14),
                      SizedBox(
                        height: 56,
                        child: FilledButton.icon(
                          key: const Key('luckySpinButton'),
                          onPressed: spinning || !open || playsLeft == 0 || prizes.isEmpty ? null : () async { SoundService.instance.playTap(); await spin(); },
                          icon: spinning
                              ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                              : const Icon(Icons.casino_rounded),
                          label: Text(spinning ? 'جاري الدوران...' : 'لف الآن', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
                          style: FilledButton.styleFrom(shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17))),
                        ),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: spinning || !open || extraAvailable == 0 || prizes.isEmpty ? null : () async { SoundService.instance.playTap(); await spin(useExtraSpin: true); },
                        icon: const Icon(Icons.auto_awesome, color: AppColors.blue),
                        label: const Text('استخدم لفة إضافية', style: TextStyle(color: AppColors.blue, fontWeight: FontWeight.w800)),
                        style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 15), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: spinning || watchingExtraAd || !open ? null : _watchExtraSpinAd,
                        icon: watchingExtraAd ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.ondemand_video_rounded),
                        label: Text(watchingExtraAd ? 'جاري تجهيز الإعلان...' : 'شاهد إعلان واحصل على لفة إضافية'),
                        style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 15), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))),
                      ),
                      if (prizes.isNotEmpty) ...[
                        const SizedBox(height: 16),
                        _PrizeList(prizes: prizes),
                      ],
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(color: Colors.white.withValues(alpha: .025), borderRadius: BorderRadius.circular(18), border: Border.all(color: Colors.white.withValues(alpha: .06))),
                        child: const Row(children: [
                          Icon(Icons.verified_user_rounded, color: AppColors.blue),
                          SizedBox(width: 10),
                          Expanded(child: Text('الخادم وحده يختار النتيجة ويسلّم الجائزة؛ العجلة تعرض ما قرّره فقط. جوائز VIP تفعّل اشتراكاً حقيقياً بمزاياه.', style: TextStyle(color: Colors.white70, height: 1.4))),
                        ]),
                      ),
                      const SizedBox(height: 12),
                      const OddsButton(source: 'LUCKY'),
                      if (terms.isNotEmpty) ...[const SizedBox(height: 12), WheelTermsCard(terms: terms)],
                    ]),
                  );
                }),
              ),
              Align(
                alignment: Alignment.topCenter,
                child: ConfettiWidget(
                  confettiController: _confetti,
                  blastDirectionality: BlastDirectionality.explosive,
                  shouldLoop: false,
                  numberOfParticles: 28,
                  gravity: .25,
                  colors: const [Color(0xffffd166), Color(0xffff3b5c), Color(0xff2d7bff), Color(0xff22c55e), Colors.white],
                ),
              ),
            ]),
    );
  }
}

/// What is on the wheel (labels and values; the chances are not shown on the lucky wheel).
class _PrizeList extends StatelessWidget {
  final List<Map<String, dynamic>> prizes;
  const _PrizeList({required this.prizes});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: AppColors.card, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Text('جوائز العجلة', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
        const SizedBox(height: 6),
        for (final p in prizes)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: Row(children: [
              Text(prizeIcon(p), style: const TextStyle(fontSize: 20)),
              const SizedBox(width: 10),
              Expanded(child: Text('${p['label'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700))),
              if (p['isOffer'] == true) ...[
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: AppColors.warning.withValues(alpha: .15), borderRadius: BorderRadius.circular(99)),
                  child: const Text('عرض VIP', style: TextStyle(color: AppColors.warning, fontSize: 11, fontWeight: FontWeight.w800)),
                ),
              ],
            ]),
          ),
      ]),
    );
  }
}

class _Problem extends StatelessWidget {
  final String text;
  final VoidCallback onRetry;
  const _Problem({super.key, required this.text, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 30),
      child: Column(children: [
        const Icon(Icons.cloud_off_rounded, size: 44, color: Colors.white54),
        const SizedBox(height: 10),
        Text(text, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
        const SizedBox(height: 10),
        OutlinedButton(onPressed: onRetry, child: const Text('إعادة المحاولة')),
      ]),
    );
  }
}

class _Counter extends StatelessWidget {
  final String label;
  final String value;
  final IconData icon;
  const _Counter({super.key, required this.label, required this.value, required this.icon});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: BoxDecoration(color: Colors.black.withValues(alpha: .18), borderRadius: BorderRadius.circular(15)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 18, color: const Color(0xffffd166)),
        const SizedBox(width: 7),
        // wraps instead of overflowing with large system fonts
        Flexible(child: Text('$value ${tr(label)}', style: const TextStyle(fontWeight: FontWeight.w800))),
      ]),
    );
  }
}
