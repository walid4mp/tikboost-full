import 'package:flutter/material.dart' hide Text;
import '../i18n/tr_text.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services/immersive_mode.dart';
import '../widgets/language_chip.dart';

/// First-run welcome screen (shown once per install): the TIKBOZ artwork with
/// real, translated buttons and the language picker on top of it.
class WelcomeScreen extends StatefulWidget {
  const WelcomeScreen({super.key});

  @override
  State<WelcomeScreen> createState() => _WelcomeScreenState();
}

class _WelcomeScreenState extends State<WelcomeScreen> {
  bool _navigating = false;

  Future<void> _continueTo(String route) async {
    if (_navigating) return;
    setState(() => _navigating = true);
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool('tikboz_welcome_seen_v1', true);
    } catch (_) {
      // Continue even if preferences are temporarily unavailable.
    }
    if (!mounted) return;
    ImmersiveMode.restore();
    if (!mounted) return;
    context.go(route);
  }

  @override
  void initState() {
    super.initState();
    ImmersiveMode.enter(this);
  }

  @override
  void dispose() {
    ImmersiveMode.leave(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // The artwork carries only the logo; every control below is a real,
    // translated Flutter widget (nothing depends on where pixels are drawn).
    return Scaffold(
      backgroundColor: const Color(0xFF030514),
      body: Stack(
        fit: StackFit.expand,
        children: [
          Image.asset(
            'assets/icons/tikboz_welcome.png',
            fit: BoxFit.cover,
            alignment: const Alignment(0, -0.35),
            errorBuilder: (_, __, ___) => const _WelcomeFallback(),
          ),
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                stops: [0.45, 1],
                colors: [Colors.transparent, Color(0xE6030514)],
              ),
            ),
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 8, 24, 20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Align(alignment: AlignmentDirectional.topEnd, child: LanguageChip()),
                  const Spacer(),
                  const Text(
                    'تفاعل أكثر  •  اربح أكثر  •  انمُ معنا',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w700, height: 1.5),
                  ),
                  const SizedBox(height: 18),
                  SizedBox(
                    height: 56,
                    child: FilledButton(
                      onPressed: _navigating ? null : () => _continueTo('/signup'),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFFFF2D6F),
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
                      ),
                      child: _navigating
                          ? const SizedBox(
                              width: 24,
                              height: 24,
                              child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white),
                            )
                          : const Text('ابدأ الآن', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
                    ),
                  ),
                  const SizedBox(height: 10),
                  SizedBox(
                    height: 50,
                    child: OutlinedButton(
                      onPressed: _navigating ? null : () => _continueTo('/login'),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: Colors.white,
                        side: const BorderSide(color: Colors.white38),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
                      ),
                      child: const Text('لديك حساب؟ تسجيل الدخول', style: TextStyle(fontWeight: FontWeight.w800)),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _WelcomeFallback extends StatelessWidget {
  const _WelcomeFallback();

  @override
  Widget build(BuildContext context) => Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF080B24), Color(0xFF24083D), Color(0xFF031B39)],
          ),
        ),
        alignment: Alignment.center,
        padding: const EdgeInsets.all(28),
        child: const Text(
          'مرحبًا بك في\nTIKBOZ\n\nتفاعل أكثر • اربح أكثر • انمُ معنا',
          textAlign: TextAlign.center,
          style: TextStyle(
            color: Colors.white,
            fontSize: 27,
            fontWeight: FontWeight.w800,
            height: 1.8,
          ),
        ),
      );
}
