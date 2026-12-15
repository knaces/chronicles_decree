// Visual gate, job-state family (ui-cutover.md 8.1, 8.2, 18 Phase 2;
// ui-design-spec.md 3.7).
//
// 14 baselines: 7 presentation states x dark/light. Names are
// scheme/job/<state>.png under e2e/__screenshots__/.
//
// Target: every baseline is the single full `JobCard` element
// `[data-ui-surface="job-card"][data-job-id="<id>"]` rendered inside the
// expanded job dock (`[data-ui-surface="job-dock"]`). The dock is the
// viewport-fixed job surface, independent of the shell-collapse defect; the
// full page is never captured. The Notifications feed/rail is not opened, and
// each test keeps the captured chat's dock to one card (queue/cancel blockers
// live in a second scratch chat) so the dock's fractional layout is constant.
//
// State production (all against the real Go server + mock provider; the job
// store is never faked in the page):
// - queued: a REST-started slow text job in a second scratch chat holds the
//   connection while its provider stream waits on the slow chat path; a
//   REST-started `[slow]` image job in the captured chat stays queued behind
//   the connection cap. A focus-triggered active-list poll merges the real
//   `JobView` and supplies `queue_position` ("Queued #1").
// - running: a REST-started `[slow]` native image job while the mock provider
//   delays the image response: server state `running`, phase `starting`, card
//   `data-ui-state="running"` with the indeterminate progress bar and the
//   `[data-job-phase-label]` "starting" badge from a polled `JobView`.
// - streaming: a REST-started slow text job after one focus-triggered poll
//   merges the server `JobView` (`state:"running"`, `phase:"streaming"`).
//   Streaming is not a `JobPresentationStatus`: the card keeps
//   `data-ui-state="running"` and presents the server `phaseLabel` as the
//   `[data-job-phase-label]` "streaming" badge (design spec 3.7 streaming
//   presentation; reachable because the server emits `phase:"streaming"` on
//   ReplyEventStart).
// - done: a normal `/image` composer job; the leading 32x32 PNG thumbnail
//   comes from the deterministic mock-provider image.
// - failed: an `/image` job whose prompt contains `[fail]` (mock provider HTTP
//   500), with the server error line in `[data-job-error]`.
// - cancelled: a REST-started `[slow]` image job queued behind a slow text
//   blocker in a second scratch chat, stopped through its card Stop action
//   (the queued cancel path emits `cancelled` + `job_done` without an
//   `image_error`, so the state is deterministic). Running-image cancel
//   hardening (the server suppresses `image_error` on cancel and the reducer
//   keeps terminal cancelled/done records from regressing) is covered by
//   server and reducer unit tests; no expected-fail E2E test lives here.
// - paused: derived by `jobStatusLabel` from `network_issue` on a live job.
//   The real server path is used: a REST-seeded failing image job sets the
//   process-wide adaptive pool `NetworkIssue`, then the live slow text job
//   view carries `network_issue:true` (no route mocking).
//
// Determinism: slow text jobs use the mock provider's `?chunks=&delay=` query
// via the connection's `params.chat.path` (restored in `finally`). Card
// elapsed labels are pinned with `page.clock.setFixedTime` for polled live
// cards; terminal cards are captured only when their server-derived elapsed
// label reads "0s" (a fresh job is retried otherwise). Every test uses a
// scratch chat deleted in `finally`; the connection config and theme row are
// restored, and a successful warmup image job clears the process-wide pool
// flag when a test dirtied it.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { skipUnlessFixture, shot, waitForVisualReady } from "./lib/visual";
import type { ColorScheme } from "./lib/visual";
import { sendComposerCommand } from "./lib/panels";
import {
  dismissCard,
  elapsedText,
  expectDockCard,
  fixClockAt,
  mergeActiveJob,
  openJobHarness,
  startRawImageJob,
  startTextJob,
  waitForJobView,
} from "./lib/visual-jobs";

test.use({
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce",
});

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const SCHEMES = ["dark", "light"] as const satisfies readonly ColorScheme[];
const MAX_ATTEMPTS = 8;

async function capture(page: Page, card: Parameters<typeof shot>[0], name: string): Promise<void> {
  await waitForVisualReady(page);
  await shot(card, name);
}

async function sendImageJob(page: Page, prompt: string): Promise<string> {
  const result = await sendComposerCommand(page, `/image ${prompt}`);
  expect(result.status).toBe(202);
  const jobId = result.body.job?.id;
  expect(jobId).toBeTruthy();
  return jobId as string;
}

