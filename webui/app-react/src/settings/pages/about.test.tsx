// @vitest-environment happy-dom
// About (ui-editor-shell.md 9.2.5, 5.4): read-only, so no Save exists at all,
// and the operator rows are admin-only. The regression this pins is the Lit
// leak: a non-admin must not issue `GET /system` at all (the route answers 403)
// and must not see the listen/port/auth-mode rows.

import { act, useMemo } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ActionRegion } from "../../editor/action-region";
import { clearDraftRuntime, useDraft } from "../../editor/draft-controller";
import { clearDraft } from "../../editor/draft-store";
import { surfaceIdFor } from "../../editor/editor-surface";
import { clearTabGuards } from "../../shell/tabs/dirty-guard";
import { actionRegionProps } from "../page-kit";
import type { SettingsPageContext } from "../page-kit";
import { settingsTabEntry } from "../tab-map";
import { waitUntil } from "../../test/wait-for";
import { page } from "./about";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "about");

interface Call {
  url: string;
  method: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface Server {
  calls: Call[];
  requests(url: string): number;
}

function stubServer(): Server {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/ui-version") {
      return jsonResponse({ apiVersion: 1, version: "1.2.3" });
    }
    if (url === "/auth/status") {
      return jsonResponse({
        mode: "multi",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "user", password_set: true },
      });
    }
    if (url === "/system") {
      return jsonResponse({
        auth_mode: "multi",
        listen: "0.0.0.0",
        port: "8080",
        version: "1.2.3",
        sqlite: { synchronous: "normal", cache_size_kib: 8000, mmap_size_mb: 16 },
        spaces: { idle_minutes: 30 },
      });
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return {
    calls,
    requests: (url) => calls.filter((call) => call.url === url).length,
  };
}

function context(isAdmin: boolean): SettingsPageContext {
  const entry = settingsTabEntry("about");
  if (!entry) throw new Error("the about tab row is missing");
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
    () =>
      (document.querySelector('[data-ui-about-row="version"]')?.textContent ?? "").includes(
        "1.2.3",
      ) &&
      (document.querySelector('[data-ui-about-row="identity"]')?.textContent ?? "").includes(
        "ann",
      ),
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
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
  Reflect.deleteProperty(globalThis.navigator, "clipboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("about page", () => {
  it("renders one action region and no Save (readonly)", async () => {
    stubServer();
    view = await mount(context(false));

    expect(shown().container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown().container.querySelectorAll("[data-ui-save]")).toHaveLength(0);
    expect(shown().container.querySelector('[data-ui-page="about"]')).not.toBeNull();
    expect(
      shown().container
        .querySelector("[data-ui-action-region]")
        ?.getAttribute("data-ui-action-mode"),
    ).toBe("readonly");
  });

  it("issues no /system request for a non-admin and hides the operator rows", async () => {
    const server = stubServer();
    view = await mount(context(false));

    expect(server.requests("/system")).toBe(0);
    expect(server.requests("/ui-version")).toBe(1);
    expect(shown().container.querySelector('[data-ui-about-row="system-listen"]')).toBeNull();
    expect(shown().container.querySelector('[data-ui-about-row="system-auth-mode"]')).toBeNull();
    expect(shown().container.querySelector('[data-ui-about-row="system-sqlite"]')).toBeNull();
    expect(shown().container.querySelector('[data-ui-about-row="system-spaces"]')).toBeNull();
  });

  it("shows the operator rows for an admin", async () => {
    const server = stubServer();
    view = await mount(context(true));

    expect(server.requests("/system")).toBe(1);
    expect(
      shown().container.querySelector('[data-ui-about-row="system-listen"]')?.textContent,
    ).toContain("0.0.0.0:8080");
    expect(
      shown().container.querySelector('[data-ui-about-row="system-auth-mode"]')?.textContent,
    ).toContain("multi");
    expect(
      shown().container.querySelector('[data-ui-about-row="system-sqlite"]')?.textContent,
    ).toContain("cache_size_kib=8000");
    expect(
      shown().container.querySelector('[data-ui-about-row="system-spaces"]')?.textContent,
    ).toContain("idle_minutes=30");
  });

  it("refreshes every read on command", async () => {
    const server = stubServer();
    view = await mount(context(true));
    expect(server.requests("/system")).toBe(1);

    await act(async () => {
      shown().container.querySelector<HTMLButtonElement>("[data-ui-about-refresh]")?.click();
    });
    await waitUntil(() => server.requests("/system") === 2);
    expect(server.requests("/ui-version")).toBeGreaterThanOrEqual(2);
  });

  it("copies a diagnostics document and reports a clipboard refusal inline", async () => {
    stubServer();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    view = await mount(context(false));

    await act(async () => {
      shown().container.querySelector<HTMLButtonElement>("[data-ui-about-copy]")?.click();
    });
    await waitUntil(
      () => shown().container.querySelector("[data-ui-about-copied]") !== null,
    );

    expect(writeText).toHaveBeenCalledTimes(1);
    const document = String(writeText.mock.calls[0]?.[0] ?? "");
    expect(document).toContain('"version": "1.2.3"');
    expect(document).toContain('"username": "ann"');
    // A non-admin bundle never carries the admin-only system block.
    expect(document).toContain('"system": null');

    writeText.mockRejectedValueOnce(new Error("clipboard blocked"));
    await act(async () => {
      shown().container.querySelector<HTMLButtonElement>("[data-ui-about-copy]")?.click();
    });
    await waitUntil(
      () => shown().container.querySelector("[data-ui-about-copy-error]") !== null,
    );
    expect(shown().container.textContent).toContain("clipboard blocked");
  });
});
