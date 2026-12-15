// @vitest-environment happy-dom
// Job surfaces mount (ui-composer-jobs.md P2-8, C-12, C-14; section 11 Phase 2
// row `shell/job-surfaces`: polling mounts and stops, the dock reads the one
// store, `data-ui-surface="job-dock"`).

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { jobStore } from "../jobs/job-store";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { FEED_STAGE_STYLE, JobSurfaces } from "./job-surfaces";
import type { JobSurfacesProps } from "./job-surfaces";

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

function stubServer() {
  const server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  server.route("/chats/1/jobs", () => ({ body: { jobs: [] } }));
  return server;
}

async function seed(views: Parameters<typeof fakeJobView>[0][]): Promise<void> {
  await act(async () => {
    jobStore.mergeSnapshot(views.map((overrides) => fakeJobView(overrides)));
  });
}

async function mountSurfaces(props: Partial<JobSurfacesProps> = {}): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const element: ReactElement = <JobSurfaces chatId={1} {...props} />;
  await act(async () => {
    root.render(<AppProviders>{element}</AppProviders>);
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

afterEach(() => {
  resetStore();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("JobSurfaces", () => {
  it("mounts the dock from the one store", async () => {
    stubServer();
    await seed([
      {
        id: "job_done",
        chat_id: 1,
        state: "done",
        phase: "done",
        prompt_text: "Write the letter",
      },
    ]);
    const view = await mountSurfaces();
    try {
      const dock = view.container.querySelector('[data-ui-surface="job-dock"]');
      expect(dock).not.toBeNull();
      const card = dock?.querySelector('[data-ui-surface="job-card"]');
      expect(card?.getAttribute("data-ui-state")).toBe("done");
      expect(card?.textContent).toContain("Universe reply");
      expect(card?.textContent).toContain("Write the letter");
    } finally {
      await view.unmount();
    }
  });

  it("starts the single poller on focus and stops it on unmount", async () => {
    const server = stubServer();
    const view = await mountSurfaces();
    try {
      expect(server.requests).toHaveLength(0);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await vi.waitFor(() => expect(server.requests).toHaveLength(1));
      expect(server.requests[0]?.path).toBe("/chats/1/jobs");
      expect(server.requests[0]?.search).toBe("?state=active");
    } finally {
      await view.unmount();
    }

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(server.requests).toHaveLength(1);
  });

  it("mounts the feed when the host supplies no feed route", async () => {
    stubServer();
    await seed([{ id: "job_done", chat_id: 1, state: "done", phase: "done" }]);
    const view = await mountSurfaces();
    try {
      expect(view.container.querySelector('[data-ui-surface="job-feed"]')).toBeNull();
      const openFeed = Array.from(view.container.querySelectorAll<HTMLElement>("button")).find(
        (button) => button.textContent === "Open job feed",
      );
      expect(openFeed).not.toBeUndefined();
      await act(async () => {
        openFeed?.click();
      });
      expect(view.container.querySelector('[data-ui-surface="job-feed"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("routes the feed to the host when onOpenFeed exists", async () => {
    stubServer();
    await seed([{ id: "job_done", chat_id: 1, state: "done", phase: "done" }]);
    const onOpenFeed = vi.fn();
    const view = await mountSurfaces({ onOpenFeed });
    try {
      const openFeed = Array.from(view.container.querySelectorAll<HTMLElement>("button")).find(
        (button) => button.textContent === "Open job feed",
      );
      await act(async () => {
        openFeed?.click();
      });
      expect(onOpenFeed).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector('[data-ui-surface="job-feed"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("floats the feed at the stage's width, not the feed's own", async () => {
    stubServer();
    await seed([{ id: "job_done", chat_id: 1, state: "done", phase: "done" }]);
    const view = await mountSurfaces();
    try {
      const openFeed = Array.from(view.container.querySelectorAll<HTMLElement>("button")).find(
        (button) => button.textContent === "Open job feed",
      );
      await act(async () => {
        openFeed?.click();
      });
      // The 18-26 rem clamp moved here from `JobFeed` (which now fills its
      // host), so the floating feed's appearance is unchanged. happy-dom drops
      // `clamp()` from `element.style.width`, so the value is asserted on the
      // exported style the stage applies, and the DOM proves the stage is the
      // fixed host that owns it.
      expect(String(FEED_STAGE_STYLE.width)).toMatch(/^clamp\(/);
      const stage = view.container.querySelector<HTMLElement>("[data-job-feed-stage]");
      expect(stage?.style.position).toBe("fixed");
      expect(stage?.parentElement).toBe(view.container);
      const surface = stage?.querySelector<HTMLElement>('[data-ui-surface="job-feed"]');
      expect(surface?.parentElement).toBe(stage);
      expect(surface?.style.width).toBe("100%");
      expect(surface?.style.minWidth).toBe("0");
      expect(surface?.style.width).not.toContain("clamp");
      // The dock keeps its own, separately specified width (its own style).
      const dock = view.container.querySelector<HTMLElement>('[data-ui-surface="job-dock"]');
      expect(dock?.style.position).toBe("fixed");
    } finally {
      await view.unmount();
    }
  });

  it("passes the job id to onOpenJob from a dock card", async () => {
    stubServer();
    await seed([{ id: "job_done", chat_id: 1, state: "done", phase: "done" }]);
    const onOpenJob = vi.fn();
    const view = await mountSurfaces({ onOpenJob });
    try {
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-job-action="open"]')?.click();
      });
      expect(onOpenJob).toHaveBeenCalledWith("job_done");
    } finally {
      await view.unmount();
    }
  });

  it("shares the image Regenerate handler across the dock and floating feed", async () => {
    const server = stubServer();
    const returned = fakeJobView({
      id: "job_new",
      chat_id: 1,
      kind: "image",
      image_id: 8,
      state: "queued",
      phase: "queued",
      created_at: 1_700_000_500,
    });
    server.route("/chats/1/images/7/regenerate", () => ({
      status: 202,
      body: { image: { id: 8 }, job: returned },
    }));
    await seed([
      {
        id: "job_img",
        chat_id: 1,
        kind: "image",
        image_id: 7,
        state: "error",
        phase: "error",
        error: "provider lost",
        created_at: 1_700_000_100,
      },
    ]);
    const view = await mountSurfaces();
    try {
      const dockRegenerate = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="job-dock"] [data-job-action="regenerate"]',
      );
      expect(dockRegenerate).not.toBeNull();
      const openFeed = Array.from(view.container.querySelectorAll<HTMLElement>("button")).find(
        (button) => button.textContent === "Open job feed",
      );
      await act(async () => {
        openFeed?.click();
      });
      const feedRegenerate = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="job-feed"] [data-job-action="regenerate"]',
      );
      expect(feedRegenerate).not.toBeNull();

      await act(async () => {
        dockRegenerate?.click();
      });
      await vi.waitFor(() =>
        expect(
          server.requests.some(
            (request) =>
              request.path === "/chats/1/images/7/regenerate" && request.method === "POST",
          ),
        ).toBe(true),
      );
      const post = server.requests.find(
        (request) => request.path === "/chats/1/images/7/regenerate",
      );
      expect(post?.body).toEqual({});
      await vi.waitFor(() => expect(jobStore.getState().byId.job_new).toBeDefined());
    } finally {
      await view.unmount();
    }
  });
});
