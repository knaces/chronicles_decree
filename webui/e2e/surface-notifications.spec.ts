// surface-notifications.spec.ts -- P6 Phase 2 parity spec for the
// `notifications` surface (ui-cutover.md 6.3; ui-remaining-surfaces.md 9.4,
// 12 state matrix). The panel is a host frame over P3B's JobFeed; real jobs
// are created through the composer command path where the fixture allows it,
// and the 50-item cap is driven through the real `/chats/{id}/sync` response
// (route interception, documented in the test) because creating 50 provider
// jobs through the UI is needlessly slow and mutates far more image rows.
import { expect, test } from "./fixtures";
import { skipUnlessFixture } from "./lib/harness";
import {
  cleanupCreatedWork,
  openRailSession,
  sendComposerCommand,
  waitJobState,
} from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

interface CreatedJob {
  jobId: string;
  imageId?: number;
}

async function createImageJob(
  page: Parameters<typeof sendComposerCommand>[0],
  prompt: string,
): Promise<CreatedJob> {
  const result = await sendComposerCommand(page, `/image ${prompt}`);
  expect(result.status).toBe(202);
  const jobId = result.body.job?.id;
  expect(jobId).toBeTruthy();
  const imageId = result.body.image?.id;
  return { jobId: jobId!, imageId: typeof imageId === "number" ? imageId : undefined };
}

function capJobs(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({
    id: `cap-job-${index + 1}`,
    chat_id: 1,
    member: 0,
    kind: "image",
    operation: "image",
    state: "done",
    phase: "done",
    priority: 0,
    prompt_text: `cap job ${index + 1}`,
    created_at: 1700000000 + index,
    finished_at: 1700000001 + index,
  }));
}

test("host frame wraps P3B JobFeed (no second card vocabulary) and shows the empty copy", async ({
  page,
  server,
}) => {
  const session = await openRailSession(page, server, "1", "right", {
    activeRight: "notifications",
  });
  try {
    const host = page.locator('[data-ui-surface="notifications"]');
    await expect(host).toBeVisible({ timeout: 10_000 });
    await expect(host.locator("[data-ui-notifications-header]")).toBeVisible();
    // The body is the one P3B feed; the host adds no local job cards or filters.
    await expect(host.locator('[data-ui-surface="job-feed"]')).toHaveCount(1);
    const feed = host.locator('[data-ui-surface="job-feed"]');
    await expect(feed).toBeVisible();
    const empty = feed.locator('[data-ui-state="empty"]');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("No active jobs");
    await expect(feed.locator('[data-ui-surface="job-card"]')).toHaveCount(0);
    await expect(page.locator('[data-ui-badge="notifications"]')).toHaveCount(0);
  } finally {
    await session.restore();
  }
});

