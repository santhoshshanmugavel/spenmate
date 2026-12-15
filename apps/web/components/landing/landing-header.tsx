"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { LandingLink } from "@/lib/landing-content";
import styles from "./landing.module.css";

interface LandingHeaderProps {
  brandName: string;
  signInCta: LandingLink;
  primaryCta: LandingLink;
}

export function LandingHeader({
  brandName,
  signInCta,
  primaryCta,
}: LandingHeaderProps) {
  const [scrolled, setScrolled] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [headerTheme, setHeaderTheme] = useState<"light" | "dark">("light");

  const lastScrollY = useRef(0);
  const accumDelta = useRef(0);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId: number | null = null;

    const updateHeaderState = () => {
      rafId = null;
      const y = window.scrollY || window.pageYOffset || 0;
      const delta = y - lastScrollY.current;
      lastScrollY.current = y;

      setScrolled(y > 24);

      if (y <= 120 || prefersReducedMotion) {
        setHidden(false);
        accumDelta.current = 0;
      } else {
        if (
          (delta > 0 && accumDelta.current < 0) ||
          (delta < 0 && accumDelta.current > 0)
        ) {
          accumDelta.current = 0;
        }
        accumDelta.current += delta;

        if (accumDelta.current > 56) {
          setHidden(true);
          accumDelta.current = 56;
        } else if (accumDelta.current < -28) {
          setHidden(false);
          accumDelta.current = -28;
        }
      }

      const sections = document.querySelectorAll<HTMLElement>(
        "main section[data-header-theme], footer[data-header-theme]",
      );
      const probeY = 44;
      for (const section of sections) {
        const rect = section.getBoundingClientRect();
        if (rect.top <= probeY && rect.bottom > probeY) {
          setHeaderTheme(section.dataset.headerTheme === "dark" ? "dark" : "light");
          break;
        }
      }
    };

    const handleScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updateHeaderState);
      }
    };

    updateHeaderState();
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleScroll, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
    };
  }, []);

  const isDarkSurface = headerTheme === "dark";
  const glassClass = scrolled
    ? isDarkSurface
      ? styles.smartHeaderGlassDark
      : styles.smartHeaderGlassLight
    : "bg-transparent";

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 ${styles.smartHeader} ${glassClass} ${
        hidden ? styles.smartHeaderHidden : ""
      }`}
      data-header-theme={headerTheme}
    >
      <div
        className={`${styles.pageGutter} mx-auto flex h-[72px] max-w-[1380px] items-center justify-between gap-2`}
      >
        <Link
          href="#top"
          className={`inline-flex min-h-11 shrink-0 items-center rounded-lg px-1 transition-opacity hover:opacity-90 sm:px-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={
              isDarkSurface
                ? "/images/brand/spenmate-logo-dark.png"
                : "/images/brand/spenmate-logo-light.png"
            }
            alt={brandName}
            width={132}
            height={32}
            className="h-7 w-auto object-contain sm:h-8"
          />
        </Link>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2.5">
          <Link
            href={signInCta.href}
            className={`inline-flex min-h-10 items-center justify-center whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition-colors sm:px-3.5 sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED] ${
              isDarkSurface
                ? "text-white hover:bg-white/10"
                : "text-[#0B0D1F] hover:bg-[#0B0D1F]/6"
            }`}
          >
            {signInCta.label}
          </Link>
          <Link
            href={primaryCta.href}
            className="inline-flex min-h-10 items-center justify-center whitespace-nowrap rounded-lg bg-[#7C3AED] px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#6D28D9] sm:px-4 sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
          >
            {primaryCta.label}
          </Link>
        </div>
      </div>
    </header>
  );
}
