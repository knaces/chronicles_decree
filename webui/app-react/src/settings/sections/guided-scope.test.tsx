// @vitest-environment happy-dom
// Guided generation section (ui-editor-shell.md 9.2.5): the scope picker reads
// the channel's keys, both fields are draft edits, and "Reset to seeded" is a
// command that DELETEs the scope and reloads the channel (guarded while the
// channel is dirty). A failed reset reports inline and never touches the draft.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { modals } from "@mantine/modals";
import type { DraftController } from "../../editor/draft-controller";
import { GuidedScopeSection } from "./guided-scope";

vi.mock("@mantine/modals", () => ({
  modals: {
    // The guard sheet is covered by `discardGuard`; here it auto-confirms so the
    // command path is observable.
    openConfirmModal: vi.fn((options: { onConfirm?: () => void }) => {
      options.onConfirm?.();
    }),
  },
}));

function makeDraft(
  values: Record<string, unknown>,
  options: {
    fieldErrors?: Record<string, Record<string, string>>;
    dirtyChannels?: string[];
  } = {},
): {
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
    isDirty: (options.dirtyChannels ?? []).length > 0,
    dirtyChannels: options.dirtyChannels ?? [],
    status: "clean",
    channelStatus: () => "clean",
    saving: false,
    canSave: false,
    conflict: null,
    saveError: null,
    loadError: null,
    fieldErrors: options.fieldErrors ?? {},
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

async function type(element: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element) as object,
      "value",
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function textarea(container: Element, wrapper: string): HTMLTextAreaElement {
  const element = container.querySelector<HTMLTextAreaElement>(`${wrapper} textarea`);
  if (!element) throw new Error(`${wrapper} textarea is missing`);
  return element;
}

function respond(payload: unknown, status = 200): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

const VALUES = {
  guided: {
    universe: { template: "U", schema: "{}" },
    scenario: { template: "SC", schema: '{"type":"object"}' },
  },
};

interface Call {
  url: string;
  method: string;
}

function stubDelete(handler: () => unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return handler();
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("GuidedScopeSection", () => {
  it("shows the first scope's fields and writes the scoped draft path", async () => {
    const { draft, setValue } = makeDraft(VALUES);
    const view = await mount(<GuidedScopeSection draft={draft} />);
    try {
      expect(view.container.querySelector("[data-ui-guided-scope]")).not.toBeNull();
      expect(textarea(view.container, "[data-ui-guided-template]").value).toBe("U");
      expect(textarea(view.container, "[data-ui-guided-schema]").value).toBe("{}");

      await type(textarea(view.container, "[data-ui-guided-template]"), "U2");
      expect(setValue).toHaveBeenCalledWith("guided", "universe.template", "U2");

      await type(textarea(view.container, "[data-ui-guided-schema]"), '{"a":1}');
      expect(setValue).toHaveBeenCalledWith("guided", "universe.schema", '{"a":1}');
    } finally {
      await view.unmount();
    }
  });

  it("resets a clean channel with one DELETE and a channel reload, never a draft write", async () => {
    const calls = stubDelete(() => respond({ kind: "universe", template: "U", schema: "{}" }));
    const { draft, setValue, reload } = makeDraft(VALUES);
    const view = await mount(<GuidedScopeSection draft={draft} />);
    try {
      await act(async () => {
        (view.container.querySelector("[data-ui-guided-reset]") as HTMLElement).click();
      });
      await flush();

      expect(calls).toEqual([{ url: "/guided/universe", method: "DELETE" }]);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledWith("guided");
      expect(setValue).not.toHaveBeenCalled();
      expect(modals.openConfirmModal).not.toHaveBeenCalled();
      expect(view.container.querySelector("[data-ui-guided-reset-error]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("confirms before resetting a dirty channel", async () => {
    const calls = stubDelete(() => respond({ kind: "universe", template: "U", schema: "{}" }));
    const { draft, reload } = makeDraft(VALUES, { dirtyChannels: ["guided"] });
    const view = await mount(<GuidedScopeSection draft={draft} />);
    try {
      await act(async () => {
        (view.container.querySelector("[data-ui-guided-reset]") as HTMLElement).click();
      });
      await flush();

      expect(modals.openConfirmModal).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([{ url: "/guided/universe", method: "DELETE" }]);
      expect(reload).toHaveBeenCalledWith("guided");
    } finally {
      await view.unmount();
    }
  });

  it("keeps the dirty draft and reports a failed DELETE inline", async () => {
    const calls = stubDelete(() => respond({ error: "seed reimport failed" }, 500));
    const { draft, setValue, reload } = makeDraft(VALUES, { dirtyChannels: ["guided"] });
    const view = await mount(<GuidedScopeSection draft={draft} />);
    try {
      await act(async () => {
        (view.container.querySelector("[data-ui-guided-reset]") as HTMLElement).click();
      });
      await flush();

      expect(calls).toEqual([{ url: "/guided/universe", method: "DELETE" }]);
      expect(reload).not.toHaveBeenCalled();
      expect(setValue).not.toHaveBeenCalled();
      expect(draft.dirtyChannels).toContain("guided");
      expect(view.container.querySelector("[data-ui-guided-reset-error]")?.textContent).toBe(
        "seed reimport failed",
      );
    } finally {
      await view.unmount();
    }
  });

  it("renders the channel's schema field error", async () => {
    const { draft } = makeDraft(VALUES, {
      fieldErrors: { guided: { "universe.schema": "Invalid JSON" } },
    });
    const view = await mount(<GuidedScopeSection draft={draft} />);
    try {
      expect(view.container.textContent).toContain("Invalid JSON");
    } finally {
      await view.unmount();
    }
  });
});
