"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/spencare/confirm-dialog";
import { toastConfirmed, toastError } from "@/lib/toast";
import { completeGoalAction } from "./actions";
import type { GoalRow } from "@spencare/domain-application";

export function MarkCompleteDialog({
  goal,
  open,
  onOpenChange,
  onCompleted,
}: {
  goal: GoalRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted: () => void;
}) {
  const [pending, setPending] = useState(false);

  async function handleConfirm() {
    setPending(true);
    const result = await completeGoalAction(goal.id);
    setPending(false);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed("Goal marked as complete.");
    onCompleted();
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Mark "${goal.name}" as complete?`}
      description="Your saved amount will stay in this goal until you choose to release it to an account."
      confirmLabel={pending ? "Saving…" : "Mark as complete"}
      cancelLabel="Cancel"
      onConfirm={handleConfirm}
      confirmDisabled={pending}
    />
  );
}
