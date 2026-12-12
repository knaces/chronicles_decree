// @vitest-environment happy-dom
// Streamed prose (ui-chat-stream.md 4.1, 9 A2.1): GFM parses, raw HTML never
// renders, an incomplete trailing delimiter stays literal, and the caret is a
// separate node after the rendered block.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { MarkdownStream } from "./markdown-stream";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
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

describe("MarkdownStream", () => {
  it("renders a GFM table and strikethrough inside the prose hook", async () => {
    const text = "| a | b |\n| - | - |\n| 1 | 2 |\n\n~~gone~~ and **bold**";
    const view = await mount(<MarkdownStream text={text} />);
    try {
      const body = view.container.querySelector("[data-ui-prose]");
      expect(body).not.toBeNull();
      expect(view.container.querySelectorAll("table")).toHaveLength(1);
      expect(view.container.querySelectorAll("th")).toHaveLength(2);
      expect(view.container.querySelector("del")?.textContent).toBe("gone");
      expect(view.container.querySelector("strong")?.textContent).toBe("bold");
    } finally {
      await view.unmount();
    }
  });

  it("drops raw HTML instead of rendering it", async () => {
    const view = await mount(
      <MarkdownStream text={'hello <script>alert("x")</script> world'} />,
    );
    try {
      expect(view.container.querySelector("script")).toBeNull();
      expect(view.container.innerHTML).not.toContain("script");
      expect(view.container.textContent).toContain("hello");
    } finally {
      await view.unmount();
    }
  });

  it("renders an incomplete trailing delimiter literally", async () => {
    const view = await mount(<MarkdownStream text="**bold" />);
    try {
      expect(view.container.querySelector("strong")).toBeNull();
      expect(view.container.textContent).toContain("**bold");
    } finally {
      await view.unmount();
    }
  });

  it("appends the caret as a separate node only when asked", async () => {
    const withCaret = await mount(<MarkdownStream text="streaming" caret />);
    try {
      const caret = withCaret.container.querySelector<HTMLElement>(
        "[data-stream-caret]",
      );
      expect(caret).not.toBeNull();
      expect(caret?.getAttribute("aria-hidden")).toBe("true");
      expect(caret?.style.display).toBe("inline-block");
      expect(caret?.style.width).toBe("2px");
      expect(caret?.style.height).toBe("1em");
      expect(caret?.style.background).toBe("var(--ui-accent)");
      const body = withCaret.container.querySelector("[data-ui-prose]");
      expect(body?.lastElementChild).toBe(caret);
    } finally {
      await withCaret.unmount();
    }

    const without = await mount(<MarkdownStream text="streaming" />);
    try {
      expect(without.container.querySelector("[data-stream-caret]")).toBeNull();
    } finally {
      await without.unmount();
    }
  });
});
