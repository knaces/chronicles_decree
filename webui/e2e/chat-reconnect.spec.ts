// ui-cutover.md 7.3 row 8 -- reconnect.
// Pass criterion: banner, resume from last event id, draft intact.
import { expect, test } from "./fixtures";
import {
  createScratchChat,
  deleteScratchChat,
  fillComposer,
  getSync,
  openChat,
  seedTurns,
  waitForTurns,
  type TurnRow,
} from "./lib/chat-flows";
import { apiJson } from "./lib/harness";

test.describe.configure({ mode: "serial" });

test.describe("chat sync reconnect", () => {
  test("shows the reconnecting banner, keeps the draft, and resumes from the last event id", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E reconnect");
    let blockSync = true;
    const routePattern = `**/chats/${chatId}/sync/events*`;
    await page.route(routePattern, async (route) => {
      if (blockSync) {
        await route.abort();
        return;
      }
      await route.continue();
    });
    try {
      const rows = await seedTurns(server, chatId, [
        { role: "user", text: "Reconnect prompt", member: 0 },
        { role: "assistant", text: "Reconnect reply" },
      ]);
      const assistant = rows[1] as TurnRow;
      // Advance the chat stream once before mount so the snapshot cursor is > 0.
      await apiJson(server, "PATCH", `/chats/${chatId}/turns/${assistant.id}`, {
        text: "edited before reconnect",
      });
      const before = await getSync(server, chatId);
      expect(before.seq).toBeGreaterThan(0);
      const resumeEpoch = before.epoch;
      const resumeSeq = before.seq;

      await openChat(page, server, chatId);
      const card = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${assistant.id}"]`,
      );
      await expect(card).toContainText("edited before reconnect");

      // The initial sync SSE is aborted at the network layer, so the reconnect
      // banner appears while the stream is down.
      const banner = page.locator('[data-ui-surface="chat-sync-banner"]');
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(banner).toContainText("Reconnecting");
      await expect(banner).toContainText("Lost the chat stream. Reconnecting...");

      // Draft typed while disconnected stays intact.
      await fillComposer(page, "draft survives reconnect");
      const input = page.locator('[data-ui-surface="composer"] [data-composer-input]');
      await expect(input).toHaveValue("draft survives reconnect");
      await expect(card).toContainText("edited before reconnect");

      // Make a server-side change while the client is disconnected.
      await apiJson(server, "PATCH", `/chats/${chatId}/turns/${assistant.id}`, {
        text: "edited while offline",
      });
      const offline = await getSync(server, chatId);
      expect(offline.seq).toBeGreaterThan(resumeSeq);
      await expect(card).toContainText("edited before reconnect");
      await expect(card).not.toContainText("edited while offline");

      // Restore the network: the reconnect request carries the last event
      // cursor/epoch, the server replays the missed history_patch, and the
      // banner clears.
      const resumedRequest = page.waitForRequest(
        (request) => {
          if (!request.url().includes(`/chats/${chatId}/sync/events`)) return false;
          const url = new URL(request.url());
          return (
            url.searchParams.get("after") === String(resumeSeq) &&
            url.searchParams.get("epoch") === String(resumeEpoch)
          );
        },
        { timeout: 15_000 },
      );
      blockSync = false;
      const request = await resumedRequest;
      const requestUrl = new URL(request.url());
      expect(requestUrl.searchParams.get("after")).toBe(String(resumeSeq));
      expect(requestUrl.searchParams.get("epoch")).toBe(String(resumeEpoch));

      await expect(banner).toHaveCount(0, { timeout: 15_000 });
      await expect(card).toContainText("edited while offline", { timeout: 15_000 });
      await expect(card).not.toContainText("edited before reconnect");
      await expect(input).toHaveValue("draft survives reconnect");

      const rowsAfter = await waitForTurns(
        server,
        chatId,
        (list) =>
          list.some(
            (row) => row.id === assistant.id && row.text === "edited while offline",
          ),
      );
      expect(rowsAfter).toHaveLength(2);
    } finally {
      await page.unroute(routePattern).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });
});