test("grouped Active/Completed, filters, clear completed and selectCounts badge/header", async ({
  page,
  server,
}) => {
  const chatId = 1;
  const created: CreatedJob[] = [];
  const session = await openRailSession(
    page,
    server,
    "1",
    "right",
    { activeRight: "notifications" },
    { wait: "chat" },
  );
  try {
    const host = page.locator('[data-ui-surface="notifications"]');
    await expect(host).toBeVisible({ timeout: 10_000 });
    const feed = host.locator('[data-ui-surface="job-feed"]');
    await expect(feed).toBeVisible({ timeout: 10_000 });

    // One terminal job gives the Completed group.
    const done = await createImageJob(page, "notification done probe");
    created.push(done);
    const doneCard = feed.locator(
      `[data-ui-surface="job-card"][data-job-id="${done.jobId}"]`,
    );
    await expect(doneCard).toBeVisible({ timeout: 5_000 });
    await expect(doneCard).toHaveAttribute("data-ui-state", "done");
    await expect(feed.locator('[data-job-group="completed"]')).toBeVisible();

    // Three [slow] jobs keep Active populated long enough for the assertions.
    const active: CreatedJob[] = [];
    const first = await createImageJob(page, "[slow] notification active one");
    created.push(first);
    active.push(first);
    await waitJobState(server, chatId, first.jobId, ["running"]);
    for (const prompt of [
      "[slow] notification active two",
      "[slow] notification active three",
    ]) {
      const job = await createImageJob(page, prompt);
      created.push(job);
      active.push(job);
    }
    await expect(feed.locator('[data-job-group="active"]')).toBeVisible({ timeout: 5_000 });
    for (const job of active) {
      await expect(
        feed.locator(`[data-ui-surface="job-card"][data-job-id="${job.jobId}"]`),
      ).toBeVisible({ timeout: 5_000 });
    }

    // All job cards live inside the one P3B feed (no second card vocabulary).
    const allCards = host.locator('[data-ui-surface="job-card"]');
    await expect(allCards).toHaveCount(4);
    await expect(feed.locator('[data-ui-surface="job-card"]')).toHaveCount(4);
    // Badge and header count = selectCounts total (active + terminal-undismissed).
    await expect(page.locator('[data-ui-badge="notifications"]')).toHaveText("4");
    await expect(
      host.locator('[data-ui-notifications-header] [data-rail-header-count]'),
    ).toHaveText("4");
    await expect(feed.locator("[data-job-count]")).toHaveText("4");

    // Filters: All / Chat / Images are the P3B feed's own buttons.
    await expect(feed.locator('[data-job-filter="all"]')).toHaveAttribute("aria-pressed", "true");
    await feed.locator('[data-job-filter="chat"]').click();
    await expect(feed.locator('[data-job-filter="chat"]')).toHaveAttribute("aria-pressed", "true");
    await expect(feed.locator('[data-ui-surface="job-card"]')).toHaveCount(0);
    await expect(feed.locator('[data-ui-state="empty"]')).toContainText("No active jobs");
    await feed.locator('[data-job-filter="images"]').click();
    await expect(feed.locator('[data-ui-surface="job-card"]')).toHaveCount(4);

    // Clear completed dismisses terminal cards only; active records remain.
    const clear = feed.locator("[data-job-clear]");
    await expect(clear).toBeEnabled();
    await clear.click();
    await expect(feed.locator('[data-job-group="completed"]')).toHaveCount(0);
    await expect(
      feed.locator(`[data-ui-surface="job-card"][data-job-id="${done.jobId}"]`),
    ).toHaveCount(0);
    await expect(feed.locator('[data-ui-surface="job-card"]')).toHaveCount(3);
    await expect(page.locator('[data-ui-badge="notifications"]')).toHaveText("3");
    await expect(
      host.locator('[data-ui-notifications-header] [data-rail-header-count]'),
    ).toHaveText("3");
    await expect(clear).toBeDisabled();
  } finally {
    await cleanupCreatedWork(
      server,
      chatId,
      created.map((entry) => entry.jobId),
      created.map((entry) => entry.imageId).filter((id): id is number => typeof id === "number"),
    ).catch(() => {});
    await session.restore();
  }
});

test("50-item cap renders data-job-cap and keeps the newest 50 jobs", async ({
  page,
  server,
}) => {
  const pattern = /\/chats\/1\/sync$/;
  await page.route(pattern, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    body.jobs = capJobs(50);
    await route.fulfill({
      response,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
  const session = await openRailSession(page, server, "1", "right", {
    activeRight: "notifications",
  });
  try {
    const host = page.locator('[data-ui-surface="notifications"]');
    await expect(host).toBeVisible({ timeout: 10_000 });
    const feed = host.locator('[data-ui-surface="job-feed"]');
    await expect(feed).toBeVisible({ timeout: 10_000 });
    await expect(feed.locator('[data-ui-surface="job-card"]')).toHaveCount(50, {
      timeout: 10_000,
    });
    const cap = feed.locator("[data-job-cap]");
    await expect(cap).toBeVisible();
    await expect(cap).toContainText("Showing the newest 50 jobs.");
    await expect(page.locator('[data-ui-badge="notifications"]')).toHaveText("50");
    await expect(feed.locator("[data-job-count]")).toHaveText("50");
  } finally {
    await page.unroute(pattern).catch(() => {});
    await session.restore();
  }
});
