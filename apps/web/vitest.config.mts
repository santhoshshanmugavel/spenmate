import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "."),
    },
  },
  test: {
    // "forks" runs each test file in a separate Node.js child process, preventing
    // module-level mock state from one file leaking into another via shared worker
    // memory. Required because the landing-page integration test and several other
    // large component suites use vi.mock() at module scope; under the default
    // "threads" pool they share a V8 isolate and corrupt each other's React tree
    // state when the full suite runs.
    pool: "forks",
    poolOptions: {
      // Cap parallelism to half the logical CPU count so large integration
      // tests (landing-page, import-wizard, gmail-review) have enough CPU
      // budget to complete their async React re-renders deterministically.
      // Without this limit the 10-core machine spawns 10 concurrent forks
      // and the CPU-starved tests fail on timing-sensitive assertions.
      forks: { maxForks: 4 },
    },
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules", ".next"],
    // The largest integration-style component tests sit close to the 5s
    // default and flake under parallel load. A longer ceiling keeps real
    // assertions deterministic without changing what is tested.
    testTimeout: 20_000,
  },
});
