// @vitest-environment happy-dom
// Job dock adapter (ui-composer-jobs.md C-14, P2-9; section 11 Phase 2 rows
// `job-dock-3-plus-n`, `job-dock-collapsed-pill`).

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { fakeJobView } from "../test/job-fixtures";
import { jobDockItems, useJobDock } from "./job-dock-items";
import type { JobDockHandlers } from "./job-dock-items";
import { jobStore } from "./job-store";
import { toJobRecord } from "./job-types";
import type { JobRecord } from "./job-types";
import { JobDockShell } from "../shell/job-dock";

const HANDLERS: JobDockHandlers = {
  onOpen: () => {},
  onCancel: () => {},
  onDismiss: () => {},
};

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function resetStore(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
}

afterEach(() => {
  resetStore();
  document.body.innerHTML = "";
});

async function seed(views: Parameters<typeof fakeJobView>[0][]): Promise<void> {
  await act(async () => {
    jobStore.mergeSnapshot(views.map((overrides) => fakeJobView(overrides)));
  });
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{element}</MantineProvider>);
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

function DockHarness({ chatId, collapsed }: { chatId: number | null; collapsed: boolean }) {
  const dock = useJobDock(chatId, HANDLERS);
  return (
    <JobDockShell
      {...dock}
      collapsed={collapsed}
      onToggle={() => {}}
      onOpenFeed={() => {}}
    />
  );
}

function ItemsHarness({ records }: { records: JobRecord[] }) {
  return <>{jobDockItems(records, HANDLERS)}</>;
}

describe("jobDockItems", () => {
  it("maps one task card per record and nothing for an empty list", async () => {
    expect(jobDockItems([], HANDLERS)).toHaveLength(0);

    const records = [toJobRecord(fakeJobView({ id: "job_a" })), toJobRecord(fakeJobView({ id: "job_b" }))];
    const view = await mount(<ItemsHarness records={records} />);
    try {
      expect(view.container.querySelectorAll('[data-ui-surface="job-card"]')).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it("forwards onRegenerate from a terminal image card", async () => {
    const onRegenerate = vi.fn();
    const records = [
      toJobRecord(
        fakeJobView({
          id: "job_img",
          kind: "image",
          image_id: 7,
          state: "error",
          phase: "error",
          error: "provider lost",
        }),
      ),
    ];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MantineProvider>
          {jobDockItems(records, { ...HANDLERS, onRegenerate })}
        </MantineProvider>,
      );
    });
    try {
      await act(async () => {
        container.querySelector<HTMLElement>('[data-job-action="regenerate"]')?.click();
      });
      expect(onRegenerate).toHaveBeenCalledWith("job_img");
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe("useJobDock", () => {
  it("returns three cards, the true total, and the live count (job-dock-3-plus-n)", async () => {
    await seed([
      { id: "job_live_1", chat_id: 1, state: "running", phase: "streaming" },
      { id: "job_live_2", chat_id: 1, state: "queued", phase: "queued" },
      { id: "job_done_1", chat_id: 1, state: "done", phase: "done" },
      { id: "job_done_2", chat_id: 1, state: "done", phase: "done" },
      { id: "job_done_3", chat_id: 1, state: "done", phase: "done" },
    ]);
    const view = await mount(<DockHarness chatId={1} collapsed={false} />);
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(3);
      expect(view.container.querySelector("[data-job-more]")?.textContent).toBe("+2");
      expect(view.container.querySelector("[data-job-status]")?.getAttribute("data-job-status")).toBe(
        "running",
      );
    } finally {
      await view.unmount();
    }
  });

  it("reports the pill count and worst status while collapsed (job-dock-collapsed-pill)", async () => {
    await seed([
      { id: "job_live_1", chat_id: 1, state: "running", phase: "streaming" },
      { id: "job_live_2", chat_id: 1, state: "queued", phase: "queued" },
      { id: "job_done_1", chat_id: 1, state: "done", phase: "done" },
    ]);
    const view = await mount(<DockHarness chatId={1} collapsed />);
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(0);
      expect(view.container.querySelector("[data-job-pill]")?.textContent).toBe("2");
      expect(view.container.querySelector('[data-job-status="running"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("never re-derives the dock status: cancelled reads done, paused reads running", async () => {
    await seed([
      { id: "job_cancel", chat_id: 1, state: "cancelled", phase: "cancelled" },
      { id: "job_paused", chat_id: 1, state: "running", phase: "streaming", retry_after: 9 },
    ]);
    const view = await mount(<DockHarness chatId={1} collapsed />);
    try {
      expect(view.container.querySelector('[data-job-status="running"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }

    resetStore();
    await seed([{ id: "job_cancel", chat_id: 1, state: "cancelled", phase: "cancelled" }]);
    const done = await mount(<DockHarness chatId={1} collapsed />);
    try {
      expect(done.container.querySelector('[data-job-status="done"]')).not.toBeNull();
    } finally {
      await done.unmount();
    }
  });

  it("scopes to the chat plus entity images", async () => {
    await seed([
      { id: "job_other", chat_id: 2, state: "running", phase: "streaming" },
      { id: "job_entity", chat_id: 0, kind: "entity_image", state: "running", phase: "streaming" },
    ]);
    const view = await mount(<DockHarness chatId={1} collapsed={false} />);
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});
