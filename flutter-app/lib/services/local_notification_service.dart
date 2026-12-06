import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:timezone/data/latest.dart' as tz;
import 'package:timezone/timezone.dart' as tz;

// NOTE: the channel ids below are internal identifiers and intentionally keep the legacy
// `tikboostwh_` prefix: they must match NotificationChannels.kt and the server's
// FCM_ANDROID_CHANNEL_ID so existing installations keep their channel after the TIKBOZ rebrand.
// Only the user-visible channel names/descriptions use the new brand.
class LocalNotificationService {
  LocalNotificationService._();
  static final instance = LocalNotificationService._();
  final FlutterLocalNotificationsPlugin plugin =
      FlutterLocalNotificationsPlugin();

  Future<void> initialize() async {
    tz.initializeTimeZones();
    const android = AndroidInitializationSettings('@mipmap/ic_launcher');
    const settings = InitializationSettings(android: android);
    await plugin.initialize(settings);

    final androidPlugin = plugin
        .resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin>();

    await androidPlugin?.requestNotificationsPermission();

    // The channel is also created natively so FCM can use the same channel
    // while the app is fully closed.
    await androidPlugin?.createNotificationChannel(
      const AndroidNotificationChannel(
        'tikboostwh_general_v2',
        'إشعارات TIKBOZ',
        description: 'الإشعارات المهمة من TIKBOZ',
        importance: Importance.high,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('notify'),
        enableVibration: true,
      ),
    );

    await androidPlugin?.createNotificationChannel(
      const AndroidNotificationChannel(
        'tikboostwh_reminders_v2',
        'تذكيرات TIKBOZ',
        description: 'تذكير المستخدم بالعودة إلى TIKBOZ',
        importance: Importance.defaultImportance,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('notify'),
        enableVibration: true,
      ),
    );
  }

  Future<void> show(String title, String body) async {
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        'tikboostwh_general_v2',
        'إشعارات TIKBOZ',
        channelDescription: 'الإشعارات المهمة من TIKBOZ',
        importance: Importance.high,
        priority: Priority.high,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('notify'),
        enableVibration: true,
      ),
    );

    await plugin.show(
      DateTime.now().millisecondsSinceEpoch ~/ 1000,
      title,
      body,
      details,
    );
  }

  Future<void> scheduleReminder({int hours = 24}) async {
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        'tikboostwh_reminders_v2',
        'تذكيرات TIKBOZ',
        channelDescription: 'تذكير المستخدم بالعودة إلى TIKBOZ',
        importance: Importance.defaultImportance,
        priority: Priority.defaultPriority,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('notify'),
        enableVibration: true,
      ),
    );

    final when =
        tz.TZDateTime.now(tz.local).add(Duration(hours: hours));

    await plugin.zonedSchedule(
      8001,
      'اشتقنا لك في TIKBOZ 👋',
      'عد للتطبيق واجمع نقاطك وأكمل مهامك اليومية.',
      when,
      details,
      androidScheduleMode: AndroidScheduleMode.inexactAllowWhileIdle,
      uiLocalNotificationDateInterpretation:
          UILocalNotificationDateInterpretation.absoluteTime,
      matchDateTimeComponents: null,
    );
  }
}
