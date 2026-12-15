// @vitest-environment happy-dom
// New-chat cast and promptbook section (ui-editor-shell.md 9.2.5): the lists
// come from `GET /characters` / `GET /promptbook`, and the selected identifiers
// (character names, promptbook entry names) replace the whole root array.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DraftController } from "../../editor/draft-controller";
import { NewChatsSection } from "./new-chats";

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

function checkbox(container: Element, value: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(`input[value="${value}"]`);
  if (!element) throw new Error(`checkbox ${value} is missing`);
  return element;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("NewChatsSection", () => {
  it("lists library names and replaces the root array on toggle", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      respond(
        url === "/characters"
          ? { characters: [{ name: "Mira" }, { name: "Bea" }] }
          : { entries: [{ name: "Lore" }, { name: "Tone" }] },
      ),
    );
    const { draft, setValue } = makeDraft({
      defaults: { characters: ["Mira"], promptbook: [] },
    });
    const view = await mount(<NewChatsSection draft={draft} />);
    try {
      expect(checkbox(view.container, "Mira").checked).toBe(true);
      expect(checkbox(view.container, "Tone").checked).toBe(false);

      await act(async () => {
        checkbox(view.container, "Bea").click();
      });
      expect(setValue).toHaveBeenCalledWith("defaults", "characters", ["Mira", "Bea"]);

      await act(async () => {
        checkbox(view.container, "Tone").click();
      });
      expect(setValue).toHaveBeenCalledWith("defaults", "promptbook", ["Tone"]);
    } finally {
      await view.unmount();
    }
  });

  it("shows the failed list with a retry instead of an empty picker", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url === "/characters"
        ? respond({ characters: [{ name: "Mira" }] })
        : respond({ error: "promptbook unavailable" }, 500),
    );
    const { draft } = makeDraft({ defaults: { characters: [], promptbook: [] } });
    const view = await mount(<NewChatsSection draft={draft} />);
    try {
      expect(view.container.textContent).toContain("Default promptbook attachments unavailable");
      expect(view.container.textContent).toContain("promptbook unavailable");
    } finally {
      await view.unmount();
    }
  });
});
