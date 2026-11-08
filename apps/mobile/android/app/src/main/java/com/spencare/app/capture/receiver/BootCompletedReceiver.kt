package com.spencare.app.capture.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.spencare.app.capture.outbox.CaptureOutbox
import com.spencare.app.capture.service.SpencareNotificationService

/**
 * Re-enqueues pending outbox events after device reboot.
 * WorkManager reschedules its own committed jobs; this covers the narrow gap
 * where events reached the outbox but the WorkManager enqueue did not complete.
 */
class BootCompletedReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val appContext = context.applicationContext
        val pending = CaptureOutbox.from(appContext).pendingEntries()
        if (pending.isEmpty()) return
        Log.d(TAG, "Boot recovery: re-enqueuing ${pending.size} pending event(s)")
        for (entry in pending) {
            SpencareNotificationService.enqueueCapture(
                context = appContext,
                sourceRefId = entry.sourceRefId,
                packageName = entry.packageName,
                title = null,
                body = null,
                deviceReceivedAt = entry.deviceReceivedAt,
                deviceFingerprint = entry.deviceFingerprint,
                deviceName = entry.deviceName,
            )
        }
    }

    companion object {
        private const val TAG = "BootCompletedReceiver"
    }
}
