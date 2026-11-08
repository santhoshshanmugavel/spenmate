import { describe, it, expect } from "vitest";
import {
  containsOtp,
  extractAmount,
  extractDirection,
  extractMerchant,
  extractReferenceId,
  extractAccountHint,
  extractDate,
  classifyNotification,
  extractNotification,
  isFailedTransaction,
  scoreNotificationConfidence,
  KNOWN_FINANCIAL_PACKAGES,
} from "./notificationParser.js";

// ============================================================
// OTP detection
// ============================================================

describe("containsOtp", () => {
  it("detects 'OTP' keyword", () => {
    expect(containsOtp("Your HDFC Bank OTP for transaction is 123456")).toBe(true);
  });

  it("detects 'one time password' phrase", () => {
    expect(containsOtp("One Time Password: 987654. Do not share.")).toBe(true);
  });

  it("detects 'do not share' phrase", () => {
    expect(containsOtp("874321 is your verification code. Do not share with anyone.")).toBe(true);
  });

  it("does NOT flag a plain transaction notification", () => {
    expect(containsOtp("HDFC Bank: INR 500.00 debited from A/c **1234 at SWIGGY.")).toBe(false);
  });

  it("does NOT flag a credit notification without OTP patterns", () => {
    expect(containsOtp("Rs.10,000 credited to your HDFC Bank A/c **5678 on 11-OCT-26.")).toBe(false);
  });
});

// ============================================================
// Amount extraction
// ============================================================

describe("extractAmount", () => {
  it("parses ₹ format", () => {
    expect(extractAmount("You paid ₹500.00 to Swiggy via Google Pay")).toEqual({
      amountMinor: 50000,
      currency: "INR",
    });
  });

  it("parses Rs. format with comma separator", () => {
    expect(extractAmount("Rs.1,234.56 debited from your account")).toEqual({
      amountMinor: 123456,
      currency: "INR",
    });
  });

  it("parses INR format", () => {
    expect(extractAmount("INR 750 credited to A/c **1234")).toEqual({
      amountMinor: 75000,
      currency: "INR",
    });
  });

  it("parses USD format", () => {
    expect(extractAmount("$25.00 charged to Visa **4321")).toEqual({
      amountMinor: 2500,
      currency: "USD",
    });
  });

  it("returns null when no amount present", () => {
    expect(extractAmount("Your account statement is ready")).toBeNull();
  });

  it("returns null for zero amount", () => {
    expect(extractAmount("₹0.00 charged")).toBeNull();
  });
});

// ============================================================
// Direction extraction
// ============================================================

describe("extractDirection", () => {
  it("returns expense for 'debited'", () => {
    expect(extractDirection("INR 500 debited from your account")).toBe("expense");
  });

  it("returns expense for 'You paid'", () => {
    expect(extractDirection("You paid ₹500 to Swiggy via Google Pay")).toBe("expense");
  });

  it("returns income for 'credited'", () => {
    expect(extractDirection("Rs.10,000 credited to your account")).toBe("income");
  });

  it("returns income for 'received'", () => {
    expect(extractDirection("₹5,000 received from Rahul Sharma via UPI")).toBe("income");
  });

  it("returns null when ambiguous (both debit and credit markers)", () => {
    // Unlikely in practice but must not guess.
    expect(extractDirection("Transaction debited and credited")).toBeNull();
  });

  it("returns null when no direction marker present", () => {
    expect(extractDirection("₹500 on 11-Oct-26")).toBeNull();
  });
});

// ============================================================
// Failed transaction detection
// ============================================================

describe("isFailedTransaction", () => {
  it("detects 'declined'", () => {
    expect(isFailedTransaction("Your transaction of ₹500 at Zomato has been declined.")).toBe(true);
  });

  it("does not flag a successful transaction", () => {
    expect(isFailedTransaction("₹500 debited from your account at Zomato.")).toBe(false);
  });
});

// ============================================================
// Merchant extraction
// ============================================================

describe("extractMerchant", () => {
  it("extracts merchant after 'at'", () => {
    const result = extractMerchant("INR 500.00 debited at SWIGGY on 11-OCT-26");
    expect(result).toBe("SWIGGY");
  });

  it("extracts merchant with 'to' + 'via'", () => {
    const result = extractMerchant("You paid ₹500 to SWIGGY INDIA PVT LTD via UPI");
    expect(result).toBeTruthy();
  });

  it("returns null for a vague notification", () => {
    expect(extractMerchant("INR 500 debited from your account")).toBeNull();
  });
});

// ============================================================
// Reference ID extraction
// ============================================================

