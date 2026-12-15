import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { LandingClosingCtaConfig } from "@/lib/landing-content";
import styles from "./landing.module.css";

interface LandingClosingCtaProps {
  closingCta: LandingClosingCtaConfig;
}

export function LandingClosingCta({ closingCta }: LandingClosingCtaProps) {
  return (
    <section
      id={closingCta.id}
      data-header-theme="dark"
      className={`${styles.surfaceDark} relative border-t border-white/10 py-24 sm:py-28`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          background:
            "radial-gradient(52% 65% at 80% 50%, rgba(124, 58, 237, 0.24), rgba(11, 13, 31, 0) 72%)",
        }}
      />

      <div className={`${styles.pageGutter} relative mx-auto max-w-[1380px]`}>
        <div className="max-w-3xl space-y-6">
          <p className="text-sm font-semibold text-[#C4B5FD]">{closingCta.eyebrow}</p>

          <h2 className={`${styles.closingTitle} text-[#FAFAFC]`}>{closingCta.headline}</h2>

          <p className="max-w-xl text-base leading-relaxed text-[#CBD2E6] sm:text-xl">
            {closingCta.copy}
          </p>

          <div className="flex flex-wrap items-center gap-4 pt-2">
            <Link
              href={closingCta.primaryCta.href}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#7C3AED] px-6 text-base font-semibold text-white transition-colors hover:bg-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A78BFA]"
            >
              <span>{closingCta.primaryCta.label}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>

            <Link
              href={closingCta.secondaryCta.href}
              className="inline-flex min-h-12 items-center justify-center rounded-xl border border-white/25 px-6 text-base font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A78BFA]"
            >
              {closingCta.secondaryCta.label}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
