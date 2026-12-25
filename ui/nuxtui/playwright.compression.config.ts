import { defineConfig } from '@playwright/test';

// Browser compression parity gate (C2/P3): own config, pattern of
// `playwright.realsmoke.config.ts` + the vite `webServer` block in
// `playwright.config.ts`. NOT part of `npm run verify`; run explicitly with
// `npm run smoke:compression`. The golden fixtures are fixed
// (frozen outputs of the reference Python package).
//
// Two projects exercise BOTH manifest tiers. The worker probes
// `navigator.gpu.requestAdapter()` once (runtime.ts) to choose the TIER;
// the EP is correctness-gated per dtype, so q8 runs on WASM in both
// projects (WebGPU stays reserved for fp16):
// - `base`: default headless launch exposes `navigator.gpu` with NO adapter
//   -> probe selects the base tier -> full mBERT fixture set.
// - `large`: `--enable-unsafe-webgpu` gives Chromium a SwiftShader adapter
//   -> probe selects the large tier (still WASM EP for q8) -> canary + two
//   representative fixtures only (WASM inference of the 561 MB graph is
//   slow; the spec filters the subset by project name). Tolerances are
//   identical in both projects.
const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests',
  testMatch: /(^|[\\/])compression-parity\.spec\.ts$/,
  outputDir: './node_modules/.cache/playwright-compression',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: 'list',
  // First run downloads the ONNX model (hundreds of MB) and loads the WASM /
  // WebGPU runtime; allow minutes, not seconds.
  timeout: 1_800_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL: BASE_URL,
    browserName: 'chromium',
    viewport: { width: 1280, height: 900 },
    screenshot: 'off',
    video: 'off',
    trace: 'off',
  },
  projects: [
    {
      name: 'base',
      timeout: 1_800_000,
      use: { browserName: 'chromium' },
    },
    {
      name: 'large',
      // SwiftShader WebGPU: download + session creation + inference are slow.
      timeout: 3_600_000,
      use: {
        browserName: 'chromium',
        launchOptions: { args: ['--enable-unsafe-webgpu'] },
      },
    },
  ],
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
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
