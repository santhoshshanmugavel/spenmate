package com.spencare.app.capture.auth

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Provides the Supabase access token for the capture upload worker.
 *
 * Tokens are written here by [com.spencare.app.capture.SpencareCaptureModule.setSession]
 * when the React Native JS layer signs in or refreshes (auth.tsx → captureModule.setSession).
 * Token refresh is handled exclusively by the JS layer; this class never calls the
 * refresh endpoint, which prevents refresh-token-rotation races.
 */
class SpencareCaptureAuth(private val context: Context) {

    companion object {
        private const val TAG = "SpencareCaptureAuth"
        // Keep in sync with SpencareCaptureModule.setSession / clearSession.
        internal const val PREFS_NAME = "capture_session"
        private const val KEY_ACCESS_TOKEN = "access_token"
        private const val KEY_EXPIRES_AT = "expires_at"
    }

    /**
     * Returns a valid access token, or null when there is no session or it is expired.
     * Returns null on expiry rather than refreshing — the worker will retry until the JS
     * layer opens the app and calls setSession with fresh tokens.
     */
    suspend fun getToken(): String? = withContext(Dispatchers.IO) {
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val accessToken = prefs.getString(KEY_ACCESS_TOKEN, null) ?: return@withContext null
            val expiresAt = prefs.getLong(KEY_EXPIRES_AT, 0L)
            if (expiresAt > 0L && System.currentTimeMillis() > expiresAt * 1000L) {
                Log.w(TAG, "Token expired; holding event until JS layer refreshes")
                return@withContext null
            }
            accessToken
        } catch (e: Exception) {
            Log.w(TAG, "getToken failed: ${e.javaClass.simpleName}")
            null
        }
    }
}
