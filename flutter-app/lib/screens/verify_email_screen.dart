import 'dart:async';

import 'package:flutter/material.dart' hide Text;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/sound_service.dart';

/// Second step of sign-up (and of a login with an unconfirmed e-mail): the
/// 6-digit code e-mailed by "TIKBOZ Security". The account, the session and
/// the welcome bonus are activated only when the server accepts the code.
class VerifyEmailScreen extends ConsumerStatefulWidget {
  final String email;
  final int resendAfterSeconds;

  const VerifyEmailScreen({super.key, required this.email, this.resendAfterSeconds = 60});

  @override
  ConsumerState<VerifyEmailScreen> createState() => _VerifyEmailScreenState();
}

class _VerifyEmailScreenState extends ConsumerState<VerifyEmailScreen> {
  final _code = TextEditingController();
  Timer? _ticker;
  DateTime _resendAt = DateTime.now();
  bool _busy = false;
  bool _sending = false;
  bool _alreadyVerified = false;
  String? _error;
  String? _info;

  @override
  void initState() {
    super.initState();
    _startCooldown(widget.resendAfterSeconds);
    _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted && _waitSeconds >= 0) setState(() {});
    });
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _code.dispose();
    super.dispose();
  }

  void _startCooldown(int seconds) {
    _resendAt = DateTime.now().add(Duration(seconds: seconds < 0 ? 0 : seconds));
  }

  int get _waitSeconds {
    final s = _resendAt.difference(DateTime.now()).inSeconds;
    return s < 0 ? 0 : s;
  }

  Future<void> _verify() async {
    if (_busy) return;
    final code = _code.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(code)) {
      setState(() => _error = 'الرمز يتكون من 6 أرقام.');
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
      _info = null;
    });
    try {
      final bonus = await ref.read(authProvider).verifyEmail(email: widget.email, code: code);
      if (!mounted) return;
      SoundService.instance.playSuccess();
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        backgroundColor: AppColors.success,
        content: Text(bonus > 0
            ? 'تم تأكيد بريدك الإلكتروني وحصلت على $bonus نقطة ترحيبية'
            : 'تم تأكيد بريدك الإلكتروني'),
      ));
      context.go('/home');
    } catch (e) {
      if (!mounted) return;
      final code = apiErrorCode(e);
      SoundService.instance.playError();
      setState(() {
        _alreadyVerified = code == 'ALREADY_VERIFIED';
        _error = userFriendlyApiError(e, fallback: 'تعذر التحقق من الرمز. حاول مرة أخرى.');
        if (code == 'CODE_LOCKED' || code == 'CODE_EXPIRED') _code.clear();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resend() async {
    if (_waitSeconds > 0 || _sending) return;
    setState(() {
      _sending = true;
      _error = null;
      _info = null;
    });
    try {
      final wait = await ref.read(authProvider).resendVerification(widget.email);
      if (!mounted) return;
      setState(() {
        _startCooldown(wait);
        _code.clear();
        _info = 'أرسلنا رمزاً جديداً. الرمز السابق لم يعد صالحاً.';
      });
    } catch (e) {
      if (!mounted) return;
      final retry = int.tryParse('${apiErrorData(e)['retryAfterSeconds'] ?? ''}');
      setState(() {
        if (retry != null) _startCooldown(retry);
        _error = userFriendlyApiError(e, fallback: 'تعذر إرسال الرمز الآن. حاول بعد قليل.');
      });
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.email.trim().isEmpty) {
      return Scaffold(
        appBar: AppBar(title: const Text('تأكيد البريد الإلكتروني')),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              const Text('سجّل الدخول ببريدك وكلمة المرور، وسنرسل لك رمز التأكيد.', textAlign: TextAlign.center),
              const SizedBox(height: 14),
              FilledButton(onPressed: () => context.go('/login'), child: const Text('تسجيل الدخول')),
            ]),
          ),
        ),
      );
    }
    final wait = _waitSeconds;
    final mm = (wait ~/ 60).toString().padLeft(2, '0');
    final ss = (wait % 60).toString().padLeft(2, '0');
    return Scaffold(
      appBar: AppBar(title: const Text('تأكيد البريد الإلكتروني')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 24, 20, 28),
          children: [
            const Icon(Icons.mark_email_unread_rounded, size: 64, color: AppColors.blue),
            const SizedBox(height: 14),
            const Text(
              'أدخل الرمز المرسل إلى بريدك',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            const Text(
              'أرسلنا رمزاً من 6 أرقام إلى:',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppColors.textMuted),
            ),
            const SizedBox(height: 4),
            Text(
              widget.email,
              textAlign: TextAlign.center,
              textDirection: TextDirection.ltr,
              style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
            ),
            const SizedBox(height: 4),
            const Text(
              'المرسل: TIKBOZ Security (security@whsto.com)',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppColors.textMuted, fontSize: 12),
            ),
            const SizedBox(height: 22),
            TextField(
              controller: _code,
              autofocus: true,
              keyboardType: TextInputType.number,
              textAlign: TextAlign.center,
              textDirection: TextDirection.ltr,
              maxLength: 6,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              autofillHints: const [AutofillHints.oneTimeCode],
              style: const TextStyle(fontSize: 28, letterSpacing: 10, fontWeight: FontWeight.w900),
              decoration: const InputDecoration(counterText: '', hintText: '000000'),
              onChanged: (v) {
                if (v.length == 6) _verify();
              },
              onSubmitted: (_) => _verify(),
            ),
            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.red)),
            ],
            if (_info != null) ...[
              const SizedBox(height: 10),
              Text(_info!, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.success)),
            ],
            const SizedBox(height: 16),
            ElevatedButton(
              onPressed: _busy ? null : _verify,
              child: _busy
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Text('تأكيد'),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: wait > 0 || _sending ? null : _resend,
              child: Text(wait > 0 ? 'إعادة إرسال الرمز بعد $mm:$ss' : 'إعادة إرسال الرمز'),
            ),
            if (_alreadyVerified) ...[
              const SizedBox(height: 4),
              OutlinedButton(onPressed: () => context.go('/login'), child: const Text('تسجيل الدخول')),
            ],
            const SizedBox(height: 18),
            const Text(
              'لم يصلك الرمز؟ تحقق من مجلد الرسائل غير المرغوب فيها (Spam). الرمز صالح لمدة محدودة، وكل رمز جديد يلغي السابق.',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.6),
            ),
            const SizedBox(height: 6),
            TextButton(onPressed: () => context.go('/signup'), child: const Text('تغيير البريد الإلكتروني')),
          ],
        ),
      ),
    );
  }
}
