// @vitest-environment happy-dom
// Profile & account (ui-editor-shell.md 9.2.5, 5.5): identity is the one draft
// channel, the account/session commands write immediately, and the destructive
// Reset profile action reloads every channel after the wipe. The host renders
// the action region; the page owns no footer.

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
import { page } from "./profile";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const SURFACE = surfaceIdFor("settings", "profile");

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Server {
  calls: Call[];
  userReads(): number;
  patch(id: "GET" | "PATCH"): Call | undefined;
}

function stubServer(options: { resetFails?: boolean } = {}): Server {
  const calls: Call[] = [];
  const sessions = [
    { id: "sess-current", created_at: 1700000000, last_seen_at: 1700000100, current: true },
    { id: "sess-other", created_at: 1690000000, last_seen_at: 1690000100, current: false },
  ];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url === "/user" && method === "GET") {
      return jsonResponse({ name: "Ann", note: "hello", config: {}, updated_at: "t1" });
    }
    if (url === "/user" && method === "PATCH") {
      return jsonResponse({
        name: isRecord(body) && typeof body.name === "string" ? body.name : "Ann",
        note: isRecord(body) && typeof body.note === "string" ? body.note : "hello",
        config: {},
        updated_at: "t2",
      });
    }
    if (url === "/auth/status") {
      return jsonResponse({
        mode: "single",
        setup_required: false,
        authenticated: true,
        user: { id: 1, username: "ann", role: "admin", password_set: true },
      });
    }
    if (url === "/account/sessions") {
      return jsonResponse({ sessions });
    }
    if (url === "/account/password") {
      return jsonResponse(null, 204);
    }
    if (url === "/profile/reset") {
      if (options.resetFails === true) {
        return jsonResponse({ error: "reset exploded" }, 500);
      }
      return jsonResponse({ chats: 2, connections_cleared: false });
    }
    return jsonResponse({ error: `unexpected ${method} ${url}` }, 500);
  });
  return {
    calls,
    userReads: () =>
      calls.filter((call) => call.url === "/user" && call.method === "GET").length,
    patch: (id) => calls.find((call) => call.url === "/user" && call.method === id),
  };
}

function context(): SettingsPageContext {
  const entry = settingsTabEntry("profile");
  if (!entry) throw new Error("the profile tab row is missing");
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
  await waitUntil(
    () =>
      document.querySelector('[data-ui-identity-field="name"]') !== null &&
      document.querySelector('[data-ui-section="sessions"]') !== null,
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

function input(container: HTMLElement, selector: string): HTMLInputElement {
  // Mantine spreads `data-*` onto the native control; a wrapper the page adds
  // keeps it on the element itself, so both shapes are accepted.
  const found =
    container.querySelector<HTMLInputElement>(`${selector} input`) ??
    container.querySelector<HTMLInputElement>(selector);
  if (!found) throw new Error(`input ${selector} missing`);
  return found;
}

function button(container: HTMLElement, selector: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(selector);
  if (!found) throw new Error(`button ${selector} missing`);
  return found;
}

/** The newest sheet's action (the footer destructive action shares the label). */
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

describe("profile page", () => {
  it("renders exactly one action region with the host's footer", async () => {
    stubServer();
    view = await mount(context());

    expect(shown().container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown().container.querySelectorAll("footer")).toHaveLength(1);
    expect(shown().container.querySelector('[data-ui-page="profile"]')).not.toBeNull();
    // Party/guided/cast moved to the defaults page (D-170) and must not return.
    expect(shown().container.querySelector('[data-ui-section="party"]')).toBeNull();
  });

  it("binds identity from GET /user and saves one PATCH", async () => {
    const server = stubServer();
    view = await mount(context());

    const name = input(shown().container, '[data-ui-identity-field="name"]');
    expect(name.value).toBe("Ann");
    await type(name, "Alyx");

    expect(
      shown().container.querySelector("[data-ui-action-region]")?.getAttribute("data-ui-dirty"),
    ).toBe("true");

    await act(async () => {
      button(shown().container, "[data-ui-save]").click();
    });
    await flush();

    const patch = server.patch("PATCH");
    expect(patch?.body).toEqual({ name: "Alyx", note: "hello" });
  });

  it("opens the reset confirm modal and reloads every channel", async () => {
    const server = stubServer();
    view = await mount(context());
    const readsBefore = server.userReads();

    await act(async () => {
      button(shown().container, "[data-ui-action-destructive]").click();
    });
    await flush();

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector("[data-ui-reset-clear-connections]")).not.toBeNull();

    await clickDialogButton("Reset profile");
    await waitUntil(() => server.calls.some((call) => call.url === "/profile/reset"));

    const reset = server.calls.find((call) => call.url === "/profile/reset");
    expect(reset?.body).toEqual({ clear_connections: false });
    expect(server.userReads()).toBeGreaterThan(readsBefore);
    expect(shown().container.querySelector('[data-ui-reset-status="reset-done"]')).not.toBeNull();
  });

  it("reports a failed reset inline with Retry", async () => {
    stubServer({ resetFails: true });
    view = await mount(context());

    await act(async () => {
      button(shown().container, "[data-ui-action-destructive]").click();
    });
    await flush();
    await clickDialogButton("Reset profile");
    await waitUntil(
      () => shown().container.querySelector('[data-ui-reset-status="reset-failed"]') !== null,
    );

    expect(shown().container.textContent).toContain("reset exploded");
    expect(shown().container.querySelector("[data-ui-reset-retry]")).not.toBeNull();
  });

  it("lists sessions, marks the current one, and revokes the others", async () => {
    const server = stubServer();
    view = await mount(context());

    const current = shown().container.querySelector('[data-ui-session="sess-current"]');
    expect(current?.querySelector("[data-ui-session-current]")).not.toBeNull();
    expect(
      current?.querySelector<HTMLButtonElement>("[data-ui-session-revoke]")?.disabled,
    ).toBe(true);
    expect(shown().container.querySelector("[data-ui-sessions-revoke-others]")).not.toBeNull();

    await act(async () => {
      button(shown().container, '[data-ui-session="sess-other"] [data-ui-session-revoke]').click();
    });
    await flush();
    await clickDialogButton("Revoke");
    await waitUntil(() => server.calls.some((call) => call.method === "DELETE"));

    expect(server.calls.find((call) => call.method === "DELETE")?.url).toBe(
      "/account/sessions/sess-other",
    );
  });

  it("posts a password change with the revoke-others choice", async () => {
    const server = stubServer();
    view = await mount(context());

    await type(input(shown().container, '[data-ui-account-field="current"]'), "old-pass");
    await type(input(shown().container, '[data-ui-account-field="new"]'), "new-pass");
    await act(async () => {
      button(shown().container, "[data-ui-account-save]").click();
    });
    await waitUntil(() =>
      server.calls.some((call) => call.url === "/account/password"),
    );

    expect(server.calls.find((call) => call.url === "/account/password")?.body).toEqual({
      current_password: "old-pass",
      new_password: "new-pass",
      revoke_others: true,
    });
    expect(shown().container.querySelector("[data-ui-account-notice]")).not.toBeNull();
  });

  it("offers Remove password only in single-user mode", async () => {
    stubServer();
    view = await mount(context());
    expect(shown().container.querySelector("[data-ui-account-remove]")).not.toBeNull();
    expect(shown().container.querySelector("[data-ui-account-signout]")).not.toBeNull();
  });
});
