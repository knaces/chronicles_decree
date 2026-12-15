// @vitest-environment happy-dom
// Chat Config page (ui-editor-shell.md 5.5, 9.2.5; E-12). One surface, one
// action region, two channels: the tests drive the real page through the same
// `useDraft` + `actionRegionProps` bridge the settings host uses.
//
// The file lives beside the page in `pages/`: `page-registry.ts` globs
// `./pages/*.tsx` but excludes `./pages/*.test.tsx`, so a page test here is not
// imported as a page module.

import { act, useMemo } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  UiStateConflictError,
  type Row,
  type UIStateClient,
} from "../../host/ui-state-client";
import type { HostContext } from "../../host/host-boot";
import { EditorShell } from "../../editor/editor-shell";
import { useDraft } from "../../editor/draft-controller";
import { clearDraftRuntime } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { clearThemePreview, getThemePreview } from "../../design/theme-preview";
import { createThemeEnvelope } from "../../design/ui-config";
import type { ThemeEnvelope } from "../../design/ui-config";
import { fakeRowStore, fakeRows } from "../../test/rows";
import { waitUntil } from "../../test/wait-for";
import { actionRegionProps } from "../page-kit";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { page } from "./chat-config";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = "settings:chat-config";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

/** React tracks the previous value, so the prototype setter is the only way in. */
function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function themeRow(value: unknown, revision: number): Row {
  return {
    namespace: "theme",
    key: "active",
    scope: "ui",
    revision,
    schemaVersion: 1,
    updatedAt: 1,
    bytes: 1,
    value,
  };
}

interface FakeClientOptions {
  putError?: Error;
  /** Records write order next to the profile stub's entries. */
  sequence?: string[];
}

function fakeClient(theme: { value: unknown; revision: number }, options: FakeClientOptions = {}) {
  const puts: Array<{ namespace: string; key: string; revision: number; value: unknown }> = [];
  const client = {
    async get() {
      return themeRow(theme.value, theme.revision);
    },
    async put(
      namespace: string,
      key: string,
      request: { revision: number; value: unknown },
    ): Promise<Row> {
      if (options.putError) throw options.putError;
      puts.push({ namespace, key, revision: request.revision, value: request.value });
      options.sequence?.push("appearance");
      theme.revision += 1;
      theme.value = request.value;
      return themeRow(theme.value, theme.revision);
    },
    async index() {
      return {
        ui: "test",
        limits: { rowsPerUI: 100, bytesPerUI: 1_000_000, bytesPerProfile: 1_000_000 },
        rows: [],
        usage: { rows: 2, bytes: 200 },
      };
    },
  };
  return { client: client as unknown as UIStateClient, puts };
}

function buildContext(client: UIStateClient): SettingsPageContext {
  const entry = settingsTabEntry("chat-config");
  if (!entry) throw new Error("chat-config is missing from the tab map");
  const themeStore = fakeRowStore(
    { namespace: "theme", key: "active" },
    createThemeEnvelope(),
    { revision: 3 },
  );
  const safeModeStore = fakeRowStore({ namespace: "prefs", key: "safeMode" }, false);
  const host = {
    uiId: "test",
    client,
    rows: fakeRows(themeStore, safeModeStore),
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

interface ProfileStub {
  calls: string[];
  patches: Array<Record<string, unknown>>;
}

function stubProfile(options: { patchError?: boolean; sequence?: string[] } = {}): ProfileStub {
  const calls: string[] = [];
  const patches: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url === "/user") {
      if (method === "PATCH") {
        if (options.patchError) return jsonResponse({ error: "profile write failed" }, 500);
        const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
        patches.push(body);
        options.sequence?.push("history");
        return jsonResponse({
          name: "",
          config: body.config ?? {},
          updated_at: "2026-12-13T00:00:02Z",
        });
      }
      return jsonResponse({
        name: "",
        config: { history: { main_turns: 150 } },
        updated_at: "2026-12-13T00:00:01Z",
      });
    }
    if (url === "/profile/effective") {
      return jsonResponse({
        history: {
          main_turns: 200,
          main_images: 50,
          older_turns: 100,
          older_images: 50,
          default_filter: "all",
        },
      });
    }
    return jsonResponse({ error: `unexpected request ${url}` }, 500);
  });
  return { calls, patches };
}

function Harness({ ctx }: { ctx: SettingsPageContext }): ReactElement {
  const channels = useMemo(() => page.channels?.(ctx) ?? [], [ctx]);
  const draft = useDraft(ctx.surfaceId, channels, { title: page.title });
  return (
    <EditorShell
      host="page"
      title={page.title}
      scope="profile"
      bounds="page"
      surfaceId={ctx.surfaceId}
      actions={actionRegionProps(ctx.surfaceId, draft, {
        saveModel: "draft",
        title: page.title,
      })}
    >
      {page.render(ctx, draft)}
    </EditorShell>
  );
}

async function mount(ctx: SettingsPageContext): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={queryClient}>
            <Harness ctx={ctx} />
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await waitUntil(
    () =>
      container.querySelector('[data-ui-page="chat-config"]') !== null &&
      container.querySelector('[data-ui-history-field="main_turns"] input') !== null &&
      container.querySelector('[data-ui-theme-field="fontBody"] input') !== null,
  );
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

let view: Mounted | null = null;

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
  clearThemePreview();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function numberInput(container: HTMLElement, selector: string): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(`${selector} input`);
  if (!input) throw new Error(`input ${selector} missing`);
  return input;
}

