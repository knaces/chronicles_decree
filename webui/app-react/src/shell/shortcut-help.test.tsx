// @vitest-environment happy-dom
// The generated shortcut sheet (ui-foundation.md 13.3, D-14): rows and groups
// come from the one registry, a new binding appears without editing the sheet,
// and one Escape closes only the sheet (the layer beneath survives).

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { flush, waitUntil } from "../test/wait-for";
import { chordLabel, registerBindings } from "./key-scope";
import { overlayStack } from "./overlay-stack";
import {
  ShortcutHelp,
  closeShortcutHelp,
  isShortcutHelpOpen,
  openShortcutHelp,
} from "./shortcut-help";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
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

function sheet(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>("[data-ui-shortcut-help]");
}

function rows(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>("[data-ui-shortcut-row]"));
}

function rowLabels(): string[] {
  return rows().map((row) => {
    const text = row.querySelector("p, span");
    return (text?.textContent ?? "").trim();
  });
}

async function pressEscape(target: EventTarget): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

afterEach(() => {
  closeShortcutHelp();
  overlayStack.clear();
});

describe("ShortcutHelp", () => {
  it("renders the registry's rows and groups, and picks up a new binding", async () => {
    const first = registerBindings([
      {
        id: "test.sheet.one",
        label: "Do one",
        group: "Alpha",
        chord: { key: "b", ctrl: true, shift: true },
        run: () => {},
      },
    ]);
    const second = registerBindings([
      {
        id: "test.sheet.two",
        label: "Do two",
        group: "Beta",
        chord: { key: "ArrowUp", alt: true },
        run: () => {},
      },
    ]);
    const view = await mount(<ShortcutHelp />);
    try {
      expect(sheet()).toBeNull();

      await act(async () => {
        openShortcutHelp();
      });
      await flush();

      expect(sheet()).not.toBeNull();
      expect(document.body.querySelector('[data-ui-shortcut-group="Alpha"]')).not.toBeNull();
      expect(document.body.querySelector('[data-ui-shortcut-group="Beta"]')).not.toBeNull();

      const one = document.body.querySelector<HTMLElement>(
        '[data-ui-shortcut-row="test.sheet.one"]',
      );
      expect(one?.textContent).toContain("Do one");
      expect(one?.textContent).toContain(chordLabel({ key: "b", ctrl: true, shift: true }));
      expect(rowLabels()).toEqual(["Do one", "Do two"]);

      // A binding registered later shows up with no edit to the sheet: the
      // closed/open cycle re-reads the registry at render time.
      second();
      const third = registerBindings([
        {
          id: "test.sheet.three",
          label: "Do three",
          group: "Gamma",
          chord: { key: "k", ctrl: true },
          run: () => {},
        },
      ]);
      try {
        await act(async () => {
          closeShortcutHelp();
        });
        await act(async () => {
          openShortcutHelp();
        });
        await flush();
        expect(rowLabels()).toEqual(["Do one", "Do three"]);
        expect(document.body.querySelector('[data-ui-shortcut-group="Gamma"]')).not.toBeNull();
      } finally {
        third();
      }
    } finally {
      await view.unmount();
      first();
      second();
    }
  });

  it("closes only the sheet on Escape and leaves the window entry on top", async () => {
    const view = await mount(<ShortcutHelp />);
    const windowEsc = vi.fn();
    const bubble = vi.fn();
    document.addEventListener("keydown", bubble);
    const dispose = overlayStack.bind();
    const windowId = overlayStack.push({ kind: "window", onEsc: windowEsc });
    const child = document.createElement("div");
    document.body.appendChild(child);
    try {
      await act(async () => {
        openShortcutHelp();
      });
      await flush();
      expect(overlayStack.size()).toBe(2);
      expect(overlayStack.top()?.kind).toBe("dialog");

      const first = await pressEscape(child);
      await flush();

      expect(first.defaultPrevented).toBe(true);
      expect(isShortcutHelpOpen()).toBe(false);
      expect(windowEsc).not.toHaveBeenCalled();
      expect(bubble).not.toHaveBeenCalled();
      expect(overlayStack.top()?.id).toBe(windowId);
      await waitUntil(() => sheet() === null);

      // The next Escape reaches the window now that the sheet is gone.
      await pressEscape(child);
      expect(windowEsc).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("keydown", bubble);
      dispose();
      child.remove();
      await view.unmount();
    }
  });

  it("closes only the sheet over a document-bubble Escape handler (settings editor)", async () => {
    const view = await mount(<ShortcutHelp />);
    const navigate = vi.fn();
    document.addEventListener("keydown", navigate);
    const dispose = overlayStack.bind();
    try {
      await act(async () => {
        openShortcutHelp();
      });
      await flush();
      expect(overlayStack.size()).toBe(1);
      expect(overlayStack.top()?.kind).toBe("dialog");
      const target = sheet();
      expect(target).not.toBeNull();

      const escape = await pressEscape(target as HTMLElement);
      await flush();

      expect(escape.defaultPrevented).toBe(true);
      expect(isShortcutHelpOpen()).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
      await waitUntil(() => sheet() === null && overlayStack.size() === 0);
    } finally {
      document.removeEventListener("keydown", navigate);
      dispose();
      await view.unmount();
    }
  });
});
