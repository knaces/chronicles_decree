// Turn-state visual helpers (ui-cutover.md 8.1, 8.2; design spec 3.3; P6
// Phase 2). Owns the 13 state sources and the one screenshot settle path for
// `visual-turns.spec.ts`; keeps the spec loop small and the state roots
// explicit.
//
// Sources:
// - `states` fixture chats 1-4 carry greeting, broken (boundary + empty tail
//   with Generate reply), stale and media states.
// - Synthetic sealed states route chat 5's browser `/turns` and `/sync` only;
//   the fixture chat itself is never written. The synthetic snapshot reuses
//   chat 5's real epoch/seq so the live SSE snapshot does not invalidate and
//   loop the query.
// - Live pending/streaming/failed states use a scratch chat plus connection 1
//   config patched through REST and restored in `finally`.
import type { Locator, Page, Request, Route } from "@playwright/test";
import { expect } from "../fixtures";
import type { E2EServer, FixtureMeta } from "../fixtures";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  patchConnectionConfig,
  sendComposer,
  withChatPath,
} from "./chat-flows";
import {
  apiJson,
  applyScheme,
  deleteUIState,
  gotoChat,
  readUIState,
  shot,
  waitForVisualReady,
  writeUIState,
} from "./visual";
import type { ColorScheme } from "./visual";

export const TURN_VISUAL_SCHEMES: readonly ColorScheme[] = ["dark", "light"];

export const TURN_VISUAL_STATES = [
  "boundary",
  "sealed-universe",
  "sealed-party",
  "follow-up",
  "greeting",
  "reasoning",
  "media-turn",
  "current-pending",
  "current-streaming",
  "current-failed",
  "sealed-historical",
  "broken-pipeline",
  "stale-out-of-sync",
] as const;

export type TurnVisualState = (typeof TURN_VISUAL_STATES)[number];

const SYNTHETIC_CHAT_ID = "5";
const FIXED_TS = 1767225600; // 2026-01-01T00:00:00Z, matching fixture rows.
const FIXED_REQUEST_ID = "00000000-0000-4000-8000-000000000001";

// Pending waits long enough that the skeleton stays on screen through the
// settle/screenshot; streaming pauses 2.5s per chunk so chunk-2 is a stable
// marked frame before chunk-3 arrives.
const PENDING_CHAT_PATH = "/chat/completions?chunks=2&delay=5000";
const STREAMING_CHAT_PATH = "/chat/completions?chunks=4&delay=2500";
const FAILED_CHAT_PATH = "/nope";

interface SyntheticTurn {
  id: number;
  ts: number;
  role: "user" | "assistant";
  member: number | null;
  text: string;
  position: number;
  origin: string;
  compressed: boolean;
  meta: Record<string, unknown>;
}

type ReplySlot = "main" | "party:1" | "universe:1";

function newestFirst(rows: readonly SyntheticTurn[]): SyntheticTurn[] {
  return [...rows].sort((a, b) => b.position - a.position || b.id - a.id);
}

function syntheticUser(id: number, position: number, text: string): SyntheticTurn {
  return {
    id,
    ts: FIXED_TS,
    role: "user",
    member: 0,
    text,
    position,
    origin: "",
    compressed: false,
    meta: { owner_kind: "user", target_kind: "universe", source: "manual" },
  };
}

function syntheticReply(
  id: number,
  position: number,
  text: string,
  options: {
    slot: ReplySlot;
    anchorId: number;
    member?: number;
    extra?: Record<string, unknown>;
  },
): SyntheticTurn {
  const { slot, anchorId } = options;
  const meta: Record<string, unknown> =
    slot === "main"
      ? {
          slot: "main",
          phase: "reply",
          owner_kind: "universe",
          target_kind: "user",
          reply_to_turn_id: anchorId,
          anchor_turn_id: anchorId,
          source: "llm",
        }
      : slot.startsWith("party")
        ? {
            slot,
            phase: "reply",
            owner_kind: "party",
            owner_member: 1,
            target_kind: "user",
            reply_to_turn_id: anchorId,
            anchor_turn_id: anchorId,
            source: "llm",
          }
        : {
            slot,
            phase: "reply",
            owner_kind: "universe",
            target_kind: "party",
            reply_to_turn_id: anchorId,
            anchor_turn_id: anchorId,
            source: "llm",
          };
  if (options.extra !== undefined) meta.extra = options.extra;
  return {
    id,
    ts: FIXED_TS,
    role: "assistant",
    member: options.member ?? null,
    text,
    position,
    origin: "",
    compressed: false,
    meta,
  };
}

