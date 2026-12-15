// @vitest-environment happy-dom
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModeMenu } from "./mode-menu";
import { parseCommand } from "./command-dispatch";

async function mount(element: ReactElement) {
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

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("ModeMenu", () => {
  it("lists exactly Chat and Image and reports the selection", async () => {
    const onChange = vi.fn();
    const view = await mount(<ModeMenu mode="chat" command={null} onChange={onChange} />);
    try {
      const trigger = view.container.querySelector<HTMLElement>('[data-composer-control="mode"]');
      expect(trigger?.getAttribute("aria-label")).toBe("Mode: Chat");
      expect(trigger?.getAttribute("data-composer-mode")).toBe("chat");
      await act(async () => {
        trigger?.click();
      });
      await settle();
      const items = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      const labels = items.map((item) => item.textContent);
      expect(labels).toContain("Chat");
      expect(labels).toContain("Image");
      expect(labels).not.toContain("Party");
      expect(labels).not.toContain("Continue");
      const image = items.find((item) => item.textContent === "Image");
      await act(async () => {
        image?.click();
      });
      expect(onChange).toHaveBeenCalledWith("image");
    } finally {
      await view.unmount();
    }
  });

  it("locks the chip when a command owns the send", async () => {
    const onChange = vi.fn();
    const command = parseCommand("/image a fox");
    const view = await mount(<ModeMenu mode="chat" command={command} onChange={onChange} />);
    try {
      const trigger = view.container.querySelector<HTMLButtonElement>(
        '[data-composer-control="mode"]',
      );
      expect(trigger?.disabled).toBe(true);
      expect(trigger?.getAttribute("aria-label")).toBe("Command: /image");
      expect(trigger?.getAttribute("data-composer-mode")).toBe("command");
      await act(async () => {
        trigger?.click();
      });
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });
});
