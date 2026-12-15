// @vitest-environment happy-dom
// Lazy code-block bridge: the plain fallback keeps the code text while the
// `@mantine/code-highlight` chunk loads, then the swap renders exactly one
// `[data-ui-code-block]` root with the same text; an inline span never waits
// for the chunk and renders Mantine `Code`.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { CodeBlock } from "./code-block";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function settle(predicate: () => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return true;
    await flush();
  }
  return predicate();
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

afterEach(() => {
  document.body.innerHTML = "";
});

describe("CodeBlock", () => {
  it("swaps the plain fallback for one block once the chunk resolves", async () => {
    const code = "const answer = 42";
    const view = await mount(
      <CodeBlock className="language-ts">{code}</CodeBlock>,
    );
    try {
      const codeText = (): string =>
        view.container.querySelector("[data-ui-code-block] code")?.textContent ??
        "";
      const before = codeText();
      expect(
        view.container.querySelector("[data-ui-code-block][data-pending]"),
      ).not.toBeNull();
      expect(before).toBe(code);

      const ready = await settle(
        () =>
          view.container.querySelector(
            "[data-ui-code-block]:not([data-pending])",
          ) !== null,
      );
      expect(ready).toBe(true);
      expect(view.container.querySelectorAll("[data-ui-code-block]")).toHaveLength(
        1,
      );
      // Same code text before and after the swap; only the chrome changes.
      expect(codeText()).toBe(before);
    } finally {
      await view.unmount();
    }
  });

  it("renders inline code through Mantine Code", async () => {
    const view = await mount(<CodeBlock>{"value"}</CodeBlock>);
    try {
      const inline = view.container.querySelector<HTMLElement>(
        "[data-ui-inline-code]",
      );
      expect(inline).not.toBeNull();
      expect(inline?.textContent).toBe("value");
      expect(inline?.tagName).toBe("CODE");
      expect(view.container.querySelector("[data-ui-code-block]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
