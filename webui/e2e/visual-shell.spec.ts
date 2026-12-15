// Visual gate, shell family (ui-cutover.md 8.1, 8.2, 18 Phase 2).
//
// 13 baselines: 10 shell (5 shell classes x dark/light) + 3 size presets
// (compact/comfortable/spacious, dark, fixed viewport 1600x1000, chat 1). Names
// are scheme/surface/state.png, stored under e2e/__screenshots__/ by
// `snapshotPathTemplate` in playwright.config.ts; lib/visual.ts `shot()` splits
// the slash path into Playwright's array name form so the subdirs are kept.
//
// CAPTURE STATUS: these 13 baselines were captured while the shell layout
// defect (AppShell root shrink-wrapped inside the flex shell-frame, so
// data-shell-class always resolved "overlay") stood. They must be re-captured
// with the shell layout fix in place.
//
// Fixed visual context (8.1): DPR 1, en-US, UTC, reduced motion. Capture
// platform deviation: locally baselines are recorded on the host's installed
// Playwright 1.66 Chromium (Windows, Segoe UI) because Docker is unavailable;
// the pinned e2e/IMAGE digest remains the CI reference.
//
// Structure:
// - `@visual shell <scheme> <class>` / `@visual size preset <preset>`: plain
//   screenshot tests (no test.fail), so a baseline regression fails loudly.
//   They assert the readiness/contract (root/shell/chat ready, theme row +
//   applied tokens).
// - `@visual shell contract <scheme> <class>`: shell-class and
//   shell-fills-viewport contract tests.
//
// Isolation: every written UI-state row (`theme/active`, `layout/shell`) is
// restored in `finally`. `wide` uses a fixed `layout/shell` row
// {left:260,right:300} so the baseline does not depend on the worker's shifted
// `wide.left`; the prior row is restored after. Chat 1 of fixture `base`
// provides the stream (12 turns, 5 images).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  applyScheme,
  gotoChat,
  readUIState,
  setLayout,
  setThemeConfig,
  shot,
  skipUnlessFixture,
  waitForVisualReady,
} from "./lib/visual";
import type { ColorScheme, SizePreset } from "./lib/visual";

test.use({
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce",
});

test.beforeEach(() => {
  skipUnlessFixture("base");
});

type ShellClass = "xl" | "wide" | "laptop" | "compact" | "overlay";

interface ShellScenario {
  cls: ShellClass;
  viewport: { width: number; height: number };
  layout?: Record<string, unknown>;
}

const SHELL_SCENARIOS: readonly ShellScenario[] = [
  { cls: "xl", viewport: { width: 1600, height: 1000 } },
  {
    cls: "wide",
    viewport: { width: 1280, height: 900 },
    layout: { lastClass: "wide", wide: { left: 260, right: 300 } },
  },
  { cls: "laptop", viewport: { width: 1100, height: 800 } },
  { cls: "compact", viewport: { width: 1000, height: 800 } },
  { cls: "overlay", viewport: { width: 800, height: 800 } },
];

const SIZE_PRESET_VIEWPORT = { width: 1600, height: 1000 };

// design/ui-config.ts SHIPPED_PALETTES bg and SIZE_PRESETS spacing effects on
// the `--ui-space-1` token (4px * spacingFactor: 0.85 -> 3px, 1 -> 4px, 1.15 -> 5px).
const SCHEME_BG: Record<"dark" | "light", string> = {
  dark: "#14161a",
  light: "#f6f7f9",
};

const SIZE_PRESET_SPACE_1: Record<SizePreset, string> = {
  compact: "3px",
  comfortable: "4px",
  spacious: "5px",
};

interface ActiveThemeConfig {
  colorScheme?: string;
  sizePreset?: string;
}

function activeThemeConfig(value: unknown): ActiveThemeConfig | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const envelope = value as {
    activeId?: string;
    themes?: Array<{ id?: string; config?: ActiveThemeConfig }>;
  };
  const themes = Array.isArray(envelope.themes) ? envelope.themes : [];
  const active = themes.find((item) => item.id === envelope.activeId) ?? themes[0];
  return active?.config;
}

