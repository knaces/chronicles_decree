// ui-cutover.md 7.3 row 9 -- job failure repair.
// Pass criterion: one card, one focused toast; text repair is a new command
// (Open + regenerate), image repair is Regenerate; no Retry button.
import { expect, test } from "./fixtures";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  openChat,
  patchConnectionConfig,
  sendComposer,
  withChatPath,
} from "./lib/chat-flows";

test.describe.configure({ mode: "serial" });

// The job card is rendered in more than one host (the dock and the right-rail
// Notifications feed). Repair actions and card counts are asserted on the dock
// instance, which is the surface this spec is exercising.
function dockJobCards(page: import("@playwright/test").Page) {
  return page.locator('[data-ui-surface="job-dock"] [data-ui-surface="job-card"]');
}

async function waitForFailedCard(page: import("@playwright/test").Page) {
  const failed = page.locator(
    '[data-ui-surface="job-dock"] [data-ui-surface="job-card"][data-ui-state="failed"]',
  );
  await expect(failed.first()).toBeVisible({ timeout: 15_000 });
  return failed;
}

function noRetryControl(card: import("@playwright/test").Locator) {
  return card.getByRole("button", { name: /^Retry$/ });
}

test.describe("job failure repair", () => {
  test("a failed image job yields one card and one focused-window toast, with no Retry", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E image failure");
    try {
      await openChat(page, server, chatId);

      // A first successful image job mounts the dock; collapse it so the
      // terminal failure is not shadowed by the visible card (A-8).
      await sendComposer(page, "/image seed success image");
      await expect(
        page
          .locator(
            '[data-ui-surface="job-dock"] [data-ui-surface="job-card"][data-ui-state="done"]',
          )
          .first(),
      ).toBeVisible({ timeout: 15_000 });
      const dock = page.locator('[data-ui-surface="job-dock"]');
      await expect(dock).toHaveAttribute("data-job-dock", "expanded");
      await page.getByRole("button", { name: "Toggle job dock", exact: true }).click();
      await expect(dock).toHaveAttribute("data-job-dock", "collapsed");
      await expect(dockJobCards(page)).toHaveCount(0);

      // Focus the page and trigger the failing image job.
      await page.locator('[data-ui-surface="composer"] [data-composer-input]').click();
      await sendComposer(page, "/image [fail] image failure prompt");

      const toast = page
        .locator('[role="alert"]:not([data-a11y-announcer])')
        .filter({ hasText: "Image generation" });
      await expect(toast).toHaveCount(1, { timeout: 15_000 });
      await expect(toast).toContainText("Image generation");
      await expect(toast).toContainText(/provider status 500|e2e forced failure/);

      // Expand the dock: exactly one failed card for the failed job id.
      await page.getByRole("button", { name: "Toggle job dock", exact: true }).click();
      await expect(dock).toHaveAttribute("data-job-dock", "expanded");
      const failed = await waitForFailedCard(page);
      await expect(failed).toHaveCount(1);
      const jobId = await failed.first().getAttribute("data-job-id");
      expect(jobId).toBeTruthy();
      const card = page.locator(
        `[data-ui-surface="job-dock"] [data-ui-surface="job-card"][data-job-id="${jobId}"]`,
      );
      await expect(card).toHaveCount(1);
      await expect(card).toHaveAttribute("data-ui-state", "failed");
      await expect(card.locator("[data-job-error]")).not.toBeEmpty();
      await expect(card.locator("[data-job-action=\"open\"]")).toHaveCount(1);

      // No Retry button anywhere on the card; one toast only, focused window.
      await expect(noRetryControl(card)).toHaveCount(0);
      await expect(card.locator('[data-job-action="retry"]')).toHaveCount(0);
      await expect(card.getByText("Retry", { exact: true })).toHaveCount(0);
      await expect(toast).toHaveCount(1);
    } finally {
      await deleteScratchChat(server, chatId);
    }
  });

  test("a failed image job card offers Regenerate repair", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const chatId = await createScratchChat(server, fixtureMeta, "E2E image regenerate gap");
    try {
      await openChat(page, server, chatId);
      await sendComposer(page, "/image [fail] image regenerate prompt");
      const failed = await waitForFailedCard(page);
      const card = failed.first();
      await expect(card.locator('[data-job-action="open"]')).toHaveCount(1);
      await expect(card.locator('[data-job-action="regenerate"]')).toHaveCount(1);
      await expect(card.locator('[data-job-action="regenerate"]')).toContainText(
        "Regenerate",
      );
    } finally {
      await deleteScratchChat(server, chatId);
    }
  });

  test("a failed text job shows the error turn notice with Open + regenerate repair and no Retry", async ({
    page,
    server,
    fixtureMeta,
  }) => {
    const connectionId = fixtureConnectionId(fixtureMeta);
    const originalConfig = await getConnectionConfig(server, connectionId);
    const chatId = await createScratchChat(server, fixtureMeta, "E2E text failure");
    try {
      await patchConnectionConfig(
        server,
        connectionId,
        withChatPath(originalConfig, "/nope"),
      );
      await openChat(page, server, chatId);
      await sendComposer(page, "Text failure prompt");

      const failed = await waitForFailedCard(page);
      const failedTextCard = page.locator(
        '[data-ui-surface="job-dock"] [data-ui-surface="job-card"][data-ui-state="failed"]',
      );
      await expect(failed).toHaveCount(1);
      await expect(failedTextCard).toHaveCount(1);
      const jobId = await failedTextCard.first().getAttribute("data-job-id");
      expect(jobId).toBeTruthy();
      const card = page.locator(
        `[data-ui-surface="job-dock"] [data-ui-surface="job-card"][data-job-id="${jobId}"]`,
      );
      await expect(card).toHaveCount(1);
      await expect(card.locator("[data-job-error]")).not.toBeEmpty();
      // Text repair is a new command through Open, never a card Retry or card
      // image-style Regenerate.
      await expect(card.locator('[data-job-action="open"]')).toHaveCount(1);
      await expect(card.locator('[data-job-action="retry"]')).toHaveCount(0);
      await expect(noRetryControl(card)).toHaveCount(0);
      await expect(card.locator('[data-job-action="regenerate"]')).toHaveCount(0);

      const notice = page.locator(
        '[data-ui-surface="chat-turn-notice"][data-ui-state="error"]',
      );
      await expect(notice).toBeVisible({ timeout: 15_000 });
      await expect(notice).toContainText("Generation failed");
      const repair = notice.locator('[data-ui-action="repair"]');
      await expect(repair).toBeVisible();
      await repair.click();
      const regenerate = page.getByRole("menuitem", {
        name: "Regenerate reply",
        exact: true,
      });
      await expect(regenerate).toBeVisible();
      await expect(regenerate).not.toHaveAttribute("data-disabled", "true");
      await expect(
        page.getByRole("menuitem", { name: "Delete turn", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: "Retry", exact: true }),
      ).toHaveCount(0);
    } finally {
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
      await deleteScratchChat(server, chatId);
    }
  });
});
