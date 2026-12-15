// ui-cutover.md 7.3 row 4 -- edit boundary.
// Pass criterion: inline edit commits; scroll anchor preserved.
// The landed edit affordance is the shared Edit dialog (data-ui-dialog-input /
// data-ui-dialog-save); the boundary row updates in place.
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import {
  chooseMenuItem,
  createScratchChat,
  deleteScratchChat,
  dialog,
  listTurns,
  openChat,
  openMessageMenu,
  seedTurns,
  trackRequests,
  type TurnRow,
} from "./lib/chat-flows";

test.describe.configure({ mode: "serial" });

interface VisibleRow {
  id: number;
  role: string;
  relTop: number;
  relBottom: number;
  fullyVisible: boolean;
}

async function visibleRows(page: Page): Promise<VisibleRow[]> {
  return page.locator("#chat-stream").evaluate((element) => {
    const viewport = element.getBoundingClientRect();
    const rows: Array<{
      id: number;
      role: string;
      relTop: number;
      relBottom: number;
      fullyVisible: boolean;
    }> = [];
    for (const node of Array.from(element.querySelectorAll<HTMLElement>("[data-stream-row]"))) {
      const rect = node.getBoundingClientRect();
      const id = Number(node.getAttribute("data-stream-row"));
      if (!Number.isFinite(id)) continue;
      const role = node.getAttribute("data-role") ?? "";
      rows.push({
        id,
        role,
        relTop: rect.top - viewport.top,
        relBottom: rect.bottom - viewport.top,
        fullyVisible: rect.top >= viewport.top && rect.bottom <= viewport.bottom,
      });
    }
    return rows;
  });
}

async function editBoundaryText(
  page: Page,
  boundaryRowId: number,
  nextText: string,
  chatId: number,
  requests: ReturnType<typeof trackRequests>,
): Promise<void> {
  const boundary = page.locator(
    `[data-ui-surface="chat-boundary"][data-stream-row="${boundaryRowId}"]`,
  );
  await expect(boundary).toBeVisible();
  await openMessageMenu(boundary);
  await chooseMenuItem(page, "Edit");
  const box = dialog(page);
  await expect(box).toBeVisible();
  await expect(box).toContainText("Edit message");
  const input = page.locator("[data-ui-dialog-input]");
  await expect(input).not.toHaveValue("");
  await input.fill(nextText);
  await page.locator("[data-ui-dialog-save]").click();
  await expect(box).toHaveCount(0);
  await expect
    .poll(() => requests.count(`/chats/${chatId}/turns/${boundaryRowId}`, "PATCH"))
    .toBe(1);
  await expect(boundary).toContainText(nextText);
}

test.describe("edit boundary", () => {
  test("editing a sealed boundary commits in place", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E edit boundary");
    const requests = trackRequests(page);
    try {
      const seeded = await seedTurns(server, chatId, [
        { role: "user", text: "First boundary prompt", member: 0 },
        { role: "assistant", text: "First boundary reply" },
        { role: "user", text: "Second boundary prompt", member: 0 },
        { role: "assistant", text: "Second boundary reply" },
      ]);
      const firstUser = seeded[0] as TurnRow;
      await openChat(page, server, chatId);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(2);
      const nextText = "Edited boundary prompt";
      await editBoundaryText(page, firstUser.id, nextText, chatId, requests);

      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(0);
      const boundary = page.locator(
        `[data-ui-surface="chat-boundary"][data-stream-row="${firstUser.id}"]`,
      );
      await expect(boundary).toContainText(nextText);
      await expect(boundary).not.toContainText("First boundary prompt");
      await expect(boundary).toContainText(`#${firstUser.id}`);
      const rowsAfter = await listTurns(server, chatId);
      const updated = rowsAfter.find((row) => row.id === firstUser.id) as TurnRow;
      expect(updated).toBeTruthy();
      expect(updated.role).toBe("user");
      expect(updated.text).toBe(nextText);
      expect(updated.position).toBe(firstUser.position);
      expect(rowsAfter).toHaveLength(seeded.length);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(2);
      await expect(
        page.locator(`[data-stream-turn="turn:${firstUser.id}"]`),
      ).toContainText("Turn 0");
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });

  test("the stream scroll anchor is preserved across an edit", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E edit anchor");
    const requests = trackRequests(page);
    try {
      const turns: Array<{ role: "user" | "assistant"; text: string; member?: number }> = [];
      for (let index = 0; index < 6; index += 1) {
        turns.push({ role: "user", text: `Boundary prompt ${index}`, member: 0 });
        turns.push({ role: "assistant", text: `Boundary reply ${index}` });
      }
      const seeded = await seedTurns(server, chatId, turns);
      await openChat(page, server, chatId);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(6);

      const stream = page.locator("#chat-stream");
      const metrics = await stream.evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        overflowY: getComputedStyle(element).overflowY,
      }));
      expect(metrics.overflowY).toBe("auto");
      expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 40);
      await stream.evaluate((element) => {
        const max = element.scrollHeight - element.clientHeight;
        element.scrollTop = Math.floor(max / 2);
      });
      await expect
        .poll(async () => stream.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(20);
      await page.waitForTimeout(150);

      const beforeRows = await visibleRows(page);
      const visibleBoundaries = beforeRows.filter(
        (row) => row.role === "boundary" && row.fullyVisible,
      );
      expect(visibleBoundaries.length).toBeGreaterThan(0);
      const anchorBefore = beforeRows.find((row) => row.fullyVisible);
      expect(anchorBefore).toBeTruthy();
      const editTarget =
        visibleBoundaries.find((row) => row.relTop > anchorBefore!.relTop + 4) ??
        visibleBoundaries[0];
      const originalRow = seeded.find((row) => row.id === editTarget.id) as TurnRow;
      expect(originalRow.role).toBe("user");
      const scrollBefore = await stream.evaluate((element) => element.scrollTop);

      await editBoundaryText(page, editTarget.id, "Edited boundary prompt", chatId, requests);
      await page.waitForTimeout(150);
      const scrollAfter = await stream.evaluate((element) => element.scrollTop);
      expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(2);
      const afterRows = await visibleRows(page);
      const anchorAfter = afterRows.find((row) => row.id === anchorBefore!.id);
      expect(anchorAfter).toBeTruthy();
      expect(anchorAfter!.fullyVisible).toBe(true);
      expect(Math.abs(anchorAfter!.relTop - anchorBefore!.relTop)).toBeLessThanOrEqual(2);
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });
});
