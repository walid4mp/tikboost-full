import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:shared_preferences/shared_preferences.dart';

import '../services/api_client.dart';
import '../services/push_notification_service.dart';
import '../services/install_identity.dart';

class AuthUser {
  final String id;
  final String email;
  final String name;
  final String role;
  final String status;
  final String avatarUrl;
  final int points;
  final String referralCode;
  final String gender;
  final String countryCode;
  final int totalEarned;
  final int totalSpent;
  final DateTime? vipProUntil;
  /// v1.6: VIP state decided by the server (null with an older server: the date is used).
  final bool? vipActive;
  final String vipIcon;
  final String vipLabel;
  final String vipColor;

  AuthUser({
    required this.id,
    required this.email,
    required this.name,
    required this.role,
    required this.status,
    required this.avatarUrl,
    required this.points,
    required this.referralCode,
    required this.gender,
    required this.countryCode,
    required this.totalEarned,
    required this.totalSpent,
    required this.vipProUntil,
    this.vipActive,
    this.vipIcon = '👑',
    this.vipLabel = 'VIP',
    this.vipColor = '#F5B300',
  });

  bool get isVipPro {
    final expiredLocally = vipProUntil == null || !vipProUntil!.isAfter(DateTime.now());
    if (vipActive != null) return vipActive! && !expiredLocally;
    return !expiredLocally;
  }

  bool get isProfileComplete =>
      (gender == 'MALE' || gender == 'FEMALE') && countryCode.isNotEmpty;

  factory AuthUser.fromJson(Map j) => AuthUser(
        id: '${j['id']}',
        email: '${j['email']}',
        name: '${j['name'] ?? ''}',
        role: '${j['role'] ?? 'USER'}',
        status: '${j['status'] ?? 'ACTIVE'}',
        avatarUrl: '${j['avatarUrl'] ?? ''}',
        points: int.tryParse('${j['points']}') ?? 0,
        referralCode: '${j['referralCode'] ?? ''}',
        gender: '${j['gender'] ?? ''}',
        countryCode: '${j['countryCode'] ?? ''}',
        totalEarned: int.tryParse('${j['totalEarned']}') ?? 0,
        totalSpent: int.tryParse('${j['totalSpent']}') ?? 0,
        vipProUntil: j['vipProUntil'] == null ? null : DateTime.tryParse('${j['vipProUntil']}'),
        vipActive: j['vip'] is Map ? (j['vip'] as Map)['active'] == true : null,
        vipIcon: _badgeField(j, 'icon', '👑'),
        vipLabel: _badgeField(j, 'label', 'VIP'),
        vipColor: _badgeField(j, 'color', '#F5B300'),
      );

  static String _badgeField(Map j, String key, String fallback) {
    final vip = j['vip'];
    if (vip is Map && vip['badge'] is Map) {
      final v = '${(vip['badge'] as Map)[key] ?? ''}'.trim();
      if (v.isNotEmpty) return v;
    }
    return fallback;
  }

  AuthUser copyWith({
    String? name,
    String? avatarUrl,
    int? points,
    String? gender,
    String? countryCode,
    int? totalEarned,
    int? totalSpent,
    DateTime? vipProUntil,
  }) {
    return AuthUser(
      id: id,
      email: email,
      name: name ?? this.name,
      role: role,
      status: status,
      avatarUrl: avatarUrl ?? this.avatarUrl,
      points: points ?? this.points,
      referralCode: referralCode,
      gender: gender ?? this.gender,
      countryCode: countryCode ?? this.countryCode,
      totalEarned: totalEarned ?? this.totalEarned,
      totalSpent: totalSpent ?? this.totalSpent,
      vipProUntil: vipProUntil ?? this.vipProUntil,
      vipActive: vipActive,
      vipIcon: vipIcon,
      vipLabel: vipLabel,
      vipColor: vipColor,
    );
  }
}

class AuthState extends ChangeNotifier {
  AuthUser? user;
  String? token;
  bool isLoading = false;

  bool get loggedIn => user != null;

  void notifyAll() => notifyListeners();
}