async function routeSyntheticChat(
  page: Page,
  server: E2EServer,
  rows: readonly SyntheticTurn[],
  options: { party?: ReadonlyArray<{ id: number; persona: number }> } = {},
): Promise<void> {
  // Reuse the live chat's epoch/seq so the real SSE snapshot is same-epoch
  // and does not force an invalidation loop; rows still come from `/turns`.
  const baseline = await apiJson<{ epoch: number; seq: number }>(
    server,
    "GET",
    `/chats/${SYNTHETIC_CHAT_ID}/sync`,
  );
  const replyJson = async (route: Route, body: unknown): Promise<void> => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  };
  await page.route(
    new RegExp(`/chats/${SYNTHETIC_CHAT_ID}/turns(?:\\?.*)?$`),
    (route) =>
      replyJson(route, {
        turns: newestFirst(rows),
        has_more: false,
        next_before: 0,
      }),
  );
  await page.route(
    new RegExp(`/chats/${SYNTHETIC_CHAT_ID}/sync(?:\\?.*)?$`),
    (route) =>
      replyJson(route, {
        epoch: baseline.epoch,
        seq: baseline.seq,
        history: [],
        current_turn: { anchor_id: 0, slots: [] },
        jobs: [],
      }),
  );
  if (options.party !== undefined) {
    const party = options.party;
    await page.route(
      new RegExp(`/chats/${SYNTHETIC_CHAT_ID}/party(?:\\?.*)?$`),
      (route) =>
        replyJson(route, {
          party: party.map((member) => ({ ...member, config: {} })),
        }),
    );
  }
}

/**
 * Snapshots the shared `tabs/rails` row, runs one chat capture, and restores
 * the exact prior value (or deletes it when absent) after the page's own
 * debounced UI-state write has settled. Chat routes other than fixture chat 1
 * rebind or seed rail keys for that chat; leaving the row behind breaks later
 * tests on the same worker. The 300 ms UI-state debounce is why the restore
 * waits for a completed tabs/rails write (or the debounce window) first.
 */
