import 'package:flutter/material.dart' hide Text;

import '../i18n/tr_text.dart';
import 'prize_wheel.dart';

int _n(dynamic v) => int.tryParse('${v ?? ''}') ?? 0;
Map<String, dynamic> _m(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};

/// "dd/MM/yyyy" in the phone's time zone, or '' for a missing date.
String formatLocalDate(dynamic iso) {
  final t = DateTime.tryParse('${iso ?? ''}');
  if (t == null) return '';
  final l = t.toLocal();
  String p(int x) => x.toString().padLeft(2, '0');
  return '${p(l.day)}/${p(l.month)}/${l.year}';
}

/// What the user does after the result dialog.
enum WheelResultAction { close, rewards, shop }

/// The words shown for a delivered reward — the SERVER decided and delivered it (the reward row of the spin).
class WheelResultView {
  final String emoji;
  final String title;
  final String headline;
  final String detail;
  final bool won;
  final bool celebrate;
  final WheelResultAction? cta;
  final String ctaLabel;
  const WheelResultView({required this.emoji, required this.title, required this.headline, required this.detail, required this.won, required this.celebrate, this.cta, this.ctaLabel = ''});

  /// [res] is the answer of POST /wheel/spin or /referral-wheel/spin: {prize, reward, points, vip ...}.
  factory WheelResultView.from(Map<String, dynamic> res) {
    final prize = _m(res['prize']);
    final reward = _m(res['reward']);
    final type = '${reward['type'] ?? prize['type'] ?? 'NOTHING'}';
    final status = '${reward['status'] ?? ''}';
    final label = '${reward['label'] ?? prize['label'] ?? ''}'.trim();
    final points = _n(reward['points'] ?? res['points']);
    if (reward.isEmpty || type == 'NOTHING') {
      return const WheelResultView(emoji: '🍀', title: 'هذه المرة لم تربح', headline: 'حظاً أوفر في اللفة القادمة', detail: '', won: false, celebrate: false);
    }
    if (type == 'POINTS' || type == 'BONUS_POINTS') {
      return WheelResultView(emoji: prizeIcon(prize.isEmpty ? {'type': type} : prize), title: 'مبروك!', headline: '+$points نقطة', detail: 'أُضيفت النقاط إلى رصيدك.', won: true, celebrate: true);
    }
    if (type == 'VIP_DAYS' || type == 'VIP_UPGRADE') {
      if (status == 'CONVERTED') {
        return WheelResultView(emoji: '🎁', title: 'تحوّلت جائزتك إلى نقاط', headline: '+$points نقطة', detail: 'لأنك مشترك في VIP حالياً، استُبدلت الجائزة بنقاط حسب إعدادات العرض.', won: true, celebrate: true, cta: WheelResultAction.rewards, ctaLabel: 'جوائزي');
      }
      final until = formatLocalDate(reward['vipUntilAfter']);
      final applied = '${reward['policyApplied'] ?? ''}';
      final how = applied == 'UPGRADE_PLAN'
          ? 'تمت ترقية باقتك.'
          : (applied == 'ADD_TO_END' || applied == 'EXTEND_CURRENT')
              ? 'أُضيفت الأيام إلى اشتراكك الحالي.'
              : 'تم تفعيل اشتراك VIP ومزاياه الآن.';
      final days = _n(reward['vipDays']);
      return WheelResultView(
        emoji: '👑', title: 'مبروك! VIP مفعّل', headline: type == 'VIP_UPGRADE' ? 'ترقية VIP • $days يوم' : 'اشتراك VIP • $days يوم',
        detail: until.isEmpty ? how : '$how ينتهي في $until', won: true, celebrate: true, cta: WheelResultAction.rewards, ctaLabel: 'جوائزي',
      );
    }
    if (type == 'VIP_DISCOUNT') {
      final pct = _n(reward['discountPct']);
      final until = formatLocalDate(reward['expiresAt']);
      return WheelResultView(
        emoji: '🏷️', title: 'ربحت خصماً على VIP', headline: 'خصم $pct%',
        detail: until.isEmpty ? 'استخدمه عند الاشتراك في VIP.' : 'استخدمه عند الاشتراك في VIP قبل $until.', won: true, celebrate: true,
        cta: WheelResultAction.shop, ctaLabel: 'استخدم الخصم',
      );
    }
    // CUSTOM gift: delivered by the team (status PENDING until the admin confirms the delivery)
    final gift = '${reward['giftText'] ?? prize['giftText'] ?? label}'.trim();
    return WheelResultView(
      emoji: prizeIcon(prize.isEmpty ? {'type': 'CUSTOM'} : prize), title: 'ربحت هدية', headline: gift.isEmpty ? label : gift,
      detail: 'سيتواصل معك فريق TIKBOZ لتسليمها. تجدها في «جوائزي».', won: true, celebrate: true, cta: WheelResultAction.rewards, ctaLabel: 'جوائزي',
    );
  }
}

