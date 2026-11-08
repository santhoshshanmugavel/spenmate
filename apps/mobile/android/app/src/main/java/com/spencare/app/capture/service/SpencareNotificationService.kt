package com.spencare.app.capture.service

import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import com.spencare.app.capture.outbox.CaptureOutbox
import com.spencare.app.capture.parser.NotificationParser
import com.spencare.app.capture.worker.EventUploadWorker
import java.util.concurrent.TimeUnit

/**
 * Core Android notification listener for Automatic Transaction Capture.
 *
 * Applies KNOWN_FINANCIAL_PACKAGES allowlist → OTP filter → financial classifier
 * before queueing anything via WorkManager. No notification text is logged or
 * stored unless it passes all three checks.
 *
 * IMPORTANT: BIND_NOTIFICATION_LISTENER_SERVICE requires a Special Permission
 * Declaration review before Google Play Store distribution.
 */
class SpencareNotificationService : NotificationListenerService() {

    companion object {
        private const val TAG = "SpencareNotifService"

        fun enqueueCapture(
            context: Context,
            sourceRefId: String,
            packageName: String?,
            title: String?,
            body: String?,
            deviceReceivedAt: String,
            deviceFingerprint: String?,
            deviceName: String?,
        ) {
            val inputData = Data.Builder()
                .putString(EventUploadWorker.KEY_SOURCE_REF_ID, sourceRefId)
                .putString(EventUploadWorker.KEY_PACKAGE_NAME, packageName)
                .putString(EventUploadWorker.KEY_TITLE, title)
                .putString(EventUploadWorker.KEY_BODY, body)
                .putString(EventUploadWorker.KEY_DEVICE_RECEIVED_AT, deviceReceivedAt)
                .putString(EventUploadWorker.KEY_DEVICE_FINGERPRINT, deviceFingerprint)
                .putString(EventUploadWorker.KEY_DEVICE_NAME, deviceName)
                .build()

            val workRequest = OneTimeWorkRequestBuilder<EventUploadWorker>()
                .setInputData(inputData)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30L, TimeUnit.SECONDS)
                .build()

            WorkManager.getInstance(context)
                .enqueueUniqueWork(
                    "capture_event_$sourceRefId",
                    ExistingWorkPolicy.KEEP,
                    workRequest,
                )
        }
    }

    override fun onCreate() {
        super.onCreate()
        for (entry in CaptureOutbox.from(applicationContext).pendingEntries()) {
            enqueueCapture(
                context = applicationContext,
                sourceRefId = entry.sourceRefId,
                packageName = entry.packageName,
                title = null,
                body = null,
                deviceReceivedAt = entry.deviceReceivedAt,
                deviceFingerprint = entry.deviceFingerprint,
                deviceName = entry.deviceName,
            )
            Log.d(TAG, "Re-enqueued recovered event (ref=${entry.sourceRefId})")
        }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        sbn ?: return

        val packageName = sbn.packageName ?: return
        val deviceReceivedAtMs = sbn.postTime
        val notification = sbn.notification ?: return
        val extras = notification.extras ?: return

        val title = extras.getCharSequence("android.title")?.toString()

        val bodyText = extras.getCharSequence("android.text")?.toString()
        val bodyBig = if (bodyText == null) extras.getCharSequence("android.bigText")?.toString() else null
        val bodyLines = if (bodyText == null && bodyBig == null)
            extras.getCharSequenceArray("android.textLines")
                ?.joinToString(" ") { it.toString() }
                ?.takeIf { it.isNotBlank() }
        else null
        val bodyMsg = if (bodyText == null && bodyBig == null && bodyLines == null)
            extras.getParcelableArray("android.messages")
                ?.lastOrNull()
                ?.let { (it as? android.os.Bundle)?.getString("text") }
        else null
        val body = bodyText ?: bodyBig ?: bodyLines ?: bodyMsg

        if (!NotificationParser.shouldCapture(packageName, title ?: "", body ?: "")) {
            return
        }

        val notificationKey = sbn.key ?: "$packageName:${sbn.id}"
        val sourceRefId = NotificationParser.buildSourceRefId(packageName, notificationKey, deviceReceivedAtMs)

        val deviceReceivedAtIso = java.time.Instant.ofEpochMilli(deviceReceivedAtMs)
            .atZone(java.time.ZoneId.of("UTC"))
            .format(java.time.format.DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        val deviceFingerprint = getDeviceFingerprint()
        val deviceModelName = android.os.Build.MODEL

        Log.d(TAG, "Queuing financial notification from $packageName (ref=$sourceRefId)")

        val persisted = CaptureOutbox.from(applicationContext).save(
            sourceRefId = sourceRefId,
            packageName = packageName,
            deviceReceivedAt = deviceReceivedAtIso,
            deviceFingerprint = deviceFingerprint,
            deviceName = deviceModelName,
        )
        if (!persisted) {
            Log.w(TAG, "Outbox write failed (ref=$sourceRefId)")
        }

        enqueueCapture(
            context = applicationContext,
            sourceRefId = sourceRefId,
            packageName = packageName,
            title = title,
            body = body,
            deviceReceivedAt = deviceReceivedAtIso,
            deviceFingerprint = deviceFingerprint,
            deviceName = deviceModelName,
        )
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {}

    private fun getDeviceFingerprint(): String {
        val prefs = applicationContext.getSharedPreferences("capture_device", Context.MODE_PRIVATE)
        return prefs.getString("fingerprint", null) ?: run {
            val fp = java.util.UUID.randomUUID().toString()
            prefs.edit().putString("fingerprint", fp).apply()
            fp
        }
    }
}
