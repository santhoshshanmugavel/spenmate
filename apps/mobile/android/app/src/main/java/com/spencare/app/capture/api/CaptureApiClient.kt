package com.spencare.app.capture.api

import com.spencare.app.capture.model.CaptureEventPayload
import com.spencare.app.capture.model.CaptureEventResponse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class CaptureApiClient(
    private val getToken: suspend () -> String?,
    private val baseUrl: String = BASE_URL,
    private val openConnection: (url: String) -> HttpURLConnection = { url ->
        URL(url).openConnection() as HttpURLConnection
    },
) {

    companion object {
        const val BASE_URL = "https://spencare.vercel.app"

        internal fun buildRequestBody(payload: CaptureEventPayload): Map<String, Any?> {
            val map = mutableMapOf<String, Any?>()
            map["sourceRefId"] = payload.sourceRefId
            map["source"] = payload.source
            payload.packageName?.let { map["packageName"] = it }
            payload.notificationTitle?.let { map["notificationTitle"] = it }
            payload.notificationBody?.let { map["notificationBody"] = it }
            payload.deviceReceivedAt?.let { map["deviceReceivedAt"] = it }
            // Note: deviceFingerprint maps to "deviceRegistrationId" on the server.
            payload.deviceFingerprint?.let { map["deviceRegistrationId"] = it }
            payload.deviceName?.let { map["deviceName"] = it }
            map["notificationAccessGranted"] = payload.notificationAccessGranted
            return map
        }
    }

    suspend fun postCaptureEvent(payload: CaptureEventPayload): Result<CaptureEventResponse> =
        withContext(Dispatchers.IO) {
            val token = getToken() ?: return@withContext Result.failure(
                IllegalStateException("Not authenticated.")
            )
            try {
                val json = JSONObject()
                buildRequestBody(payload).forEach { (k, v) ->
                    if (v != null) json.put(k, v)
                }
                val response = postJson("$baseUrl/api/capture/event", json.toString(), token)
                val result = JSONObject(response)
                Result.success(
                    CaptureEventResponse(
                        ok = result.optBoolean("ok", false),
                        eventId = result.optString("eventId").takeIf { it.isNotEmpty() && it != "null" },
                        status = result.optString("status").takeIf { it.isNotEmpty() },
                        duplicate = result.optBoolean("duplicate", false),
                        ignored = result.optBoolean("ignored", false),
                        recovered = result.optBoolean("recovered", false),
                        error = result.optString("error").takeIf { it.isNotEmpty() && it != "null" },
                    )
                )
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    private fun postJson(urlString: String, body: String, bearerToken: String): String {
        val conn = openConnection(urlString)
        conn.apply {
            requestMethod = "POST"
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Authorization", "Bearer $bearerToken")
            doOutput = true
            connectTimeout = 15_000
            readTimeout = 30_000
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
        val code = conn.responseCode
        if (code in 200..299) {
            return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        }
        val errorBody = conn.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        throw HttpException(code, errorBody)
    }
}

class HttpException(val code: Int, val body: String) : Exception("HTTP $code: $body")
