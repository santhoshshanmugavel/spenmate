package com.spencare.app.capture.model

enum class CaptureSource(val value: String) {
    ANDROID_NOTIFICATION("android_notification"),
    MANUAL("manual"),
}

data class CaptureEventPayload(
    val sourceRefId: String,
    val source: String,
    val packageName: String?,
    val notificationTitle: String?,
    val notificationBody: String?,
    val deviceReceivedAt: String?,
    val deviceFingerprint: String?,
    val deviceName: String?,
    val notificationAccessGranted: Boolean,
)

data class CaptureEventResponse(
    val ok: Boolean,
    val eventId: String?,
    val status: String?,
    val duplicate: Boolean,
    val ignored: Boolean,
    val recovered: Boolean = false,
    val error: String?,
)

data class RegisterDevicePayload(
    val deviceFingerprint: String,
    val deviceName: String,
    val notificationAccessGranted: Boolean,
    val smsPermissionGranted: Boolean,
)
