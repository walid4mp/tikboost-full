package com.tikboost.wh.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build

/**
 * Single source of truth for the notification channels so that both the
 * activity and the messaging service create identical high-importance
 * channels (FCM falls back to a muted channel when the target channel is
 * missing — that is the classic cause of "sometimes no notification").
 */
object NotificationChannels {
    // The channel IDs are internal identifiers (never shown to users) and MUST stay equal to
    // FCM_ANDROID_CHANNEL_ID on the server (backend/src/services/fcm.service.js). They keep the
    // legacy "tikboostwh_" prefix on purpose so existing installations keep their channel (and the
    // user's sound/vibration choices) after the TIKBOZ rebrand. Only the visible names changed.
    const val GENERAL = "tikboostwh_general_v2"
    const val REMINDERS = "tikboostwh_reminders_v2"

    fun createAll(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val resId = context.resources.getIdentifier("notify", "raw", context.packageName)
        val soundUri = if (resId != 0) {
            Uri.parse("android.resource://${context.packageName}/$resId")
        } else null
        val audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        val manager = context.getSystemService(NotificationManager::class.java)

        val general = NotificationChannel(
            GENERAL, "إشعارات TIKBOZ", NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "الإشعارات المهمة من TIKBOZ"
            enableVibration(true)
            if (soundUri != null) setSound(soundUri, audioAttributes)
        }

        val reminders = NotificationChannel(
            REMINDERS, "تذكيرات TIKBOZ", NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "تذكير المستخدم بالعودة إلى TIKBOZ"
            enableVibration(true)
            if (soundUri != null) setSound(soundUri, audioAttributes)
        }

        manager.createNotificationChannel(general)
        manager.createNotificationChannel(reminders)
    }
}
