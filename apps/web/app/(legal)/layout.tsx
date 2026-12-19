import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { BrandWordmark } from "@/components/brand/brand-wordmark";
import { PRODUCT_NAME } from "@/lib/brand";

/** Public legal pages are canonical on the marketing apex. */
export const metadata: Metadata = {
  metadataBase: new URL("https://spenmate.com"),
};

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background px-4 py-12 sm:px-6">
      <div className="mx-auto max-w-2xl space-y-8">
        <div className="flex items-center justify-between">
          <BrandWordmark className="h-6" />
          <Link href="/login" className="text-sm text-muted-foreground hover:text-foreground hover:underline">
            ← Back to sign in
          </Link>
        </div>
        <div className="prose prose-sm dark:prose-invert max-w-none">{children}</div>
        <footer className="border-t border-border pt-6 text-center text-xs text-muted-foreground">
          <div className="flex justify-center gap-4">
            <Link href="/privacy-policy" className="hover:underline">Privacy Policy</Link>
            <Link href="/terms" className="hover:underline">Terms of Service</Link>
          </div>
          <p className="mt-2">© {new Date().getFullYear()} {PRODUCT_NAME}. All rights reserved.</p>
        </footer>
      </div>
    </div>
  );
}
