// surface-media.spec.ts -- P6 Phase 2 parity spec for the `media` surface
// (ui-cutover.md 6.3; ui-remaining-surfaces.md 9.5, 12 state matrix).
//
// Paging, variant grouping, states and inspector metadata run against synthetic
// gallery responses (route interception) so fixture image rows are never
// mutated; the inspector writes are intercepted too while their request bodies
// are asserted.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { apiJson, skipUnlessFixture } from "./lib/harness";
import { openWindowSession, railKey, recordRequests } from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const IMAGES_QUERY = /\/chats\/1\/images\?/;

interface SyntheticImage {
  id: number;
  url: string;
  ts: number;
  position: number;
  anchor_turn_id?: number;
  member: number;
  status: string;
  origin: string;
  prompt?: string;
  negative?: string;
  focus?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg?: number;
  variant_of?: number;
  provider?: string;
  model?: string;
  error?: string;
  created_at: number;
  updated_at: number;
}

function image(overrides: Partial<SyntheticImage> & { id: number; position: number }): SyntheticImage {
  return {
    url: `/chats/1/images/${((overrides.id - 1) % 5) + 1}`,
    ts: 1,
    member: 0,
    status: "ready",
    origin: "manual",
    prompt: `synthetic image ${overrides.id}`,
    width: 1024,
    height: 1024,
    created_at: 1_700_000_000,
    updated_at: 1_700_000_010,
    ...overrides,
  };
}

function pageOf(images: SyntheticImage[], hasMore = false, nextBefore = 0): Record<string, unknown> {
  return { images, has_more: hasMore, next_before: nextBefore };
}

async function json(route: Route, body: unknown, status = 200): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

interface TurnLike {
  id: number;
  role: string;
  position: number;
  origin?: string;
  meta?: { owner_kind?: string };
}

async function openerTurns(
  server: E2EServer,
): Promise<{ first: TurnLike; last: TurnLike; lastOrdinal: number }> {
  const body = await apiJson<{ turns: TurnLike[] }>(server, "GET", "/chats/1/turns?limit=200");
  const sorted = [...body.turns].sort(
    (left, right) => left.position - right.position || left.id - right.id,
  );
  const boundaries = sorted.filter(
    (turn) =>
      turn.role === "user" ||
      turn.origin === "greeting" ||
      turn.meta?.owner_kind === "greeting",
  );
  expect(boundaries.length).toBeGreaterThan(1);
  return {
    first: boundaries[0],
    last: boundaries[boundaries.length - 1],
    lastOrdinal: boundaries.length - 1,
  };
}

async function openMedia(page: Page, server: E2EServer) {
  return openWindowSession(page, server, "1", [railKey("media", "1")]);
}

