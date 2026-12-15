// @vitest-environment happy-dom
// Dialog-family tests over the real `ModalsProvider`: the probe reads the
// provider's modal list, so overlay-click behavior is asserted against the
// store rather than against a CSS transition.

import { act, createElement as h } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals, useModals } from "@mantine/modals";
import { confirm, discardGuard, prompt } from "./dialogs";
import { overlayStack } from "./overlay-stack";

function ModalCountProbe(): ReactElement {
  const { modals: open } = useModals();
  return h("span", { id: "modal-count" }, String(open.length));
}

interface Mounted {
  container: HTMLDivElement;
  root: Root;
}

async function mount(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(h(MantineProvider, null, h(ModalsProvider, null, h(ModalCountProbe))));
  });
  return { container, root };
}

async function unmount(view: Mounted): Promise<void> {
  await act(async () => {
    view.root.unmount();
  });
  view.container.remove();
}

function modalCount(): number {
  return Number(document.getElementById("modal-count")?.textContent ?? "-1");
}

async function click(element: HTMLElement | null): Promise<void> {
  if (!element) throw new Error("click target missing");
  await act(async () => {
    element.click();
  });
}

async function type(input: HTMLInputElement | null, value: string): Promise<void> {
  if (!input) throw new Error("input missing");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("HTMLInputElement value setter missing");
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// The newest surface wins: a closed Mantine modal keeps its content mounted
// until the exit transition ends, so a just-closed sheet can still match first.
function findButton(label: string): HTMLButtonElement | null {
  const matches = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => (button.textContent ?? "").trim() === label,
  );
  return matches.length > 0 ? matches[matches.length - 1] : null;
}

function modalOverlay(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('[class*="Modal-overlay"]') ??
    document.querySelector<HTMLElement>('[class*="Overlay-root"]')
  );
}

function dialogInput(selector: string): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(selector);
}

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  overlayStack.clear();
});

