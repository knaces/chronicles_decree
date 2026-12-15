// @vitest-environment happy-dom
// useJobPolling transport health: navigator.onLine is read into the one job
// store on mount and follows online/offline/visibilitychange; one cleanup
// removes the document listeners.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJobStore } from "./job-store";
import type { JobStore } from "./job-store";
import { selectTransport } from "./job-selectors";
import { useJobPolling } from "./job-polling";

function setOnline(value: boolean): void {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => value });
}

function Probe({ jobs }: { jobs: JobStore }): null {
  useJobPolling(null, { jobs });
  return null;
}

async function mountProbe(jobs: JobStore) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Probe jobs={jobs} />);
  });
  return {
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("useJobPolling transport health", () => {
  beforeEach(() => {
    setOnline(true);
  });

  afterEach(() => {
    setOnline(true);
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("reads navigator.onLine on mount and follows online/offline/visibilitychange", async () => {
    const jobs = createJobStore();
    setOnline(false);
    const view = await mountProbe(jobs);
    try {
      expect(selectTransport(jobs.getState()).online).toBe(false);

      setOnline(true);
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      expect(selectTransport(jobs.getState()).online).toBe(true);

      setOnline(false);
      await act(async () => {
        window.dispatchEvent(new Event("offline"));
      });
      expect(selectTransport(jobs.getState()).online).toBe(false);

      setOnline(true);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(selectTransport(jobs.getState()).online).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("removes every document listener on unmount", async () => {
    const jobs = createJobStore();
    const view = await mountProbe(jobs);
    const removedWindow = vi.spyOn(window, "removeEventListener");
    const removedDocument = vi.spyOn(document, "removeEventListener");
    await view.unmount();
    const windowNames = removedWindow.mock.calls.map((call) => String(call[0]));
    const documentNames = removedDocument.mock.calls.map((call) => String(call[0]));
    expect(windowNames).toEqual(expect.arrayContaining(["online", "offline"]));
    expect(documentNames).toEqual(expect.arrayContaining(["visibilitychange"]));
  });
});
