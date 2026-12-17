import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../config/app_config.dart';
import 'api_client.dart';

class AdMobService {
  AdMobService._();
  static final AdMobService instance = AdMobService._();

  static const String _fallbackBannerAdUnitId =
      'ca-app-pub-3940256099942544/6300978111';
  static const String _fallbackNativeAdUnitId =
      'ca-app-pub-3940256099942544/2247696110';
  static const String _fallbackRewardedAdUnitId =
      'ca-app-pub-3940256099942544/5224354917';
  static const String _fallbackInterstitialAdUnitId =
      'ca-app-pub-3940256099942544/1033173712';

  Map<String, dynamic> _adsConfig = const <String, dynamic>{};
  bool _adsSuppressed = false;

  bool get bannerEnabled => !_adsSuppressed && _boolValue('bannerEnabled', true);
  bool get nativeEnabled => !_adsSuppressed && _boolValue('nativeEnabled', true);
  bool get rewardedEnabled => !_adsSuppressed && _boolValue('rewardedEnabled', true);
  bool get interstitialEnabled => !_adsSuppressed && _boolValue('interstitialEnabled', true);
  bool get autoInterstitialEnabled => !_adsSuppressed && _boolValue('autoInterstitialEnabled', true);
  int get interstitialIntervalMinutes => _intValue('interstitialIntervalMinutes', 20);
  bool get customBannerEnabled => !_adsSuppressed && _boolValue('customBannerEnabled', false);
  String get customBannerImageUrl => _stringValue('customBannerImageUrl', '');
  String get customBannerLinkUrl {
    final value = _stringValue('customBannerLinkUrl', '');
    final uri = Uri.tryParse(value);
    return uri != null && (uri.scheme == 'http' || uri.scheme == 'https') ? value : '';
  }
  String get customBannerLabel => _stringValue('customBannerLabel', 'إعلان');
  bool get adsSuppressed => _adsSuppressed;

  Future<void> recordAdEvent(String type, {String event = 'VIEW'}) async {
    try { await ApiClient.instance.dio.post('/user/ad-events', data: {'type': type, 'event': event}); } catch (_) {}
  }

  String get bannerAdUnitId => _stringValue('bannerUnitId', _fallbackBannerAdUnitId);
  String get nativeAdUnitId => _stringValue('nativeUnitId', _fallbackNativeAdUnitId);
  String get rewardedAdUnitId => _stringValue('rewardedUnitId', _fallbackRewardedAdUnitId);
  String get interstitialAdUnitId =>
      _stringValue('interstitialUnitId', _fallbackInterstitialAdUnitId);

  bool _privacyOptionsRequired = false;

  /// True when the user is in a region (EEA, UK, Switzerland...) where Google requires a way to change the
  /// ad consent choice at any time. Settings shows the "ad privacy options" entry only then.
  bool get privacyOptionsRequired => _privacyOptionsRequired;

  Future<InitializationStatus> initialize() async {
    await _loadRemoteConfig();
    await gatherConsent();
    return MobileAds.instance.initialize();
  }

  /// Google User Messaging Platform (UMP): asks for GDPR / US-state ad consent where the law requires it,
  /// before any ad request. Never throws and never blocks start-up for more than [timeout]: when the form
  /// cannot be shown (offline, no message configured in AdMob) the SDK still serves the ads it is allowed to.
  Future<void> gatherConsent({Duration timeout = const Duration(seconds: 12)}) async {
    final done = Completer<void>();
    void finish() {
      if (!done.isCompleted) done.complete();
    }

    try {
      ConsentInformation.instance.requestConsentInfoUpdate(
        ConsentRequestParameters(),
        () async {
          try {
            await ConsentForm.loadAndShowConsentFormIfRequired((FormError? error) {
              if (error != null) debugPrint('[ads] consent form: ${error.errorCode} ${error.message}');
              finish();
            });
          } catch (error) {
            debugPrint('[ads] consent form failed: $error');
            finish();
          }
        },
        (FormError error) {
          debugPrint('[ads] consent info update failed: ${error.errorCode} ${error.message}');
          finish();
        },
      );
      await done.future.timeout(timeout, onTimeout: () {});
      await _refreshPrivacyOptionsRequirement();
    } catch (error) {
      debugPrint('[ads] consent failed: $error');
    }
  }

  Future<void> _refreshPrivacyOptionsRequirement() async {
    try {
      final status = await ConsentInformation.instance.getPrivacyOptionsRequirementStatus();
      _privacyOptionsRequired = status == PrivacyOptionsRequirementStatus.required;
    } catch (_) {
      _privacyOptionsRequired = false;
    }
  }

  /// Opens Google's form where the user changes the ad consent choice (Settings -> ad privacy options).
  Future<void> showPrivacyOptionsForm() async {
    final done = Completer<void>();
    try {
      await ConsentForm.showPrivacyOptionsForm((FormError? error) {
        if (error != null) debugPrint('[ads] privacy options form: ${error.errorCode} ${error.message}');
        if (!done.isCompleted) done.complete();
      });
      await done.future.timeout(const Duration(minutes: 10), onTimeout: () {});
    } catch (error) {
      debugPrint('[ads] privacy options form failed: $error');
    }
    await _refreshPrivacyOptionsRequirement();
  }

