"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark &quot;{goal.name}&quot; as complete?</DialogTitle>
          <DialogDescription>
            Your saved amount will stay in this goal until you choose to release it to an account.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="touch" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button size="touch" onClick={handleConfirm} disabled={pending}>
            {pending ? "Saving…" : "Mark as complete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
