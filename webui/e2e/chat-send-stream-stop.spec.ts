// ui-cutover.md 7.3 row 1 -- send -> stream -> stop.
// Pass criterion: boundary card appears once; tail streams; Stop leaves the
// completed prefix with no stopped/partial label; no user row in tail.
// D-169 M-18: a stop is complete, never partial; no stopped badge is written.
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  listTurns,
  openChat,
  patchConnectionConfig,
  sendComposer,
  stopComposer,
  trackRequests,
  withChatPath,
} from "./lib/chat-flows";

test.describe.configure({ mode: "serial" });

function boundaryLocator(page: Page) {
  return page.locator('[data-ui-surface="chat-boundary"]');
}

async function startSlowReply(
  page: Page,
  server: Parameters<typeof createScratchChat>[0],
  chatId: number,
): Promise<void> {
  await openChat(page, server, chatId);
  await sendComposer(page, "Stop flow prompt");
  const boundary = boundaryLocator(page);
  await expect(boundary).toHaveCount(1);
  await expect(boundary).toContainText("Stop flow prompt");
  const liveCard = page.locator(
    '[data-ui-surface="live-tail"] [data-stream-live="true"]',
  );
  await expect(liveCard).toContainText("chunk-3");
  await expect(page.locator("[data-stream-caret]")).toHaveCount(1);
}

async function assertCompletedPrefix(
  page: Page,
  server: Parameters<typeof createScratchChat>[0],
  chatId: number,
  userRowId: number,
  replyId: number,
): Promise<void> {
  // Generation stops: the live wrapper, live card and caret are gone.
  await expect(page.locator('[data-ui-surface="live-tail"]')).toHaveCount(0);
  await expect(page.locator('[data-stream-live="true"]')).toHaveCount(0);
  await expect(page.locator("[data-stream-caret]")).toHaveCount(0);

  // The committed prefix is an ordinary message card with its row id.
  const rows = await listTurns(server, chatId);
  const userRow = rows.find((row) => row.id === userRowId);
  const replyRow = rows.find((row) => row.id === replyId);
  expect(userRow).toBeTruthy();
  expect(replyRow).toBeTruthy();
  expect(replyRow!.text.startsWith("chunk-1 ")).toBe(true);
  expect(replyRow!.text).not.toContain("chunk-80");
  const chunkMatches = [...replyRow!.text.matchAll(/chunk-(\d+)/g)].map((match) =>
    Number(match[1]),
  );
  expect(chunkMatches.length).toBeGreaterThanOrEqual(3);
  expect(Math.max(...chunkMatches)).toBeLessThan(80);
  expect(replyRow!.meta ?? {}).not.toHaveProperty("stopped");
  expect(replyRow!.meta ?? {}).not.toHaveProperty("partial");

  const card = page.locator(
    `[data-ui-surface="chat-message"][data-stream-row="${replyId}"]`,
  );
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-role", "message");
  await expect(card).not.toHaveAttribute("data-stream-live", "true");
  await expect(card.locator("[data-ui-prose]")).toContainText("chunk-1");
  const cardText = (await card.innerText()).trim();
  expect(cardText).not.toMatch(/\b(stopped|partial)\b/i);
  await expect(
    page.locator('[data-ui-surface="chat-turn-notice"][data-ui-state="error"]'),
  ).toHaveCount(0);
  await expect(page.locator('[data-ui-surface="chat-stream"]')).not.toHaveAttribute(
    "data-ui-state",
    "error",
  );

  // The boundary appears exactly once and no user row lives in the tail.
  const boundary = boundaryLocator(page);
  await expect(boundary).toHaveCount(1);
  await expect(boundary).toContainText("Stop flow prompt");
  await expect(
    page.locator('[data-ui-surface="chat-tail"] [data-role="boundary"]'),
  ).toHaveCount(0);
  await expect(
    page.locator(`[data-ui-surface="chat-tail"] [data-stream-row="${userRowId}"]`),
  ).toHaveCount(0);
  const tailRowIds = await page
    .locator('[data-ui-surface="chat-tail"] [data-role="message"]')
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-stream-row") ?? ""),
    );
  expect(tailRowIds).not.toContain(String(userRowId));
  expect(tailRowIds).toContain(String(replyId));

  // The composer leaves the running state; Stop is gone and Send is back.
  const composer = page.locator('[data-ui-surface="composer"]');
  const composerState = await composer.getAttribute("data-ui-state");
  expect(["running", "queued"]).not.toContain(composerState);
  await expect(composer.locator("[data-composer-send]")).toContainText("Send");
  await expect(composer.locator("[data-composer-stop]")).toHaveCount(0);
}

