import { defineConfig } from '@playwright/test';

// Real-server cutover smoke gate (R3/D11): runs against the built Go server +
// production UI bundle launched per test by `scripts/smoke-real.mjs`; separate
// from `npm run verify` and the mock-backed browser smoke (`playwright.config.ts`).
export default defineConfig({
  testDir: './tests',
  testMatch: /(^|[\\/])real-smoke\.spec\.ts$/,
  outputDir: './node_modules/.cache/playwright-realsmoke',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: 'list',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    browserName: 'chromium',
    // A plain-HTTP origin that is not localhost (no secure context), without DNS
    // or listening beyond loopback.
    launchOptions: { args: ['--host-resolver-rules=MAP chronicles.test 127.0.0.1'] },
    viewport: { width: 1280, height: 900 },
    screenshot: 'off',
    video: 'off',
    trace: 'off',
  },
});
