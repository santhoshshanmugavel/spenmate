process.env.EXPO_PUBLIC_API_URL ??= "http://localhost:3000";

jest.mock("expo-router", () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock("@/lib/auth", () => ({ useAuth: () => ({ session: null }) }));
jest.mock("@/lib/theme", () => ({
  useTheme: () => ({}),
  radius: {},
  spacing: {},
  typography: {},
}));
jest.mock("../lib/api", () => ({
  api: {},
}));

// Import the actual screen projection helper after the API's required
// Expo_PUBLIC_API_URL is present in the test environment.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { accountBalance } = require("../app/(protected)/settings/accounts") as {
  accountBalance: (account: import("../lib/api").AccountJSON) => number | null;
};

describe("mobile account balance projection", () => {
  it("uses projected debt and ignores a conflicting legacy signed value", () => {
    const account = {
      id: "card-1",
      name: "Card",
      type: "credit_card",
      currency: "INR",
      balance_minor: 0,
      market_value_minor: null,
      credit_limit_minor: 3_000_000,
      card_debt_minor: 300_000,
      issuer_credit_balance_minor: 0,
      cash_advance_pool_minor: 0,
      available_credit_minor: 2_700_000,
      utilization_percent: 10,
      is_archived: false,
      credit_used_minor: -999_999,
    } as unknown as import("../lib/api").AccountJSON;

    expect(accountBalance(account)).toBe(-300_000);
  });

  it("does not fabricate debt when an older client response lacks the projection", () => {
    const account = {
      id: "card-1",
      name: "Card",
      type: "credit_card",
      currency: "INR",
      balance_minor: 0,
      market_value_minor: null,
      credit_limit_minor: 3_000_000,
      is_archived: false,
    } as import("../lib/api").AccountJSON;

    expect(accountBalance(account)).toBeNull();
  });
});
