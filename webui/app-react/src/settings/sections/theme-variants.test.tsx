// @vitest-environment happy-dom
// Named theme variants (ui-editor-shell.md 5.5, 9.2.4; E-17, A-17, A-19). Every
// mutation is a draft edit: the tests assert the draft writer is called (or
// refused) and that no row write happens without Save.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RowStore } from "../../host/ui-state-row";
import type { UIStateClient } from "../../host/ui-state-client";
import type { HostContext } from "../../host/host-boot";
import type { DraftController } from "../../editor/draft-controller";
import { installEditorLeaveGuard } from "../../editor/leave-guard";
import { overlayStack } from "../../shell/overlay-stack";
import { clearTabGuards, registerDirtyPredicate } from "../../shell/tabs/dirty-guard";
import { setLeaving } from "../../editor/leave-guard";
import { clearThemePreview, getThemePreview } from "../../design/theme-preview";
import {
  createShippedUiConfig,
  createThemeEnvelope,
  normalizeUiConfig,
} from "../../design/ui-config";
import type { ThemeEnvelope, ThemeItem } from "../../design/ui-config";
import { fakeRowStore, fakeRows } from "../../test/rows";
import { waitUntil } from "../../test/wait-for";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { THEME_TOO_LARGE, ThemeVariantsSection } from "./theme-variants";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "settings:chat-config";

function uiConfig(customCss = "") {
  const config = normalizeUiConfig(createShippedUiConfig());
  config.customCss = customCss;
  return config;
}

function envelopeWith(count: number, customCss = ""): ThemeEnvelope {
  const base = createThemeEnvelope();
  const themes: ThemeItem[] = [
    { ...base.themes[0], config: uiConfig(customCss) },
  ];
  for (let index = 1; index < count; index += 1) {
    themes.push({ id: `t${index}`, name: `Theme ${index}`, config: uiConfig() });
  }
  return { activeId: "default", themes };
}

interface FakeDraft {
  draft: DraftController;
  setValue: ReturnType<typeof vi.fn>;
  validate: ReturnType<typeof vi.fn>;
}

function fakeDraft(
  envelope: ThemeEnvelope,
  options: { dirty?: boolean; validateErrors?: boolean } = {},
): FakeDraft {
  const dirty = options.dirty ?? false;
  const setValue = vi.fn();
  const validate = vi.fn(async () => ({
    hasErrors: options.validateErrors ?? false,
    errors: {},
  }));
  const form = { isDirty: vi.fn(() => dirty), validate };
  const draft = {
    values: { appearance: envelope },
    form,
    setValue,
    isDirty: dirty,
    dirtyChannels: dirty ? ["appearance"] : [],
    status: dirty ? "dirty" : "clean",
    channelStatus: () => (dirty ? "dirty" : "clean"),
    saving: false,
    canSave: dirty,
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
  return { draft, setValue, validate };
}

function budgetClient(bytesPerUI: number): UIStateClient {
  return {
    async index() {
      return {
        ui: "test",
        limits: { rowsPerUI: 100, bytesPerUI, bytesPerProfile: 1_000_000 },
        rows: [],
        usage: { rows: 1, bytes: 100 },
      };
    },
  } as unknown as UIStateClient;
}

function buildContext(client: UIStateClient, safeModeStore?: RowStore): SettingsPageContext {
  const entry = settingsTabEntry("chat-config");
  if (!entry) throw new Error("chat-config is missing from the tab map");
  const rows = fakeRows(...(safeModeStore ? [safeModeStore] : []));
  const host = {
    uiId: "test",
    client,
    rows,
    sync: {},
    profileName: "tester",
    chatId: null,
    read: async () => {},
  } as unknown as HostContext;
  return {
    uiId: "test",
    isAdmin: false,
    entry,
    surfaceId: SURFACE,
    defaults: {},
    host,
  };
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(tree: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await waitUntil(() => container.querySelector("[data-ui-theme-copy]") !== null);
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      queryClient.clear();
      container.remove();
    },
  };
}

function button(container: HTMLElement, selector: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(selector);
  if (!found) throw new Error(`button ${selector} missing`);
  return found;
}

/** The newest sheet's action, since a closed modal stays mounted briefly. */
async function clickDialogButton(label: string): Promise<void> {
  const matches = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
    (element) => (element.textContent ?? "").trim() === label,
  );
  const target = matches[matches.length - 1];
  if (!target) throw new Error(`dialog button "${label}" missing`);
  await act(async () => {
    target.click();
  });
}

let view: Mounted | null = null;
let restoreGuard: (() => void) | null = null;

