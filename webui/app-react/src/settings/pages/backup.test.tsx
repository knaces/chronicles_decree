// @vitest-environment happy-dom
// Backup (ui-editor-shell.md 9.2.5; admin, `saveModel: "command"`): no channels
// and no Save at all. List + pending, create, details on demand, download as an
// anchor, staged restore, and a delete that confirms with the backup's name.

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
import { page } from "./backup";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "backup");
const NAME = "2026-12-01_1200";

interface Call {
  url: string;
  method: string;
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
  setStaged(staged: boolean): void;
}

function stubServer(): Server {
  const calls: Call[] = [];
  let staged = false;
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/system/backups" && method === "GET") {
      return jsonResponse({
        backups: [
          { name: NAME, created_at: "2026-12-01T12:00:00Z", files: 4 },
        ],
      });
    }
    if (url === "/system/backups" && method === "POST") {
      return jsonResponse(
        { name: "2026-12-13_0900", created_at: "2026-12-13T09:00:00Z", files: 4 },
        201,
      );
    }
    if (url === "/system/backups/pending") {
      return jsonResponse({
        pending: staged
          ? { source: NAME, staged: "staging-1", created_at: "2026-12-13T09:00:00Z" }
          : null,
        staged,
      });
    }
    if (url === `/system/backups/${NAME}` && method === "GET") {
      return jsonResponse({
        backup: { name: NAME, created_at: "2026-12-01T12:00:00Z", files: 4 },
        manifest: { format: "chronicles-backup", version: 1, files: ["core.db", "users.db"] },
      });
    }
    if (url === `/system/backups/${NAME}/restore` && method === "POST") {
      staged = true;
      return jsonResponse(
        {
          restart_required: true,
          pending: { source: NAME, staged: "staging-1", created_at: "2026-12-13T09:00:00Z" },
        },
        202,
      );
    }
    if (url === `/system/backups/${NAME}` && method === "DELETE") {
      return jsonResponse(null, 204);
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return {
    calls,
    count: (method, url) =>
      calls.filter((call) => call.method === method && call.url === url).length,
    setStaged: (next) => {
      staged = next;
    },
  };
}

function context(): SettingsPageContext {
  const entry = settingsTabEntry("backup");
  if (!entry) throw new Error("the backup tab row is missing");
  return {
    uiId: "ui-test",
    isAdmin: true,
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
  await waitUntil(() => document.querySelector(`[data-ui-backup="${NAME}"]`) !== null);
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

async function clickDialogButton(label: string): Promise<HTMLButtonElement> {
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
  return target;
}

describe("backup page", () => {
  it("renders one action region with no Save (command mode)", async () => {
    stubServer();
    view = await mount(context());

    expect(shown().container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown().container.querySelectorAll("[data-ui-save]")).toHaveLength(0);
    expect(
      shown().container
        .querySelector("[data-ui-action-region]")
        ?.getAttribute("data-ui-action-mode"),
    ).toBe("command");
    expect(shown().container.querySelector('[data-ui-page="backup"]')).not.toBeNull();
  });

  it("lists backups with a download anchor", async () => {
    stubServer();
    view = await mount(context());

    const row = shown().container.querySelector(`[data-ui-backup="${NAME}"]`);
    expect(row?.textContent).toContain(NAME);
    expect(
      row?.querySelector(`[data-ui-backup-download="${NAME}"]`)?.getAttribute("href"),
    ).toBe(`/system/backups/${encodeURIComponent(NAME)}/download`);
  });

  it("creates a backup and refreshes the list", async () => {
    const server = stubServer();
    view = await mount(context());
    const before = server.count("GET", "/system/backups");

    await act(async () => {
      button(shown().container, "[data-ui-backup-create]").click();
    });
    await waitUntil(() => server.count("POST", "/system/backups") === 1);
    await waitUntil(() => server.count("GET", "/system/backups") > before);

    expect(shown().container.querySelector("[data-ui-backup-notice]")?.textContent).toContain(
      "2026-12-13_0900",
    );
  });

  it("expands details on demand", async () => {
    const server = stubServer();
    view = await mount(context());
    expect(shown().container.querySelector(`[data-ui-backup-manifest="${NAME}"]`)).toBeNull();

    await act(async () => {
      button(shown().container, `[data-ui-backup-details="${NAME}"]`).click();
    });
    await waitUntil(
      () => shown().container.querySelector(`[data-ui-backup-manifest="${NAME}"]`) !== null,
    );

    expect(server.count("GET", `/system/backups/${NAME}`)).toBe(1);
    expect(
      shown().container.querySelector(`[data-ui-backup-manifest="${NAME}"]`)?.textContent,
    ).toContain("core.db");
  });

  it("stages a restore behind a confirm and surfaces the pending marker", async () => {
    const server = stubServer();
    view = await mount(context());

    await act(async () => {
      button(shown().container, `[data-ui-backup-restore="${NAME}"]`).click();
    });
    await flush();
    await clickDialogButton("Stage restore");
    await waitUntil(() => server.count("POST", `/system/backups/${NAME}/restore`) === 1);
    await waitUntil(() => shown().container.querySelector("[data-ui-backup-pending]") !== null);

    expect(shown().container.querySelector("[data-ui-backup-pending]")?.textContent).toContain(
      "Restart the server",
    );
  });

  it("deletes only after the typed name matches", async () => {
    const server = stubServer();
    view = await mount(context());

    await act(async () => {
      button(shown().container, `[data-ui-backup-delete="${NAME}"]`).click();
    });
    await flush();

    const dialog = document.querySelector('[role="dialog"]');
    const confirm = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
      (element) => (element.textContent ?? "").trim() === "Delete",
    );
    expect(confirm?.disabled).toBe(true);

    const typed =
      dialog?.querySelector<HTMLInputElement>("[data-ui-confirm-input] input") ??
      dialog?.querySelector<HTMLInputElement>("[data-ui-confirm-input]");
    if (!typed) throw new Error("the typed-confirm input is missing");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(typed, NAME);
      typed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();

    await clickDialogButton("Delete");
    await waitUntil(() => server.count("DELETE", `/system/backups/${NAME}`) === 1);
  });
});
