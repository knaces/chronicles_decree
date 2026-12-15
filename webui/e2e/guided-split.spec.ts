// ui-cutover.md 7.3 row 11 -- guided split.
// Pass criterion: inputs and log both visible at 760/900/1100; stack at 759.
// Phase 2 parity (ui-cutover.md 6.5 guided row: transient window, no route or
// popout; inputs left / request log right; Finish is the only filled footer
// action and never writes the server; the session survives close/reopen via
// the host draft).
//
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { gotoReady, readUIState, skipUnlessFixture } from "./lib/harness";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const FIXTURE_NOTE = "Guided note text.";
const GUIDED_CARD = {
  kind: "universe",
  name: "Guided Universe",
  universe: {
    name: "Guided Universe",
    note: FIXTURE_NOTE,
    tags: ["guided"],
    instructions: [{ name: "Core", instructions: "Guided instruction.", default_toggle: true }],
    post_instructions: [],
    scenarios: [],
  },
};

function guidedFrame(page: Page): Locator {
  return page.locator('[data-ui-surface^="window:guided:"]');
}

async function openGuidedWindow(
  page: Page,
  server: E2EServer,
): Promise<{ launch: Locator; frame: Locator; root: Locator }> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await gotoReady(page, server.uiUrl("library/universes"));
  await expect(page.locator('[data-ui-surface="library-page"]')).toHaveCount(1);
  const launch = page.locator("[data-ui-guided-draft]");
  await expect(launch).toBeVisible({ timeout: 15_000 });
  await expect(launch).toBeEnabled({ timeout: 15_000 });
  await launch.click();
  const frame = guidedFrame(page);
  await expect(frame).toHaveCount(1, { timeout: 10_000 });
  await expect(frame).toHaveAttribute("data-ui-ready", "surface");
  const root = page.locator('[data-ui-surface="guided-window"]');
  await expect(root).toHaveCount(1);
  return { launch, frame, root };
}

function guidedWidth(root: Locator): Promise<number> {
  return root.getAttribute("data-guided-width").then((value) => Number(value));
}

/**
 * Sizes the transient guided window so the measured body width equals
 * `target`. The window is transient (no geometry row), so the width is driven
 * through the window's own keyboard resize handle and the 92vw viewport clamp:
 * chrome (frame width - measured body width) is 60px at every width.
 */
async function resizeGuidedTo(
  page: Page,
  frame: Locator,
  root: Locator,
  target: number,
): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.waitForTimeout(150);
  const box = await frame.boundingBox();
  const bodyWidth = await guidedWidth(root);
  const chrome = Math.round((box?.width ?? 0) - bodyWidth);
  expect(chrome).toBeGreaterThan(0);
  const desiredWindow = target + chrome;

  const handle = frame.locator('[data-resize-handle="bottomRight"]');
  await expect(handle).toHaveCount(1);
  for (let step = 0; step < 40; step += 1) {
    const current = Math.round((await frame.boundingBox())?.width ?? 0);
    if (current >= desiredWindow) break;
    const remaining = desiredWindow - current;
    if (remaining < 10) break;
    await handle.focus();
    await page.keyboard.press(remaining >= 50 ? "Shift+ArrowRight" : "ArrowRight");
    await page.waitForTimeout(40);
  }

  // Shrink/clamp to the exact window width through the 92vw bounds fraction:
  // floor(0.92 * ceil(desiredWindow / 0.92)) === desiredWindow.
  const viewportWidth = Math.ceil(desiredWindow / 0.92);
  await page.setViewportSize({ width: viewportWidth, height: 1000 });
  await expect.poll(() => guidedWidth(root)).toBe(target);
  await expect
    .poll(async () => Math.round((await frame.boundingBox())?.width ?? 0))
    .toBe(desiredWindow);
}

async function paneBoxes(
  frame: Locator,
): Promise<{
  frame: { x: number; y: number; width: number; height: number };
  inputs: { x: number; y: number; width: number; height: number };
  requests: { x: number; y: number; width: number; height: number };
}> {
  const fb = await frame.boundingBox();
  const ib = await frame.locator('[data-guided-pane="inputs"]').boundingBox();
  const rb = await frame.locator('[data-guided-pane="requests"]').boundingBox();
  expect(fb, "guided frame box").not.toBeNull();
  expect(ib, "inputs pane box").not.toBeNull();
  expect(rb, "requests pane box").not.toBeNull();
  return { frame: fb!, inputs: ib!, requests: rb! };
}

function inputIn(root: Locator, selector: string): Locator {
  return root.locator(`${selector}:is(input,textarea), ${selector} :is(input,textarea)`).first();
}

