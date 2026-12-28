"use client";

import { useState, useEffect, useId } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  updateGoalSchema,
  type UpdateGoalInput,
  GOAL_CONTRIBUTION_FREQUENCIES,
  type GoalContributionFrequencyInput,
} from "@spencare/validation";
import type { AccountRow, GoalRow, GoalContributionPlanRow } from "@spencare/domain-application";
import { ACCOUNT_TYPE_LABELS, FREQUENCY_LABELS, calculateNextOccurrence, formatAccountDisplayName } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { FormField, errorId } from "@/components/spencare/form-field";
import { toastConfirmed, toastError } from "@/lib/toast";
import { parseMoneyInput, minorUnitsToDisplay } from "@/lib/money-input";
import {
  updateGoalAction,
  getGoalContributionPlanAction,
  createGoalContributionPlanAction,
  updateGoalContributionPlanAction,
  deleteGoalContributionPlanAction,
} from "./actions";

type Frequency = GoalContributionFrequencyInput;

interface PlanState {
  hasRecurring: "yes" | "no" | null;
  frequency: Frequency;
  anchorDay: number;
  amountDisplay: string;
  amountMinor: number | null;
}

function initialPlanState(plan: GoalContributionPlanRow | null): PlanState {
  if (!plan) return { hasRecurring: null, frequency: "monthly", anchorDay: 1, amountDisplay: "", amountMinor: null };
  return {
    hasRecurring: "yes",
    frequency: plan.frequency as Frequency,
    anchorDay: plan.anchor_day ?? 1,
    amountDisplay: minorUnitsToDisplay(plan.amount_minor, "INR"),
    amountMinor: plan.amount_minor,
  };
}

function parseMinor(raw: string): number {
  if (!raw) return 0;
  const { minor } = parseMoneyInput(raw, "INR");
  return minor;
}

function useMoneyField(initial: string) {
  const [display, setDisplay] = useState(initial);
  function onChange(raw: string, set: (minor: number) => void) {
    const cleaned = raw.replace(/[^0-9.]/g, "");
    const parts = cleaned.split(".");
    const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : cleaned;
    setDisplay(normalized);
    if (normalized === "" || normalized === ".") { set(0); return; }
    const { minor } = parseMoneyInput(normalized, "INR");
    set(minor);
  }
  return { display, setDisplay, onChange };
}

