// @vitest-environment happy-dom
// Job feed (ui-composer-jobs.md C-14; ui-design-spec.md 3.10; section 11 Phase 2
// rows `job-feed-max-50`, filters, clear completed, empty state).

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { waitUntil } from "../test/wait-for";
import { JobFeed } from "./job-feed";
import { startJobPolling } from "./job-polling";
import { jobStore } from "./job-store";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function resetStore(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
  jobStore.setOnline(true);
  jobStore.clearTransportError();
  jobStore.setLoading(false);
}

afterEach(() => {
  resetStore();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

async function renderFeed(
  chatId: number | null = 1,
  onCancel: (id: string) => void = vi.fn(),
  onRegenerate?: (id: string) => void,
): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <JobFeed
          chatId={chatId}
          onOpenJob={vi.fn()}
          onDismiss={(id) => jobStore.dismiss(id)}
          onCancel={onCancel}
          onRegenerate={onRegenerate}
        />
      </MantineProvider>,
    );
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function cards(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-ui-surface="job-card"]'));
}

async function seed(views: Parameters<typeof fakeJobView>[0][]): Promise<void> {
  const list = views.map((overrides) => fakeJobView(overrides));
  await act(async () => {
    jobStore.mergeSnapshot(list);
  });
}

describe("JobFeed", () => {
  it("renders at most 50 cards from the newest records (job-feed-max-50)", async () => {
    const views = Array.from({ length: 60 }, (_, index) => ({
      id: `job_${index}`,
      chat_id: 1,
      state: "done" as const,
      phase: "done",
    }));
    await seed(views);
    const view = await renderFeed();
    try {
      expect(cards(view.container)).toHaveLength(50);
      expect(view.container.querySelector("[data-job-count]")?.textContent).toBe("60");
      expect(view.container.querySelector("[data-job-cap]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
    // 50 Mantine cards is the feed's real ceiling (C-14: no virtualization at
    // 50). Rendering them costs seconds under the full suite's parallel load,
    // so this one assertion gets a ceiling of its own instead of a flaky
    // default timeout; the cap behaviour is what is under test, not the speed.
  }, 30_000);

  it("groups Active then Completed", async () => {
    await seed([
      { id: "job_live", chat_id: 1, state: "running", phase: "streaming" },
      { id: "job_done", chat_id: 1, state: "done", phase: "done" },
    ]);
    const view = await renderFeed();
    try {
      const active = view.container.querySelector('[data-job-group="active"]');
      const completed = view.container.querySelector('[data-job-group="completed"]');
      expect(active?.querySelectorAll('[data-ui-surface="job-card"]')).toHaveLength(1);
      expect(completed?.querySelectorAll('[data-ui-surface="job-card"]')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("filters All / Chat / Images", async () => {
    await seed([
      { id: "job_chat", chat_id: 1, kind: "reply", state: "running", phase: "streaming" },
      { id: "job_img", chat_id: 1, kind: "image", state: "done", phase: "done" },
    ]);
    const view = await renderFeed();
    try {
      expect(cards(view.container)).toHaveLength(2);
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-filter="chat"]')?.click();
      });
      expect(cards(view.container)).toHaveLength(1);
      expect(cards(view.container)[0]?.textContent).toContain("Universe reply");
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-filter="images"]')?.click();
      });
      expect(cards(view.container)).toHaveLength(1);
      expect(cards(view.container)[0]?.textContent).toContain("Image generation");
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-filter="all"]')?.click();
      });
      expect(cards(view.container)).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it("clears completed records without cancelling a live one or touching another chat", async () => {
    await seed([
      { id: "job_live", chat_id: 1, state: "running", phase: "streaming" },
      { id: "job_done", chat_id: 1, state: "done", phase: "done" },
      { id: "job_failed", chat_id: 1, state: "error", phase: "error" },
      { id: "job_other", chat_id: 2, state: "done", phase: "done" },
    ]);
    const view = await renderFeed();
    try {
      await act(async () => {
        view.container.querySelector<HTMLElement>("[data-job-clear]")?.click();
      });
      expect(cards(view.container)).toHaveLength(1);
      expect(jobStore.getState().byId.job_live?.dismissed).toBe(false);
      expect(jobStore.getState().byId.job_done?.dismissed).toBe(true);
      expect(jobStore.getState().byId.job_other?.dismissed).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("scopes to the chat plus entity images", async () => {
    await seed([
      { id: "job_other", chat_id: 2, state: "running", phase: "streaming" },
      { id: "job_entity", chat_id: 0, kind: "entity_image", state: "running", phase: "streaming" },
    ]);
    const view = await renderFeed(1);
    try {
      expect(cards(view.container)).toHaveLength(1);
      expect(cards(view.container)[0]?.textContent).toContain("Image generation");
    } finally {
      await view.unmount();
    }
  });

  it("fills its host and declares no floating width (rail-safe at 220 px)", async () => {
    const view = await renderFeed();
    try {
      const surface = view.container.querySelector<HTMLElement>('[data-ui-surface="job-feed"]');
      // The width moved to the floating stage in shell/job-surfaces.tsx; the
      // body itself must fill whatever host renders it.
      expect(surface?.style.width).toBe("100%");
      expect(surface?.style.minWidth).toBe("0");
      expect(surface?.style.width).not.toContain("clamp");
      expect(surface?.style.maxWidth).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("renders the design's empty state", async () => {
    const view = await renderFeed();
    try {
      const empty = view.container.querySelector('[data-ui-state="empty"]');
      expect(empty).not.toBeNull();
      expect(empty?.textContent).toContain("No active jobs");
      expect(empty?.textContent).toContain("Long-running generations appear here.");
      expect(view.container.querySelector("[data-job-count]")?.textContent).toBe("0");
    } finally {
      await view.unmount();
    }
  });

  it("shows the P3B loading skeleton only while an empty feed loads", async () => {
    await act(async () => {
      jobStore.setLoading(true);
    });
    const view = await renderFeed();
    try {
      const loading = view.container.querySelector('[data-ui-state="loading"]');
      expect(loading).not.toBeNull();
      expect(loading?.getAttribute("aria-label")).toBe("Loading jobs");
      expect(view.container.querySelector('[data-ui-state="empty"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps cards visible while a refresh is loading", async () => {
    await seed([{ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }]);
    await act(async () => {
      jobStore.setLoading(true);
    });
    const view = await renderFeed();
    try {
      expect(view.container.querySelector('[data-ui-state="loading"]')).toBeNull();
      expect(cards(view.container)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders the P3B ErrorBlock with Retry and retries through the active poller", async () => {
    const server = createFakeChatServer();
    server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
    vi.stubGlobal("fetch", server.fetch);
    const handle = startJobPolling({ chatId: 1, jobs: jobStore });
    await act(async () => {
      jobStore.reportTransportError("job list failed");
    });
    const view = await renderFeed();
    try {
      const error = view.container.querySelector('[data-ui-state="error"]');
      expect(error?.textContent).toContain("Jobs could not be loaded");
      expect(error?.textContent).toContain("job list failed");
      const retry = Array.from(error?.querySelectorAll("button") ?? []).find(
        (button) => (button.textContent ?? "").trim() === "Retry",
      );
      expect(retry).not.toBeUndefined();
      await act(async () => {
        retry?.click();
      });
      await waitUntil(
        () =>
          server.requests.some((request) => request.path === "/chats/1/jobs") &&
          jobStore.getState().transport?.error === null,
      );
      expect(view.container.querySelector('[data-ui-state="error"]')).toBeNull();
    } finally {
      handle.stop();
      await view.unmount();
    }
  });

  it("keeps last known cards under an out-of-date ErrorBlock", async () => {
    await seed([{ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }]);
    await act(async () => {
      jobStore.reportTransportError("job list failed");
    });
    const view = await renderFeed();
    try {
      const error = view.container.querySelector('[data-ui-state="error"]');
      expect(error?.textContent).toContain("Jobs are out of date");
      expect(error?.textContent).toContain("job list failed");
      expect(cards(view.container)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("forwards Regenerate for terminal image cards that carry chat and image ids", async () => {
    const onRegenerate = vi.fn();
    await seed([
      {
        id: "img_failed",
        chat_id: 1,
        kind: "image",
        image_id: 7,
        state: "error",
        phase: "error",
        error: "provider lost",
      },
      {
        id: "entity_done",
        chat_id: 0,
        kind: "entity_image",
        image_id: 9,
        state: "done",
        phase: "done",
      },
    ]);
    const view = await renderFeed(1, vi.fn(), onRegenerate);
    try {
      const failed = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="job-card"][data-job-id="img_failed"]',
      );
      expect(failed).not.toBeNull();
      const entity = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="job-card"][data-job-id="entity_done"]',
      );
      expect(entity?.querySelector('[data-job-action="regenerate"]')).toBeNull();
      await act(async () => {
        failed?.querySelector<HTMLElement>('[data-job-action="regenerate"]')?.click();
      });
      expect(onRegenerate).toHaveBeenCalledWith("img_failed");
      expect(onRegenerate).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("shows the offline notice and disables Stop with a visible reason", async () => {
    const onCancel = vi.fn();
    await seed([{ id: "job_live", chat_id: 1, state: "running", phase: "streaming" }]);
    await act(async () => {
      jobStore.setOnline(false);
    });
    const view = await renderFeed(1, onCancel);
    try {
      expect(view.container.querySelector('[data-ui-offline="true"]')?.textContent).toContain(
        "You are offline",
      );
      expect(view.container.querySelector("[data-job-cancel-reason]")?.textContent).toContain(
        "Offline",
      );
      const stop = view.container.querySelector<HTMLButtonElement>('[data-job-action="stop"]');
      expect(stop?.disabled).toBe(true);
      await act(async () => {
        stop?.click();
      });
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });
});