describe("confirm", () => {
  it("opens a dialog and runs onConfirm", async () => {
    const view = await mount();
    try {
      const onConfirm = vi.fn();
      await act(async () => {
        confirm({
          title: "Delete chat",
          body: "Deletes the chat and all of its turns.",
          onConfirm,
        });
      });

      expect(modalCount()).toBe(1);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        "Deletes the chat and all of its turns.",
      );

      await click(findButton("Confirm"));
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("keeps the overlay inert for a destructive dialog and closable otherwise", async () => {
    const view = await mount();
    try {
      await act(async () => {
        confirm({ title: "Delete chat", body: "Deletes the chat.", destructive: true });
      });
      expect(modalCount()).toBe(1);
      const overlay = modalOverlay();
      expect(overlay).not.toBeNull();
      await click(overlay);
      expect(modalCount()).toBe(1);

      await act(async () => {
        modals.closeAll();
      });
      await act(async () => {
        confirm({ title: "Keep chat", body: "Leaves the chat in place." });
      });
      expect(modalCount()).toBe(1);
      await click(modalOverlay());
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("blocks the confirm action until the required text matches", async () => {
    const view = await mount();
    try {
      const onConfirm = vi.fn();
      await act(async () => {
        confirm({
          title: "Delete universe",
          body: "Deletes the universe and every scenario in it.",
          destructive: true,
          requireText: "DELETE",
          onConfirm,
        });
      });

      const input = dialogInput("[data-ui-confirm-input]");
      expect(input).not.toBeNull();
      expect(findButton("Confirm")?.disabled).toBe(true);

      await type(input, "DELET");
      expect(findButton("Confirm")?.disabled).toBe(true);

      await type(input, "DELETE");
      expect(findButton("Confirm")?.disabled).toBe(false);

      await click(findButton("Confirm"));
      expect(onConfirm).toHaveBeenCalledTimes(1);
    } finally {
      await unmount(view);
    }
  });
});

describe("prompt", () => {
  it("keeps Save disabled while invalid and submits the trimmed value", async () => {
    const view = await mount();
    try {
      const onSubmit = vi.fn();
      await act(async () => {
        prompt({
          title: "Rename chapter",
          label: "Chapter name",
          validate: (value) => (value.trim().length === 0 ? "A name is required." : null),
          onSubmit,
        });
      });

      expect(findButton("Save")?.disabled).toBe(true);
      expect(document.querySelector("[data-ui-dialog-error]")?.textContent).toContain(
        "A name is required.",
      );

      await type(dialogInput("[data-ui-dialog-input]"), "Chapter two");
      expect(document.querySelector("[data-ui-dialog-error]")).toBeNull();
      expect(findButton("Save")?.disabled).toBe(false);

      await click(findButton("Save"));
      expect(onSubmit).toHaveBeenCalledWith("Chapter two");
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("submits on Enter when the value is valid", async () => {
    const view = await mount();
    try {
      const onSubmit = vi.fn();
      await act(async () => {
        prompt({ title: "Rename chapter", label: "Chapter name", onSubmit });
      });

      const input = dialogInput("[data-ui-dialog-input]");
      await type(input, "Chapter three");
      if (!input) throw new Error("input missing");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });

      expect(onSubmit).toHaveBeenCalledWith("Chapter three");
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });
});

describe("discardGuard", () => {
  it("renders Save, Discard, and Stay and runs each action", async () => {
    const view = await mount();
    try {
      const onSave = vi.fn();
      const onDiscard = vi.fn();
      const onStay = vi.fn();

      await act(async () => {
        discardGuard({ onSave, onDiscard, onStay });
      });
      expect(findButton("Save")).not.toBeNull();
      expect(findButton("Discard")).not.toBeNull();
      expect(findButton("Stay")).not.toBeNull();
      await click(findButton("Stay"));
      expect(onStay).toHaveBeenCalledTimes(1);
      expect(modalCount()).toBe(0);

      await act(async () => {
        discardGuard({ onSave, onDiscard, onStay });
      });
      await click(findButton("Save"));
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(modalCount()).toBe(0);

      await act(async () => {
        discardGuard({ onSave, onDiscard, onStay });
      });
      await click(findButton("Discard"));
      expect(onDiscard).toHaveBeenCalledTimes(1);
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("hides Save when the caller has no save path", async () => {
    const view = await mount();
    try {
      const onDiscard = vi.fn();
      await act(async () => {
        discardGuard({ onDiscard });
      });
      expect(findButton("Save")).toBeNull();
      expect(findButton("Discard")).not.toBeNull();
      expect(findButton("Stay")).not.toBeNull();
    } finally {
      await unmount(view);
    }
  });

  it("names the surface and disables Save with the reason when it cannot save", async () => {
    const view = await mount();
    try {
      const onSave = vi.fn();
      const onReview = vi.fn();
      await act(async () => {
        discardGuard({
          surfaceTitle: "Chat settings",
          canSave: false,
          saveReason: "Fix 2 fields to save",
          onSave,
          onDiscard: vi.fn(),
          onReview,
        });
      });

      expect(document.querySelector("[data-ui-dialog-surface]")?.textContent).toContain(
        "Chat settings",
      );
      expect(findButton("Save")?.disabled).toBe(true);
      expect(document.querySelector("[data-ui-dialog-save-reason]")?.textContent).toContain(
        "Fix 2 fields to save",
      );

      await click(findButton("Review"));
      expect(onReview).toHaveBeenCalledTimes(1);
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("disables every action while the save is pending and closes on success", async () => {
    const view = await mount();
    try {
      let release: (value: boolean) => void = () => {};
      const pending = new Promise<boolean>((resolve) => {
        release = resolve;
      });
      await act(async () => {
        discardGuard({ onSave: () => pending, onDiscard: vi.fn() });
      });

      await click(findButton("Save"));
      expect(modalCount()).toBe(1);
      expect(document.querySelector("[data-ui-dialog-pending]")?.textContent).toContain("Saving");
      expect(findButton("Save")?.disabled).toBe(true);
      expect(findButton("Discard")?.disabled).toBe(true);
      expect(findButton("Stay")?.disabled).toBe(true);

      await act(async () => {
        release(true);
      });
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("stays open with the error when the save rejects", async () => {
    const view = await mount();
    try {
      const onDiscard = vi.fn();
      const onStay = vi.fn();
      await act(async () => {
        discardGuard({
          saveError: "The write was refused.",
          onSave: async () => {
            throw new Error("500");
          },
          onDiscard,
          onStay,
        });
      });

      await click(findButton("Save"));
      expect(modalCount()).toBe(1);
      expect(document.querySelector("[data-ui-dialog-error]")?.textContent).toContain(
        "The write was refused.",
      );
      expect(onDiscard).not.toHaveBeenCalled();
      expect(onStay).not.toHaveBeenCalled();
      expect(findButton("Save")?.disabled).toBe(false);

      await click(findButton("Stay"));
      expect(onStay).toHaveBeenCalledTimes(1);
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("shows the default error when a save resolves false without copy", async () => {
    const view = await mount();
    try {
      await act(async () => {
        discardGuard({ onSave: async () => false, onDiscard: vi.fn() });
      });

      await click(findButton("Save"));
      expect(modalCount()).toBe(1);
      expect(document.querySelector("[data-ui-dialog-error]")?.textContent).toContain(
        "could not be saved",
      );
    } finally {
      await unmount(view);
    }
  });

  it("keeps the default Save / Discard / Stay labels when none are given", async () => {
    const view = await mount();
    try {
      await act(async () => {
        discardGuard({ onSave: vi.fn(), onDiscard: vi.fn() });
      });
      expect(findButton("Save")).not.toBeNull();
      expect(findButton("Discard")).not.toBeNull();
      expect(findButton("Stay")).not.toBeNull();
      expect(findButton("Save all")).toBeNull();
      expect(findButton("Discard all")).toBeNull();
    } finally {
      await unmount(view);
    }
  });

  it("renders the labels it is given for a multi-surface sheet", async () => {
    const view = await mount();
    try {
      const onSave = vi.fn();
      const onDiscard = vi.fn();
      await act(async () => {
        discardGuard({
          body: "Three drafts have unsaved changes.",
          saveLabel: "Save all",
          discardLabel: "Discard all",
          stayLabel: "Stay",
          onSave,
          onDiscard,
        });
      });

      expect(findButton("Save all")).not.toBeNull();
      expect(findButton("Discard all")).not.toBeNull();
      expect(findButton("Stay")).not.toBeNull();
      expect(findButton("Save")).toBeNull();
      expect(findButton("Discard")).toBeNull();

      await click(findButton("Discard all"));
      expect(onDiscard).toHaveBeenCalledTimes(1);
      expect(onSave).not.toHaveBeenCalled();
      expect(modalCount()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("reports Stay when Escape closes the sheet", async () => {
    const view = await mount();
    try {
      const onStay = vi.fn();
      const onDiscard = vi.fn();
      await act(async () => {
        discardGuard({ onSave: vi.fn(), onDiscard, onStay });
      });

      await act(async () => {
        modals.closeAll();
      });
      expect(onStay).toHaveBeenCalledTimes(1);
      expect(onDiscard).not.toHaveBeenCalled();
    } finally {
      await unmount(view);
    }
  });
});

describe("dialog Esc entries", () => {
  it("adds one dialog entry per helper and removes it on every exit", async () => {
    const view = await mount();
    try {
      let id = "";
      await act(async () => {
        id = confirm({ title: "Delete chat", body: "Deletes the chat." });
      });
      expect(overlayStack.size()).toBe(1);
      expect(overlayStack.top()?.kind).toBe("dialog");
      await click(findButton("Confirm"));
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        id = confirm({ title: "Keep chat", body: "Keeps the chat." });
      });
      expect(overlayStack.size()).toBe(1);
      await click(findButton("Cancel"));
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        id = confirm({ title: "Rename chat", body: "Renames the chat." });
      });
      expect(overlayStack.size()).toBe(1);
      await act(async () => {
        modals.close(id);
      });
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        prompt({ title: "Rename chapter", label: "Chapter name", onSubmit: vi.fn() });
      });
      expect(overlayStack.size()).toBe(1);
      await click(findButton("Cancel"));
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        prompt({ title: "Rename chapter", label: "Chapter name", onSubmit: vi.fn() });
      });
      await type(dialogInput("[data-ui-dialog-input]"), "Chapter two");
      await click(findButton("Save"));
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        discardGuard({ onDiscard: vi.fn() });
      });
      expect(overlayStack.size()).toBe(1);
      expect(overlayStack.top()?.kind).toBe("dialog");
      await click(findButton("Discard"));
      expect(overlayStack.size()).toBe(0);

      await act(async () => {
        discardGuard({ onDiscard: vi.fn() });
      });
      expect(overlayStack.size()).toBe(1);
      await click(findButton("Stay"));
      expect(overlayStack.size()).toBe(0);
    } finally {
      await unmount(view);
    }
  });

  it("closes only the dialog on Escape and keeps the key from the bubble listener", async () => {
    const view = await mount();
    const windowEsc = vi.fn();
    const dispose = overlayStack.bind();
    const bubble = vi.fn();
    // A window bubble listener stands in for Mantine's own Escape handling: a
    // consumed key must never reach it.
    window.addEventListener("keydown", bubble);
    const child = document.createElement("div");
    document.body.appendChild(child);
    try {
      overlayStack.push({ kind: "window", onEsc: windowEsc });
      await act(async () => {
        confirm({ title: "Delete chat", body: "Deletes the chat." });
      });
      expect(overlayStack.top()?.kind).toBe("dialog");
      expect(overlayStack.size()).toBe(2);

      let event!: KeyboardEvent;
      await act(async () => {
        event = new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        });
        child.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(true);
      expect(bubble).not.toHaveBeenCalled();
      expect(windowEsc).not.toHaveBeenCalled();
      expect(modalCount()).toBe(0);
      expect(overlayStack.size()).toBe(1);
      expect(overlayStack.top()?.kind).toBe("window");
    } finally {
      window.removeEventListener("keydown", bubble);
      dispose();
      child.remove();
      await unmount(view);
    }
  });
});