export function EditGoalSheet({
  goal,
  accounts,
  open,
  onOpenChange,
  onUpdated,
}: {
  goal: GoalRow;
  accounts: AccountRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => void;
}) {
  const formId = useId();
  const money = useMoneyField(minorUnitsToDisplay(goal.target_amount_minor, "INR"));
  const [existingPlan, setExistingPlan] = useState<GoalContributionPlanRow | null>(null);
  const [planState, setPlanState] = useState<PlanState>(() => initialPlanState(null));
  const [planLoading, setPlanLoading] = useState(false);

  const {
    control,
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(updateGoalSchema),
    defaultValues: {
      name: goal.name,
      targetAmountMinor: goal.target_amount_minor,
      targetDate: goal.target_date,
      fundingAccountId: goal.funding_account_id,
      term: goal.term,
    },
  });

  // Load existing contribution plan whenever the sheet opens
  useEffect(() => {
    if (!open) return;
    setPlanLoading(true);
    getGoalContributionPlanAction(goal.id).then((plan) => {
      setExistingPlan(plan);
      setPlanState(initialPlanState(plan));
      setPlanLoading(false);
    });
  }, [open, goal.id]);

  const selectableAccounts = accounts.some((a) => a.id === goal.funding_account_id)
    ? accounts
    : [...accounts, { id: goal.funding_account_id, name: "Current account" } as AccountRow];

  const showAnchorDay = planState.frequency === "weekly" || planState.frequency === "monthly" ||
    planState.frequency === "quarterly" || planState.frequency === "half_yearly";

  const nextContribution = planState.hasRecurring === "yes"
    ? calculateNextOccurrence(planState.frequency, planState.anchorDay || null, null)
    : null;

  async function onSubmit(data: UpdateGoalInput) {
    // 1. Update goal fields
    const goalResult = await updateGoalAction(goal.id, data);
    if (!goalResult.ok) {
      toastError(goalResult.error.message);
      return;
    }

    // 2. Handle contribution plan
    if (planState.hasRecurring === "no" && existingPlan) {
      const delResult = await deleteGoalContributionPlanAction(existingPlan.id);
      if (!delResult.ok) {
        toastError(delResult.error.message);
        return;
      }
    } else if (planState.hasRecurring === "yes") {
      const effectiveAmount = planState.amountMinor ?? 0;
      if (effectiveAmount <= 0) {
        toastError("Enter a contribution amount.");
        return;
      }
      const anchorDay = showAnchorDay ? planState.anchorDay : null;

      if (existingPlan) {
        const updResult = await updateGoalContributionPlanAction(existingPlan.id, {
          frequency: planState.frequency,
          amountMinor: effectiveAmount,
          anchorDay,
        });
        if (!updResult.ok) {
          toastError(updResult.error.message);
          return;
        }
      } else {
        const createResult = await createGoalContributionPlanAction({
          goalId: goal.id,
          frequency: planState.frequency,
          amountMinor: effectiveAmount,
          anchorDay,
        });
        if (!createResult.ok) {
          toastError(createResult.error.message);
          return;
        }
      }
    }

    toastConfirmed("Goal updated.");
    onUpdated();
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Edit {goal.name}</SheetTitle>
          <SheetDescription>Update your goal details and contribution schedule.</SheetDescription>
        </SheetHeader>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4 px-4">
          <FormField id={`${formId}-name`} label="Goal name" error={errors.name?.message}>
            <Input id={`${formId}-name`} {...register("name")} />
          </FormField>

          <FormField id={`${formId}-target`} label="Target amount (INR ₹)" error={errors.targetAmountMinor?.message}>
            <Controller
              control={control}
              name="targetAmountMinor"
              render={({ field }) => (
                <Input
                  id={`${formId}-target`}
                  inputMode="decimal"
                  value={money.display}
                  onChange={(e) => money.onChange(e.target.value, field.onChange)}
                  aria-describedby={errors.targetAmountMinor ? errorId(`${formId}-target`) : undefined}
                />
              )}
            />
          </FormField>

          <FormField id={`${formId}-date`} label="Target date (optional)">
            <Input id={`${formId}-date`} type="date" {...register("targetDate")} />
          </FormField>

          <Controller
            control={control}
            name="term"
            render={({ field }) => (
              <div className="space-y-1.5">
                <Label id={`${formId}-term-label`}>Goal length</Label>
                <RadioGroup aria-labelledby={`${formId}-term-label`} value={field.value} onValueChange={field.onChange} className="flex gap-5">
                  <div className="flex items-center gap-1.5">
                    <RadioGroupItem id={`${formId}-term-short`} value="short" />
                    <Label htmlFor={`${formId}-term-short`} className="font-normal cursor-pointer">Short term</Label>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <RadioGroupItem id={`${formId}-term-long`} value="long" />
                    <Label htmlFor={`${formId}-term-long`} className="font-normal cursor-pointer">Long term</Label>
                  </div>
                </RadioGroup>
              </div>
            )}
          />

          <Controller
            control={control}
            name="fundingAccountId"
            render={({ field }) => (
              <FormField
                id={`${formId}-account`}
                label="Funding account"
                error={errors.fundingAccountId?.message}
                hint="Changing this only affects future contributions — past transactions and balances are unchanged."
              >
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id={`${formId}-account`}>
                    <SelectValue placeholder="Choose an account" />
                  </SelectTrigger>
                  <SelectContent>
                    {selectableAccounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {formatAccountDisplayName(a)} · {ACCOUNT_TYPE_LABELS[a.type]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            )}
          />

          {/* Recurring contribution schedule */}
          <div className="space-y-2 rounded-lg border border-border/50 p-3.5">
            <p className="text-sm font-medium text-foreground">
              Are you planning to save regularly?
            </p>
            {planLoading ? (
              <p className="text-xs text-muted-foreground">Loading…</p>
            ) : (
              <>
                <RadioGroup
                  value={planState.hasRecurring ?? ""}
                  onValueChange={(v) =>
                    setPlanState((s) => ({
                      ...s,
                      hasRecurring: v as "yes" | "no",
                      amountDisplay: s.hasRecurring === "yes" ? "" : s.amountDisplay,
                      amountMinor: s.hasRecurring === "yes" ? null : s.amountMinor,
                    }))
                  }
                  className="flex gap-5"
                >
                  <div className="flex items-center gap-1.5">
                    <RadioGroupItem value="yes" id={`${formId}-rec-yes`} />
                    <Label htmlFor={`${formId}-rec-yes`} className="font-normal cursor-pointer">Yes</Label>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <RadioGroupItem value="no" id={`${formId}-rec-no`} />
                    <Label htmlFor={`${formId}-rec-no`} className="font-normal cursor-pointer">
                      No, I&apos;ll top up whenever I want
                    </Label>
                  </div>
                </RadioGroup>

                {planState.hasRecurring === "yes" && (
                  <div className="mt-3 space-y-3 pt-1">
                    <div className="space-y-1.5">
                      <Label htmlFor={`${formId}-freq`}>How often?</Label>
                      <Select
                        value={planState.frequency}
                        onValueChange={(v) =>
                          setPlanState((s) => ({ ...s, frequency: v as Frequency, anchorDay: 1 }))
                        }
                      >
                        <SelectTrigger id={`${formId}-freq`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {GOAL_CONTRIBUTION_FREQUENCIES.map((f) => (
                            <SelectItem key={f} value={f}>
                              {FREQUENCY_LABELS[f]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {showAnchorDay && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`${formId}-anchor`}>
                          {planState.frequency === "weekly" ? "Day of week" : "Contribution day"}
                        </Label>
                        {planState.frequency === "weekly" ? (
                          <Select
                            value={String(planState.anchorDay)}
                            onValueChange={(v) => setPlanState((s) => ({ ...s, anchorDay: Number(v) }))}
                          >
                            <SelectTrigger id={`${formId}-anchor`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(
                                (d, i) => (
                                  <SelectItem key={i + 1} value={String(i + 1)}>{d}</SelectItem>
                                ),
                              )}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Select
                            value={String(planState.anchorDay)}
                            onValueChange={(v) => setPlanState((s) => ({ ...s, anchorDay: Number(v) }))}
                          >
                            <SelectTrigger id={`${formId}-anchor`}><SelectValue placeholder="Day" /></SelectTrigger>
                            <SelectContent>
                              {[1, 2, 5, 10, 15, 20, 25].map((d) => (
                                <SelectItem key={d} value={String(d)}>
                                  {d === 1 ? "1st" : d === 2 ? "2nd" : d === 5 ? "5th" : `${d}th`}
                                </SelectItem>
                              ))}
                              <SelectItem value="28">28th</SelectItem>
                              <SelectItem value="29">29th (last day in Feb)</SelectItem>
                              <SelectItem value="30">30th (last day in short months)</SelectItem>
                              <SelectItem value="31">Last day of month</SelectItem>
                            </SelectContent>
                          </Select>
                        )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <Label htmlFor={`${formId}-contrib-amount`}>How much to save each time?</Label>
                      <div className="relative">
                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm select-none">₹</span>
                        <Input
                          id={`${formId}-contrib-amount`}
                          className="pl-7"
                          inputMode="decimal"
                          placeholder="Enter amount"
                          value={planState.amountDisplay}
                          onChange={(e) => {
                            const raw = e.target.value.replace(/[^0-9.]/g, "");
                            setPlanState((s) => ({
                              ...s,
                              amountDisplay: raw,
                              amountMinor: raw ? parseMinor(raw) : null,
                            }));
                          }}
                        />
                      </div>
                    </div>

                    {nextContribution && (
                      <p className="text-xs text-muted-foreground">
                        Next contribution:{" "}
                        {new Date(nextContribution + "T00:00:00Z").toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          timeZone: "UTC",
                        })}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          <Button type="submit" size="touch" className="w-full" disabled={isSubmitting || planLoading}>
            {isSubmitting ? "Saving…" : "Save changes"}
          </Button>
        </form>
        <SheetFooter />
      </SheetContent>
    </Sheet>
  );
}
