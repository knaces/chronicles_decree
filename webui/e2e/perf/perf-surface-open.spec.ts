// perf-surface-open.spec.ts -- P6 Phase 2 P-4 (ui-cutover.md 9.1, 18).
//
// Budget of record: surface open p95 <= 250 ms for lorebook, media, settings;
// 5 iterations per surface; nearest-rank p95 over 5 samples = the maximum
// (ceil(0.95 * 5) = 5). Each sample is a performance.mark at the real open
// click -> the surface's ready boundary.
//
// Fixture gating: base (skipUnlessFixture("base")). State isolation: the
// lorebook and media tests snapshot/restore `tabs/rails` and
// `windows/registry`; closed windows/delete scratch rows are restored in
// finally. Settings only reads.
//
// DEFECT / instrumentation gaps recorded by this spec:
// - Shell layout is shrink-wrapped (~318px, always data-shell-class="overlay"
//   because AppShell root has no flex:1 inside the flex shell-frame), so the
//   real UI paths are the overlay rail drawers ("Open left/right rail") and the
//   compact settings nav below, never a full-width rail/splitter assumption.
// - Settings pages have NO data-ui-ready="surface" boundary; the measured
//   boundary is the real page content root [data-ui-page="about"] visible plus
//   one rAF.
// - The shell has NO settings entry point (global menu opener missing), so the
//   settings path loads /settings/profile and measures the real in-page nav
//   click.
// - The grouped settings nav ([data-ui-nav-item]) is unreachable in the page
//   host (SurfaceNav measures the ~204px editor-nav parent and always renders
//   the compact "Settings page" Select; settings-pages.spec DEFECT), so the
//   measured settings click is the compact Select option click. If the grouped
//   nav is present it is preferred automatically.
// - Lorebook opens via the left rail drawer -> Lore panel [data-ui-lore-open]
//   -> [data-ui-surface="lorebook"][data-ui-ready="surface"]. The open window is
//   closed through its title-bar "Close window" button after the left drawer is
//   dismissed (drawer z-index 200 paints over windows at 100), so every
//   iteration is a fresh mount.
// - Media opens via the right rail drawer -> [data-rail-tab="media@chat:1"]
//   -> [data-ui-surface="media"][data-ui-ready="surface"]. Each iteration
//   resets `tabs/rails` to right-active notifications and reloads the chat page
//   so the media tab is unvisited and mounts fresh on the measured click.
// - P-4 budget defects (expected-fail, threshold kept): lorebook p95 ~341 ms
//   and media p95 ~318 ms both exceed 250 ms; the lazy surface body's Suspense
//   fallback throttle delays the ready body ~290-300 ms after the open click.
//   Settings (compact Select route switch) measures ~18-38 ms and passes.
import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { snapshotRows } from "../lib/app-flows";
import {
  gotoChat,
  gotoReady,
  readUIState,
  skipUnlessFixture,
  writeUIState,
} from "../lib/harness";
import { railRowValue, showRail } from "../lib/panels";
import {
  SURFACE_OPEN_ITERATIONS,
  SURFACE_OPEN_P95_BUDGET_MS,
  acquirePerfLock,
  armOpenProbe,
  nearestRankP95,
  releasePerfLock,
  waitOpenProbe,
} from "./perf-helpers";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({}, testInfo) => {
  testInfo.setTimeout(600_000);
  skipUnlessFixture("base");
  await acquirePerfLock();
});

test.afterEach(async () => {
  await releasePerfLock();
});

const CHAT_ID = "1";
const LOREBOOK_KEY = "lorebook@chat:1";
const MEDIA_TAB = "media@chat:1";
const VIEWPORT = { width: 1600, height: 1000 };

function formatSamples(samples: readonly number[]): string {
  return samples.map((sample) => `${sample.toFixed(1)} ms`).join(", ");
}

