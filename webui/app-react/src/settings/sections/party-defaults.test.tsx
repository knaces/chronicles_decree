// @vitest-environment happy-dom
// Party defaults section (ui-editor-shell.md 9.2.5): every control writes its
// `defaults` channel leaf, and the structural selects fall back to the
// server-resolved `/profile/effective` value when the profile leaf is absent.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DraftController } from "../../editor/draft-controller";
import { PartyDefaultsSection } from "./party-defaults";

const EFFECTIVE = {
  party: {
    enabled: true,
    trigger_mode: "sticky",
    party_response: "grouped",
    universe_response: "user",
    sort: "position",
    display: "both",
    chain_limit: 4,
    party_generation: { single: "S" },
    universe_generation: {
      user: { header: "UH", footer: "UF", final_instruct: "UI" },
      party: {
        pacing: { select: ["hold", "advance"], index: 1 },
        header: "PH",
        footer: "PF",
        post_instruct: "PI",
        final_instruct: "PIF",
      },
    },
  },
};

function respond(payload: unknown, status = 200): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function makeDraft(values: Record<string, unknown>): {
  draft: DraftController;
  setValue: ReturnType<typeof vi.fn>;
} {
  const setValue = vi.fn();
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
    reload: vi.fn(async () => {}),
    reloadChannel: vi.fn(async () => {}),
    overwrite: vi.fn(async () => "saved" as const),
  } as unknown as DraftController;
  return { draft, setValue };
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <QueryClientProvider client={client}>{tree}</QueryClientProvider>
      </MantineProvider>,
    );
  });
  await flush();
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      client.clear();
    },
  };
}

async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element) as object,
      "value",
    )?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function control(container: Element, name: string): HTMLInputElement | HTMLTextAreaElement {
  const wrapper = container.querySelector(`[data-ui-defaults-field="${name}"]`);
  if (!wrapper) throw new Error(`field ${name} is missing`);
  const element = wrapper.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input",
  );
  if (!element) throw new Error(`field ${name} has no control`);
  return element;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("PartyDefaultsSection", () => {
  it("renders every party control and writes the channel field on edit", async () => {
    vi.stubGlobal("fetch", async () => respond(EFFECTIVE));
    const { draft, setValue } = makeDraft({
      defaults: {
        enabled: true,
        single: "S",
        user: {},
        party: {},
      },
    });
    const view = await mount(<PartyDefaultsSection draft={draft} />);
    try {
      // The stored party leaf is absent, yet the trigger-mode select renders from
      // `/profile/effective`; the prompt textarea is bound to the stored leaf.
      expect(view.container.querySelector('[data-ui-defaults-field="party.trigger_mode"]')).not.toBeNull();
      expect(view.container.querySelector('[data-ui-defaults-field="party.chain_limit"]')).not.toBeNull();
      expect((control(view.container, "party_generation.single") as HTMLTextAreaElement).value).toBe("S");

      await type(control(view.container, "party_generation.single"), "S2");
      expect(setValue).toHaveBeenCalledWith("defaults", "single", "S2");

      await type(control(view.container, "universe_generation.user.header"), "UH2");
      expect(setValue).toHaveBeenCalledWith("defaults", "user.header", "UH2");
    } finally {
      await view.unmount();
    }
  });

  it("reports an effective-settings failure inline instead of hiding the section", async () => {
    vi.stubGlobal("fetch", async () => respond({ error: "chat manager not wired" }, 500));
    const { draft } = makeDraft({ defaults: {} });
    const view = await mount(<PartyDefaultsSection draft={draft} />);
    try {
      expect(view.container.textContent).toContain("Party defaults unavailable");
      expect(view.container.textContent).toContain("chat manager not wired");
    } finally {
      await view.unmount();
    }
  });
});
