// ui-cutover.md 7.3 row 13 -- window move/resize/persist.
// Pass criterion: geometry survives reload; clamped on shrink.
//
// Mounting: the history surface has no production shell opener, so the shared
// `windows/registry` row seeds it as an in-app window. Geometry lives in the
// ui-state row `windows/<rowKey>` at scope `chat:<id>` (window-manager
// createGeometryPort), addressed from the instance key `history@chat:1` as
// row key `history` at scope `chat:1` (see readers.ts `geometryRowFor`).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { gotoChat, skipUnlessFixture } from "./lib/harness";
import { expectWindowReady, geometryRowFor, historyKey, seedWindows } from "./lib/readers";
import { snapshotRows, windowBox } from "./lib/app-flows";
import type { WindowGeometry } from "./lib/app-flows";
import { uiIdFromBase } from "./fixtures/config";

const DEFAULT_VIEWPORT = { width: 1280, height: 720 } as const;

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

function near(actual: number, expected: number, tolerance = 4): boolean {
  return Math.abs(actual - expected) <= tolerance;
}

function geometryUrl(server: E2EServer, key: string): string {
  const uiId = uiIdFromBase(server.uiBase);
  const row = geometryRowFor(key);
  return (
    `${server.url}/ui-state/${encodeURIComponent(uiId)}/windows/` +
    `${encodeURIComponent(row.key)}?scope=${encodeURIComponent(row.scope)}`
  );
}

/** Best-effort cleanup of the geometry row. */
async function deleteGeometryQuiet(server: E2EServer, key: string): Promise<void> {
  try {
    await fetch(geometryUrl(server, key), { method: "DELETE" });
  } catch {
    // cleanup must not mask a test failure
  }
}

async function mountHistoryWindow(
  page: Page,
  server: E2EServer,
  chatId: string,
): Promise<{ key: string; restore: () => Promise<void> }> {
  const key = historyKey(chatId);
  const restoreRegistry = await seedWindows(server, { [key]: "window" });
  const restoreRows = await snapshotRows(server, [["windows", "popouts"]]);
  const restore = async (): Promise<void> => {
    await deleteGeometryQuiet(server, key);
    await restoreRows();
    await restoreRegistry();
  };
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    return { key, restore };
  } catch (error) {
    await restore();
    throw error;
  }
}

test("dragging and resizing persist windows/<key> geometry and reload restores it", async ({
  page,
  server,
  chatId,
}) => {
  const { key, restore } = await mountHistoryWindow(page, server, chatId);
  try {
    const before = await windowBox(page, key);
    expect(before.width).toBeGreaterThan(0);
    expect(before.height).toBeGreaterThan(0);

    // Move: mouse drag on the title bar area (blank header region right of the
    // controls and title).
    const startX = before.x + before.width - 40;
    const startY = before.y + 20;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 100, startY + 40, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(async () => {
        const box = await windowBox(page, key);
        return near(box.x - before.x, 100, 6) && near(box.y - before.y, 40, 8);
      })
      .toBe(true);
    const moved = await windowBox(page, key);

    // Resize: mouse drag on the library's bottom-right resize handle (wider,
    // shorter).
    const handle = page.locator(
      `[data-ui-surface="window:${key}"] [data-resize-handle="bottomRight"]`,
    );
    await expect(handle).toHaveCount(1);
    const handleBox = await handle.boundingBox();
    expect(handleBox, "bottom-right resize handle has a box").not.toBeNull();
    const hx = handleBox!.x + handleBox!.width / 2;
    const hy = handleBox!.y + handleBox!.height / 2;
    await page.mouse.move(hx, hy);
    await page.mouse.down();
    await page.mouse.move(hx + 80, hy - 40, { steps: 10 });
    await page.mouse.up();
    await expect
      .poll(async () => {
        const box = await windowBox(page, key);
        return near(box.width - moved.width, 80, 8) && near(box.height - moved.height, -40, 8);
      })
      .toBe(true);
    const resized = await windowBox(page, key);

    // The geometry row must exist and already carry the resized rectangle (the
    // row write is debounced, so a 200 from the earlier move write is not
    // enough). Poll until the persisted values match, then assert them.
    await expect
      .poll(
        async () => {
          const response = await fetch(geometryUrl(server, key));
          if (response.status !== 200) return false;
          const body = (await response.json()) as { value?: WindowGeometry };
          const value = body.value;
          return (
            value !== undefined &&
            near(value.x, resized.x) &&
            near(value.y, resized.y) &&
            near(value.width, resized.width) &&
            near(value.height, resized.height)
          );
        },
        { timeout: 5000 },
      )
      .toBe(true);
    const response = await fetch(geometryUrl(server, key));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { value?: WindowGeometry };
    const persisted = body.value;
    expect(persisted).toBeDefined();
    expect(near(persisted!.x, resized.x)).toBe(true);
    expect(near(persisted!.y, resized.y)).toBe(true);
    expect(near(persisted!.width, resized.width)).toBe(true);
    expect(near(persisted!.height, resized.height)).toBe(true);

    // Reload: the window reopens at the persisted rectangle.
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    await expect
      .poll(async () => {
        const box = await windowBox(page, key);
        return (
          near(box.x, persisted!.x, 2) &&
          near(box.y, persisted!.y, 2) &&
          near(box.width, persisted!.width, 2) &&
          near(box.height, persisted!.height, 2)
        );
      })
      .toBe(true);
  } finally {
    await restore();
  }
});

test("shrinking the viewport clamps the open window inside the viewport", async ({
  page,
  server,
  chatId,
}) => {
  const { key, restore } = await mountHistoryWindow(page, server, chatId);
  try {
    const before = await windowBox(page, key);
    await page.setViewportSize({ width: 480, height: 420 });
    await expect
      .poll(async () => {
        const box = await windowBox(page, key);
        return (
          box.height < before.height &&
          box.x >= -1 &&
          box.y >= -1 &&
          box.x + box.width <= 480 + 1 &&
          box.y + box.height <= 420 + 1 &&
          box.width <= 0.92 * 480 + 1 &&
          box.height <= 0.88 * 420 + 1
        );
      })
      .toBe(true);
    const clamped = await windowBox(page, key);
    expect(clamped.width).toBeGreaterThanOrEqual(320);
    expect(clamped.height).toBeGreaterThanOrEqual(240);
  } finally {
    await page.setViewportSize(DEFAULT_VIEWPORT);
    await restore();
  }
});
