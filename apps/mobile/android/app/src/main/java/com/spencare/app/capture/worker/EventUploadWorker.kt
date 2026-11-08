package com.spencare.app.capture.worker

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ListenableWorker
import androidx.work.WorkerParameters
import com.spencare.app.R
import com.spencare.app.capture.api.CaptureApiClient
import com.spencare.app.capture.api.HttpException
import com.spencare.app.capture.auth.SpencareCaptureAuth
import com.spencare.app.capture.model.CaptureEventPayload
import com.spencare.app.capture.model.CaptureSource
import com.spencare.app.capture.outbox.CaptureOutbox
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class EventUploadWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    companion object {
        const val KEY_SOURCE_REF_ID = "sourceRefId"
        const val KEY_PACKAGE_NAME = "packageName"
        const val KEY_TITLE = "title"
        const val KEY_BODY = "body"
        const val KEY_DEVICE_RECEIVED_AT = "deviceReceivedAt"
        const val KEY_DEVICE_FINGERPRINT = "deviceFingerprint"
        const val KEY_DEVICE_NAME = "deviceName"

        private const val TAG = "EventUploadWorker"
        private const val CAPTURE_REVIEW_CHANNEL_ID = "capture_review"
        private const val NOTIF_ID_BASE = 0x5C00

        internal fun retryDecision(e: Throwable, attemptCount: Int): ListenableWorker.Result =
            when {
                e is HttpException && e.code == 401 ->
                    if (attemptCount < 3) ListenableWorker.Result.retry()
                    else ListenableWorker.Result.failure()
                e is HttpException && (e.code == 400 || e.code == 422) ->
                    ListenableWorker.Result.failure()
                else ->
                    if (attemptCount < 3) ListenableWorker.Result.retry()
                    else ListenableWorker.Result.failure()
            }
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val sourceRefId = inputData.getString(KEY_SOURCE_REF_ID)
            ?: return@withContext Result.failure()

        Log.d(TAG, "doWork: start ref=$sourceRefId attempt=$runAttemptCount")

        val auth = SpencareCaptureAuth(applicationContext)
        val token = auth.getToken()
        if (token == null) {
            Log.w(TAG, "doWork: auth=null attempt=$runAttemptCount, holding in outbox")
            return@withContext Result.retry()
        }
        Log.d(TAG, "doWork: auth=ok attempt=$runAttemptCount")
        val apiClient = CaptureApiClient(getToken = { token })

        val payload = CaptureEventPayload(
            sourceRefId = sourceRefId,
            source = CaptureSource.ANDROID_NOTIFICATION.value,
            packageName = inputData.getString(KEY_PACKAGE_NAME),
            notificationTitle = inputData.getString(KEY_TITLE),
            notificationBody = inputData.getString(KEY_BODY),
            deviceReceivedAt = inputData.getString(KEY_DEVICE_RECEIVED_AT),
            deviceFingerprint = inputData.getString(KEY_DEVICE_FINGERPRINT),
            deviceName = inputData.getString(KEY_DEVICE_NAME),
            notificationAccessGranted = true,
        )

        val apiResult = apiClient.postCaptureEvent(payload)
        val workerResult = apiResult.fold(
            onSuccess = { response ->
                if (response.ok || response.duplicate || response.ignored || response.recovered) {
                    val outcome = when {
                        response.recovered -> "recovered"
                        response.duplicate -> "duplicate"
                        response.ignored -> "ignored"
                        else -> "extracted"
                    }
                    Log.d(TAG, "Event accepted: id=${response.eventId} outcome=$outcome")
                    if (outcome == "extracted") {
                        postCaptureReviewNotification(applicationContext, response.eventId)
                    }
                    Result.success()
                } else {
                    Log.w(TAG, "Server rejected event: ${response.error}")
                    Result.failure()
                }
            },
            onFailure = { e ->
                when {
                    e is HttpException && e.code == 401 ->
                        Log.w(TAG, "Auth failure (401), attempt ${runAttemptCount + 1}")
                    e is HttpException && (e.code == 400 || e.code == 422) ->
                        Log.w(TAG, "Permanent error (${e.code}), dropping event")
                    else ->
                        Log.w(TAG, "Transient failure (${e.message}), will retry")
                }
                retryDecision(e, runAttemptCount)
            }
        )

        if (workerResult !is ListenableWorker.Result.Retry) {
            CaptureOutbox.from(applicationContext).markDone(sourceRefId)
        }

        workerResult
    }

    private fun postCaptureReviewNotification(context: Context, eventId: String?) {
        try {
            // Deep link to capture inbox: triple-slash required by Expo Router.
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("spencare:///capture-inbox"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val notifId = NOTIF_ID_BASE + (eventId?.hashCode() ?: 0)
            val pending = PendingIntent.getActivity(
                context, notifId, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(context, CAPTURE_REVIEW_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("Transaction captured")
                .setContentText("Tap to review in Spencare")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setContentIntent(pending)
                .setAutoCancel(true)
                .build()
            NotificationManagerCompat.from(context).notify(notifId, notification)
        } catch (e: Exception) {
            Log.w(TAG, "Could not post capture review notification: ${e.message}")
        }
    }
}
