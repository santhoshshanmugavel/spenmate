"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { formatAccountDisplayName, Money as DomainMoney } from "@spencare/domain-core";
import type {
  AccountRow,
  CreditCardPaymentSourceRow,
  CreditRelationship,
  CreditRelationshipAccounting,
} from "@spencare/domain-application";
import type { CardReserveDetail } from "@spencare/domain-infra";
import { Money } from "@/components/spencare/money";
import { AccountCard, accountsNeedingIdDisambiguation } from "@/components/spencare/account-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertCircle,
  ChevronRight,
  CreditCard,
  Layers,
  Plus,
  CheckCircle2,
  Settings2,
  X,
} from "lucide-react";
import type { CreditCardBillingStatusView } from "./account-details-sheet";
import {
  createRelationshipAction,
  createRelationshipWithCardsAction,
  addCardToRelationshipAction,
  removeCardFromRelationshipAction,
  updateRelationshipAction,
  setRelationshipPaymentSourceAction,
  closeRelationshipAction,
} from "./actions";

function money(minor: number, currency: string) {
  return DomainMoney.fromMinorUnits(BigInt(minor), currency);
}

function UtilizationBar({ percent }: { percent: number }) {
  const color = percent >= 90 ? "bg-destructive" : percent >= 50 ? "bg-warning" : "bg-primary";
  return (
    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
      <div
        className={[color, "h-full rounded-full transition-all"].join(" ")}
        style={{ width: `${Math.min(100, percent)}%` }}
      />
    </div>
  );
}

// ─── Create Relationship Multi-Step Flow ────────────────────────────────────

type CreateStep = "select" | "configure" | "review";

