import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Dynamic module imports (vi.mock + importOriginal + per-test await import)
    // resolve in ~700ms isolated but ~2500ms under parallel turbo load.
    // 10s gives a 4x safety margin over the observed loaded baseline.
    testTimeout: 10_000,
  },
});
