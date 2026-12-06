import 'package:flutter/material.dart' hide Text;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../config/app_theme.dart';
import '../i18n/tr_text.dart';
import '../providers/auth_provider.dart';
import '../services/api_client.dart';
import '../services/sound_service.dart';

/// Settings -> change password. The server checks the current password and
/// then ends every session of the account, so the user signs in again.
class ChangePasswordScreen extends ConsumerStatefulWidget {
  const ChangePasswordScreen({super.key});

  @override
  ConsumerState<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends ConsumerState<ChangePasswordScreen> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  bool _hide = true;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  String? _check() {
    if (_current.text.isEmpty) return 'أدخل كلمة المرور الحالية.';
    if (_next.text.length < 8 || _next.text.length > 64) return 'كلمة المرور يجب أن تكون 8-64 حرفاً.';
    if (_next.text != _confirm.text) return 'كلمتا المرور غير متطابقتين.';
    if (_next.text == _current.text) return 'كلمة المرور الجديدة يجب أن تختلف عن الحالية.';
    return null;
  }

  Future<void> _submit() async {
    final problem = _check();
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    FocusScope.of(context).unfocus();
    final auth = ref.read(authProvider); // kept: `ref` cannot be used once the screen is gone
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await auth.changePassword(currentPassword: _current.text, newPassword: _next.text);
      if (!mounted) {
        await auth.endLocalSession();
        return;
      }
      SoundService.instance.playSuccess();
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AlertDialog(
          title: const Text('تم تغيير كلمة المرور'),
          content: const Text('حفاظاً على أمان حسابك أنهينا كل الجلسات على كل الأجهزة. سجّل الدخول بكلمة المرور الجديدة.'),
          actions: [
            FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('تسجيل الدخول')),
          ],
        ),
      );
      await auth.endLocalSession();
      if (mounted) context.go('/login');
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = userFriendlyApiError(e, fallback: 'تعذر تغيير كلمة المرور الآن. حاول مرة أخرى.'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  InputDecoration _field(String hint, IconData icon) => InputDecoration(
        prefixIcon: Icon(icon),
        hintText: tr(hint),
        suffixIcon: IconButton(
          onPressed: () => setState(() => _hide = !_hide),
          icon: Icon(_hide ? Icons.visibility_rounded : Icons.visibility_off_rounded),
        ),
      );

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('تغيير كلمة المرور')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            const Text(
              'بعد التغيير سيتم تسجيل خروجك من كل الأجهزة، بما فيها هذا الهاتف.',
              style: TextStyle(color: AppColors.textMuted, height: 1.6),
            ),
            const SizedBox(height: 18),
            TextField(
              controller: _current,
              obscureText: _hide,
              autofillHints: const [AutofillHints.password],
              decoration: _field('كلمة المرور الحالية', Icons.lock_outline),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _next,
              obscureText: _hide,
              autofillHints: const [AutofillHints.newPassword],
              decoration: _field('كلمة المرور الجديدة (8 أحرف على الأقل)', Icons.lock_reset_rounded),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _confirm,
              obscureText: _hide,
              decoration: _field('تأكيد كلمة المرور الجديدة', Icons.lock_reset_rounded),
              onSubmitted: (_) => _submit(),
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: const TextStyle(color: AppColors.red)),
            ],
            const SizedBox(height: 18),
            ElevatedButton(
              onPressed: _busy ? null : _submit,
              child: _busy
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Text('حفظ كلمة المرور الجديدة'),
            ),
          ],
        ),
      ),
    );
  }
}
