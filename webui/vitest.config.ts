import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["app/src/**/*.test.ts"],
    // Component tests need DOM/custom elements; state tests stay node-fast.
    environmentMatchGlobs: [["app/src/components/**/*.test.ts", "happy-dom"]],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "html"],
      reportsDirectory: "coverage",
      include: ["app/src/**/*.ts"],
      exclude: [
        "app/src/**/*.test.ts",
        "app/src/api/types*.ts",
        "app/src/api/client.ts",
        "app/src/workers/compressor.ts",
        "app/src/components/ui-kit.ts",
      ],
      thresholds: {
        lines: 58,
        statements: 58,
        functions: 65,
        branches: 70,
      },
    },
  },
});