async function expectThemeRow(server: E2EServer, expected: ActiveThemeConfig): Promise<void> {
  const row = await readUIState(server, "theme", "active", "ui");
  const config = activeThemeConfig(row?.value);
  expect(config?.colorScheme).toBe(expected.colorScheme);
  if (expected.sizePreset !== undefined) {
    expect(config?.sizePreset).toBe(expected.sizePreset);
  }
}

async function cssVar(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (varName) => getComputedStyle(document.documentElement).getPropertyValue(varName).trim(),
    name,
  );
}

async function openShell(page: Page, server: E2EServer): Promise<void> {
  await gotoChat(page, server, "1");
}

async function expectSchemeApplied(
  server: E2EServer,
  page: Page,
  scheme: "dark" | "light",
): Promise<void> {
  await expectThemeRow(server, { colorScheme: scheme });
  await expect.poll(() => cssVar(page, "--ui-bg")).toBe(SCHEME_BG[scheme]);
}

async function expectShellLayout(page: Page, expectedClass: ShellClass): Promise<void> {
  const shell = page.locator('[data-ui-surface="shell"]');
  await expect(shell).toHaveAttribute("data-shell-class", expectedClass, { timeout: 3000 });
  // A full-viewport shell baseline requires the shell root to fill the host
  // width.
  const fillsViewport = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-ui-surface="shell"]');
    return (
      el !== null &&
      Math.abs(el.getBoundingClientRect().width - document.documentElement.clientWidth) <= 1
    );
  });
  expect(fillsViewport, "shell root must span the viewport width").toBe(true);
}

for (const scheme of ["dark", "light"] as const satisfies readonly ColorScheme[]) {
  for (const scenario of SHELL_SCENARIOS) {
    test(`@visual shell ${scheme} ${scenario.cls}`, async ({ page, server }) => {
      let restoreTheme: (() => Promise<void>) | undefined;
      let restoreLayout: (() => Promise<void>) | undefined;
      try {
        restoreTheme = await applyScheme(server, scheme);
        if (scenario.layout) restoreLayout = await setLayout(server, scenario.layout);
        await page.setViewportSize(scenario.viewport);
        await openShell(page, server);
        await expectSchemeApplied(server, page, scheme);
        await waitForVisualReady(page);
        await shot(page, `${scheme}/shell/${scenario.cls}.png`);
      } finally {
        if (restoreLayout) await restoreLayout();
        if (restoreTheme) await restoreTheme();
      }
    });

    test(`@visual shell contract ${scheme} ${scenario.cls}`, async ({ page, server }) => {
      let restoreTheme: (() => Promise<void>) | undefined;
      let restoreLayout: (() => Promise<void>) | undefined;
      try {
        restoreTheme = await applyScheme(server, scheme);
        if (scenario.layout) restoreLayout = await setLayout(server, scenario.layout);
        await page.setViewportSize(scenario.viewport);
        await openShell(page, server);
        await expectShellLayout(page, scenario.cls);
      } finally {
        if (restoreLayout) await restoreLayout();
        if (restoreTheme) await restoreTheme();
      }
    });
  }
}

for (const preset of [
  "compact",
  "comfortable",
  "spacious",
] as const satisfies readonly SizePreset[]) {
  test(`@visual size preset ${preset}`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    try {
      restoreTheme = await setThemeConfig(server, { colorScheme: "dark", sizePreset: preset });
      await page.setViewportSize(SIZE_PRESET_VIEWPORT);
      await openShell(page, server);
      await expectThemeRow(server, { colorScheme: "dark", sizePreset: preset });
      await expect.poll(() => cssVar(page, "--ui-space-1")).toBe(SIZE_PRESET_SPACE_1[preset]);
      await waitForVisualReady(page);
      await shot(page, `dark/size-preset/${preset}.png`);
    } finally {
      if (restoreTheme) await restoreTheme();
    }
  });
}
