"use client";

import { useState, useCallback, useId } from "react";
import { PiggyBank, Pause, Play, Plus, Trash2, Info, ChevronRight } from "lucide-react";
import { calculateSmartSaveContribution, Money as DomainMoney, INR_SMART_SAVE_CONFIG, formatAccountDisplayName } from "@spencare/domain-core";
import type { SmartSaveConfig, SmartSaveTier } from "@spencare/domain-core";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { SmartSaveConfigRow, SmartSavePoolRow, SmartSaveTierJson } from "@spencare/domain-infra";
import { cn } from "@/lib/utils";
import { saveSmartSaveConfigAction, toggleSmartSaveEnabledAction, addSmartSaveAccountAction, removeSmartSaveAccountAction } from "./actions";

import type { AccountRow } from "@spencare/domain-infra";
type AccountInfo = Pick<AccountRow, "id" | "name" | "type" | "currency" | "balance_minor" | "is_archived" | "institution" | "last4">;

interface CurrencySection {
  currency: string;
  accounts: AccountInfo[];
  config: SmartSaveConfigRow | null;
  pool: SmartSavePoolRow | null;
  selectedAccountIds: string[];
}

interface Props {
  currencySections: CurrencySection[];
}

// ── Form tier state (all in major units for display) ─────────────────────────

interface TierFormState {
  minMajor: string;
  maxMajor: string;         // "" = unbounded (last tier)
  roundUpMajor: string;
  fixedMajor: string;
  percentStr: string;       // "0", "1", "2.5" — stored as num/100
}

function tierJsonToForm(t: SmartSaveTierJson): TierFormState {
  return {
    minMajor:    String(t.minAmountMinor / 100),
    maxMajor:    t.maxAmountMinor === null ? "" : String(t.maxAmountMinor / 100),
    roundUpMajor: String(t.roundUpToMinor / 100),
    fixedMajor:  String(t.fixedContributionMinor / 100),
    percentStr:  t.percentageDenominator === 0
      ? "0"
      : String((t.percentageNumerator / t.percentageDenominator) * 100),
  };
}

function defaultTierForm(minMajor: number): TierFormState {
  return { minMajor: String(minMajor), maxMajor: "", roundUpMajor: "10", fixedMajor: "0", percentStr: "0" };
}

function formToTierJson(f: TierFormState): SmartSaveTierJson {
  const minAmountMinor = Math.round((parseFloat(f.minMajor) || 0) * 100);
  const maxRaw = f.maxMajor.trim();
  const maxAmountMinor = maxRaw === "" ? null : Math.round((parseFloat(maxRaw) || 0) * 100);
  const roundUpToMinor = Math.round((parseFloat(f.roundUpMajor) || 0) * 100);
  const fixedContributionMinor = Math.round((parseFloat(f.fixedMajor) || 0) * 100);
  const pct = parseFloat(f.percentStr) || 0;
  return {
    minAmountMinor,
    maxAmountMinor,
    roundUpToMinor,
    fixedContributionMinor,
    percentageNumerator: pct,
    percentageDenominator: pct === 0 ? 1 : 100,
  };
}

// Convert SmartSaveTierJson[] to SmartSaveConfig for the domain engine
function tiersToConfig(currency: string, exclusionMajor: number, tiers: SmartSaveTierJson[]): SmartSaveConfig {
  return {
    currency,
    exclusionThresholdMinor: BigInt(Math.round(exclusionMajor * 100)),
    tiers: tiers.map<SmartSaveTier>((t) => ({
      minAmountMinor: BigInt(t.minAmountMinor),
      maxAmountMinor: t.maxAmountMinor === null ? null : BigInt(t.maxAmountMinor),
      roundUpToMinor: BigInt(Math.max(1, t.roundUpToMinor)),
      fixedContributionMinor: BigInt(t.fixedContributionMinor),
      percentageNumerator: BigInt(Math.round(t.percentageNumerator)),
      percentageDenominator: BigInt(Math.max(1, t.percentageDenominator)),
    })),
  };
}

function formatCurrency(minor: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(minor / 100);
}

// ── Top-level component ───────────────────────────────────────────────────────

