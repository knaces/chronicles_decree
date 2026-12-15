// @vitest-environment happy-dom
// Reply lifecycle announcements (P5 Phase 6): the four edges, silence on
// idle -> idle, no completion after a terminal failure, and a mount over a
// settled record that announces nothing.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnnounceHost, resetAnnouncer } from "../../a11y/announcer";
import { jobStore } from "../../jobs/job-store";
import { fakeJobView } from "../../test/job-fixtures";
import { useReplyAnnouncements } from "./reply-announcements";

// Later than any provisional attempt's `createdAt` (seconds since epoch), so a
// merged terminal record is the newest terminal the projection reports.
const LATER = 2_000_000_000;

function Probe({ chatId }: { chatId: number | null }): null {
  useReplyAnnouncements(chatId);
  return null;
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mountProbe(chatId: number | null): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <>
        <AnnounceHost />
        <Probe chatId={chatId} />
      </>,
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

describe("useReplyAnnouncements", () => {
  beforeEach(() => {
    resetAnnouncer();
  });

  afterEach(() => {
    removeAll();
    document.body.innerHTML = "";
  });

  it("announces generating, complete, stopped, and failed in order", async () => {
    const view = await mountProbe(1);
    try {
      expect(text(view.container, "polite")).toBe("");

      await act(async () => {
        jobStore.openAttempt({ requestId: "req-a", chatId: 1, kind: "reply", text: "hi" });
      });
      expect(text(view.container, "polite")).toBe("Universe is generating");

      // queued -> running is the same active state: it stays silent.
      await act(async () => {
        jobStore.acceptAttempt(
          "req-a",
          fakeJobView({ id: "job_a", chat_id: 1, state: "running", phase: "streaming" }),
        );
      });
      expect(text(view.container, "polite")).toBe("Universe is generating");

      await merge([
        { id: "job_a", chat_id: 1, state: "done", phase: "done", created_at: LATER },
      ]);
      expect(text(view.container, "polite")).toBe("Reply complete");

      await merge([
        { id: "job_b", chat_id: 1, state: "cancelled", phase: "cancelled", created_at: LATER + 1 },
      ]);
      expect(text(view.container, "polite")).toBe("Generation stopped");

      await merge([
        {
          id: "job_c",
          chat_id: 1,
          state: "error",
          phase: "error",
          error: "boom",
          created_at: LATER + 2,
        },
      ]);
      expect(text(view.container, "assertive")).toBe("Generation failed: boom");
      // The polite region keeps the last polite edge; an error is assertive.
      expect(text(view.container, "polite")).toBe("Generation stopped");
    } finally {
      await view.unmount();
    }
  });

  it("stays silent when the phase does not change", async () => {
    const view = await mountProbe(1);
    try {
      // An unrelated chat's record re-renders the hook while chat 1 stays idle.
      await merge([
        { id: "job_other", chat_id: 2, state: "running", phase: "streaming", created_at: LATER },
      ]);
      expect(text(view.container, "polite")).toBe("");
      expect(text(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("never reports completion after a cancellation or an error", async () => {
    const view = await mountProbe(1);
    try {
      await merge([
        { id: "job_c", chat_id: 1, state: "cancelled", phase: "cancelled", created_at: LATER },
      ]);
      expect(text(view.container, "polite")).toBe("Generation stopped");

      // Removing the terminal record collapses the projection to idle, but an
      // idle after a terminal failure is not a completed reply.
      await act(async () => {
        jobStore.remove("job_c");
      });
      expect(text(view.container, "polite")).toBe("Generation stopped");

      await merge([
        {
          id: "job_e",
          chat_id: 1,
          state: "error",
          phase: "error",
          error: "provider unavailable",
          created_at: LATER + 1,
        },
      ]);
      expect(text(view.container, "assertive")).toBe(
        "Generation failed: provider unavailable",
      );

      await act(async () => {
        jobStore.remove("job_e");
      });
      expect(text(view.container, "assertive")).toBe(
        "Generation failed: provider unavailable",
      );
      expect(text(view.container, "polite")).toBe("Generation stopped");
    } finally {
      await view.unmount();
    }
  });

  it("announces nothing when it mounts over a settled record", async () => {
    await merge([
      { id: "job_done", chat_id: 1, state: "done", phase: "done", created_at: LATER },
    ]);
    const view = await mountProbe(1);
    try {
      expect(text(view.container, "polite")).toBe("");
      expect(text(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("treats a null chat as idle without announcing", async () => {
    const view = await mountProbe(null);
    try {
      await merge([
        {
          id: "job_e",
          chat_id: 1,
          state: "error",
          phase: "error",
          error: "boom",
          created_at: LATER,
        },
      ]);
      expect(text(view.container, "polite")).toBe("");
      expect(text(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });
});
