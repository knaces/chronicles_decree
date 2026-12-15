// @vitest-environment happy-dom
// Turn-detail raw JSON and request capture (ui-remaining-surfaces.md 13 P5.4a
// row 16): the row block mounts only when expanded and its viewer resolves from
// the lazy `@mantine/code-highlight` chunk, the request block covers the stored
// body, the truncation notice, and the storage-off notice.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import { fakeTurn } from "../../test/chat-server";
import { waitUntil } from "../../test/wait-for";
import { TurnRawJson } from "./raw-json";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{element}</MantineProvider>);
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

async function expand(container: ParentNode, id: string): Promise<void> {
  const node = container.querySelector(`[data-ui-turn-section-toggle="${id}"]`);
  if (!node) throw new Error(`no toggle for ${id}`);
  await act(async () => {
    (node as HTMLElement).click();
  });
}

function body(container: ParentNode, id: string): Element | null {
  return container.querySelector(`[data-ui-turn-section-body="${id}"]`);
}

const ROW = fakeTurn({
  id: 7,
  position: 100,
  role: "assistant",
  member: null,
  text: "A dragon answers.",
  meta: { slot: "main" },
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("turn detail raw JSON", () => {
  it("imports the viewer chunk only after the raw section expands", async () => {
    const view = await mount(<TurnRawJson row={ROW} />);
    try {
      expect(view.container.querySelector('[data-ui-turn-section="raw"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-turn-json="row"]')).toBeNull();

      await expand(view.container, "raw");
      await waitUntil(
        () => view.container.querySelector('[data-ui-turn-json-viewer="row"]') !== null,
      );
      const block = view.container.querySelector('[data-ui-turn-json="row"]');
      expect(block?.textContent).toContain("role");
      expect(block?.textContent).toContain("dragon");
      expect(block?.querySelector("[data-jv-row]")).not.toBeNull();
      expect(view.container.querySelector('[data-ui-turn-json-pending="row"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows the exact stored request with its size notice", async () => {
    const row = fakeTurn({
      id: 8,
      position: 110,
      role: "assistant",
      member: null,
      text: "x",
      meta: {
        slot: "main",
        prompt: {
          request: { model: "gpt-x", messages: [{ role: "user", content: "hi" }] },
          request_bytes: 512,
        },
      },
    });
    const view = await mount(<TurnRawJson row={row} />);
    try {
      await expand(view.container, "request");
      expect(body(view.container, "request")?.textContent).toContain(
        "Exact provider body - 512 bytes",
      );
      await waitUntil(
        () => view.container.querySelector('[data-ui-turn-json-viewer="request"]') !== null,
      );
      expect(view.container.querySelector('[data-ui-turn-json="request"]')?.textContent).toContain(
        "gpt-x",
      );
    } finally {
      await view.unmount();
    }
  });

  it("keeps the truncation notice instead of the body", async () => {
    const row = fakeTurn({
      id: 9,
      position: 120,
      role: "assistant",
      member: null,
      text: "x",
      meta: {
        slot: "main",
        prompt: { request_truncated: true, request_bytes: 512 },
      },
    });
    const view = await mount(<TurnRawJson row={row} />);
    try {
      await expand(view.container, "request");
      const notice = view.container.querySelector('[data-ui-turn-notice="request-truncated"]');
      expect(notice?.textContent).toContain("1 MiB storage cap");
      expect(notice?.textContent).toContain("Body size: 512 bytes.");
      expect(view.container.querySelector('[data-ui-turn-json="request"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("names the storage setting when no request was captured", async () => {
    const row = fakeTurn({
      id: 10,
      position: 130,
      role: "assistant",
      member: null,
      text: "x",
      meta: { slot: "main", prompt: { model: "gpt-x" } },
    });
    const view = await mount(<TurnRawJson row={row} />);
    try {
      await expand(view.container, "request");
      expect(
        view.container.querySelector('[data-ui-turn-notice="request-storage-off"]')?.textContent,
      ).toContain("Exact request storage is off.");
      expect(view.container.querySelector('[data-ui-turn-json="request"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("offers no request block for a row with no prompt metadata", async () => {
    const view = await mount(<TurnRawJson row={ROW} />);
    try {
      expect(view.container.querySelector('[data-ui-turn-section="request"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
