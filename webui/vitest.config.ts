import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["app/src/**/*.test.ts"],
    // Component tests need DOM/custom elements; state tests stay node-fast.
    environmentMatchGlobs: [["app/src/components/**/*.test.ts", "happy-dom"]],
  },
});