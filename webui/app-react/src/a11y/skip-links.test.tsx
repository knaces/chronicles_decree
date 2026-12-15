// @vitest-environment happy-dom
// Skip links (ui-foundation.md F-21, P5 Phase 6): the two anchors are the first
// tab stops, take focus to the stream/composer instead of jumping the hash, and
// stay visually hidden until they are focused.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SkipLinks } from "./skip-links";

const STYLE_DIR = [
  join(process.cwd(), "src", "design"),
  join(process.cwd(), "app-react", "src", "design"),
].find((candidate) => existsSync(join(candidate, "app.css"))) as string;

function Targets(): ReactElement {
  return (
    <>
      <SkipLinks />
      <div id="chat-stream" tabIndex={-1} data-marker="stream" />
      <textarea id="composer" data-marker="composer" />
    </>
  );
}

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

afterEach(() => {
  document.body.innerHTML = "";
});

function link(container: HTMLElement, id: string): HTMLAnchorElement {
  return container.querySelector<HTMLAnchorElement>(`[data-ui-skip-link="${id}"]`) as HTMLAnchorElement;
}

describe("SkipLinks", () => {
  it("renders two focus-revealed anchors in target order", async () => {
    const view = await mount(<Targets />);
    try {
      const links = view.container.querySelectorAll<HTMLAnchorElement>("[data-ui-skip-link]");
      expect(links).toHaveLength(2);
      expect([...links].map((anchor) => anchor.textContent)).toEqual([
        "Skip to chat stream",
        "Skip to composer",
      ]);
      expect(links[0].getAttribute("href")).toBe("#chat-stream");
      expect(links[1].getAttribute("href")).toBe("#composer");
      // Focusable by default: a skip link that cannot be tabbed to is useless.
      for (const anchor of links) expect(anchor.getAttribute("tabindex")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps the reveal in the stylesheet, not an inline style", async () => {
    const css = readFileSync(join(STYLE_DIR, "app.css"), "utf8");
    expect(css).toContain("[data-ui-skip-link] {");
    expect(css).toMatch(/\[data-ui-skip-link\]:focus[^{]*\{/);
    expect(css).toMatch(/clip:\s*rect\(0 0 0 0\)/);

    const view = await mount(<Targets />);
    try {
      // Nothing about the hidden state is inline.
      expect(link(view.container, "chat-stream").getAttribute("style")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("focuses the stream viewport instead of jumping the hash", async () => {
    const view = await mount(<Targets />);
    try {
      const anchor = link(view.container, "chat-stream");
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      await act(async () => {
        anchor.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(
        view.container.querySelector('[data-marker="stream"]'),
      );
      expect(location.hash).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("focuses the composer textarea", async () => {
    const view = await mount(<Targets />);
    try {
      await act(async () => {
        link(view.container, "composer").dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      expect(document.activeElement).toBe(
        view.container.querySelector('[data-marker="composer"]'),
      );
    } finally {
      await view.unmount();
    }
  });
});
