package com.spencare.app.capture.parser

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationParserTest {

    // ── OTP filter ────────────────────────────────────────────────────────────

    @Test fun `otp keyword detected`() {
        assertTrue(OtpFilter.containsOtp("OTP Alert", "Your OTP is 456789. Do not share."))
    }

    @Test fun `one time password detected`() {
        assertTrue(OtpFilter.containsOtp("", "One-time password: 123456"))
    }

    @Test fun `non-otp financial not detected`() {
        assertFalse(OtpFilter.containsOtp("", "Rs. 500 debited from your account"))
    }

    // ── Amount regex — shouldCapture golden paths ─────────────────────────────

    @Test fun `INR amount debit is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.android.mms", "HDFC Alert", "INR 1500 debited from your account XX4321"
        ))
    }

    @Test fun `Rs dot amount credit is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.android.mms", "ICICI Bank", "Rs. 500.00 credited to your account XX9876"
        ))
    }

    @Test fun `rupee symbol amount spent is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.swiggy.android", "Payment", "₹1250 spent at Swiggy. Avl bal Rs.24500"
        ))
    }

    @Test fun `Rs no-dot amount debited is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.android.mms", "SBI", "Rs 2000 debited. Avl Bal Rs 48000.00"
        ))
    }

    @Test fun `comma-separated amount is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.android.mms", "Axis Bank", "INR 1,500.00 debited from AC XX1234"
        ))
    }

    @Test fun `masked account number present is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.android.mms", "HDFC Bank", "Rs.300.00 debited from HDFC Bank A/c XX5678 at ZOMATO"
        ))
    }

    @Test fun `credit cashback is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "net.one97.paytm", "Paytm", "Cashback of Rs.50 credited to your Paytm wallet"
        ))
    }

    @Test fun `refund is FINANCIAL`() {
        assertTrue(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "Refund of INR 199 received in your account"
        ))
    }

    // ── OTP blocks even when financial-looking ────────────────────────────────

    @Test fun `OTP in body blocks even with amount`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "HDFC OTP", "Rs.500 OTP 123456 for transaction. Do not share."
        ))
    }

    @Test fun `verification code blocks`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "Verification code: 234567. Valid for 10 mins."
        ))
    }

    // ── FAILED classification ─────────────────────────────────────────────────

    @Test fun `failed transaction is not captured`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "Rs.500 transaction failed at POS terminal"
        ))
    }

    @Test fun `declined is not captured`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "INR 2000 transaction declined due to insufficient funds"
        ))
    }

    // ── Non-financial ─────────────────────────────────────────────────────────

    @Test fun `no amount no direction is non-financial`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "Your account statement is ready"
        ))
    }

    @Test fun `direction only without amount is non-financial`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "Transaction processed successfully"
        ))
    }

    @Test fun `amount only without direction is non-financial`() {
        assertFalse(NotificationParser.shouldCapture(
            "com.android.mms", "Alert", "Your Spencare premium costs INR 299 per month"
        ))
    }

    // ── Shell-notification body prefix (regression note) ─────────────────────

    @Test fun `android-prefixed body still matched`() {
        // Synthetic cmd-notification-post on Android 16 prepends "android: " to the body.
        // Real bank notifications do not have this prefix; this test documents the behaviour
        // and confirms the regex still matches even with the prefix present.
        assertTrue(NotificationParser.shouldCapture(
            "com.android.shell", "HDFC Alert", "android: INR 1500 debited"
        ))
    }
}