async function withRestoredRails<T>(
  page: Page,
  server: E2EServer,
  run: () => Promise<T>,
): Promise<T> {
  const original = await readUIState(server, "tabs", "rails", "ui");
  let writeFinished = false;
  const onRequestFinished = (request: Request): void => {
    const method = request.method();
    if (method !== "PUT" && method !== "PATCH") return;
    let pathname = "";
    try {
      pathname = new URL(request.url()).pathname;
    } catch {
      return;
    }
    if (pathname.endsWith("/tabs/rails")) writeFinished = true;
  };
  page.on("requestfinished", onRequestFinished);
  try {
    return await run();
  } finally {
    // Let a queued debounced tabs/rails write complete before restoring.
    const deadline = Date.now() + 600;
    while (!writeFinished && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    try {
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    } catch {
      // Page may already be gone; the row restore still runs.
    }
    page.off("requestfinished", onRequestFinished);
    if (original === null) {
      await deleteUIState(server, "tabs", "rails", "ui");
    } else {
      await writeUIState(
        server,
        "tabs",
        "rails",
        structuredClone(original.value),
        "ui",
      );
    }
  }
}

/**
 * Settles the state root and captures its element screenshot. No page-level
 * full-viewport shot: the locator is the smallest stable state root.
 */
async function photograph(page: Page, root: Locator, name: string): Promise<void> {
  await expect(root).toBeVisible();
  await root.scrollIntoViewIfNeeded();
  await waitForVisualReady(page);
  const box = await root.boundingBox();
  if (box === null || box.width <= 0 || box.height <= 0) {
    throw new Error(
      `visual turn ${name}: state root has no stable layout box (${JSON.stringify(box)})`,
    );
  }
  await shot(root, name);
}

async function captureBoundary(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<void> {
  await withRestoredRails(page, server, async () => {
    await gotoChat(page, server, "2");
    const root = page.locator('[data-ui-surface="chat-boundary"]');
    await expect(root).toHaveCount(1);
    await expect(root).toHaveAttribute("data-role", "boundary");
    await expect(root).toContainText("Broken pipeline prompt without reply.");
    await expect(root).toContainText("You");
    await expect(root).toContainText("Turn 0");
    await photograph(page, root, name);
  });
}

async function captureGreeting(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<void> {
  await gotoChat(page, server, "1");
  const root = page.locator('[data-ui-surface="chat-greeting"]');
  await expect(root).toHaveCount(1);
  await expect(root).toContainText("Greeting opener one.");
  await expect(root).toContainText("Greeting");
  await expect(root).toContainText("Turn 0");
  await expect(root.locator("[data-variant-count]")).toHaveText("1/2");
  await photograph(page, root, name);
}

async function captureMediaTurn(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<void> {
  await withRestoredRails(page, server, async () => {
    await gotoChat(page, server, "4");
    const root = page.locator(
      '[data-ui-surface="chat-message"][data-stream-row="2"]',
    );
    await expect(root).toHaveCount(1);
    await expect(root).toContainText("Media states reply.");
    const media = root.locator("[data-media-block]");
    await expect(media).toBeVisible();
    await expect(media).toContainText("3 images");
    await expect(root.locator("[data-media-thumb]")).toHaveCount(3);
    const decoded = await root.locator("[data-media-thumb] img").evaluateAll((imgs) =>
      imgs.every(
        (img) =>
          img instanceof HTMLImageElement &&
          img.complete &&
          img.naturalWidth > 0 &&
          img.naturalHeight > 0,
      ),
    );
    expect(decoded, "media thumbnails must load before the baseline").toBe(true);
    await photograph(page, root, name);
  });
}

async function captureStale(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<void> {
  await withRestoredRails(page, server, async () => {
    await gotoChat(page, server, "3");
    const root = page.locator(
      '[data-ui-surface="chat-message"][data-stream-row="2"]',
    );
    await expect(root).toHaveCount(1);
    await expect(root).toHaveAttribute("data-stream-stage", "primary");
    await expect(root).toContainText("Stale");
    await expect(root).toContainText("chunk-1 chunk-2 chunk-3 chunk-4");
    await expect(root).not.toHaveAttribute("data-stream-live", "true");
    await expect(page.locator('[data-ui-surface="live-tail"]')).toHaveCount(0);
    await photograph(page, root, name);
  });
}

async function captureBrokenPipeline(
  page: Page,
  server: E2EServer,
  name: string,
): Promise<void> {
  await withRestoredRails(page, server, async () => {
    await gotoChat(page, server, "2");
    const root = page.locator('[data-stream-turn="turn:1"]');
    await expect(root).toHaveCount(1);
    await expect(root).toContainText("Broken pipeline prompt without reply.");
    await expect(root.locator("[data-stream-placeholder]")).toHaveCount(0);

    const emptyTail = page.locator('[data-ui-surface="chat-empty-tail"]');
    await expect(emptyTail).toBeVisible();
    await expect(emptyTail).toContainText("No reply yet");
    await expect(emptyTail).toContainText("This chat ends with your message");
    await expect(emptyTail).toContainText("No response has been generated for this turn.");
    const generate = page.locator('[data-ui-action="generate-reply"]');
    await expect(generate).toBeVisible();
    await expect(generate).toBeEnabled();
    await expect(generate).toContainText("Generate reply");
    await photograph(page, root, name);
  });
}

async function captureSyntheticState(
  page: Page,
  server: E2EServer,
  name: string,
  state:
    | "sealed-universe"
    | "sealed-party"
    | "follow-up"
    | "reasoning"
    | "sealed-historical",
): Promise<void> {
  switch (state) {
    case "sealed-universe": {
      await routeSyntheticChat(page, server, [
        syntheticUser(1, 1000, "Sealed universe prompt."),
        syntheticReply(2, 2000, "Sealed universe reply.", {
          slot: "main",
          anchorId: 1,
        }),
      ]);
      await gotoChat(page, server, SYNTHETIC_CHAT_ID);
      const root = page.locator(
        '[data-ui-surface="chat-message"][data-stream-row="2"]',
      );
      await expect(root).toHaveCount(1);
      await expect(root).toHaveAttribute("data-stream-stage", "primary");
      await expect(root).toContainText("Universe");
      await expect(root).toContainText("Sealed universe reply.");
      await expect(root).not.toHaveAttribute("data-stream-live", "true");
      await expect(
        page.locator('[data-stream-hot] [data-ui-surface="chat-message"][data-stream-row="2"]'),
      ).toHaveCount(1);
      await expect(page.locator('[data-ui-surface="live-tail"]')).toHaveCount(0);
      await photograph(page, root, name);
      return;
    }
    case "sealed-party": {
      await routeSyntheticChat(
        page,
        server,
        [
          syntheticUser(1, 1000, "Sealed party prompt."),
          syntheticReply(2, 2000, "Sealed party universe reply.", {
            slot: "main",
            anchorId: 1,
          }),
          syntheticReply(3, 3000, "Sealed party member reply.", {
            slot: "party:1",
            anchorId: 1,
            member: 1,
          }),
        ],
        { party: [{ id: 1, persona: 1 }] },
      );
      await gotoChat(page, server, SYNTHETIC_CHAT_ID);
      const root = page.locator(
        '[data-ui-surface="chat-message"][data-stream-stage="party"]',
      );
      await expect(root).toHaveCount(1);
      await expect(root).toContainText("Party");
      await expect(root).toContainText("7L7_States Character 1");
      await expect(root).toContainText("Sealed party member reply.");
      await expect(root).not.toHaveAttribute("data-stream-live", "true");
      await expect(page.locator("[data-stream-party]")).toHaveCount(1);
      await expect(page.locator("[data-stream-composition]")).toHaveText(
        "Universe + Party (1)",
      );
      await photograph(page, root, name);
      return;
    }
    case "follow-up": {
      await routeSyntheticChat(page, server, [
        syntheticUser(1, 1000, "Follow-up prompt."),
        syntheticReply(2, 2000, "Universe reply before follow-up.", {
          slot: "main",
          anchorId: 1,
        }),
        syntheticReply(3, 3000, "Follow-up sealed reply.", {
          slot: "universe:1",
          anchorId: 1,
        }),
      ]);
      await gotoChat(page, server, SYNTHETIC_CHAT_ID);
      const root = page.locator(
        '[data-ui-surface="chat-message"][data-stream-stage="followup"]',
      );
      await expect(root).toHaveCount(1);
      await expect(root).toContainText("Follow-up");
      await expect(root).toContainText("Follow-up sealed reply.");
      await expect(root).not.toHaveAttribute("data-stream-live", "true");
      await expect(page.locator("[data-stream-composition]")).toHaveText(
        "Universe + Follow-up",
      );
      await photograph(page, root, name);
      return;
    }
    case "reasoning": {
      await routeSyntheticChat(page, server, [
        syntheticUser(1, 1000, "Reasoning prompt."),
        syntheticReply(2, 2000, "Reasoning reply.", {
          slot: "main",
          anchorId: 1,
          extra: { reasoning: "The narrator weighs the scene before replying." },
        }),
      ]);
      await gotoChat(page, server, SYNTHETIC_CHAT_ID);
      const root = page.locator(
        '[data-ui-surface="chat-message"][data-stream-row="2"]',
      );
      await expect(root).toHaveCount(1);
      await expect(root).toContainText("Reasoning reply.");
      const reasoning = root.locator("[data-reasoning-block]");
      await expect(reasoning).toBeVisible();
      await expect(reasoning).toContainText(
        "The narrator weighs the scene before replying.",
      );
      await expect(reasoning.locator("[data-reasoning-body]")).toHaveAttribute(
        "data-reasoning-body",
        "collapsed",
      );
      await expect(reasoning.locator("[data-reasoning-toggle]")).toHaveText(
        "Show reasoning",
      );
      await photograph(page, root, name);
      return;
    }
    case "sealed-historical": {
      await routeSyntheticChat(page, server, [
        syntheticUser(1, 1000, "Earlier historical prompt."),
        syntheticReply(2, 2000, "Earlier sealed historical reply.", {
          slot: "main",
          anchorId: 1,
        }),
        syntheticUser(3, 3000, "Latest prompt."),
        syntheticReply(4, 4000, "Latest sealed reply.", {
          slot: "main",
          anchorId: 3,
        }),
      ]);
      await gotoChat(page, server, SYNTHETIC_CHAT_ID);
      // The older sealed turn renders through the sealed list; the newest
      // sealed turn stays in the hot region.
      const root = page.locator(
        '[data-stream-sealed] [data-ui-surface="chat-message"][data-stream-row="2"]',
      );
      await expect(root).toHaveCount(1);
      await expect(root).toContainText("Universe");
      await expect(root).toContainText("Earlier sealed historical reply.");
      await expect(root).not.toHaveAttribute("data-stream-live", "true");
      await expect(page.locator('[data-ui-surface="live-tail"]')).toHaveCount(0);
      await photograph(page, root, name);
      return;
    }
  }
}

async function captureLiveState(
  page: Page,
  server: E2EServer,
  meta: FixtureMeta,
  name: string,
  state: "current-pending" | "current-streaming" | "current-failed",
): Promise<void> {
  // The turn notice renders the client request id; freeze randomUUID so the
  // failed-state baseline is byte-stable.
  await page.addInitScript((fixed: string) => {
    const cryptoObject = globalThis.crypto;
    if (!cryptoObject) return;
    Object.defineProperty(cryptoObject, "randomUUID", {
      configurable: true,
      value: () => fixed,
    });
  }, FIXED_REQUEST_ID);
  const connectionId = fixtureConnectionId(meta);
  const originalConfig = await getConnectionConfig(server, connectionId);
  let chatId = 0;
  try {
    chatId = await createScratchChat(server, meta, `E2E visual ${state}`);
    const path =
      state === "current-pending"
        ? PENDING_CHAT_PATH
        : state === "current-streaming"
          ? STREAMING_CHAT_PATH
          : FAILED_CHAT_PATH;
    await patchConnectionConfig(
      server,
      connectionId,
      withChatPath(originalConfig, path),
    );
    await gotoChat(page, server, String(chatId));

    if (state === "current-pending") {
      await sendComposer(page, "Visual pending prompt");
      const root = page.locator(
        '[data-ui-surface="live-tail"][data-ui-state="pending"]',
      );
      await expect(root).toBeVisible({ timeout: 10_000 });
      await expect(root).toHaveAttribute("aria-busy", "true");
      await expect(root.locator("[data-stream-placeholder]")).toHaveCount(1);
      await photograph(page, root, name);
      return;
    }

    if (state === "current-streaming") {
      await sendComposer(page, "Visual streaming prompt");
      const root = page.locator(
        '[data-ui-surface="live-tail"][data-ui-state="streaming"]',
      );
      await expect(root).toBeVisible({ timeout: 15_000 });
      const liveCard = root.locator('[data-stream-live="true"]');
      await expect(liveCard).toContainText("chunk-2", { timeout: 15_000 });
      await expect(root.locator("[data-stream-caret]")).toHaveCount(1);
      await photograph(page, root, name);
      return;
    }

    await sendComposer(page, "Visual failure prompt");
    const root = page.locator(
      '[data-ui-surface="chat-turn-notice"][data-ui-state="error"]',
    );
    await expect(root).toBeVisible({ timeout: 15_000 });
    await expect(root).toContainText("Generation failed");
    await expect(root.locator('[data-ui-action="repair"]')).toBeVisible();
    await photograph(page, root, name);
  } finally {
    if (chatId > 0) await deleteScratchChat(server, chatId);
    await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
  }
}

/**
 * Applies the scheme, renders one turn state through the production app, and
 * captures `e2e/__screenshots__/<scheme>/turn/<state>.png`. Restores the
 * persisted theme (and any scratch chat/connection patch) in `finally`.
 */
export async function captureTurnState(
  page: Page,
  server: E2EServer,
  meta: FixtureMeta,
  scheme: ColorScheme,
  state: TurnVisualState,
): Promise<void> {
  const name = `${scheme}/turn/${state}.png`;
  const restoreTheme = await applyScheme(server, scheme);
  try {
    switch (state) {
      case "boundary":
        await captureBoundary(page, server, name);
        return;
      case "sealed-universe":
      case "sealed-party":
      case "follow-up":
      case "reasoning":
      case "sealed-historical":
        await withRestoredRails(page, server, () =>
          captureSyntheticState(page, server, name, state),
        );
        return;
      case "greeting":
        await captureGreeting(page, server, name);
        return;
      case "media-turn":
        await captureMediaTurn(page, server, name);
        return;
      case "current-pending":
      case "current-streaming":
      case "current-failed":
        await captureLiveState(page, server, meta, name, state);
        return;
      case "broken-pipeline":
        await captureBrokenPipeline(page, server, name);
        return;
      case "stale-out-of-sync":
        await captureStale(page, server, name);
        return;
    }
  } finally {
    await restoreTheme();
  }
}

