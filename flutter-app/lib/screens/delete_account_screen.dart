import 'package:flutter/material.dart' hide Text;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/sound_service.dart';

/// Settings -> delete account (permanent). Identity is confirmed twice: a code
/// e-mailed to the account address, plus the password when the account has one.
class DeleteAccountScreen extends ConsumerStatefulWidget {
  const DeleteAccountScreen({super.key});

  @override
  ConsumerState<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

class _DeleteAccountScreenState extends ConsumerState<DeleteAccountScreen> {
  final _code = TextEditingController();
  final _password = TextEditingController();
  DeletionChallenge? _challenge;
  bool _understood = false;
  bool _busy = false;
  bool _hide = true;
  String? _error;

  @override
  void dispose() {
    _code.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _requestCode() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final c = await ref.read(authProvider).requestAccountDeletion();
      if (!mounted) return;
      setState(() => _challenge = c);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = userFriendlyApiError(e, fallback: 'تعذر إرسال رمز التأكيد الآن. حاول بعد قليل.'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    final c = _challenge;
    if (c == null) return;
    if (!RegExp(r'^\d{6}$').hasMatch(_code.text.trim())) {
      setState(() => _error = 'الرمز يتكون من 6 أرقام.');
      return;
    }
    if (c.requiresPassword && _password.text.isEmpty) {
      setState(() => _error = 'أدخل كلمة المرور لتأكيد هويتك.');
      return;
    }
    if (!_understood) {
      setState(() => _error = 'أكّد أنك تفهم أن الحذف نهائي.');
      return;
    }
    final sure = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('حذف الحساب نهائياً؟'),
        content: const Text('لا يمكن التراجع عن هذه العملية.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('إلغاء')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.red),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('حذف نهائي'),
          ),
        ],
      ),
    );
    if (sure != true || !mounted) return;
    final auth = ref.read(authProvider); // kept: `ref` cannot be used once the screen is gone
    final messenger = ScaffoldMessenger.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await auth.deleteAccount(code: _code.text.trim(), password: c.requiresPassword ? _password.text : null);
      messenger.showSnackBar(const SnackBar(content: Text('تم حذف حسابك وبياناتك الشخصية نهائياً.')));
      await auth.endLocalSession();
      if (mounted) context.go('/welcome');
    } catch (e) {
      if (!mounted) return;
      SoundService.instance.playError();
      setState(() => _error = userFriendlyApiError(e, fallback: 'تعذر حذف الحساب الآن. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _point(String text) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Padding(
            padding: EdgeInsets.only(top: 3),
            child: Icon(Icons.remove_circle_outline, size: 18, color: AppColors.red),
          ),
          const SizedBox(width: 8),
          Expanded(child: Text(text, style: const TextStyle(height: 1.5))),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final c = _challenge;
    final email = ref.watch(authProvider).state.user?.email ?? '';
    return Scaffold(
      appBar: AppBar(title: const Text('حذف الحساب نهائياً')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            const Icon(Icons.warning_amber_rounded, size: 56, color: AppColors.red),
            const SizedBox(height: 10),
            const Text(
              'ماذا يحدث عند حذف الحساب؟',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            _point('تُحذف بياناتك الشخصية: الاسم والبريد الإلكتروني والصورة وحساباتك المرتبطة.'),
            _point('تفقد نقاطك وحملاتك ولفّاتك ودعواتك، ولا يمكن استرجاعها.'),
            _point('تُسجَّل خارج كل الأجهزة فوراً، ويصبح بريدك متاحاً لتسجيل جديد.'),
            _point('تُحفظ سجلات العمليات (النقاط والمدفوعات) مجهولة الهوية، دون أي بيانات تعرّف بك.'),
            const SizedBox(height: 8),
            if (c == null) ...[
              Text(
                email.isEmpty ? 'سنرسل رمز تأكيد إلى بريد حسابك.' : 'سنرسل رمز تأكيد إلى: $email',
                style: const TextStyle(color: AppColors.textMuted),
              ),
              const SizedBox(height: 14),
              if (_error != null) ...[
                Text(_error!, style: const TextStyle(color: AppColors.red)),
                const SizedBox(height: 10),
              ],
              ElevatedButton(
                onPressed: _busy ? null : _requestCode,
                child: _busy
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('إرسال رمز التأكيد إلى بريدي'),
              ),
            ] else ...[
              const Text(
                'أدخل الرمز الذي وصلك بالبريد الإلكتروني.',
                style: TextStyle(color: AppColors.textMuted),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: _code,
                keyboardType: TextInputType.number,
                textAlign: TextAlign.center,
                textDirection: TextDirection.ltr,
                maxLength: 6,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                style: const TextStyle(fontSize: 24, letterSpacing: 8, fontWeight: FontWeight.w900),
                decoration: const InputDecoration(counterText: '', hintText: '000000'),
              ),
              if (c.requiresPassword) ...[
                const SizedBox(height: 12),
                TextField(
                  controller: _password,
                  obscureText: _hide,
                  decoration: InputDecoration(
                    prefixIcon: const Icon(Icons.lock_outline),
                    hintText: tr('كلمة المرور'),
                    suffixIcon: IconButton(
                      onPressed: () => setState(() => _hide = !_hide),
                      icon: Icon(_hide ? Icons.visibility_rounded : Icons.visibility_off_rounded),
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 8),
              CheckboxListTile(
                value: _understood,
                onChanged: (v) => setState(() => _understood = v == true),
                controlAffinity: ListTileControlAffinity.leading,
                contentPadding: EdgeInsets.zero,
                title: const Text('أفهم أن الحذف نهائي ولا يمكن التراجع عنه.'),
              ),
              if (_error != null) ...[
                Text(_error!, style: const TextStyle(color: AppColors.red)),
                const SizedBox(height: 10),
              ],
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: AppColors.red, padding: const EdgeInsets.symmetric(vertical: 14)),
                onPressed: _busy ? null : _delete,
                child: _busy
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Text('حذف حسابي نهائياً'),
              ),
              const SizedBox(height: 8),
              TextButton(onPressed: _busy ? null : _requestCode, child: const Text('إرسال رمز جديد')),
            ],
          ],
        ),
      ),
    );
  }
}
