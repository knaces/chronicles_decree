// ui-cutover.md 7.3 row 3 -- swipe variants.
// Pass criterion: `swipe-keeps-row-id`: same row id and position; `n/m`
// updates; variant menu below 520 container.
//
// Reachability: the production server has no route or generation path that
// mints a second candidate for a reply slot (see server/src/chat/
// s3_seed_internal_test.go: "S3 production mints no second candidate on a new
// row"). The reachable production variant affordance is the greeting carousel
// when a scenario ships more than one first message; only the `states` fixture
// carries such a scenario. The base-reachable tests below pin the absence and
// keep the reply-slot contract as an expected-fail gap.
import { expect, test } from "./fixtures";
import type { Page, Locator } from "@playwright/test";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  getSync,
  listTurns,
  openChat,
  patchConnectionConfig,
  seedTurns,
  slotOf,
  trackRequests,
  withChatPath,
  type TurnRow,
} from "./lib/chat-flows";
import { apiJson, gotoChat, skipUnlessFixture } from "./lib/harness";

test.describe.configure({ mode: "serial" });

test.describe("swipe variants (base reachability)", () => {
  test("a generated reply slot has exactly one candidate and no variant control", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const chatId = await createScratchChat(server, fixtureMeta, "E2E variants single");
    try {
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=2&delay=10"),
      );
      const rows = await seedTurns(server, chatId, [
        { role: "user", text: "Variant prompt", member: 0 },
        { role: "assistant", text: "Variant reply" },
      ]);
      const reply = rows.find((row) => row.role === "assistant") as TurnRow;
      await openChat(page, server, chatId);
      await expect(
        page.locator(`[data-ui-surface="chat-message"][data-stream-row="${reply.id}"]`),
      ).toBeVisible();
      const sync = await getSync(server, chatId);
      const main = slotOf(sync, "main");
      expect(main).toBeTruthy();
      expect(main!.candidates).toHaveLength(1);
      await expect(page.locator("[data-variant-control]")).toHaveCount(0);
      await expect(page.locator("[data-variant-count]")).toHaveCount(0);
      await expect(page.locator('[aria-label^="Variants ("]')).toHaveCount(0);
    } finally {
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });

  test("reply-slot swipe keeps row id and position and updates n/m [contract: unreachable]", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    // DEFECT/GAP: no production path mints >1 swipe candidate for a reply slot;
    // the contract assertion is kept and marked expected-fail.
    test.fail(
      true,
      "REACHABILITY GAP: production mints no second reply candidate; only greeting variants are reachable",
    );
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const chatId = await createScratchChat(server, fixtureMeta, "E2E variants reply gap");
    try {
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=2&delay=10"),
      );
      const rows = await seedTurns(server, chatId, [
        { role: "user", text: "Variant gap prompt", member: 0 },
        { role: "assistant", text: "Variant gap reply" },
      ]);
      const reply = rows.find((row) => row.role === "assistant") as TurnRow;
      await openChat(page, server, chatId);
      const card = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${reply.id}"]`,
      );
      await expect(card).toBeVisible();
      await expect(card.locator("[data-variant-control]")).toHaveCount(1);
      await expect(card.locator("[data-variant-count]")).toHaveText("1/2");
      await clickVariantNext(page, card);
      await expect(card.locator("[data-variant-count]")).toHaveText("2/2");
      const after = await listTurns(server, chatId);
      const kept = after.find((row) => row.id === reply.id);
      expect(kept).toBeTruthy();
      expect(kept!.position).toBe(reply.position);
    } finally {
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });
});

test.describe("swipe variants (greeting carousel, states fixture)", () => {
  test.beforeEach(() => {
    skipUnlessFixture("states");
  });

  test("greeting swipe keeps the row id and position and updates n/m", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = Number(fixtureMeta.chatId);
    const requests = trackRequests(page);
    try {
      const rows = await listTurns(server, chatId);
      const greeting = rows.find((row) => row.origin === "greeting") as TurnRow;
      expect(greeting).toBeTruthy();
      expect(greeting.text).toBe("Greeting opener one.");
      await gotoChat(page, server, fixtureMeta.chatId);
      const card = page.locator(
        `[data-ui-surface="chat-greeting"][data-stream-row="${greeting.id}"]`,
      );
      await expect(card).toBeVisible();
      await expect(card.locator("[data-variant-control]")).toHaveCount(1);
      await expect(card.locator("[data-variant-count]")).toHaveText("1/2");
      await expect(card.locator("[data-ui-prose]")).toContainText("Greeting opener one.");

      await clickVariantNext(page, card);
      await expect(card.locator("[data-variant-count]")).toHaveText("2/2");
      await expect(card.locator("[data-ui-prose]")).toContainText("Greeting opener two.");
      await expect.poll(() => requests.count(`/chats/${chatId}`, "PATCH")).toBe(1);

      const after = await listTurns(server, chatId);
      const kept = after.find((row) => row.id === greeting.id);
      expect(kept).toBeTruthy();
      expect(kept!.position).toBe(greeting.position);
      expect(kept!.text).toBe("Greeting opener two.");
      expect(after.filter((row) => row.origin === "greeting")).toHaveLength(1);
      const session = await apiJson<{ greeting_index?: number }>(
        server,
        "GET",
        `/chats/${chatId}`,
      );
      expect(session.greeting_index).toBe(1);
    } finally {
      requests.dispose();
      await apiJson(server, "PATCH", `/chats/${chatId}`, { greeting_index: 0 }).catch(() => {});
    }
  });

  test("below a 520px container the variant stepper collapses into a Variants (n) menu", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    await page.setViewportSize({ width: 480, height: 800 });
    const chatId = Number(fixtureMeta.chatId);
    try {
      await gotoChat(page, server, fixtureMeta.chatId);
      const card = page.locator('[data-ui-surface="chat-greeting"]');
      await expect(card).toBeVisible();
      const control = card.locator("[data-variant-control]");
      await expect(control).toHaveCount(1);
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeLessThan(520);
      await expect(control.locator("[data-variant-count]")).toHaveText("1/2");

      const trigger = control.locator('button[aria-label^="Variants ("]');
      await expect(trigger).toBeVisible();
      await expect(card.getByRole("button", { name: "Next variant", exact: true })).toHaveCount(0);
      await trigger.click();
      const prev = page.locator('[role="menuitem"][data-ui-variant-prev]');
      const next = page.locator('[role="menuitem"][data-ui-variant-next]');
      await expect(prev).toBeVisible();
      await expect(prev).toContainText("Previous variant");
      await expect(next).toBeVisible();
      await expect(next).toContainText("Next variant");
      await next.click();
      await expect(control.locator("[data-variant-count]")).toHaveText("2/2");
      await expect(card.locator("[data-ui-prose]")).toContainText("Greeting opener two.");
    } finally {
      await apiJson(server, "PATCH", `/chats/${chatId}`, { greeting_index: 0 }).catch(() => {});
    }
  });
});

async function clickVariantNext(page: Page, root?: Locator): Promise<void> {
  const scope = root ?? page;
  const menuTrigger = scope.locator('button[aria-label^="Variants ("]');
  if ((await menuTrigger.count()) > 0) {
    await menuTrigger.first().click();
    const item = page.locator('[role="menuitem"][data-ui-variant-next]');
    await expect(item).toBeVisible();
    await item.click();
    return;
  }
  const inline = scope.getByRole("button", { name: "Next variant", exact: true });
  await expect(inline).toBeVisible();
  await inline.click();
}
