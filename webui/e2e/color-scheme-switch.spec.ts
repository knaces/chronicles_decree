// ui-cutover.md 7.3 row 16 -- color scheme switch.
// Pass criterion: light/dark/contrast; no flash; persisted per UI.
// Drives the real Appearance section at /settings/chat-config, confirms the
// persisted `theme/active` row, reloads, and checks the applied CSS tokens and
// the contrast attribute at the first shell paint.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  apiJson,
  deleteUIState,
  gotoReady,
  readUIState,
  setThemeConfig,
  writeUIState,
} from "./lib/harness";
import { uiIdFromBase } from "./fixtures/config";

type Scheme = "light" | "dark" | "contrast";

const SCHEME_LABEL: Record<Scheme, string> = {
  light: "Light",
  dark: "Dark",
  contrast: "Contrast",
};

// design/ui-config.ts SHIPPED_PALETTES bg/text.
const EXPECTED_TOKENS: Record<Scheme, { bg: string; text: string }> = {
  light: { bg: "#f6f7f9", text: "#1b1f24" },
  dark: { bg: "#14161a", text: "#e6e8ec" },
  contrast: { bg: "#000000", text: "#ffffff" },
};

const OTHER_UI_ID = "e2e-other-ui";

interface ThemeEnvelopeLike {
  activeId?: string;
  themes?: Array<{ id?: string; config?: { colorScheme?: string } }>;
}

function activeScheme(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const envelope = value as ThemeEnvelopeLike;
  const activeId = envelope.activeId;
  const themes = Array.isArray(envelope.themes) ? envelope.themes : [];
  const active =
    themes.find((item) => item.id === activeId) ?? themes[0];
  return active?.config?.colorScheme;
}

async function restoreTheme(
  server: Parameters<typeof writeUIState>[0],
  original: { value: unknown } | null,
): Promise<void> {
  if (original === null) {
    await deleteUIState(server, "theme", "active", "ui");
  } else {
    await writeUIState(server, "theme", "active", original.value, "ui");
  }
}

/**
 * Records the shell's first DOM insertion (MutationObserver) and first animation
 * frame: the token style, `--ui-bg`, and the contrast flag must already match
 * the persisted scheme at both points (no flash frame).
 */
async function installThemeProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __e2eThemeProbe?: { mutation: unknown; frame: unknown };
    };
    w.__e2eThemeProbe = { mutation: null, frame: null };
    const sample = () => {
      if (document.querySelector('[data-ui-surface="shell"]') === null) return null;
      const style = document.getElementById("ui-tokens");
      const root = document.documentElement;
      return {
        hasTokens: style !== null,
        tokens: style?.textContent ?? "",
        contrast: root.getAttribute("data-ui-contrast"),
        bg: getComputedStyle(root).getPropertyValue("--ui-bg").trim(),
        text: getComputedStyle(root).getPropertyValue("--ui-text").trim(),
      };
    };
    const observer = new MutationObserver(() => {
      if (w.__e2eThemeProbe?.mutation) return;
      const rec = sample();
      if (rec) w.__e2eThemeProbe!.mutation = rec;
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
    const tick = () => {
      if (w.__e2eThemeProbe && w.__e2eThemeProbe.frame === null) {
        const rec = sample();
        if (rec) w.__e2eThemeProbe.frame = rec;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function readProbe(page: Page): Promise<{
  mutation: { hasTokens: boolean; tokens: string; contrast: string | null; bg: string; text: string } | null;
  frame: { hasTokens: boolean; tokens: string; contrast: string | null; bg: string; text: string } | null;
}> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __e2eThemeProbe?: {
        mutation: { hasTokens: boolean; tokens: string; contrast: string | null; bg: string; text: string } | null;
        frame: { hasTokens: boolean; tokens: string; contrast: string | null; bg: string; text: string } | null;
      };
    };
    return w.__e2eThemeProbe ?? { mutation: null, frame: null };
  });
}

