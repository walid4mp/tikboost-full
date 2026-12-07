class AppConfig {
  static String appName = 'TIKBOZ';
  static String tagline = 'اكسب، تفاعل، وخلّي حضورك يلمع.';

  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://tikboost-api-v2.onrender.com/api',
  );

  static String socketUrl = const String.fromEnvironment(
    'SOCKET_URL',
    defaultValue: 'https://tikboost-api-v2.onrender.com',
  );

  static bool enableGoogleLogin = const bool.fromEnvironment(
    'ENABLE_GOOGLE_LOGIN',
    defaultValue: false,
  );

  static const String googleServerClientId = String.fromEnvironment(
    'GOOGLE_SERVER_CLIENT_ID',
    defaultValue: '',
  );

  static bool allowLegacyPasswordReset = const bool.fromEnvironment(
    'ALLOW_LEGACY_PASSWORD_RESET',
    defaultValue: false,
  );

  /// Published contact details of whsto.com (edited in the WHSTO site panel).
  /// When it answers, its values are the single source of truth for the
  /// support e-mail, WhatsApp and social links shown in the app.
  static const String siteContactUrl = String.fromEnvironment(
    'SITE_CONTACT_URL',
    defaultValue: 'https://whsto.com/api/public/site-contact',
  );

  static String whatsapp = '';
  static String tiktokUrl = '';
  static String instagramUrl = '';
  static String facebookUrl = '';
  static String email = '';
  static String privacyUrl = 'https://whsto.com/tikboz/privacy/';
  static String termsUrl = 'https://whsto.com/tikboz/terms/';
  static const String officialSiteUrl = 'https://whsto.com';

  /// Version of THIS build. Keep equal to `version:` in pubspec.yaml (1.7.0+14): the server compares the
  /// build number to decide an optional or a forced update (GET /app/state?build=).
  static const String appVersion = '1.7.0';
  static const int appBuild = 14;

  /// Where this build is distributed (set at build time): `play` = the Google Play build (AAB), digital goods
  /// are sold ONLY with Google Play Billing and no other payment method is shown (Play payments policy);
  /// `direct` = the APK of the official website, where the other lawful payment methods may be offered.
  /// Sent to the server in X-TIKBOZ-Channel, which refuses manual purchases from the Play build.
  static const String distributionChannel = String.fromEnvironment('DISTRIBUTION_CHANNEL', defaultValue: 'play');
  static bool get isPlayBuild => distributionChannel != 'direct';

  /// v1.6 server-driven sections (no value is fixed in the app).
  static Map<String, dynamic> updates = <String, dynamic>{};
  static Map<String, dynamic> vip = <String, dynamic>{};
  static Map<String, dynamic> referralProgram = <String, dynamic>{};
  static Map<String, dynamic> taskBonus = <String, dynamic>{};
  static String downloadUrl = '';
  static String logoUrl = '';
  static String iconUrl = '';
  static String splashImageUrl = '';
  static String primaryColor = '#FF3B5C';
  static String secondaryColor = '#2D7BFF';

  static Map<String, dynamic> announcement = <String, dynamic>{};
  static Map<String, dynamic> maintenance = <String, dynamic>{};

  static Map<String, dynamic> rewards = <String, dynamic>{};
  static Map<String, dynamic> wheel = <String, dynamic>{};
  static Map<String, dynamic> chest = <String, dynamic>{};
  static Map<String, dynamic> notifications = <String, dynamic>{};
  static Map<String, int> campaignPricing = {
    'FOLLOWERS': 100,
    'LIKES': 20,
    'VIEWS': 5,
    'COMMENTS': 50,
  };
  static Map<String, int> campaignRewards = {
    'FOLLOWERS': 80,
    'LIKES': 16,
    'VIEWS': 4,
    'COMMENTS': 40,
  };
  static int minCampaignQuantity = 10;
  static int maxCampaignQuantity = 100000;

  static List<Map<String, dynamic>> paymentMethods = <Map<String, dynamic>>[];
  static List<Map<String, dynamic>> contactLinks = <Map<String, dynamic>>[];
  static List<Map<String, dynamic>> levelDefinitions = <Map<String, dynamic>>[];

  static String get whatsappDisplayValue {
    final raw = whatsapp.trim();
    if (raw.isEmpty) return '';
    // WhatsApp Business "message" links are not phone numbers.
    if (RegExp(r'wa\.me\/message\/', caseSensitive: false).hasMatch(raw)) return 'WhatsApp Business';
    final matched = RegExp(r'wa\.me\/(\d+)', caseSensitive: false).firstMatch(raw);
    if (matched != null) return matched.group(1) ?? raw;
    final digits = raw.replaceAll(RegExp(r'[^0-9]'), '');
    return digits.isEmpty ? raw : digits;
  }

  static String get whatsappChatUrl {
    final raw = whatsapp.trim();
    if (raw.isEmpty) return '';
    if (raw.startsWith('https://') || raw.startsWith('http://')) return raw;
    if (raw.startsWith('wa.me/')) return 'https://$raw';
    final digits = raw.replaceAll(RegExp(r'[^0-9]'), '');
    return digits.isEmpty ? '' : 'https://wa.me/$digits';
  }

  static String get supportMailTo => email.trim().isEmpty ? '' : 'mailto:${email.trim()}';

  static String whatsappUrlWithText(String message) {
    final base = whatsappChatUrl;
    if (base.isEmpty) return '';
    final uri = Uri.tryParse(base);
    if (uri == null) return '';
    final nextParams = Map<String, String>.from(uri.queryParameters);
    nextParams['text'] = message;
    return uri.replace(queryParameters: nextParams).toString();
  }

  static int priceForCampaign(String type) => campaignPricing[type] ?? 0;
  static int rewardForCampaign(String type) => campaignRewards[type] ?? 0;

  static List<Map<String, dynamic>> get enabledPaymentMethods =>
      paymentMethods.where((item) => item['enabled'] == true).toList();

  static List<Map<String, dynamic>> get enabledContactLinks =>
      contactLinks.where((item) => item['enabled'] == true).toList();

  static List<Map<String, dynamic>> buildFallbackContactLinks() =>
      <Map<String, dynamic>>[
        if (whatsappDisplayValue.isNotEmpty)
          {
            'key': 'whatsapp',
            'label': 'WhatsApp',
            'value': whatsappDisplayValue,
            'enabled': true,
          },
        if (tiktokUrl.trim().isNotEmpty)
          {
            'key': 'tiktok',
            'label': 'TikTok',
            'value': tiktokUrl.trim(),
            'enabled': true,
          },
        if (instagramUrl.trim().isNotEmpty)
          {
            'key': 'instagram',
            'label': 'Instagram',
            'value': instagramUrl.trim(),
            'enabled': true,
          },
        if (facebookUrl.trim().isNotEmpty)
          {
            'key': 'facebook',
            'label': 'Facebook',
            'value': facebookUrl.trim(),
            'enabled': true,
          },
        if (email.trim().isNotEmpty)
          {
            'key': 'email',
            'label': 'Email',
            'value': email.trim(),
            'enabled': true,
          },
      ];

  static void applyClientConfig(Map<String, dynamic>? config) {
    if (config == null) return;

    final app = _map(config['app']);
    final features = _map(config['features']);
    final pricing = _map(config['campaignPricing']);
    final rewardMap = _map(config['campaignRewards']);
    final campaignRules = _map(config['campaignRules']);
    final payments = _map(config['payments']);
    final levels = _map(config['levels']);

    appName = _text(app['name'], appName);
    tagline = _text(app['tagline'], tagline);
    email = _text(app['supportEmail'], email);
    whatsapp = _text(app['whatsapp'], whatsapp);
    tiktokUrl = _text(app['tiktokUrl'], tiktokUrl);
    instagramUrl = _text(app['instagramUrl'], instagramUrl);
    facebookUrl = _text(app['facebookUrl'], facebookUrl);
    privacyUrl = _text(app['privacyUrl'], privacyUrl);
    termsUrl = _text(app['termsUrl'], termsUrl);
    downloadUrl = _text(app['downloadUrl'], downloadUrl);
    logoUrl = _text(app['logoUrl'], logoUrl);
    iconUrl = _text(app['iconUrl'], iconUrl);
    splashImageUrl = _text(app['splashImageUrl'], splashImageUrl);
    primaryColor = _text(app['primaryColor'], primaryColor);
    secondaryColor = _text(app['secondaryColor'], secondaryColor);
    socketUrl = _text(app['socketUrl'], socketUrl);

    enableGoogleLogin = _bool(features['enableGoogleLogin'], enableGoogleLogin);
    allowLegacyPasswordReset =
        _bool(features['allowLegacyPasswordReset'], allowLegacyPasswordReset);

    announcement = _map(app['announcement']);
    maintenance = _map(app['maintenance']);
    updates = _map(config['updates']);
    vip = _map(config['vip']);
    referralProgram = _map(config['referralProgram']);
    taskBonus = _map(config['taskBonus']);

    rewards = _map(config['rewards']);
    wheel = _map(config['wheel']);
    chest = _map(config['chest']);
    notifications = _map(config['notifications']);

    campaignPricing = {
      'FOLLOWERS': _int(pricing['FOLLOWERS'], campaignPricing['FOLLOWERS'] ?? 100),
      'LIKES': _int(pricing['LIKES'], campaignPricing['LIKES'] ?? 20),
      'VIEWS': _int(pricing['VIEWS'], campaignPricing['VIEWS'] ?? 5),
      'COMMENTS': _int(pricing['COMMENTS'], campaignPricing['COMMENTS'] ?? 50),
    };
    campaignRewards = {
      'FOLLOWERS': _int(rewardMap['FOLLOWERS'], campaignRewards['FOLLOWERS'] ?? 80),
      'LIKES': _int(rewardMap['LIKES'], campaignRewards['LIKES'] ?? 16),
      'VIEWS': _int(rewardMap['VIEWS'], campaignRewards['VIEWS'] ?? 4),
      'COMMENTS': _int(rewardMap['COMMENTS'], campaignRewards['COMMENTS'] ?? 40),
    };
    minCampaignQuantity = _int(campaignRules['minQuantity'], minCampaignQuantity);
    maxCampaignQuantity = _int(campaignRules['maxQuantity'], maxCampaignQuantity);

    final methods = payments['methods'];
    if (methods is List) {
      paymentMethods = methods
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
    }

    final links = app['contactLinks'];
    if (links is List) {
      contactLinks = links
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      if (contactLinks.isEmpty) contactLinks = buildFallbackContactLinks();
    } else {
      contactLinks = buildFallbackContactLinks();
    }

    final definitions = levels['definitions'];
    if (definitions is List) {
      levelDefinitions = definitions
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
    }
  }

  /// Applies `GET /api/public/site-contact` of whsto.com:
  /// `{ok, email, whatsapp, whatsapp_link, tiktok, instagram, facebook}`.
  /// An empty value means the owner hid that channel. Returns false (and
  /// changes nothing) for any other answer.
  static bool applySiteContact(Map<String, dynamic>? site) {
    if (site == null || site['ok'] != true) return false;
    String v(String k) => (site[k] ?? '').toString().trim();
    email = v('email');
    final link = v('whatsapp_link');
    whatsapp = link.isNotEmpty ? link : v('whatsapp');
    tiktokUrl = v('tiktok');
    instagramUrl = v('instagram');
    facebookUrl = v('facebook');
    contactLinks = buildFallbackContactLinks();
    return true;
  }

  static Map<String, dynamic> _map(dynamic value) {
    if (value is Map<String, dynamic>) return value;
    if (value is Map) return Map<String, dynamic>.from(value);
    return const <String, dynamic>{};
  }

  static String _text(dynamic value, String fallback) {
    final text = (value ?? '').toString().trim();
    return text.isEmpty ? fallback : text;
  }

  static bool _bool(dynamic value, bool fallback) {
    if (value is bool) return value;
    if (value == 'true' || value == '1' || value == 1) return true;
    if (value == 'false' || value == '0' || value == 0) return false;
    return fallback;
  }

  static int _int(dynamic value, int fallback) {
    return int.tryParse('${value ?? ''}') ?? fallback;
  }
}
