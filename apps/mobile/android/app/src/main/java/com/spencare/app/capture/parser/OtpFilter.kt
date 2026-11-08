package com.spencare.app.capture.parser

/**
 * OTP detection filter — mirrors containsOtp() in
 * packages/domain/core/src/notificationParser.ts.
 *
 * Prevents OTP text from leaving the device. The server runs the same check
 * again. Any pattern removed here MUST be deployed server-side first.
 */
object OtpFilter {

    private val OTP_PATTERNS = listOf(
        Regex("\\botp\\b", RegexOption.IGNORE_CASE),
        Regex("\\bone.?time.?pass(?:word|code)?\\b", RegexOption.IGNORE_CASE),
        Regex("\\bpasscode\\b", RegexOption.IGNORE_CASE),
        Regex("\\bverification.?code\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdo not share\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdo not disclose\\b", RegexOption.IGNORE_CASE),
        Regex("\\bis your.{0,20}(?:otp|pin|code|password)\\b", RegexOption.IGNORE_CASE),
        Regex("\\b(?:otp|pin|code)\\s*:\\s*\\d{4,8}\\b", RegexOption.IGNORE_CASE),
        Regex("\\buse\\s+\\d{4,8}\\s+(?:to|as)\\b", RegexOption.IGNORE_CASE),
    )

    fun containsOtp(text: String): Boolean = OTP_PATTERNS.any { it.containsMatchIn(text) }

    fun containsOtp(title: String, body: String): Boolean =
        containsOtp("$title\n$body")
}
