// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { IconInbox } from "@tabler/icons-react";
import {
  ContentBlock,
  EmptyStateBlock,
  ErrorBlock,
  STATE_BLOCK_MIN_HEIGHT,
  SkeletonBlock,
} from "./state-blocks";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function renderKit(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <EmptyStateBlock icon={<IconInbox size={28} />} title="No chats" description="Start one." />
        <SkeletonBlock variant="rows" />
        <ErrorBlock title="Could not load" message="The server rejected the request." requestId="req-123" />
        <ContentBlock>
          <span data-content-body>Loaded</span>
        </ContentBlock>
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

describe("state blocks", () => {
  it("renders every state hook and keeps one height", async () => {
    const view = await renderKit();
    try {
      const expected = `${STATE_BLOCK_MIN_HEIGHT}px`;
      for (const state of ["empty", "loading", "error", "content"]) {
        const node = view.container.querySelector<HTMLElement>(`[data-ui-state="${state}"]`);
        expect(node, state).not.toBeNull();
        expect(node?.style.minHeight, state).toBe(expected);
      }
      expect(STATE_BLOCK_MIN_HEIGHT).toBe(180);
    } finally {
      await view.unmount();
    }
  });

  it("accepts a per-block minHeight override", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <MantineProvider>
            <EmptyStateBlock icon={<IconInbox size={28} />} title="None" minHeight={240} />
            <SkeletonBlock variant="panel" minHeight={240} />
            <ErrorBlock title="Failed" message="Retry later." minHeight={240} />
            <ContentBlock minHeight={240}>Body</ContentBlock>
          </MantineProvider>,
        );
      });
      for (const state of ["empty", "loading", "error", "content"]) {
        const node = container.querySelector<HTMLElement>(`[data-ui-state="${state}"]`);
        expect(node?.style.minHeight, state).toBe("240px");
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("clamps skeleton rows to three or five", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <MantineProvider>
            <SkeletonBlock variant="rows" rows={1} />
            <SkeletonBlock variant="rows" rows={9} />
          </MantineProvider>,
        );
      });
      const blocks = container.querySelectorAll('[data-ui-state="loading"]');
      expect(blocks[0].querySelectorAll("[data-skeleton-row]")).toHaveLength(3);
      expect(blocks[1].querySelectorAll("[data-skeleton-row]")).toHaveLength(5);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("runs the retry action and renders the copyable request id", async () => {
    const retry = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <MantineProvider>
            <ErrorBlock title="Failed" message="Retry later." requestId="req-9" retry={retry} />
          </MantineProvider>,
        );
      });
      expect(container.querySelector("[data-ui-request-id]")?.textContent).toBe("req-9");
      const button = Array.from(container.querySelectorAll("button")).find(
        (node) => (node.textContent ?? "").trim() === "Retry",
      );
      await act(async () => {
        button?.click();
      });
      expect(retry).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
