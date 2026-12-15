"use client";

import { useEffect, useRef, useState } from "react";
import type {
  LandingBudgetsGoalsPlansSceneData,
  LandingKeepCurrentSceneData,
  LandingSpensaMcpSceneData,
  LandingStorySection,
  LandingUpcomingSceneData,
  LandingVehiclesAnalyticsSceneData,
} from "@/lib/landing-content";
import { LandingFeatureVisual } from "./landing-feature-visuals";
import styles from "./landing.module.css";

interface LandingFeatureSectionProps {
  section: LandingStorySection;
  keepCurrentScene: LandingKeepCurrentSceneData;
  upcomingScene: LandingUpcomingSceneData;
  budgetsGoalsPlansScene: LandingBudgetsGoalsPlansSceneData;
  spensaMcpScene: LandingSpensaMcpSceneData;
  vehiclesAnalyticsScene: LandingVehiclesAnalyticsSceneData;
}

function getSurfaceClass(theme: LandingStorySection["theme"]): string {
  switch (theme) {
    case "dark":
      return styles.surfaceDark;
    case "alt":
      return styles.surfaceAlt;
    default:
      return styles.surfaceLight;
  }
}

export function LandingFeatureSection({
  section,
  keepCurrentScene,
  upcomingScene,
  budgetsGoalsPlansScene,
  spensaMcpScene,
  vehiclesAnalyticsScene,
}: LandingFeatureSectionProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const [revealState, setRevealState] = useState<"visible" | "pending">("visible");

  useEffect(() => {
    const node = sectionRef.current;
    if (!node) return;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion || typeof IntersectionObserver === "undefined") {
      return;
    }

    const rect = node.getBoundingClientRect();
    if (rect.top <= window.innerHeight * 0.92) {
      return;
    }

    setRevealState("pending");

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setRevealState("visible");
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -40px 0px" },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const isDark = section.theme === "dark";
  const headerTheme = isDark ? "dark" : "light";

  if (section.layout === "compact-band") {
    return (
      <section
        ref={sectionRef}
        id={section.id}
        data-header-theme={headerTheme}
        className={`${getSurfaceClass(section.theme)} scroll-mt-20 border-t border-[#0B0D1F]/8 py-16 sm:py-20`}
      >
        <div
          className={`${styles.pageGutter} ${styles.revealTarget} ${
            revealState === "pending" ? styles.revealPending : styles.revealVisible
          } mx-auto max-w-[1380px]`}
        >
          <div className="max-w-2xl space-y-3">
            <p className="text-sm font-semibold text-[#6D28D9]">{section.eyebrow}</p>
            <h2 className={`${styles.sectionTitle} text-[#0B0D1F]`}>{section.headline}</h2>
            <p className="text-base leading-relaxed text-[#0B0D1F]/78">{section.copy}</p>
          </div>

          <div className="mt-8">
            <LandingFeatureVisual
              sceneType={section.sceneType}
              keepCurrentScene={keepCurrentScene}
              upcomingScene={upcomingScene}
              budgetsGoalsPlansScene={budgetsGoalsPlansScene}
              spensaMcpScene={spensaMcpScene}
              vehiclesAnalyticsScene={vehiclesAnalyticsScene}
            />
          </div>
        </div>
      </section>
    );
  }

  if (section.layout === "centered" || section.layout === "centered-wide") {
    const containerWidth = section.layout === "centered-wide" ? "max-w-5xl" : "max-w-3xl";
    return (
      <section
        ref={sectionRef}
        id={section.id}
        data-header-theme={headerTheme}
        className={`${getSurfaceClass(section.theme)} scroll-mt-20 py-20 sm:py-24`}
      >
        <div
          className={`${styles.pageGutter} ${styles.revealTarget} ${
            revealState === "pending" ? styles.revealPending : styles.revealVisible
          } mx-auto max-w-[1380px]`}
        >
          <div className="mx-auto max-w-2xl space-y-4 text-center">
            <p className="text-sm font-semibold text-[#6D28D9]">{section.eyebrow}</p>
            <h2 className={`${styles.sectionTitle} text-[#0B0D1F]`}>{section.headline}</h2>
            <p className="text-base leading-relaxed text-[#0B0D1F]/78 sm:text-lg">
              {section.copy}
            </p>
          </div>

          <div className={`mx-auto mt-10 sm:mt-12 ${containerWidth}`}>
            <LandingFeatureVisual
              sceneType={section.sceneType}
              keepCurrentScene={keepCurrentScene}
              upcomingScene={upcomingScene}
              budgetsGoalsPlansScene={budgetsGoalsPlansScene}
              spensaMcpScene={spensaMcpScene}
              vehiclesAnalyticsScene={vehiclesAnalyticsScene}
            />
          </div>
        </div>
      </section>
    );
  }

  const reverseOnDesktop = section.layout === "split-visual-left";

  return (
    <section
      ref={sectionRef}
      id={section.id}
      data-header-theme={headerTheme}
      className={`${getSurfaceClass(section.theme)} scroll-mt-20 py-20 sm:py-24`}
    >
      <div
        className={`${styles.pageGutter} ${styles.revealTarget} ${
          revealState === "pending" ? styles.revealPending : styles.revealVisible
        } mx-auto max-w-[1380px]`}
      >
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-14">
          <div
            className={`space-y-5 lg:col-span-5 ${
              reverseOnDesktop ? "lg:order-2" : "lg:order-1"
            }`}
          >
            <p
              className={`text-sm font-semibold ${
                isDark ? "text-[#C4B5FD]" : "text-[#6D28D9]"
              }`}
            >
              {section.eyebrow}
            </p>
            <h2
              className={`${styles.sectionTitle} ${
                isDark ? "text-[#FAFAFC]" : "text-[#0B0D1F]"
              }`}
            >
              {section.headline}
            </h2>

            <p
              className={`text-base leading-relaxed sm:text-lg ${
                isDark ? "text-[#CBD2E6]" : "text-[#0B0D1F]/78"
              }`}
            >
              {section.copy}
            </p>
          </div>

          <div className={`lg:col-span-7 ${reverseOnDesktop ? "lg:order-1" : "lg:order-2"}`}>
            <LandingFeatureVisual
              sceneType={section.sceneType}
              keepCurrentScene={keepCurrentScene}
              upcomingScene={upcomingScene}
              budgetsGoalsPlansScene={budgetsGoalsPlansScene}
              spensaMcpScene={spensaMcpScene}
              vehiclesAnalyticsScene={vehiclesAnalyticsScene}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
