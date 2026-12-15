"use client";

import { useState } from "react";
import { Bell, Download, Eye, EyeOff, KeyRound, ShieldCheck } from "lucide-react";
import type { LandingTrustConfig } from "@/lib/landing-content";
import styles from "./landing.module.css";

interface LandingTrustSectionProps {
  trust: LandingTrustConfig;
}

function SecurityControlIcon({
  id,
}: {
  id: "two-factor" | "export" | "notifications";
}) {
  switch (id) {
    case "two-factor":
      return <ShieldCheck className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
    case "export":
      return <Download className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
    case "notifications":
      return <Bell className="h-4.5 w-4.5 text-[#5B21B6]" aria-hidden="true" />;
  }
}

export function LandingTrustSection({ trust }: LandingTrustSectionProps) {
  const [privacyOn, setPrivacyOn] = useState(true);
  const [mcpScope, setMcpScope] = useState<"read" | "write">("read");

  if (!trust.enabled) return null;

  const selectedMcpOption =
    trust.mcpOptions.find((option) => option.id === mcpScope) ?? trust.mcpOptions[0];

  return (
    <section
      id={trust.id}
      data-header-theme={trust.theme === "dark" ? "dark" : "light"}
      className={`${styles.surfaceLight} scroll-mt-20 border-t border-[#0B0D1F]/8 py-20 sm:py-24`}
    >
      <div className={`${styles.pageGutter} mx-auto max-w-[1380px]`}>
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-14">
          <div className="space-y-6 lg:col-span-5">
            <div className="space-y-4">
              <p className="text-sm font-semibold text-[#6D28D9]">{trust.eyebrow}</p>
              <h2 className={`${styles.sectionTitle} text-[#0B0D1F]`}>{trust.headline}</h2>
              <p className="text-base leading-relaxed text-[#0B0D1F]/78 sm:text-lg">{trust.copy}</p>
            </div>

            <div className="space-y-3">
              {trust.securityControls.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start gap-3.5 rounded-2xl border border-[#0B0D1F]/10 bg-[#FAFAFC] p-4"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#7C3AED]/10">
                    <SecurityControlIcon id={item.id} />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0B0D1F]">{item.title}</h3>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#0B0D1F]/74">
                      {item.description}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="overflow-hidden rounded-[24px] border border-[#0B0D1F]/10 bg-white shadow-[0_24px_60px_rgba(11,13,31,0.08)]">
              <div className="border-b border-[#0B0D1F]/10 p-6 sm:p-8">
                <button
                  type="button"
                  role="switch"
                  aria-checked={privacyOn}
                  onClick={() => setPrivacyOn((prev) => !prev)}
                  className="flex min-h-12 w-full items-center justify-between gap-4 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                >
                  <div className="flex items-center gap-3.5">
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F3F0FA] text-[#5B21B6]">
                      {privacyOn ? (
                        <EyeOff className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-5 w-5" aria-hidden="true" />
                      )}
                    </span>
                    <div>
                      <p className="text-base font-semibold text-[#0B0D1F]">
                        {trust.privacyToggleLabel}
                      </p>
                      <p className="text-sm text-[#0B0D1F]/65">{trust.privacyToggleDescription}</p>
                    </div>
                  </div>

                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      privacyOn ? "bg-[#7C3AED]" : "bg-[#0B0D1F]/22"
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${
                        privacyOn ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </span>
                </button>

                <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-2xl border border-[#0B0D1F]/8 bg-[#FAFAFC] p-5">
                    <p className="text-sm font-medium text-[#0B0D1F]/65">Safe to spend</p>
                    <p className="mt-2 font-mono text-2xl font-bold tracking-tight text-[#0B0D1F] tabular-nums">
                      {privacyOn ? "••••••" : trust.safeToSpendSample}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-[#0B0D1F]/8 bg-[#FAFAFC] p-5">
                    <p className="text-sm font-medium text-[#0B0D1F]/65">Owned bank &amp; cash</p>
                    <p className="mt-2 font-mono text-2xl font-bold tracking-tight text-[#0B0D1F] tabular-nums">
                      {privacyOn ? "••••••" : trust.bankBalanceSample}
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-6 sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <KeyRound className="h-4.5 w-4.5 text-[#6D28D9]" aria-hidden="true" />
                    <p className="text-base font-semibold text-[#0B0D1F]">{trust.mcpHeading}</p>
                  </div>

                  <div
                    role="group"
                    aria-label={trust.mcpHeading}
                    className="inline-flex rounded-xl bg-[#F3F0FA] p-1"
                  >
                    {trust.mcpOptions.map((option) => {
                      const active = option.id === mcpScope;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setMcpScope(option.id)}
                          className={`min-h-10 rounded-lg px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
                            active
                              ? "bg-[#0B0D1F] text-white"
                              : "text-[#0B0D1F]/72 hover:text-[#0B0D1F]"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {selectedMcpOption ? (
                  <p className="mt-4 text-sm leading-relaxed text-[#0B0D1F]/76">
                    {selectedMcpOption.summary}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
