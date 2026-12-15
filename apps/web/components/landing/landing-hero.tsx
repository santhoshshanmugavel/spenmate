"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CreditCard,
  Film,
  Home,
  Landmark,
  Shield,
  ShoppingBag,
  ShoppingBasket,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  formatInr,
  type LandingHeroConfig,
  type LandingHeroLineItem,
} from "@/lib/landing-content";
import styles from "./landing.module.css";

interface LandingHeroProps {
  hero: LandingHeroConfig;
}

function HeroItemIcon({ item }: { item: LandingHeroLineItem }) {
  if (item.logoSrc) {
    return (
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#0B0D1F]/10 bg-white p-1">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.logoSrc}
          alt={item.logoAlt ?? `${item.label} logo`}
          className="h-full w-full object-contain"
        />
      </span>
    );
  }

  let Icon = Home;
  if (item.iconKind === "insurance") Icon = Shield;
  else if (item.iconKind === "card") Icon = CreditCard;
  else if (item.iconKind === "goal") Icon = Target;
  else if (item.iconKind === "groceries") Icon = ShoppingBasket;
  else if (item.iconKind === "shopping") Icon = ShoppingBag;
  else if (item.iconKind === "movie") Icon = Film;

  return (
    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center text-[#0B0D1F]/80">
      <Icon className="h-5 w-5 stroke-[1.75]" aria-hidden="true" />
    </span>
  );
}

export function LandingHero({ hero }: LandingHeroProps) {
  const [includeOptionalSpend, setIncludeOptionalSpend] = useState(false);
  const [dynamicIndex, setDynamicIndex] = useState(0);
  const [hasSwappedDynamic, setHasSwappedDynamic] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  const rotatingSets =
    hero.scene.rotatingSets.length > 0 ? hero.scene.rotatingSets : [hero.scene.items];

  useEffect(() => {
    if (rotatingSets.length <= 1 || isPaused) {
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
      setHasSwappedDynamic(true);
      setDynamicIndex((prev) => (prev + 1) % rotatingSets.length);
    }, 4000);

    return () => window.clearInterval(timer);
  }, [rotatingSets.length, isPaused]);

  const activeRows = rotatingSets[dynamicIndex] ?? hero.scene.items;

  const optionalAmount = includeOptionalSpend ? hero.scene.optionalSpendAmount : 0;
  const remainingSafeToSpend =
    hero.scene.ownedCashAmount - hero.scene.reservedAmount - optionalAmount;

  return (
    <section
      id="top"
      data-header-theme="light"
      className={`${styles.surfaceLight} relative pt-24 pb-16 sm:pt-28 sm:pb-20 lg:pt-30 lg:pb-24`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[520px] opacity-65"
        style={{
          background:
            "radial-gradient(62% 55% at 72% 16%, rgba(124, 58, 237, 0.1), rgba(250, 250, 252, 0) 70%)",
        }}
      />

      <div className={`${styles.pageGutter} relative mx-auto max-w-[1380px]`}>
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Outcome-led copy column */}
          <div className="space-y-6 lg:col-span-5">
            <p className="inline-flex items-center rounded-full border border-[#7C3AED]/20 bg-[#7C3AED]/[0.07] px-3.5 py-1 text-sm font-medium text-[#5B21B6]">
              {hero.eyebrow}
            </p>

            <h1 className={`${styles.heroDisplay} max-w-[14ch] text-[#0B0D1F]`}>
              {hero.headline}
            </h1>

            <p className="max-w-lg text-base leading-relaxed text-[#0B0D1F]/78 sm:text-lg">
              {hero.supportingCopy}
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-1">
              <Link
                href={hero.primaryCta.href}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#7C3AED] px-6 text-base font-semibold text-white transition-colors hover:bg-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
              >
                <span>{hero.primaryCta.label}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>

              <Link
                href={hero.secondaryCta.href}
                className="inline-flex min-h-12 items-center justify-center rounded-xl border border-[#0B0D1F]/16 bg-white px-5 text-base font-semibold text-[#0B0D1F] transition-colors hover:border-[#0B0D1F]/35 hover:bg-[#F3F0FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
              >
                {hero.secondaryCta.label}
              </Link>
            </div>
          </div>

          {/* Crisp focal Safe-to-Spend panel matching supplied layout */}
          <div className="lg:col-span-7">
            <div
              onMouseEnter={() => setIsPaused(true)}
              onMouseLeave={() => setIsPaused(false)}
              onFocus={() => setIsPaused(true)}
              onBlur={() => setIsPaused(false)}
              className="overflow-hidden rounded-[26px] border border-[#0B0D1F]/10 bg-white p-5 shadow-[0_24px_64px_rgba(124,58,237,0.12)] sm:p-7"
            >
              {/* Top strip: Safe to spend label + Bank & Cash account pills */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <span className="text-base font-bold text-[#7C3AED]">
                  {hero.scene.safeToSpendLabel}
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  {hero.scene.ownedPills.map((pill) => (
                    <span
                      key={pill.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#7C3AED]/20 bg-[#F8F6FD] px-3 py-1 text-xs font-semibold text-[#0B0D1F] tabular-nums"
                    >
                      {pill.id === "bank" ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src="/images/merchants/hdfc-bank.svg"
                          alt=""
                          aria-hidden="true"
                          className="h-3.5 w-3.5 rounded-[2px] object-contain"
                        />
                      ) : (
                        <Wallet className="h-3.5 w-3.5 text-[#0B0D1F]" aria-hidden="true" />
                      )}
                      <span>{pill.label}</span>
                    </span>
                  ))}
                </div>
              </div>

              {/* Lavender focal equation bar */}
              <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-[#EDE8FB] px-5 py-3.5 sm:flex-nowrap sm:gap-5">
                <p className="text-4xl font-bold tracking-tight text-[#0B0D1F] tabular-nums sm:text-[42px]">
                  {formatInr(remainingSafeToSpend)}
                </p>

                <span
                  aria-hidden="true"
                  className="hidden h-8 w-px shrink-0 bg-[#7C3AED]/25 sm:block"
                />

                <p className="text-sm font-medium text-[#0B0D1F]/85 tabular-nums sm:text-base">
                  {formatInr(hero.scene.ownedCashAmount)} owned cash −{" "}
                  {formatInr(hero.scene.reservedAmount + optionalAmount)} planned
                </p>
              </div>

              {/* Chronological protected commitments table rows */}
              <button
                type="button"
                onClick={() => {
                  setHasSwappedDynamic(true);
                  setDynamicIndex((prev) => (prev + 1) % rotatingSets.length);
                }}
                aria-label="Cycle through planned commitments and spend scenarios"
                className="-mx-2 mt-4 block w-[calc(100%+1rem)] rounded-2xl px-2 text-left transition-colors hover:bg-[#F8F6FD]/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
              >
                <ul className="divide-y divide-[#0B0D1F]/6">
                  {activeRows.map((item, idx) => (
                    <li
                      key={`${dynamicIndex}-${item.id}`}
                      style={
                        hasSwappedDynamic
                          ? { animationDelay: `${idx * 55}ms` }
                          : undefined
                      }
                      className={`grid grid-cols-[minmax(0,1.4fr)_auto_auto] items-center gap-3 py-2.5 text-sm sm:gap-5 ${
                        hasSwappedDynamic ? styles.heroLineSwap : ""
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <HeroItemIcon item={item} />
                        <span className="truncate font-semibold text-[#0B0D1F]">{item.label}</span>
                      </div>

                      <span className="whitespace-nowrap text-xs text-[#0B0D1F]/62 sm:text-sm">
                        {item.dueDate}
                      </span>

                      <span className="min-w-[74px] whitespace-nowrap text-right font-semibold text-[#0B0D1F] tabular-nums">
                        {item.amount}
                      </span>
                    </li>
                  ))}
                </ul>
              </button>

              {/* Interactive dinner plan toggle inside soft framed bar */}
              <button
                type="button"
                role="switch"
                aria-checked={includeOptionalSpend}
                onClick={() => setIncludeOptionalSpend((prev) => !prev)}
                className="mt-3 flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-[#7C3AED]/22 bg-[#F8F6FD] px-4 py-2 text-left transition-colors hover:border-[#7C3AED]/45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
              >
                <span className="text-sm font-semibold text-[#0B0D1F]">
                  {hero.scene.optionalSpendToggleLabel}
                </span>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    includeOptionalSpend ? "bg-[#7C3AED]" : "bg-[#0B0D1F]/22"
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                      includeOptionalSpend ? "translate-x-6" : "translate-x-1"
                    }`}
                  />
                </span>
              </button>

              {/* Excluded Credit & Investments footer inside card */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[#0B0D1F]/10 pt-4 text-xs text-[#0B0D1F]/78">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B0D1F]">
                  <Landmark className="h-4 w-4 text-[#0B0D1F]/75" aria-hidden="true" />
                  <span>{hero.scene.separateItems[0]?.text}</span>
                </span>

                <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
                  <CreditCard className="h-4 w-4 text-[#0B0D1F]/70" aria-hidden="true" />
                  <span>{hero.scene.separateItems[1]?.text}</span>
                </span>

                <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
                  <TrendingUp className="h-4 w-4 text-[#0B0D1F]/70" aria-hidden="true" />
                  <span>{hero.scene.separateItems[2]?.text}</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
