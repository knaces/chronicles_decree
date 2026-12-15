// @vitest-environment happy-dom
// Prompt grouping section (ui-editor-shell.md 9.2.5): eight delimiters, each
// bound to its `defaults` leaf and carrying its own seed-unit reset.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import type { DraftController } from "../../editor/draft-controller";
import { PromptGroupingSection } from "./prompt-grouping";

function makeDraft(values: Record<string, unknown>): {
  draft: DraftController;
  setValue: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
} {
  const setValue = vi.fn();
  const reload = vi.fn(async () => {});
  const draft = {
    values,
    form: {} as DraftController["form"],
    setValue,
    isDirty: false,
    dirtyChannels: [],
    status: "clean",
    channelStatus: () => "clean",
    saving: false,
    canSave: false,
    conflict: null,
    saveError: null,
    loadError: null,
    fieldErrors: {},
    save: vi.fn(async () => "saved" as const),
    discard: vi.fn(),
    reload,
    reloadChannel: vi.fn(async () => {}),
    overwrite: vi.fn(async () => "saved" as const),
  } as unknown as DraftController;
  return { draft, setValue, reload };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(tree: ReactElement): Promise<{
  container: HTMLDivElement;
  unmount(): Promise<void>;
}> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{tree}</MantineProvider>);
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

async function type(element: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element) as object,
      "value",
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function input(container: Element, leaf: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(
    `[data-ui-grouping-field="${leaf}"] input`,
  );
  if (!element) throw new Error(`grouping field ${leaf} is missing`);
  return element;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("PromptGroupingSection", () => {
  it("renders all eight delimiters and binds each to its leaf", async () => {
    const { draft, setValue } = makeDraft({
      defaults: {
        instruct_system_header: "<s>",
        instruct_volatile_footer: "</v>",
      },
    });
    const view = await mount(<PromptGroupingSection draft={draft} />);
    try {
      expect(view.container.querySelectorAll("[data-ui-grouping-field]")).toHaveLength(8);
      expect(input(view.container, "instruct_grouping.instruct_system_header").value).toBe("<s>");
      expect(input(view.container, "instruct_grouping.instruct_volatile_footer").value).toBe(
        "</v>",
      );

      await type(input(view.container, "instruct_grouping.instruct_system_header"), "<S2>");
      expect(setValue).toHaveBeenCalledWith("defaults", "instruct_system_header", "<S2>");
    } finally {
      await view.unmount();
    }
  });

  it("posts the scoped seed reimport and reloads the defaults channel", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      calls.push({
        url,
        body: init?.body === undefined ? undefined : JSON.parse(init.body),
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => "{}",
      };
    });
    const { draft, reload } = makeDraft({ defaults: {} });
    const view = await mount(<PromptGroupingSection draft={draft} />);
    try {
      const wrapper = view.container.querySelector(
        '[data-ui-grouping-field="instruct_grouping.instruct_scenario_header"]',
      );
      const reset = wrapper?.closest("[data-ui-override-field]")?.querySelector(
        "[data-ui-override-reset]",
      );
      expect(reset).not.toBeNull();
      await act(async () => {
        (reset as HTMLElement).click();
      });
      await flush();

      expect(calls).toEqual([
        {
          url: "/profile/seeds/reimport",
          body: {
            ids: ["instruct_grouping"],
            fields: { instruct_grouping: ["instruct_scenario_header"] },
            mode: "accept",
          },
        },
      ]);
      expect(reload).toHaveBeenCalledWith("defaults");
    } finally {
      await view.unmount();
    }
  });
});