  Future<void> loadUserAdConfig() async {
    try {
      final dio = Dio(BaseOptions(
        baseUrl: AppConfig.apiBaseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 10),
        contentType: 'application/json',
        headers: const {'Content-Type': 'application/json'},
        extra: const {'withCredentials': true},
      ));
      final token = await _readAccessToken();
      if (token == null || token.isEmpty) return;
      final response = await dio.get('/user/ad-config', options: Options(headers: {'Authorization': 'Bearer $token'}));
      _adsConfig = Map<String, dynamic>.from(response.data['ads'] ?? _adsConfig);
      _adsSuppressed = response.data['adsSuppressed'] == true;
    } catch (_) {
      // Keep the public config if the authenticated policy request fails.
    }
  }

  Future<String?> _readAccessToken() async {
    // Avoid coupling this service to Riverpod; read the same secure storage key used by ApiClient.
    const storage = FlutterSecureStorage();
    return storage.read(key: 'accessToken');
  }

  Future<void> _loadRemoteConfig() async {
    try {
      final dio = Dio(BaseOptions(
        baseUrl: AppConfig.apiBaseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 10),
        contentType: 'application/json',
        headers: const {'Content-Type': 'application/json'},
        extra: const {'withCredentials': true},
      ));
      final response = await dio.get('/config/client');
      final config = Map<String, dynamic>.from(response.data['config'] ?? const {});
      _adsConfig = Map<String, dynamic>.from(config['ads'] ?? const {});
    } catch (_) {
      _adsConfig = const <String, dynamic>{};
    }
  }

  BannerAd createBannerAd({
    VoidCallback? onLoaded,
    void Function(LoadAdError error)? onFailed,
  }) {
    return BannerAd(
      adUnitId: bannerAdUnitId,
      size: AdSize.banner,
      request: const AdRequest(),
      listener: BannerAdListener(
        onAdLoaded: (_) { recordAdEvent('BANNER'); onLoaded?.call(); },
        onAdFailedToLoad: (ad, error) {
          ad.dispose();
          onFailed?.call(error);
        },
      ),
    );
  }

  NativeAd createNativeAd({
    VoidCallback? onLoaded,
    void Function(LoadAdError error)? onFailed,
  }) {
    return NativeAd(
      adUnitId: nativeAdUnitId,
      factoryId: 'listTile',
      request: const AdRequest(),
      listener: NativeAdListener(
        onAdLoaded: (_) { recordAdEvent('NATIVE'); onLoaded?.call(); },
        onAdFailedToLoad: (ad, error) {
          ad.dispose();
          onFailed?.call(error);
        },
      ),
    );
  }

  Future<bool> showInterstitialAd() async {
    if (!interstitialEnabled) return false;
    final completer = Completer<bool>();
    InterstitialAd.load(
      adUnitId: interstitialAdUnitId,
      request: const AdRequest(),
      adLoadCallback: InterstitialAdLoadCallback(
        onAdLoaded: (ad) {
          recordAdEvent('INTERSTITIAL');
          ad.fullScreenContentCallback = FullScreenContentCallback(
            onAdDismissedFullScreenContent: (ad) {
              ad.dispose();
              if (!completer.isCompleted) completer.complete(true);
            },
            onAdFailedToShowFullScreenContent: (ad, _) {
              ad.dispose();
              if (!completer.isCompleted) completer.complete(false);
            },
          );
          ad.show();
        },
        onAdFailedToLoad: (_) {
          if (!completer.isCompleted) completer.complete(false);
        },
      ),
    );
    return completer.future;
  }

  Future<bool> showRewardedAd() async {
    if (!rewardedEnabled) return false;
    final completer = Completer<bool>();
    RewardedAd.load(
      adUnitId: rewardedAdUnitId,
      request: const AdRequest(),
      rewardedAdLoadCallback: RewardedAdLoadCallback(
        onAdLoaded: (ad) {
          recordAdEvent('REWARDED');
          var rewarded = false;
          ad.fullScreenContentCallback = FullScreenContentCallback(
            onAdDismissedFullScreenContent: (ad) {
              ad.dispose();
              if (!completer.isCompleted) completer.complete(rewarded);
            },
            onAdFailedToShowFullScreenContent: (ad, _) {
              ad.dispose();
              if (!completer.isCompleted) completer.complete(false);
            },
          );
          ad.show(
            onUserEarnedReward: (_, __) {
              rewarded = true;
              recordAdEvent('REWARDED', event: 'COMPLETED');
            },
          );
        },
        onAdFailedToLoad: (_) {
          if (!completer.isCompleted) completer.complete(false);
        },
      ),
    );
    return completer.future;
  }

  bool _boolValue(String key, bool fallback) {
    final value = _adsConfig[key];
    if (value is bool) return value;
    if (value is String) {
      return value.toLowerCase() == 'true' || value == '1';
    }
    return fallback;
  }

  int _intValue(String key, int fallback) {
    final value = _adsConfig[key];
    final parsed = int.tryParse('$value');
    return parsed ?? fallback;
  }

  String _stringValue(String key, String fallback) {
    final value = '${_adsConfig[key] ?? ''}'.trim();
    return value.isEmpty ? fallback : value;
  }
}
