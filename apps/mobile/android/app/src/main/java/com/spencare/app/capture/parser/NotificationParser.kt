package com.spencare.app.capture.parser

import android.util.Log
import com.spencare.app.capture.model.CaptureEventPayload
import com.spencare.app.capture.model.CaptureSource
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * On-device notification classifier and pre-filter.
 * Mirrors the classification logic in notificationParser.ts.
 * Financial extraction (amounts, merchants) happens server-side only.
 */
object NotificationParser {

    private val KNOWN_FINANCIAL_PACKAGES = setOf(
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
        "com.android.mms",
        "com.phonepe.app",
        "net.one97.paytm",
        "com.google.android.apps.nbu.paisa.user",
        "in.amazon.mShop.android.shopping",
        "com.mobikwik_new",
        "com.dreamplug.androidapp",
        "com.snapwork.hdfc",
        "com.isgec.iMobile",
        "com.snapwork.HDFCBank",
        "com.hdfcbank.payzapp",
        "com.hdfcbank.android.now",
        "com.csam.icici.bank.imobile",
        "com.axis.mobile",
        "com.kotak.mahindra.kotak",
        "com.sbi.SBIFreedomPlus",
        "com.sbi.upi",
        "com.idfcfirstbank.optimus",
        "com.freecharge.android",
        "com.swiggy.android",
        "app.zomato",
    )

    private val DEBIT_PATTERNS = listOf(
        Regex("\\bdebited\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdebit\\b", RegexOption.IGNORE_CASE),
        Regex("\\bspent\\b", RegexOption.IGNORE_CASE),
        Regex("\\bpaid\\b", RegexOption.IGNORE_CASE),
        Regex("\\bcharged\\b", RegexOption.IGNORE_CASE),
        Regex("\\byou paid\\b", RegexOption.IGNORE_CASE),
        Regex("\\bwithdrawn?\\b", RegexOption.IGNORE_CASE),
        Regex("\\bpurchase(?:d|s)?\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdeducted\\b", RegexOption.IGNORE_CASE),
        Regex("\\btransferred\\s+to\\b", RegexOption.IGNORE_CASE),
        Regex("\\btransact(?:ed|ing)\\b", RegexOption.IGNORE_CASE), // verb forms only — NOT "Transaction" noun in alert subjects
        Regex("\\bused\\b", RegexOption.IGNORE_CASE),
        Regex("\\bauthori[sz]ed?\\b", RegexOption.IGNORE_CASE),
    )

    private val CREDIT_PATTERNS = listOf(
        Regex("\\bcredited\\b", RegexOption.IGNORE_CASE),
        Regex("\\bcredit\\b", RegexOption.IGNORE_CASE),
        Regex("\\breceived\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdeposited\\b", RegexOption.IGNORE_CASE),
        Regex("\\brefund\\b", RegexOption.IGNORE_CASE),
        Regex("\\bcashback\\b", RegexOption.IGNORE_CASE),
        Regex("\\btransferred\\s+from\\b", RegexOption.IGNORE_CASE),
    )

    private val AMOUNT_RE = Regex(
        "(?:[₹]|Rs\\.?|INR|USD|\\$|EUR)\\s?[\\d,]+(?:\\.\\d{1,2})?",
        RegexOption.IGNORE_CASE
    )

    private val FAILED_PATTERNS = listOf(
        Regex("\\bfailed\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdeclined\\b", RegexOption.IGNORE_CASE),
        Regex("\\bunsuccessful\\b", RegexOption.IGNORE_CASE),
        Regex("\\breversed\\b", RegexOption.IGNORE_CASE),
    )

    enum class Classification { FINANCIAL, OTP, FAILED, NON_FINANCIAL }

    data class ClassificationResult(
        val classification: Classification,
        val isKnownFinancialApp: Boolean,
    )

    fun classify(packageName: String, title: String, body: String): ClassificationResult {
        val combined = "$title\n$body"
        val isKnown = KNOWN_FINANCIAL_PACKAGES.contains(packageName)

        if (OtpFilter.containsOtp(combined)) {
            return ClassificationResult(Classification.OTP, isKnown)
        }
        if (FAILED_PATTERNS.any { it.containsMatchIn(combined) }) {
            return ClassificationResult(Classification.FAILED, isKnown)
        }

        val hasAmount = AMOUNT_RE.containsMatchIn(combined)
        val hasDirection = DEBIT_PATTERNS.any { it.containsMatchIn(combined) } ||
                CREDIT_PATTERNS.any { it.containsMatchIn(combined) }

        Log.d("SpencareClassify", "pkg=$packageName isKnown=$isKnown hasAmount=$hasAmount hasDirection=$hasDirection bodyLen=${body.length}")

        return if (hasAmount && hasDirection) {
            ClassificationResult(Classification.FINANCIAL, isKnown)
        } else {
            ClassificationResult(Classification.NON_FINANCIAL, isKnown)
        }
    }

    fun shouldCapture(packageName: String, title: String, body: String): Boolean {
        if (OtpFilter.containsOtp(title, body)) return false
        return classify(packageName, title, body).classification == Classification.FINANCIAL
    }

    fun buildSourceRefId(
        packageName: String,
        notificationKey: String,
        deviceReceivedAtMs: Long,
    ): String {
        val input = "$packageName|$notificationKey|$deviceReceivedAtMs"
        val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun buildPayload(
        packageName: String,
        title: String?,
        body: String?,
        notificationKey: String,
        deviceReceivedAtMs: Long,
        deviceFingerprint: String,
        deviceName: String,
        notificationAccessGranted: Boolean,
    ): CaptureEventPayload {
        val sourceRefId = buildSourceRefId(packageName, notificationKey, deviceReceivedAtMs)
        val isoTimestamp = Instant.ofEpochMilli(deviceReceivedAtMs)
            .atZone(ZoneId.of("UTC"))
            .format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        return CaptureEventPayload(
            sourceRefId = sourceRefId,
            source = CaptureSource.ANDROID_NOTIFICATION.value,
            packageName = packageName,
            notificationTitle = title,
            notificationBody = body,
            deviceReceivedAt = isoTimestamp,
            deviceFingerprint = deviceFingerprint,
            deviceName = deviceName,
            notificationAccessGranted = notificationAccessGranted,
        )
    }
}
