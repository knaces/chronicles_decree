// media-lightbox.spec.ts -- P6 Phase 2 parity spec for the one media lightbox
// (ui-cutover.md 6.3 media; ui-remaining-surfaces.md 9.5, 12; design 3.9).
//
// The lightbox is third-party (@mantine/lightbox) with no data-ui hooks, so
// assertions use ARIA roles/names (dialog "Gallery", slide groups, Previous /
// Next slide, Close) and the real rendered DOM; no Mantine class selectors.
import { expect, test } from "./fixtures";
import { gotoChat, skipUnlessFixture } from "./lib/harness";
import { openWindowSession, railKey } from "./lib/panels";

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
  member: number;
  status: string;
  origin: string;
  prompt?: string;
  variant_of?: number;
  width?: number;
  height?: number;
  created_at: number;
  updated_at: number;
}

function image(overrides: Partial<SyntheticImage> & { id: number; position: number }): SyntheticImage {
  return {
    url: `/chats/1/images/${overrides.id}`,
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

async function routeGallery(page: Parameters<typeof openWindowSession>[0]): Promise<void> {
  await page.route(IMAGES_QUERY, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        // position order: root(100), other(200), variant(300). mediaSlides
        // groups by variant_of || id, keeping the family contiguous:
        // [root id1, variant id2, other id3].
        images: [
          image({ id: 1, position: 100, prompt: "root alpha" }),
          image({ id: 3, position: 200, prompt: "other beta" }),
          image({
            id: 2,
            position: 300,
            prompt: "variant alpha",
            variant_of: 1,
          }),
        ],
        has_more: false,
        next_before: 0,
      }),
    });
  });
}

function gallery(page: Parameters<typeof openWindowSession>[0]) {
  return page.locator('[role="dialog"][aria-label="Gallery"]');
}

function activeSlide(page: Parameters<typeof openWindowSession>[0]) {
  return gallery(page).locator("[data-lightbox-slide]:not([inert])");
}

async function expectActiveSlide(
  page: Parameters<typeof openWindowSession>[0],
  ordinal: number,
  total: number,
  alt: string,
): Promise<void> {
  const dialog = gallery(page);
  await expect(dialog).toBeVisible({ timeout: 5_000 });
  await expect(dialog.locator('[data-lightbox-slide]:not([inert])')).toHaveCount(1, {
    timeout: 5_000,
  });
  const active = dialog.locator("[data-lightbox-slide]:not([inert])");
  await expect(active).toHaveAttribute("aria-label", `Slide ${ordinal} of ${total}`);
  await expect(active.locator("img")).toHaveAttribute("alt", alt);
}

test("opens at the clicked tile index and variant arrows walk the variant_of || id group", async ({
  page,
  server,
}) => {
  await routeGallery(page);
  const session = await openWindowSession(page, server, "1", [railKey("media", "1")]);
  try {
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[data-ui-media-tile="3"]')).toBeVisible();

    // Click the "other" tile (id 3): grouped slide order puts it at index 3/3.
    await surface.locator('[data-ui-media-open="3"]').click();
    await expectActiveSlide(page, 3, 3, "other beta");
    const dialog = gallery(page);
    await expect(dialog.locator('[data-lightbox-slide]')).toHaveCount(3);
    await expect(dialog.getByRole("button", { name: "Next slide" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    // Previous moves from the other group into the variant sibling, then root.
    await dialog.getByRole("button", { name: "Previous slide" }).click();
    await expectActiveSlide(page, 2, 3, "variant alpha");
    await dialog.getByRole("button", { name: "Previous slide" }).click();
    await expectActiveSlide(page, 1, 3, "root alpha");
    await expect(dialog.getByRole("button", { name: "Previous slide" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(gallery(page)).toHaveCount(0);

    // Clicking the variant tile opens at its own grouped slide index (2/3).
    await surface.locator('[data-ui-media-open="2"]').click();
    await expectActiveSlide(page, 2, 3, "variant alpha");
    await gallery(page).getByRole("button", { name: "Next slide" }).click();
    await expectActiveSlide(page, 3, 3, "other beta");
  } finally {
    await page.unroute(IMAGES_QUERY).catch(() => {});
    await session.restore();
  }
});

test("Esc closes only the lightbox (window beneath survives); a second Esc closes the window", async ({
  page,
  server,
}) => {
  const session = await openWindowSession(page, server, "1", [railKey("media", "1")]);
  try {
    const mediaWindow = page.locator('[data-ui-surface="window:media@chat:1"]');
    const surface = page.locator('[data-ui-surface="media"]');
    await expect(mediaWindow).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-ui-surface="media"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(surface.locator('[data-ui-media-tile="1"]')).toBeVisible();

    await surface.locator('[data-ui-media-open="1"]').click();
    await expect(gallery(page)).toBeVisible({ timeout: 5_000 });
    await expectActiveSlide(page, 1, 5, "base image 1");
    await expect(mediaWindow).toBeVisible();

    // First Escape: only the lightbox closes; the media window beneath stays.
    await page.keyboard.press("Escape");
    await expect(gallery(page)).toHaveCount(0);
    await expect(mediaWindow).toBeVisible();
    await expect(surface).toBeVisible();

    // Second Escape reaches the window layer beneath and closes that window.
    await page.keyboard.press("Escape");
    await expect(mediaWindow).toHaveCount(0, { timeout: 5_000 });
    await expect(surface).toHaveCount(0);
  } finally {
    await session.restore();
  }
});

test("stream inline media opens the same shared lightbox and renders no local viewer", async ({
  page,
  server,
}) => {
  await gotoChat(page, server, "1");
  const stream = page.locator('[data-ui-surface="chat-stream"]');
  await expect(stream).toBeVisible({ timeout: 10_000 });
  const block = stream.locator("[data-media-block]").first();
  await expect(block).toBeVisible({ timeout: 10_000 });
  await block.locator("[data-media-toggle]").click();
  const tile = block.locator("[data-media-open]").first();
  await expect(tile).toBeVisible();
  const alt = await tile.getAttribute("aria-label");
  expect(alt ?? "").toMatch(/^base image \d$/);

  await tile.click();
  const dialog = gallery(page);
  await expect(dialog).toBeVisible({ timeout: 5_000 });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  // The inline block renders no viewer of its own; only the shared lightbox.
  await expect(block.locator('[role="dialog"]')).toHaveCount(0);
  await expect(stream.locator('[role="dialog"][aria-label="Gallery"]')).toHaveCount(0);
  await expect(page.locator('[role="dialog"][aria-label="Gallery"]')).toHaveCount(1);
  const active = activeSlide(page);
  await expect(active).toHaveAttribute("aria-label", "Slide 1 of 1");
  await expect(active.locator("img")).toHaveAttribute("alt", alt!);

  await page.keyboard.press("Escape");
  await expect(gallery(page)).toHaveCount(0);
});
