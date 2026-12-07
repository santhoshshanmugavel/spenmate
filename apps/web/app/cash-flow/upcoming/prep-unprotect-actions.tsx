"use client";

import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { Money as DomainMoney } from "@spencare/domain-core";
import type { PlannedCommitmentRow } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Money } from "@/components/spencare/money";
import { toastConfirmed, toastError } from "@/lib/toast";
import { minorUnitsToDisplay } from "@/lib/money-input";
import { unprotectOccurrenceAction } from "./actions";

const CURRENCY = "INR";

interface PrepUnprotectActionsProps {
  occurrenceId: string;
  commitmentId: string;
  amountMinor: number;
  commitment: PlannedCommitmentRow;
  onChanged: () => void;
}

export function PrepUnprotectActions({
  occurrenceId,
  commitmentId,
  amountMinor,
  commitment,
  onChanged,
}: PrepUnprotectActionsProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleUnprotect() {
    setLoading(true);
    const result = await unprotectOccurrenceAction({ occurrenceId, commitmentId, amountMinor });
    setLoading(false);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed(`Protection removed for ${commitment.name}.`);
    setOpen(false);
    onChanged();
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 w-6 p-0 text-muted-foreground/40 hover:text-muted-foreground shrink-0"
        onClick={() => setOpen(true)}
        aria-label="Remove protection"
        title="Remove protection"
      >
        <RotateCcw className="size-3" />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Remove {minorUnitsToDisplay(amountMinor, CURRENCY)} protection?
            </DialogTitle>
            <DialogDescription>
              This frees up {minorUnitsToDisplay(amountMinor, CURRENCY)} in your Safe-to-Spend.
              Your commitment and its future payments stay unchanged — you can protect again any time.
            </DialogDescription>
          </DialogHeader>

          <div className="divide-y divide-border">
            <div className="flex justify-between py-3 text-sm">
              <span className="text-muted-foreground">Commitment</span>
              <span className="font-medium">{commitment.name}</span>
            </div>
            <div className="flex justify-between py-3 text-sm">
              <span className="text-muted-foreground">Amount to free up</span>
              <Money
                value={DomainMoney.fromMinorUnits(BigInt(amountMinor), CURRENCY)}
                masked={false}
                size="body"
                className="font-medium"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={loading}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleUnprotect} disabled={loading}>
              {loading ? "Removing…" : "Remove protection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
