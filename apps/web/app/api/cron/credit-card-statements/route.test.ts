import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMaterialize = vi.fn();

vi.mock("@spencare/domain-application", () => ({
  materializeCreditCardStatements: mockMaterialize,
}));

const mockCreateServiceRoleClient = vi.fn();
vi.mock("@spencare/domain-infra", () => ({
  createServiceRoleClient: mockCreateServiceRoleClient,
}));

const secret = "test-cron-secret";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", secret);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
});

describe("credit-card statement cron", () => {
  it("rejects requests without the configured cron bearer token", async () => {
    const { GET } = await import("./route.js");
    const response = await GET(new Request("http://localhost/api/cron/credit-card-statements"));
    expect(response.status).toBe(401);
    expect(mockCreateServiceRoleClient).not.toHaveBeenCalled();
  });

  it("prepares drafts for each active configured card using the owner-scoped service context", async () => {
    const cards = [{
      id: "card-1",
      user_id: "owner-1",
      created_at: "2026-09-01T00:00:00Z",
      statement_close_day: 20,
      payment_due_day: 5,
      due_date_relationship: "following_month",
    }];
    const terminal = Promise.resolve({ data: cards, error: null });
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      not: () => terminal,
    };
    mockCreateServiceRoleClient.mockReturnValue({ from: () => chain });
    mockMaterialize.mockResolvedValue(2);
    const { GET } = await import("./route.js");
    const response = await GET(new Request("http://localhost/api/cron/credit-card-statements", {
      headers: { authorization: `Bearer ${secret}` },
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cardsProcessed: 1, draftsPrepared: 2 });
    expect(mockMaterialize).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "owner-1", serviceRoleSupabase: expect.anything() }),
      expect.objectContaining({ id: "card-1", due_date_relationship: "following_month" }),
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    );
  });
});