async function setNativeValue(locator: Locator, value: string): Promise<void> {
  await locator.evaluate((element, next) => {
    const target = (
      element.matches("input,textarea")
        ? element
        : element.querySelector("input,textarea")
    ) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!target) throw new Error("no input or textarea in field");
    const prototype =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(target, next);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

async function chooseFirstConnection(page: Page): Promise<void> {
  const root = page.locator("[data-guided-connection]");
  await expect(root).toBeVisible();
  const combo = root.locator("input").first();
  await expect(combo).toBeVisible();
  await combo.evaluate((element) => {
    const input = element as HTMLElement;
    input.focus();
    input.click();
  });
  const option = page.getByRole("option").filter({ hasText: "e2e-mock" }).first();
  await expect(option).toBeVisible({ timeout: 5000 });
  await option.click();
}

async function domClick(locator: Locator): Promise<void> {
  await locator.evaluate((element) => {
    (element as HTMLElement).click();
  });
}

test("inputs left and request log right at 760/900/1100; stacked at 759", async ({
  page,
  server,
}) => {
  const { frame, root } = await openGuidedWindow(page, server);

  for (const [target, expectedLayout] of [
    [1100, "wide"],
    [900, "narrow"],
    [760, "narrow"],
  ] as const) {
    await resizeGuidedTo(page, frame, root, target);
    const layout = frame.locator("[data-guided-layout]");
    await expect(layout).toHaveAttribute("data-guided-layout", expectedLayout);
    await expect(frame.locator('[data-guided-pane="inputs"]')).toBeVisible();
    await expect(frame.locator('[data-guided-pane="requests"]')).toBeVisible();
    await expect(
      frame.locator('[data-guided-pane="inputs"] [data-guided-inputs]'),
    ).toHaveCount(1);
    await expect(frame.locator('[data-guided-pane="requests"] [data-guided-log]')).toHaveCount(1);

    const boxes = await paneBoxes(frame);
    // Side by side, never overlapping, inside the window frame.
    expect(boxes.inputs.x + boxes.inputs.width).toBeLessThanOrEqual(boxes.requests.x + 1);
    expect(Math.abs(boxes.inputs.y - boxes.requests.y)).toBeLessThanOrEqual(2);
    expect(boxes.inputs.height).toBeGreaterThan(50);
    expect(boxes.requests.height).toBeGreaterThan(50);
    expect(boxes.inputs.x).toBeGreaterThanOrEqual(boxes.frame.x);
    expect(boxes.requests.x + boxes.requests.width).toBeLessThanOrEqual(
      boxes.frame.x + boxes.frame.width + 1,
    );
    expect(boxes.inputs.y + boxes.inputs.height).toBeLessThanOrEqual(
      boxes.frame.y + boxes.frame.height + 1,
    );
  }

  await resizeGuidedTo(page, frame, root, 759);
  await expect(frame.locator("[data-guided-layout]")).toHaveAttribute(
    "data-guided-layout",
    "stacked",
  );
  await expect(frame.locator('[data-guided-pane="inputs"]')).toBeVisible();
  await expect(frame.locator('[data-guided-pane="requests"]')).toBeVisible();
  const stacked = await paneBoxes(frame);
  // One column: the request log follows the inputs pane with no vertical overlap.
  expect(stacked.requests.y).toBeGreaterThanOrEqual(
    stacked.inputs.y + stacked.inputs.height - 1,
  );
  expect(Math.min(stacked.inputs.x + stacked.inputs.width, stacked.requests.x + stacked.requests.width)).toBeGreaterThan(
    Math.max(stacked.inputs.x, stacked.requests.x),
  );
  expect(Math.abs(stacked.inputs.x - stacked.requests.x)).toBeLessThanOrEqual(2);
  expect(stacked.inputs.y).toBeGreaterThanOrEqual(stacked.frame.y);
  expect(stacked.requests.y + stacked.requests.height).toBeLessThanOrEqual(
    stacked.frame.y + stacked.frame.height + 1,
  );
});

test("guided is a transient window: no registry row, Close-only menu, no popout route", async ({
  page,
  server,
}) => {
  const before = await readUIState(server, "windows", "registry");
  const { frame } = await openGuidedWindow(page, server);
  // The route stays the library page and no windows/registry row is written.
  await expect(page).toHaveURL(server.uiUrl("library/universes"));
  const after = await readUIState(server, "windows", "registry");
  expect(after?.value ?? null).toEqual(before?.value ?? null);

  // A transient surface is not an editor transfer host: the window body has no
  // shell header/transfer controls and the route stays the library page.
  await expect(frame.locator("[data-ui-transfer]")).toHaveCount(0);

  // `route: false` / no popout: the direct window route is unavailable.
  await gotoReady(page, server.uiUrl("window/guided"));
  await expect(page.locator('[data-ui-surface="window-unavailable"]')).toBeVisible();
  await expect(page.locator('[data-ui-surface="window-unavailable"]')).toContainText(
    "This window is unavailable.",
  );
  await expect(page.locator('[data-ui-surface="guided-window"]')).toHaveCount(0);
});

test("Finish inserts into the host draft, never writes the server, and is the only filled action", async ({
  page,
  server,
}) => {
  const cardBodies: unknown[] = [];
  await page.route(/\/guided\/preview$/, async (route) => {
    await route.fulfill({
      json: { tokens: 12, encoding: "cl100k", context_size: 8192, output_cap: 512, sections: [] },
    });
  });
  await page.route(/\/guided\/card$/, async (route) => {
    cardBodies.push(route.request().postDataJSON());
    await route.fulfill({ json: GUIDED_CARD });
  });
  const writes: Array<{ method: string; pathname: string }> = [];
  page.on("request", (request) => {
    const method = request.method();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    writes.push({ method, pathname: new URL(request.url()).pathname });
  });

  const { frame } = await openGuidedWindow(page, server);
  await expect(frame.locator("[data-guided-inputs]")).toHaveAttribute("data-guided-inputs", "universe");
  await chooseFirstConnection(page);
  const brief = inputIn(frame, "[data-guided-brief]");
  const BRIEF = "A fog-bound glass harbor with a missing lighthouse keeper.";
  await setNativeValue(brief, BRIEF);
  await expect(brief).toHaveValue(BRIEF);
  await expect(frame.locator("[data-guided-generate]")).toBeEnabled({ timeout: 5000 });

  // Footer: four actions; only Finish is the filled primary. Mantine exposes no
  // stable data-variant hook, so compare the computed button background token
  // (filled accent vs the default-variant background) and the source contract.
  const footerActions = frame.locator("[data-guided-footer] [data-guided-action]");
  await expect(footerActions).toHaveCount(4);
  const actionStyles = await footerActions.evaluateAll((buttons) =>
    buttons.map((button) => {
      const style = getComputedStyle(button);
      return {
        action: button.getAttribute("data-guided-action"),
        bgToken: style.getPropertyValue("--button-bg").trim(),
        background: style.backgroundColor,
      };
    }),
  );
  const finishStyle = actionStyles.find((entry) => entry.action === "finish");
  expect(finishStyle).toBeDefined();
  expect(finishStyle!.bgToken).not.toBe("");
  for (const other of actionStyles.filter((entry) => entry.action !== "finish")) {
    expect(other.bgToken).not.toBe(finishStyle!.bgToken);
  }

  await domClick(frame.locator("[data-guided-generate]"));
  const card = frame.locator("[data-guided-card]").first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card.locator('[data-guided-status="done"]')).toBeVisible();
  await expect(card).toContainText("Guided Universe");
  await domClick(card.locator("[data-guided-accept]"));
  await expect(card.locator("[data-guided-accepted]")).toBeVisible();
  await expect(frame.locator('[data-guided-action="finish"]')).toBeEnabled();
  expect(cardBodies).toHaveLength(1);
  expect(cardBodies[0]).toMatchObject({ kind: "universe", input: BRIEF });

  const writesBeforeFinish = writes.length;
  await domClick(frame.locator('[data-guided-action="finish"]'));
  await expect(guidedFrame(page)).toHaveCount(0, { timeout: 10_000 });

  // The base host universe already has a scenario, so the shell-replacement
  // confirm applies the host draft edit (still no server write).
  const replace = page.getByRole("button", { name: "Replace", exact: true });
  await expect(replace).toBeVisible({ timeout: 5000 });
  await replace.click();
  const note = inputIn(page, "[data-ui-universe-note]");
  await expect(note).toHaveValue(FIXTURE_NOTE);
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);

  // Finish inserted into the host draft and added no write of any kind.
  expect(writes.length).toBe(writesBeforeFinish);
  expect(writes.some((entry) => entry.pathname.startsWith("/universes"))).toBe(false);
});

