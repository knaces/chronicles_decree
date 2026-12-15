// @vitest-environment happy-dom
// One 409 vocabulary (ui-editor-shell.md 4.10, E-18, A-12): both server shapes
// normalize to the same `DraftConflict`, and the Alert always offers Reload as
// the safe default with Overwrite as the deliberate second choice.

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { UiStateConflictError } from "../host/ui-state-client";
import type { Row } from "../host/ui-state-client";
import { AppProviders } from "../design/mantine-provider";
import { channelLabel, ConflictAlert, normalizeConflict } from "./conflict";
import type { DraftConflict } from "./conflict";

function row(value: unknown, revision: number): Row {
  return {
    namespace: "theme",
    key: "active",
    scope: "ui",
    revision,
    schemaVersion: 2,
    updatedAt: 500,
    bytes: 40,
    value,
  };
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AppProviders>{node}</AppProviders>);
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

describe("normalizeConflict", () => {
  it("maps a UiStateConflictError to the row value and the revision token", () => {
    const error = new UiStateConflictError("theme row changed", row({ activeId: "night" }, 7));
    expect(normalizeConflict("appearance", error)).toEqual({
      channelId: "appearance",
      message: "theme row changed",
      current: { activeId: "night" },
      currentToken: "7",
    });
  });

  it("maps both A-12 codes to the same conflict shape", () => {
    const conflict: DraftConflict | null = normalizeConflict("history", {
      code: "conflict",
      current: { updatedAt: "2026-12-13T10:00:00.123456789Z", value: { pull: 5 } },
    });
    const updatedAtConflict = normalizeConflict("history", {
      code: "updatedAt_conflict",
      current: { updated_at: "2026-12-13T10:00:00.987654321Z", pull: 6 },
    });
    expect(conflict).toMatchObject({
      channelId: "history",
      current: { pull: 5 },
      currentToken: "2026-12-13T10:00:00.123456789Z",
    });
    expect(conflict?.message).toBe("This item was changed in another window.");
    expect(updatedAtConflict).toMatchObject({
      channelId: "history",
      current: { updated_at: "2026-12-13T10:00:00.987654321Z", pull: 6 },
      currentToken: "2026-12-13T10:00:00.987654321Z",
    });
  });

  it("maps a tokenless A-12 row to the empty token", () => {
    expect(
      normalizeConflict("history", { code: "conflict", current: { value: { pull: 5 } } }),
    ).toMatchObject({ current: { pull: 5 }, currentToken: "" });
  });

  it("returns null for every non-conflict error", () => {
    expect(normalizeConflict("history", new Error("network down"))).toBeNull();
    expect(normalizeConflict("history", { code: "ui_state_limit" })).toBeNull();
    expect(normalizeConflict("history", { code: "ui_state_too_large" })).toBeNull();
    expect(normalizeConflict("history", null)).toBeNull();
    expect(normalizeConflict("history", undefined)).toBeNull();
    expect(normalizeConflict("history", "409")).toBeNull();
  });
});

describe("channelLabel", () => {
  it("names a channel id in human terms", () => {
    expect(channelLabel("history")).toBe("History");
    expect(channelLabel("party-defaults")).toBe("Party defaults");
    expect(channelLabel("theme_active")).toBe("Theme active");
  });
});

describe("ConflictAlert", () => {
  const conflict: DraftConflict = {
    channelId: "history",
    message: "config changed",
    current: { pull: 5 },
    currentToken: "9",
  };

  it("renders the channel, the reload warning, and Reload before Overwrite", async () => {
    const onReload = vi.fn();
    const onOverwrite = vi.fn();
    const view = await mount(
      <ConflictAlert conflict={conflict} onReload={onReload} onOverwrite={onOverwrite} />,
    );
    try {
      const alert = view.container.querySelector<HTMLElement>("[data-ui-conflict]");
      expect(alert).not.toBeNull();
      expect(alert?.getAttribute("data-ui-conflict")).toBe("history");
      expect(alert?.textContent).toContain("Changed elsewhere");
      expect(alert?.textContent).toContain("History was changed in another window.");
      expect(alert?.textContent).toContain("Reload replaces your local edits");

      const reload = view.container.querySelector<HTMLButtonElement>(
        "[data-ui-conflict-reload]",
      );
      const overwrite = view.container.querySelector<HTMLButtonElement>(
        "[data-ui-conflict-overwrite]",
      );
      expect(reload).not.toBeNull();
      expect(overwrite).not.toBeNull();
      // Text buttons, never icon-only.
      expect((reload?.textContent ?? "").trim()).toBe("Reload");
      expect((overwrite?.textContent ?? "").trim()).toBe("Overwrite");
      expect(reload?.querySelector("svg")).toBeNull();
      expect(overwrite?.querySelector("svg")).toBeNull();
      // Reload is the safe default; Overwrite is visually secondary.
      expect(reload?.getAttribute("data-variant")).toBe("default");
      expect(overwrite?.getAttribute("data-variant")).toBe("subtle");

      const labels = Array.from(view.container.querySelectorAll("button")).map((button) =>
        (button.textContent ?? "").trim(),
      );
      expect(labels).toEqual(["Reload", "Overwrite"]);
    } finally {
      await view.unmount();
    }
  });

  it("fires each action once", async () => {
    const onReload = vi.fn();
    const onOverwrite = vi.fn();
    const view = await mount(
      <ConflictAlert conflict={conflict} onReload={onReload} onOverwrite={onOverwrite} />,
    );
    try {
      await act(async () => {
        view.container.querySelector<HTMLButtonElement>("[data-ui-conflict-reload]")?.click();
      });
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(onOverwrite).not.toHaveBeenCalled();
      await act(async () => {
        view.container.querySelector<HTMLButtonElement>("[data-ui-conflict-overwrite]")?.click();
      });
      expect(onOverwrite).toHaveBeenCalledTimes(1);
      expect(onReload).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