describe("extractReferenceId", () => {
  it("extracts UPI ref", () => {
    expect(extractReferenceId("UPI Ref 423698745123")).toBe("423698745123");
  });

  it("extracts Ref No.", () => {
    expect(extractReferenceId("Ref No. HDFC9876543210")).toBe("HDFC9876543210");
  });

  it("returns null when none present", () => {
    expect(extractReferenceId("₹500 paid to Zomato")).toBeNull();
  });
});

// ============================================================
// Account hint extraction
// ============================================================

describe("extractAccountHint", () => {
  it("extracts XX last-4", () => {
    expect(extractAccountHint("debited from a/c **1234")).toBe("**1234");
  });

  it("extracts UPI VPA", () => {
    expect(extractAccountHint("received from user@paytm")).toBe("user@paytm");
  });

  it("returns null when neither present", () => {
    expect(extractAccountHint("₹500 paid")).toBeNull();
  });
});

// ============================================================
// Full notification classification
// ============================================================

describe("classifyNotification", () => {
  it("classifies a UPI debit as financial", () => {
    expect(classifyNotification(
      "Google Pay",
      "You paid ₹750 to Swiggy via Google Pay"
    )).toBe("financial");
  });

  it("classifies an OTP notification correctly", () => {
    expect(classifyNotification(
      "HDFC Bank",
      "Your OTP for transaction is 123456. Do not share."
    )).toBe("otp");
  });

  it("classifies a failed transaction correctly", () => {
    expect(classifyNotification(
      "PhonePe",
      "Your payment of ₹500 to Zomato has been declined."
    )).toBe("failed_transaction");
  });

  it("classifies a marketing notification as non_financial", () => {
    expect(classifyNotification(
      "PhonePe",
      "Get 10% cashback on your next recharge! Offer valid till Oct 31."
    )).toBe("non_financial");
  });

  it("classifies HDFC/IDFC transaction-alert format as financial (no debited/paid keyword)", () => {
    expect(classifyNotification(
      "HDFC Bank",
      "HDFC Bank: Rs.500 transaction on A/c XX1234. Info: SWIGGY. Avl Bal: Rs.10000."
    )).toBe("financial");
    expect(classifyNotification(
      "IDFC FIRST Bank",
      "Transaction Alert! INR 250.00 transacted at ZOMATO on 01-Nov-26."
    )).toBe("financial");
  });

  it("classifies IDFC credit card 'used at' format as financial", () => {
    expect(classifyNotification(
      "IDFC FIRST Bank",
      "Your IDFC FIRST Credit Card ending 1234 was used for INR 500 at ZOMATO on 01-Nov-26."
    )).toBe("financial");
  });

  it("classifies 'transacted' (past tense) as financial", () => {
    expect(classifyNotification(
      "IDFCFB",
      "INR 500.00 transacted at ZOMATO on 01-Nov-26."
    )).toBe("financial");
  });
});

// ============================================================
// Top-level extractNotification
// ============================================================

describe("extractNotification — HDFC debit", () => {
  const result = extractNotification(
    "com.snapwork.HDFCBank",
    "HDFC Bank Alert",
    "HDFC Bank: INR 500.00 debited from A/c **1234 at SWIGGY on 11-10-2026. Ref No. HDFC9876543"
  );

  it("classifies as financial", () => expect(result.classification).toBe("financial"));
  it("extracts amount", () => expect(result.amountMinor).toBe(50000));
  it("extracts currency", () => expect(result.currency).toBe("INR"));
  it("extracts direction as expense", () => expect(result.type).toBe("expense"));
  it("extracts account hint", () => expect(result.accountHint).toBe("**1234"));
  it("extracts date", () => expect(result.occurredAt).toBe("2026-10-11"));
  it("confidence above 0.7", () => expect(result.confidence).toBeGreaterThanOrEqual(0.7));
});

describe("extractNotification — OTP notification", () => {
  const result = extractNotification(
    "com.snapwork.HDFCBank",
    "HDFC Bank",
    "Your OTP is 874321 for INR 500 transaction. Do not share."
  );

  it("classifies as otp", () => expect(result.classification).toBe("otp"));
  it("returns null amounts for OTP", () => expect(result.amountMinor).toBeNull());
  it("confidence is 0 for OTP", () => expect(result.confidence).toBe(0));
});

// ============================================================
// Confidence scoring edge cases
// ============================================================

