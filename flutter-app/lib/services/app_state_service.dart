import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../config/app_config.dart';
import '../i18n/i18n.dart';
import 'api_client.dart';

/// Maintenance + update policy + official links, decided by the server (GET /app/state?build=N).
///
/// The server ENFORCES maintenance (HTTP 503 `MAINTENANCE`); this controller only drives the screens:
/// it is refreshed at start-up, when the app comes back to the foreground, when an API call answers
/// `MAINTENANCE`, when the user taps "Try again", and every 30 s while maintenance is shown.
class AppStateController extends ChangeNotifier {
  Map<String, dynamic> maintenance = const <String, dynamic>{};
  Map<String, dynamic> update = const <String, dynamic>{};
  Map<String, dynamic> links = const <String, dynamic>{};
  bool loaded = false;
  bool checking = false;
  String? error;
  DateTime? serverNow;
  DateTime? _receivedAt;
  Timer? _poll;

  /// Optional update dismissed with "Later" (until the next start of the app).
  bool laterChosen = false;

  bool get maintenanceActive => maintenance['active'] == true;
  bool get updateRequired => update['required'] == true;
  bool get updateAvailable => update['available'] == true;

  /// Expected end of the maintenance, corrected for the phone clock (server time based).
  DateTime? get expectedEnd {
    final raw = maintenance['endsAt'];
    if (raw == null) return null;
    final end = DateTime.tryParse('$raw');
    if (end == null) return null;
    if (serverNow != null && _receivedAt != null) {
      final skew = _receivedAt!.difference(serverNow!);
      return end.add(skew);
    }
    return end;
  }

  /// Text of the active language, falling back to Arabic.
  String text(Map<String, dynamic> source, String base) {
    final lang = I18n.instance.lang;
    final suffix = lang == 'en' ? 'En' : lang == 'fr' ? 'Fr' : 'Ar';
    final v = '${source['$base$suffix'] ?? ''}'.trim();
    if (v.isNotEmpty) return v;
    return '${source['${base}Ar'] ?? source[base] ?? ''}'.trim();
  }

  Future<void> refresh() async {
    if (checking) return;
    checking = true;
    notifyListeners();
    try {
      final r = await ApiClient.instance.dio
          .get('/app/state', queryParameters: {'build': AppConfig.appBuild})
          .timeout(const Duration(seconds: 15));
      apply(Map<String, dynamic>.from(r.data as Map));
      error = null;
    } catch (e) {
      // Offline or an older server: keep the last known state (never invent a maintenance).
      error = e.toString();
      if (!loaded && AppConfig.maintenance['enabled'] == true) {
        maintenance = <String, dynamic>{'active': true, 'messageAr': '${AppConfig.maintenance['message'] ?? ''}'};
      }
    } finally {
      checking = false;
      notifyListeners();
    }
  }

  void apply(Map<String, dynamic> data) {
    if (data['maintenance'] is Map) maintenance = Map<String, dynamic>.from(data['maintenance'] as Map);
    if (data['update'] is Map) update = Map<String, dynamic>.from(data['update'] as Map);
    if (data['links'] is Map) {
      links = Map<String, dynamic>.from(data['links'] as Map);
      final privacy = '${links['privacyUrl'] ?? ''}';
      final terms = '${links['termsUrl'] ?? ''}';
      if (privacy.startsWith('https://')) AppConfig.privacyUrl = privacy;
      if (terms.startsWith('https://')) AppConfig.termsUrl = terms;
    }
    serverNow = DateTime.tryParse('${maintenance['serverNow'] ?? ''}');
    _receivedAt = DateTime.now();
    loaded = true;
    _syncPolling();
    notifyListeners();
  }

  /// Called by the API client when any request is answered 503 MAINTENANCE.
  void applyMaintenanceResponse(Map<String, dynamic> body) {
    final m = body['maintenance'];
    if (m is Map) apply(<String, dynamic>{'maintenance': Map<String, dynamic>.from(m)});
  }

  void chooseLater() {
    laterChosen = true;
    notifyListeners();
  }

  void _syncPolling() {
    if (maintenanceActive) {
      _poll ??= Timer.periodic(const Duration(seconds: 30), (_) => refresh());
    } else {
      _poll?.cancel();
      _poll = null;
    }
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }
}

final appStateProvider = ChangeNotifierProvider<AppStateController>((ref) {
  final controller = AppStateController();
  ApiClient.instance.onMaintenance = controller.applyMaintenanceResponse;
  unawaited(controller.refresh());
  return controller;
});

/// Visible for tests: true when a link may be opened by the update buttons (https only).
bool isSafeUpdateLink(String url) {
  final uri = Uri.tryParse(url.trim());
  return uri != null && uri.scheme == 'https' && uri.host.isNotEmpty;
}