function CreateRelationshipFlow({
  open,
  onOpenChange,
  standaloneCards,
  onAddAccount,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  standaloneCards: AccountRow[];
  onAddAccount?: () => void;
}) {
  const router = useRouter();
  const [step, setStep] = useState<CreateStep>("select");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [limitStr, setLimitStr] = useState("");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setStep("select");
    setSelectedIds([]);
    setName("");
    setLimitStr("");
    setError(null);
  }

  function handleClose() {
    reset();
    onOpenChange(false);
  }

  const selectedCards = standaloneCards.filter((c) => selectedIds.includes(c.id));
  const selectedCurrency = selectedCards[0]?.currency ?? null;
  const eligibleForSelection = standaloneCards.filter(
    (c) => !selectedCurrency || c.currency === selectedCurrency,
  );
  const ineligibleCurrency = standaloneCards.filter(
    (c) => selectedCurrency && c.currency !== selectedCurrency,
  );

  function toggleCard(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function handleNext() {
    setError(null);
    if (step === "select") {
      if (selectedIds.length < 2) {
        setError("Select at least two cards to create a shared group.");
        return;
      }
      setStep("configure");
    } else if (step === "configure") {
      if (!name.trim()) { setError("Group name is required."); return; }
      const limitMajor = parseFloat(limitStr.replace(/,/g, ""));
      if (isNaN(limitMajor) || limitMajor <= 0) { setError("Enter a valid shared credit limit."); return; }
      setStep("review");
    }
  }

  function handleBack() {
    setError(null);
    if (step === "configure") setStep("select");
    else if (step === "review") setStep("configure");
  }

  const limitMinor = Math.round(parseFloat(limitStr.replace(/,/g, "")) * 100) || 0;
  const totalUsedMinor = selectedCards.reduce((s, c) => s + (c.card_debt_minor ?? 0), 0);
  const availableMinor = Math.max(0, limitMinor - totalUsedMinor);
  const utilization = limitMinor > 0 ? Math.min(100, (totalUsedMinor / limitMinor) * 100) : 0;
  const currency = selectedCurrency ?? "INR";

  function handleCreate() {
    setError(null);
    startTransition(async () => {
      const result = await createRelationshipWithCardsAction({
        name: name.trim(),
        creditLimitMinor: limitMinor,
        currency,
        accountIds: selectedIds,
      });
      if (!result.ok) {
        setError(result.error);
        setStep("configure");
        return;
      }
      router.refresh();
      handleClose();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {step === "select" && "Select cards to group"}
            {step === "configure" && "Configure shared relationship"}
            {step === "review" && "Review and confirm"}
          </DialogTitle>
          <DialogDescription>
            {step === "select" && "Choose cards that share one issuer credit limit."}
            {step === "configure" && "Enter the shared credit limit — not a sum of individual limits."}
            {step === "review" && "Confirm the details before creating the shared group."}
          </DialogDescription>
        </DialogHeader>

        {step === "select" && (
          <div className="space-y-3 py-1">
            {standaloneCards.length < 2 ? (
              <div className="space-y-3 py-1">
                <p className="text-sm text-muted-foreground">
                  Add at least two standalone credit cards to create a shared credit relationship.
                </p>
                {onAddAccount && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => { handleClose(); onAddAccount(); }}
                  >
                    <Plus className="size-3.5 mr-1.5" />Add credit card
                  </Button>
                )}
              </div>
            ) : (
              <>
                <div
                  className="divide-y divide-border rounded-lg border border-border overflow-hidden"
                  role="group"
                  aria-label="Select cards to group"
                >
                  {eligibleForSelection.map((acc) => {
                    const isSelected = selectedIds.includes(acc.id);
                    const used = acc.card_debt_minor ?? 0;
                    const limit = acc.credit_limit_minor ?? 0;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => toggleCard(acc.id)}
                        className={`w-full px-4 py-3 text-left flex items-start justify-between gap-3 transition-colors hover:bg-accent/50 ${isSelected ? "bg-accent" : ""}`}
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium truncate">{acc.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {acc.currency}
                            {limit > 0 ? ` · Current individual limit ${(limit / 100).toLocaleString("en-IN")}` : ""}
                            {used > 0 ? ` · Outstanding ${(used / 100).toLocaleString("en-IN")}` : ""}
                          </p>
                        </div>
                        {isSelected
                          ? <CheckCircle2 className="size-4 text-primary shrink-0 mt-0.5" />
                          : <div className="size-4 shrink-0 mt-0.5 rounded-full border-2 border-muted-foreground/40" />
                        }
                      </button>
                    );
                  })}
                </div>
                {ineligibleCurrency.length > 0 && (
                  <div className="rounded-lg bg-muted/40 px-3 py-2 space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Not eligible (different currency)</p>
                    {ineligibleCurrency.map((acc) => (
                      <p key={acc.id} className="text-xs text-muted-foreground pl-1">
                        {acc.name} · {acc.currency}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}
            {error && (
              <p className="text-sm text-destructive flex items-center gap-1.5">
                <AlertCircle className="size-3.5 shrink-0" />{error}
              </p>
            )}
          </div>
        )}

        {step === "configure" && (
          <div className="space-y-4 py-1">
            <div className="rounded-lg bg-muted/40 px-3 py-2.5 flex flex-wrap gap-1.5">
              {selectedCards.map((c) => (
                <Badge key={c.id} variant="secondary" className="text-xs">
                  {c.name}
                </Badge>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rel-name">Group name</Label>
              <Input
                id="rel-name"
                placeholder="e.g. IDFC FIRST Bank"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rel-limit">Shared credit limit ({currency})</Label>
              <Input
                id="rel-limit"
                inputMode="decimal"
                placeholder="e.g. 75000"
                value={limitStr}
                onChange={(e) => setLimitStr(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Enter the total limit shared by these cards. This is the issuer-set limit, not the sum of individual card limits.
              </p>
            </div>
            {error && (
              <p className="text-sm text-destructive flex items-center gap-1.5">
                <AlertCircle className="size-3.5 shrink-0" />{error}
              </p>
            )}
          </div>
        )}

        {step === "review" && (
          <div className="space-y-4 py-1">
            <div className="rounded-xl border border-border divide-y divide-border overflow-hidden text-sm">
              <div className="flex justify-between px-4 py-2.5">
                <span className="text-muted-foreground">Group name</span>
                <span className="font-medium">{name}</span>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <span className="text-muted-foreground">Currency</span>
                <span className="font-medium">{currency}</span>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <span className="text-muted-foreground">Shared limit</span>
                <span className="font-medium tabular-nums">
                  <Money value={money(limitMinor, currency)} masked={false} size="body" />
                </span>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <span className="text-muted-foreground">Combined outstanding</span>
                <span className="font-medium tabular-nums">
                  <Money value={money(totalUsedMinor, currency)} masked={false} size="body" />
                </span>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <span className="text-muted-foreground">Available credit</span>
                <span className="font-medium tabular-nums">
                  <Money value={money(availableMinor, currency)} masked={false} size="body" />
                </span>
              </div>
            </div>
            <div className="space-y-1">
              <UtilizationBar percent={utilization} />
              <p className="text-xs text-muted-foreground tabular-nums">
                {utilization.toFixed(1)}% utilization
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Cards in group</p>
              {selectedCards.map((c) => (
                <div key={c.id} className="flex items-center gap-2 text-sm">
                  <CreditCard className="size-3.5 text-muted-foreground shrink-0" />
                  <span>{c.name}</span>
                  <span className="text-muted-foreground">· {c.currency}</span>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              The shared limit is counted once. Each card retains its own account, transactions, and statement history.
            </p>
            {error && (
              <p className="text-sm text-destructive flex items-center gap-1.5">
                <AlertCircle className="size-3.5 shrink-0" />{error}
              </p>
            )}
          </div>
        )}

        <DialogFooter className="flex flex-row justify-between sm:justify-between">
          <Button
            type="button"
            variant="outline"
            onClick={step === "select" ? handleClose : handleBack}
          >
            {step === "select" ? "Cancel" : "Back"}
          </Button>
          {step !== "review" ? (
            <Button
              type="button"
              onClick={handleNext}
              disabled={standaloneCards.length < 2}
            >
              Next
            </Button>
          ) : (
            <Button
              type="button"
              onClick={handleCreate}
              disabled={isPending}
            >
              {isPending ? "Creating…" : "Create group"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Add Card to Group Dialog ────────────────────────────────────────────────

function AddCardDialog({
  open,
  onOpenChange,
  relationship,
  eligibleCards,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  relationship: CreditRelationship;
  eligibleCards: AccountRow[];
}) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleClose() {
    setSelectedId(null);
    setError(null);
    onOpenChange(false);
  }

  function handleAdd() {
    if (!selectedId) return;
    setError(null);
    startTransition(async () => {
      const result = await addCardToRelationshipAction(relationship.id, selectedId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.refresh();
      handleClose();
    });
  }

  const sameCurrencyCards = eligibleCards.filter((c) => c.currency === relationship.currency);
  const differentCurrencyCards = eligibleCards.filter((c) => c.currency !== relationship.currency);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Add card to &ldquo;{relationship.name}&rdquo;</DialogTitle>
          <DialogDescription>
            Only {relationship.currency} cards can join this group.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-1">
          {eligibleCards.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              All standalone credit cards are already in a shared group.
            </p>
          ) : (
            <>
              {sameCurrencyCards.length > 0 && (
                <div
                  className="divide-y divide-border rounded-lg border border-border overflow-hidden"
                  role="group"
                  aria-label="Select a card to add"
                >
                  {sameCurrencyCards.map((acc) => (
                    <button
                      key={acc.id}
                      type="button"
                      aria-pressed={selectedId === acc.id}
                      onClick={() => setSelectedId(acc.id)}
                      className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors hover:bg-accent/50 ${selectedId === acc.id ? "bg-accent" : ""}`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{acc.name}</p>
                        <p className="text-xs text-muted-foreground">{acc.currency}</p>
                      </div>
                      {selectedId === acc.id
                        ? <CheckCircle2 className="size-4 text-primary shrink-0" />
                        : <div className="size-4 rounded-full border-2 border-muted-foreground/40 shrink-0" />
                      }
                    </button>
                  ))}
                </div>
              )}
              {differentCurrencyCards.length > 0 && (
                <div className="rounded-lg bg-muted/40 px-3 py-2.5 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    Not eligible — different currency
                  </p>
                  {differentCurrencyCards.map((acc) => (
                    <p key={acc.id} className="text-xs text-muted-foreground pl-1">
                      {acc.name} · {acc.currency}
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
          {error && (
            <p className="text-sm text-destructive flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />{error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>Cancel</Button>
          <Button
            disabled={!selectedId || isPending || sameCurrencyCards.length === 0}
            onClick={handleAdd}
          >
            {isPending ? "Adding…" : "Add to group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Edit Relationship Dialog ─────────────────────────────────────────────────

function EditRelationshipDialog({
  open,
  onOpenChange,
  relationship,
  paymentSourceAccounts,
  canClose,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  relationship: CreditRelationship;
  paymentSourceAccounts: AccountRow[];
  canClose: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(relationship.name);
  const [limitStr, setLimitStr] = useState(String(relationship.creditLimitMinor / 100));
  const [paymentSourceId, setPaymentSourceId] = useState<string>(relationship.paymentSourceAccountId ?? "__none__");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const isClosed = Boolean(relationship.closedAt);
  const eligibleSources = paymentSourceAccounts.filter((a) => a.currency === relationship.currency);

  function handleClose() {
    setName(relationship.name);
    setLimitStr(String(relationship.creditLimitMinor / 100));
    setPaymentSourceId(relationship.paymentSourceAccountId ?? "__none__");
    setError(null);
    setConfirmClose(false);
    onOpenChange(false);
  }

  function handleSave() {
    setError(null);
    if (!name.trim()) { setError("Name is required."); return; }
    const limitMajor = parseFloat(limitStr.replace(/,/g, ""));
    if (isNaN(limitMajor) || limitMajor <= 0) { setError("Enter a valid shared credit limit."); return; }
    const limitMinor = Math.round(limitMajor * 100);
    startTransition(async () => {
      const result = await updateRelationshipAction(relationship.id, {
        name: name.trim(),
        creditLimitMinor: limitMinor,
      });
      if (!result.ok) { setError(result.error); return; }
      const sourceResult = await setRelationshipPaymentSourceAction(
        relationship.id,
        paymentSourceId === "__none__" ? null : paymentSourceId,
      );
      if (!sourceResult.ok) { setError(sourceResult.error); return; }
      router.refresh();
      handleClose();
    });
  }

  function handleCloseGroup() {
    setError(null);
    startTransition(async () => {
      const result = await closeRelationshipAction(relationship.id);
      if (!result.ok) { setError(result.error); return; }
      router.refresh();
      handleClose();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Edit shared group</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-1">
          {isClosed && (
            <p className="text-sm text-muted-foreground">This group is closed and read-only.</p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="edit-rel-name">Group name</Label>
            <Input
              id="edit-rel-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              disabled={isClosed}
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-rel-limit">Shared credit limit ({relationship.currency})</Label>
            <Input
              id="edit-rel-limit"
              inputMode="decimal"
              value={limitStr}
              onChange={(e) => setLimitStr(e.target.value)}
              disabled={isClosed}
            />
            <p className="text-xs text-muted-foreground">
              The total limit shared by all cards in this group.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-rel-source">Default payment source</Label>
            <Select value={paymentSourceId} onValueChange={setPaymentSourceId} disabled={isClosed}>
              <SelectTrigger id="edit-rel-source"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">None</SelectItem>
                {eligibleSources.map((a) => (
                  <SelectItem key={a.id} value={a.id}>{formatAccountDisplayName(a)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Used for future payments from this group. It never rewrites past payments.
            </p>
          </div>
          {error && (
            <p className="text-sm text-destructive flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />{error}
            </p>
          )}
          {canClose && !isClosed && (
            <div className="rounded-lg border border-dashed border-border p-3 space-y-2">
              {confirmClose ? (
                <>
                  <p className="text-sm">Close this group? Cards, statements and payment history are preserved.</p>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setConfirmClose(false)}>Cancel</Button>
                    <Button variant="destructive" size="sm" onClick={handleCloseGroup} disabled={isPending}>
                      {isPending ? "Closing…" : "Confirm close"}
                    </Button>
                  </div>
                </>
              ) : (
                <Button variant="outline" size="sm" className="w-full" onClick={() => setConfirmClose(true)}>
                  Close group (no cards)
                </Button>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={isPending || isClosed}>
            {isPending ? "Saving…" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Shared Relationship Card ────────────────────────────────────────────────

function SharedRelationshipCard({
  relationship,
  accounting,
  memberAccounts,
  standaloneCards,
  billingStatusByCardId,
  masked,
  paymentSourceAccounts,
  onEditAccount,
  onArchiveAccount,
}: {
  relationship: CreditRelationship;
  accounting: CreditRelationshipAccounting | undefined;
  memberAccounts: AccountRow[];
  standaloneCards: AccountRow[];
  billingStatusByCardId: Record<string, CreditCardBillingStatusView>;
  masked: boolean;
  paymentSourceAccounts: AccountRow[];
  onEditAccount: (account: AccountRow) => void;
  onArchiveAccount: (account: AccountRow) => void;
}) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [removingCard, setRemovingCard] = useState<AccountRow | null>(null);
  const [individualLimitStr, setIndividualLimitStr] = useState("");
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removePending, startRemoveTransition] = useTransition();

  const currency = relationship.currency;
  const util = accounting?.groupUtilizationPercent ?? 0;

  function handleRemove() {
    if (!removingCard) return;
    const major = Number(individualLimitStr.replace(/,/g, ""));
    if (!Number.isFinite(major) || major <= 0) {
      setRemoveError("Enter a valid individual limit confirmed by the issuer.");
      return;
    }
    setRemoveError(null);
    startRemoveTransition(async () => {
      const result = await removeCardFromRelationshipAction(
        relationship.id,
        removingCard.id,
        Math.round(major * 100),
      );
      if (!result.ok) {
        setRemoveError(result.error);
        return;
      }
      router.refresh();
      setRemovingCard(null);
      setIndividualLimitStr("");
    });
  }

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      {/* Relationship header */}
      <div className="px-4 pt-4 pb-3 bg-muted/20">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Layers className="size-3.5 text-muted-foreground shrink-0" />
              <span className="text-sm font-semibold">{relationship.name}</span>
              <Badge variant="secondary" className="text-xs font-normal">
                Shared limit · {currency}
              </Badge>
              {relationship.closedAt && (
                <Badge variant="outline" className="text-xs font-normal">Closed</Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Payment source:{" "}
              {relationship.paymentSourceAccountId
                ? paymentSourceAccounts.find((a) => a.id === relationship.paymentSourceAccountId)?.name ?? "Unavailable account"
                : "None"}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={`Edit ${relationship.name} group`}
            onClick={() => setEditOpen(true)}
          >
            <Settings2 className="size-3.5" />
          </Button>
        </div>

        {accounting && (
          <div className="mt-3 grid grid-cols-3 gap-3">
            <div>
              <p className="text-xs text-muted-foreground">Shared limit</p>
              <p className="text-sm font-semibold tabular-nums mt-0.5">
                <Money value={money(accounting.creditLimitMinor, currency)} masked={masked} size="body" />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Outstanding</p>
              <p className="text-sm font-semibold tabular-nums mt-0.5">
                <Money value={money(accounting.groupUsedMinor, currency)} masked={masked} size="body" />
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Available</p>
              <p className="text-sm font-semibold tabular-nums mt-0.5">
                <Money value={money(accounting.groupAvailableMinor, currency)} masked={masked} size="body" />
              </p>
            </div>
          </div>
        )}

        {accounting && (
          <div className="mt-3 space-y-1">
            <UtilizationBar percent={util} />
            <p className="text-xs text-muted-foreground tabular-nums">
              {util.toFixed(1)}% group utilization · {accounting.memberCount} {accounting.memberCount === 1 ? "card" : "cards"}
            </p>
          </div>
        )}
      </div>

      {/* Physical cards list */}
      <div className="px-4 py-2.5 border-t border-border">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
          Physical cards
        </p>
        <div className="space-y-1">
          {memberAccounts.map((acc) => {
            const billing = billingStatusByCardId[acc.id];
            const outstanding = acc.card_debt_minor ?? 0;
            return (
              <div
                key={acc.id}
                className="flex items-center gap-3 py-2 rounded-lg hover:bg-muted/40 px-2 -mx-2 group"
              >
                <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted">
                  <CreditCard className="size-3.5 text-muted-foreground" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate">{acc.name}</p>
                  {billing && (
                    <p className="text-xs text-muted-foreground">
                      Statement {billing.statementDate ? new Date(`${billing.statementDate}T00:00:00`).getDate() : "—"}
                      {billing.dueDate ? ` · Due ${new Date(`${billing.dueDate}T00:00:00`).getDate()}` : ""}
                    </p>
                  )}
                </div>
                <div className="shrink-0 text-right">
                  {outstanding > 0 ? (
                    <>
                      <p className="text-sm font-medium tabular-nums">
                        <Money value={money(outstanding, currency)} masked={masked} size="body" />
                      </p>
                      <p className="text-xs text-muted-foreground">outstanding</p>
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">No balance</p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-foreground"
                    aria-label={`Edit billing for ${acc.name}`}
                    onClick={() => onEditAccount(acc)}
                  >
                    <Settings2 className="size-3.5" />
                  </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-destructive opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
              aria-label={`Remove ${acc.name} from group`}
              onClick={() => { setRemovingCard(acc); setRemoveError(null); setIndividualLimitStr(""); }}
                  >
                    <X className="size-3.5" />
                  </Button>
                  <Link
                    href={`/credit-cards/${acc.id}`}
                    className="inline-flex items-center justify-center size-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                    aria-label={`Open detail for ${acc.name}`}
                  >
                    <ChevronRight className="size-3.5" />
                  </Link>
                </div>
              </div>
            );
          })}
          {memberAccounts.length === 0 && (
            <p className="text-sm text-muted-foreground py-2">No cards in this group yet.</p>
          )}
        </div>
      </div>

      {/* Add card footer */}
      <div className="px-4 py-2.5 border-t border-border bg-muted/10">
        <Button
          variant="ghost"
          size="sm"
          className="h-auto py-1 text-xs text-muted-foreground hover:text-foreground px-2 -ml-2"
          onClick={() => setAddOpen(true)}
        >
          <Plus className="size-3 mr-1" />Add another card
        </Button>
      </div>

      <AddCardDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        relationship={relationship}
        eligibleCards={standaloneCards}
      />

      <EditRelationshipDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        relationship={relationship}
        paymentSourceAccounts={paymentSourceAccounts}
        canClose={memberAccounts.length === 0}
      />

      <Dialog
        open={!!removingCard}
        onOpenChange={(v) => { if (!v) { setRemovingCard(null); setRemoveError(null); } }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              Remove {removingCard?.name} from {relationship.name}?
            </DialogTitle>
            <DialogDescription>
              This card will become independent. Its transactions, statements, payment history, and billing configuration are preserved. Enter the bank-confirmed individual limit to restore independent availability.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`individual-limit-${removingCard?.id}`}>Individual credit limit ({removingCard?.currency})</Label>
            <Input
              id={`individual-limit-${removingCard?.id}`}
              inputMode="decimal"
              value={individualLimitStr}
              onChange={(event) => setIndividualLimitStr(event.target.value)}
              placeholder="Issuer-confirmed limit"
            />
          </div>
          {removeError && (
            <p className="text-sm text-destructive flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" />{removeError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setRemovingCard(null); setRemoveError(null); setIndividualLimitStr(""); }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleRemove}
              disabled={removePending}
            >
              {removePending ? "Removing…" : "Remove from group"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Main CreditCardsSection ─────────────────────────────────────────────────

export function CreditCardsSection({
  accounts,
  masked,
  relationships,
  relationshipByCardId,
  accountingByRelationshipId,
  billingStatusByCardId,
  cardReservePerAccount,
  goalReservePerAccount,
  commitmentReservePerAccount,
  cardReserveDetails,
  paymentAccountNameByCardId,
  paymentSourceAccounts,
  paymentSources,
  onEdit,
  onArchive,
  onAddAccount,
}: {
  accounts: AccountRow[];
  masked: boolean;
  relationships: CreditRelationship[];
  relationshipByCardId: Record<string, CreditRelationship>;
  accountingByRelationshipId: Record<string, CreditRelationshipAccounting>;
  billingStatusByCardId: Record<string, CreditCardBillingStatusView>;
  cardReservePerAccount: Record<string, number>;
  goalReservePerAccount: Record<string, number>;
  commitmentReservePerAccount: Record<string, number>;
  cardReserveDetails: CardReserveDetail[];
  paymentAccountNameByCardId: Record<string, string>;
  paymentSources: CreditCardPaymentSourceRow[];
  paymentSourceAccounts: AccountRow[];
  onEdit: (account: AccountRow) => void;
  onArchive: (account: AccountRow) => void;
  onAddAccount?: () => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);

  const standaloneCards = accounts.filter((a) => !relationshipByCardId[a.id]);
  const standaloneCollisionIds = accountsNeedingIdDisambiguation(standaloneCards);

  const cardsByRelationshipId: Record<string, AccountRow[]> = {};
  for (const acc of accounts) {
    const rel = relationshipByCardId[acc.id];
    if (rel) {
      (cardsByRelationshipId[rel.id] ??= []).push(acc);
    }
  }

  return (
    <div className="space-y-4">
      {/* Section header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground shrink-0">
            <CreditCard className="size-4" aria-hidden="true" />
            Credit Cards
          </h2>
          <div className="flex-1 h-px bg-border" />
        </div>
        {standaloneCards.length >= 2 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-auto py-1 text-xs text-muted-foreground hover:text-foreground shrink-0 px-2"
            onClick={() => setCreateOpen(true)}
          >
            <Layers className="size-3 mr-1" />Group cards that share a limit
          </Button>
        )}
      </div>

      {standaloneCards.length === 1 && relationships.length === 0 && (
        <p className="text-xs text-muted-foreground">
          Have multiple cards that share a credit limit? Add another card to group them.
        </p>
      )}

      {accounts.length === 0 && (
        <div className="rounded-xl border border-dashed border-border p-6 text-center">
          <CreditCard className="size-6 mx-auto text-muted-foreground mb-2" />
          <p className="text-sm text-muted-foreground">No credit cards added yet.</p>
        </div>
      )}

      {/* Shared relationship groups */}
      {relationships.length > 0 && (
        <div className="space-y-3">
          {relationships.map((rel) => (
            <SharedRelationshipCard
              key={rel.id}
              relationship={rel}
              accounting={accountingByRelationshipId[rel.id]}
              memberAccounts={cardsByRelationshipId[rel.id] ?? []}
              standaloneCards={standaloneCards}
              billingStatusByCardId={billingStatusByCardId}
              masked={masked}
              paymentSourceAccounts={paymentSourceAccounts}
              onEditAccount={onEdit}
              onArchiveAccount={onArchive}
            />
          ))}
        </div>
      )}

      {/* Standalone cards grid */}
      {standaloneCards.length > 0 && (
        <div className="space-y-3">
          {relationships.length > 0 && (
            <p className="text-xs font-medium text-muted-foreground">Independent cards</p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {standaloneCards.map((account) => (
              <div
                key={account.id}
                className="[&>div]:border-0 [&>div]:shadow-none [&>div]:rounded-b-none flex flex-col overflow-hidden rounded-xl border border-border"
              >
                <AccountCard
                  account={account}
                  masked={masked}
                  onEdit={() => onEdit(account)}
                  onDelete={() => onArchive(account)}
                  onViewDetails={() => { /* navigate handled by the Manage card link below */ }}
                  cardReserveMinor={cardReservePerAccount[account.id] ?? 0}
                  goalReserveMinor={goalReservePerAccount[account.id] ?? 0}
                  commitmentReserveMinor={commitmentReservePerAccount[account.id] ?? 0}
                  cardReserveDetails={cardReserveDetails.filter((d) => d.paymentAccountId === account.id)}
                  paymentAccountName={paymentAccountNameByCardId[account.id] ?? null}
                  billingStatus={billingStatusByCardId[account.id] ?? null}
                  hasNameCollision={standaloneCollisionIds.has(account.id)}
                />
                <Link
                  href={`/credit-cards/${account.id}`}
                  className="flex items-center justify-between border-t border-border bg-muted/5 px-4 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Manage card details <ChevronRight className="size-3.5" />
                </Link>
              </div>
            ))}
          </div>
          {standaloneCards.length >= 2 && relationships.length === 0 && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="w-full rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground hover:text-foreground hover:border-border/80 transition-colors flex items-center justify-center gap-2"
            >
              <Layers className="size-4" />
              Group cards that share a limit
            </button>
          )}
        </div>
      )}

      <CreateRelationshipFlow
        open={createOpen}
        onOpenChange={setCreateOpen}
        standaloneCards={standaloneCards}
        onAddAccount={onAddAccount}
      />
    </div>
  );
}
