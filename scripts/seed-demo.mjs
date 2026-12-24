/**
 * Demo account data seeder.
 * Uses deterministic UUIDs — safe to run multiple times (idempotent).
 * Writes directly via service role, bypassing RLS.
 *
 * Run from repo root: node scripts/seed-demo.mjs
 */

import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

// ── Load env ────────────────────────────────────────────────────────────────
const __dirname2 = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname2, "../.env.local");
const envFile = readFileSync(envPath, "utf8");
const env = Object.fromEntries(
  envFile
    .split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => {
      const idx = l.indexOf("=");
      return [l.slice(0, idx).trim(), l.slice(idx + 1).trim()];
    })
);

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local");
}

const sb = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// ── Constants ────────────────────────────────────────────────────────────────
const DEMO = "4d93d413-5a1b-43cc-83c0-cbb6e1dfd73e";

// Deterministic account UUIDs
const A_HDFC   = "d3100001-0000-4000-8000-000000000001";
const A_KOTAK  = "d3100002-0000-4000-8000-000000000002";
const A_CASH   = "d3100003-0000-4000-8000-000000000003";
const A_CC     = "d3100004-0000-4000-8000-000000000004";
const A_MF     = "d3100005-0000-4000-8000-000000000005";

// Deterministic goal UUIDs
const G_EMERGENCY = "d3200001-0000-4000-8000-000000000001";
const G_GOA       = "d3200002-0000-4000-8000-000000000002";
const G_LAPTOP    = "d3200003-0000-4000-8000-000000000003";

// System category IDs (from production seed)
const CAT = {
  income:        "e941b014-5ae3-43fd-b065-8026b4e6d2ad",
  groceries:     "ad502cc7-5fd8-4a6d-ab5f-1e3c6199f313",
  dining:        "54542f16-5752-4869-b643-a997e622379a",
  transport:     "02e6b8a9-f08b-4e19-85c7-6a6a5c3a3f6e",
  shopping:      "412fcb6c-0f67-4127-a1a8-8309ec42e2ba",
  bills:         "4ff04360-eccd-4bf5-996f-69c105715f26",
  health:        "3c272c50-4071-47f4-8ff3-d23d7183dfb0",
  entertainment: "0bef9e71-747e-4f6a-ae53-ceeddfcd6787",
  snacks:        "1141bea4-62b7-4641-8a90-0d91cc08078b",
  travel:        "d678ebb7-ab06-4eca-a723-1785a9675d9a",
  other:         "a8c0b5ed-f919-4624-bca4-0ef0d0f90bd8",
};

// ── Helper ───────────────────────────────────────────────────────────────────
function m(rupees) {
  return Math.round(rupees * 100); // minor units
}

async function upsert(table, rows, conflictCol = "id") {
  if (!rows.length) return;
  const { error } = await sb
    .from(table)
    .upsert(rows, { onConflict: conflictCol, ignoreDuplicates: true });
  if (error) {
    console.error(`✗ ${table}:`, error.message);
    throw error;
  }
  console.log(`✓ ${table}: ${rows.length} row(s)`);
}

// ── Verify demo account ───────────────────────────────────────────────────────
console.log("\n── Verifying demo account ──────────────────────────────────────");
const { data: profile, error: profileErr } = await sb
  .from("profiles")
  .select("user_id, display_name, preferred_currency")
  .eq("user_id", DEMO)
  .single();

if (profileErr || !profile) {
  throw new Error(`Demo profile not found: ${profileErr?.message ?? "no row"}`);
}
console.log(`✓ Demo account: ${profile.display_name} (${profile.preferred_currency})`);