/// The e-mail must be confirmed with the 6-digit code that was just sent.
/// Returned by [AuthProvider.signup] and thrown by [AuthProvider.login].
class EmailVerificationRequired implements Exception {
  final String email;
  final int resendAfterSeconds;
  final int expiresInMinutes;
  final String message;

  const EmailVerificationRequired({
    required this.email,
    this.resendAfterSeconds = 60,
    this.expiresInMinutes = 10,
    this.message = '',
  });

  @override
  String toString() => message.isNotEmpty ? message : 'EMAIL_NOT_VERIFIED';
}

/// What the server answered to "delete my account": a code was e-mailed.
class DeletionChallenge {
  final int expiresInMinutes;
  final bool requiresPassword;
  const DeletionChallenge({required this.expiresInMinutes, required this.requiresPassword});
}

int _intOf(dynamic v, int fallback) => int.tryParse('${v ?? ''}') ?? fallback;

class AuthProvider extends ChangeNotifier {
  final state = AuthState();

  /// True once start-up authentication finished (success or not). The splash
  /// screen waits for it so it never flashes the login page for a signed-in user.
  bool bootstrapped = false;

  void markBootstrapped() {
    if (bootstrapped) return;
    bootstrapped = true;
    notifyListeners();
  }

  void _emit() {
    state.notifyAll();
    notifyListeners();
  }

  static const _cacheKey = 'cached_user_v1';

  AuthProvider() {
    ApiClient.instance.onSessionExpired = () {
      state.user = null;
      state.token = null;
      _forgetCachedUser();
      _emit();
    };
  }

  Future<void> _cacheUser(Map json) async {
    try {
      final p = await SharedPreferences.getInstance();
      await p.setString(_cacheKey, jsonEncode(json));
    } catch (_) {}
  }

  Future<void> _forgetCachedUser() async {
    try {
      final p = await SharedPreferences.getInstance();
      await p.remove(_cacheKey);
    } catch (_) {}
  }

  /// Instant, offline-safe restore: if tokens and the last known profile are
  /// stored on the phone we treat the user as signed in right away. The real
  /// validation happens afterwards in [bootstrap] without blocking the UI.
  Future<bool> restoreLocal() async {
    try {
      final access = await ApiClient.instance.readAccessToken();
      final refresh = await ApiClient.instance.readRefreshToken();
      if ((access == null || access.isEmpty) && (refresh == null || refresh.isEmpty)) {
        return false;
      }
      final p = await SharedPreferences.getInstance();
      final raw = p.getString(_cacheKey);
      if (raw == null || raw.isEmpty) return false;
      state.user = AuthUser.fromJson(Map.from(jsonDecode(raw) as Map));
      state.token = access;
      _emit();
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Validates the stored session with the server.
  ///
  /// * Server says the session is gone (401/403 on refresh) -> sign out.
  /// * Network error / slow server / 5xx -> stay signed in with the cached
  ///   profile and try again later. This is what keeps people logged in.
  Future<String?> bootstrap() async {
    state.token = await ApiClient.instance.readAccessToken();
    final refresh = await ApiClient.instance.readRefreshToken();
    final hasTokens = (state.token != null && state.token!.isNotEmpty) ||
        (refresh != null && refresh.isNotEmpty);
    if (!hasTokens) return null;

    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        await refreshCurrentUser();
        return state.token;
      } on DioException catch (e) {
        final code = e.response?.statusCode;
        if (code == 401 || code == 403) {
          final refreshed = await _tryRefresh();
          if (refreshed) continue;
          if (ApiClient.instance.lastRefreshRejected) {
            await ApiClient.instance.expireSession();
            return null;
          }
        }
        // Offline or the server is waking up: wait a little and retry.
        if (attempt < 2) await Future.delayed(Duration(seconds: 2 + attempt * 3));
      } catch (_) {
        if (attempt < 2) await Future.delayed(const Duration(seconds: 2));
      }
    }

    // Could not reach the server: keep the cached session.
    if (state.user != null) return state.token;
    return null;
  }

  Future<bool> _tryRefresh() async {
    try {
      final ok = await ApiClient.instance.refreshSession();
      state.token = await ApiClient.instance.readAccessToken();
      return ok;
    } catch (_) {
      return false;
    }
  }

