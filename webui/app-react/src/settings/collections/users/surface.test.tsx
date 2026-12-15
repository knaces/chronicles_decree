// @vitest-environment happy-dom
// The users collection (ui-collections-guided.md 6.6, 11.2): the admin gate, the
// one-field role draft with a real baseline, commands that never dirty it, the
// create dialog, and the server's disabled reasons mirrored in the detail.

// The registries must evaluate before the surface they discover: the real app
// mounts the settings host first, but this file imports the surface directly.
// Without the anchor the eager glob re-enters this module before `surface` exists.
import "../../page-registry";

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Account } from "../../../api/entities";
import { actionRegionProps } from "../../page-kit";
import { useDraft } from "../../../editor/draft-controller";
import type { DraftController } from "../../../editor/draft-controller";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { clearTabGuards } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { SETTINGS_TAB_MAP } from "../../tab-map";
import type { CollectionSurfaceContext, CollectionSurfaceDef } from "../surface";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";
import { userChannelId } from "./commands";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const api = vi.hoisted(() => ({ json: vi.fn() }));

vi.mock("../../../api/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../api/http")>();
  return { ...actual, apiJSON: api.json, apiUpload: vi.fn() };
});

const SURFACE_ID = "settings:users";

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function mockApi(handler: (call: Call) => unknown): Call[] {
  const calls: Call[] = [];
  api.json.mockImplementation(
    async (path: string, request?: { method?: string; body?: unknown }) => {
      const call: Call = { path, method: request?.method ?? "GET", body: request?.body };
      calls.push(call);
      return handler(call);
    },
  );
  return calls;
}

function account(id: number, username: string, extra: Partial<Account> = {}): Account {
  return {
    id,
    username,
    role: "user",
    password_set: true,
    created_at: 1_700_000_000,
    ...extra,
  };
}

function authStatus(mode: "single" | "multi", user: Account): unknown {
  return { mode, setup_required: false, authenticated: true, user };
}

function fakeHost(): HostContext {
  return {
    uiId: "react",
    client: {} as HostContext["client"],
    rows: new Map(),
    sync: { subscribe: () => () => {}, close: () => {} } as unknown as HostContext["sync"],
    profileName: "Ann",
    chatId: null,
    read: async () => {},
  };
}

function context(isAdmin = true): CollectionSurfaceContext {
  const entry = SETTINGS_TAB_MAP.find((candidate) => candidate.id === "users");
  if (!entry) throw new Error("the users tab row is missing");
  return { uiId: "react", isAdmin, entry, surfaceId: SURFACE_ID, host: fakeHost() };
}

interface Probe {
  current: DraftController | null;
}

function Harness({
  def,
  ctx,
  initial,
  probe,
}: {
  def: CollectionSurfaceDef;
  ctx: CollectionSurfaceContext;
  initial: string | null;
  probe: Probe;
}): ReactElement {
  const [selection, setSelection] = useState<string | null>(initial);
  const channels = def.channels?.(ctx, selection) ?? [];
  const draft = useDraft(ctx.surfaceId, channels, { title: def.title });
  probe.current = draft;
  const actions = actionRegionProps(ctx.surfaceId, draft, {
    saveModel: "draft",
    title: def.title,
  });
  return <>{def.render({ ctx, draft, actions, selection, onSelect: setSelection })}</>;
}

interface Mounted {
  container: HTMLDivElement;
  probe: Probe;
  unmount(): Promise<void>;
}

let queryClient: QueryClient;