// ── 1. Accounts ──────────────────────────────────────────────────────────────
console.log("\n── Accounts ────────────────────────────────────────────────────");
await upsert("accounts", [
  {
    id: A_HDFC,
    user_id: DEMO,
    type: "bank",
    name: "HDFC Savings",
    currency: "INR",
    balance_minor: m(185000),
  },
  {
    id: A_KOTAK,
    user_id: DEMO,
    type: "bank",
    name: "Kotak Savings",
    currency: "INR",
    balance_minor: m(20000),
  },
  {
    id: A_CASH,
    user_id: DEMO,
    type: "cash",
    name: "Cash Wallet",
    currency: "INR",
    balance_minor: m(5000),
  },
  {
    id: A_CC,
    user_id: DEMO,
    type: "credit_card",
    name: "HDFC Regalia CC",
    currency: "INR",
    balance_minor: 0,
    credit_limit_minor: m(200000),
    credit_used_minor: m(12000),
  },
  {
    id: A_MF,
    user_id: DEMO,
    type: "investment",
    name: "Zerodha Mutual Fund",
    currency: "INR",
    balance_minor: 0,
    market_value_minor: m(100000),
  },
]);

// ── 2. Goals (insert before transactions that reference them) ─────────────────
console.log("\n── Goals ───────────────────────────────────────────────────────");
await upsert("goals", [
  {
    id: G_EMERGENCY,
    user_id: DEMO,
    name: "Emergency Fund",
    target_amount_minor: m(100000),
    target_date: "2027-12-31",
    funding_account_id: A_HDFC,
    saved_amount_minor: m(9000), // 3 × ₹3,000
    status: "active",
  },
  {
    id: G_GOA,
    user_id: DEMO,
    name: "Goa Trip 2027",
    target_amount_minor: m(25000),
    target_date: "2027-03-15",
    funding_account_id: A_HDFC,
    saved_amount_minor: m(6000), // 3 × ₹2,000
    status: "active",
  },
  {
    id: G_LAPTOP,
    user_id: DEMO,
    name: "New Laptop",
    target_amount_minor: m(80000),
    target_date: "2027-06-30",
    funding_account_id: A_HDFC,
    saved_amount_minor: m(15000), // 3 × ₹5,000
    status: "active",
  },
]);

// ── 3. Transactions ───────────────────────────────────────────────────────────
console.log("\n── Transactions ────────────────────────────────────────────────");

// Transfer pair IDs
const TP_OCT_CASH   = "d3300001-0000-4000-8000-000000000001";
const TP_NOV_CASH   = "d3300002-0000-4000-8000-000000000002";
const TP_DEC_CASH   = "d3300003-0000-4000-8000-000000000003";
const TP_OCT_MF     = "d3300004-0000-4000-8000-000000000004";
const TP_NOV_MF     = "d3300005-0000-4000-8000-000000000005";
const TP_DEC_MF     = "d3300006-0000-4000-8000-000000000006";
const TP_OCT_CC_PAY = "d3300007-0000-4000-8000-000000000007";
const TP_NOV_CC_PAY = "d3300008-0000-4000-8000-000000000008";

