"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import {
  ArrowDownLeft,
  ArrowRight,
  BellRing,
  Bike,
  Calendar,
  CarFront,
  Check,
  CheckCircle2,
  Coffee,
  CreditCard,
  Dumbbell,
  FileSpreadsheet,
  FileText,
  Film,
  Fuel,
  HeartPulse,
  Home,
  Hotel,
  Loader2,
  Pencil,
  PiggyBank,
  Plane,
  Plus,
  ReceiptText,
  Repeat,
  Shield,
  ShoppingBag,
  ShoppingBasket,
  Sparkles,
  TrendingUp,
  Utensils,
  Wallet,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import styles from "./landing.module.css";
import {
  formatInr,
  type LandingBudgetsGoalsPlansSceneData,
  type LandingKeepCurrentSceneData,
  type LandingSpensaMcpSceneData,
  type LandingStorySceneKind,
  type LandingUpcomingSceneData,
  type LandingVehiclesAnalyticsSceneData,
} from "@/lib/landing-content";

interface LandingFeatureVisualProps {
  sceneType: LandingStorySceneKind;
  keepCurrentScene: LandingKeepCurrentSceneData;
  upcomingScene: LandingUpcomingSceneData;
  budgetsGoalsPlansScene: LandingBudgetsGoalsPlansSceneData;
  spensaMcpScene: LandingSpensaMcpSceneData;
  vehiclesAnalyticsScene: LandingVehiclesAnalyticsSceneData;
}

function handleTabArrows<T extends string>(
  event: KeyboardEvent<HTMLButtonElement>,
  tabs: ReadonlyArray<{ readonly id: T }>,
  current: T,
  onChange: (next: T) => void,
) {
  const index = tabs.findIndex((tab) => tab.id === current);
  if (index === -1) return;
  if (event.key === "ArrowRight") {
    event.preventDefault();
    onChange(tabs[(index + 1) % tabs.length]!.id);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    onChange(tabs[(index - 1 + tabs.length) % tabs.length]!.id);
  }
}

