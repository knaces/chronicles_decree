// @vitest-environment happy-dom
// Job terminal announcements (P5 Phase 6): a silent seed scan for restored
// records, one announcement per newly seen terminal phase, no re-announcement
// after dismissal, and no coupling to the toast bridge's memory.

import { Fragment, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCE_DEDUPE_MS,
  AnnounceHost,
  announce,
  resetAnnouncer,
} from "../a11y/announcer";
import { fakeJobView } from "../test/job-fixtures";
import { jobStore } from "./job-store";
import { useJobAnnouncements } from "./job-announcements";

const SRC_DIR = [
  join(process.cwd(), "src"),
  join(process.cwd(), "app-react", "src"),
].find((candidate) => existsSync(join(candidate, "jobs", "job-store.ts"))) as string;

function Probe(): null {
  useJobAnnouncements();
  return null;
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mountProbe(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        Fragment,
        null,
        createElement(AnnounceHost),
        createElement(Probe),
      ),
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

function text(container: HTMLElement, politeness: "polite" | "assertive"): string {
  return (
    container.querySelector<HTMLElement>(`[data-a11y-announcer="${politeness}"]`)
      ?.textContent ?? ""
  );
}

function removeAll(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
}

async function merge(
  views: Parameters<typeof fakeJobView>[0][],
): Promise<void> {
  await act(async () => {
    jobStore.mergeSnapshot(views.map((overrides) => fakeJobView(overrides)));
  });
}

describe("useJobAnnouncements", () => {
  beforeEach(() => {
    resetAnnouncer();
    removeAll();
  });

  afterEach(() => {
    vi.useRealTimers();
    removeAll();
    document.body.innerHTML = "";
  });

  it("seeds the first scan without announcing restored records", async () => {
    await merge([
      { id: "job_done", chat_id: 1, state: "done", phase: "done" },
      { id: "job_failed", chat_id: 1, state: "error", phase: "error", error: "boom" },
    ]);
    const view = await mountProbe();
    try {
      expect(text(view.container, "polite")).toBe("");
      expect(text(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("announces each newly seen terminal phase once", async () => {
    const view = await mountProbe();
    try {
      await merge([{ id: "job_done", chat_id: 1, state: "done", phase: "done" }]);
      expect(text(view.container, "polite")).toBe("Job complete: Universe reply");

      await merge([
        {
          id: "job_failed",
          chat_id: 1,
          state: "error",
          phase: "error",
          error: "boom",
        },
      ]);
      expect(text(view.container, "assertive")).toBe("Job failed: Universe reply");

      await merge([
        { id: "job_cancelled", chat_id: 1, state: "cancelled", phase: "cancelled" },
      ]);
      expect(text(view.container, "polite")).toBe("Job cancelled: Universe reply");
    } finally {
      await view.unmount();
    }
  });

  it("does not re-announce after a dismissal, even past the dedupe window", async () => {
    const view = await mountProbe();
    try {
      await merge([{ id: "job_done", chat_id: 1, state: "done", phase: "done" }]);
      expect(text(view.container, "polite")).toBe("Job complete: Universe reply");

      vi.useFakeTimers({ toFake: ["Date"] });
      const now = Date.now();
      vi.setSystemTime(now);
      // A sentinel makes a re-announcement visible instead of identical text.
      await act(async () => {
        announce("Sentinel", { key: "sentinel" });
      });
      expect(text(view.container, "polite")).toBe("Sentinel");

      vi.setSystemTime(now + ANNOUNCE_DEDUPE_MS + 1);
      // The dismissal is a store pass over a terminal record already seen.
      await act(async () => {
        jobStore.dismiss("job_done");
      });
      expect(text(view.container, "polite")).toBe("Sentinel");
    } finally {
      await view.unmount();
    }
  });

  it("keeps its memory separate from the toast bridge", () => {
    const source = readFileSync(
      join(SRC_DIR, "jobs", "job-announcements.ts"),
      "utf8",
    );
    expect(source).not.toContain("job-toasts");
  });
});
