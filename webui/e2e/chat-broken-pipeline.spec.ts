// ui-cutover.md 7.3 row 7 -- broken pipeline.
// Pass criterion: "No reply yet" state label + canonical "This chat ends with
// your message" copy + explicit Generate reply.
// The broken-feed state is the `states` fixture chat "Broken" (chat 2): its
// last committed row is a user boundary with no reply.
import { expect, test } from "./fixtures";
import type { FixtureMeta } from "./fixtures";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  listTurns,
  patchConnectionConfig,
  seedTurns,
  trackRequests,
  withChatPath,
} from "./lib/chat-flows";
import { gotoChat, skipUnlessFixture } from "./lib/harness";

test.describe.configure({ mode: "serial" });

function brokenChatId(fixtureMeta: FixtureMeta): string {
  const chat = fixtureMeta.chats.find((entry) => entry.role === "broken");
  if (!chat) throw new Error("e2e broken pipeline: fixture meta has no broken chat");
  return chat.id;
}

test.describe("broken pipeline (states fixture)", () => {
  test.beforeEach(() => {
    skipUnlessFixture("states");
  });

  test("a boundary-only chat never auto-generates on mount", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = brokenChatId(fixtureMeta);
    const requests = trackRequests(page);
    try {
      await gotoChat(page, server, chatId);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(1);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toContainText(
        "Broken pipeline prompt without reply.",
      );
      await expect(page.locator('[data-ui-surface="chat-message"]')).toHaveCount(0);
      await expect(page.locator('[data-ui-surface="job-card"]')).toHaveCount(0);
      await page.waitForTimeout(400);
      expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
      expect(requests.count(`/chats/${chatId}/jobs`, "POST")).toBe(0);
      const rows = await listTurns(server, chatId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.role).toBe("user");
    } finally {
      requests.dispose();
    }
  });

  test("the broken pipeline renders the empty tail and explicit Generate reply", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const requests = trackRequests(page);
    let chatId = 0;
    try {
      chatId = await createScratchChat(server, fixtureMeta, "E2E broken pipeline");
      await seedTurns(server, chatId, [
        { role: "user", text: "Broken pipeline prompt without reply." },
      ]);
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=2&delay=10"),
      );
      await gotoChat(page, server, String(chatId));
      const emptyTail = page.locator('[data-ui-surface="chat-empty-tail"]');
      await expect(emptyTail).toBeVisible();
      await expect(emptyTail).toContainText("This chat ends with your message");
      await expect(emptyTail).toContainText(
        "No response has been generated for this turn.",
      );
      const generate = page.locator('[data-ui-action="generate-reply"]');
      await expect(generate).toBeVisible();
      await expect(generate).toBeEnabled();
      await expect(generate).toContainText("Generate reply");
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
      await generate.click();
      await expect
        .poll(() => requests.count(`/chats/${chatId}/regenerate`, "POST"))
        .toBe(1);
    } finally {
      requests.dispose();
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      if (chatId > 0) await deleteScratchChat(server, chatId);
    }
  });

  test("uses the design-spec broken-pipeline title", async ({ page, server, fixtureMeta }) => {
    await gotoChat(page, server, brokenChatId(fixtureMeta));
    const emptyTail = page.locator('[data-ui-surface="chat-empty-tail"]');
    await expect(emptyTail).toBeVisible();
    await expect(emptyTail).toContainText("No reply yet");
  });
});