function KeepCurrentVisual({ scene }: { scene: LandingKeepCurrentSceneData }) {
  const [activeTab, setActiveTab] = useState<"activity" | "statement" | "receipt" | "gmail">(
    "activity",
  );
  const [activitySetIdx, setActivitySetIdx] = useState(0);
  const [activityPaused, setActivityPaused] = useState(false);
  const [activityHasSwapped, setActivityHasSwapped] = useState(false);
  const [statementStage, setStatementStage] = useState<"analyzing" | "adding" | "completed">(
    "analyzing",
  );
  const [statementPaused, setStatementPaused] = useState(false);
  const [gmailDecision, setGmailDecision] = useState<
    Record<string, "pending" | "accepted" | "edited" | "rejected">
  >({});
  const [receiptDecision, setReceiptDecision] = useState<"pending" | "confirmed" | "cancelled">(
    "pending",
  );
  const [receiptExampleIdx, setReceiptExampleIdx] = useState(0);
  const [receiptPaused, setReceiptPaused] = useState(false);
  const [receiptHasSwapped, setReceiptHasSwapped] = useState(false);

  const activitySets =
    scene.activityRowSets.length > 0 ? scene.activityRowSets : [scene.activityRows];
  const activeActivityRows = activitySets[activitySetIdx] ?? scene.activityRows;
  const receiptCount = scene.receiptExamples.length;
  const activeReceipt = scene.receiptExamples[receiptExampleIdx] ?? scene.receiptExamples[0]!;

  useEffect(() => {
    if (activeTab !== "activity" || activitySets.length <= 1 || activityPaused) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      return;
    }

    const timer = window.setInterval(() => {
      setActivityHasSwapped(true);
      setActivitySetIdx((prev) => (prev + 1) % activitySets.length);
    }, 4500);

    return () => window.clearInterval(timer);
  }, [activeTab, activityPaused, activitySets.length]);

  useEffect(() => {
    if (activeTab !== "statement" || statementPaused) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      return;
    }

    const delay =
      statementStage === "analyzing" ? 1800 : statementStage === "adding" ? 1700 : 4200;

    const timer = window.setTimeout(() => {
      setStatementStage((prev) =>
        prev === "analyzing" ? "adding" : prev === "adding" ? "completed" : "analyzing",
      );
    }, delay);

    return () => window.clearTimeout(timer);
  }, [activeTab, statementPaused, statementStage]);

  useEffect(() => {
    if (
      activeTab !== "receipt" ||
      receiptCount <= 1 ||
      receiptPaused ||
      receiptDecision !== "pending"
    ) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      return;
    }

    const timer = window.setInterval(() => {
      setReceiptHasSwapped(true);
      setReceiptExampleIdx((prev) => (prev + 1) % receiptCount);
    }, 6000);

    return () => window.clearInterval(timer);
  }, [activeTab, receiptCount, receiptDecision, receiptPaused]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {scene.accounts.map((acc) => (
          <div
            key={acc.name}
            className="rounded-2xl border border-[#0B0D1F]/10 bg-white px-4 py-3.5 shadow-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-[#5B21B6]">{acc.type}</p>
              {acc.logoSrc ? (
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-[#0B0D1F]/10 bg-white p-0.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={acc.logoSrc}
                    alt={acc.logoAlt ?? `${acc.name} logo`}
                    className="h-full w-full object-contain"
                  />
                </span>
              ) : acc.type === "Investment" ? (
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#EEF2FF] text-[#4338CA]">
                  <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              ) : (
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#F3F0FA] text-[#5B21B6]">
                  <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-xs text-[#0B0D1F]/65">{acc.name}</p>
            <p className="mt-1 text-base font-bold text-[#0B0D1F] tabular-nums">{acc.amount}</p>
          </div>
        ))}
      </div>

      <div className="overflow-hidden rounded-[24px] border border-[#0B0D1F]/10 bg-white shadow-[0_24px_60px_rgba(11,13,31,0.08)]">
        {/* Single clean row of 4 tabs on desktop/tablet; compact 2x2 grid on tiny mobile */}
        <div className="border-b border-[#0B0D1F]/10 bg-[#FAFAFC] px-4 py-3 sm:px-6">
          <div
            role="tablist"
            aria-label="Ways to add and review activity"
            className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-nowrap sm:items-center sm:gap-2"
          >
            {scene.tabs.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`tab-kc-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`panel-kc-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    setActiveTab(tab.id);
                    if (tab.id === "statement") {
                      setStatementStage("analyzing");
                      setStatementPaused(false);
                    }
                  }}
                  onKeyDown={(e) => handleTabArrows(e, scene.tabs, activeTab, setActiveTab)}
                  className={`min-h-10 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                    selected
                      ? "bg-[#0B0D1F] text-white"
                      : "bg-white text-[#0B0D1F]/74 ring-1 ring-[#0B0D1F]/10 hover:text-[#0B0D1F]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {activeTab === "activity" ? (
          <div
            id="panel-kc-activity"
            role="tabpanel"
            aria-labelledby="tab-kc-activity"
            onMouseEnter={() => setActivityPaused(true)}
            onMouseLeave={() => setActivityPaused(false)}
            onFocus={() => setActivityPaused(true)}
            onBlur={() => setActivityPaused(false)}
            className="p-5 sm:p-7"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F8F6FD] px-4 py-2.5 text-xs text-[#0B0D1F]/78">
              <span className="font-semibold text-[#5B21B6]">Consolidated ledger</span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Plus className="h-3.5 w-3.5 text-[#5B21B6]" aria-hidden="true" />
                Add, edit, or remove income and expenses across tracked accounts
              </span>
            </div>

            <ul className="divide-y divide-[#0B0D1F]/8">
              {activeActivityRows.map((entry, idx) => (
                <li
                  key={`${activitySetIdx}-${entry.id}`}
                  style={activityHasSwapped ? { animationDelay: `${idx * 55}ms` } : undefined}
                  className={`flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1 ${
                    activityHasSwapped ? styles.heroLineSwap : ""
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3.5">
                    {entry.logoSrc ? (
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#0B0D1F]/10 bg-white p-1.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={entry.logoSrc}
                          alt={entry.logoAlt ?? `${entry.merchant} logo`}
                          className="h-full w-full object-contain"
                        />
                      </span>
                    ) : entry.kind === "income" ? (
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#D1FAE5] text-[#065F46]">
                        <ArrowDownLeft className="h-4.5 w-4.5" aria-hidden="true" />
                      </span>
                    ) : entry.iconKind === "fuel" ? (
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
                        <Fuel className="h-4.5 w-4.5" aria-hidden="true" />
                      </span>
                    ) : (
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F3F0FA] text-[#5B21B6]">
                        <Coffee className="h-4.5 w-4.5" aria-hidden="true" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-[#0B0D1F] sm:text-base">
                        {entry.merchant}
                      </p>
                      <p className="truncate text-xs text-[#0B0D1F]/60">{entry.meta}</p>
                    </div>
                  </div>

                  <span
                    className={`shrink-0 text-sm font-bold tabular-nums sm:text-base ${
                      entry.kind === "income" ? "text-[#065F46]" : "text-[#0B0D1F]"
                    }`}
                  >
                    {entry.amount}
                  </span>
                </li>
              ))}
            </ul>

            {activitySets.length > 1 ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#0B0D1F]/8 pt-3.5 text-xs text-[#0B0D1F]/58">
                <div
                  role="group"
                  aria-label="Activity transaction sets"
                  className="inline-flex items-center gap-1.5"
                >
                  {activitySets.map((_, idx) => {
                    const active = idx === activitySetIdx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        aria-label={`Show activity set ${idx + 1} of ${activitySets.length}`}
                        aria-pressed={active}
                        onClick={() => {
                          setActivityHasSwapped(true);
                          setActivitySetIdx(idx);
                        }}
                        className={`h-2 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                          active
                            ? "w-6 bg-[#7C3AED]"
                            : "w-2 bg-[#0B0D1F]/18 hover:bg-[#0B0D1F]/35"
                        }`}
                      />
                    );
                  })}
                </div>
                <span>
                  Set {activitySetIdx + 1} of {activitySets.length}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}

        {activeTab === "statement" ? (
          <div
            id="panel-kc-statement"
            role="tabpanel"
            aria-labelledby="tab-kc-statement"
            onMouseEnter={() => setStatementPaused(true)}
            onMouseLeave={() => setStatementPaused(false)}
            onFocus={() => setStatementPaused(true)}
            onBlur={() => setStatementPaused(false)}
            className="space-y-4 p-5 sm:p-7"
          >
            {/* Statement file bar + progressive stage selector */}
            <div className="space-y-3 rounded-xl bg-[#F8F6FD] px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <FileSpreadsheet className="h-4.5 w-4.5 shrink-0 text-[#5B21B6]" aria-hidden="true" />
                  <span className="text-xs font-semibold text-[#0B0D1F]">
                    {scene.statementFileLabel} →
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-[#0B0D1F] ring-1 ring-[#0B0D1F]/10">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src="/images/merchants/hdfc-bank.svg"
                      alt=""
                      aria-hidden="true"
                      className="h-3.5 w-3.5 rounded-[2px] object-contain"
                    />
                    <span>{scene.statementTargetAccount}</span>
                  </span>
                </div>

                <div
                  role="group"
                  aria-label="Statement import state preview"
                  className="inline-flex shrink-0 flex-wrap gap-1 rounded-lg bg-white p-1 ring-1 ring-[#0B0D1F]/10"
                >
                  <button
                    type="button"
                    aria-pressed={statementStage === "analyzing"}
                    onClick={() => {
                      setStatementStage("analyzing");
                      setStatementPaused(true);
                    }}
                    className={`inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                      statementStage === "analyzing"
                        ? "bg-[#7C3AED] text-white"
                        : "text-[#0B0D1F]/70 hover:text-[#0B0D1F]"
                    }`}
                  >
                    Analyzing
                  </button>
                  <button
                    type="button"
                    aria-pressed={statementStage === "adding"}
                    onClick={() => {
                      setStatementStage("adding");
                      setStatementPaused(true);
                    }}
                    className={`inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                      statementStage === "adding"
                        ? "bg-[#7C3AED] text-white"
                        : "text-[#0B0D1F]/70 hover:text-[#0B0D1F]"
                    }`}
                  >
                    Adding
                  </button>
                  <button
                    type="button"
                    aria-pressed={statementStage === "completed"}
                    onClick={() => {
                      setStatementStage("completed");
                      setStatementPaused(true);
                    }}
                    className={`inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                      statementStage === "completed"
                        ? "bg-[#0B0D1F] text-white"
                        : "text-[#0B0D1F]/70 hover:text-[#0B0D1F]"
                    }`}
                  >
                    Completed
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#5B21B6]">
                {scene.statementSteps.map((step, i) => (
                  <span key={step} className="inline-flex items-center gap-1">
                    {i > 0 ? <ArrowRight className="h-3 w-3 opacity-50" aria-hidden="true" /> : null}
                    <span>{step}</span>
                  </span>
                ))}
              </div>

              {/* Progress indicator bar synced to Analyzing -> Adding -> Completed */}
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0D1F]/8">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    statementStage === "completed" ? "bg-[#10B981]" : "bg-[#7C3AED]"
                  }`}
                  style={{
                    width:
                      statementStage === "analyzing"
                        ? "46%"
                        : statementStage === "adding"
                          ? "82%"
                          : "100%",
                  }}
                />
              </div>
            </div>

            {statementStage === "completed" ? (
              <>
                <div className="flex items-start gap-3 rounded-xl border border-[#10B981]/30 bg-[#ECFDF5] px-4 py-3.5">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#10B981] text-white">
                    <CheckCircle2 className="h-4.5 w-4.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#065F46]">
                      {scene.statementCompletedHeading}
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#065F46]/85">
                      {scene.statementCompletedDetail}
                    </p>
                  </div>
                </div>

                <ul className="divide-y divide-[#0B0D1F]/8">
                  {scene.statementRows.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-center justify-between gap-2.5 py-3"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {row.logoSrc ? (
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#0B0D1F]/10 bg-white p-1.5">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={row.logoSrc}
                              alt={row.logoAlt ?? `${row.merchant} logo`}
                              className="h-full w-full object-contain"
                            />
                          </span>
                        ) : (
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#D97706]/10 text-[#92400E]">
                            <Coffee className="h-4.5 w-4.5" aria-hidden="true" />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[#0B0D1F] sm:text-base">
                            {row.merchant}
                          </p>
                          <p className="truncate text-xs text-[#0B0D1F]/60">
                            {row.dateLabel} · {row.category}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-sm font-semibold text-[#0B0D1F] tabular-nums sm:text-base">
                          {row.amount}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-lg bg-[#D1FAE5] px-2 py-1 text-[11px] font-semibold text-[#065F46] sm:px-2.5 sm:text-xs">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          Added
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : statementStage === "adding" ? (
              <>
                <div className="space-y-3 rounded-xl border border-[#7C3AED]/25 bg-[#F8F6FD] px-4 py-4">
                  <div className="flex items-start gap-3">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#7C3AED]/15 text-[#5B21B6]">
                      <Loader2 className="h-4.5 w-4.5 motion-safe:animate-spin" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0B0D1F]">
                        {scene.statementAddingHeading}
                      </p>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#0B0D1F]/72">
                        {scene.statementAddingDetail}
                      </p>
                    </div>
                  </div>

                  <ul className="space-y-1.5 pl-11 text-xs">
                    {scene.statementAddingChecklist.map((stepLabel, idx) => (
                      <li
                        key={stepLabel}
                        className={`flex items-center gap-2 ${
                          idx < 2 ? "font-medium text-[#065F46]" : "font-semibold text-[#5B21B6]"
                        }`}
                      >
                        {idx < 2 ? (
                          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                            aria-hidden="true"
                          />
                        )}
                        <span>{stepLabel}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <ul className="divide-y divide-[#0B0D1F]/8">
                  {scene.statementRows.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-center justify-between gap-2.5 py-3"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {row.logoSrc ? (
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#0B0D1F]/10 bg-white p-1.5">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={row.logoSrc}
                              alt={row.logoAlt ?? `${row.merchant} logo`}
                              className="h-full w-full object-contain"
                            />
                          </span>
                        ) : (
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#D97706]/10 text-[#92400E]">
                            <Coffee className="h-4.5 w-4.5" aria-hidden="true" />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[#0B0D1F] sm:text-base">
                            {row.merchant}
                          </p>
                          <p className="truncate text-xs text-[#0B0D1F]/60">
                            {row.dateLabel} · {row.category}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-sm font-semibold text-[#0B0D1F] tabular-nums sm:text-base">
                          {row.amount}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-lg bg-[#EDE8FB] px-2 py-1 text-[11px] font-semibold text-[#5B21B6] sm:px-2.5 sm:text-xs">
                          <Loader2
                            className="h-3 w-3 motion-safe:animate-spin"
                            aria-hidden="true"
                          />
                          Adding...
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                {/* Live Spensa statement-analyzing loading state */}
                <div className="space-y-3 rounded-xl border border-[#7C3AED]/20 bg-[#F8F6FD] px-4 py-4">
                  <div className="flex items-start gap-3">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#7C3AED]/12 text-[#5B21B6]">
                      <Loader2 className="h-4.5 w-4.5 motion-safe:animate-spin" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0B0D1F]">
                        {scene.statementAnalyzingHeading}
                      </p>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#0B0D1F]/72">
                        {scene.statementAnalyzingDetail}
                      </p>
                    </div>
                  </div>

                  <ul className="space-y-1.5 pl-11 text-xs">
                    {scene.statementAnalyzingChecklist.map((stepLabel, idx) => (
                      <li
                        key={stepLabel}
                        className={`flex items-center gap-2 ${
                          idx === 0
                            ? "font-medium text-[#065F46]"
                            : idx === 1
                              ? "font-semibold text-[#5B21B6]"
                              : "text-[#0B0D1F]/58"
                        }`}
                      >
                        {idx === 0 ? (
                          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        ) : idx === 1 ? (
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="inline-block h-2 w-2 rounded-full bg-[#0B0D1F]/25"
                          />
                        )}
                        <span>{stepLabel}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Incoming transaction row placeholders */}
                <ul className="divide-y divide-[#0B0D1F]/8" aria-hidden="true">
                  {[0, 1, 2].map((skeletonIdx) => (
                    <li
                      key={skeletonIdx}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <div className="flex items-center gap-3.5">
                        <span className="h-9 w-9 rounded-xl bg-[#0B0D1F]/8 motion-safe:animate-pulse" />
                        <div className="space-y-1.5">
                          <span className="block h-3.5 w-28 rounded bg-[#0B0D1F]/10 motion-safe:animate-pulse" />
                          <span className="block h-2.5 w-20 rounded bg-[#0B0D1F]/8 motion-safe:animate-pulse" />
                        </div>
                      </div>
                      <span className="h-6 w-20 rounded-lg bg-[#F3F0FA] motion-safe:animate-pulse" />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : null}

        {activeTab === "receipt" ? (
          <div
            id="panel-kc-receipt"
            role="tabpanel"
            aria-labelledby="tab-kc-receipt"
            onMouseEnter={() => setReceiptPaused(true)}
            onMouseLeave={() => setReceiptPaused(false)}
            onFocus={() => setReceiptPaused(true)}
            onBlur={() => setReceiptPaused(false)}
            className="space-y-4 p-5 sm:p-7"
          >
            {/* Spensa + BYOK provider bar & 6s auto-cycling example toggle */}
            <div className="flex flex-col gap-3 rounded-xl bg-[#F8F6FD] px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-[#0B0D1F]">
                  {scene.receiptHeaderLabel}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {scene.receiptProviderPills.map((provider) => (
                    <span
                      key={provider.id}
                      className="inline-flex items-center gap-1 rounded-full border border-[#0B0D1F]/10 bg-white px-2 py-0.5 text-[11px] font-medium text-[#0B0D1F]"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={provider.logoSrc}
                        alt={provider.logoAlt}
                        width={12}
                        height={12}
                        className="h-3 w-3 shrink-0 object-contain"
                      />
                      <span>{provider.label}</span>
                    </span>
                  ))}
                </div>
              </div>

              <div
                role="group"
                aria-label="Receipt and invoice examples"
                className="inline-flex shrink-0 self-start rounded-lg bg-white p-1 ring-1 ring-[#0B0D1F]/10 lg:self-auto"
              >
                {scene.receiptExamples.map((example, idx) => {
                  const active = idx === receiptExampleIdx;
                  return (
                    <button
                      key={example.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setReceiptHasSwapped(true);
                        setReceiptDecision("pending");
                        setReceiptExampleIdx(idx);
                      }}
                      className={`min-h-7 whitespace-nowrap rounded-md px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                        active
                          ? "bg-[#7C3AED] text-white"
                          : "text-[#0B0D1F]/72 hover:text-[#0B0D1F]"
                      }`}
                    >
                      {example.tabLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Framed AI chat thread container with balanced spacing */}
            <div
              key={activeReceipt.id}
              className={`space-y-3.5 rounded-2xl border border-[#0B0D1F]/8 bg-[#FAFAFC] p-4 sm:p-5 ${
                receiptHasSwapped ? styles.upcomingCardTurn : ""
              }`}
            >
              {/* User message uploading receipt/invoice */}
              <div className="ml-auto max-w-full space-y-2 rounded-2xl rounded-br-sm bg-[#7C3AED] p-3.5 text-white shadow-xs sm:max-w-[74%] sm:p-4">
                <div className="rounded-xl bg-white/15 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold">
                    <ReceiptText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{activeReceipt.fileName}</span>
                  </div>
                  <p className="mt-0.5 text-white/90">{activeReceipt.fileSummary}</p>
                </div>
                <p className="text-sm font-medium leading-snug">{activeReceipt.userPrompt}</p>
              </div>

              {/* Spensa AI reply + extracted draft + optional invoice line items */}
              <div className="space-y-3 rounded-2xl rounded-bl-sm border border-[#0B0D1F]/10 bg-white p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#5B21B6]">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Spensa AI · Your API key</span>
                  </span>
                  <span className="rounded-full bg-[#F3F0FA] px-2.5 py-0.5 text-[11px] font-medium text-[#5B21B6]">
                    Confirmation gate
                  </span>
                </div>

                <p className="text-sm leading-relaxed text-[#0B0D1F]/84">
                  {activeReceipt.assistantReply}
                </p>

                <div className="rounded-xl border border-[#0B0D1F]/10 bg-[#FAFAFC] p-3.5 sm:p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-[11px] font-semibold text-[#5B21B6]">
                        {activeReceipt.proposalTitle}
                      </p>
                      <p className="mt-0.5 text-sm font-semibold text-[#0B0D1F]">
                        {activeReceipt.proposalDetail}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        receiptDecision === "confirmed"
                          ? "bg-[#D1FAE5] text-[#065F46]"
                          : receiptDecision === "cancelled"
                            ? "bg-[#0B0D1F]/8 text-[#0B0D1F]/70"
                            : "bg-[#FEF3C7] text-[#92400E]"
                      }`}
                    >
                      {receiptDecision === "confirmed"
                        ? activeReceipt.confirmedBadgeLabel
                        : receiptDecision === "cancelled"
                          ? "Cancelled"
                          : "Waiting confirmation"}
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {activeReceipt.fields.map((field) => (
                      <div key={field.label} className="rounded-lg bg-white px-2.5 py-2 ring-1 ring-[#0B0D1F]/6">
                        <dt className="text-[11px] text-[#0B0D1F]/58">{field.label}</dt>
                        <dd className="text-xs font-semibold leading-snug text-[#0B0D1F]">
                          {field.value}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  {activeReceipt.lineItems ? (
                    <div className="mt-3 rounded-lg bg-white px-3 py-2.5 ring-1 ring-[#0B0D1F]/6">
                      <p className="text-[11px] font-semibold text-[#5B21B6]">
                        Captured line items ({activeReceipt.lineItems.length})
                      </p>
                      <ul className="mt-1.5 divide-y divide-[#0B0D1F]/6 text-xs">
                        {activeReceipt.lineItems.map((line) => (
                          <li key={line.label} className="flex items-center justify-between py-1">
                            <span className="text-[#0B0D1F]/80">{line.label}</span>
                            <span className="font-semibold text-[#0B0D1F] tabular-nums">
                              {line.amount}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    {receiptDecision === "pending" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setReceiptDecision("confirmed")}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#7C3AED] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{activeReceipt.confirmButtonLabel}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setReceiptDecision("cancelled")}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#0B0D1F]/16 bg-white px-3 text-xs font-semibold text-[#0B0D1F] transition-colors hover:bg-[#F3F0FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setReceiptDecision("pending")}
                        className="inline-flex min-h-9 items-center rounded-lg border border-[#0B0D1F]/16 bg-white px-3 text-xs font-semibold text-[#0B0D1F] hover:bg-[#F3F0FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                      >
                        Reset preview
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === "gmail" ? (
          <div
            id="panel-kc-gmail"
            role="tabpanel"
            aria-labelledby="tab-kc-gmail"
            className="space-y-4 p-5 sm:p-7"
          >
            <div className="flex flex-col gap-3 rounded-xl border border-[#7C3AED]/15 bg-[#F8F6FD] px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#0B0D1F]/10 bg-white p-2 shadow-xs">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={scene.gmailLogoSrc}
                    alt={scene.gmailLogoAlt}
                    className="h-full w-full object-contain"
                  />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-[#0B0D1F]">{scene.gmailHeading}</p>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#D1FAE5] px-2.5 py-0.5 text-[11px] font-semibold text-[#065F46]">
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full bg-[#10B981] motion-safe:animate-pulse"
                      />
                      <span>{scene.gmailSyncBadge}</span>
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#0B0D1F]/72">
                    {scene.gmailSubtext}
                  </p>
                </div>
              </div>
            </div>

            <ul className="divide-y divide-[#0B0D1F]/8">
              {scene.gmailRows.map((item) => {
                const decision = gmailDecision[item.id] ?? "pending";
                return (
                  <li key={item.id} className="space-y-3 py-4 first:pt-1 last:pb-1">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {item.logoSrc ? (
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#0B0D1F]/10 bg-white p-1.5">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={item.logoSrc}
                              alt={item.logoAlt ?? `${item.merchant} logo`}
                              className="h-full w-full object-contain"
                            />
                          </span>
                        ) : null}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[#0B0D1F] sm:text-base">
                            {item.merchant}
                          </p>
                          <p className="truncate text-xs text-[#0B0D1F]/62">{item.emailSummary}</p>
                        </div>
                      </div>

                      <div className="text-right">
                        <p className="text-base font-bold text-[#0B0D1F] tabular-nums">
                          {item.amount}
                        </p>
                        <p className="text-xs text-[#0B0D1F]/60">
                          {item.dateLabel} · {item.accountLabel}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#0B0D1F]/62">
                        {item.categoryLabel}
                      </span>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {decision === "pending" ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setGmailDecision((prev) => ({ ...prev, [item.id]: "accepted" }))
                              }
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[#7C3AED] px-3 text-xs font-semibold text-white hover:bg-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Accept</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setGmailDecision((prev) => ({ ...prev, [item.id]: "edited" }))
                              }
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#0B0D1F]/16 px-2.5 text-xs font-semibold text-[#0B0D1F] hover:bg-[#F3F0FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                            >
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setGmailDecision((prev) => ({ ...prev, [item.id]: "rejected" }))
                              }
                              className="inline-flex min-h-9 items-center rounded-lg border border-[#0B0D1F]/16 px-2.5 text-xs font-semibold text-[#0B0D1F] hover:bg-[#F3F0FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                            >
                              Reject
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setGmailDecision((prev) => ({ ...prev, [item.id]: "pending" }))
                            }
                            className={`inline-flex min-h-9 items-center rounded-lg px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                              decision === "accepted" || decision === "edited"
                                ? "bg-[#D1FAE5] text-[#065F46]"
                                : "bg-[#0B0D1F]/8 text-[#0B0D1F]/74"
                            }`}
                          >
                            {decision === "accepted"
                              ? "Accepted · Reset"
                              : decision === "edited"
                                ? "Edited & saved · Reset"
                                : "Rejected · Reset"}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function UpcomingVisual({ scene }: { scene: LandingUpcomingSceneData }) {
  const pageSize = 4;
  const totalPages = Math.max(1, Math.ceil(scene.items.length / pageSize));
  const [pageIndex, setPageIndex] = useState(0);
  const [hasSwapped, setHasSwapped] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (totalPages <= 1 || paused) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      return;
    }

    const timer = window.setInterval(() => {
      setHasSwapped(true);
      setPageIndex((prev) => (prev + 1) % totalPages);
    }, 4000);

    return () => window.clearInterval(timer);
  }, [paused, totalPages]);

  const start = pageIndex * pageSize;
  const visibleItems = scene.items.slice(start, start + pageSize);

  return (
    <div
      className="space-y-5"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {visibleItems.map((item, idx) => (
          <div
            key={item.id}
            style={hasSwapped ? { animationDelay: `${idx * 75}ms` } : undefined}
            className={`flex min-h-[214px] flex-col justify-between rounded-2xl border border-[#0B0D1F]/10 bg-white p-5 shadow-[0_14px_38px_rgba(11,13,31,0.06)] transition-shadow hover:shadow-[0_18px_44px_rgba(11,13,31,0.09)] ${
              hasSwapped ? styles.upcomingCardTurn : ""
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                {item.logoSrc ? (
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#0B0D1F]/10 bg-white p-2 shadow-xs">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.logoSrc}
                      alt={item.logoAlt ?? `${item.title} logo`}
                      className="h-full w-full object-contain"
                    />
                  </span>
                ) : item.iconKind === "card" ? (
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#4F46E5]/10 text-[#3730A3]">
                    <CreditCard className="h-5 w-5" aria-hidden="true" />
                  </span>
                ) : item.iconKind === "insurance" ? (
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0EA5E9]/10 text-[#0369A1]">
                    <Shield className="h-5 w-5" aria-hidden="true" />
                  </span>
                ) : item.iconKind === "utility" ? (
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F59E0B]/12 text-[#B45309]">
                    <Zap className="h-5 w-5" aria-hidden="true" />
                  </span>
                ) : item.iconKind === "fitness" ? (
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#10B981]/12 text-[#047857]">
                    <Dumbbell className="h-5 w-5" aria-hidden="true" />
                  </span>
                ) : (
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#7C3AED]/10 text-[#5B21B6]">
                    <Home className="h-5 w-5" aria-hidden="true" />
                  </span>
                )}

                <span className="rounded-full bg-[#F3F0FA] px-2.5 py-0.5 text-xs font-semibold text-[#5B21B6]">
                  {item.dueDate}
                </span>
              </div>

              <h3 className="mt-4 text-base font-semibold text-[#0B0D1F]">{item.title}</h3>
              <p className="mt-1 text-xs text-[#0B0D1F]/66">{item.schedule}</p>

              {item.reserveProgress ? (
                <div className="mt-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-[#0B0D1F]/74">
                      {item.reserveProgress.reservedLabel}
                    </span>
                    <span className="font-semibold text-[#5B21B6] tabular-nums">
                      {item.reserveProgress.percent}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EDE8FB]">
                    <div
                      className={`h-full rounded-full ${
                        item.reserveProgress.percent >= 90 ? "bg-[#10B981]" : "bg-[#7C3AED]"
                      }`}
                      style={{ width: `${item.reserveProgress.percent}%` }}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            <div className="mt-5 border-t border-[#0B0D1F]/8 pt-3.5">
              <p className="text-xl font-bold text-[#0B0D1F] tabular-nums">{item.amount}</p>
              <p className="mt-1 text-xs font-medium text-[#5B21B6]">{item.accountNote}</p>
            </div>
          </div>
        ))}
      </div>

      {totalPages > 1 ? (
        <div className="flex flex-wrap items-center justify-center gap-3">
          <div role="group" aria-label="Upcoming payment example sets" className="inline-flex items-center gap-1.5">
            {Array.from({ length: totalPages }, (_, index) => {
              const active = index === pageIndex;
              return (
                <button
                  key={`upcoming-page-${index + 1}`}
                  type="button"
                  aria-label={`Show upcoming examples set ${index + 1} of ${totalPages}`}
                  aria-pressed={active}
                  onClick={() => {
                    setHasSwapped(true);
                    setPageIndex(index);
                  }}
                  className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                >
                  <span
                    aria-hidden="true"
                    className={`block h-2 rounded-full transition-all duration-300 ${
                      active ? "w-7 bg-[#7C3AED]" : "w-2 bg-[#0B0D1F]/20 hover:bg-[#0B0D1F]/35"
                    }`}
                  />
                </button>
              );
            })}
          </div>
          <span className="text-xs font-medium text-[#0B0D1F]/58 tabular-nums">
            Showing {start + 1}–{Math.min(start + pageSize, scene.items.length)} of{" "}
            {scene.items.length} examples
          </span>
        </div>
      ) : null}
    </div>
  );
}

function BudgetCategoryBadge({
  iconKind,
}: {
  iconKind: LandingBudgetsGoalsPlansSceneData["budgetsList"][number]["iconKind"];
}) {
  switch (iconKind) {
    case "groceries":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#D97706]/10 text-[#92400E]">
          <ShoppingBasket className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "dining":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#7C3AED]/10 text-[#5B21B6]">
          <Utensils className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "transport":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#4F46E5]/10 text-[#3730A3]">
          <CarFront className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "utilities":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F59E0B]/12 text-[#B45309]">
          <Zap className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "shopping":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EC4899]/10 text-[#9D174D]">
          <ShoppingBag className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "subscriptions":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0EA5E9]/10 text-[#0369A1]">
          <Repeat className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "health":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#10B981]/12 text-[#047857]">
          <HeartPulse className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "entertainment":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F59E0B]/12 text-[#B45309]">
          <Film className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
    case "travel":
      return (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0EA5E9]/10 text-[#0369A1]">
          <Plane className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
      );
  }
}

function BudgetsGoalsPlansVisual({ scene }: { scene: LandingBudgetsGoalsPlansSceneData }) {
  const [activeTab, setActiveTab] = useState<"budgets" | "goals" | "smart-save" | "plans">(
    "budgets",
  );
  const [budgetPageIndex, setBudgetPageIndex] = useState(0);
  const [budgetsHasSwapped, setBudgetsHasSwapped] = useState(false);
  const [budgetsPaused, setBudgetsPaused] = useState(false);
  const [reserveExtra, setReserveExtra] = useState(false);
  const [smartExampleId, setSmartExampleId] = useState<"example-987" | "example-350">(
    "example-987",
  );

  const budgetPageSize = 3;
  const budgetTotalPages = Math.max(1, Math.ceil(scene.budgetsList.length / budgetPageSize));

  useEffect(() => {
    if (activeTab !== "budgets" || budgetTotalPages <= 1 || budgetsPaused) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      return;
    }

    const timer = window.setInterval(() => {
      setBudgetsHasSwapped(true);
      setBudgetPageIndex((prev) => (prev + 1) % budgetTotalPages);
    }, 6000);

    return () => window.clearInterval(timer);
  }, [activeTab, budgetTotalPages, budgetsPaused]);

  const budgetStart = budgetPageIndex * budgetPageSize;
  const visibleBudgets = scene.budgetsList.slice(budgetStart, budgetStart + budgetPageSize);

  const safeToSpendNow = reserveExtra
    ? scene.baseSafeToSpend - scene.extraReserveAmount
    : scene.baseSafeToSpend;
  const savedTotal = reserveExtra
    ? scene.currentGoalSaved + scene.extraReserveAmount
    : scene.currentGoalSaved;
  const goalPct = Math.min(100, Math.round((savedTotal / 200000) * 100));

  const activeSmartExample =
    scene.smartSaveExamples.find((ex) => ex.id === smartExampleId) ?? scene.smartSaveExamples[0]!;

  return (
    <div className="overflow-hidden rounded-[24px] border border-[#0B0D1F]/10 bg-white shadow-[0_24px_60px_rgba(11,13,31,0.08)]">
      <div className="border-b border-[#0B0D1F]/10 bg-[#FAFAFC] px-5 py-3.5 sm:px-6">
        <div
          role="tablist"
          aria-label="Planning concepts"
          className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-nowrap sm:gap-2"
        >
          {scene.tabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-bgp-${tab.id}`}
                aria-selected={selected}
                aria-controls={`panel-bgp-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabArrows(e, scene.tabs, activeTab, setActiveTab)}
                className={`min-h-10 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                  selected
                    ? "bg-[#7C3AED] text-white"
                    : "bg-white text-[#0B0D1F]/74 ring-1 ring-[#0B0D1F]/10 hover:text-[#0B0D1F]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Multiple Category Budgets view (scannable hierarchy + 6s auto-rotating 3 sets) */}
      {activeTab === "budgets" ? (
        <div
          id="panel-bgp-budgets"
          role="tabpanel"
          aria-labelledby="tab-bgp-budgets"
          onMouseEnter={() => setBudgetsPaused(true)}
          onMouseLeave={() => setBudgetsPaused(false)}
          onFocus={() => setBudgetsPaused(true)}
          onBlur={() => setBudgetsPaused(false)}
          className="space-y-4 p-6 sm:p-7"
        >
          <ul className="space-y-3.5">
            {visibleBudgets.map((budget, idx) => {
              const nearLimit = budget.percent >= 80;
              return (
                <li
                  key={budget.id}
                  style={budgetsHasSwapped ? { animationDelay: `${idx * 70}ms` } : undefined}
                  className={`rounded-2xl border border-[#0B0D1F]/8 bg-[#FAFAFC] p-4 ${
                    budgetsHasSwapped ? styles.upcomingCardTurn : ""
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <BudgetCategoryBadge iconKind={budget.iconKind} />
                      <div className="space-y-1">
                        <span className="block text-base font-semibold text-[#0B0D1F]">
                          {budget.category}
                        </span>
                        {budget.alertBadge ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]">
                            <BellRing className="h-3 w-3" aria-hidden="true" />
                            <span>{budget.alertBadge}</span>
                          </span>
                        ) : (
                          <span className="block text-xs font-medium text-[#0B0D1F]/58 tabular-nums">
                            {budget.percent}% of limit used
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-left sm:text-right">
                      <p
                        className={`text-base font-bold tracking-tight tabular-nums sm:text-lg ${
                          nearLimit ? "text-[#92400E]" : "text-[#0B0D1F]"
                        }`}
                      >
                        {budget.remaining}
                      </p>
                      <p className="mt-0.5 text-xs font-medium text-[#0B0D1F]/64 tabular-nums">
                        {budget.spent} of {budget.limit} spent
                      </p>
                    </div>
                  </div>

                  <div
                    aria-hidden="true"
                    className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-[#0B0D1F]/8"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        nearLimit ? "bg-[#F59E0B]" : "bg-[#7C3AED]"
                      }`}
                      style={{ width: `${budget.percent}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>

          {budgetTotalPages > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div
                role="group"
                aria-label="Budget category sets"
                className="inline-flex items-center gap-1.5"
              >
                {Array.from({ length: budgetTotalPages }, (_, index) => {
                  const active = index === budgetPageIndex;
                  return (
                    <button
                      key={`budget-page-${index + 1}`}
                      type="button"
                      aria-label={`Show budget categories set ${index + 1} of ${budgetTotalPages}`}
                      aria-pressed={active}
                      onClick={() => {
                        setBudgetsHasSwapped(true);
                        setBudgetPageIndex(index);
                      }}
                      className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                    >
                      <span
                        aria-hidden="true"
                        className={`block h-2 rounded-full transition-all duration-300 ${
                          active ? "w-6 bg-[#7C3AED]" : "w-2 bg-[#0B0D1F]/20 hover:bg-[#0B0D1F]/35"
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
              <span className="text-xs font-medium text-[#0B0D1F]/58 tabular-nums">
                Showing {budgetStart + 1}–{Math.min(budgetStart + budgetPageSize, scene.budgetsList.length)} of{" "}
                {scene.budgetsList.length} categories
              </span>
            </div>
          ) : null}

          <p className="text-xs leading-relaxed text-[#0B0D1F]/68">{scene.budgetAlertNote}</p>
        </div>
      ) : null}

      {activeTab === "goals" ? (
        <div
          id="panel-bgp-goals"
          role="tabpanel"
          aria-labelledby="tab-bgp-goals"
          className="space-y-5 p-6 sm:p-7"
        >
          <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[#7C3AED]/18 bg-[#F8F6FD] p-5 sm:grid-cols-2 sm:items-center">
            <div>
              <p className="text-xs font-semibold text-[#5B21B6]">Safe to spend after goal reserve</p>
              <p className="mt-1 text-3xl font-bold tracking-tight text-[#0B0D1F] tabular-nums">
                {formatInr(safeToSpendNow)}
              </p>
            </div>
            <button
              type="button"
              aria-pressed={reserveExtra}
              onClick={() => setReserveExtra((prev) => !prev)}
              className={`min-h-11 rounded-xl px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                reserveExtra
                  ? "bg-[#7C3AED] text-white"
                  : "border border-[#0B0D1F]/16 bg-white text-[#0B0D1F] hover:border-[#7C3AED]/45"
              }`}
            >
              {reserveExtra ? "Extra ₹4,000 reserved · Reset" : "Add +₹4,000 goal contribution"}
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="font-semibold text-[#0B0D1F]">
                {scene.goalName} · {formatInr(savedTotal)} saved
              </span>
              <span className="text-[#0B0D1F]/65">{scene.goalTarget}</span>
            </div>
            <div aria-hidden="true" className="h-3 w-full overflow-hidden rounded-full bg-[#0B0D1F]/8">
              <div
                className="h-full rounded-full bg-[#7C3AED] transition-[width] duration-300"
                style={{ width: `${goalPct}%` }}
              />
            </div>
          </div>

          <p className="rounded-xl bg-[#FAFAFC] p-3.5 text-xs text-[#0B0D1F]/74 ring-1 ring-[#0B0D1F]/8">
            {scene.goalReminderNote}
          </p>
        </div>
      ) : null}

      {/* Self-explanatory Smart Save round-up & virtual reserve visual */}
      {activeTab === "smart-save" ? (
        <div
          id="panel-bgp-smart-save"
          role="tabpanel"
          aria-labelledby="tab-bgp-smart-save"
          className="space-y-4 p-6 sm:p-7"
        >
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between">
            <span className="inline-flex min-w-0 items-center gap-2 text-xs font-semibold text-[#5B21B6]">
              <PiggyBank className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{activeSmartExample.rangeLabel}</span>
            </span>

            <div
              role="group"
              aria-label="Round-up spend examples"
              className="inline-flex shrink-0 flex-wrap gap-1.5 sm:flex-nowrap"
            >
              {scene.smartSaveExamples.map((ex) => {
                const active = ex.id === smartExampleId;
                return (
                  <button
                    key={ex.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSmartExampleId(ex.id)}
                    className={`min-h-8 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                      active
                        ? "bg-[#0B0D1F] text-white"
                        : "border border-[#0B0D1F]/14 bg-white text-[#0B0D1F]/75 hover:text-[#0B0D1F]"
                    }`}
                  >
                    {ex.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3-step visual equation diagram */}
          <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-[#0B0D1F]/10 bg-[#FAFAFC] p-4">
              <p className="text-xs font-medium text-[#0B0D1F]/62">You spend</p>
              <p className="mt-1 text-2xl font-bold text-[#0B0D1F] tabular-nums">
                {activeSmartExample.spent}
              </p>
            </div>

            <div className="rounded-2xl border border-[#7C3AED]/20 bg-[#F8F6FD] p-4">
              <p className="text-xs font-medium text-[#5B21B6]">Rounds up to</p>
              <p className="mt-1 text-2xl font-bold text-[#0B0D1F] tabular-nums">
                {activeSmartExample.roundedTo}
              </p>
            </div>

            <div className="rounded-2xl bg-[#7C3AED] p-4 text-white">
              <p className="text-xs font-medium text-white/85">Reserved in account</p>
              <p className="mt-1 text-2xl font-bold tabular-nums">
                {activeSmartExample.savedAmount}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {scene.smartSaveTiers.map((tier) => (
              <div
                key={tier.range}
                className="rounded-xl border border-[#0B0D1F]/8 bg-[#FAFAFC] px-3.5 py-2.5 text-xs"
              >
                <p className="font-semibold text-[#0B0D1F]">{tier.range}</p>
                <p className="mt-0.5 text-[#0B0D1F]/68">{tier.rule}</p>
              </div>
            ))}
          </div>

          <p className="text-xs text-[#0B0D1F]/70">{scene.smartSaveNote}</p>
        </div>
      ) : null}

      {activeTab === "plans" ? (
        <div
          id="panel-bgp-plans"
          role="tabpanel"
          aria-labelledby="tab-bgp-plans"
          className="space-y-4 p-6 sm:p-7"
        >
          <div className="flex flex-col gap-4 rounded-2xl border border-[#7C3AED]/16 bg-[#F8F6FD] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={scene.planPhotoSrc}
                alt={scene.planPhotoAlt}
                width={96}
                height={96}
                className="h-20 w-20 shrink-0 rounded-2xl object-cover shadow-xs ring-1 ring-[#0B0D1F]/10 sm:h-24 sm:w-24"
              />
              <div className="min-w-0 space-y-1">
                <p className="text-lg font-bold tracking-tight text-[#0B0D1F]">
                  {scene.planTitle}
                </p>
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0B0D1F]/68">
                  <Calendar className="h-3.5 w-3.5 shrink-0 text-[#5B21B6]" aria-hidden="true" />
                  <span>{scene.planDates}</span>
                </p>
              </div>
            </div>

            <span className="self-start rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#5B21B6] shadow-2xs ring-1 ring-[#7C3AED]/18 tabular-nums sm:self-center">
              {scene.planTotal}
            </span>
          </div>

          <ul className="divide-y divide-[#0B0D1F]/8 rounded-2xl border border-[#0B0D1F]/8 bg-white px-4">
            {scene.planItems.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-4 py-3 text-sm">
                <div className="flex items-center gap-3">
                  {item.iconKind === "flights" ? (
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0EA5E9]/10 text-[#0369A1]">
                      <Plane className="h-4.5 w-4.5" aria-hidden="true" />
                    </span>
                  ) : item.iconKind === "stay" ? (
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#7C3AED]/10 text-[#5B21B6]">
                      <Hotel className="h-4.5 w-4.5" aria-hidden="true" />
                    </span>
                  ) : item.iconKind === "meals" ? (
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#D97706]/10 text-[#92400E]">
                      <Utensils className="h-4.5 w-4.5" aria-hidden="true" />
                    </span>
                  ) : (
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#4F46E5]/10 text-[#3730A3]">
                      <CarFront className="h-4.5 w-4.5" aria-hidden="true" />
                    </span>
                  )}
                  <div>
                    <p className="font-semibold text-[#0B0D1F]">{item.item}</p>
                    <p className="text-xs text-[#0B0D1F]/60">{item.category}</p>
                  </div>
                </div>
                <span className="font-semibold text-[#0B0D1F] tabular-nums">{item.estimate}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function SpensaMcpVisual({ scene }: { scene: LandingSpensaMcpSceneData }) {
  const [decision, setDecision] = useState<"pending" | "confirmed" | "cancelled">("pending");

  return (
    <div className="overflow-hidden rounded-[24px] border border-white/14 bg-[#141731] p-6 shadow-[0_24px_64px_rgba(0,0,0,0.4)] sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="flex items-center gap-1.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={scene.assistantLogoSrc}
            alt="Spensa"
            width={104}
            height={28}
            className="h-[26px] w-auto"
          />
          <span className="rounded-md bg-[#7C3AED]/25 px-2 py-0.5 text-xs font-semibold text-[#C4B5FD]">
            AI
          </span>
          <span className="sr-only">{scene.assistantName}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {scene.providers.map((provider) => (
            <span
              key={provider.id}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-[#E7EAF6]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={provider.logoSrc}
                alt={provider.logoAlt}
                width={13}
                height={13}
                className="h-3.5 w-3.5 shrink-0 object-contain"
              />
              <span>{provider.label}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="mt-5 space-y-4">
        <div className="ml-auto max-w-[92%] rounded-2xl rounded-br-sm bg-[#7C3AED] px-5 py-3.5 text-sm leading-relaxed text-white sm:text-base">
          {scene.userQuestion}
        </div>

        <div className="max-w-[94%] rounded-2xl rounded-bl-sm border border-white/12 bg-white/[0.06] px-5 py-4 text-sm leading-relaxed text-[#E7EAF6] sm:text-base">
          {scene.assistantReply}
        </div>
      </div>

      <div className="mt-5 rounded-2xl border border-[#A78BFA]/35 bg-[#0B0D1F] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-[#C4B5FD]">{scene.proposalTitle}</p>
            <p className="mt-1 text-base font-semibold text-white">{scene.proposalDetail}</p>
            <p className="mt-0.5 text-xs text-[#A6ACC4]">{scene.proposalChannelNote}</p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              decision === "confirmed"
                ? "bg-[#10B981]/20 text-[#6EE7B7]"
                : decision === "cancelled"
                  ? "bg-white/10 text-[#CBD2E6]"
                  : "bg-[#F59E0B]/20 text-[#FDE68A]"
            }`}
          >
            {decision === "confirmed"
              ? "Confirmed"
              : decision === "cancelled"
                ? "Cancelled"
                : "Pending"}
          </span>
        </div>

        <p className="mt-3 text-sm text-[#CBD2E6]">
          {decision === "confirmed"
            ? scene.confirmedStatus
            : decision === "cancelled"
              ? scene.cancelledStatus
              : scene.pendingStatus}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {decision === "pending" ? (
            <>
              <button
                type="button"
                onClick={() => setDecision("confirmed")}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#7C3AED] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C4B5FD]"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>{scene.confirmLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => setDecision("cancelled")}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/25 px-5 text-sm font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C4B5FD]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                <span>{scene.cancelLabel}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setDecision("pending")}
              className="inline-flex min-h-11 items-center rounded-xl border border-white/25 px-4 text-sm font-semibold text-[#E7EAF6] transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C4B5FD]"
            >
              {scene.resetLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function VehicleMetricIcon({
  id,
}: {
  id: "fuel" | "maintenance" | "expenses" | "documents";
}) {
  switch (id) {
    case "fuel":
      return <Fuel className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
    case "maintenance":
      return <Wrench className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
    case "expenses":
      return <ReceiptText className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
    case "documents":
      return <FileText className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
  }
}

function VehiclesAnalyticsVisual({ scene }: { scene: LandingVehiclesAnalyticsSceneData }) {
  const [frequencyId, setFrequencyId] = useState<"monthly" | "twice-monthly" | "weekly">("monthly");
  const [vehicleIndex, setVehicleIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hasSwapped, setHasSwapped] = useState(false);

  const vehicleList =
    scene.vehicles.length > 0
      ? scene.vehicles
      : [
          {
            id: "default",
            vehicleType: "bike" as const,
            vehiclePhotoSrc: scene.vehiclePhotoSrc,
            vehiclePhotoAlt: scene.vehiclePhotoAlt,
            vehicleName: scene.vehicleName,
            vehicleDetail: scene.vehicleDetail,
            serviceBadge: scene.serviceBadge,
            frequencyPromptLabel: scene.frequencyPromptLabel,
            frequencyOptions: scene.frequencyOptions,
            vehicleEntries: scene.vehicleEntries,
          },
        ];

  useEffect(() => {
    if (vehicleList.length <= 1 || paused) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      return;
    }

    const timer = window.setInterval(() => {
      setHasSwapped(true);
      setVehicleIndex((prev) => (prev + 1) % vehicleList.length);
    }, 4500);

    return () => window.clearInterval(timer);
  }, [paused, vehicleList.length]);

  const activeVehicle = vehicleList[vehicleIndex] ?? vehicleList[0]!;
  const activeOption =
    activeVehicle.frequencyOptions.find((option) => option.id === frequencyId) ??
    activeVehicle.frequencyOptions[0]!;

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="space-y-5 rounded-[24px] border border-[#0B0D1F]/10 bg-white p-6 shadow-[0_24px_60px_rgba(11,13,31,0.08)] sm:p-7"
    >
      <div
        key={activeVehicle.id}
        className={`space-y-5 ${hasSwapped ? styles.heroLineSwap : ""}`}
      >
        {/* Vehicle photo next to icon & name */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={activeVehicle.vehiclePhotoSrc}
              alt={activeVehicle.vehiclePhotoAlt}
              className="h-14 w-14 shrink-0 rounded-2xl object-cover ring-1 ring-[#0B0D1F]/12"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#7C3AED]/10 text-[#5B21B6]">
                  {activeVehicle.vehicleType === "car" ? (
                    <CarFront className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </span>
                <p className="text-base font-semibold text-[#0B0D1F]">
                  {activeVehicle.vehicleName}
                </p>
              </div>
              <p className="mt-0.5 text-xs text-[#0B0D1F]/64">{activeVehicle.vehicleDetail}</p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]">
            <Wrench className="h-3 w-3" aria-hidden="true" />
            {activeVehicle.serviceBadge}
          </span>
        </div>

        {/* Calculated mileage, average vehicle spend, average fuel spend / month */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="rounded-xl border border-[#0B0D1F]/8 bg-[#FAFAFC] px-3.5 py-3">
            <p className="text-[11px] text-[#0B0D1F]/62">Mileage</p>
            <p className="mt-0.5 text-base font-bold text-[#0B0D1F] tabular-nums">
              {activeOption.mileageValue}
            </p>
          </div>
          <div className="rounded-xl border border-[#0B0D1F]/8 bg-[#FAFAFC] px-3.5 py-3">
            <p className="text-[11px] text-[#0B0D1F]/62">Avg vehicle spend</p>
            <p className="mt-0.5 text-base font-bold text-[#0B0D1F] tabular-nums">
              {activeOption.avgVehicleSpend}
            </p>
          </div>
          <div className="rounded-xl border border-[#7C3AED]/20 bg-[#F8F6FD] px-3.5 py-3">
            <p className="text-[11px] font-medium text-[#5B21B6]">Avg fuel / month</p>
            <p className="mt-0.5 text-base font-bold text-[#5B21B6] tabular-nums">
              {activeOption.avgPetrolSpend}
            </p>
          </div>
        </div>

        {/* Refill frequency tester */}
        <div className="space-y-2.5 rounded-2xl border border-[#0B0D1F]/8 bg-[#FAFAFC] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B0D1F]">
              <Fuel className="h-3.5 w-3.5 text-[#5B21B6]" aria-hidden="true" />
              <span>{activeVehicle.frequencyPromptLabel}</span>
            </span>
            <span className="rounded-full bg-[#F3F0FA] px-2.5 py-0.5 text-[11px] font-semibold text-[#5B21B6]">
              {activeOption.cadenceLabel}
            </span>
          </div>

          <div
            role="group"
            aria-label="Fuel refill frequency options"
            className="grid grid-cols-1 gap-2 sm:grid-cols-3"
          >
            {activeVehicle.frequencyOptions.map((option) => {
              const active = option.id === frequencyId;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFrequencyId(option.id)}
                  className={`min-h-9 rounded-xl px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                    active
                      ? "bg-[#7C3AED] text-white"
                      : "border border-[#0B0D1F]/12 bg-white text-[#0B0D1F]/76 hover:text-[#0B0D1F]"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Fuel fill-up and service receipt entries */}
        <ul className="divide-y divide-[#0B0D1F]/8">
          {activeVehicle.vehicleEntries.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-1 last:pb-0 sm:flex-nowrap"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F3F0FA]">
                  <VehicleMetricIcon id={entry.iconKind} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#0B0D1F]">{entry.title}</p>
                  <p className="text-xs text-[#0B0D1F]/62">{entry.meta}</p>
                </div>
              </div>
              <span className="shrink-0 text-sm font-semibold text-[#0B0D1F] tabular-nums">
                {entry.value}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {vehicleList.length > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#0B0D1F]/8 pt-3.5 text-xs text-[#0B0D1F]/60">
          <div role="group" aria-label="Tracked vehicle examples" className="inline-flex items-center gap-1.5">
            {vehicleList.map((vehicle, idx) => {
              const active = idx === vehicleIndex;
              return (
                <button
                  key={vehicle.id}
                  type="button"
                  aria-label={`Show vehicle example: ${vehicle.vehicleName}`}
                  aria-pressed={active}
                  onClick={() => {
                    setHasSwapped(true);
                    setVehicleIndex(idx);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                    active
                      ? "bg-[#0B0D1F] text-white"
                      : "bg-[#F3F0FA] text-[#0B0D1F]/70 hover:text-[#0B0D1F]"
                  }`}
                >
                  {vehicle.vehicleType === "car" ? (
                    <CarFront className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Bike className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{vehicle.vehicleName}</span>
                </button>
              );
            })}
          </div>
          <span>Bike &amp; car tracking</span>
        </div>
      ) : null}
    </div>
  );
}

export function LandingFeatureVisual({
  sceneType,
  keepCurrentScene,
  upcomingScene,
  budgetsGoalsPlansScene,
  spensaMcpScene,
  vehiclesAnalyticsScene,
}: LandingFeatureVisualProps) {
  switch (sceneType) {
    case "keep-current":
      return <KeepCurrentVisual scene={keepCurrentScene} />;
    case "upcoming":
      return <UpcomingVisual scene={upcomingScene} />;
    case "budgets-goals-plans":
      return <BudgetsGoalsPlansVisual scene={budgetsGoalsPlansScene} />;
    case "spensa-mcp":
      return <SpensaMcpVisual scene={spensaMcpScene} />;
    case "vehicles-analytics":
      return <VehiclesAnalyticsVisual scene={vehiclesAnalyticsScene} />;
  }
}
