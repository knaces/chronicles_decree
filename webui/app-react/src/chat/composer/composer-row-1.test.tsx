// @vitest-environment happy-dom
import { act, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ComposerRow1 } from "./composer-row-1";

function Harness({
  onChange,
  onKeyDown,
  slashOpen = false,
}: {
  onChange(value: string, caret: number): void;
  onKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void;
  slashOpen?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <MantineProvider>
      <ComposerRow1
        meter={<span data-meter />}
        send={<button data-send type="button" />}
        textareaRef={ref}
        text="hello"
        onChange={onChange}
        onKeyDown={onKeyDown}
        slashOpen={slashOpen}
        activeDescendant="slash-option-cmd-image"
        slashListId="composer-slash-menu"
      />
    </MantineProvider>
  );
}

async function mount(element: ReactElement) {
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

describe("ComposerRow1", () => {
  it("is the required group with meter, textarea, and send", async () => {
    const view = await mount(<Harness onChange={() => {}} onKeyDown={() => {}} />);
    try {
      const group = view.container.querySelector('[data-toolbar-group="required"]');
      expect(group).not.toBeNull();
      expect(group?.getAttribute("data-composer-row")).toBe("1");
      expect(group?.querySelector("[data-meter]")).not.toBeNull();
      expect(group?.querySelector("[data-composer-input]")).not.toBeNull();
      expect(group?.querySelector("[data-send]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("forwards the caret with the changed text", async () => {
    const onChange = vi.fn();
    const view = await mount(<Harness onChange={onChange} onKeyDown={() => {}} />);
    try {
      const input = view.container.querySelector<HTMLTextAreaElement>("[data-composer-input]");
      if (!input) throw new Error("missing textarea");
      // React patches the instance `value` setter (its change tracker), so the
      // native prototype setter is the only way to produce a real change event.
      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      );
      descriptor?.set?.call(input, "hello world");
      input.setSelectionRange(5, 5);
      await act(async () => {
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(onChange).toHaveBeenCalledWith("hello world", 5);
    } finally {
      await view.unmount();
    }
  });

  it("exposes the slash list wiring only while open", async () => {
    const view = await mount(<Harness onChange={() => {}} onKeyDown={() => {}} slashOpen />);
    try {
      const input = view.container.querySelector<HTMLTextAreaElement>("[data-composer-input]");
      expect(input?.getAttribute("aria-expanded")).toBe("true");
      expect(input?.getAttribute("aria-activedescendant")).toBe("slash-option-cmd-image");
      expect(input?.getAttribute("aria-controls")).toBe("composer-slash-menu");
    } finally {
      await view.unmount();
    }
  });

  it("forwards keydown to the composer handler", async () => {
    const onKeyDown = vi.fn();
    const view = await mount(<Harness onChange={() => {}} onKeyDown={onKeyDown} />);
    try {
      const input = view.container.querySelector<HTMLTextAreaElement>("[data-composer-input]");
      await act(async () => {
        input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(onKeyDown).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
