// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { Button } from "@mantine/core";
import { resetAnnouncer } from "../a11y/announcer";
import { AppProviders } from "../design/mantine-provider";
import {
  ActionRegion,
  SaveStatus,
  destructiveOverflowItems,
} from "./action-region";
import type { ActionRegionProps } from "./action-region";
import type { SaveState } from "./types";

interface Mounted {
  container: HTMLDivElement;
  render(node: ReactElement): Promise<void>;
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
    async render(next) {
      await act(async () => {
        root.render(<AppProviders>{next}</AppProviders>);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

const BASE: ActionRegionProps = {
  surfaceTitle: "Defaults",
  state: "dirty",
  dirty: true,
  saving: false,
  canSave: true,
  onSave: () => {},
};

function props(overrides: Partial<ActionRegionProps> = {}): ActionRegionProps {
  return { ...BASE, ...overrides };
}

function buttonLabels(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("button")).map(
    (button) => button.textContent ?? "",
  );
}

function announced(
  container: HTMLElement,
  politeness: "polite" | "assertive",
): string {
  return (
    container.querySelector<HTMLElement>(`[data-a11y-announcer="${politeness}"]`)
      ?.textContent ?? ""
  );
}

beforeEach(() => {
  resetAnnouncer();
});

describe("SaveStatus", () => {
  it("maps every SaveState to its label", async () => {
    const expected: Record<SaveState, string> = {
      clean: "All changes saved",
      dirty: "Unsaved changes",
      saving: "Saving...",
      saved: "Saved",
      error: "Not saved",
      conflict: "Changed elsewhere",
      invalid: "Unsaved changes",
    };
    const view = await mount(<SaveStatus state="clean" />);
    try {
      for (const [state, label] of Object.entries(expected) as Array<
        [SaveState, string]
      >) {
        await view.render(<SaveStatus state={state} />);
        expect(
          view.container.querySelector("[data-ui-save-label]")?.textContent,
        ).toBe(label);
        expect(
          view.container.querySelector("[data-ui-save-status]")?.getAttribute(
            "data-ui-save-status",
          ),
        ).toBe(state);
      }
    } finally {
      await view.unmount();
    }
  });
});

describe("ActionRegion", () => {
  it("disables Save when the surface cannot save", async () => {
    const view = await mount(<ActionRegion {...props({ canSave: false })} />);
    try {
      const save = view.container.querySelector<HTMLButtonElement>("[data-ui-save]");
      expect(save).not.toBeNull();
      expect(save?.disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("blocks a second save while saving", async () => {
    const onSave = vi.fn();
    const view = await mount(<ActionRegion {...props({ onSave })} />);
    try {
      const save = view.container.querySelector<HTMLButtonElement>("[data-ui-save]");
      await act(async () => {
        save?.click();
      });
      expect(onSave).toHaveBeenCalledTimes(1);

      await view.render(
        <ActionRegion
          {...props({ onSave, state: "saving", saving: true })}
        />,
      );
      const saving = view.container.querySelector<HTMLButtonElement>("[data-ui-save]");
      expect(saving?.disabled).toBe(true);
      expect(saving?.hasAttribute("data-loading")).toBe(true);
      await act(async () => {
        saving?.click();
      });
      expect(onSave).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("shows Cancel only while dirty", async () => {
    const view = await mount(
      <ActionRegion
        {...props({ state: "clean", dirty: false, canSave: false, onCancel: () => {} })}
      />,
    );
    try {
      expect(view.container.querySelector("[data-ui-cancel]")).toBeNull();

      await view.render(
        <ActionRegion {...props({ state: "dirty", dirty: true, onCancel: () => {} })} />,
      );
      const cancel = view.container.querySelector<HTMLButtonElement>("[data-ui-cancel]");
      expect(cancel?.textContent).toBe("Cancel");
      expect(cancel?.getAttribute("data-variant")).toBe("default");
    } finally {
      await view.unmount();
    }
  });

  it("renders the save-error Alert with Retry and a copyable request id", async () => {
    const onRetry = vi.fn();
    const view = await mount(
      <ActionRegion
        {...props({
          state: "error",
          error: { message: "The write failed", requestId: "req-123" },
          onRetry,
        })}
      />,
    );
    try {
      expect(view.container.querySelector('[data-ui-alert="error"]')).not.toBeNull();
      expect(
        view.container.querySelector("[data-ui-request-id]")?.textContent,
      ).toBe("req-123");
      expect(buttonLabels(view.container)).toContain("Retry");
    } finally {
      await view.unmount();
    }
  });

  it("renders the conflict Alert with Reload and Overwrite", async () => {
    const view = await mount(
      <ActionRegion
        {...props({
          state: "conflict",
          conflict: true,
          onReload: () => {},
          onOverwrite: () => {},
        })}
      />,
    );
    try {
      const alert = view.container.querySelector('[data-ui-alert="conflict"]');
      expect(alert?.textContent).toContain("Changed elsewhere");
      expect(alert?.querySelector("[data-ui-reload]")?.textContent).toBe("Reload");
      expect(alert?.querySelector("[data-ui-overwrite]")?.textContent).toBe(
        "Overwrite",
      );
    } finally {
      await view.unmount();
    }
  });

  it("renders the validation summary with a Review action", async () => {
    const view = await mount(
      <ActionRegion
        {...props({ state: "invalid", invalidCount: 3, onReview: () => {} })}
      />,
    );
    try {
      const alert = view.container.querySelector('[data-ui-alert="invalid"]');
      expect(alert?.textContent).toContain("3 fields need attention");
      expect(alert?.querySelector("[data-ui-review]")?.textContent).toBe("Review");
    } finally {
      await view.unmount();
    }
  });

  it("puts the destructive action after the divider and never in a filled slot", async () => {
    const view = await mount(
      <ActionRegion
        {...props({ destructive: { label: "Delete", onClick: () => {} } })}
      />,
    );
    try {
      const left = view.container.querySelector<HTMLElement>("[data-ui-action-left]");
      expect(left).not.toBeNull();
      const order = Array.from(left?.children ?? []).map((child) => {
        if (child.hasAttribute("data-ui-save-status")) return "status";
        if (child.hasAttribute("data-ui-action-divider")) return "divider";
        if (child.hasAttribute("data-ui-action-destructive")) return "destructive";
        return "other";
      });
      expect(order).toEqual(["status", "divider", "destructive"]);

      const destructive = view.container.querySelector<HTMLElement>(
        "[data-ui-action-destructive]",
      );
      expect(destructive?.textContent).toBe("Delete");
      expect(destructive?.getAttribute("data-variant")).toBe("subtle");
      expect(
        view.container.querySelectorAll('[data-variant="filled"]'),
      ).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders the secondary slot inside the left cluster before the divider", async () => {
    const view = await mount(
      <ActionRegion
        {...props({
          secondary: (
            <>
              <Button size="compact-sm" variant="subtle" data-ui-secondary-command="duplicate">
                Duplicate
              </Button>
              <Button size="compact-sm" variant="subtle" data-ui-secondary-command="export">
                Export
              </Button>
            </>
          ),
          destructive: { label: "Delete", onClick: () => {} },
        })}
      />,
    );
    try {
      expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
      const left = view.container.querySelector<HTMLElement>("[data-ui-action-left]");
      const order = Array.from(left?.children ?? []).map((child) => {
        if (child.hasAttribute("data-ui-save-status")) return "status";
        if (child.hasAttribute("data-ui-action-secondary")) return "secondary";
        if (child.hasAttribute("data-ui-action-secondary-overflow")) return "secondary-overflow";
        if (child.hasAttribute("data-ui-action-divider")) return "divider";
        if (child.hasAttribute("data-ui-action-destructive")) return "destructive";
        return "other";
      });
      expect(order).toEqual([
        "status",
        "secondary",
        "secondary-overflow",
        "divider",
        "destructive",
      ]);
      expect(
        left?.querySelector("[data-ui-action-secondary]")?.querySelectorAll("[data-ui-secondary-command]"),
      ).toHaveLength(2);
      const trigger = view.container.querySelector<HTMLButtonElement>(
        "[data-ui-action-secondary-overflow]",
      );
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger?.click();
      });
      expect(document.body.querySelectorAll("[data-ui-action-secondary-items] [data-ui-secondary-command]"))
        .toHaveLength(2);
      // The secondary slot never becomes a filled primary.
      expect(view.container.querySelectorAll('[data-variant="filled"]')).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders the secondary slot in command and readonly modes without a Save", async () => {
    for (const mode of ["command", "readonly"] as const) {
      const view = await mount(
        <ActionRegion
          {...props({
            mode,
            secondary: (
              <Button size="compact-sm" variant="subtle" data-ui-secondary-command="test">
                Test
              </Button>
            ),
          })}
        />,
      );
      try {
        expect(view.container.querySelector("[data-ui-action-secondary]")).not.toBeNull();
        expect(view.container.querySelector("[data-ui-save]")).toBeNull();
        expect(view.container.querySelector("[data-ui-cancel]")).toBeNull();
      } finally {
        await view.unmount();
      }
    }
  });

  it("exposes the destructive action as a compact overflow item", () => {
    const item = destructiveOverflowItems({ label: "Delete", onClick: () => {} });
    expect(item).toBeTruthy();
  });

  it("renders no Save, no Cancel, and no dirty dot in command mode", async () => {
    const view = await mount(
      <ActionRegion
        {...props({ mode: "command", destructive: { label: "Delete", onClick: () => {} } })}
      />,
    );
    try {
      const footer = view.container.querySelector("[data-ui-action-region]");
      expect(footer?.getAttribute("data-ui-action-mode")).toBe("command");
      expect(footer?.getAttribute("data-ui-dirty")).toBe("false");
      expect(view.container.querySelector("[data-ui-save]")).toBeNull();
      expect(view.container.querySelector("[data-ui-cancel]")).toBeNull();
      expect(view.container.querySelector("[data-ui-save-dot]")).toBeNull();
      expect(view.container.querySelector("[data-ui-save-status]")).toBeNull();
      // The status slot stays for inline command results.
      expect(view.container.querySelector("[data-ui-command-status]")).not.toBeNull();
      expect(view.container.querySelector("[data-ui-action-destructive]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders no Save, no Cancel, and no status slot in readonly mode", async () => {
    const view = await mount(<ActionRegion {...props({ mode: "readonly" })} />);
    try {
      const footer = view.container.querySelector("[data-ui-action-region]");
      expect(footer?.getAttribute("data-ui-action-mode")).toBe("readonly");
      expect(view.container.querySelector("[data-ui-save]")).toBeNull();
      expect(view.container.querySelector("[data-ui-cancel]")).toBeNull();
      expect(view.container.querySelector("[data-ui-save-dot]")).toBeNull();
      expect(view.container.querySelector("[data-ui-save-status]")).toBeNull();
      expect(view.container.querySelector("[data-ui-command-status]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("ActionRegion announcements", () => {
  it("announces a completed save politely and never on mount", async () => {
    const view = await mount(<ActionRegion {...props({ state: "dirty" })} />);
    try {
      expect(announced(view.container, "polite")).toBe("");

      await view.render(
        <ActionRegion {...props({ state: "saving", saving: true })} />,
      );
      expect(announced(view.container, "polite")).toBe("");

      await view.render(
        <ActionRegion {...props({ state: "saved", dirty: false })} />,
      );
      expect(announced(view.container, "polite")).toBe("Saved");
      expect(announced(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("announces a failed save assertively with its message and request id", async () => {
    const view = await mount(
      <ActionRegion {...props({ state: "saving", saving: true })} />,
    );
    try {
      await view.render(
        <ActionRegion
          {...props({
            state: "error",
            error: { message: "The write failed", requestId: "req-123" },
          })}
        />,
      );
      const message = announced(view.container, "assertive");
      expect(message).toContain("Save failed");
      expect(message).toContain("The write failed");
      expect(message).toContain("req-123");
      // The inline Alert is for sighted users; the live region is the only speak.
      expect(view.container.querySelector('[data-ui-alert="error"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("stays silent for conflict, invalid, saving, and a mounted error", async () => {
    const view = await mount(
      <ActionRegion
        {...props({
          state: "error",
          error: { message: "The write failed" },
        })}
      />,
    );
    try {
      // A mount over a settled error announces nothing.
      expect(announced(view.container, "assertive")).toBe("");

      await view.render(
        <ActionRegion {...props({ state: "conflict", conflict: true })} />,
      );
      await view.render(
        <ActionRegion {...props({ state: "invalid", invalidCount: 2 })} />,
      );
      await view.render(<ActionRegion {...props({ state: "saving", saving: true })} />);
      expect(announced(view.container, "polite")).toBe("");
      expect(announced(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });
});
