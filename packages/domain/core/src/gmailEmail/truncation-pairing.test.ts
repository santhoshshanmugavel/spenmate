import { describe, it, expect } from "vitest";
import { extractFinancialEmail } from "./extract.js";
import { MAX_BODY_LENGTH } from "./parse.js";

/**
 * Phase 2 residual-risk verification (Prompt 7): does MAX_BODY_LENGTH
 * truncation ever let a correctly-shaped `present` amount get paired with
 * a `present` date that does not actually belong to it, because the real
 * pairing context was cut away by the MAX_BODY_LENGTH cap?
 *
 * extractAmountEvidence/extractDateEvidence (parse.ts) never pair an
 * amount to a date by structural proximity — each independently scans the
 * WHOLE combinedText and only resolves to a single `present` value when
 * exactly one distinct value survives in the entire text. Normally this is
 * a safety feature (multiple real transactions -> conflicting, never a
 * guess). The risk is the inverse: truncation can reduce a text that
 * *would* have had multiple candidates down to exactly one amount and one
 * date that were never from the same statement, by removing one member of
 * each original pair while keeping the other member of each.
 *
 * This is an acknowledged, in-scope limitation of heuristic extraction
 * under truncation (not something this module attempts to fully solve) —
 * every resulting candidate still requires human confirmation before any
 * transaction is created. MAX_BODY_LENGTH itself was raised from 8,000 to
 * 50,000 (see parse.ts) to shrink how often realistic emails are truncated
 * at all, but the cap is still finite, so the risk below remains real for
 * any email that crosses it.
 */
describe("truncation and amount/date evidence pairing safety", () => {
  it("a long multi-transaction digest that survives truncation intact reports conflicting amount AND date, never a false single pairing", () => {
    const txn = (i: number) =>
      `Txn ${i}: Rs.${100 + i}.00 was debited from account ending 1234 via UPI on ${1 + (i % 20)} Jan 2026 at MerchantStore${i}. `;
    let body = "";
    // Loop bound scales with MAX_BODY_LENGTH (rather than a fixed 400) so
    // this reliably produces a body past the cap regardless of its current
    // value; 10_000 is just a safety ceiling against an infinite loop.
    for (let i = 0; i < 10_000 && body.length < MAX_BODY_LENGTH * 2; i++) body += txn(i);
    expect(body.length).toBeGreaterThan(MAX_BODY_LENGTH);

    const r = extractFinancialEmail({
      messageId: "digest-safe-1",
      senderAddress: "alerts@hdfcbank.com",
      subject: "Daily transaction digest",
      receivedAt: "2026-12-20T23:00:00+05:30",
      bodyText: body,
    });

    expect(r.warnings).toContain("body_truncated");
    // Many distinct amounts/dates are fully intact in the surviving
    // MAX_BODY_LENGTH chars: must never collapse to one asserted
    // (amount, date) fact.
    expect(r.amount.kind).not.toBe("present");
  });

  it("a realistic verbose single-transaction alert (legal boilerplate pushing it near/over the cap, transaction details near the top) still extracts the correct, single amount and date after truncation", () => {
    const top =
      "Dear Customer, Rs.450.00 was debited from your account ending 7788 via UPI on 05 Jan 2026 " +
      "at Big Bazaar. UPI transaction reference: 556677889900. ";
    const sentence =
      "This is a system-generated alert. Please do not reply to this email. If you did not authorize " +
      "this transaction, contact our 24x7 customer care immediately. Terms and conditions apply. ";
    // Scales with MAX_BODY_LENGTH rather than a fixed repeat count, so this
    // stays "near/over the cap" regardless of the cap's current value.
    const repeats = Math.ceil((MAX_BODY_LENGTH - top.length) / sentence.length) + 5;
    const disclaimer = sentence.repeat(repeats);
    const body = top + disclaimer;
    expect(body.length).toBeGreaterThan(MAX_BODY_LENGTH);

    const r = extractFinancialEmail({
      messageId: "verbose-real-1",
      senderAddress: "alerts@hdfcbank.com",
      subject: "Debit Alert",
      receivedAt: "2026-01-05T10:00:00+05:30",
      bodyText: body,
    });

    expect(r.warnings).toContain("body_truncated");
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") expect(r.amount.value.minorUnits).toBe(45000n);
    expect(r.occurredAt.kind).toBe("present");
    if (r.occurredAt.kind === "present") expect(r.occurredAt.value).toBe("2026-01-05");
  });

  it("ADVERSARIAL CONSTRUCTION: truncation can strip a transaction's own date while leaving an unrelated date (e.g. a login/statement notice) as the only surviving date, causing extraction to assert a (amount, date) pair that never co-occurred in the source", () => {
    // Date with ZERO relation to any amount: a login notice.
    const unrelatedDateSentence = "Your last successful login was recorded on 01 Jan 2026.";
    // The real transaction sentence: its amount is placed where it survives
    // the cap, but its own date is pushed past the cap by filler so it is
    // dropped entirely.
    const chargeIntro =
      "A new charge of Rs.733.00 was debited from your account via UPI on ";
    const chargeTail = "15 Mar 2026 for Coffee Shop purchase. Thank you for banking with us.";

    const fixedLen = unrelatedDateSentence.length + 2 + chargeIntro.length;
    const fillerLen = MAX_BODY_LENGTH - fixedLen;
    expect(fillerLen).toBeGreaterThan(0);
    const filler = "F".repeat(fillerLen);
    const prefix = `${unrelatedDateSentence} ${filler} ${chargeIntro}`;
    expect(prefix.length).toBe(MAX_BODY_LENGTH);

    const body = prefix + chargeTail;
    expect(body.length).toBeGreaterThan(MAX_BODY_LENGTH);

    const r = extractFinancialEmail({
      messageId: "adversarial-pairing-1",
      senderAddress: "alerts@hdfcbank.com",
      subject: "Account notice",
      receivedAt: "2026-03-15T10:00:00+05:30",
      bodyText: body,
    });

    expect(r.warnings).toContain("body_truncated");
    // The amount survives (it is fully inside the MAX_BODY_LENGTH window)...
    expect(r.amount.kind).toBe("present");
    if (r.amount.kind === "present") {
      expect(r.amount.value.minorUnits).toBe(73300n);
    }
    // ...and the ONLY date left standing is the unrelated login date, not
    // the real "15 Mar 2026" transaction date (which was truncated away).
    // This IS the mis-pairing risk: extraction reports a single `present`
    // (amount, date) fact that misrepresents the source message.
    expect(r.occurredAt.kind).toBe("present");
    if (r.occurredAt.kind === "present") {
      expect(r.occurredAt.value).toBe("2026-01-01");
      expect(r.occurredAt.value).not.toBe("2026-03-15");
    }
  });
});
