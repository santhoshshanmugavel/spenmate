"use client";

import { useRef, useState } from "react";
import {
  ConsequentialActionPreview,
  type ActionPreview,
  type ConsequentialActionState,
} from "@/components/spencare/consequential-action-preview";
import { confirmMcpProposalAction, cancelMcpProposalAction } from "./actions";

/**
 * The generic MCP proposal approval card: the client-side state machine over
 * ConsequentialActionPreview (the canonical confirmation UI) for a proposal
 * created by an MCP client and reviewed by the signed-in user on this page.
 *
 * The preview shown is the STORED preview from the database row (rendered by
 * the server component), never assistant-flavored text from the URL. Confirm
 * calls `confirmMcpProposalAction`, which routes through the canonical
 * `confirmCommand(ctx, id, "spensa")` cascade; on success the server action
 * redirects to the shared complete page, so this component only ever paints
 * "error" when the confirm genuinely failed (single-use/expiry/ownership are
 * enforced inside the confirm RPCs). A busy ref makes a double click a no-op
 * client-side; the DB row-lock + status flip is the real replay guard.
 */
export function McpProposalApprovalCard({
  confirmationId,
  preview,
  expiresAt,
}: {
  confirmationId: string;
  preview: ActionPreview;
  expiresAt: string;
}) {
  const [state, setState] = useState<ConsequentialActionState>("proposed");
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
  const busyRef = useRef(false);

  async function handleConfirm() {
    if (busyRef.current) return;
    busyRef.current = true;
    setState("confirming");
    try {
      const result = await confirmMcpProposalAction(confirmationId);
      if (result.ok === false) {
        busyRef.current = false;
        setState("error");
        setErrorMessage(result.error.message);
      }
      // result.ok === true → the server action already redirected to the
      // complete page; nothing more to paint here.
    } catch {
      busyRef.current = false;
      setState("error");
      setErrorMessage("This action couldn't be completed. Reload the page and try again.");
    }
  }

  async function handleCancel() {
    if (busyRef.current) return;
    busyRef.current = true;
    await cancelMcpProposalAction(confirmationId);
    setState("cancelled");
  }

  return (
    <div data-mcp-approval-card data-confirmation-id={confirmationId}>
      <ConsequentialActionPreview
        preview={preview}
        state={state}
        expiresAt={new Date(expiresAt)}
        errorMessage={errorMessage}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    </div>
  );
}
