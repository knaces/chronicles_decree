// ui-cutover.md 7.3 row 6 -- delete boundary.
// Pass criterion: reflow + toast; no silent regeneration.
import { expect, test } from "./fixtures";
import type { E2EServer, FixtureMeta } from "./fixtures";
import {
  chooseMenuItem,
  confirmDialog,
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

async function deleteBoundaryTurn(
  page: import("@playwright/test").Page,
  boundaryRowId: number,
  expectedBody: string,
): Promise<void> {
  const boundary = page.locator(
    `[data-ui-surface="chat-boundary"][data-stream-row="${boundaryRowId}"]`,
  );
  await expect(boundary).toBeVisible();
  await openMessageMenu(boundary);
  await chooseMenuItem(page, "Delete turn");
  const box = dialog(page);
  await expect(box).toBeVisible();
  await expect(box).toContainText("Delete turn");
  await expect(box).toContainText(expectedBody);
  await confirmDialog(page, "Delete");
}

async function twoTurnChat(
  server: E2EServer,
  fixtureMeta: FixtureMeta,
  name: string,
): Promise<{ chatId: number; rows: TurnRow[] }> {
  const chatId = await createScratchChat(server, fixtureMeta, name);
  const rows = await seedTurns(server, chatId, [
    { role: "user", text: "Kept turn prompt", member: 0 },
    { role: "assistant", text: "Kept turn reply" },
    { role: "user", text: "Deleted turn prompt", member: 0 },
    { role: "assistant", text: "Deleted turn reply" },
  ]);
  return { chatId, rows };
}

test.describe("delete boundary", () => {
  test("deleting a boundary turn reflows the list and never silently regenerates", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const { chatId, rows } = await twoTurnChat(server, fixtureMeta, "E2E delete boundary");
    const requests = trackRequests(page);
    try {
      const firstUser = rows[0] as TurnRow;
      const secondUser = rows[2] as TurnRow;
      const secondReply = rows[3] as TurnRow;
      await openChat(page, server, chatId);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(2);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(2);
      await expect(page.locator('[data-ui-surface="chat-message"]')).toHaveCount(2);

      await deleteBoundaryTurn(page, secondUser.id, "Delete this turn? Removes the message and its 1 replies.");
      await expect
        .poll(() => requests.count(`/chats/${chatId}/turns/${secondUser.id}`, "DELETE"))
        .toBe(1);

      // The deleted turn's rows leave the list; the earlier turn reflows up.
      const after = await listTurns(server, chatId);
      expect(after.map((row) => row.id)).toEqual([firstUser.id, rows[1]!.id]);
      await expect(
        page.locator(`[data-ui-surface="chat-boundary"][data-stream-row="${secondUser.id}"]`),
      ).toHaveCount(0);
      await expect(
        page.locator(`[data-stream-row="${secondReply.id}"]`),
      ).toHaveCount(0);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(1);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(1);
      await expect(page.locator('[data-ui-surface="chat-message"]')).toHaveCount(1);
      const keptTurn = page.locator(`[data-stream-turn="turn:${firstUser.id}"]`);
      await expect(keptTurn).toContainText("Turn 0");
      await expect(keptTurn).toContainText("Kept turn prompt");
      await expect(keptTurn).toContainText("Kept turn reply");

      // No silent regeneration or reply: only the one DELETE went out.
      expect(requests.count(`/chats/${chatId}/turns/${secondUser.id}`, "DELETE")).toBe(1);
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/party/generate`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/continue`, "POST")).toBe(0);
      await expect(page.locator("[data-stream-live=\"true\"]")).toHaveCount(0);
      await expect(
        page.locator('[data-ui-action="generate-reply"]'),
      ).toHaveCount(0);
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });

  test("deleting the last boundary over a reply-less turn exposes the broken tail", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E delete to broken");
    const requests = trackRequests(page);
    try {
      const seeded = await seedTurns(server, chatId, [
        { role: "user", text: "Earlier prompt with no reply", member: 0 },
        { role: "user", text: "Last prompt", member: 0 },
        { role: "assistant", text: "Last reply" },
      ]);
      const earlierUser = seeded[0] as TurnRow;
      const lastUser = seeded[1] as TurnRow;
      await openChat(page, server, chatId);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(2);
      await deleteBoundaryTurn(
        page,
        lastUser.id,
        "Delete this turn? Removes the message and its 1 replies.",
      );
      await expect
        .poll(() => requests.count(`/chats/${chatId}/turns/${lastUser.id}`, "DELETE"))
        .toBe(1);
      const after = await listTurns(server, chatId);
      expect(after.map((row) => row.id)).toEqual([earlierUser.id]);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(1);
      await expect(
        page.locator('[data-ui-surface="chat-boundary"]'),
      ).toContainText("Earlier prompt with no reply");
      // The remaining boundary-only turn is the broken pipeline state: the app
      // never silently generates; it offers the explicit Generate reply.
      await expect(
        page.locator('[data-ui-surface="chat-empty-tail"]'),
      ).toBeVisible();
      await expect(
        page.locator('[data-ui-action="generate-reply"]'),
      ).toBeVisible();
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(0);
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });

  test("deleting a boundary shows a toast notification", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E delete toast");
    const requests = trackRequests(page);
    try {
      const seeded = await seedTurns(server, chatId, [
        { role: "user", text: "Toast prompt", member: 0 },
        { role: "assistant", text: "Toast reply" },
      ]);
      const boundaryRow = seeded[0] as TurnRow;
      await openChat(page, server, chatId);
      await deleteBoundaryTurn(
        page,
        boundaryRow.id,
        "Delete this turn? Removes the message and its 1 replies.",
      );
      await expect
        .poll(() => requests.count(`/chats/${chatId}/turns/${boundaryRow.id}`, "DELETE"))
        .toBe(1);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(0);
      const toast = page
        .locator('[role="alert"], [role="status"]')
        .filter({ hasText: /delet|remov/i });
      await expect(toast.first()).toBeVisible();
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });
});