  Future refreshCurrentUser() async {
    final r = await ApiClient.instance.dio.get('/auth/me');
    final json = Map.from(r.data['user']);
    state.user = AuthUser.fromJson(json);
    state.token = await ApiClient.instance.readAccessToken();
    unawaited(_cacheUser(json));
    _emit();
  }

  /// Stores the session returned by the server (verify-email, login, Google).
  Future<void> _signedIn(Map data) async {
    final json = Map.from(data['user'] as Map);
    final user = AuthUser.fromJson(json);
    unawaited(_cacheUser(json));
    await ApiClient.instance.setTokens('${data['accessToken']}', '${data['refreshToken']}');
    state.user = user;
    state.token = '${data['accessToken']}';
    PushNotificationService.instance.registerTokenInBackground();
    _emit();
  }

  /// Creates the account. Current servers create it UNVERIFIED and e-mail a
  /// 6-digit code: no session and no welcome bonus until [verifyEmail]
  /// succeeds, so this returns an [EmailVerificationRequired]. Older servers
  /// answered with a session directly: then the user is signed in and this
  /// returns null.
  Future<EmailVerificationRequired?> signup({
    required String email,
    required String password,
    required String name,
    String? referralCode,
  }) async {
    final installId = await InstallIdentity.getId();
    final r = await ApiClient.instance.dio.post('/auth/signup', data: {
      'email': email,
      'password': password,
      'name': name,
      'referralCode': referralCode,
      'deviceId': installId,
      'clientFeatures': const ['email-otp'],
    });
    final data = Map<String, dynamic>.from(r.data as Map);
    if (data['needsVerification'] == true || data['accessToken'] == null || data['user'] == null) {
      return EmailVerificationRequired(
        email: '${data['email'] ?? email}'.trim().isEmpty ? email : '${data['email'] ?? email}',
        resendAfterSeconds: _intOf(data['resendAfterSeconds'], 60),
        expiresInMinutes: _intOf(data['expiresInMinutes'], 10),
      );
    }
    await _signedIn(data);
    return null;
  }

  /// Confirms the e-mail with the code. The server activates the account,
  /// grants the welcome bonus once and opens a session. Returns the bonus.
  Future<int> verifyEmail({required String email, required String code}) async {
    final installId = await InstallIdentity.getId();
    final r = await ApiClient.instance.dio.post('/auth/verify-email', data: {
      'email': email,
      'code': code,
      'deviceId': installId,
    });
    final data = Map<String, dynamic>.from(r.data as Map);
    await _signedIn(data);
    return _intOf(data['welcomeBonus'], 0);
  }

  /// Sends a new verification code. Returns the seconds before the next one
  /// may be requested.
  Future<int> resendVerification(String email) async {
    final r = await ApiClient.instance.dio.post('/auth/resend-verification', data: {'email': email});
    return _intOf((r.data as Map)['resendAfterSeconds'], 60);
  }

  /// Throws [EmailVerificationRequired] when the password is right but the
  /// e-mail was never confirmed (the server has just e-mailed a fresh code).
  Future login({required String email, required String password}) async {
    final installId = await InstallIdentity.getId();
    try {
      final r = await ApiClient.instance.dio.post('/auth/login', data: {
        'email': email,
        'password': password,
        'deviceId': installId,
      });
      await _signedIn(Map<String, dynamic>.from(r.data as Map));
      return 'ok';
    } on DioException catch (e) {
      if (apiErrorCode(e) == 'EMAIL_NOT_VERIFIED') {
        final d = apiErrorData(e);
        throw EmailVerificationRequired(
          email: '${d['email'] ?? ''}'.trim().isEmpty ? email : '${d['email']}',
          resendAfterSeconds: _intOf(d['resendAfterSeconds'], 60),
          expiresInMinutes: _intOf(d['expiresInMinutes'], 10),
          message: userFriendlyApiError(e),
        );
      }
      rethrow;
    }
  }