function assertP95(surface: string, samples: readonly number[]): void {
  const p95 = nearestRankP95(samples);
  console.log(
    `[perf:P-4] ${surface} samples=[${formatSamples(samples)}] p95=${p95.toFixed(1)} ms`,
  );
  expect(
    p95,
    `P-4 ${surface} surface open p95 ${p95.toFixed(1)} ms exceeds ${SURFACE_OPEN_P95_BUDGET_MS} ms budget ` +
      `(5-iteration samples: ${formatSamples(samples)}; p95 = max of 5 by nearest rank)`,
  ).toBeLessThanOrEqual(SURFACE_OPEN_P95_BUDGET_MS);
}

async function openSettingsTab(
  page: Page,
  tabId: string,
  label: string,
  measured: boolean,
): Promise<void> {
  const readySelector = `[data-ui-page="${tabId}"]`;
  const item = page.locator(`[data-ui-nav-item="${tabId}"]`);
  if ((await item.count()) > 0 && (await item.first().isVisible())) {
    if (measured) {
      await armOpenProbe(page, { readySelector, requireVisible: true, settleFrames: 1 });
    }
    await item.first().click();
    return;
  }
  // DEFECT fallback: grouped nav items unreachable; the compact Select is the
  // real settings navigation path. Arm the probe after the dropdown opens so
  // the measured click is the option click that performs the navigation.
  const combo = page.getByRole("combobox", { name: "Settings page" });
  await expect(combo).toBeVisible();
  await combo.click();
  const option = page.getByRole("option", { name: label, exact: true });
  await expect(option).toBeVisible();
  if (measured) {
    await armOpenProbe(page, { readySelector, requireVisible: true, settleFrames: 1 });
  }
  await option.click();
}

test("@perf P-4 surface open p95 <= 250 ms: lorebook", async ({ page, server }) => {
  // DEFECT: opening the lorebook window misses the P-4 250 ms budget. The
  // measured click -> [data-ui-surface="lorebook"][data-ui-ready="surface"]
  // samples are ~321-341 ms (p95 341 ms): the fresh lazy() SurfaceBody
  // suspends and the ready body paints ~290 ms after the window frame is ready
  // (React fallback throttle). Contract and threshold kept below.
  test.fail(
    true,
    "DEFECT: lorebook surface open exceeds 250 ms p95 budget (click -> ready body ~321-341 ms; lazy body suspends ~290 ms after the window frame)",
  );
  const restoreRows = await snapshotRows(server, [
    ["tabs", "rails"],
    ["windows", "registry"],
  ]);
  try {
    await page.setViewportSize(VIEWPORT);
    await writeUIState(server, "tabs", "rails", railRowValue(CHAT_ID, { activeLeft: "lore@chat:1" }));
    await writeUIState(server, "windows", "registry", { open: [], host: {} });
    await gotoChat(page, server, CHAT_ID);

    const loreReady = page.locator('[data-ui-surface="lore"][data-ui-ready="surface"]');
    const loreOpen = page.locator("[data-ui-lore-open]");
    const lorebookReady = page.locator('[data-ui-surface="lorebook"][data-ui-ready="surface"]');
    const frame = page.locator(`[data-ui-surface="window:${LOREBOOK_KEY}"]`);

    await showRail(page, "left");
    await expect(loreReady).toHaveCount(1, { timeout: 15_000 });
    await expect(loreOpen).toBeVisible({ timeout: 15_000 });

    const samples: number[] = [];
    for (let iteration = 1; iteration <= SURFACE_OPEN_ITERATIONS; iteration += 1) {
      await expect(lorebookReady).toHaveCount(0);
      await armOpenProbe(page, {
        readySelector: '[data-ui-surface="lorebook"][data-ui-ready="surface"]',
        requireVisible: false,
        settleFrames: 0,
      });
      await loreOpen.click();
      const sample = await waitOpenProbe(page);
      samples.push(sample);
      console.log(`[perf:P-4] lorebook iteration ${iteration}: ${sample.toFixed(1)} ms`);

      // Dismiss the left drawer (backdrop) before touching the window below it.
      await page.mouse.click(1560, 960);
      await expect(page.locator('[data-ui-surface="rail-left"]')).toHaveCount(0, {
        timeout: 5000,
      });
      await expect(frame).toHaveCount(1, { timeout: 10_000 });
      await expect(frame).toHaveAttribute("data-ui-ready", "surface");
      await frame.getByRole("button", { name: "Close window" }).click();
      await expect(frame).toHaveCount(0, { timeout: 10_000 });
      await expect(lorebookReady).toHaveCount(0);
      await expect
        .poll(async () => {
          const row = await readUIState(server, "windows", "registry");
          const value = row?.value as { open?: unknown } | undefined;
          return Array.isArray(value?.open) ? value.open.includes(LOREBOOK_KEY) : false;
        })
        .toBe(false);

      if (iteration < SURFACE_OPEN_ITERATIONS) {
        await showRail(page, "left");
        await expect(loreReady).toHaveCount(1, { timeout: 15_000 });
        await expect(loreOpen).toBeVisible({ timeout: 15_000 });
      }
    }
    assertP95("lorebook", samples);
  } finally {
    await restoreRows();
  }
});

