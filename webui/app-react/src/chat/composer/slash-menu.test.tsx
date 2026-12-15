// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { buildSlashItems, findSlashToken, insertSuggestion, SlashMenu } from "./slash-menu";
import type { QuickReplyOption } from "./use-composer-data";

const REPLIES: QuickReplyOption[] = [
  { name: "Greeting", text: "Hello there.", shortcut: "/hi", position: 1 },
  { name: "Farewell", text: "See you.", shortcut: "/bye", position: 2 },
];

describe("findSlashToken", () => {
  it("detects a token at the start and after whitespace", () => {
    expect(findSlashToken("/im", 3)).toEqual({ start: 0, end: 3, query: "im" });
    expect(findSlashToken("hello /im", 9)).toEqual({ start: 6, end: 9, query: "im" });
  });

  it("replaces the whole token when the caret is inside it", () => {
    expect(findSlashToken("hello /image world", 10)).toEqual({
      start: 6,
      end: 12,
      query: "ima",
    });
  });

  it("stays closed for plain text and after a trailing space", () => {
    expect(findSlashToken("hello", 5)).toBeNull();
    expect(findSlashToken("hello /im ", 10)).toBeNull();
    expect(findSlashToken("a b/c", 5)).toBeNull();
  });
});

describe("buildSlashItems", () => {
  it("lists commands first, then quick replies", () => {
    const items = buildSlashItems("", REPLIES);
    expect(items.slice(0, 6).every((item) => item.source === "command")).toBe(true);
    expect(items.filter((item) => item.source === "quick-reply")).toHaveLength(2);
  });

  it("filters by command name, keyword, and quick-reply shortcut", () => {
    const items = buildSlashItems("ima", REPLIES);
    const labels = items.map((item) => item.label);
    expect(labels).toContain("/image");
    expect(labels).not.toContain("/party");
    expect(labels).not.toContain("/roll");
    const dice = buildSlashItems("d20", []);
    expect(dice.map((item) => item.label)).toEqual(["/roll"]);
    const quick = buildSlashItems("hi", REPLIES);
    expect(quick.map((item) => item.id)).toContain("qr:Greeting");
  });

  it("caps quick replies at eight", () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      name: `Reply ${index}`,
      text: `Text ${index}`,
      position: index,
    }));
    expect(buildSlashItems("", many).filter((item) => item.source === "quick-reply")).toHaveLength(
      8,
    );
  });
});

describe("insertSuggestion", () => {
  it("inserts at the caret, replaces the token, and keeps the tail", () => {
    const result = insertSuggestion("a /im b", { start: 2, end: 5, query: "im" }, "/image ");
    expect(result.text).toBe("a /image b");
    expect(result.caret).toBe(9);
  });

  it("adds the trailing space when the suggestion lacks one", () => {
    const result = insertSuggestion("/hi", { start: 0, end: 3, query: "hi" }, "Hello there.");
    expect(result.text).toBe("Hello there. ");
    expect(result.caret).toBe(13);
  });

  it("preserves a longer tail", () => {
    const result = insertSuggestion(
      "before /party after everything",
      { start: 7, end: 13, query: "party" },
      "/party",
    );
    expect(result.text).toBe("before /party after everything");
    expect(result.caret).toBe(14);
  });
});

async function mountMenu(onPick: (item: ReturnType<typeof buildSlashItems>[number]) => void) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const items = buildSlashItems("", []);
  await act(async () => {
    root.render(
      <MantineProvider>
        <SlashMenu items={items.slice(0, 2)} activeIndex={0} onPick={onPick} />
      </MantineProvider>,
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

describe("SlashMenu", () => {
  it("is a listbox whose items never take focus", async () => {
    const onPick = vi.fn();
    const view = await mountMenu(onPick);
    try {
      const list = view.container.querySelector('[role="listbox"]');
      expect(list?.getAttribute("data-ui-surface")).toBe("slash-menu");
      const option = view.container.querySelector('[role="option"]');
      expect(option).not.toBeNull();
      const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      await act(async () => {
        option?.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("picks the clicked item", async () => {
    const onPick = vi.fn();
    const view = await mountMenu(onPick);
    try {
      const option = view.container.querySelector<HTMLElement>('[role="option"]');
      await act(async () => {
        option?.click();
      });
      expect(onPick).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
