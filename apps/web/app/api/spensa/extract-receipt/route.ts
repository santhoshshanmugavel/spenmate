import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import {
  extractReceiptFromImage,
  PROVIDER_ATTACHMENT_MAX_RAW_BYTES,
  ProviderBoundaryBlockedError,
  ReceiptExtractionCapabilityError,
  ReceiptExtractionPrivacyModeError,
  ReceiptExtractionUnsupportedDocumentError,
} from "@spencare/ai";
import { NoProviderConfiguredError } from "@spencare/ai";

const SUPPORTED_DOCUMENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"]);

export async function POST(request: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }

  const body = await request.json() as { attachmentId?: string };
  const { attachmentId } = body;
  if (!attachmentId) {
    return NextResponse.json({ error: "attachmentId is required." }, { status: 400 });
  }

  const serviceSupabase = createServiceRoleSupabaseClient();

  // Verify attachment belongs to this user
  const { data: attachment } = await serviceSupabase
    .from("spensa_attachments" as never)
    .select("id, user_id, storage_path, mime_type, status")
    .eq("id", attachmentId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!attachment) {
    return NextResponse.json({ error: "Attachment not found." }, { status: 404 });
  }

  const att = attachment as { id: string; user_id: string; storage_path: string; mime_type: string; status: string };

  if (!SUPPORTED_DOCUMENT_TYPES.has(att.mime_type)) {
    return NextResponse.json(
      { error: `Receipt extraction supports images and PDF files. This file is ${att.mime_type}.` },
      { status: 415 },
    );
  }

  // Privacy Mode is resolved ONCE for this request and fails closed: an
  // unreadable profile is never treated as "privacy off" (same rule as the
  // MCP approval action). The document can't be redacted, so under Privacy
  // Mode it is never sent to a provider.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("privacy_mode_enabled")
    .eq("user_id", user.id)
    .maybeSingle();
  if (profileError || !profile) {
    return NextResponse.json({ error: "Couldn't verify your privacy settings. Try again." }, { status: 503 });
  }
  if (profile.privacy_mode_enabled) {
    return NextResponse.json(
      { error: "Turn off Privacy Mode to extract a receipt. The document is sent to your AI provider and can't be redacted." },
      { status: 403 },
    );
  }

  // Mark as processing
  await serviceSupabase
    .from("spensa_attachments" as never)
    .update({ status: "processing", updated_at: new Date().toISOString() } as never)
    .eq("id", attachmentId);

  // Download from storage
  const { data: fileData, error: downloadError } = await serviceSupabase.storage
    .from("spensa-attachments")
    .download(att.storage_path);

  if (downloadError || !fileData) {
    await serviceSupabase
      .from("spensa_attachments" as never)
      .update({ status: "failed", updated_at: new Date().toISOString() } as never)
      .eq("id", attachmentId);
    return NextResponse.json({ error: "Could not read attachment from storage." }, { status: 500 });
  }

  // Bound the document BEFORE reading and base64-encoding it: the storage
  // object's declared size is the earliest point the size is available, and
  // encoding an oversized file would waste memory for a request the provider
  // boundary would reject anyway.
  if (fileData.size > PROVIDER_ATTACHMENT_MAX_RAW_BYTES) {
    await serviceSupabase
      .from("spensa_attachments" as never)
      .update({ status: "failed", updated_at: new Date().toISOString() } as never)
      .eq("id", attachmentId);
    return NextResponse.json({ error: "This file is too large to extract." }, { status: 413 });
  }

  const imageBuffer = await fileData.arrayBuffer();
  const imageBase64 = Buffer.from(imageBuffer).toString("base64");

  const ctx = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: serviceSupabase,
  };

  let extraction;
  try {
    extraction = await extractReceiptFromImage(
      ctx,
      imageBase64,
      att.mime_type as "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf",
      { privacyModeEnabled: profile.privacy_mode_enabled },
    );
  } catch (err) {
    if (err instanceof NoProviderConfiguredError) {
      await serviceSupabase
        .from("spensa_attachments" as never)
        .update({ status: "failed", updated_at: new Date().toISOString() } as never)
        .eq("id", attachmentId);
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    if (err instanceof ReceiptExtractionCapabilityError) {
      await serviceSupabase
        .from("spensa_attachments" as never)
        .update({ status: "failed", updated_at: new Date().toISOString() } as never)
        .eq("id", attachmentId);
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    if (err instanceof ReceiptExtractionUnsupportedDocumentError) {
      await serviceSupabase
        .from("spensa_attachments" as never)
        .update({ status: "failed", updated_at: new Date().toISOString() } as never)
        .eq("id", attachmentId);
      return NextResponse.json({ error: err.message }, { status: 415 });
    }
    if (err instanceof ReceiptExtractionPrivacyModeError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ProviderBoundaryBlockedError) {
      // Typed boundary block: never echo its payload-related details.
      await serviceSupabase
        .from("spensa_attachments" as never)
        .update({ status: "failed", updated_at: new Date().toISOString() } as never)
        .eq("id", attachmentId);
      return NextResponse.json({ error: "The document couldn't be processed safely." }, { status: 422 });
    }
    await serviceSupabase
      .from("spensa_attachments" as never)
      .update({ status: "failed", updated_at: new Date().toISOString() } as never)
      .eq("id", attachmentId);
    return NextResponse.json({ error: "Extraction failed." }, { status: 500 });
  }

  // Save extraction to metadata
  await serviceSupabase
    .from("spensa_attachments" as never)
    .update({
      extraction: extraction as never,
      status: "ready",
      updated_at: new Date().toISOString(),
    } as never)
    .eq("id", attachmentId);

  return NextResponse.json({ extraction, attachmentId });
}
