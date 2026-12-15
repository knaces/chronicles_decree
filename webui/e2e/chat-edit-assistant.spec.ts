// ui-cutover.md 7.3 row 5 -- edit assistant.
// Pass criterion: edit badge; no tail duplication.
import { expect, test } from "./fixtures";
import type { E2EServer, FixtureMeta } from "./fixtures";
import {
  createScratchChat,
  deleteScratchChat,
  editViaCardMenu,
  listTurns,
  openChat,
  seedTurns,
  trackRequests,
  type TurnRow,
} from "./lib/chat-flows";

test.describe.configure({ mode: "serial" });

async function seedTwoTurns(server: E2EServer, fixtureMeta: FixtureMeta, name: string) {
  const chatId = await createScratchChat(server, fixtureMeta, name);
  const rows = await seedTurns(server, chatId, [
    { role: "user", text: "First prompt", member: 0 },
    { role: "assistant", text: "First reply" },
    { role: "user", text: "Second prompt", member: 0 },
    { role: "assistant", text: "Second reply" },
  ]);
  return { chatId, rows, assistant: rows[1] as TurnRow };
}

test.describe("edit assistant", () => {
  test("editing an assistant row commits in place without duplicating the tail", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const { chatId, rows, assistant } = await seedTwoTurns(
      server,
      fixtureMeta,
      "E2E edit assistant",
    );
    const requests = trackRequests(page);
    try {
      await openChat(page, server, chatId);
      const card = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${assistant.id}"]`,
      );
      await expect(card).toBeVisible();
      const beforeIds = await page
        .locator('[data-ui-surface="chat-message"]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-stream-row") ?? ""),
        );
      expect(beforeIds).toHaveLength(2);
      await expect(page.locator('[data-ui-surface="chat-tail"]')).toHaveCount(2);

      await editViaCardMenu(page, card, "Edited assistant reply");
      await expect
        .poll(() => requests.count(`/chats/${chatId}/turns/${assistant.id}`, "PATCH"))
        .toBe(1);
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(0);

      await expect(card).toContainText("Edited assistant reply");
      await expect(card.locator("[data-ui-prose]")).toContainText("Edited assistant reply");
      await expect(card.locator("[data-ui-prose]")).not.toContainText("First reply");

      // In-place: same row id, same position, same ordinal, same tail group.
      const after = await listTurns(server, chatId);
      const updated = after.find((row) => row.id === assistant.id) as TurnRow;
      expect(updated).toBeTruthy();
      expect(updated.text).toBe("Edited assistant reply");
      expect(updated.position).toBe(assistant.position);
      expect(after).toHaveLength(rows.length);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(2);

      // No tail duplication: one card per row, one tail group per turn, no
      // duplicate row ids, and the edited text appears once.
      const afterIds = await page
        .locator('[data-ui-surface="chat-message"]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-stream-row") ?? ""),
        );
      expect(afterIds).toEqual(beforeIds);
      expect(new Set(afterIds).size).toBe(afterIds.length);
      await expect(
        page.locator(`[data-stream-row="${assistant.id}"]`),
      ).toHaveCount(1);
      await expect(page.locator('[data-ui-surface="chat-tail"]')).toHaveCount(2);
      const turnContaining = page.locator(
        `[data-stream-turn="turn:${rows[0]!.id}"]`,
      );
      await expect(
        turnContaining.locator('[data-ui-surface="chat-tail"]'),
      ).toHaveCount(1);
      await expect(
        turnContaining.locator('[data-ui-surface="chat-message"]'),
      ).toHaveCount(1);
      await expect(turnContaining).toContainText("Edited assistant reply");
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });

  test("an edited assistant message shows the Edited badge", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const { chatId, assistant } = await seedTwoTurns(
      server,
      fixtureMeta,
      "E2E edit assistant badge",
    );
    try {
      await openChat(page, server, chatId);
      const card = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${assistant.id}"]`,
      );
      await expect(card).toBeVisible();
      await editViaCardMenu(page, card, "Edited assistant reply");
      await expect(card).toContainText("Edited assistant reply");
      await expect(card.getByText("Edited", { exact: true })).toHaveCount(1);
    } finally {
      await deleteScratchChat(server, chatId);
    }
  });
});
