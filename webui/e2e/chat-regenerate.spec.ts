// ui-cutover.md 7.3 row 2 -- regenerate last reply.
// Pass criterion: `regenerate-last-reply` is destructive: same reserved
// position, new id, variants reset `1/1`; `regenerate-party-block` keeps member
// positions with new ids; cascade copy names the scope; one request.
import { expect, test } from "./fixtures";
import {
  addPartyMember,
  cancelDialog,
  chooseMenuItem,
  confirmDialog,
  createScratchChat,
  deleteScratchChat,
  dialog,
  fixtureCharacterId,
  fixtureConnectionId,
  getConnectionConfig,
  openChat,
  openMessageMenu,
  openTailMenu,
  patchConnectionConfig,
  seedTurns,
  sendComposer,
  slotOf,
  trackRequests,
  waitForSync,
  waitForTurns,
  withChatPath,
  type TurnRow,
} from "./lib/chat-flows";

test.describe.configure({ mode: "serial" });

test.describe("regenerate last reply", () => {
  test("regenerate reply is destructive: same position, new id, variants reset 1/1, one request", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const chatId = await createScratchChat(server, fixtureMeta, "E2E regenerate reply");
    const requests = trackRequests(page);
    try {
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=4&delay=10"),
      );
      const seeded = await seedTurns(server, chatId, [
        { role: "user", text: "Regenerate prompt", member: 0 },
        { role: "assistant", text: "Seeded first reply" },
      ]);
      const boundaryRow = seeded.find((row) => row.role === "user") as TurnRow;
      const oldReply = seeded.find((row) => row.role === "assistant") as TurnRow;
      await openChat(page, server, chatId);
      await expect(
        page.locator(`[data-ui-surface="chat-message"][data-stream-row="${oldReply.id}"]`),
      ).toBeVisible();

      await openMessageMenu(
        page.locator(`[data-ui-surface="chat-boundary"][data-stream-row="${boundaryRow.id}"]`),
      );
      await chooseMenuItem(page, "Regenerate reply");
      const box = dialog(page);
      await expect(box).toBeVisible();
      await expect(box).toContainText("Regenerate reply");
      await expect(box).toContainText(
        "Regenerate the universe reply? Deletes 1 universe reply, 0 party replies and 0 follow-up. 1 messages, not recoverable.",
      );
      await confirmDialog(page, "Regenerate");

      await expect.poll(() => requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(1);

      const rowsAfter = await waitForTurns(server, chatId, (rows) => {
        const assistant = rows.find((row) => row.role === "assistant");
        return Boolean(assistant && assistant.id !== oldReply.id);
      });
      const keptBoundary = rowsAfter.find((row) => row.id === boundaryRow.id);
      const newReply = rowsAfter.find(
        (row) => row.role === "assistant" && row.id !== oldReply.id,
      ) as TurnRow;
      expect(keptBoundary).toBeTruthy();
      expect(keptBoundary!.position).toBe(boundaryRow.position);
      expect(keptBoundary!.text).toBe("Regenerate prompt");
      expect(rowsAfter.some((row) => row.id === oldReply.id)).toBe(false);
      expect(newReply).toBeTruthy();
      expect(newReply.id).not.toBe(oldReply.id);
      expect(newReply.position).toBe(oldReply.position);
      expect(newReply.text.startsWith("chunk-1 ")).toBe(true);

      // The regenerated slot starts at exactly one candidate (1/1).
      const snapshot = await waitForSync(
        server,
        chatId,
        (snap) => {
          const main = slotOf(snap, "main");
          return Boolean(main && main.candidates.length === 1 && main.index === 0);
        },
      );
      const main = slotOf(snapshot, "main");
      expect(main).toBeTruthy();
      expect(main!.candidates).toHaveLength(1);
      expect(main!.index).toBe(0);
      expect(main!.committed).toBe(newReply.id);

      // The old row is deleted from the stream; the boundary is untouched.
      const oldCard = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${oldReply.id}"]`,
      );
      await expect(oldCard).toHaveCount(0);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toHaveCount(1);
      await expect(page.locator('[data-ui-surface="chat-boundary"]')).toContainText(
        "Regenerate prompt",
      );

      // A fresh load of the committed view places the new reply row in the
      // same reserved slot with the new id and a 1/1 (unsteppered) variant.
      await openChat(page, server, chatId);
      const newCard = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${newReply.id}"]`,
      );
      await expect(newCard).toBeVisible();
      await expect(newCard.locator("[data-ui-prose]")).toContainText("chunk-1");
      await expect(newCard).toContainText(`#${newReply.id}`);
      await expect(page.locator("[data-variant-count]")).toHaveCount(0);
      await expect(page.locator('[data-ui-surface="chat-message"]')).toHaveCount(1);
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(1);
      expect(requests.count(`/chats/${chatId}/party/generate`, "POST")).toBe(0);
    } finally {
      requests.dispose();
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });

  test("regenerate party block keeps the primary and member positions with new ids, one request", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const chatId = await createScratchChat(server, fixtureMeta, "E2E regenerate party");
    const requests = trackRequests(page);
    try {
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=3&delay=10"),
      );
      const partyMemberId = await addPartyMember(
        server,
        chatId,
        fixtureCharacterId(fixtureMeta),
      );
      await openChat(page, server, chatId);
      await sendComposer(page, "Party block prompt");

      const seededRows = await waitForTurns(
        server,
        chatId,
        (rows) =>
          rows.some((row) => row.role === "user") &&
          rows.some((row) => row.role === "assistant" && row.member === null) &&
          rows.some((row) => row.role === "assistant" && row.member === partyMemberId),
        20_000,
      );
      const boundaryRow = seededRows.find((row) => row.role === "user") as TurnRow;
      const primaryBefore = seededRows.find(
        (row) => row.role === "assistant" && row.member === null,
      ) as TurnRow;
      const partyBefore = seededRows.find(
        (row) => row.role === "assistant" && row.member === partyMemberId,
      ) as TurnRow;
      expect(primaryBefore.origin ?? "").not.toBe("party");

      // Reload into the committed history so the menu targets the settled rows.
      await openChat(page, server, chatId);
      const primaryCard = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${primaryBefore.id}"]`,
      );
      const partyCard = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${partyBefore.id}"]`,
      );
      await expect(primaryCard).toBeVisible();
      await expect(partyCard).toBeVisible();
      await expect(primaryCard).toHaveAttribute("data-stream-stage", "primary");
      await expect(partyCard).toHaveAttribute("data-stream-stage", "party");

      await openMessageMenu(primaryCard);
      await chooseMenuItem(page, "Regenerate party block");
      const box = dialog(page);
      await expect(box).toBeVisible();
      await expect(box).toContainText("Regenerate party block");
      await expect(box).toContainText(
        "Regenerate the party block? Deletes 1 party replies and 0 follow-up. Members:",
      );
      await expect(box).not.toContainText("Members: none.");
      await confirmDialog(page, "Regenerate");

      await expect
        .poll(() => requests.count(`/chats/${chatId}/party/generate`, "POST"))
        .toBe(1);
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);

      const rowsAfter = await waitForTurns(server, chatId, (rows) => {
        const party = rows.find((row) => row.role === "assistant" && row.member === partyMemberId);
        return Boolean(party && party.id !== partyBefore.id);
      });
      const keptBoundary = rowsAfter.find((row) => row.id === boundaryRow.id) as TurnRow;
      const keptPrimary = rowsAfter.find((row) => row.id === primaryBefore.id) as TurnRow;
      expect(keptBoundary).toBeTruthy();
      expect(keptBoundary.position).toBe(boundaryRow.position);
      expect(keptPrimary).toBeTruthy();
      expect(keptPrimary.position).toBe(primaryBefore.position);
      expect(rowsAfter.some((row) => row.id === partyBefore.id)).toBe(false);
      const newParty = rowsAfter.find(
        (row) => row.role === "assistant" && row.member === partyMemberId,
      ) as TurnRow;
      expect(newParty).toBeTruthy();
      expect(newParty.id).not.toBe(partyBefore.id);
      expect(newParty.position).toBe(partyBefore.position);
      expect(newParty.origin).toBe("party");
      expect(newParty.text.startsWith("chunk-1 ")).toBe(true);

      // The kept primary renders unchanged; the replaced member row appears in
      // the same member slot with the new id after a fresh committed view.
      const turn = page.locator(`[data-stream-turn="turn:${boundaryRow.id}"]`);
      await expect(turn.locator('[data-role="message"]')).toHaveCount(2);
      await openChat(page, server, chatId);
      const keptPrimaryCard = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${primaryBefore.id}"]`,
      );
      const newPartyCard = page.locator(
        `[data-ui-surface="chat-message"][data-stream-row="${newParty.id}"]`,
      );
      await expect(keptPrimaryCard).toBeVisible();
      await expect(page.locator(`[data-stream-row="${partyBefore.id}"]`)).toHaveCount(0);
      await expect(newPartyCard).toBeVisible();
      await expect(newPartyCard).toHaveAttribute("data-stream-stage", "party");
      await expect(newPartyCard.locator("[data-ui-prose]")).toContainText("chunk-1");
      const bodyOrder = await turn
        .locator('[data-role="message"]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-stream-row") ?? ""),
        );
      expect(bodyOrder).toEqual([String(primaryBefore.id), String(newParty.id)]);
      expect(requests.count(`/chats/${chatId}/party/generate`, "POST")).toBe(1);
    } finally {
      requests.dispose();
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });

  test("the cascade confirm copy names the turn scope and message counts", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E cascade copy");
    const requests = trackRequests(page);
    try {
      const seeded = await seedTurns(server, chatId, [
        { role: "user", text: "Cascade first prompt", member: 0 },
        { role: "assistant", text: "Cascade first reply" },
        { role: "user", text: "Cascade second prompt", member: 0 },
        { role: "assistant", text: "Cascade second reply" },
      ]);
      const firstUser = seeded.find((row) => row.role === "user") as TurnRow;
      await openChat(page, server, chatId);
      await expect(page.locator("[data-stream-turn]")).toHaveCount(2);

      const firstTurn = page.locator(`[data-stream-turn="turn:${firstUser.id}"]`);
      await openTailMenu(firstTurn);
      await chooseMenuItem(page, "Regenerate from this turn");
      const box = dialog(page);
      await expect(box).toBeVisible();
      await expect(box).toContainText("Regenerate from this turn");
      await expect(box).toContainText(
        "Regenerate from Turn 0? Deletes 3 messages across 1 turns, including everything after Turn 0. Not recoverable.",
      );
      await cancelDialog(page);
      expect(requests.count(`/chats/${chatId}/regenerate`, "POST")).toBe(0);
    } finally {
      requests.dispose();
      await deleteScratchChat(server, chatId);
    }
  });

  test("a regenerated reply appears in the stream without a reload [contract]", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const chatId = await createScratchChat(server, fixtureMeta, "E2E regenerate refresh gap");
    try {
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/chat/completions?chunks=2&delay=300"),
      );
      const seeded = await seedTurns(server, chatId, [
        { role: "user", text: "Refresh prompt", member: 0 },
        { role: "assistant", text: "Refresh old reply" },
      ]);
      const boundaryRow = seeded.find((row) => row.role === "user") as TurnRow;
      const oldReply = seeded.find((row) => row.role === "assistant") as TurnRow;
      await openChat(page, server, chatId);
      await openMessageMenu(
        page.locator(`[data-ui-surface="chat-boundary"][data-stream-row="${boundaryRow.id}"]`),
      );
      await chooseMenuItem(page, "Regenerate reply");
      await confirmDialog(page, "Regenerate");
      const rowsAfter = await waitForTurns(server, chatId, (rows) => {
        const assistant = rows.find((row) => row.role === "assistant");
        return Boolean(assistant && assistant.id !== oldReply.id);
      });
      const newReply = rowsAfter.find((row) => row.role === "assistant") as TurnRow;
      await expect(
        page.locator(`[data-ui-surface="chat-message"][data-stream-row="${newReply.id}"]`),
      ).toBeVisible({ timeout: 5000 });
    } finally {
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });
});
