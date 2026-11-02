"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, Pencil, Trash2, CreditCard as CreditCardIcon } from "lucide-react";
import type { AccountRow, CreditLimitGroupSummary } from "@spencare/domain-application";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField, errorId } from "@/components/spencare/form-field";
import { EmptyState } from "@/components/spencare/empty-state";
import { toastConfirmed, toastError } from "@/lib/toast";
import { parseMoneyInput, minorUnitsToDisplay } from "@/lib/money-input";
import { formatMinorUnits } from "@/lib/currency-format";
import {
  createLimitGroupAction,
  updateLimitGroupAction,
  deleteLimitGroupAction,
  setAccountLimitGroupAction,
} from "./actions";

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatMoney(minor: number, currency: string): string {
  const f = formatMinorUnits(BigInt(Math.max(0, minor)), currency);
  return `${f.symbol}${f.integerPart}${f.decimalPart ? `.${f.decimalPart}` : ""}`;
}

function displayMoney(minor: number, currency: string, masked: boolean): string {
  if (masked) return `${formatMinorUnits(BigInt(0), currency).symbol}***`;
  return formatMoney(minor, currency);
}

function groupCurrency(group: CreditLimitGroupSummary, allCards: AccountRow[]): string {
  return group.cards[0]?.currency ?? allCards[0]?.currency ?? "INR";
}

// ─── Group Form Sheet (create + edit) ───────────────────────────────────────

interface GroupFormSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = create, defined = edit */
  group: CreditLimitGroupSummary | null;
  currency: string;
  onSaved: () => void;
}

function GroupFormSheet({ open, onOpenChange, group, currency, onSaved }: GroupFormSheetProps) {
  const [name, setName] = useState(group?.name ?? "");
  const [limitInput, setLimitInput] = useState(
    group ? minorUnitsToDisplay(group.limit_minor, currency) : "",
  );
  const [nameError, setNameError] = useState<string | undefined>();
  const [limitError, setLimitError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);

  // Reset local state when sheet re-opens for a different group.
  const lastGroupId = useRef<string | null | undefined>(undefined);
  if (lastGroupId.current !== (group?.id ?? null)) {
    lastGroupId.current = group?.id ?? null;
    // This runs during render; React allows state synchronization here.
  }

  function validate(): { nameOk: boolean; limitOk: boolean; minor: number } {
    let nameOk = true;
    let limitOk = true;
    let minor = 0;

    if (!name.trim()) {
      setNameError("Name is required.");
      nameOk = false;
    } else {
      setNameError(undefined);
    }

    const parsed = parseMoneyInput(limitInput, currency);
    if (parsed.error) {
      setLimitError(parsed.error);
      limitOk = false;
    } else if (parsed.minor <= 0) {
      setLimitError("Limit must be greater than zero.");
      limitOk = false;
    } else {
      setLimitError(undefined);
      minor = parsed.minor;
    }

    return { nameOk, limitOk, minor };
  }

  async function handleSave() {
    const { nameOk, limitOk, minor } = validate();
    if (!nameOk || !limitOk) return;

    setSaving(true);
    const result = group
      ? await updateLimitGroupAction(group.id, { name: name.trim(), limitMinor: minor })
      : await createLimitGroupAction(name.trim(), minor);
    setSaving(false);

    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed(group ? "Group updated." : "Group created.");
    onSaved();
    onOpenChange(false);
  }

  const title = group ? "Edit group" : "Create group";
  const description = group
    ? "Update the group name or shared credit limit."
    : "Create a shared credit limit for multiple credit cards.";

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setNameError(undefined);
          setLimitError(undefined);
        }
        onOpenChange(next);
      }}
    >
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>

        <div className="flex flex-col gap-4 py-4">
          <FormField id="group-name" label="Group name" error={nameError}>
            <Input
              id="group-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. HDFC Family"
              aria-describedby={nameError ? errorId("group-name") : undefined}
              disabled={saving}
            />
          </FormField>

          <FormField
            id="group-limit"
            label={`Shared credit limit (${currency})`}
            error={limitError}
          >
            <Input
              id="group-limit"
              value={limitInput}
              onChange={(e) => setLimitInput(e.target.value)}
              placeholder="e.g. 500000"
              inputMode="decimal"
              aria-describedby={limitError ? errorId("group-limit") : undefined}
              disabled={saving}
            />
          </FormField>
        </div>

        <SheetFooter>
          <Button onClick={handleSave} disabled={saving} size="touch">
            {saving ? "Saving…" : group ? "Update group" : "Create group"}
          </Button>
          <Button variant="outline" size="touch" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ─── Card Assignment Dialog ──────────────────────────────────────────────────