test.describe("send -> stream -> stop", () => {
  test("the live-tail Stop leaves the completed prefix without a stopped/partial label", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    let connectionId = 0;
    let originalConfig: Record<string, unknown> = {};
    let chatId = 0;
    const requests = trackRequests(page);
    try {
      connectionId = fixtureConnectionId(fixtureMeta);
      originalConfig = await getConnectionConfig(server, connectionId);
      chatId = await createScratchChat(server, fixtureMeta, "E2E stop flow");
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=80&delay=100"),
      );
      await startSlowReply(page, server, chatId);
      await expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(1);
      await expect(
        page.locator('[data-ui-surface="chat-tail"] [data-role="boundary"]'),
      ).toHaveCount(0);
      const boundaryRow = (await listTurns(server, chatId)).find((row) => row.role === "user");
      expect(boundaryRow).toBeTruthy();
      await expect(
        page.locator(
          `[data-ui-surface="chat-tail"] [data-stream-row="${boundaryRow!.id}"]`,
        ),
      ).toHaveCount(0);

      // Stop through the live-tail header control while streaming.
      const stopControl = page.locator("[data-stream-stop]");
      await expect(stopControl).toBeVisible();
      await expect(stopControl).toHaveAttribute("aria-label", "Stop generation");
      await stopControl.click();

      // Wait for the server to settle the prefix row and the UI to swap it in.
      const deadline = Date.now() + 10_000;
      let reply = null;
      while (Date.now() < deadline) {
        const rows = await listTurns(server, chatId);
        reply = rows.find((row) => row.role === "assistant") ?? null;
        if (reply) break;
        await page.waitForTimeout(50);
      }
      expect(reply).toBeTruthy();
      await expect(
        page.locator(`[data-ui-surface="chat-message"][data-stream-row="${reply!.id}"]`),
      ).toBeVisible();
      await assertCompletedPrefix(page, server, chatId, boundaryRow!.id, reply!.id);
    } finally {
      requests.dispose();
      if (connectionId > 0) {
        await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      }
      await deleteScratchChat(server, chatId);
    }
  });

  test("composer Stop leaves the completed prefix as an ordinary row", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    let connectionId = 0;
    let originalConfig: Record<string, unknown> = {};
    let chatId = 0;
    try {
      connectionId = fixtureConnectionId(fixtureMeta);
      originalConfig = await getConnectionConfig(server, connectionId);
      chatId = await createScratchChat(server, fixtureMeta, "E2E stop composer");
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=80&delay=100"),
      );
      await startSlowReply(page, server, chatId);
      const boundaryRow = (await listTurns(server, chatId)).find((row) => row.role === "user");
      expect(boundaryRow).toBeTruthy();
      await expect(
        page.locator('[data-ui-surface="composer"] [data-composer-send]'),
      ).toContainText("Stop");
      await stopComposer(page, server);
      const deadline = Date.now() + 10_000;
      let reply = null;
      while (Date.now() < deadline) {
        const rows = await listTurns(server, chatId);
        reply = rows.find((row) => row.role === "assistant") ?? null;
        if (reply) break;
        await page.waitForTimeout(50);
      }
      expect(reply).toBeTruthy();
      await assertCompletedPrefix(page, server, chatId, boundaryRow!.id, reply!.id);
    } finally {
      if (connectionId > 0) {
        await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      }
      await deleteScratchChat(server, chatId);
    }
  });
});
