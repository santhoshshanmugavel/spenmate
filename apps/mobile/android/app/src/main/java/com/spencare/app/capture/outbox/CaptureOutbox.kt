package com.spencare.app.capture.outbox

import android.content.Context
import android.content.SharedPreferences

/**
 * SharedPreferences-backed outbox for pending capture events.
 * save() uses commit() (synchronous) to survive process death between
 * notification receipt and WorkManager enqueue.
 *
 * shortcut: flat string serialization; upgrade to Room if multi-table
 * queries or migration paths are needed.
 */
class CaptureOutbox(private val prefs: SharedPreferences) {

    fun save(
        sourceRefId: String,
        packageName: String?,
        deviceReceivedAt: String,
        deviceFingerprint: String?,
        deviceName: String?,
    ): Boolean =
        prefs.edit()
            .putString(
                prefKey(sourceRefId),
                "$packageName$SEP$deviceReceivedAt$SEP$deviceFingerprint$SEP$deviceName",
            )
            .commit()

    fun markDone(sourceRefId: String) {
        prefs.edit().remove(prefKey(sourceRefId)).apply()
    }

    fun pendingEntries(): List<PendingEntry> =
        prefs.all.entries.mapNotNull { (key, value) ->
            if (!key.startsWith(PREFIX)) return@mapNotNull null
            val parts = (value as? String)?.split(SEP) ?: return@mapNotNull null
            if (parts.size < 4) return@mapNotNull null
            val deviceReceivedAt = parts[1].takeIf { it != "null" } ?: return@mapNotNull null
            PendingEntry(
                sourceRefId = key.removePrefix(PREFIX),
                packageName = parts[0].takeIf { it != "null" },
                deviceReceivedAt = deviceReceivedAt,
                deviceFingerprint = parts[2].takeIf { it != "null" },
                deviceName = parts[3].takeIf { it != "null" },
            )
        }

    data class PendingEntry(
        val sourceRefId: String,
        val packageName: String?,
        val deviceReceivedAt: String,
        val deviceFingerprint: String?,
        val deviceName: String?,
    )

    private fun prefKey(sourceRefId: String) = "$PREFIX$sourceRefId"

    companion object {
        const val PREFS_NAME = "capture_outbox"
        const val PREFIX = "pending_"
        private const val SEP = "|"

        fun from(context: Context): CaptureOutbox =
            CaptureOutbox(context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE))
    }
}
