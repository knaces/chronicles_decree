import { defineConfig } from '@playwright/test';

// Single happy-path browser smoke against the Vite dev mock. Not part of `npm run verify` or CI.
const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests',
  testMatch: /(^|[\\/])smoke\.spec\.ts$/,
  outputDir: './node_modules/.cache/playwright',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    browserName: 'chromium',
    // Short viewport so the seeded chat history is scrollable for the unpin/jump-pill
    // check while the login card stays usable.
    viewport: { width: 1280, height: 480 },
    screenshot: 'off',
    video: 'off',
    trace: 'off',
  },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          (pair): pair is [string, string] => pair[1] !== undefined,
        ),
      ),
      UI_BASE: '/',
    },
  },
});