afterEach(async () => {
  restoreGuard?.();
  restoreGuard = null;
  await act(async () => {
    modals.closeAll();
  });
  overlayStack.clear();
  setLeaving(false);
  clearTabGuards(SURFACE);
  clearThemePreview();
  if (view) {
    await view.unmount();
    view = null;
  }
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("theme variants", () => {
  it("previews from the draft while dirty and clears when clean", async () => {
    const dirty = fakeDraft(envelopeWith(2), { dirty: true });
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={dirty.draft} />,
    );
    expect(getThemePreview()).not.toBeNull();

    await view.unmount();
    view = null;
    // Unmount clears the preview even without a discard (A-17).
    expect(getThemePreview()).toBeNull();

    const clean = fakeDraft(envelopeWith(2));
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={clean.draft} />,
    );
    expect(getThemePreview()).toBeNull();
  });

  it("refuses a 13th theme at the 12-item cap and names the refusal", async () => {
    const { draft, setValue } = fakeDraft(envelopeWith(12));
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={draft} />,
    );

    await act(async () => {
      button(view!.container, "[data-ui-theme-copy]").click();
    });
    await waitUntil(() => view?.container.querySelector("[data-ui-theme-error]") !== null);

    const error = view.container.querySelector("[data-ui-theme-error]");
    expect(error?.textContent).toContain("12-theme cap");
    expect(setValue).not.toHaveBeenCalled();
  });

  it("refuses a copy that would exceed the UI state budget instead of letting Save 413", async () => {
    const { draft, setValue } = fakeDraft(envelopeWith(1));
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(100))} draft={draft} />,
    );

    await act(async () => {
      button(view!.container, "[data-ui-theme-copy]").click();
    });
    await waitUntil(() => view?.container.querySelector("[data-ui-theme-error]") !== null);

    expect(view.container.querySelector("[data-ui-theme-error]")?.textContent).toBe(THEME_TOO_LARGE);
    expect(setValue).not.toHaveBeenCalled();
  });

  it("refuses deleting the active theme", async () => {
    const { draft, setValue } = fakeDraft(envelopeWith(2));
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={draft} />,
    );

    await act(async () => {
      button(view!.container, '[data-ui-theme-item="default"] [data-ui-theme-delete]').click();
    });
    await waitUntil(() => view?.container.querySelector("[data-ui-theme-error]") !== null);

    expect(view.container.querySelector("[data-ui-theme-error]")?.textContent).toContain(
      "active theme cannot be deleted",
    );
    expect(setValue).not.toHaveBeenCalled();
  });

  it("refuses deleting the last theme", async () => {
    const { draft, setValue } = fakeDraft(envelopeWith(1));
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={draft} />,
    );

    await act(async () => {
      button(view!.container, '[data-ui-theme-item="default"] [data-ui-theme-delete]').click();
    });
    await waitUntil(() => view?.container.querySelector("[data-ui-theme-error]") !== null);

    expect(view.container.querySelector("[data-ui-theme-error]")?.textContent).toContain(
      "last theme cannot be deleted",
    );
    expect(setValue).not.toHaveBeenCalled();
  });

  it("guards Apply while dirty: Stay keeps the draft, Discard applies", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    restoreGuard = installEditorLeaveGuard();
    registerDirtyPredicate(SURFACE, () => true, { title: "Chat Config" });
    const { draft, setValue } = fakeDraft(envelopeWith(2), { dirty: true });
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={draft} />,
    );

    await act(async () => {
      button(view!.container, '[data-ui-theme-item="t1"] [data-ui-theme-apply]').click();
    });
    await waitUntil(() => document.querySelector("[data-ui-dialog-stay]") !== null);
    expect(document.querySelector("[data-ui-dialog-stay]")).not.toBeNull();

    await clickDialogButton("Stay");
    expect(setValue).not.toHaveBeenCalled();

    // The stay sheet must be gone before the next Apply opens its own sheet.
    await waitUntil(() => document.querySelector("[data-ui-dialog-stay]") === null);

    await act(async () => {
      button(view!.container, '[data-ui-theme-item="t1"] [data-ui-theme-apply]').click();
    });
    await waitUntil(() => document.querySelector("[data-ui-dialog-stay]") !== null);
    await clickDialogButton("Discard");
    await waitUntil(() => setValue.mock.calls.length === 1);

    expect(setValue).toHaveBeenCalledTimes(1);
    const [, , next] = setValue.mock.calls[0] as [string, string, ThemeEnvelope];
    expect(next.activeId).toBe("t1");
  });

  it("reports blocked custom CSS rules and the byte budget", async () => {
    const { draft, setValue } = fakeDraft(envelopeWith(1, "@import url(https://example.test/a.css);"));
    view = await mount(
      <ThemeVariantsSection context={buildContext(budgetClient(1_000_000))} draft={draft} />,
    );

    expect(view.container.querySelector("[data-ui-css-blocked]")?.textContent).toContain(
      "1 blocked rule",
    );
    expect(view.container.querySelector("[data-ui-css-budget]")?.textContent).toContain(
      "/ 20480 bytes",
    );
    // Rendering the sanitized diagnostics is read-only.
    expect(setValue).not.toHaveBeenCalled();
  });

  it("keeps safe mode a command on the prefs row, never a draft field", async () => {
    const safeModeStore = fakeRowStore({ namespace: "prefs", key: "safeMode" }, false);
    const { draft, setValue } = fakeDraft(envelopeWith(1));
    view = await mount(
      <ThemeVariantsSection
        context={buildContext(budgetClient(1_000_000), safeModeStore)}
        draft={draft}
      />,
    );

    const toggle = view.container.querySelector<HTMLInputElement>("[data-ui-safe-mode] input");
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
    });

    expect(safeModeStore.set).toHaveBeenCalledWith(true);
    expect(setValue).not.toHaveBeenCalled();
  });
});
