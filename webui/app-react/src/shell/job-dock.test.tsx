// @vitest-environment happy-dom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetAnnouncer } from "../a11y/announcer";
import { AppProviders } from "../design/mantine-provider";
import { JobDockShell } from "./job-dock";
import type { JobDockShellProps } from "./job-dock";

function cards(count: number): ReactNode[] {
  return Array.from({ length: count }, (_, index) => (
    <span key={index} data-job-item={index}>
      Job {index}
    </span>
  ));
}

interface Mounted {
  container: HTMLDivElement;
  render(props: Partial<JobDockShellProps>): Promise<void>;
  unmount(): Promise<void>;
}

async function renderDock(props: Partial<JobDockShellProps> = {}): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = async (next: Partial<JobDockShellProps>): Promise<void> => {
    const full: JobDockShellProps = {
      activeCount: 0,
      worstStatus: "queued",
      items: [],
      total: 0,
      collapsed: false,
      onOpenFeed: () => {},
      ...next,
    };
    await act(async () => {
      root.render(
        <AppProviders>
          <JobDockShell {...full} />
        </AppProviders>,
      );
    });
  };
  await render(props);
  return {
    container,
    render,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function dock(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-ui-surface="job-dock"]');
}

function announced(container: HTMLElement): string {
  return (
    container.querySelector<HTMLElement>('[data-a11y-announcer="polite"]')
      ?.textContent ?? ""
  );
}

beforeEach(() => {
  resetAnnouncer();
});

describe("JobDockShell", () => {
  it("carries the surface hook and no local live region", async () => {
    const view = await renderDock();
    try {
      const surface = dock(view.container);
      expect(surface).not.toBeNull();
      // The summary text stays for copy/paste, but the app-root regions speak.
      expect(surface?.querySelector("[aria-live]")).toBeNull();
      expect(surface?.querySelector('[role="status"]')).toBeNull();
      expect(surface?.querySelector("[data-job-announcement]")?.textContent).toContain(
        "0 active jobs",
      );
    } finally {
      await view.unmount();
    }
  });

  it("announces a changed summary through the app-root announcer", async () => {
    const view = await renderDock({ activeCount: 1, items: cards(1), total: 1 });
    try {
      // The mount paints the region text; it is not an announcement.
      expect(announced(view.container)).toBe("");

      await view.render({
        activeCount: 2,
        worstStatus: "running",
        items: cards(2),
        total: 2,
      });
      expect(announced(view.container)).toBe("2 active jobs, worst status running");
    } finally {
      await view.unmount();
    }
  });

  it("renders no cards for an empty dock", async () => {
    const view = await renderDock();
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(0);
      expect(view.container.querySelector("[data-job-more]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders one card and no overflow affordance", async () => {
    const view = await renderDock({ items: cards(1), total: 1, activeCount: 1 });
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(1);
      expect(view.container.querySelector("[data-job-more]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders three cards and no overflow affordance at three jobs", async () => {
    const view = await renderDock({ items: cards(3), total: 3, activeCount: 3 });
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(3);
      expect(view.container.querySelector("[data-job-more]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("caps the expanded dock at three cards and shows +N", async () => {
    const view = await renderDock({ items: cards(50), total: 50, activeCount: 50 });
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(3);
      expect(view.container.querySelector("[data-job-more]")?.textContent).toContain("+47");
    } finally {
      await view.unmount();
    }
  });

  it("renders a collapsed pill with the count and worst status", async () => {
    const view = await renderDock({
      items: cards(50),
      total: 50,
      activeCount: 12,
      worstStatus: "failed",
      collapsed: true,
    });
    try {
      expect(view.container.querySelectorAll("[data-job-card]")).toHaveLength(0);
      expect(view.container.querySelector("[data-job-pill]")?.textContent).toContain("12");
      expect(view.container.querySelector('[data-job-status="failed"]')).not.toBeNull();
      expect(dock(view.container)?.getAttribute("data-job-dock")).toBe("collapsed");
    } finally {
      await view.unmount();
    }
  });

  it("runs the toggle callback from the labeled action", async () => {
    const onToggle = vi.fn();
    const view = await renderDock({ onToggle });
    try {
      const toggle = view.container.querySelector<HTMLElement>('[aria-label="Toggle job dock"]');
      expect(toggle).not.toBeNull();
      await act(async () => {
        toggle?.click();
      });
      expect(onToggle).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("opens the feed from the overflow affordance", async () => {
    const onOpenFeed = vi.fn();
    const view = await renderDock({ items: cards(5), total: 5, activeCount: 5, onOpenFeed });
    try {
      await act(async () => {
        view.container.querySelector<HTMLElement>("[data-job-more]")?.click();
      });
      expect(onOpenFeed).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
