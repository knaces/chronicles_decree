// Shared visual-baseline helpers (ui-cutover.md 8.1, 8.2; P6 Phase 2). Later
// visual packets import this module; keep the exported API stable.
//
// Capture-platform note: the pinned `e2e/IMAGE` digest is the CI reference.
// Locally, where Docker is unavailable, baselines are captured on the host's
// installed Playwright 1.66 Chromium (Windows, Segoe UI) and are byte-stable
// for that build only.
//
// Exports:
// - shot(target, name): expect(target).toHaveScreenshot(name, SNAPSHOT_OPTIONS)
//   where SNAPSHOT_OPTIONS is maxDiffPixelRatio 0.002, threshold 0.2,
//   animations "disabled", caret "hide", scale "css". `name` is the
//   scheme/surface/state path with `.png`, e.g. "dark/shell/xl.png". The
//   helper splits the slash path into Playwright's array-name form: a single
//   string is file-sanitized (`/` -> `-`), only array segments keep subdirs.
// - waitForVisualReady(page): root (and shell, on non-popout routes) ready,
//   every visible image loaded + decoded, fonts ready, two rAF ticks.
// - setRowAndRestore(server, namespace, key, value, scope?): writes one
//   UI-state row and returns an idempotent restore that rewrites the exact
//   prior value or deletes the row when absent (the server owns `revision`,
//   so the revision number itself advances on restore).
// - setLayout(server, layout): setRowAndRestore for `layout/shell`.
// - seedWindows(server, keys, host?): replaces `windows/registry` with
//   `{ open: keys, host: { [key]: host } }` and returns its restore.
// - applyScheme(server, scheme): setThemeConfig wrapper for `theme/active`
//   colorScheme (app scheme, not Playwright colorScheme).
// - Re-exports from harness: setThemeConfig, gotoChat, gotoReady,
//   skipUnlessFixture, apiJson, readUIState, writeUIState, deleteUIState and
//   the ColorScheme/SizePreset/ThemePatch types.
import type { Locator, Page } from "@playwright/test";
import { expect } from "../fixtures";
import type { E2EServer } from "../fixtures";
import {
  deleteUIState,
  readUIState,
  setThemeConfig,
  writeUIState,
} from "./harness";
import type { ColorScheme } from "./harness";

export const SNAPSHOT_OPTIONS = {
  maxDiffPixelRatio: 0.002,
  threshold: 0.2,
  animations: "disabled",
  caret: "hide",
  scale: "css",
} as const;

export async function shot(target: Page | Locator, name: string): Promise<void> {
  const segments = name.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) throw new Error("visual shot: empty snapshot name");
  await expect(target).toHaveScreenshot(segments, SNAPSHOT_OPTIONS);
}

function isPopoutUrl(url: string): boolean {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  return segments.length >= 2 && segments[1] === "window";
}

/**
 * Deterministic pre-screenshot settle: ready boundaries, image load + decode,
 * fonts, and two animation frames so layout and paint have both settled.
 */
export async function waitForVisualReady(page: Page): Promise<void> {
  await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
  if (!isPopoutUrl(page.url())) {
    await expect(
      page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
    ).toHaveCount(1);
  }
  await page.evaluate(async () => {
    const images = Array.from(document.images);
    await Promise.all(
      images.map(async (img) => {
        if (!img.complete) {
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            img.addEventListener("load", done, { once: true });
            img.addEventListener("error", done, { once: true });
          });
        }
        try {
          await img.decode();
        } catch {
          // Broken or empty source: nothing to decode, the layout is final.
        }
      }),
    );
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}

export async function setRowAndRestore(
  server: E2EServer,
  namespace: string,
  key: string,
  value: unknown,
  scope = "ui",
): Promise<() => Promise<void>> {
  const original = await readUIState(server, namespace, key, scope);
  await writeUIState(server, namespace, key, value, scope);
  let restored = false;
  return async () => {
    if (restored) return;
    restored = true;
    if (original === null) {
      await deleteUIState(server, namespace, key, scope);
    } else {
      await writeUIState(server, namespace, key, structuredClone(original.value), scope);
    }
  };
}

export function setLayout(
  server: E2EServer,
  layout: Record<string, unknown>,
): Promise<() => Promise<void>> {
  return setRowAndRestore(server, "layout", "shell", layout);
}

export async function seedWindows(
  server: E2EServer,
  keys: string[],
  host: "window" | "popout" = "window",
): Promise<() => Promise<void>> {
  const open = Array.from(new Set(keys.filter((key) => key.length > 0)));
  const hostMap: Record<string, "window" | "popout"> = {};
  for (const key of open) hostMap[key] = host;
  // Restore reconciliation moves a window key out of its rail order (single
  // host), so restore the rails row alongside the registry row.
  const originalRails = await readUIState(server, "tabs", "rails");
  const restoreWindows = await setRowAndRestore(server, "windows", "registry", {
    open,
    host: hostMap,
  });
  let restored = false;
  return async () => {
    if (restored) return;
    restored = true;
    await restoreWindows();
    if (originalRails === null) {
      try {
        await deleteUIState(server, "tabs", "rails");
      } catch {
        // The row may already be absent.
      }
    } else {
      await writeUIState(server, "tabs", "rails", structuredClone(originalRails.value));
    }
  };
}

export function applyScheme(
  server: E2EServer,
  scheme: ColorScheme,
): Promise<() => Promise<void>> {
  return setThemeConfig(server, { colorScheme: scheme });
}

export {
  apiJson,
  deleteUIState,
  gotoChat,
  gotoReady,
  readUIState,
  setThemeConfig,
  skipUnlessFixture,
  writeUIState,
} from "./harness";
export type { ColorScheme, SizePreset, ThemePatch } from "./harness";
