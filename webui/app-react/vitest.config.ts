import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// root is resolved from this file, never from cwd: `vitest run --config
// app-react/vitest.config.ts` is executed from webui/ by the npm script.
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  // The host layer is plain TypeScript with DOM types, so node is enough;
  // component tests opt into happy-dom per file.
  test: {
    environment: "node",
    // Component tests are .tsx; the host/design suites stay .ts.
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setup.ts"],
  },
});
