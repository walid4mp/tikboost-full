import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../providers/auth_provider.dart';
import '../screens/maintenance_screen.dart';
import '../services/app_state_service.dart';

/// Sits above every route (MaterialApp.builder):
///  * maintenance (decided and enforced by the server) -> maintenance screen, except on the splash and the
///    sign-in page so that staff / exempt test accounts can still sign in;
///  * forced update -> update screen;
///  * optional update -> one "Update now / Later" dialog per start of the app.
class AppGate extends ConsumerStatefulWidget {
  final GoRouter router;
  final Widget child;
  const AppGate({super.key, required this.router, required this.child});

  @override
  ConsumerState<AppGate> createState() => _AppGateState();
}

class _AppGateState extends ConsumerState<AppGate> {
  bool _dialogShown = false;

  String _location() {
    try {
      return widget.router.routerDelegate.currentConfiguration.uri.path;
    } catch (_) {
      return '/';
    }
  }

  @override
  Widget build(BuildContext context) {
    // a new sign-in (or sign-out) changes what the server allows (staff / exempt accounts)
    ref.listen<String?>(authProvider.select((a) => a.state.user?.id), (prev, next) {
      if (prev != next) ref.read(appStateProvider).refresh();
    });
    final app = ref.watch(appStateProvider);
    return ListenableBuilder(
      listenable: widget.router.routerDelegate,
      builder: (context, _) {
        final loc = _location();
        final entry = loc == '/' || loc == '/login';
        if (app.maintenanceActive && !entry) return const MaintenanceScreen();
        if (app.updateRequired && loc != '/') return const UpdateRequiredScreen();
        if (app.updateAvailable && !app.updateRequired && !app.laterChosen && !_dialogShown && loc != '/' && app.update['allowLater'] != false) {
          _dialogShown = true;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            final navContext = widget.router.routerDelegate.navigatorKey.currentContext;
            if (navContext != null && navContext.mounted) showOptionalUpdateDialog(navContext, app);
          });
        }
        return widget.child;
      },
    );
  }
}
