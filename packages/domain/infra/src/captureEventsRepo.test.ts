import { describe, expect, it, vi } from "vitest";
import {
  upsertDeviceRegistration,
  listDeviceRegistrations,
  type DeviceRegistrationSummaryRow,
} from "./captureEventsRepo.js";

// ── upsertDeviceRegistration ─────────────────────────────────────────────────

describe("upsertDeviceRegistration", () => {
  function stubRow(): Record<string, unknown> {
    return {
      id: "reg-1",
      user_id: "user-1",
      device_fingerprint: "fp-abc",
      device_name: "Pixel 8",
      notification_access_granted: true,
      sms_permission_granted: false,
      revoked_at: null,
      last_seen_at: "2026-11-01T10:00:00Z",
      created_at: "2026-10-01T00:00:00Z",
      updated_at: "2026-11-01T10:00:00Z",
    };
  }

  it("includes revoked_at: null in the upsert payload to clear revocation on re-registration", async () => {
    const upsertSpy = vi.fn((_payload: unknown, _opts: unknown) => ({
      select: () => ({ single: async () => ({ data: stubRow(), error: null }) }),
    }));
    const client = { from: () => ({ upsert: upsertSpy }) } as never;

    await upsertDeviceRegistration(client, {
      userId: "user-1",
      deviceFingerprint: "fp-abc",
      deviceName: "Pixel 8",
      notificationAccessGranted: true,
      smsPermissionGranted: false,
    });

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ revoked_at: null }),
      { onConflict: "user_id,device_fingerprint" },
    );
  });

  it("uses (user_id, device_fingerprint) as the conflict target", async () => {
    const upsertSpy = vi.fn((_payload: unknown, _opts: unknown) => ({
      select: () => ({ single: async () => ({ data: stubRow(), error: null }) }),
    }));
    const client = { from: () => ({ upsert: upsertSpy }) } as never;

    await upsertDeviceRegistration(client, {
      userId: "user-1",
      deviceFingerprint: "fp-abc",
    });

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.anything(),
      { onConflict: "user_id,device_fingerprint" },
    );
  });

  it("defaults device_name to 'Android Device' when not supplied", async () => {
    const upsertSpy = vi.fn((_payload: unknown, _opts: unknown) => ({
      select: () => ({ single: async () => ({ data: stubRow(), error: null }) }),
    }));
    const client = { from: () => ({ upsert: upsertSpy }) } as never;

    await upsertDeviceRegistration(client, { userId: "user-1", deviceFingerprint: "fp-abc" });

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ device_name: "Android Device" }),
      expect.anything(),
    );
  });

  it("throws when Supabase returns an error", async () => {
    const client = {
      from: () => ({
        upsert: () => ({
          select: () => ({ single: async () => ({ data: null, error: new Error("db error") }) }),
        }),
      }),
    } as never;

    await expect(
      upsertDeviceRegistration(client, { userId: "user-1", deviceFingerprint: "fp-abc" }),
    ).rejects.toThrow("db error");
  });
});

// ── listDeviceRegistrations ──────────────────────────────────────────────────

describe("listDeviceRegistrations", () => {
  function stubSummaryRow(overrides: Partial<DeviceRegistrationSummaryRow> = {}): DeviceRegistrationSummaryRow {
    return {
      id: "reg-1",
      user_id: "user-1",
      device_name: "Pixel 8",
      notification_access_granted: true,
      sms_permission_granted: false,
      revoked_at: null,
      last_seen_at: "2026-11-01T10:00:00Z",
      created_at: "2026-10-01T00:00:00Z",
      updated_at: "2026-11-01T10:00:00Z",
      ...overrides,
    };
  }

  it("selects named columns that exclude device_fingerprint", async () => {
    const selectSpy = vi.fn((_cols: string) => ({
      eq: () => ({ is: () => ({ order: async () => ({ data: [stubSummaryRow()], error: null }) }) }),
    }));
    const client = { from: () => ({ select: selectSpy }) } as never;

    await listDeviceRegistrations(client, "user-1");

    const calledWith: string = selectSpy.mock.calls[0][0];
    expect(calledWith).not.toContain("device_fingerprint");
    expect(calledWith).toContain("id");
    expect(calledWith).toContain("device_name");
  });

  it("filters by user_id and revoked_at IS NULL", async () => {
    const isNullSpy = vi.fn((_col: string, _val: unknown) => ({
      order: async () => ({ data: [], error: null }),
    }));
    const eqSpy = vi.fn((_col: string, _val: unknown) => ({ is: isNullSpy }));
    const client = {
      from: () => ({ select: () => ({ eq: eqSpy }) }),
    } as never;

    await listDeviceRegistrations(client, "user-1");

    expect(eqSpy).toHaveBeenCalledWith("user_id", "user-1");
    expect(isNullSpy).toHaveBeenCalledWith("revoked_at", null);
  });

  it("returns an empty array when no rows match", async () => {
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            is: () => ({ order: async () => ({ data: null, error: null }) }),
          }),
        }),
      }),
    } as never;

    const result = await listDeviceRegistrations(client, "user-1");
    expect(result).toEqual([]);
  });

  it("throws when Supabase returns an error", async () => {
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            is: () => ({ order: async () => ({ data: null, error: new Error("db error") }) }),
          }),
        }),
      }),
    } as never;

    await expect(listDeviceRegistrations(client, "user-1")).rejects.toThrow("db error");
  });
});