describe("chat-config page", () => {
  it("renders exactly one action region and no page-owned footer", async () => {
    stubProfile();
    const { client } = fakeClient({ value: createThemeEnvelope(), revision: 3 });
    view = await mount(buildContext(client));

    expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(view.container.querySelectorAll("footer")).toHaveLength(1);
    expect(view.container.querySelector('[data-ui-page="chat-config"]')).not.toBeNull();
  });

  it("binds history leaves from config, fills absent ones from the effective read, and dirties the surface", async () => {
    const profile = stubProfile();
    const { client } = fakeClient({ value: createThemeEnvelope(), revision: 3 });
    view = await mount(buildContext(client));

    const mainTurns = numberInput(view.container, '[data-ui-history-field="main_turns"]');
    const olderTurns = numberInput(view.container, '[data-ui-history-field="older_turns"]');
    // The history channel loads beside the theme row; both must have landed.
    await waitUntil(
      () =>
        numberInput(view!.container, '[data-ui-history-field="main_turns"]').value === "150" &&
        numberInput(view!.container, '[data-ui-history-field="older_turns"]').value === "100",
    );

    // Explicit override wins over the effective value; the absent leaf is filled.
    expect(mainTurns.value).toBe("150");
    expect(olderTurns.value).toBe("100");

    await act(async () => {
      setInputValue(mainTurns, "300");
    });
    const region = view.container.querySelector("[data-ui-action-region]");
    expect(region?.getAttribute("data-ui-dirty")).toBe("true");
    expect(view.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(false);

    await act(async () => {
      view?.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.click();
    });
    await waitUntil(() => profile.patches.length === 1);

    expect(profile.patches).toHaveLength(1);
    const history = (profile.patches[0].config as Record<string, unknown>).history;
    expect(history).toEqual({
      main_turns: 300,
      main_images: 50,
      older_turns: 100,
      older_images: 50,
      default_filter: "all",
    });
  });

  it("previews an appearance edit and keeps it inside the same save", async () => {
    stubProfile();
    const { client } = fakeClient({ value: createThemeEnvelope(), revision: 3 });
    view = await mount(buildContext(client));
    expect(getThemePreview()).toBeNull();

    const fontBody = numberInput(view.container, '[data-ui-theme-field="fontBody"]');
    await act(async () => {
      setInputValue(fontBody, "18");
    });

    const preview = getThemePreview();
    expect(preview).not.toBeNull();
    const active = (preview as ThemeEnvelope).themes.find(
      (item) => item.id === (preview as ThemeEnvelope).activeId,
    );
    expect(active?.config.fontBody).toBe(18);

    expect(view.container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty")).toBe(
      "true",
    );
    expect(view.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(view.container.querySelectorAll("[data-ui-save]")).toHaveLength(1);
  });

  it("saves both dirty channels in channel order", async () => {
    const sequence: string[] = [];
    stubProfile({ sequence });
    const { client, puts } = fakeClient(
      { value: createThemeEnvelope(), revision: 3 },
      { sequence },
    );
    view = await mount(buildContext(client));

    const mainTurns = numberInput(view.container, '[data-ui-history-field="main_turns"]');
    const fontBody = numberInput(view.container, '[data-ui-theme-field="fontBody"]');
    await act(async () => {
      setInputValue(mainTurns, "300");
      setInputValue(fontBody, "18");
    });
    await act(async () => {
      view?.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.click();
    });
    await waitUntil(() => puts.length === 1);

    expect(sequence).toEqual(["history", "appearance"]);
    expect(puts).toHaveLength(1);
    expect(puts[0].namespace).toBe("theme");
    expect(puts[0].key).toBe("active");
    // The loaded row revision is the conditional token.
    expect(puts[0].revision).toBe(3);
  });

  it("renders the conflict alert only after a real 409 on the appearance channel", async () => {
    stubProfile();
    const conflictRow = themeRow(createThemeEnvelope(), 9);
    const { client } = fakeClient(
      { value: createThemeEnvelope(), revision: 3 },
      { putError: new UiStateConflictError("changed elsewhere", conflictRow) },
    );
    view = await mount(buildContext(client));

    const fontBody = numberInput(view.container, '[data-ui-theme-field="fontBody"]');
    await act(async () => {
      setInputValue(fontBody, "18");
    });
    expect(view.container.querySelector('[data-ui-alert="conflict"]')).toBeNull();

    await act(async () => {
      view?.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.click();
    });
    await waitUntil(() => view?.container.querySelector('[data-ui-alert="conflict"]') !== null);

    expect(view.container.querySelector('[data-ui-alert="conflict"]')).not.toBeNull();
  });

  it("names the failing channel when only one of two channels saves", async () => {
    stubProfile({ patchError: true });
    const { client, puts } = fakeClient({ value: createThemeEnvelope(), revision: 3 });
    view = await mount(buildContext(client));

    const mainTurns = numberInput(view.container, '[data-ui-history-field="main_turns"]');
    const fontBody = numberInput(view.container, '[data-ui-theme-field="fontBody"]');
    await act(async () => {
      setInputValue(mainTurns, "300");
      setInputValue(fontBody, "18");
    });
    await act(async () => {
      view?.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.click();
    });
    await waitUntil(() => view?.container.querySelector('[data-ui-alert="error"]') !== null);

    const alert = view.container.querySelector('[data-ui-alert="error"]');
    expect(alert?.textContent).toContain("History: profile write failed");
    // The save stops at the first failure: the appearance channel never wrote.
    expect(puts).toHaveLength(0);
    expect(view.container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty")).toBe(
      "true",
    );
  });
});