test("@perf P-4 surface open p95 <= 250 ms: media", async ({ page, server }) => {
  // DEFECT: opening the media rail tab misses the P-4 250 ms budget. The
  // measured click -> [data-ui-surface="media"][data-ui-ready="surface"]
  // samples are ~314-318 ms (p95 318 ms): the fresh lazy() SurfaceBody
  // suspends and the ready body paints ~300 ms after the tab click (React
  // fallback throttle). Contract and threshold kept below.
  test.fail(
    true,
    "DEFECT: media surface open exceeds 250 ms p95 budget (click -> ready surface ~314-318 ms; lazy body suspends for the fallback throttle window)",
  );
  const restoreRows = await snapshotRows(server, [
    ["tabs", "rails"],
    ["windows", "registry"],
  ]);
  try {
    await page.setViewportSize(VIEWPORT);
    const samples: number[] = [];
    for (let iteration = 1; iteration <= SURFACE_OPEN_ITERATIONS; iteration += 1) {
      // Reset the right rail to its non-media active tab before a fresh page
      // load so the media panel is unvisited and mounts on the measured click.
      await writeUIState(
        server,
        "tabs",
        "rails",
        railRowValue(CHAT_ID, { activeRight: "notifications@chat:1" }),
      );
      await gotoChat(page, server, CHAT_ID);
      const mediaReady = page.locator('[data-ui-surface="media"][data-ui-ready="surface"]');
      await expect(mediaReady).toHaveCount(0);

      await showRail(page, "right");
      const mediaTab = page.locator(`[data-rail-tab="${MEDIA_TAB}"]`);
      await expect(mediaTab).toBeVisible({ timeout: 10_000 });
      await expect(mediaReady).toHaveCount(0);

      await armOpenProbe(page, {
        readySelector: '[data-ui-surface="media"][data-ui-ready="surface"]',
        requireVisible: false,
        settleFrames: 0,
      });
      await mediaTab.click();
      const sample = await waitOpenProbe(page);
      samples.push(sample);
      console.log(`[perf:P-4] media iteration ${iteration}: ${sample.toFixed(1)} ms`);
    }
    assertP95("media", samples);
  } finally {
    await restoreRows();
  }
});

test("@perf P-4 surface open p95 <= 250 ms: settings", async ({ page, server }) => {
  await page.setViewportSize(VIEWPORT);
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-ui-surface="settings-nav"]')).toHaveCount(1);

  const samples: number[] = [];
  const aboutPage = page.locator('[data-ui-page="about"]');
  for (let iteration = 1; iteration <= SURFACE_OPEN_ITERATIONS; iteration += 1) {
    if (iteration > 1) {
      await openSettingsTab(page, "profile", "Profile & account", false);
      await expect(page.locator('[data-ui-page="profile"]')).toBeVisible({ timeout: 20_000 });
    }
    await expect(aboutPage).toHaveCount(0);

    await openSettingsTab(page, "about", "About", true);
    const sample = await waitOpenProbe(page);
    await expect(aboutPage).toBeVisible({ timeout: 10_000 });
    samples.push(sample);
    console.log(`[perf:P-4] settings iteration ${iteration}: ${sample.toFixed(1)} ms`);
  }
  assertP95("settings", samples);
});
