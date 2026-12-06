import 'package:flutter/material.dart' hide Text;
import '../i18n/tr_text.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../config/app_theme.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import 'package:go_router/go_router.dart';
import '../services/sound_service.dart';

class SignupScreen extends ConsumerStatefulWidget {
  const SignupScreen({super.key});
  @override
  ConsumerState<SignupScreen> createState() => _SignupScreenState();
}

class _SignupScreenState extends ConsumerState<SignupScreen> {
  final name = TextEditingController();
  final email = TextEditingController();
  final password = TextEditingController();
  final referral = TextEditingController();
  bool busy = false;
  bool hidePassword = true;
  String? error;

  Future<void> submit() async {
    final mail = email.text.trim();
    if (name.text.trim().isEmpty || mail.isEmpty || password.text.isEmpty) {
      setState(() => error = 'أكمل الاسم والبريد الإلكتروني وكلمة المرور.');
      return;
    }
    if (password.text.length < 8 || password.text.length > 64) {
      setState(() => error = 'كلمة المرور يجب أن تكون 8-64 حرفاً.');
      return;
    }
    setState(() { busy = true; error = null; });
    try {
      final pending = await ref.read(authProvider).signup(
        email: mail, password: password.text, name: name.text.trim(),
        referralCode: referral.text.trim().isEmpty ? null : referral.text.trim(),
      );
      if (!mounted) return;
      if (pending != null) {
        // the account exists but is inactive until the e-mailed code is entered
        context.go(Uri(path: '/verify-email', queryParameters: {
          'email': pending.email,
          'wait': '${pending.resendAfterSeconds}',
        }).toString());
        return;
      }
      context.go('/home');
    } catch (e) {
      setState(() => error = userFriendlyApiError(e, fallback: 'تعذر إنشاء الحساب الآن. حاول مرة أخرى.'));
    } finally { if (mounted) setState(() => busy = false); }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('إنشاء حساب')),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('انضم إلى TIKBOZ اليوم 🎉',
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
              const SizedBox(height: 6),
              const Text('تحصل على 5000 نقطة ترحيبية بعد تأكيد بريدك الإلكتروني.',
                style: TextStyle(color: AppColors.textMuted)),
              const SizedBox(height: 18),
              TextField(controller: name,
                decoration: InputDecoration(prefixIcon: Icon(Icons.person_outline),
                  hintText: tr('الاسم الكامل'))),
              const SizedBox(height: 12),
              TextField(controller: email, keyboardType: TextInputType.emailAddress,
                decoration: InputDecoration(prefixIcon: Icon(Icons.email_outlined),
                  hintText: tr('البريد الإلكتروني'))),
              const SizedBox(height: 12),
              TextField(controller: password, obscureText: hidePassword,
                decoration: InputDecoration(prefixIcon: const Icon(Icons.lock_outline),
                  hintText: tr('كلمة المرور'), suffixIcon: IconButton(onPressed: () { SoundService.instance.playTap(); setState(() => hidePassword = !hidePassword); }, icon: Icon(hidePassword ? Icons.visibility_rounded : Icons.visibility_off_rounded)))),
              const SizedBox(height: 12),
              TextField(controller: referral,
                decoration: InputDecoration(prefixIcon: Icon(Icons.card_giftcard),
                  hintText: tr('كود الدعوة (اختياري)'))),
              const SizedBox(height: 18),
              if (error != null) Text(error!, style: const TextStyle(color: AppColors.red)),
              const SizedBox(height: 8),
              ElevatedButton(onPressed: busy ? null : () async { await SoundService.instance.playTap(); await submit(); },
                child: busy ? const SizedBox(width: 18, height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                            : const Text('إنشاء الحساب')),
              const SizedBox(height: 16),
              Center(
                child: TextButton(
                  onPressed: () { SoundService.instance.playTap(); context.go('/login'); },
                  child: const Text('لديك حساب؟ تسجيل الدخول'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
