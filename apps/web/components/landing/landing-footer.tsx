import Link from "next/link";
import { Mail } from "lucide-react";
import type { LandingFooterConfig } from "@/lib/landing-content";
import styles from "./landing.module.css";

interface LandingFooterProps {
  footer: LandingFooterConfig;
}

export function LandingFooter({ footer }: LandingFooterProps) {
  return (
    <footer
      data-header-theme="light"
      className={`${styles.surfaceLight} border-t border-[#0B0D1F]/10 py-14 sm:py-16`}
    >
      <div className={`${styles.pageGutter} mx-auto max-w-[1380px]`}>
        <div className="flex flex-col justify-between gap-10 md:flex-row md:items-start">
          <div className="space-y-4">
            <div className="flex items-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/images/brand/spenmate-logo-light.png"
                alt={footer.brandName}
                width={140}
                height={34}
                className="h-8 w-auto object-contain"
              />
            </div>
            <p className="max-w-sm text-sm leading-relaxed text-[#0B0D1F]/76">{footer.tagline}</p>
          </div>

          <div className="flex flex-wrap gap-10 sm:gap-14">
            <div className="space-y-3 md:min-w-[200px]">
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#0B0D1F]/60">
                {footer.contactHeading}
              </p>
              <ul className="space-y-1.5 text-sm">
                <li>
                  <a
                    href={footer.emailHref}
                    className="inline-flex min-h-9 items-center gap-2 font-medium text-[#0B0D1F]/80 transition-colors hover:text-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                  >
                    <Mail className="h-4 w-4 shrink-0 text-[#5B21B6]" aria-hidden="true" />
                    <span>{footer.emailAddress}</span>
                  </a>
                </li>
                <li>
                  <a
                    href={footer.linkedInHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-9 items-center gap-2 font-medium text-[#0B0D1F]/80 transition-colors hover:text-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={footer.linkedInLogoSrc}
                      alt={footer.linkedInLogoAlt}
                      width={16}
                      height={16}
                      className="h-4 w-4 shrink-0 rounded-[3px] object-contain"
                    />
                    <span>{footer.linkedInLabel}</span>
                  </a>
                </li>
              </ul>
            </div>

            <div className="space-y-3 md:min-w-[160px]">
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#0B0D1F]/60">
                {footer.legalHeading}
              </p>
              <ul className="space-y-1.5 text-sm">
                {footer.legalLinks.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="inline-flex min-h-9 items-center font-medium text-[#0B0D1F]/80 transition-colors hover:text-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <div className="mt-12 flex flex-col gap-2 border-t border-[#0B0D1F]/10 pt-6 text-xs text-[#0B0D1F]/66 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
          <p>{footer.copyrightNotice}</p>
          <span aria-hidden="true" className="hidden h-3.5 w-px bg-[#0B0D1F]/22 sm:block" />
          <p>{footer.designerCreditPrefix}</p>
          <span aria-hidden="true" className="hidden h-3.5 w-px bg-[#0B0D1F]/22 sm:block" />
          <a
            href={footer.designerCreditHref}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-[#0B0D1F] transition-colors hover:text-[#6D28D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C3AED]"
          >
            {footer.designerCreditLabel}
          </a>
        </div>
      </div>
    </footer>
  );
}