test("paging uses limit=100 then a before= cursor and groups tiles by turn", async ({
  page,
  server,
}) => {
  const openers = await openerTurns(server);
  const listSearches: string[] = [];
  await page.route(IMAGES_QUERY, async (route) => {
    const search = new URL(route.request().url()).search;
    listSearches.push(search);
    if (search.includes("before=250")) {
      await json(
        route,
        pageOf([
          image({
            id: 11,
            position: 100,
            anchor_turn_id: openers.first.id,
            prompt: "older page tile",
          }),
        ]),
      );
      return;
    }
    await json(
      route,
      pageOf(
        [
          image({
            id: 10,
            position: 500,
            anchor_turn_id: openers.last.id,
            prompt: "newest page tile",
          }),
        ],
        true,
        250,
      ),
    );
  });
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[data-ui-media-tile="10"]')).toBeVisible();
    expect(listSearches[0]).toContain("limit=100");
    expect(listSearches[0]).not.toContain("before=");
    // Turn-grouped headers carry the shared ordinal label.
    await expect(
      surface.locator(`[data-ui-media-group-label="${openers.last.id}"]`),
    ).toHaveText(`Turn ${openers.lastOrdinal}`);

    const older = surface.locator("[data-ui-media-older]");
    await expect(older).toBeVisible();
    await older.click();
    await expect(surface.locator('[data-ui-media-tile="11"]')).toBeVisible({ timeout: 10_000 });
    expect(listSearches).toHaveLength(2);
    expect(listSearches[1]).toContain("limit=100");
    expect(listSearches[1]).toContain("before=250");
    await expect(surface.locator("[data-ui-media-older]")).toHaveCount(0);
    // The first page stays loaded; both turn groups are present.
    await expect(surface.locator('[data-ui-media-tile="10"]')).toBeVisible();
    await expect(
      surface.locator(`[data-ui-media-group-label="${openers.first.id}"]`),
    ).toHaveText("Turn 0");
    await expect(
      surface.locator(`[data-ui-media-group="${openers.last.id}"]`),
    ).toBeVisible();
    await expect(
      surface.locator(`[data-ui-media-group="${openers.first.id}"]`),
    ).toBeVisible();
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("variants group by variant_of || id and show the variant count badge", async ({
  page,
  server,
}) => {
  const openers = await openerTurns(server);
  await page.route(IMAGES_QUERY, async (route) => {
    await json(
      route,
      pageOf([
        image({
          id: 1,
          position: 300,
          anchor_turn_id: openers.last.id,
          prompt: "family root",
        }),
        image({
          id: 2,
          position: 200,
          anchor_turn_id: openers.last.id,
          prompt: "family variant",
          variant_of: 1,
        }),
        image({
          id: 3,
          position: 100,
          anchor_turn_id: openers.last.id,
          prompt: "single image",
        }),
      ]),
    );
  });
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[data-ui-media-tile="1"]')).toBeVisible();
    await expect(
      surface.locator('[data-ui-media-tile="1"] [data-ui-media-variants]'),
    ).toHaveText("2");
    await expect(
      surface.locator('[data-ui-media-tile="2"] [data-ui-media-variants]'),
    ).toHaveText("2");
    await expect(
      surface.locator('[data-ui-media-tile="3"] [data-ui-media-variants]'),
    ).toHaveCount(0);
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("panel has no local fullscreen viewer: a ready tile opens the one Gallery lightbox", async ({
  page,
  server,
}) => {
  const openers = await openerTurns(server);
  await page.route(IMAGES_QUERY, async (route) => {
    await json(
      route,
      pageOf([
        image({ id: 1, position: 200, anchor_turn_id: openers.last.id, prompt: "solo tile" }),
        image({ id: 2, position: 100, anchor_turn_id: openers.last.id, prompt: "second tile" }),
      ]),
    );
  });
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[role="dialog"]')).toHaveCount(0);
    await surface.locator('[data-ui-media-open="1"]').click();
    const gallery = page.locator('[role="dialog"][aria-label="Gallery"]');
    await expect(gallery).toBeVisible({ timeout: 5_000 });
    await expect(gallery).toHaveAttribute("aria-modal", "true");
    await expect(page.locator('[role="dialog"][aria-label="Gallery"]')).toHaveCount(1);
    // The viewer is document-global, never a child of the media panel.
    await expect(surface.locator('[role="dialog"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"][aria-label="Gallery"]')).toHaveCount(0);
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("inspector keeps prompt/seed/size and regenerate/delete bodies; panel never mutates turn media", async ({
  page,
  server,
}) => {
  const openers = await openerTurns(server);
  const imageRow = image({
    id: 1,
    position: 200,
    anchor_turn_id: openers.last.id,
    prompt: "synthetic keep by the sea",
    negative: "blur",
    focus: "character:3",
    width: 1024,
    height: 768,
    seed: 4242,
    steps: 28,
    cfg: 7,
    provider: "mock",
    model: "synth-model",
  });
  await page.route(IMAGES_QUERY, async (route) => {
    await json(route, pageOf([imageRow]));
  });
  let regenerateBody: unknown = null;
  const imageWritePattern = /\/chats\/1\/images\/1(\/regenerate)?$/;
  await page.route(imageWritePattern, async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      regenerateBody = route.request().postDataJSON();
      await json(route, { image: { ...imageRow, id: 2, variant_of: 1 }, job: {} }, 202);
      return;
    }
    if (method === "DELETE") {
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    await route.continue();
  });
  const requests = recordRequests(page);
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[data-ui-media-tile="1"]')).toBeVisible();

    const turnMutations = (): string[] =>
      requests
        .filter(
          (entry) =>
            entry.pathname.startsWith("/chats/1/") &&
            (entry.method === "DELETE" ||
              entry.method === "PATCH" ||
              entry.method === "PUT" ||
              entry.method === "POST"),
        )
        .map((entry) => `${entry.method} ${entry.pathname}`);

    // Opening the tile, the lightbox and the inspector issues no mutation.
    await surface.locator('[data-ui-media-open="1"]').click();
    await expect(page.locator('[role="dialog"][aria-label="Gallery"]')).toBeVisible({
      timeout: 5_000,
    });
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"][aria-label="Gallery"]')).toHaveCount(0);
    await surface.locator('[data-ui-media-inspect="1"]').click();
    const inspector = page.locator("[data-media-inspector]");
    await expect(inspector).toBeVisible({ timeout: 5_000 });
    expect(turnMutations()).toEqual([]);

    await expect(inspector.locator('[data-media-field="prompt"]')).toContainText(
      "synthetic keep by the sea",
    );
    await expect(inspector.locator('[data-media-field="seed"]')).toContainText("4242");
    await expect(inspector.locator('[data-media-field="size"]')).toContainText("1024x768");
    await expect(inspector.locator('[data-media-action="regenerate"]')).toBeVisible();
    await expect(inspector.locator('[data-media-action="delete"]')).toBeVisible();

    const promptOverride = inspector.locator(
      'textarea[data-media-override="prompt"], [data-media-override="prompt"] textarea',
    );
    await promptOverride.fill("edited prompt");
    const seedOverride = inspector.locator(
      'input[data-media-override="seed"], [data-media-override="seed"] input',
    );
    await seedOverride.fill("99");

    const regenerateRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/chats/1/images/1/regenerate",
    );
    await inspector.locator('[data-media-action="regenerate"]').click();
    await regenerateRequestPromise;
    await expect(inspector.locator("[data-media-success]")).toBeVisible({ timeout: 5_000 });
    expect(regenerateBody).toEqual({ prompt: "edited prompt", seed: 99 });

    await inspector.locator('[data-media-action="delete"]').click();
    const confirm = page.getByRole("dialog").last();
    await expect(confirm).toContainText("Delete image #1");
    const deleteRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "DELETE" && new URL(request.url()).pathname === "/chats/1/images/1",
    );
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await deleteRequestPromise;
    await expect(page.locator("[data-media-inspector]")).toHaveCount(0, { timeout: 5_000 });
    // The only turn-media mutation was the explicit Delete/Regenerate pair.
    expect(turnMutations().sort()).toEqual([
      "DELETE /chats/1/images/1",
      "POST /chats/1/images/1/regenerate",
    ]);
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await page.unroute(imageWritePattern).catch(() => {});
    await session.restore();
  }
});

test("empty state copy for a chat with no images", async ({ page, server }) => {
  await page.route(IMAGES_QUERY, async (route) => {
    await json(route, pageOf([]));
  });
  const session = await openMedia(page, server);
  try {
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    const surface = page.locator('[data-ui-surface="media"]');
    const empty = surface.locator('[data-ui-state="empty"]');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("Images generated in this chat will appear here.");
    await expect(surface.locator("[data-ui-media-tile]")).toHaveCount(0);
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("loading state paints the media skeleton with Loading media", async ({ page, server }) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(IMAGES_QUERY, async (route) => {
    await gate;
    await json(route, pageOf([]));
  });
  let session: Awaited<ReturnType<typeof openMedia>> | undefined;
  try {
    session = await openMedia(page, server);
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(surface).toBeVisible({ timeout: 10_000 });
    const loading = surface.locator('[data-ui-state="loading"]');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveAttribute("aria-label", "Loading media");
    release();
    await expect(surface.locator('[data-ui-state="empty"]')).toBeVisible({ timeout: 10_000 });
    await expect(loading).toHaveCount(0);
  } finally {
    release();
    await page.unroute(IMAGES_QUERY).catch(() => {});
    if (session) await session.restore();
  }
});

test("error state shows Media could not be loaded with Retry recovery", async ({
  page,
  server,
}) => {
  let failing = true;
  await page.route(IMAGES_QUERY, async (route) => {
    if (failing) {
      await json(route, { error: "images unavailable", code: "boom" }, 500);
      return;
    }
    await json(route, pageOf([]));
  });
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    const error = surface.locator('[data-ui-state="error"]');
    await expect(error).toBeVisible({ timeout: 10_000 });
    await expect(error).toContainText("Media could not be loaded");
    failing = false;
    await error.getByRole("button", { name: "Retry" }).click();
    await expect(surface.locator('[data-ui-state="empty"]')).toBeVisible({ timeout: 10_000 });
    await expect(error).toHaveCount(0);
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("stale state keeps loaded tiles and shows The gallery is out of date", async ({
  page,
  server,
}) => {
  const openers = await openerTurns(server);
  let failing = false;
  await page.route(IMAGES_QUERY, async (route) => {
    if (failing) {
      await json(route, { error: "images unavailable", code: "boom" }, 500);
      return;
    }
    await json(
      route,
      pageOf([
        image({ id: 1, position: 100, anchor_turn_id: openers.last.id, prompt: "cached tile" }),
      ]),
    );
  });
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    const tile = surface.locator('[data-ui-media-tile="1"]');
    await expect(tile).toBeVisible();
    failing = true;
    await surface.getByRole("button", { name: "Refresh Media" }).click();
    const stale = surface.locator('[data-ui-state="error"]');
    await expect(stale).toBeVisible({ timeout: 10_000 });
    await expect(stale).toContainText("The gallery is out of date");
    await expect(tile).toBeVisible();
    failing = false;
    await stale.getByRole("button", { name: "Retry" }).click();
    await expect(stale).toHaveCount(0, { timeout: 10_000 });
    await expect(tile).toBeVisible();
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("status overlays render queued/generating/error/cancelled and ready tiles open", async ({
  page,
  server,
}) => {
  const openers = await openerTurns(server);
  await page.route(IMAGES_QUERY, async (route) => {
    await json(
      route,
      pageOf([
        image({ id: 1, position: 500, anchor_turn_id: openers.last.id, status: "queued" }),
        image({
          id: 2,
          position: 400,
          anchor_turn_id: openers.last.id,
          status: "generating",
        }),
        image({
          id: 3,
          position: 300,
          anchor_turn_id: openers.last.id,
          status: "error",
          error: "provider lost",
        }),
        image({
          id: 4,
          position: 200,
          anchor_turn_id: openers.last.id,
          status: "cancelled",
        }),
        image({ id: 5, position: 100, anchor_turn_id: openers.last.id, status: "ready" }),
      ]),
    );
  });
  const session = await openMedia(page, server);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[data-ui-media-tile="1"]')).toBeVisible();
    await expect(surface.locator('[data-ui-media-status="queued"]')).toHaveText("Queued");
    await expect(surface.locator('[data-ui-media-status="generating"]')).toHaveText(
      "Generating...",
    );
    await expect(surface.locator('[data-ui-media-status="error"]')).toHaveText("Error");
    await expect(surface.locator('[data-ui-media-status="cancelled"]')).toHaveText("Cancelled");
    // Non-ready tiles open no viewer but keep the inspector action.
    for (const id of [1, 2, 3, 4]) {
      await expect(surface.locator(`[data-ui-media-open="${id}"]`)).toHaveCount(0);
      await expect(surface.locator(`[data-ui-media-inspect="${id}"]`)).toBeVisible();
    }
    // The ready tile has no overlay and opens the shared lightbox.
    const ready = surface.locator('[data-ui-media-tile="5"]');
    await expect(ready.locator("[data-ui-media-status]")).toHaveCount(0);
    await expect(surface.locator('[data-ui-media-open="5"]')).toBeVisible();
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});
