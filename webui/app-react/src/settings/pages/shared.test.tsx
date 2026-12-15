// @vitest-environment happy-dom
// Shared folders (ui-editor-shell.md 9.2.5, 5.4): `saveModel: "command"`, so the
// footer renders no Save; the profile folder is for everyone while the public
// folder is a section-level admin gate that also skips its request. The import
// mode is the one control shared by the local import and every folder file.

import { act, useMemo } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ActionRegion } from "../../editor/action-region";
import { clearDraftRuntime, useDraft } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { surfaceIdFor } from "../../editor/editor-surface";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { overlayStack } from "../../shell/overlay-stack";
import { actionRegionProps } from "../page-kit";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { flush, waitUntil } from "../../test/wait-for";
import { page } from "./shared";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "shared");
const BUNDLE = {
  format: "chronicles-bundle",
  version: 1,
  kind: "character",
  exported_at: "2026-12-13T00:00:00Z",
  items: [],
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => (status === 204 ? "" : JSON.stringify(body)),
  } as unknown as Response;
}

interface Server {
  calls: Call[];
  count(method: string, url: string): number;
}

function stubServer(): Server {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url === "/shared/private" && method === "GET") {
      return jsonResponse({
        files: [
          { name: "lore.json", size: 1024, modified: 1700000000 },
          { name: "note.txt", size: 2048, modified: 1700000000 },
        ],
      });
    }
    if (url === "/shared" && method === "GET") {
      return jsonResponse({ files: [{ name: "public.md", size: 12, modified: 1700000000 }] });
    }
    if (url === "/shared/private/lore.json" && method === "GET") {
      return jsonResponse(BUNDLE);
    }
    if (url === "/import?mode=skip" && method === "POST") {
      return jsonResponse({ imported: 1, skipped: 0, renamed: 0, duplicates: 0, updated: 0 });
    }
    if (url === "/shared/private/note.txt" && method === "DELETE") {
      return jsonResponse(null, 204);
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return {
    calls,
    count: (method, url) =>
      calls.filter((call) => call.method === method && call.url === url).length,
  };
}

function context(isAdmin: boolean): SettingsPageContext {
  const entry = settingsTabEntry("shared");
  if (!entry) throw new Error("the shared tab row is missing");
  return {
    uiId: "ui-test",
    isAdmin,
    entry,
    surfaceId: SURFACE,
    defaults: {},
    host: { chatId: null } as unknown as SettingsPageContext["host"],
  };
}

function Harness({ ctx }: { ctx: SettingsPageContext }): ReactElement {
  const channels = useMemo(() => page.channels?.(ctx) ?? [], [ctx]);
  const draft = useDraft(ctx.surfaceId, channels, { title: page.title });
  return (
    <>
      <ActionRegion
        {...actionRegionProps(ctx.surfaceId, draft, {
          saveModel: ctx.entry.saveModel,
          title: page.title,
          destructive: page.destructive?.(ctx, draft),
        })}
      />
      {page.render(ctx, draft)}
    </>
  );
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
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
    () => document.querySelector('[data-ui-shared-file="lore.json"]') !== null,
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

/** The mounted page; the module `view` exists only for the cleanup hook. */
function shown(): Mounted {
  if (view === null) throw new Error("the page is not mounted");
  return view;
}

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  overlayStack.clear();
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function button(container: HTMLElement, selector: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(selector);
  if (!found) throw new Error(`button ${selector} missing`);
  return found;
}

async function clickDialogButton(label: string): Promise<void> {
  const dialog = document.querySelector('[role="dialog"]');
  if (!dialog) throw new Error("no dialog is open");
  const target = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => (element.textContent ?? "").trim() === label,
  );
  if (!target) throw new Error(`dialog button "${label}" missing`);
  await act(async () => {
    target.click();
  });
  await flush();
}

describe("shared page", () => {
  it("renders one action region with no Save (command mode)", async () => {
    stubServer();
    view = await mount(context(false));

    expect(shown().container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown().container.querySelectorAll("[data-ui-save]")).toHaveLength(0);
    expect(
      shown().container
        .querySelector("[data-ui-action-region]")
        ?.getAttribute("data-ui-action-mode"),
    ).toBe("command");
    expect(shown().container.querySelector('[data-ui-page="shared"]')).not.toBeNull();
  });

  it("renders the profile folder for everyone and hides the public one", async () => {
    const server = stubServer();
    view = await mount(context(false));

    expect(shown().container.querySelector('[data-ui-section="shared-profile"]')).not.toBeNull();
    expect(shown().container.querySelector('[data-ui-section="shared-public"]')).toBeNull();
    expect(server.count("GET", "/shared")).toBe(0);
  });

  it("renders the public folder for an admin", async () => {
    const server = stubServer();
    view = await mount(context(true));

    expect(shown().container.querySelector('[data-ui-section="shared-public"]')).not.toBeNull();
    expect(server.count("GET", "/shared")).toBe(1);
    expect(shown().container.querySelector('[data-ui-shared-file="public.md"]')).not.toBeNull();
  });

  it("links downloads and deletes after a named confirm", async () => {
    const server = stubServer();
    view = await mount(context(false));

    expect(
      shown().container
        .querySelector('[data-ui-shared-file="note.txt"] a')
        ?.getAttribute("href"),
    ).toBe("/shared/private/note.txt");

    await act(async () => {
      button(shown().container, '[data-ui-shared-delete="note.txt"]').click();
    });
    await flush();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("note.txt");

    await clickDialogButton("Delete");
    await waitUntil(() => server.count("DELETE", "/shared/private/note.txt") === 1);
  });

  it("imports a shared JSON bundle with the selected mode and reports the tally", async () => {
    const server = stubServer();
    view = await mount(context(false));

    const mode =
      shown().container.querySelector<HTMLInputElement>('[data-ui-shared-mode] input') ??
      shown().container.querySelector<HTMLInputElement>('[data-ui-shared-mode]');
    expect(mode?.value).toBe("Skip duplicates");

    await act(async () => {
      button(shown().container, '[data-ui-shared-import="lore.json"]').click();
    });
    await waitUntil(() => server.count("POST", "/import?mode=skip") === 1);

    const post = server.calls.find((call) => call.url === "/import?mode=skip");
    expect(post?.body).toEqual(BUNDLE);
    expect(shown().container.querySelector("[data-ui-shared-outcome]")?.textContent).toContain(
      "Imported 1",
    );
  });
});