  Future loginWithGoogle({
    required String email,
    required String name,
    required String googleId,
    required String idToken,
    String? referralCode,
  }) async {
    final installId = await InstallIdentity.getId();
    final r = await ApiClient.instance.dio.post('/auth/google', data: {
      'email': email,
      'name': name,
      'googleId': googleId,
      'idToken': idToken,
      'deviceId': installId,
      // v1.8: a new account created with Google is linked to its referrer like an e-mail sign-up
      if (referralCode != null && referralCode.isNotEmpty) 'referralCode': referralCode,
    });
    final user = AuthUser.fromJson(Map.from(r.data['user']));
    unawaited(_cacheUser(Map.from(r.data['user'])));
    await ApiClient.instance
        .setTokens('${r.data['accessToken']}', '${r.data['refreshToken']}');
    state.user = user;
    state.token = '${r.data['accessToken']}';
    PushNotificationService.instance.registerTokenInBackground();
    _emit();
    return 'ok';
  }

  Future completeProfile({
    required String gender,
    required String countryCode,
  }) async {
    final r = await ApiClient.instance.dio.post('/user/profile/complete', data: {
      'gender': gender,
      'countryCode': countryCode,
    });
    state.user = AuthUser.fromJson(Map.from(r.data['user']));
    unawaited(_cacheUser(Map.from(r.data['user'])));
    _emit();
  }

  Future requestPasswordReset(String email) async {
    await ApiClient.instance.dio.post('/auth/forgot', data: {'email': email});
  }

  /// NEW: Correct reset with email + 6-digit code
  Future resetPasswordWithCode({
    required String email,
    required String code,
    required String newPassword,
  }) async {
    await ApiClient.instance.dio.post('/auth/reset', data: {
      'email': email,
      'code': code,
      'newPassword': newPassword,
      'confirmPassword': newPassword,
    });
  }

  /// Changes the password. The server then ends EVERY session of the account
  /// (this phone included): tell the user, then call [endLocalSession].
  Future<void> changePassword({required String currentPassword, required String newPassword}) async {
    await ApiClient.instance.dio.post('/user/change-password', data: {
      'currentPassword': currentPassword,
      'newPassword': newPassword,
    });
  }

  /// Step 1 of the permanent deletion: e-mails a confirmation code.
  Future<DeletionChallenge> requestAccountDeletion() async {
    final r = await ApiClient.instance.dio.post('/user/delete-account/request', data: const <String, dynamic>{});
    final data = Map<String, dynamic>.from(r.data as Map);
    return DeletionChallenge(
      expiresInMinutes: _intOf(data['expiresInMinutes'], 10),
      requiresPassword: data['requiresPassword'] != false,
    );
  }

  /// Step 2: permanently deletes the account (personal data erased, e-mail
  /// freed, every session ended, push tokens removed by the server). Tell the
  /// user, then call [endLocalSession].
  Future<void> deleteAccount({required String code, String? password}) async {
    await ApiClient.instance.dio.post('/user/delete-account', data: {
      'code': code,
      if (password != null && password.isNotEmpty) 'password': password,
    });
  }

  /// Forgets the session on this phone only, after the server revoked it
  /// (password changed / account deleted). If it is never called the next
  /// request gets 401 and the API client signs out anyway.
  Future<void> endLocalSession() async {
    await ApiClient.instance.clear();
    await _forgetCachedUser();
    state.user = null;
    state.token = null;
    _emit();
  }

  /// DEPRECATED: kept for backward compatibility only
  Future applyPasswordReset(String token, String newPassword) async {
    await resetPasswordWithCode(
      email: '',
      code: token,
      newPassword: newPassword,
    );
  }

  /// One sign-out at a time: taps made while it runs join it instead of sending more requests
  /// (production logs showed a burst of identical /auth/logout calls from one phone).
  Future<void>? _logoutInFlight;

  Future logout() => _logoutInFlight ??= _logout().whenComplete(() => _logoutInFlight = null);

  Future<void> _logout() async {
    try { await PushNotificationService.instance.unregisterToken(); } catch (_) {}
    final rt = await ApiClient.instance.readRefreshToken();
    try {
      await ApiClient.instance
          .dio
          .post('/auth/logout', data: {'refreshToken': rt});
    } catch (_) {}
    await ApiClient.instance.clear();
    await _forgetCachedUser();
    state.user = null;
    state.token = null;
    _emit();
  }
}

final authProvider = ChangeNotifierProvider((_) => AuthProvider());