async function selectScheme(page: Page, scheme: Scheme): Promise<void> {
  const field = page.locator(
    '[data-ui-section="appearance"] [data-ui-theme-field="colorScheme"]',
  );
  await expect(field).toBeVisible();
  await field.locator("input").first().click();
  await page.getByRole("option", { name: SCHEME_LABEL[scheme], exact: true }).click();
  await expect(field.locator("input").first()).toHaveValue(SCHEME_LABEL[scheme]);
}

test.describe("color scheme switch", () => {
  for (const scheme of ["light", "dark", "contrast"] as const) {
    test(`switches to ${scheme}, persists per UI, and applies without a flash`, async ({
      page,
      server,
    }) => {
      const uiId = uiIdFromBase(server.uiBase);
      const original = await readUIState(server, "theme", "active", "ui");
      const otherBefore = await apiJson<unknown>(server, "GET", `/ui-state/${OTHER_UI_ID}`);

      try {
        // Establish a baseline different from the target so the select changes
        // the draft and Save is enabled, even when the original is the target.
        const baseline: Scheme = scheme === "dark" ? "light" : "dark";
        await setThemeConfig(server, { colorScheme: baseline });

        await installThemeProbe(page);
        await gotoReady(page, server.uiUrl("settings/chat-config"));
        await expect(page.locator('[data-ui-page="chat-config"]')).toBeVisible();

        await selectScheme(page, scheme);
        await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
        await page.locator("[data-ui-save]").click();

        await expect
          .poll(async () => activeScheme((await readUIState(server, "theme", "active", "ui"))?.value), {
            timeout: 10_000,
          })
          .toBe(scheme);
        await expect(
          page.locator('[data-ui-action-region][data-ui-save-state="saved"]'),
        ).toHaveCount(1);
        const persisted = await readUIState(server, "theme", "active", "ui");
        expect(activeScheme(persisted?.value)).toBe(scheme);

        // Per-UI: another UI id's state namespace stays untouched.
        const otherAfter = await apiJson<unknown>(server, "GET", `/ui-state/${OTHER_UI_ID}`);
        expect(otherAfter).toEqual(otherBefore);

        // Reload from the persisted row and confirm the applied scheme.
        await page.reload();
        await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
        await expect(
          page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
        ).toHaveCount(1);

        const expected = EXPECTED_TOKENS[scheme];
        if (scheme === "contrast") {
          await expect(page.locator('html[data-ui-contrast="true"]')).toHaveCount(1);
        } else {
          await expect(page.locator("html[data-ui-contrast]")).toHaveCount(0);
        }
        const tokens = await page.evaluate(() => ({
          bg: getComputedStyle(document.documentElement).getPropertyValue("--ui-bg").trim(),
          text: getComputedStyle(document.documentElement).getPropertyValue("--ui-text").trim(),
          style: document.getElementById("ui-tokens")?.textContent ?? "",
        }));
        expect(tokens.bg).toBe(expected.bg);
        expect(tokens.text).toBe(expected.text);
        expect(tokens.style).toContain(`--ui-bg: ${expected.bg};`);
        expect(tokens.style).toContain(`--ui-text: ${expected.text};`);

        // No-flash probe: tokens and contrast flag are present when the shell
        // first enters the DOM and on the first animation frame it is sampled.
        const probe = await readProbe(page);
        expect(probe.mutation, "first shell DOM insertion was not observed").not.toBeNull();
        expect(probe.frame, "first shell animation frame was not observed").not.toBeNull();
        const expectedContrast = scheme === "contrast" ? "true" : null;
        for (const sample of [probe.mutation, probe.frame]) {
          expect(sample?.hasTokens).toBe(true);
          expect(sample?.contrast).toBe(expectedContrast);
          expect(sample?.bg).toBe(expected.bg);
          expect(sample?.text).toBe(expected.text);
          expect(sample?.tokens).toContain(`--ui-bg: ${expected.bg};`);
        }

        // Persisted per UI: the row address is the current UI id, and the
        // persisted value still names the selected scheme after reload.
        expect(uiId.length).toBeGreaterThan(0);
        const afterReload = await readUIState(server, "theme", "active", "ui");
        expect(activeScheme(afterReload?.value)).toBe(scheme);
      } finally {
        await restoreTheme(server, original);
      }
    });
  }
});
