import { defineConfig } from "vitest/config";

/** Real MCP protocol against a real, disposable local Supabase. Never point this at a shared or production database. */
export default defineConfig({
  test: {
    environment: "node",
    include: ["integration/**/*.itest.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
