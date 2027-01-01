import path from "node:path";
import type { NextConfig } from "next";
import { STRICT_TRANSPORT_SECURITY } from "./lib/hsts";

/**
 * Phase 26 fix (found live): Next.js's Server Actions default to a 1MB
 * request body limit (node_modules/next/dist/docs/.../serverActions.md
 * §bodySizeLimit) -- this is UNRELATED to and silently overrides any
 * application-level file-size validation. `avatarUploadSchema` and
 * `goalImageUploadSchema` both allow images up to 5MB, but with no
 * override here, any real upload between 1MB-5MB (an entirely ordinary
 * phone-photo size) would fail with a generic 500 ("Body exceeded 1 MB
 * limit") BEFORE ever reaching that validation -- the friendly "Image
 * must be under 5MB" message would never be shown for it. Discovered via
 * this phase's own live browser verification, not by inspection alone.
 * 6mb leaves comfortable headroom over the 5MB ceiling plus
 * multipart/form-data's own boundary/header overhead (a few KB, not the
 * ~1-2KB the docs estimate is enough, kept generous on purpose).
 */
// CSP must be built at module-evaluation time so the values are static strings
// in the response headers (Next.js headers() runs per-request but header values
// must be plain strings — no async). Dynamic Supabase origin prevents hardcoding.
//
// unsafe-inline in script-src is REQUIRED:
//   1. Next.js App Router inlines hydration bootstrapping scripts.
//   2. clarity-loader.tsx uses <Script strategy="afterInteractive"> with an
//      inline body (the standard Clarity snippet) — this cannot use a nonce
//      easily without custom document wrapping.
// unsafe-eval is intentionally excluded — no legitimate code path needs it.
//
// Fonts: self-hosted via next/font (Google Sans Flex) — no external CDN needed.
// Google OAuth: redirect-based, no form submission to external origin.
const _supabaseOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const _supabaseWs = _supabaseOrigin.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://");
const _csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://www.clarity.ms`,
  "style-src 'self' 'unsafe-inline'",
  `connect-src 'self' ${_supabaseOrigin} ${_supabaseWs} https://www.clarity.ms`,
  `img-src 'self' data: blob: https://img.logo.dev ${_supabaseOrigin}`,
  "font-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // NOTE: no `redirects()` here on purpose. The retired /privacy-policy ->
  // /privacy redirect lives in proxy.ts (lib/hosts.ts retiredLegalRedirect):
  // config redirects run before headers() and the proxy, so they would skip the
  // unknown-host gate and ship without HSTS/CSP.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: STRICT_TRANSPORT_SECURITY },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Content-Security-Policy", value: _csp },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "6mb",
    },
  },
  // pdfjs-dist (via pdf-parse → @spencare/domain-infra) uses DOMMatrix at
  // module-evaluation time. When bundled by Turbopack into the SSR chunks,
  // the inline code hits `ReferenceError: DOMMatrix is not defined` before
  // any request is served. Marking these packages as external means
  // Next.js emits a require() call that is resolved lazily at call-site
  // instead of inlining the module graph; pdfjs-dist's own polyfill guards
  // (try/catch around @napi-rs/canvas) then run in their original context
  // and degrade gracefully with warnings rather than crashing the Lambda.
  serverExternalPackages: ["pdf-parse", "pdfjs-dist"],

  // Root of the monorepo — necessary for output-file tracing to include
  // files from the shared pnpm virtual store (node_modules/.pnpm/) at the
  // workspace root rather than only from apps/web.
  outputFileTracingRoot: path.join(__dirname, "../../"),

  // pdfjs-dist@5.x dynamically imports pdf.worker.mjs at runtime using a
  // URL relative to pdf.mjs's own import.meta.url. Static output-file
  // tracing cannot follow dynamic imports, so the worker file is excluded
  // from the Vercel serverless bundle even though pdf.mjs is included (via
  // its static import from pdf-parse). Without the worker, every PDF upload
  // fails with "Setting up fake worker failed: Cannot find module …pdf.worker.mjs".
  // Explicitly including both the full and minified builds here ensures
  // Vercel deploys the worker alongside pdf.mjs so the relative import
  // succeeds in the Lambda runtime.
  // outputFileTracingIncludes globs resolve from the Next.js project root
  // (apps/web/), NOT from outputFileTracingRoot. Since pdfjs-dist lives in the
  // monorepo-root pnpm virtual store (../../node_modules/.pnpm/), the patterns
  // must traverse two levels up. The "/*" key matches every server-rendered
  // route; picomatch does not recognise "/**" as a valid all-routes glob here.
  outputFileTracingIncludes: {
    "/*": [
      "../../node_modules/.pnpm/**/pdfjs-dist*/build/pdf.worker.mjs",
      "../../node_modules/.pnpm/**/pdfjs-dist*/build/pdf.worker.min.mjs",
      "../../node_modules/.pnpm/**/pdfjs-dist*/legacy/build/pdf.worker.mjs",
      "../../node_modules/.pnpm/**/pdfjs-dist*/legacy/build/pdf.worker.min.mjs",
    ],
  },
};

export default nextConfig;