export function SmartSaveConfigManager({ currencySections }: Props) {
  if (currencySections.length === 0) {
    return (
      <div className="space-y-4">
        <PageHeader />
        <div className="rounded-2xl border border-border bg-card p-10 text-center space-y-3">
          <PiggyBank className="size-10 text-muted-foreground mx-auto" />
          <p className="text-sm font-medium text-foreground">No eligible accounts</p>
          <p className="text-sm text-muted-foreground">
            Add a bank account to configure Smart Save.
          </p>
          <Button variant="outline" size="sm" asChild>
            <a href="/settings/accounts">Go to Accounts</a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader />
      {currencySections.map((section) => (
        <CurrencyConfigSection key={section.currency} section={section} />
      ))}
      <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-2">
        <p className="text-xs font-medium text-foreground">Configuration behaviour</p>
        <ul className="space-y-1.5 text-xs text-muted-foreground">
          {[
            "Changes apply to future transactions only. Historical contributions keep their original config.",
            "Each currency operates independently — INR and USD never share rules.",
            "Only selected bank accounts contribute when you record an eligible expense.",
          ].map((text) => (
            <li key={text} className="flex gap-1.5">
              <Info className="size-3.5 shrink-0 mt-0.5 text-muted-foreground/60" />
              {text}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PageHeader() {
  return (
    <div>
      <h1 className="text-2xl font-bold text-foreground">Smart Save</h1>
      <p className="text-sm text-muted-foreground">
        Configure how Smart Save captures contributions from your expenses.
      </p>
    </div>
  );
}

// ── Per-currency section ──────────────────────────────────────────────────────

function CurrencyConfigSection({ section }: { section: CurrencySection }) {
  const { currency, accounts, config, pool } = section;
  const [isEnabled, setIsEnabled] = useState(config?.is_enabled ?? false);
  const [isToggling, setIsToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [showTierEditor, setShowTierEditor] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(section.selectedAccountIds));
  const [togglingAccountId, setTogglingAccountId] = useState<string | null>(null);

  async function handleAccountToggle(accountId: string) {
    if (!config) return;
    setTogglingAccountId(accountId);
    const isSelected = selectedIds.has(accountId);
    const result = isSelected
      ? await removeSmartSaveAccountAction(config.id, accountId)
      : await addSmartSaveAccountAction(config.id, accountId, currency);
    if (result.ok) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (isSelected) next.delete(accountId); else next.add(accountId);
        return next;
      });
    }
    setTogglingAccountId(null);
  }

  const hasConfig = config !== null;
  const confirmedMinor = pool
    ? Math.max(0, pool.total_captured_minor - pool.total_released_minor - pool.total_reversed_minor)
    : 0;

  async function handleToggle() {
    setIsToggling(true);
    setToggleError(null);
    const result = await toggleSmartSaveEnabledAction(currency, !isEnabled);
    if (result.ok) {
      setIsEnabled((p) => !p);
    } else {
      setToggleError(result.error);
    }
    setIsToggling(false);
  }

  return (
    <div className="rounded-2xl border border-border bg-card overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <span className="text-base font-semibold text-foreground">{currency}</span>
          <Badge variant={hasConfig ? (isEnabled ? "default" : "secondary") : "outline"} className="text-xs">
            {!hasConfig ? "Not configured" : isEnabled ? "Active" : "Paused"}
          </Badge>
        </div>
        {hasConfig && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleToggle}
            disabled={isToggling}
            className="h-8"
          >
            {isEnabled ? (
              <><Pause className="size-3.5 mr-1.5" />Pause</>
            ) : (
              <><Play className="size-3.5 mr-1.5" />Resume</>
            )}
          </Button>
        )}
      </div>

      {toggleError && (
        <div className="px-6 py-2 text-xs text-destructive border-b border-border bg-destructive/5">
          {toggleError}
        </div>
      )}

      {/* Account selection */}
      <div className="px-6 py-4 border-b border-border">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
          {hasConfig ? `Contributing accounts (${selectedIds.size} of ${accounts.length})` : `Eligible accounts (${accounts.length})`}
        </p>
        {accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No bank accounts in {currency}.</p>
        ) : (
          <div className="space-y-1">
            {accounts.map((a) => (
              <div key={a.id} className="flex items-center justify-between py-1">
                <span className="text-sm text-foreground">{formatAccountDisplayName(a)}</span>
                {hasConfig ? (
                  <button
                    onClick={() => handleAccountToggle(a.id)}
                    disabled={togglingAccountId === a.id}
                    className={cn(
                      "size-5 rounded border shrink-0 flex items-center justify-center transition-colors",
                      selectedIds.has(a.id)
                        ? "bg-primary border-primary text-primary-foreground"
                        : "border-input bg-background",
                      togglingAccountId === a.id && "opacity-50 cursor-wait",
                    )}
                    aria-pressed={selectedIds.has(a.id)}
                    aria-label={selectedIds.has(a.id) ? `Remove ${formatAccountDisplayName(a)} from Smart Save` : `Add ${formatAccountDisplayName(a)} to Smart Save`}
                  >
                    {selectedIds.has(a.id) && <span className="text-[9px] leading-none">✓</span>}
                  </button>
                ) : (
                  <span className="text-xs text-muted-foreground capitalize">{a.type}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Pool snapshot (only if configured) */}
      {hasConfig && pool && (
        <div className="px-6 py-4 border-b border-border">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-3">
            Current pool
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <MiniStat label="Allocated" value={formatCurrency(confirmedMinor, currency)} />
            <MiniStat label="Lifetime captured" value={formatCurrency(pool.total_captured_minor, currency)} />
            <MiniStat label="Released" value={formatCurrency(pool.total_released_minor, currency)} />
            {pool.total_pending_cc_minor > 0 && (
              <MiniStat label="Pending CC" value={formatCurrency(pool.total_pending_cc_minor, currency)} />
            )}
          </div>
        </div>
      )}

      {/* Tier editor */}
      <div className="px-6 py-4">
        {hasConfig ? (
          <>
            <button
              className="flex items-center justify-between w-full text-left mb-3 group"
              onClick={() => setShowTierEditor((p) => !p)}
            >
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide group-hover:text-foreground transition-colors">
                Contribution tiers
              </p>
              <ChevronRight
                className={cn(
                  "size-4 text-muted-foreground transition-transform",
                  showTierEditor && "rotate-90",
                )}
              />
            </button>
            {showTierEditor && (
              <TierEditor
                currency={currency}
                initialTiers={config.tiers}
                initialExclusionMinor={config.exclusion_threshold_minor}
                isEnabled={isEnabled}
              />
            )}
          </>
        ) : (
          <ActivateSection currency={currency} accounts={accounts} />
        )}
      </div>
    </div>
  );
}

// ── Tier editor ───────────────────────────────────────────────────────────────

function TierEditor({
  currency,
  initialTiers,
  initialExclusionMinor,
  isEnabled,
}: {
  currency: string;
  initialTiers: SmartSaveTierJson[];
  initialExclusionMinor: number;
  isEnabled: boolean;
}) {
  const [exclusionMajor, setExclusionMajor] = useState(String(initialExclusionMinor / 100));
  const [tiers, setTiers] = useState<TierFormState[]>(initialTiers.map(tierJsonToForm));
  const [previewMajor, setPreviewMajor] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const exclId = useId();
  const prevId = useId();

  const updateTier = useCallback((i: number, patch: Partial<TierFormState>) => {
    setTiers((prev) => prev.map((t, idx) => idx === i ? { ...t, ...patch } : t));
  }, []);

  const addTier = useCallback(() => {
    setTiers((prev) => {
      const last = prev[prev.length - 1];
      const lastMin = parseFloat(last?.minMajor ?? "0") || 0;
      const lastMax = last?.maxMajor ? parseFloat(last.maxMajor) || 0 : lastMin + 100;
      // Set the previous last tier's max to lastMax and add new unbounded tier
      const updated = prev.map((t, i) =>
        i === prev.length - 1 ? { ...t, maxMajor: String(lastMax) } : t,
      );
      return [...updated, defaultTierForm(lastMax + 0.01)];
    });
  }, []);

  const removeTier = useCallback((i: number) => {
    setTiers((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((_, idx) => idx !== i);
      // Last tier must be unbounded
      return next.map((t, idx) => idx === next.length - 1 ? { ...t, maxMajor: "" } : t);
    });
  }, []);

  // Live preview using domain engine (pure bigint, no float)
  const previewContribution = (() => {
    const major = parseFloat(previewMajor);
    if (isNaN(major) || major <= 0) return null;
    try {
      const tierJsons = tiers.map(formToTierJson);
      const cfg = tiersToConfig(currency, parseFloat(exclusionMajor) || 0, tierJsons);
      const amount = DomainMoney.fromMinorUnits(BigInt(Math.round(major * 100)), currency);
      const result = calculateSmartSaveContribution(amount, cfg);
      if (!result) return "No contribution (below threshold or no matching tier)";
      return formatCurrency(Number(result.amountMinorUnits), currency);
    } catch {
      return null;
    }
  })();

  async function handleSave() {
    setSaveError(null);
    setSavedOk(false);
    setIsSaving(true);
    try {
      const tierJsons = tiers.map(formToTierJson);
      // Ensure last tier is unbounded
      if (tierJsons.length > 0) tierJsons[tierJsons.length - 1]!.maxAmountMinor = null;
      const result = await saveSmartSaveConfigAction(
        currency,
        Math.round((parseFloat(exclusionMajor) || 0) * 100),
        tierJsons,
        isEnabled,
      );
      if (result.ok) {
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 3000);
      } else {
        setSaveError(result.error);
      }
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Exclusion threshold */}
      <div>
        <label htmlFor={exclId} className="text-sm font-medium text-foreground block mb-1">
          Minimum transaction ({currency})
        </label>
        <p className="text-xs text-muted-foreground mb-2">
          Expenses below this amount are skipped.
        </p>
        <input
          id={exclId}
          type="number"
          min="0"
          step="0.01"
          value={exclusionMajor}
          onChange={(e) => setExclusionMajor(e.target.value)}
          className="w-32 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
        />
      </div>

      {/* Tiers */}
      <div>
        <p className="text-sm font-medium text-foreground mb-3">Contribution tiers</p>
        <p className="text-xs text-muted-foreground mb-3">
          Each tier applies when a transaction falls in its amount range.
          The contribution = round-up + fixed + percentage of original amount.
        </p>
        <div className="space-y-3">
          {tiers.map((tier, i) => (
            <TierRow
              key={i}
              tier={tier}
              index={i}
              isLast={i === tiers.length - 1}
              canRemove={tiers.length > 1}
              currency={currency}
              onChange={(patch) => updateTier(i, patch)}
              onRemove={() => removeTier(i)}
            />
          ))}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="mt-3 text-xs"
          onClick={addTier}
        >
          <Plus className="size-3.5 mr-1.5" />
          Add tier
        </Button>
      </div>

      {/* Live preview */}
      <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
        <p className="text-sm font-medium text-foreground">Contribution preview</p>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm text-muted-foreground">If I spend</span>
          <input
            id={prevId}
            type="number"
            min="0"
            step="0.01"
            value={previewMajor}
            onChange={(e) => setPreviewMajor(e.target.value)}
            placeholder="0.00"
            className="w-28 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
          />
          <span className="text-sm text-muted-foreground">{currency}, contribution will be:</span>
          <span className={cn(
            "text-sm font-semibold",
            previewContribution && previewContribution.startsWith("No") ? "text-muted-foreground" : "text-foreground",
          )}>
            {previewMajor
              ? (previewContribution ?? "Invalid config")
              : <span className="text-muted-foreground">enter an amount above</span>}
          </span>
        </div>
      </div>

      {/* Save */}
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          onClick={handleSave}
          disabled={isSaving}
        >
          {isSaving ? "Saving…" : "Save configuration"}
        </Button>
        {saveError && <p className="text-sm text-destructive">{saveError}</p>}
        {savedOk && <p className="text-sm text-green-600 dark:text-green-400">Saved.</p>}
      </div>
      <p className="text-xs text-muted-foreground">
        Changes apply to future transactions only. Historical contributions retain their original config snapshot.
      </p>
    </div>
  );
}

// ── Single tier row ───────────────────────────────────────────────────────────

function TierRow({
  tier,
  index,
  isLast,
  canRemove,
  currency,
  onChange,
  onRemove,
}: {
  tier: TierFormState;
  index: number;
  isLast: boolean;
  canRemove: boolean;
  currency: string;
  onChange: (patch: Partial<TierFormState>) => void;
  onRemove: () => void;
}) {
  const rangeLabel = isLast
    ? `Tier ${index + 1}: ${tier.minMajor || "0"}+ ${currency}`
    : `Tier ${index + 1}: ${tier.minMajor || "0"} – ${tier.maxMajor || "?"} ${currency}`;

  return (
    <div className="rounded-xl border border-border p-4 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-foreground">{rangeLabel}</span>
        {canRemove && (
          <button
            onClick={onRemove}
            className="text-muted-foreground hover:text-destructive transition-colors p-1 rounded"
            aria-label="Remove tier"
          >
            <Trash2 className="size-3.5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <FieldInput
          label="Min amount"
          value={tier.minMajor}
          onChange={(v) => onChange({ minMajor: v })}
          disabled={index === 0}
          hint="Transaction range start"
        />
        {!isLast && (
          <FieldInput
            label="Max amount"
            value={tier.maxMajor}
            onChange={(v) => onChange({ maxMajor: v })}
            hint="Transaction range end"
          />
        )}
        <FieldInput
          label="Round-up to next"
          value={tier.roundUpMajor}
          onChange={(v) => onChange({ roundUpMajor: v })}
          hint="e.g. 10 = next multiple of ₹10"
        />
        <FieldInput
          label="Fixed addition"
          value={tier.fixedMajor}
          onChange={(v) => onChange({ fixedMajor: v })}
          hint="Fixed amount added per transaction"
        />
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Percentage of transaction</label>
          <div className="flex items-center gap-1">
            <input
              type="number"
              min="0"
              max="100"
              step="0.1"
              value={tier.percentStr}
              onChange={(e) => onChange({ percentStr: e.target.value })}
              className="w-20 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
            <span className="text-sm text-muted-foreground">%</span>
          </div>
          <p className="text-xs text-muted-foreground/60">0 = no percentage</p>
        </div>
      </div>
    </div>
  );
}

function FieldInput({
  label,
  value,
  onChange,
  hint,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground">{label}</label>
      <input
        type="number"
        min="0"
        step="0.01"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className={cn(
          "w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary",
          disabled && "opacity-50 cursor-not-allowed",
        )}
      />
      {hint && <p className="text-xs text-muted-foreground/60">{hint}</p>}
    </div>
  );
}

// ── Activate (unconfigured state) ─────────────────────────────────────────────

function ActivateSection({ currency, accounts }: { currency: string; accounts: AccountInfo[] }) {
  const [isActivating, setIsActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Build default config from INR baseline, scaled if needed
  // For non-INR currencies, the user will adjust tiers after activation.
  async function handleActivate() {
    setIsActivating(true);
    setError(null);
    try {
      const defaultConfig = INR_SMART_SAVE_CONFIG;
      const tiers: SmartSaveTierJson[] = defaultConfig.tiers.map((t) => ({
        minAmountMinor: Number(t.minAmountMinor),
        maxAmountMinor: t.maxAmountMinor === null ? null : Number(t.maxAmountMinor),
        roundUpToMinor: Number(t.roundUpToMinor),
        fixedContributionMinor: Number(t.fixedContributionMinor),
        percentageNumerator: Number(t.percentageNumerator),
        percentageDenominator: Number(t.percentageDenominator),
      }));
      const result = await saveSmartSaveConfigAction(
        currency,
        Number(defaultConfig.exclusionThresholdMinor),
        tiers,
        true,
      );
      if (!result.ok) setError(result.error);
    } finally {
      setIsActivating(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Smart Save for {currency} is not configured. Activating will set up the default contribution
        tiers, which you can edit after activation.
      </p>
      {accounts.length === 0 && (
        <p className="text-sm text-amber-600 dark:text-amber-400">
          No eligible accounts in {currency}. Add a bank account first.
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button
        size="sm"
        onClick={handleActivate}
        disabled={isActivating || accounts.length === 0}
      >
        <PiggyBank className="size-3.5 mr-1.5" />
        {isActivating ? "Activating…" : `Activate Smart Save for ${currency}`}
      </Button>
    </div>
  );
}

// ── Mini stat ─────────────────────────────────────────────────────────────────

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-0.5">{label}</p>
      <p className="text-sm font-semibold text-foreground">{value}</p>
    </div>
  );
}