test("the guided session survives close and reopen via the host draft", async ({
  page,
  server,
}) => {
  const { launch, frame } = await openGuidedWindow(page, server);
  const BRIEF = "A brief that survives close and reopen.";
  const brief = inputIn(frame, "[data-guided-brief]");
  await setNativeValue(brief, BRIEF);
  await expect(brief).toHaveValue(BRIEF);

  // Cancel with no requests closes immediately and leaves the session in the store.
  await domClick(frame.locator('[data-guided-action="cancel"]'));
  await expect(guidedFrame(page)).toHaveCount(0, { timeout: 10_000 });

  await expect(launch).toBeEnabled();
  await launch.click();
  const reopened = guidedFrame(page);
  await expect(reopened).toHaveCount(1, { timeout: 10_000 });
  await expect(reopened).toHaveAttribute("data-ui-ready", "surface");
  await expect(inputIn(reopened, "[data-guided-brief]")).toHaveValue(BRIEF);
  await domClick(reopened.locator('[data-guided-action="cancel"]'));
  await expect(guidedFrame(page)).toHaveCount(0, { timeout: 10_000 });
});

test("the launched guided window is reachable and receives pointer interaction", async ({
  page,
  server,
}) => {
  await openGuidedWindow(page, server);
  const topSurface = await page.locator('[data-guided-pane="inputs"]').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + 24, rect.top + 24);
    return top?.closest("[data-ui-surface]")?.getAttribute("data-ui-surface") ?? null;
  });
  expect(topSurface).toBe("guided-window");
});
