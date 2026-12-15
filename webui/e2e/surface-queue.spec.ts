// surface-queue.spec.ts -- P6 Phase 2 parity spec for the `queue` surface
// (ui-cutover.md 6.3; ui-remaining-surfaces.md 9.3, 12 state matrix).
//
// Jobs are created through the real composer command path (`/image [slow] ...`)
// against the mock provider. The first image job runs for the mock [slow]
// delay while later image jobs queue: image jobs share one target lock per chat
// (server/src/chat/jobs_submit.go), so the queue projection is deterministic.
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

test("empty queue shows the queue copy and no cancel-all footer", async ({ page, server }) => {
  const session = await openRailSession(page, server, "1", "left", { activeLeft: "queue" });
  try {
    const surface = page.locator('[data-ui-surface="queue"]');
    await expect(surface).toBeVisible({ timeout: 10_000 });
    const empty = surface.locator('[data-ui-state="empty"]');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("No queued generations.");
    await expect(empty).toContainText("Long-running work appears in the dock.");
    await expect(surface.locator("[data-ui-queue-cancel-all]")).toHaveCount(0);
  } finally {
    await session.restore();
  }
});

test("queue shows only queued/paused compact cards; running work stays in dock + Notifications; Stop cancels", async ({
  page,
  server,
}) => {
  const chatId = 1;
  const created: CreatedJob[] = [];
  // The right rail shows Notifications in the real wide shell; no seeded
  // notifications window is needed (a floating window would cover the rail).
  const session = await openRailSession(
    page,
    server,
    "1",
    "left",
    { activeLeft: "queue" },
    { wait: "chat" },
  );
  try {
    const queue = page.locator('[data-ui-surface="queue"]');
    await expect(queue).toBeVisible({ timeout: 10_000 });
    const notifications = page.locator('[data-ui-surface="notifications"]');
    await expect(notifications).toBeVisible({ timeout: 10_000 });
    const feed = notifications.locator('[data-ui-surface="job-feed"]');
    await expect(feed).toBeVisible();

    const first = await createImageJob(page, "[slow] queue probe one");
    created.push(first);
    await waitJobState(server, chatId, first.jobId, ["running"]);
    // The running record is visible in Notifications (and the dock) before the
    // later image jobs queue behind the chat's image target lock.
    await expect(
      feed.locator(`[data-ui-surface="job-card"][data-job-id="${first.jobId}"]`),
    ).toBeVisible({ timeout: 5_000 });

    const second = await createImageJob(page, "[slow] queue probe two");
    created.push(second);
    const third = await createImageJob(page, "[slow] queue probe three");
    created.push(third);
    await waitJobState(server, chatId, second.jobId, ["queued", "running"]);

    const row = queue.locator(`[data-ui-queue-row="${second.jobId}"]`);
    await expect(row).toBeVisible({ timeout: 5_000 });
    // The running first record is not projected into the queue.
    await expect(queue.locator(`[data-ui-queue-row="${first.jobId}"]`)).toHaveCount(0);
    // (1) Newest-first projection also includes the later queued record.
    await expect(queue.locator(`[data-ui-queue-row="${third.jobId}"]`)).toBeVisible({ timeout: 5_000 });
    // Each row is the one P3B JobCard in its compact variant.
    const card = row.locator('[data-ui-surface="job-card"]');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute("data-ui-compact", "true");
    await expect(card).toHaveAttribute("data-job-id", second.jobId);

    // (4) Running work stays in the dock and in Notifications, not the queue.
    const dock = page.locator('[data-ui-surface="job-dock"]');
    await expect(dock).toBeVisible();
    await expect(dock.locator(`[data-job-id="${first.jobId}"]`)).toBeVisible();
    await expect(
      notifications.locator(
        `[data-ui-surface="job-feed"] [data-ui-surface="job-card"][data-job-id="${first.jobId}"]`,
      ),
    ).toBeVisible();

    // (3) Stop dispatches the P3B cancel intent to the row's job.
    await row.locator('[data-job-action="overflow"]').click();
    const stopItem = page.locator('[role="menuitem"][data-job-action="stop"]');
    await expect(stopItem).toBeVisible();
    const cancelRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === `/chats/${chatId}/jobs/${second.jobId}/cancel`,
    );
    await stopItem.click();
    const cancelRequest = await cancelRequestPromise;
    expect(new URL(cancelRequest.url()).pathname).toBe(
      `/chats/${chatId}/jobs/${second.jobId}/cancel`,
    );
    await expect(queue.locator(`[data-ui-queue-row="${second.jobId}"]`)).toHaveCount(0, {
      timeout: 5_000,
    });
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

test("Cancel all queued dispatches the P3B cancelQueued intent (/jobs/clear)", async ({
  page,
  server,
}) => {
  const chatId = 1;
  const created: CreatedJob[] = [];
  const session = await openRailSession(page, server, "1", "left", { activeLeft: "queue" }, {
    wait: "chat",
  });
  try {
    const queue = page.locator('[data-ui-surface="queue"]');
    await expect(queue).toBeVisible({ timeout: 10_000 });

    const first = await createImageJob(page, "[slow] queue all one");
    created.push(first);
    await waitJobState(server, chatId, first.jobId, ["running"]);
    const second = await createImageJob(page, "[slow] queue all two");
    created.push(second);
    const third = await createImageJob(page, "[slow] queue all three");
    created.push(third);
    await expect(queue.locator(`[data-ui-queue-row="${second.jobId}"]`)).toBeVisible({
      timeout: 5_000,
    });
    await expect(queue.locator(`[data-ui-queue-row="${third.jobId}"]`)).toBeVisible({
      timeout: 5_000,
    });
    await expect(queue.locator(`[data-ui-queue-row="${first.jobId}"]`)).toHaveCount(0);

    const cancelAll = queue.locator("[data-ui-queue-cancel-all]");
    await expect(cancelAll).toBeVisible();
    const clearRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === `/chats/${chatId}/jobs/clear`,
    );
    await cancelAll.click();
    const clearRequest = await clearRequestPromise;
    expect(new URL(clearRequest.url()).pathname).toBe(`/chats/${chatId}/jobs/clear`);
    await expect(queue.locator('[data-ui-state="empty"]')).toBeVisible({ timeout: 5_000 });
    await expect(queue.locator("[data-ui-queue-cancel-all]")).toHaveCount(0);
    // The running record was never in the queue projection and is still in the dock.
    await expect(page.locator(`[data-ui-surface="job-dock"] [data-job-id="${first.jobId}"]`)).toBeVisible();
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
