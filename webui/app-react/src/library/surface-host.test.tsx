// @vitest-environment happy-dom
// The one library surface host (ui-remaining-surfaces.md 13 Phase 7, D-7-1):
// one `EditorShell` at the caller's host, one `useDraft` on the caller's
// identity, the surface footer as the only action region, and the `Ctrl/Cmd+S`
// binding registered into the one document registry. The three editor hosts are
// the only thing the page and the lorebook window disagree on.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ActionRegion } from "../editor/action-region";
import { CollectionDetail } from "../collections/collection-detail";
import { clearDraftRuntime } from "../editor/draft-controller";
import { clearDraft } from "../editor/draft-store";
import { clearTabGuards, isTabDirty } from "../shell/tabs/dirty-guard";
import { shellKeyRegistry } from "../shell/key-scope";
import { flush } from "../test/wait-for";
import { LibrarySurfaceHost } from "./surface-host";
import type { LibrarySurfaceContext, LibrarySurfaceDef } from "./surface";

vi.setConfig({ testTimeout: 20_000 });

const SURFACE_ID = "library:lorebook";

function context(overrides: Partial<LibrarySurfaceContext> = {}): LibrarySurfaceContext {
  return {
    isAdmin: false,
    kind: "lorebook",
    surfaceId: SURFACE_ID,
    chatId: null,
    ...overrides,
  };
}

interface Fixture {
  def: LibrarySurfaceDef;
  channels: ReturnType<typeof vi.fn>;
}

/**
 * A surface that places the host's action props in the one detail footer and
 * lets the test select a row and edit its channel.
 */
function fixture(): Fixture {
  const channels = vi.fn((ctx: LibrarySurfaceContext, selection: string | null) => {
    if (selection === null) return [];
    const id = `${ctx.surfaceId}#${selection}`;
    return [
      {
        id,
        load: async () => ({ value: { name: "" }, token: "" }),
        writer: async (next: unknown) => ({ value: next, token: "" }),
      },
    ];
  });
  return {
    channels,
    def: {
      id: "lorebook",
      title: "Lorebook",
      channels: channels as unknown as LibrarySurfaceDef["channels"],
      render: ({ actions, ctx, draft, selection, onSelect }) => (
        <CollectionDetail
          title="Book"
          compact={false}
          selectionKey={selection}
          footer={<ActionRegion {...actions} />}
        >
          <button type="button" data-ui-test-select onClick={() => onSelect("book:world:1")}>
            select
          </button>
          <button
            type="button"
            data-ui-test-edit
            onClick={() => {
              if (selection === null) return;
              draft.setValue(`${ctx.surfaceId}#${selection}`, "name", "edited");
            }}
          >
            edit
          </button>
          <span data-ui-test-selection>{selection ?? "none"}</span>
        </CollectionDetail>
      ),
    },
  };
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{node}</MantineProvider>);
  });
  await flush();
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

function saveButton(view: Mounted): HTMLButtonElement {
  const button = view.container.querySelector<HTMLButtonElement>("[data-ui-save]");
  if (!button) throw new Error("the detail footer has no Save");
  return button;
}

async function click(view: Mounted, hook: string): Promise<void> {
  const button = view.container.querySelector<HTMLButtonElement>(`[${hook}]`);
  if (!button) throw new Error(`no ${hook}`);
  await act(async () => {
    button.click();
  });
  await flush();
}

afterEach(() => {
  clearDraft(SURFACE_ID);
  clearDraftRuntime(SURFACE_ID);
  clearTabGuards(SURFACE_ID);
  document.body.innerHTML = "";
});

describe("library surface host", () => {
  it("renders one editor shell and one action region at each editor host", async () => {
    for (const [host, header, transfer] of [
      ["page", true, true],
      ["window", false, false],
      ["popout", true, true],
    ] as const) {
      const { def } = fixture();
      const view = await mount(
        <LibrarySurfaceHost
          ctx={context()}
          def={def}
          host={host}
          scope={host === "page" ? "profile" : "chat"}
          title="Lorebook"
          onClose={() => {}}
        />,
      );

      const root = view.container.querySelector("[data-ui-editor-root]");
      expect(root?.getAttribute("data-ui-editor-host"), `${host} shell`).toBe(host);
      expect(view.container.querySelectorAll("[data-ui-action-region]"), `${host} regions`).toHaveLength(1);
      expect(
        view.container.querySelector("[data-ui-editor-header]") !== null,
        `${host} header`,
      ).toBe(header);
      expect(
        view.container.querySelector('[data-ui-transfer="close"]') !== null,
        `${host} close`,
      ).toBe(transfer);

      await view.unmount();
    }
  });

  it("enables the footer Save only while the selected channel is dirty", async () => {
    const { def } = fixture();
    const view = await mount(
      <LibrarySurfaceHost
        ctx={context()}
        def={def}
        host="window"
        scope="chat"
        title="Lorebook"
        onClose={() => {}}
      />,
    );

    expect(saveButton(view).disabled).toBe(true);
    await click(view, "data-ui-test-select");
    expect(view.container.querySelector("[data-ui-test-selection]")?.textContent).toBe("book:world:1");
    expect(saveButton(view).disabled).toBe(true);

    await click(view, "data-ui-test-edit");
    expect(saveButton(view).disabled).toBe(false);
    expect(isTabDirty(SURFACE_ID)).toBe(true);

    await view.unmount();
  });

  it("re-derives the channels from the live selection", async () => {
    const { def, channels } = fixture();
    const view = await mount(
      <LibrarySurfaceHost
        ctx={context()}
        def={def}
        host="window"
        scope="chat"
        title="Lorebook"
        onClose={() => {}}
      />,
    );
    // The first call has no selection; after a select the host asks again.
    expect(channels).toHaveBeenCalledWith(expect.objectContaining({ surfaceId: SURFACE_ID }), null);
    await click(view, "data-ui-test-select");
    expect(channels).toHaveBeenLastCalledWith(
      expect.objectContaining({ surfaceId: SURFACE_ID }),
      "book:world:1",
    );
    await view.unmount();
  });

  it("registers the save binding while dirty and disposes it on unmount", async () => {
    const hasSave = (): boolean =>
      shellKeyRegistry.bindings().some((binding) => binding.id === "editor.save");
    const { def } = fixture();
    const view = await mount(
      <LibrarySurfaceHost
        ctx={context()}
        def={def}
        host="window"
        scope="chat"
        title="Lorebook"
        onClose={() => {}}
      />,
    );

    expect(hasSave()).toBe(false);
    await click(view, "data-ui-test-select");
    await click(view, "data-ui-test-edit");
    expect(hasSave()).toBe(true);

    await view.unmount();
    expect(hasSave()).toBe(false);
  });
});