interface AssignCardsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: CreditLimitGroupSummary;
  /** All credit card accounts owned by the user. */
  allCards: AccountRow[];
  /** All groups (to detect a card's current group for move warnings). */
  allGroups: CreditLimitGroupSummary[];
  onAssigned: () => void;
}

function AssignCardsDialog({
  open,
  onOpenChange,
  group,
  allCards,
  allGroups,
  onAssigned,
}: AssignCardsDialogProps) {
  const [saving, setSaving] = useState<string | null>(null); // card id being toggled

  const assignedIds = new Set(group.cards.map((c) => c.id));

  // Map card id → other group name (if assigned elsewhere)
  const cardGroupName: Record<string, string> = {};
  for (const g of allGroups) {
    if (g.id === group.id) continue;
    for (const c of g.cards) cardGroupName[c.id] = g.name;
  }

  async function handleToggle(card: AccountRow) {
    setSaving(card.id);
    const isAssigned = assignedIds.has(card.id);
    const result = await setAccountLimitGroupAction(card.id, isAssigned ? null : group.id);
    setSaving(null);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed(isAssigned ? `${card.name} removed from group.` : `${card.name} added to group.`);
    onAssigned();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Manage cards — {group.name}</DialogTitle>
          <DialogDescription>
            Add or remove credit cards from this shared limit group.
          </DialogDescription>
        </DialogHeader>

        {allCards.length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">No credit cards found.</p>
        ) : (
          <ul className="space-y-2">
            {allCards.map((card) => {
              const inThisGroup = assignedIds.has(card.id);
              const inOtherGroup = cardGroupName[card.id];
              const isToggling = saving === card.id;
              return (
                <li
                  key={card.id}
                  className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CreditCardIcon className="size-4 text-muted-foreground shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{card.name}</p>
                      {inOtherGroup && !inThisGroup ? (
                        <p className="text-xs text-muted-foreground">Currently in &ldquo;{inOtherGroup}&rdquo;</p>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    variant={inThisGroup ? "outline" : "default"}
                    size="sm"
                    onClick={() => handleToggle(card)}
                    disabled={isToggling || saving !== null}
                    aria-label={inThisGroup ? `Remove ${card.name} from group` : `Add ${card.name} to group`}
                  >
                    {isToggling ? "…" : inThisGroup ? "Remove" : inOtherGroup ? "Move here" : "Add"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <DialogFooter>
          <Button variant="default" size="touch" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Delete confirmation ─────────────────────────────────────────────────────

interface DeleteGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: CreditLimitGroupSummary;
  onDeleted: () => void;
}

function DeleteGroupDialog({ open, onOpenChange, group, onDeleted }: DeleteGroupDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [deleting, setDeleting] = useState(false);

  async function handleConfirm() {
    setDeleting(true);
    const result = await deleteLimitGroupAction(group.id);
    setDeleting(false);
    if (!result.ok) {
      toastError(result.error.message);
      return;
    }
    toastConfirmed(`"${group.name}" deleted.`);
    onOpenChange(false);
    onDeleted();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
    >
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          cancelRef.current?.focus();
        }}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>Delete &ldquo;{group.name}&rdquo;?</DialogTitle>
          <DialogDescription>
            This removes the shared limit group. Your credit cards remain in your account — their{" "}
            individual limit fields are unaffected. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        {group.cards.length > 0 ? (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {group.cards.map((c) => (
              <li key={c.id} className="flex items-center gap-2">
                <CreditCardIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {c.name} will be unlinked from this group.
              </li>
            ))}
          </ul>
        ) : null}

        <DialogFooter>
          <Button variant="destructive" size="touch" onClick={handleConfirm} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete group"}
          </Button>
          <Button ref={cancelRef} variant="default" size="touch" onClick={() => onOpenChange(false)} disabled={deleting}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Group Card ──────────────────────────────────────────────────────────────

interface GroupCardProps {
  group: CreditLimitGroupSummary;
  allCards: AccountRow[];
  masked: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onManageCards: () => void;
}

function GroupCard({ group, allCards, masked, onEdit, onDelete, onManageCards }: GroupCardProps) {
  const currency = groupCurrency(group, allCards);
  const used = Math.max(0, group.totalUsedMinor);
  const available = Math.max(0, group.availableCreditMinor);
  const limit = group.limit_minor;
  const usedPct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium text-sm leading-tight truncate">{group.name}</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {group.cards.length === 0
                ? "No cards assigned"
                : group.cards.length === 1
                  ? group.cards[0]!.name
                  : `${group.cards.map((c) => c.name).join(", ")}`}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              onClick={onEdit}
              aria-label={`Edit ${group.name}`}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-destructive hover:text-destructive"
              onClick={onDelete}
              aria-label={`Delete ${group.name}`}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* Utilization bar */}
        <div className="space-y-1">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Used</span>
            <span className="font-medium">{displayMoney(used, currency, masked)}</span>
          </div>
          <div className="h-1.5 rounded-full bg-muted overflow-hidden" role="progressbar" aria-valuenow={usedPct} aria-valuemin={0} aria-valuemax={100} aria-label={`${usedPct}% utilized`}>
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${usedPct}%` }}
            />
          </div>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Available: <span className="text-success font-medium">{displayMoney(available, currency, masked)}</span></span>
            <span>Limit: {displayMoney(limit, currency, masked)}</span>
          </div>
        </div>

        <Button variant="outline" size="sm" className="w-full" onClick={onManageCards}>
          Manage cards
        </Button>
      </CardContent>
    </Card>
  );
}

// ─── Main export ─────────────────────────────────────────────────────────────

export interface CreditLimitGroupManagerProps {
  groups: CreditLimitGroupSummary[];
  /** All credit card accounts belonging to this user, for card assignment. */
  creditCards: AccountRow[];
  masked?: boolean;
}

export function CreditLimitGroupManager({ groups, creditCards, masked = false }: CreditLimitGroupManagerProps) {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const [editGroup, setEditGroup] = useState<CreditLimitGroupSummary | null>(null);
  const [deleteGroup, setDeleteGroup] = useState<CreditLimitGroupSummary | null>(null);
  const [manageCardsGroup, setManageCardsGroup] = useState<CreditLimitGroupSummary | null>(null);

  function refresh() {
    router.refresh();
  }

  const defaultCurrency = creditCards[0]?.currency ?? "INR";

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground shrink-0">
          <Users className="size-4" aria-hidden="true" />
          Shared Credit Limits
        </h2>
        <div className="flex-1 h-px bg-border" />
        <Button
          variant="ghost"
          size="sm"
          className="text-xs h-7 px-2"
          onClick={() => setCreateOpen(true)}
        >
          + Create group
        </Button>
      </div>

      {groups.length === 0 ? (
        <Card>
          <CardContent className="p-0">
            <EmptyState
              title="No shared limit groups"
              description="Create a group to pool the credit limit across multiple cards."
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {groups.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              allCards={creditCards}
              masked={masked}
              onEdit={() => setEditGroup(group)}
              onDelete={() => setDeleteGroup(group)}
              onManageCards={() => setManageCardsGroup(group)}
            />
          ))}
        </div>
      )}

      {/* Create sheet */}
      <GroupFormSheet
        open={createOpen}
        onOpenChange={setCreateOpen}
        group={null}
        currency={defaultCurrency}
        onSaved={refresh}
      />

      {/* Edit sheet */}
      {editGroup ? (
        <GroupFormSheet
          open={editGroup !== null}
          onOpenChange={(open) => { if (!open) setEditGroup(null); }}
          group={editGroup}
          currency={groupCurrency(editGroup, creditCards)}
          onSaved={refresh}
        />
      ) : null}

      {/* Delete dialog */}
      {deleteGroup ? (
        <DeleteGroupDialog
          open={deleteGroup !== null}
          onOpenChange={(open) => { if (!open) setDeleteGroup(null); }}
          group={deleteGroup}
          onDeleted={refresh}
        />
      ) : null}

      {/* Manage cards dialog */}
      {manageCardsGroup ? (
        <AssignCardsDialog
          open={manageCardsGroup !== null}
          onOpenChange={(open) => { if (!open) setManageCardsGroup(null); }}
          group={manageCardsGroup}
          allCards={creditCards}
          allGroups={groups}
          onAssigned={refresh}
        />
      ) : null}
    </div>
  );
}
