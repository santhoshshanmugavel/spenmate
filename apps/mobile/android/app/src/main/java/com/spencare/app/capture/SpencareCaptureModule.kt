package com.spencare.app.capture

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.text.TextUtils
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.spencare.app.capture.auth.SpencareCaptureAuth
import com.spencare.app.capture.service.SpencareNotificationService

/**
 * React Native native module that exposes capture-service controls to the JS layer.
 * Registered in SpencareCapturePackage and added to MainApplication.getPackages().
 */
class SpencareCaptureModule(
    reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    override fun getName() = "SpencareCaptureModule"

    /**
     * Returns true if this app has been granted Notification Listener access.
     * The user grants this in Settings → Apps → Special app access → Notification access.
     */
    @ReactMethod
    fun isNotificationAccessGranted(promise: Promise) {
        try {
            val pkgName = reactApplicationContext.packageName
            val flat = Settings.Secure.getString(
                reactApplicationContext.contentResolver,
                "enabled_notification_listeners",
            )
            val granted = !TextUtils.isEmpty(flat) && flat.split(":").any { component ->
                val cn = ComponentName.unflattenFromString(component)
                cn != null && pkgName == cn.packageName
            }
            promise.resolve(granted)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    /**
     * Enables the SpencareNotificationService component.
     * Must be called after the user grants notification access; harmless to
     * call multiple times (DONT_KILL_APP prevents a process restart).
     */
    @ReactMethod
    fun enableCaptureService(promise: Promise) {
        try {
            val component = ComponentName(
                reactApplicationContext,
                SpencareNotificationService::class.java,
            )
            reactApplicationContext.packageManager.setComponentEnabledSetting(
                component,
                android.content.pm.PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                android.content.pm.PackageManager.DONT_KILL_APP,
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("ENABLE_FAILED", e.message)
        }
    }

    /**
     * Opens the system Notification Listener Settings screen so the user can
     * grant Spencare access.
     */
    @ReactMethod
    fun openNotificationListenerSettings(promise: Promise) {
        try {
            val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            reactApplicationContext.startActivity(intent)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("OPEN_FAILED", e.message)
        }
    }

    /**
     * Writes the authenticated Supabase session to [SpencareCaptureAuth.PREFS_NAME] so
     * that the upload worker can obtain a Bearer token without reading expo-secure-store.
     * Called from auth.tsx after every sign-in and token refresh.
     */
    @ReactMethod
    fun setSession(accessToken: String, refreshToken: String, expiresAt: Double, promise: Promise) {
        try {
            reactApplicationContext.getSharedPreferences(
                SpencareCaptureAuth.PREFS_NAME, Context.MODE_PRIVATE,
            ).edit()
                .putString("access_token", accessToken)
                .putString("refresh_token", refreshToken)
                .putLong("expires_at", expiresAt.toLong())
                .apply()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("SESSION_WRITE_FAILED", e.message)
        }
    }

    /**
     * Clears the capture session. Called from auth.tsx on sign-out or failed refresh.
     */
    @ReactMethod
    fun clearSession(promise: Promise) {
        try {
            reactApplicationContext.getSharedPreferences(
                SpencareCaptureAuth.PREFS_NAME, Context.MODE_PRIVATE,
            ).edit().clear().apply()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("SESSION_CLEAR_FAILED", e.message)
        }
    }
}
