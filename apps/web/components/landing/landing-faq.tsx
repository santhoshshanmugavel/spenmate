"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { LandingFaqConfig } from "@/lib/landing-content";
import styles from "./landing.module.css";

interface LandingFaqProps {
  faq: LandingFaqConfig;
}

export function LandingFaq({ faq }: LandingFaqProps) {
  const [openId, setOpenId] = useState<string | null>(faq.items[0]?.id ?? null);
  const panelRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    const cleanups: Array<() => void> = [];

    for (const item of faq.items) {
      const panelEl = panelRefs.current[item.id];
      if (!panelEl) continue;

      const onBeforeMatch = () => {
        setOpenId(item.id);
      };

      panelEl.addEventListener("beforematch", onBeforeMatch);
      cleanups.push(() => panelEl.removeEventListener("beforematch", onBeforeMatch));
    }

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [faq.items]);

  if (!faq.enabled) return null;

  return (
    <section
      id={faq.id}
      data-header-theme={faq.theme === "dark" ? "dark" : "light"}
      className={`${styles.surfaceLight} scroll-mt-20 border-t border-[#0B0D1F]/8 py-20 sm:py-24`}
    >
      <div className={`${styles.pageGutter} mx-auto max-w-[1380px]`}>
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-14">
          <div className="space-y-3 lg:col-span-4">
            <p className="text-sm font-semibold text-[#6D28D9]">{faq.eyebrow}</p>
            <h2 className={`${styles.sectionTitle} text-[#0B0D1F]`}>{faq.headline}</h2>
          </div>

          <div className="space-y-3 lg:col-span-8">
            {faq.items.map((item) => {
              const isOpen = openId === item.id;
              const triggerId = `faq-trigger-${item.id}`;
              const panelId = `faq-panel-${item.id}`;

              return (
                <div
                  key={item.id}
                  className="overflow-hidden rounded-2xl border border-[#0B0D1F]/10 bg-white"
                >
                  <h3>
                    <button
                      id={triggerId}
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenId(isOpen ? null : item.id)}
                      className="flex min-h-14 w-full items-center justify-between gap-4 px-5 py-4 text-left text-base font-semibold text-[#0B0D1F] transition-colors hover:bg-[#FAFAFC] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#7C3AED] sm:px-6"
                    >
                      <span>{item.question}</span>
                      <ChevronDown
                        className={`h-5 w-5 shrink-0 text-[#6D28D9] transition-transform ${
                          isOpen ? "rotate-180" : ""
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  </h3>

                  <div
                    ref={(el) => {
                      panelRefs.current[item.id] = el;
                    }}
                    id={panelId}
                    role="region"
                    aria-labelledby={triggerId}
                    hidden={isOpen ? undefined : ("until-found" as unknown as boolean)}
                  >
                    <div className="border-t border-[#0B0D1F]/8 px-5 py-4 text-sm leading-relaxed text-[#0B0D1F]/78 sm:px-6 sm:text-base">
                      {item.answer}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