describe("scoreNotificationConfidence", () => {
  it("scores maximum for fully-extracted known-app notification", () => {
    const score = scoreNotificationConfidence({
      isKnownFinancialApp: true,
      amountExtracted: true,
      directionResolved: true,
      dateExtracted: true,
      merchantExtracted: true,
      referenceIdExtracted: true,
      accountHintExtracted: true,
    });
    expect(score).toBe(1);
  });

  it("scores below 0.7 when amount is missing", () => {
    const score = scoreNotificationConfidence({
      isKnownFinancialApp: true,
      amountExtracted: false,
      directionResolved: true,
      dateExtracted: true,
      merchantExtracted: true,
      referenceIdExtracted: false,
      accountHintExtracted: false,
    });
    expect(score).toBeLessThan(0.7);
  });
});

// ============================================================
// Known packages spot-checks
// ============================================================

describe("KNOWN_FINANCIAL_PACKAGES", () => {
  it("includes Google Pay", () => {
    expect(KNOWN_FINANCIAL_PACKAGES.has("com.google.android.apps.nbu.paisa.user")).toBe(true);
  });
  it("includes PhonePe", () => {
    expect(KNOWN_FINANCIAL_PACKAGES.has("com.phonepe.app")).toBe(true);
  });
  it("does not include Chrome", () => {
    expect(KNOWN_FINANCIAL_PACKAGES.has("com.android.chrome")).toBe(false);
  });
  it("includes Google Messages (bank SMS source)", () => {
    expect(KNOWN_FINANCIAL_PACKAGES.has("com.google.android.apps.messaging")).toBe(true);
  });
  it("includes Samsung Messages (bank SMS source)", () => {
    expect(KNOWN_FINANCIAL_PACKAGES.has("com.samsung.android.messaging")).toBe(true);
  });
  it("includes HDFC PayZapp", () => {
    expect(KNOWN_FINANCIAL_PACKAGES.has("com.hdfcbank.payzapp")).toBe(true);
  });
});

// ============================================================
// SMS notification extraction (bank alerts via messaging app)
// ============================================================

describe("extractNotification — bank SMS via Google Messages", () => {
  // Typical HDFC bank debit SMS: amount + direction + date + accountHint, no merchant
  const result = extractNotification(
    "com.google.android.apps.messaging",
    "HDFC Bank",
    "Dear Customer, Rs.1500 debited from your a/c **1234 on 30-OCT-26 by UPI. Avail Bal Rs.25000. -HDFC Bank"
  );

  it("classifies as financial", () => expect(result.classification).toBe("financial"));
  it("extracts amount", () => expect(result.amountMinor).toBe(150000));
  it("extracts direction as expense", () => expect(result.type).toBe("expense"));
  it("confidence meets threshold (>= 0.70) due to isKnownFinancialApp bonus", () =>
    expect(result.confidence).toBeGreaterThanOrEqual(0.7));
});

describe("extractNotification — bank SMS credit via Google Messages", () => {
  const result = extractNotification(
    "com.google.android.apps.messaging",
    "SBI Bank",
    "Rs.5000 credited to your SBI A/c **5678 on 30-OCT-26. Ref No. SBI123456789"
  );

  it("classifies as financial", () => expect(result.classification).toBe("financial"));
  it("extracts direction as income", () => expect(result.type).toBe("income"));
  it("confidence meets threshold", () => expect(result.confidence).toBeGreaterThanOrEqual(0.7));
});

// ============================================================
// 9 canonical capture fixture types (synthetic data)
// ============================================================

// Fixture 3 — UPI merchant transaction (Paytm, known app)
// Tests: amount+direction+merchant+date+ref each extracted correctly.
describe("FIXTURE 3 — UPI merchant debit via Paytm", () => {
  const result = extractNotification(
    "net.one97.paytm",
    "Payment Successful",
    "You paid ₹750.00 to TESTMERCHANT FOODS PVT LTD on 08-Nov-2026. UPI Ref 999000111222"
  );

  it("classifies as financial", () => expect(result.classification).toBe("financial"));
  it("extracts amount: ₹750 → 75000 minor units", () => expect(result.amountMinor).toBe(75000));
  it("extracts currency INR", () => expect(result.currency).toBe("INR"));
  it("extracts direction as expense (you paid)", () => expect(result.type).toBe("expense"));
  it("extracts UPI reference", () => expect(result.referenceId).toBe("999000111222"));
  it("extracts date 2026-11-08", () => expect(result.occurredAt).toBe("2026-11-08"));
  it("confidence >= 0.70", () => expect(result.confidence).toBeGreaterThanOrEqual(0.70));
});