for (const scheme of SCHEMES) {
  test(`@visual job queued ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual queued ${scheme}`,
      scheme,
      slowChat: true,
      cleanPool: true,
    });
    try {
      // The blocker lives in a second scratch chat so the captured chat's dock
      // holds only the target card (stable single-card layout).
      const blockerChat = await h.createExtraChat(`Visual queued blocker ${scheme}`);
      const blocker = await startTextJob(server, blockerChat, "Visual queued blocker");
      h.trackJob(blockerChat, blocker.id);
      await waitForJobView(server, blockerChat, blocker.id, (job) => job.state === "running");

      const job = await startRawImageJob(server, h.chatId, "[slow] Visual queued baseline");
      h.jobIds.push(job.id);
      expect(job.state).toBe("queued");

      await fixClockAt(page, job.created_at);
      await mergeActiveJob(page, h.chatId, job.id);
      const card = await expectDockCard(page, job.id);
      await expect(card).toHaveAttribute("data-ui-state", "queued");
      await expect(card.locator("[data-job-queue]")).toHaveText(/^Queued #1$/);
      await expect(card.locator("[data-job-elapsed]")).toHaveText("0s");
      await expect(card.locator("[data-job-phase-label]")).toHaveCount(0);
      await capture(page, card, `${scheme}/job/queued.png`);
    } finally {
      await h.dispose();
    }
  });

  test(`@visual job running ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual running ${scheme}`,
      scheme,
      cleanPool: true,
      clearPoolOnDispose: true,
    });
    try {
      const job = await startRawImageJob(server, h.chatId, "[slow] Visual running baseline");
      h.jobIds.push(job.id);
      const view = await waitForJobView(
        server,
        h.chatId,
        job.id,
        (current) => current.state === "running" && current.phase === "starting",
      );
      await fixClockAt(page, view.started_at ?? view.created_at);
      await mergeActiveJob(page, h.chatId, job.id);
      const card = await expectDockCard(page, job.id);
      await expect(card).toHaveAttribute("data-ui-state", "running");
      await expect(card.locator("[data-job-phase-label]")).toHaveText("starting");
      await expect(card.locator("[data-job-progress]")).toHaveCount(1);
      await expect(card.locator("[data-job-elapsed]")).toHaveText("0s");
      await capture(page, card, `${scheme}/job/running.png`);
    } finally {
      await h.dispose();
    }
  });

  test(`@visual job streaming ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual streaming ${scheme}`,
      scheme,
      slowChat: true,
      cleanPool: true,
    });
    try {
      const job = await startTextJob(server, h.chatId, "Visual streaming baseline");
      h.jobIds.push(job.id);
      const view = await waitForJobView(
        server,
        h.chatId,
        job.id,
        (current) => current.state === "running" && current.phase === "streaming",
      );
      await fixClockAt(page, view.started_at ?? view.created_at);
      await mergeActiveJob(page, h.chatId, job.id);
      const card = await expectDockCard(page, job.id);
      await expect(card).toHaveAttribute("data-ui-state", "running");
      await expect(card.locator("[data-job-phase-label]")).toHaveText("streaming");
      await expect(card.locator("[data-job-progress]")).toHaveCount(1);
      await expect(card.locator("[data-job-elapsed]")).toHaveText("0s");
      await expect(card.locator("[data-job-excerpt]")).toHaveCount(0);
      await capture(page, card, `${scheme}/job/streaming.png`);
    } finally {
      await h.dispose();
    }
  });

  test(`@visual job paused ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual paused ${scheme}`,
      scheme,
      slowChat: true,
      cleanPool: true,
      seedNetworkIssue: true,
      clearPoolOnDispose: true,
    });
    try {
      const job = await startTextJob(server, h.chatId, "Visual paused baseline");
      h.jobIds.push(job.id);
      const view = await waitForJobView(
        server,
        h.chatId,
        job.id,
        (current) => current.state === "running" && current.phase === "streaming",
      );
      await fixClockAt(page, view.started_at ?? view.created_at);
      await mergeActiveJob(page, h.chatId, job.id);
      const card = await expectDockCard(page, job.id);
      await expect(card).toHaveAttribute("data-ui-state", "paused");
      await expect(card.locator("[data-job-progress]")).toHaveCount(1);
      await expect(card.locator("[data-job-paused]")).toHaveText("Waiting for connection");
      await expect(card.locator("[data-job-phase-label]")).toHaveText("streaming");
      await expect(card.locator("[data-job-elapsed]")).toHaveText("0s");
      await capture(page, card, `${scheme}/job/paused.png`);
    } finally {
      await h.dispose();
    }
  });

  test(`@visual job done ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual done ${scheme}`,
      scheme,
    });
    try {
      let captured = false;
      for (let attempt = 0; attempt < MAX_ATTEMPTS && !captured; attempt += 1) {
        const jobId = await sendImageJob(page, "Visual done baseline");
        h.jobIds.push(jobId);
        const card = await expectDockCard(page, jobId);
        await expect(card).toHaveAttribute("data-ui-state", "done", { timeout: 15_000 });
        await expect(card.locator("[data-job-thumbnail]")).toHaveCount(1);
        await expect(card.locator("[data-job-phase-label]")).toHaveCount(0);
        if ((await elapsedText(card)) === "0s") {
          await capture(page, card, `${scheme}/job/done.png`);
          captured = true;
          break;
        }
        await dismissCard(card);
      }
      expect(captured, "done baseline card captured with a stable elapsed label").toBe(true);
    } finally {
      await h.dispose();
    }
  });

  test(`@visual job failed ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual failed ${scheme}`,
      scheme,
      clearPoolOnDispose: true,
    });
    try {
      let captured = false;
      for (let attempt = 0; attempt < MAX_ATTEMPTS && !captured; attempt += 1) {
        const jobId = await sendImageJob(page, "[fail] Visual failed baseline");
        h.jobIds.push(jobId);
        const card = await expectDockCard(page, jobId);
        await expect(card).toHaveAttribute("data-ui-state", "failed", { timeout: 15_000 });
        const error = card.locator("[data-job-error]");
        await expect(error).not.toBeEmpty();
        await expect(error).toContainText(/provider status 500|e2e forced failure/);
        await expect(card.locator("[data-job-phase-label]")).toHaveText("error");
        // No job-level Retry exists in production; the failed image card now
        // also offers Regenerate, so the terminal image baselines change.
        await expect(card.locator('[data-job-action="retry"]')).toHaveCount(0);
        if ((await elapsedText(card)) === "0s") {
          await capture(page, card, `${scheme}/job/failed.png`);
          captured = true;
          break;
        }
        await dismissCard(card);
      }
      expect(captured, "failed baseline card captured with a stable elapsed label").toBe(true);
    } finally {
      await h.dispose();
    }
  });

  test(`@visual job cancelled ${scheme}`, async ({ page, server, fixtureMeta }) => {
    const h = await openJobHarness(page, server, fixtureMeta, {
      name: `Visual cancelled ${scheme}`,
      scheme,
      slowChat: true,
      cleanPool: true,
      clearPoolOnDispose: true,
    });
    try {
      const blockerChat = await h.createExtraChat(`Visual cancelled blocker ${scheme}`);
      const blocker = await startTextJob(server, blockerChat, "Visual cancelled blocker");
      h.trackJob(blockerChat, blocker.id);
      await waitForJobView(server, blockerChat, blocker.id, (job) => job.state === "running");

      let captured = false;
      for (let attempt = 0; attempt < MAX_ATTEMPTS && !captured; attempt += 1) {
        const job = await startRawImageJob(
          server,
          h.chatId,
          "[slow] Visual cancelled baseline",
        );
        h.jobIds.push(job.id);
        await mergeActiveJob(page, h.chatId, job.id);
        const card = await expectDockCard(page, job.id);
        await expect(card).toHaveAttribute("data-ui-state", "queued");
        const stop = card.locator('[data-job-action="stop"]');
        await expect(stop).toHaveCount(1);
        await stop.evaluate((element) => (element as HTMLElement).click());
        await expect(card).toHaveAttribute("data-ui-state", "cancelled", { timeout: 10_000 });
        if ((await elapsedText(card)) === "0s") {
          await expect(card.locator("[data-job-phase-label]")).toHaveCount(0);
          await capture(page, card, `${scheme}/job/cancelled.png`);
          captured = true;
          break;
        }
        await dismissCard(card);
      }
      expect(captured, "cancelled baseline card captured with a stable elapsed label").toBe(true);
    } finally {
      await h.dispose();
    }
  });
}