const transactions = [
  // ── OCTOBER ────────────────────────────────────────────────────────────────
  // Oct 1: Salary
  { id: "d3400001-0001-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "income",  amount_minor: m(100000), currency: "INR", category_id: CAT.income,    merchant: "EMPLOYER",         description: "October Salary",    occurred_at: "2026-10-01" },
  // Oct 2: Rent
  { id: "d3400001-0002-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(20000),  currency: "INR", category_id: CAT.other,     merchant: "House Rent",       description: "Monthly rent",      occurred_at: "2026-10-02" },
  // Oct 3: Cash top-up (Transfer HDFC → Cash)
  { id: "d3400001-0003-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(8000),  currency: "INR", transfer_pair_id: TP_OCT_CASH, occurred_at: "2026-10-03" },
  { id: "d3400001-0003-4000-8000-000000000002", user_id: DEMO, account_id: A_CASH, type: "transfer", amount_minor: m(8000),  currency: "INR", transfer_pair_id: TP_OCT_CASH, occurred_at: "2026-10-03" },
  // Oct 3: MF SIP (Transfer HDFC → MF)
  { id: "d3400001-0003-4000-8000-000000000003", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_OCT_MF, occurred_at: "2026-10-03" },
  { id: "d3400001-0003-4000-8000-000000000004", user_id: DEMO, account_id: A_MF,   type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_OCT_MF, occurred_at: "2026-10-03" },
  // Oct 5: Jio Fiber bill
  { id: "d3400001-0005-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(999),   currency: "INR", category_id: CAT.bills,     merchant: "Jio Fiber",        description: "Broadband bill",    occurred_at: "2026-10-05" },
  // Oct 7: BigBasket groceries
  { id: "d3400001-0007-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(2800),  currency: "INR", category_id: CAT.groceries, merchant: "BigBasket",        description: null,                occurred_at: "2026-10-07" },
  // Oct 10: Zomato lunch
  { id: "d3400001-0010-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(680),   currency: "INR", category_id: CAT.dining,    merchant: "Zomato",           description: null,                occurred_at: "2026-10-10" },
  // Oct 12: Uber
  { id: "d3400001-0012-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(350),   currency: "INR", category_id: CAT.transport, merchant: "Uber",             description: null,                occurred_at: "2026-10-12" },
  // Oct 14: D-Mart groceries
  { id: "d3400001-0014-4000-8000-000000000001", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(1500),  currency: "INR", category_id: CAT.groceries, merchant: "D-Mart",           description: null,                occurred_at: "2026-10-14" },
  // Oct 15: Netflix (CC)
  { id: "d3400001-0015-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(649),   currency: "INR", category_id: CAT.entertainment, merchant: "Netflix",       description: "Monthly subscription", occurred_at: "2026-10-15" },
  // Oct 15: Spotify (CC)
  { id: "d3400001-0015-4000-8000-000000000002", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(149),   currency: "INR", category_id: CAT.entertainment, merchant: "Spotify",       description: "Monthly subscription", occurred_at: "2026-10-15" },
  // Oct 18: Swiggy dinner
  { id: "d3400001-0018-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(820),   currency: "INR", category_id: CAT.dining,    merchant: "Swiggy",           description: null,                occurred_at: "2026-10-18" },
  // Oct 20: Amazon shopping
  { id: "d3400001-0020-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(3200),  currency: "INR", category_id: CAT.shopping,  merchant: "Amazon",           description: "Household items",   occurred_at: "2026-10-20" },
  // Oct 22: Apollo Pharmacy
  { id: "d3400001-0022-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(850),   currency: "INR", category_id: CAT.health,    merchant: "Apollo Pharmacy",  description: null,                occurred_at: "2026-10-22" },
  // Oct 22: BESCOM electricity
  { id: "d3400001-0022-4000-8000-000000000002", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(2200),  currency: "INR", category_id: CAT.bills,     merchant: "BESCOM",           description: "Electricity bill",  occurred_at: "2026-10-22" },
  // Oct 25: Ola auto
  { id: "d3400001-0025-4000-8000-000000000001", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(280),   currency: "INR", category_id: CAT.transport, merchant: "Ola",              description: null,                occurred_at: "2026-10-25" },
  // Oct 25: Tea/snacks
  { id: "d3400001-0025-4000-8000-000000000002", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(150),   currency: "INR", category_id: CAT.snacks,    merchant: "CCD",              description: null,                occurred_at: "2026-10-25" },
  // Oct 28: CC payment (HDFC → CC)
  { id: "d3400001-0028-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(15000), currency: "INR", transfer_pair_id: TP_OCT_CC_PAY, occurred_at: "2026-10-28" },
  { id: "d3400001-0028-4000-8000-000000000002", user_id: DEMO, account_id: A_CC,   type: "transfer", amount_minor: m(15000), currency: "INR", transfer_pair_id: TP_OCT_CC_PAY, occurred_at: "2026-10-28" },
  // Oct 29: Goal contributions
  { id: "d3400001-0029-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(3000), currency: "INR", goal_id: G_EMERGENCY, occurred_at: "2026-10-29" },
  { id: "d3400001-0029-4000-8000-000000000002", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(2000), currency: "INR", goal_id: G_GOA,       occurred_at: "2026-10-29" },
  { id: "d3400001-0029-4000-8000-000000000003", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(5000), currency: "INR", goal_id: G_LAPTOP,    occurred_at: "2026-10-29" },

  // ── NOVEMBER ───────────────────────────────────────────────────────────────
  // Nov 1: Salary
  { id: "d3400002-0001-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "income",  amount_minor: m(100000), currency: "INR", category_id: CAT.income,    merchant: "EMPLOYER",         description: "November Salary",   occurred_at: "2026-11-01" },
  // Nov 2: Rent
  { id: "d3400002-0002-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(20000),  currency: "INR", category_id: CAT.other,     merchant: "House Rent",       description: "Monthly rent",      occurred_at: "2026-11-02" },
  // Nov 3: Cash top-up
  { id: "d3400002-0003-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(7000),  currency: "INR", transfer_pair_id: TP_NOV_CASH, occurred_at: "2026-11-03" },
  { id: "d3400002-0003-4000-8000-000000000002", user_id: DEMO, account_id: A_CASH, type: "transfer", amount_minor: m(7000),  currency: "INR", transfer_pair_id: TP_NOV_CASH, occurred_at: "2026-11-03" },
  // Nov 3: MF SIP
  { id: "d3400002-0003-4000-8000-000000000003", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_NOV_MF, occurred_at: "2026-11-03" },
  { id: "d3400002-0003-4000-8000-000000000004", user_id: DEMO, account_id: A_MF,   type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_NOV_MF, occurred_at: "2026-11-03" },
  // Nov 5: Jio
  { id: "d3400002-0005-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(999),   currency: "INR", category_id: CAT.bills,     merchant: "Jio Fiber",        description: "Broadband bill",    occurred_at: "2026-11-05" },
  // Nov 8: BigBasket
  { id: "d3400002-0008-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(3100),  currency: "INR", category_id: CAT.groceries, merchant: "BigBasket",        description: null,                occurred_at: "2026-11-08" },
  // Nov 10: Swiggy
  { id: "d3400002-0010-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(540),   currency: "INR", category_id: CAT.dining,    merchant: "Swiggy",           description: null,                occurred_at: "2026-11-10" },
  // Nov 12: Uber
  { id: "d3400002-0012-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(420),   currency: "INR", category_id: CAT.transport, merchant: "Uber",             description: null,                occurred_at: "2026-11-12" },
  // Nov 14: Myntra shopping
  { id: "d3400002-0014-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(2500),  currency: "INR", category_id: CAT.shopping,  merchant: "Myntra",           description: "Clothes",           occurred_at: "2026-11-14" },
  // Nov 15: Netflix
  { id: "d3400002-0015-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(649),   currency: "INR", category_id: CAT.entertainment, merchant: "Netflix",       description: "Monthly subscription", occurred_at: "2026-11-15" },
  // Nov 15: Spotify
  { id: "d3400002-0015-4000-8000-000000000002", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(149),   currency: "INR", category_id: CAT.entertainment, merchant: "Spotify",       description: "Monthly subscription", occurred_at: "2026-11-15" },
  // Nov 18: D-Mart
  { id: "d3400002-0018-4000-8000-000000000001", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(1800),  currency: "INR", category_id: CAT.groceries, merchant: "D-Mart",           description: null,                occurred_at: "2026-11-18" },
  // Nov 20: Zomato
  { id: "d3400002-0020-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(760),   currency: "INR", category_id: CAT.dining,    merchant: "Zomato",           description: null,                occurred_at: "2026-11-20" },
  // Nov 22: BESCOM
  { id: "d3400002-0022-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(1980),  currency: "INR", category_id: CAT.bills,     merchant: "BESCOM",           description: "Electricity bill",  occurred_at: "2026-11-22" },
  // Nov 23: Apollo Pharmacy
  { id: "d3400002-0023-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(1200),  currency: "INR", category_id: CAT.health,    merchant: "Apollo Pharmacy",  description: null,                occurred_at: "2026-11-23" },
  // Nov 25: Snacks/tea
  { id: "d3400002-0025-4000-8000-000000000001", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(220),   currency: "INR", category_id: CAT.snacks,    merchant: "Starbucks",        description: null,                occurred_at: "2026-11-25" },
  // Nov 25: Ola
  { id: "d3400002-0025-4000-8000-000000000002", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(310),   currency: "INR", category_id: CAT.transport, merchant: "Ola",              description: null,                occurred_at: "2026-11-25" },
  // Nov 28: CC payment
  { id: "d3400002-0028-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(15000), currency: "INR", transfer_pair_id: TP_NOV_CC_PAY, occurred_at: "2026-11-28" },
  { id: "d3400002-0028-4000-8000-000000000002", user_id: DEMO, account_id: A_CC,   type: "transfer", amount_minor: m(15000), currency: "INR", transfer_pair_id: TP_NOV_CC_PAY, occurred_at: "2026-11-28" },
  // Nov 29: Goal contributions
  { id: "d3400002-0029-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(3000), currency: "INR", goal_id: G_EMERGENCY, occurred_at: "2026-11-29" },
  { id: "d3400002-0029-4000-8000-000000000002", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(2000), currency: "INR", goal_id: G_GOA,       occurred_at: "2026-11-29" },
  { id: "d3400002-0029-4000-8000-000000000003", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(5000), currency: "INR", goal_id: G_LAPTOP,    occurred_at: "2026-11-29" },

  // ── DECEMBER ───────────────────────────────────────────────────────────────
  // Dec 1: Salary
  { id: "d3400003-0001-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "income",  amount_minor: m(100000), currency: "INR", category_id: CAT.income,    merchant: "EMPLOYER",         description: "December Salary",   occurred_at: "2026-12-01" },
  // Dec 2: Rent
  { id: "d3400003-0002-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(20000),  currency: "INR", category_id: CAT.other,     merchant: "House Rent",       description: "Monthly rent",      occurred_at: "2026-12-02" },
  // Dec 3: Cash top-up
  { id: "d3400003-0003-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_DEC_CASH, occurred_at: "2026-12-03" },
  { id: "d3400003-0003-4000-8000-000000000002", user_id: DEMO, account_id: A_CASH, type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_DEC_CASH, occurred_at: "2026-12-03" },
  // Dec 3: MF SIP
  { id: "d3400003-0003-4000-8000-000000000003", user_id: DEMO, account_id: A_HDFC, type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_DEC_MF, occurred_at: "2026-12-03" },
  { id: "d3400003-0003-4000-8000-000000000004", user_id: DEMO, account_id: A_MF,   type: "transfer", amount_minor: m(5000),  currency: "INR", transfer_pair_id: TP_DEC_MF, occurred_at: "2026-12-03" },
  // Dec 5: Jio
  { id: "d3400003-0005-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(999),   currency: "INR", category_id: CAT.bills,     merchant: "Jio Fiber",        description: "Broadband bill",    occurred_at: "2026-12-05" },
  // Dec 7: BigBasket
  { id: "d3400003-0007-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(2600),  currency: "INR", category_id: CAT.groceries, merchant: "BigBasket",        description: null,                occurred_at: "2026-12-07" },
  // Dec 10: Zomato
  { id: "d3400003-0010-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(890),   currency: "INR", category_id: CAT.dining,    merchant: "Zomato",           description: null,                occurred_at: "2026-12-10" },
  // Dec 12: Metro
  { id: "d3400003-0012-4000-8000-000000000001", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(240),   currency: "INR", category_id: CAT.transport, merchant: "Namma Metro",      description: null,                occurred_at: "2026-12-12" },
  // Dec 14: Amazon
  { id: "d3400003-0014-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(4200),  currency: "INR", category_id: CAT.shopping,  merchant: "Amazon",           description: "Year-end sale",     occurred_at: "2026-12-14" },
  // Dec 15: Netflix
  { id: "d3400003-0015-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(649),   currency: "INR", category_id: CAT.entertainment, merchant: "Netflix",       description: "Monthly subscription", occurred_at: "2026-12-15" },
  // Dec 15: Spotify
  { id: "d3400003-0015-4000-8000-000000000002", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(149),   currency: "INR", category_id: CAT.entertainment, merchant: "Spotify",       description: "Monthly subscription", occurred_at: "2026-12-15" },
  // Dec 18: D-Mart
  { id: "d3400003-0018-4000-8000-000000000001", user_id: DEMO, account_id: A_CASH, type: "expense", amount_minor: m(1600),  currency: "INR", category_id: CAT.groceries, merchant: "D-Mart",           description: null,                occurred_at: "2026-12-18" },
  // Dec 20: Swiggy Christmas
  { id: "d3400003-0020-4000-8000-000000000001", user_id: DEMO, account_id: A_CC,   type: "expense", amount_minor: m(1100),  currency: "INR", category_id: CAT.dining,    merchant: "Swiggy",           description: null,                occurred_at: "2026-12-20" },
  // Dec 22: BESCOM
  { id: "d3400003-0022-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "expense", amount_minor: m(2100),  currency: "INR", category_id: CAT.bills,     merchant: "BESCOM",           description: "Electricity bill",  occurred_at: "2026-12-22" },
  // Dec 24: Goal contributions
  { id: "d3400003-0024-4000-8000-000000000001", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(3000), currency: "INR", goal_id: G_EMERGENCY, occurred_at: "2026-12-24" },
  { id: "d3400003-0024-4000-8000-000000000002", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(2000), currency: "INR", goal_id: G_GOA,       occurred_at: "2026-12-24" },
  { id: "d3400003-0024-4000-8000-000000000003", user_id: DEMO, account_id: A_HDFC, type: "goal_contribution", amount_minor: m(5000), currency: "INR", goal_id: G_LAPTOP,    occurred_at: "2026-12-24" },
];

await upsert("transactions", transactions);

// ── 4. Budgets ────────────────────────────────────────────────────────────────
console.log("\n── Budgets ─────────────────────────────────────────────────────");
const budgets = [];
const months = [
  { period_start: "2026-10-01", period_end: "2026-10-31" },
  { period_start: "2026-11-01", period_end: "2026-11-30" },
  { period_start: "2026-12-01", period_end: "2026-12-31" },
];
const budgetDefs = [
  { cat: CAT.groceries, name: "Groceries", amount: 5000 },
  { cat: CAT.dining,    name: "Dining",    amount: 4000 },
  { cat: CAT.transport, name: "Transport", amount: 3000 },
  { cat: CAT.shopping,  name: "Shopping",  amount: 5000 },
  { cat: CAT.bills,     name: "Bills",     amount: 4000 },
  { cat: CAT.entertainment, name: "Entertainment", amount: 2000 },
];

let budgetIdx = 1;
for (const mo of months) {
  for (const bd of budgetDefs) {
    budgets.push({
      id: `d3500${String(budgetIdx).padStart(3, "0")}-0000-4000-8000-000000000001`,
      user_id: DEMO,
      category_id: bd.cat,
      period_start: mo.period_start,
      period_end: mo.period_end,
      amount_minor: m(bd.amount),
    });
    budgetIdx++;
  }
}
await upsert("budgets", budgets);

// ── 5. Planned commitments ────────────────────────────────────────────────────
console.log("\n── Planned Commitments ─────────────────────────────────────────");
const C_JIO       = "d3600001-0000-4000-8000-000000000001";
const C_NETFLIX   = "d3600002-0000-4000-8000-000000000002";
const C_SPOTIFY   = "d3600003-0000-4000-8000-000000000003";
const C_BESCOM    = "d3600004-0000-4000-8000-000000000004";
const C_LIC       = "d3600005-0000-4000-8000-000000000005";

await upsert("planned_commitments", [
  {
    id: C_JIO,
    user_id: DEMO,
    name: "Jio Fiber",
    category_id: CAT.bills,
    amount_minor: m(999),
    amount_is_estimate: false,
    currency: "INR",
    payment_frequency: "monthly",
    next_payment_date: "2027-01-05",
    status: "active",
    tenure_type: "none",
  },
  {
    id: C_NETFLIX,
    user_id: DEMO,
    name: "Netflix",
    category_id: CAT.entertainment,
    amount_minor: m(649),
    amount_is_estimate: false,
    currency: "INR",
    payment_frequency: "monthly",
    next_payment_date: "2027-01-15",
    status: "active",
    tenure_type: "none",
  },
  {
    id: C_SPOTIFY,
    user_id: DEMO,
    name: "Spotify",
    category_id: CAT.entertainment,
    amount_minor: m(149),
    amount_is_estimate: false,
    currency: "INR",
    payment_frequency: "monthly",
    next_payment_date: "2027-01-15",
    status: "active",
    tenure_type: "none",
  },
  {
    id: C_BESCOM,
    user_id: DEMO,
    name: "BESCOM Electricity",
    category_id: CAT.bills,
    amount_minor: m(2200),
    amount_is_estimate: true,
    currency: "INR",
    payment_frequency: "monthly",
    next_payment_date: "2027-01-22",
    status: "active",
    tenure_type: "none",
  },
  {
    id: C_LIC,
    user_id: DEMO,
    name: "LIC Premium",
    category_id: CAT.other,
    amount_minor: m(8500),
    amount_is_estimate: false,
    currency: "INR",
    payment_frequency: "quarterly",
    next_payment_date: "2027-01-15",
    status: "active",
    tenure_type: "none",
  },
]);

// ── 6. Vehicles ───────────────────────────────────────────────────────────────
console.log("\n── Vehicles ────────────────────────────────────────────────────");
const V_HONDA = "d3700001-0000-4000-8000-000000000001";
await upsert("vehicles", [
  {
    id: V_HONDA,
    user_id: DEMO,
    name: "Honda City",
    vehicle_type: "car",
    make: "Honda",
    model: "City",
    variant: "ZX CVT",
    manufacturing_year: 2023,
    registration_number: "KA01AB1234",
    fuel_type: "petrol",
    transmission: "automatic",
    odometer_unit: "km",
    fuel_unit: "litre",
    status: "active",
  },
]);

// Fuel entries (odometer readings in tenths of km per migration convention)
const fuelEntries = [
  { id: "d3800001-0001-4000-8000-000000000001", vehicle_id: V_HONDA, user_id: DEMO, occurred_at: "2026-10-05", odometer: 182500, fuel_quantity_ml: 32000, cost_minor: m(2912) },
  { id: "d3800001-0002-4000-8000-000000000001", vehicle_id: V_HONDA, user_id: DEMO, occurred_at: "2026-10-19", odometer: 183100, fuel_quantity_ml: 28000, cost_minor: m(2548) },
  { id: "d3800001-0003-4000-8000-000000000001", vehicle_id: V_HONDA, user_id: DEMO, occurred_at: "2026-11-03", odometer: 183750, fuel_quantity_ml: 30000, cost_minor: m(2730) },
  { id: "d3800001-0004-4000-8000-000000000001", vehicle_id: V_HONDA, user_id: DEMO, occurred_at: "2026-11-18", odometer: 184400, fuel_quantity_ml: 29000, cost_minor: m(2639) },
  { id: "d3800001-0005-4000-8000-000000000001", vehicle_id: V_HONDA, user_id: DEMO, occurred_at: "2026-12-02", odometer: 185050, fuel_quantity_ml: 31000, cost_minor: m(2821) },
  { id: "d3800001-0006-4000-8000-000000000001", vehicle_id: V_HONDA, user_id: DEMO, occurred_at: "2026-12-17", odometer: 185700, fuel_quantity_ml: 28000, cost_minor: m(2548) },
];
await upsert("vehicle_fuel_entries", fuelEntries);

// Vehicle documents
await upsert("vehicle_documents", [
  {
    id: "d3900001-0001-4000-8000-000000000001",
    vehicle_id: V_HONDA,
    user_id: DEMO,
    title: "Car Insurance 2026-27",
    document_type: "insurance",
    issue_date: "2026-04-01",
    expiry_date: "2027-03-31",
    status: "active",
  },
  {
    id: "d3900001-0002-4000-8000-000000000001",
    vehicle_id: V_HONDA,
    user_id: DEMO,
    title: "PUC Certificate",
    document_type: "puc",
    issue_date: "2026-10-15",
    expiry_date: "2026-12-14",
    status: "expired",
  },
]);

// ── 7. Financial Plan ─────────────────────────────────────────────────────────
console.log("\n── Financial Plans ─────────────────────────────────────────────");
const FP_GOA = "d4000001-0000-4000-8000-000000000001";
await upsert("financial_plans", [
  {
    id: FP_GOA,
    user_id: DEMO,
    name: "Goa Trip 2027",
    status: "active",
    start_date: "2027-03-10",
    end_date: "2027-03-15",
    original_budget_minor: m(25000),
    current_budget_minor: m(25000),
  },
]);

await upsert("financial_plan_items", [
  {
    id: "d4100001-0001-4000-8000-000000000001",
    plan_id: FP_GOA,
    user_id: DEMO,
    title: "Flights (round trip)",
    category_id: CAT.travel,
    estimated_amount_minor: m(8000),
    estimated_currency: "INR",
    status: "planned",
  },
  {
    id: "d4100001-0002-4000-8000-000000000001",
    plan_id: FP_GOA,
    user_id: DEMO,
    title: "Hotel (5 nights)",
    category_id: CAT.travel,
    estimated_amount_minor: m(10000),
    estimated_currency: "INR",
    status: "planned",
  },
  {
    id: "d4100001-0003-4000-8000-000000000001",
    plan_id: FP_GOA,
    user_id: DEMO,
    title: "Food & Activities",
    category_id: CAT.dining,
    estimated_amount_minor: m(5000),
    estimated_currency: "INR",
    status: "planned",
  },
  {
    id: "d4100001-0004-4000-8000-000000000001",
    plan_id: FP_GOA,
    user_id: DEMO,
    title: "Local Transport",
    category_id: CAT.transport,
    estimated_amount_minor: m(2000),
    estimated_currency: "INR",
    status: "planned",
  },
]);

// ── 8. Loan ───────────────────────────────────────────────────────────────────
console.log("\n── Loans ───────────────────────────────────────────────────────");
await upsert("loans", [
  {
    id: "d4200001-0000-4000-8000-000000000001",
    user_id: DEMO,
    name: "Honda City Car Loan",
    lender_name: "HDFC Bank",
    loan_type: "car",
    principal_minor: m(500000),
    interest_rate_pct: 8.5,
    currency: "INR",
    start_date: "2023-04-01",
    end_date: "2028-03-31",
    repayment_frequency: "monthly",
    installment_amount_minor: m(10285),
    next_payment_date: "2027-01-01",
    payment_account_id: A_HDFC,
    outstanding_minor: m(285000),
    status: "active",
  },
]);

// ── 9. Update profile timezone ────────────────────────────────────────────────
console.log("\n── Profile update ──────────────────────────────────────────────");
const { error: profileUpdateErr } = await sb
  .from("profiles")
  .update({ timezone: "Asia/Kolkata" })
  .eq("user_id", DEMO)
  .is("timezone", null);

if (profileUpdateErr) {
  console.warn("Profile timezone update skipped (may already be set):", profileUpdateErr.message);
} else {
  console.log("✓ profiles: timezone set to Asia/Kolkata");
}

// ── 10. Summary ───────────────────────────────────────────────────────────────
console.log("\n── Verification ────────────────────────────────────────────────");
const { count: txnCount } = await sb.from("transactions").select("*", { count: "exact", head: true }).eq("user_id", DEMO);
const { count: accCount } = await sb.from("accounts").select("*", { count: "exact", head: true }).eq("user_id", DEMO);
const { count: goalCount } = await sb.from("goals").select("*", { count: "exact", head: true }).eq("user_id", DEMO);
const { count: budgetCount } = await sb.from("budgets").select("*", { count: "exact", head: true }).eq("user_id", DEMO).is("deleted_at", null);
const { count: commitmentCount } = await sb.from("planned_commitments").select("*", { count: "exact", head: true }).eq("user_id", DEMO);
const { count: vehicleCount } = await sb.from("vehicles").select("*", { count: "exact", head: true }).eq("user_id", DEMO);
const { count: planCount } = await sb.from("financial_plans").select("*", { count: "exact", head: true }).eq("user_id", DEMO);

console.log(`\n📊 Demo account summary:`);
console.log(`  Accounts:      ${accCount}`);
console.log(`  Transactions:  ${txnCount}`);
console.log(`  Goals:         ${goalCount}`);
console.log(`  Budgets:       ${budgetCount}`);
console.log(`  Commitments:   ${commitmentCount}`);
console.log(`  Vehicles:      ${vehicleCount}`);
console.log(`  Plans:         ${planCount}`);
console.log(`\n✅ Demo seeding complete.`);