/// The result dialog of both wheels. Returns what the user chose.
Future<WheelResultAction> showWheelResultDialog(BuildContext context, Map<String, dynamic> res, {List<Color> accent = const [Color(0xffffd166), Color(0xffff7a00)]}) async {
  final v = WheelResultView.from(res);
  final out = await showDialog<WheelResultAction>(
    context: context,
    barrierDismissible: true,
    builder: (dialogContext) => Dialog(
      backgroundColor: const Color(0xff111827),
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(22, 26, 22, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TweenAnimationBuilder<double>(
              tween: Tween(begin: .4, end: 1),
              duration: const Duration(milliseconds: 520),
              curve: Curves.elasticOut,
              builder: (_, s, child) => Transform.scale(scale: s, child: child),
              child: Container(
                width: 82,
                height: 82,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: LinearGradient(colors: v.won ? accent : const [Color(0xff64748b), Color(0xff334155)]),
                  boxShadow: [BoxShadow(color: (v.won ? accent.last : Colors.blueGrey).withValues(alpha: .3), blurRadius: 28)],
                ),
                alignment: Alignment.center,
                child: Text(v.emoji, style: const TextStyle(fontSize: 40)),
              ),
            ),
            const SizedBox(height: 16),
            Text(v.title, key: const Key('wheelResultTitle'), textAlign: TextAlign.center, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: Colors.white)),
            const SizedBox(height: 8),
            Text(v.headline, key: const Key('wheelResultHeadline'), textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: v.won ? const Color(0xffffd166) : Colors.white70)),
            if (v.detail.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(v.detail, textAlign: TextAlign.center, style: const TextStyle(fontSize: 14, color: Colors.white70, height: 1.5)),
            ],
            const SizedBox(height: 18),
            if (v.cta != null) ...[
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const Key('wheelResultCta'),
                  onPressed: () => Navigator.pop(dialogContext, v.cta),
                  style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(15))),
                  child: Text(v.ctaLabel, style: const TextStyle(fontWeight: FontWeight.w900)),
                ),
              ),
              const SizedBox(height: 8),
            ],
            SizedBox(
              width: double.infinity,
              child: v.cta == null
                  ? FilledButton(
                      key: const Key('wheelResultContinue'),
                      onPressed: () => Navigator.pop(dialogContext, WheelResultAction.close),
                      style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(15))),
                      child: const Text('متابعة', style: TextStyle(fontWeight: FontWeight.w900)),
                    )
                  : OutlinedButton(
                      key: const Key('wheelResultContinue'),
                      onPressed: () => Navigator.pop(dialogContext, WheelResultAction.close),
                      style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 13), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(15))),
                      child: const Text('متابعة'),
                    ),
            ),
          ],
        ),
      ),
    ),
  );
  return out ?? WheelResultAction.close;
}


/// v1.8: the fair-draw rules published for a wheel (written by the TIKBOZ team, the same for everyone). The odds
/// themselves are never shown in the app: the server keeps them and draws with a secure random generator.
class WheelTermsCard extends StatelessWidget {
  final String terms;
  const WheelTermsCard({super.key, required this.terms});

  @override
  Widget build(BuildContext context) => Card(
    key: const Key('wheelTerms'),
    child: ExpansionTile(
      leading: const Icon(Icons.gavel_rounded),
      title: const Text('قواعد السحب العادل', style: TextStyle(fontWeight: FontWeight.w900)),
      childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
      children: [Text(terms, style: const TextStyle(height: 1.5, fontSize: 13))],
    ),
  );
}