// ui-cutover.md 8.2 canonical scheme baseline: the `running` job card in the
// contrast scheme (same production/cleanup/settle as the dark/light running
// tests above).
test("@visual job running contrast", async ({ page, server, fixtureMeta }) => {
  const h = await openJobHarness(page, server, fixtureMeta, {
    name: "Visual running contrast",
    scheme: "contrast",
    cleanPool: true,
    clearPoolOnDispose: true,
  });
  try {
    const job = await startRawImageJob(server, h.chatId, "[slow] Visual running baseline");
    h.jobIds.push(job.id);
    const view = await waitForJobView(
      server,
      h.chatId,
      job.id,
      (current) => current.state === "running" && current.phase === "starting",
    );
    await fixClockAt(page, view.started_at ?? view.created_at);
    await mergeActiveJob(page, h.chatId, job.id);
    const card = await expectDockCard(page, job.id);
    await expect(card).toHaveAttribute("data-ui-state", "running");
    await expect(card.locator("[data-job-phase-label]")).toHaveText("starting");
    await expect(card.locator("[data-job-progress]")).toHaveCount(1);
    await expect(card.locator("[data-job-elapsed]")).toHaveText("0s");
    await capture(page, card, "contrast/job/running.png");
  } finally {
    await h.dispose();
  }
});

// Running-image cancel hardening: the server suppresses `image_error` on a
// cancelled context, and `jobs/job-reducer.ts` keeps a terminal `cancelled` or
// `done` record from regressing on late `error`/`image_error` frames. That is
// covered by server and reducer unit tests; the cancelled baseline above keeps
// the deterministic queued-cancel path and no expected-fail E2E test is needed.