async function mount(initial: string | null = null, isAdmin = true): Promise<Mounted> {
  const probe: Probe = { current: null };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={queryClient}>
            <Harness
              def={surface}
              ctx={context(isAdmin)}
              initial={initial}
              probe={probe}
            />
          </QueryClientProvider>
        </ModalsProvider>
      </MantineProvider>,
    );
  });
  await flush();
  return {
    container,
    probe,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("click target missing");
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

async function type(element: HTMLInputElement | null, value: string): Promise<void> {
  if (!element) throw new Error("input missing");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("the value setter is missing");
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}async function openKebab(container: HTMLElement, index: number): Promise<HTMLElement[]> {
  const kebabs = container.querySelectorAll<HTMLElement>("[data-ui-row-kebab]");
  const kebab = kebabs[index];
  if (!kebab) throw new Error(`kebab ${index} missing`);
  await click(kebab);
  return menuItems();
}

function actionByLabel(items: HTMLElement[], label: string): HTMLElement | undefined {
  return items.find((item) => (item.textContent ?? "").trim() === label);
}

let view: Mounted | null = null;

beforeEach(() => {
  api.json.mockReset();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE_ID);
  clearDraftRuntime(SURFACE_ID);
  clearTabGuards(SURFACE_ID);
  queryClient.clear();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function show(initial: string | null = null, isAdmin = true): Promise<Mounted> {
  view = await mount(initial, isAdmin);
  return view;
}

describe("users surface", () => {
  it("renders a plain absence for a non-admin and reads nothing", async () => {
    const calls = mockApi((call) =>
      call.path === "/auth/status" ? authStatus("multi", account(1, "ann", { role: "admin" })) : {},
    );
    const shown = await show(null, false);
    expect(shown.container.querySelector("[data-ui-users-absent]")).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-collection-list]")).toBeNull();
    expect(calls.some((call) => call.path === "/users")).toBe(false);
  });

  it("lists and searches accounts by username", async () => {
    const ann = account(1, "ann", { role: "admin" });
    mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users") return { users: [ann, account(2, "bob")] };
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 2,
    );
    expect(shown.container.textContent ?? "").toContain("bob");

    const search = shown.container.querySelector<HTMLInputElement>(
      'input[aria-label="Search user"]',
    );
    await type(search, "bob");
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 1,
    );
    expect(
      shown.container.querySelector("[data-collection-count]")?.textContent,
    ).toBe("1 of 2");
  });

  it("enables Save only when the role differs and writes only {role}", async () => {
    const ann = account(1, "ann", { role: "admin" });
    const bob = account(2, "bob");
    const calls = mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users" && call.method === "GET") return { users: [ann, bob] };
      if (call.path === "/users/2" && call.method === "PATCH") {
        return { ...bob, role: "admin" };
      }
      return {};
    });
    const shown = await show("user:2");
    await waitUntil(() => shown.container.querySelector("[data-ui-save]") !== null);
    // The account commands are not region commands: they stay in the detail
    // header menu, the one surface that keeps `CollectionDetail.rowActions`.
    expect(shown.container.querySelector("[data-collection-detail-actions]")).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-action-secondary]")).toBeNull();
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(
      true,
    );

    const draft = shown.probe.current;
    if (!draft) throw new Error("the draft is missing");
    await act(async () => {
      draft.setValue(userChannelId(SURFACE_ID, 2), "role", "admin");
    });
    await flush();
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(
      false,
    );

    await click(shown.container.querySelector("[data-ui-save]"));
    await waitUntil(() => calls.some((call) => call.method === "PATCH"));
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.path).toBe("/users/2");
    expect(patch?.body).toEqual({ role: "admin" });
    await waitUntil(
      () => shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled === true,
    );
  });

  it("resets a password without dirtying the role draft", async () => {
    const ann = account(1, "ann", { role: "admin" });
    const bob = account(2, "bob");
    const calls = mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users" && call.method === "GET") return { users: [ann, bob] };
      if (call.path === "/users/2/password") return {};
      return {};
    });
    const shown = await show("user:2");
    await waitUntil(() => shown.probe.current !== null);
    const items = await openKebab(shown.container, 1);
    await click(actionByLabel(items, "Reset password"));
    const input = document.querySelector<HTMLInputElement>(
      '[data-ui-dialog-input] input, input[data-ui-dialog-input]',
    );
    await type(input, "new-password");
    await click(document.querySelector("[data-ui-dialog-save]"));
    await waitUntil(() => calls.some((call) => call.path === "/users/2/password"));
    const post = calls.find((call) => call.path === "/users/2/password");
    expect(post?.body).toEqual({ password: "new-password" });
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(
      true,
    );
  });

  it("shows the invite URL with Copy for a reissued invite", async () => {
    const ann = account(1, "ann", { role: "admin" });
    const bob = account(2, "bob", { invite_pending: true, password_set: false });
    mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users" && call.method === "GET") return { users: [ann, bob] };
      if (call.path === "/users/2/invite" && call.method === "POST") {
        return {
          user: bob,
          invite: { token: "tok-123", url: "/invite/tok-123", expires_at: 1_800_000_000 },
        };
      }
      return {};
    });
    const shown = await show("user:2");
    await waitUntil(() => shown.probe.current !== null);
    const items = await openKebab(shown.container, 1);
    await click(actionByLabel(items, "Reissue invite"));
    await waitUntil(() => document.querySelector("[data-ui-invite-panel]") !== null);
    expect(
      document.querySelector<HTMLInputElement>(
        "[data-ui-invite-url] input, input[data-ui-invite-url]",
      )?.value,
    ).toBe("/invite/tok-123");
    expect(document.body.textContent ?? "").toContain("tok-123");
    expect(document.querySelector("[data-ui-invite-copy]")).not.toBeNull();
  });

  it("mirrors the self and last-admin delete reasons", async () => {
    const ann = account(1, "ann", { role: "admin" });
    mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users" && call.method === "GET") return { users: [ann] };
      return {};
    });
    const shown = await show("user:1");
    await waitUntil(() => shown.container.querySelector("[data-ui-user-delete-reason]") !== null);
    expect(shown.container.querySelector("[data-ui-user-delete-reason]")?.textContent).toBe(
      "You cannot delete your own account.",
    );
    expect(
      shown.container.querySelector<HTMLButtonElement>("[data-ui-action-destructive]")?.disabled,
    ).toBe(true);

    mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users" && call.method === "GET") return { users: [ann] };
      return {};
    });
    const second = await show("user:1");
    await waitUntil(() => second.container.querySelector("[data-ui-user-role-reason]") !== null);
    expect(second.container.querySelector("[data-ui-user-role-reason]")?.textContent).toBe(
      "This is the last admin; promote another account first.",
    );
  });

  it("creates an account from the dialog and selects the server result", async () => {
    const ann = account(1, "ann", { role: "admin" });
    const users = [ann];
    const calls = mockApi((call) => {
      if (call.path === "/auth/status") return authStatus("multi", ann);
      if (call.path === "/users" && call.method === "GET") return { users };
      if (call.path === "/users" && call.method === "POST") {
        const carol = account(3, "carol", { role: "user" });
        users.push(carol);
        return carol;
      }
      return {};
    });
    const shown = await show();
    await waitUntil(() => shown.container.querySelector("[data-ui-users-create]") !== null);
    await click(shown.container.querySelector("[data-ui-users-create]"));
    await waitUntil(() => document.querySelector("[data-ui-create-user]") !== null);

    const username = document.querySelector<HTMLInputElement>(
      "[data-ui-create-username] input, input[data-ui-create-username]",
    );
    await type(username, "carol");
    const password = document.querySelector<HTMLInputElement>(
      "[data-ui-create-password] input, input[data-ui-create-password]",
    );
    await type(password, "secret");
    await click(document.querySelector("[data-ui-create-submit]"));

    await waitUntil(() => calls.some((call) => call.method === "POST"));
    const post = calls.find((call) => call.method === "POST");
    expect(post?.path).toBe("/users");
    expect(post?.body).toEqual({ username: "carol", password: "secret", role: "user" });
    await waitUntil(
      () =>
        (shown.container.querySelector("[data-collection-detail-header]")?.textContent ?? "")
          .includes("carol"),
    );
  });
});
