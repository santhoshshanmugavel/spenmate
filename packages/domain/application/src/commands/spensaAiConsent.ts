import {
  grantSpensaAiConsent as grantSpensaAiConsentRow,
  revokeSpensaAiConsent as revokeSpensaAiConsentRow,
  type ProfileRow,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

export async function grantSpensaAiConsent(ctx: AuthContext): Promise<ProfileRow> {
  return grantSpensaAiConsentRow(ctx.supabase, ctx.userId);
}

export async function revokeSpensaAiConsent(ctx: AuthContext): Promise<ProfileRow> {
  return revokeSpensaAiConsentRow(ctx.supabase, ctx.userId);
}