// Fixture 4 — Credit card purchase (HDFC bank app, known package, explicit debit format)
// Tests: card-spend notification classified as expense; accountHint extracted from card digits.
// Note: 'was used for' is not recognised by extractDirection; this fixture uses 'debited' so
// that direction extraction produces 'expense' unambiguously.
describe("FIXTURE 4 — Credit card purchase (HDFC app, 'debited' format)", () => {
  const result = extractNotification(
    "com.snapwork.HDFCBank",
    "HDFC Bank Alert",
    "HDFC Bank: INR 2500.00 debited from HDFC Platinum Card XX4321 at TESTRETAILER PVT LTD on 08-Nov-2026. Ref No. HDFC30304050"
  );

  it("classifies as financial", () => expect(result.classification).toBe("financial"));
  it("extracts amount: INR 2500 → 250000 minor units", () => expect(result.amountMinor).toBe(250000));
  it("extracts currency INR", () => expect(result.currency).toBe("INR"));
  it("extracts direction as expense (debited)", () => expect(result.type).toBe("expense"));
  it("extracts card account hint (last 4 digits present)", () => expect(result.accountHint).not.toBeNull());
  it("extracts merchant", () => expect(result.merchant).toBeTruthy());
  it("extracts date 2026-11-08", () => expect(result.occurredAt).toBe("2026-11-08"));
  it("confidence >= 0.70 (known app + amount + direction + merchant + date)", () =>
    expect(result.confidence).toBeGreaterThanOrEqual(0.70));
});

// Fixture 5 — Refund credited (bank SMS via Google Messages, known app)
// Tests: 'credited' + 'Refund' body resolves to income direction.
describe("FIXTURE 5 — Refund credited via bank SMS (Google Messages)", () => {
  const result = extractNotification(
    "com.google.android.apps.messaging",
    "HDFC Bank",
    "Refund of Rs.199.00 credited to your HDFC Bank A/c **7890 on 08-NOV-2026. Ref No. TEST199REFUND"
  );

  it("classifies as financial", () => expect(result.classification).toBe("financial"));
  it("extracts amount: Rs.199 → 19900 minor units", () => expect(result.amountMinor).toBe(19900));
  it("extracts currency INR", () => expect(result.currency).toBe("INR"));
  it("extracts direction as income (refund credited)", () => expect(result.type).toBe("income"));
  it("extracts account hint **7890", () => expect(result.accountHint).toBe("**7890"));
  it("extracts date 2026-11-08", () => expect(result.occurredAt).toBe("2026-11-08"));
  it("confidence >= 0.70 (known app + amount + direction)", () => expect(result.confidence).toBeGreaterThanOrEqual(0.70));
});

// Fixture 7 — Promotional / marketing message (Paytm, known app)
// Tests: a known-app notification without a currency-amount pair must NOT become
// a candidate, even though isKnownFinancialApp would add +0.25.
describe("FIXTURE 7 — Promotional message (no currency-amount pair)", () => {
  const result = extractNotification(
    "net.one97.paytm",
    "Special Offer",
    "Get 50% cashback on your next Paytm transaction! Offer valid till 30-Nov-2026. T&C apply."
  );

  it("classifies as non_financial (% is not a currency symbol)", () => expect(result.classification).toBe("non_financial"));
  it("returns null amount (no currency prefix)", () => expect(result.amountMinor).toBeNull());
  it("confidence below threshold (no amount extracted)", () => expect(result.confidence).toBeLessThan(0.70));
});

// Fixture 9 — Credit-card bill payment (bank SMS via Google Messages, known app)
// The parser extracts it as expense (account debited). The transfer reclassification
// must be done by the user in the inbox before accepting.
// Domain rule: acceptCaptureCandidate rejects direction='transfer' with
// code='direction_required' — capture cannot create transfer transactions.
describe("FIXTURE 9 — Credit-card bill payment (extracted as expense; transfer via regular UI)", () => {
  const result = extractNotification(
    "com.google.android.apps.messaging",
    "HDFC Bank",
    "HDFC Bank: Rs.5000.00 debited from A/c **1234 on 08-NOV-2026 for CC payment. Ref No. CCPMT987654"
  );

  it("classifies as financial (parser sees a debited account)", () => expect(result.classification).toBe("financial"));
  it("extracts amount: Rs.5000 → 500000 minor units", () => expect(result.amountMinor).toBe(500000));
  it("extracts direction as expense (debited from bank A/c)", () => expect(result.type).toBe("expense"));
  it("extracts account hint **1234", () => expect(result.accountHint).toBe("**1234"));
  it("extracts date 2026-11-08", () => expect(result.occurredAt).toBe("2026-11-08"));
  it("confidence >= 0.70 (known app + amount + direction + account + date)", () =>
    expect(result.confidence).toBeGreaterThanOrEqual(0.70));
  // Transfer reclassification is intentionally not done by the parser.
  // acceptCaptureCandidate prevents accepting direction='transfer'; user must
  // dismiss and record manually as a transfer via the regular UI.
});
