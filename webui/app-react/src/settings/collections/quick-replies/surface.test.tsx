// @vitest-environment happy-dom
// The quick-replies collection (ui-collections-guided.md 6.3, 8.1, 11.2): the
// pinned New row, 500-row virtualization, search/filter/sort, the full-name
// reorder body with optimistic rollback and token adoption, the serial bulk
// delete with its partial-failure copy, create, and the shortcut rules.

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "../../../api/http";
import type { QuickReply } from "../../../api/entities";
import { actionRegionProps } from "../../page-kit";
import { useDraft } from "../../../editor/draft-controller";
import type { DraftController } from "../../../editor/draft-controller";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { setLeaveGuard, clearTabGuards } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { SETTINGS_TAB_MAP } from "../../tab-map";
import type { CollectionSurfaceContext, CollectionSurfaceDef } from "../surface";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";
import { deleteQuickRepliesBulk, quickReplyBulkCopy } from "./commands";
import { quickReplyExportJson } from "./export";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const api = vi.hoisted(() => ({ json: vi.fn() }));

vi.mock("../../../api/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../api/http")>();
  return { ...actual, apiJSON: api.json, apiUpload: vi.fn() };
});

const SURFACE_ID = "settings:quick-replies";

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function mockApi(handler: (call: Call) => unknown): Call[] {
  const calls: Call[] = [];
  api.json.mockImplementation(
    async (path: string, request?: { method?: string; body?: unknown }) => {
      const call: Call = {
        path,
        method: request?.method ?? "GET",
        body: request?.body,
      };
      calls.push(call);
      return handler(call);
    },
  );
  return calls;
}

function row(
  name: string,
  index: number,
  extra: Partial<QuickReply> & { updated_at_token?: string } = {},
): QuickReply {
  return {
    name,
    text: `${name} body`,
    position: index,
    created_at: 1000 + index,
    updated_at: 1000 + index,
    ...extra,
  };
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

function context(): CollectionSurfaceContext {
  const entry = SETTINGS_TAB_MAP.find((candidate) => candidate.id === "quick-replies");
  if (!entry) throw new Error("the quick-replies tab row is missing");
  return {
    uiId: "react",
    isAdmin: false,
    entry,
    surfaceId: SURFACE_ID,
    host: fakeHost(),
  };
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

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

async function mount(initial: string | null = null): Promise<Mounted> {
  const probe: Probe = { current: null };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <ModalsProvider>
          <QueryClientProvider client={queryClient}>
            <Harness def={surface} ctx={context()} initial={initial} probe={probe} />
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

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error("the value setter is missing");
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function type(
  element: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
): Promise<void> {
  if (!element) throw new Error("input missing");
  await act(async () => {
    setInputValue(element, value);
  });
  await flush();
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function control<T extends HTMLElement>(container: HTMLElement, attribute: string): T | null {
  const host = container.querySelector<HTMLElement>(`[${attribute}]`);
  if (host === null) return null;
  if (
    host instanceof HTMLInputElement ||
    host instanceof HTMLTextAreaElement ||
    host instanceof HTMLSelectElement
  ) {
    return host as unknown as T;
  }
  return host.querySelector<T>("input, textarea, select");
}

async function sleep(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
  await flush();
}

async function openMenu(container: HTMLElement, index: number): Promise<HTMLElement[]> {
  const kebabs = container.querySelectorAll<HTMLElement>("[data-ui-row-kebab]");
  const kebab = kebabs[index];
  if (!kebab) throw new Error(`kebab ${index} missing`);
  await click(kebab);
  return menuItems();
}

function actionByLabel(items: HTMLElement[], label: string): HTMLElement | undefined {
  return items.find((item) => (item.textContent ?? "").trim() === label);
}

function saveButton(container: HTMLElement): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>("[data-ui-save]");
}

function detailTitle(container: HTMLElement): string {
  const header = container.querySelector("[data-collection-detail-header]");
  return (header?.textContent ?? "").trim();
}

let view: Mounted | null = null;

beforeEach(() => {
  api.json.mockReset();
});

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE_ID);
  clearDraftRuntime(SURFACE_ID);
  clearTabGuards(SURFACE_ID);
  setLeaveGuard(null);
  queryClient.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function show(initial: string | null = null): Promise<Mounted> {
  view = await mount(initial);
  return view;
}

const VIEWPORT_HEIGHT = 400;

function stubViewport(): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute("data-collection-scroll")) return VIEWPORT_HEIGHT;
      return descriptor?.get ? (descriptor.get.call(this) as number) : 0;
    },
  });
  return () => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", descriptor);
  };
}

describe("quick replies surface", () => {
  it("virtualizes 500 rows above the threshold and keeps the New row pinned", async () => {
    const rows = Array.from({ length: 500 }, (_, index) =>
      row(`qr-${String(index).padStart(3, "0")}`, index),
    );
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      return {};
    });
    const restore = stubViewport();
    try {
      const shown = await show();
      await waitUntil(
        () => shown.container.querySelector("[data-collection-virtual]") !== null,
      );
      const rendered = shown.container.querySelectorAll("[data-ui-collection-row]");
      expect(rendered.length).toBeGreaterThan(0);
      expect(rendered.length).toBeLessThan(500);
      expect(
        shown.container.querySelector("[data-collection-count]")?.textContent,
      ).toBe("501 of 501");
      expect(shown.container.querySelector<HTMLElement>("[data-ui-collection-row]")?.dataset.uiRowKey).toBe(
        "new",
      );
    } finally {
      restore();
    }
  });

  it("filters by name, shortcut, category, and text and keeps the total count", async () => {
    const rows = [
      row("alpha", 0, { shortcut: "/hi", category: "social", text: "hello there" }),
      row("beta", 1, { shortcut: "/bye", category: "social", text: "goodbye" }),
      row("gamma", 2, { category: "utility", text: "summarize" }),
    ];
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 4,
    );

    const search = shown.container.querySelector<HTMLInputElement>('input[aria-label="Search qr"]');
    await type(search, "goodbye");
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 2,
    );
    expect(
      shown.container.querySelector("[data-collection-count]")?.textContent,
    ).toBe("2 of 4");

    await type(search, "");
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 4,
    );
    const chip = shown.container.querySelector<HTMLInputElement>(
      '[data-collection-filter="utility"] input',
    );
    await click(chip);
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 2,
    );
  });

  it("sorts through the header and keeps the New row first", async () => {
    const rows = [row("zeta", 0), row("alpha", 1)];
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 3,
    );
    const order = (): string[] =>
      Array.from(shown.container.querySelectorAll<HTMLElement>("[data-ui-row-key]")).map(
        (element) => element.dataset.uiRowKey ?? "",
      );
    expect(order()).toEqual(["new", "zeta", "alpha"]);

    await click(shown.container.querySelector("[data-collection-sort]"));
    const nameOption = menuItems().find((item) => (item.textContent ?? "").trim() === "Name");
    await click(nameOption);
    await waitUntil(() => order()[1] === "alpha");
    expect(order()).toEqual(["new", "alpha", "zeta"]);
  });

  it("reorders with the full name array and hides the move under a filter", async () => {
    const rows = [row("alpha", 0), row("beta", 1), row("gamma", 2)];
    const calls = mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      if (call.method === "POST" && call.path === "/quickreplies/reorder") {
        return {
          quick_replies: [row("beta", 0), row("alpha", 1), row("gamma", 2)],
        };
      }
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 4,
    );

    const items = await openMenu(shown.container, 0);
    await click(actionByLabel(items, "Move down"));
    await waitUntil(
      () =>
        calls.filter((call) => call.path === "/quickreplies/reorder").length === 1,
    );
    const reorder = calls.find((call) => call.path === "/quickreplies/reorder");
    expect(reorder?.body).toEqual({ names: ["beta", "alpha", "gamma"] });

    const search = shown.container.querySelector<HTMLInputElement>('input[aria-label="Search qr"]');
    await type(search, "a");
    await sleep(200);
    expect(
      shown.container.querySelectorAll("[data-ui-collection-row]").length,
    ).toBe(4);
    const filtered = await openMenu(shown.container, 0);
    expect(actionByLabel(filtered, "Move down")).toBeUndefined();
    expect(actionByLabel(filtered, "Move up")).toBeUndefined();
  });

  it("restores the previous order when the reorder fails", async () => {
    const rows = [row("alpha", 0), row("beta", 1), row("gamma", 2)];
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      if (call.method === "POST" && call.path === "/quickreplies/reorder") {
        throw new ApiError(500, "reorder failed");
      }
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 4,
    );
    const order = (): string[] =>
      Array.from(shown.container.querySelectorAll<HTMLElement>("[data-ui-row-key]")).map(
        (element) => element.dataset.uiRowKey ?? "",
      );
    expect(order()).toEqual(["new", "alpha", "beta", "gamma"]);

    const items = await openMenu(shown.container, 0);
    await click(actionByLabel(items, "Move down"));
    await waitUntil(
      () => shown.container.querySelector("[data-ui-qr-notice]") !== null,
    );
    expect(
      shown.container.querySelector("[data-ui-qr-notice]")?.textContent,
    ).toContain("Could not save the new order. The previous order is restored.");
    expect(order()).toEqual(["new", "alpha", "beta", "gamma"]);
  });

  it("adopts the reordered token so the next Save is conditional", async () => {
    const rows = [row("alpha", 0), row("beta", 1)];
    const calls = mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      if (call.method === "POST" && call.path === "/quickreplies/reorder") {
        return {
          quick_replies: [
            { ...row("beta", 0), updated_at_token: "tok-b" },
            { ...row("alpha", 1), updated_at_token: "tok-9" },
          ],
        };
      }
      if (call.method === "PUT") {
        return { ...row("alpha", 1), updated_at_token: "tok-10" };
      }
      return {};
    });
    const shown = await show("qr:alpha");
    await waitUntil(
      () => control(shown.container, 'data-ui-qr-field="text"') !== null,
    );

    const items = await openMenu(shown.container, 0);
    await click(actionByLabel(items, "Move down"));
    await waitUntil(
      () => calls.filter((call) => call.path === "/quickreplies/reorder").length === 1,
    );
    await waitUntil(() => saveButton(shown.container) !== null);

    const textarea = control<HTMLTextAreaElement>(shown.container, 'data-ui-qr-field="text"');
    await type(textarea, "alpha edited");
    await click(saveButton(shown.container));

    await waitUntil(() => calls.some((call) => call.method === "PUT"));
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.path).toBe("/quickreplies/alpha");
    expect(put?.body).toEqual({
      text: "alpha edited",
      shortcut: "",
      category: "",
      expected_updated_at: "tok-9",
    });
  });

  it("keeps failed rows selected after a partial bulk delete and shows the copy", async () => {
    const names = ["alpha", "beta", "gamma", "delta", "epsilon"];
    const rows = names.map((name, index) => row(name, index));
    const callsDeleted = new Set<string>();
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") {
        const alive = rows.filter((entry) => !callsDeleted.has(entry.name));
        return { quick_replies: alive };
      }
      if (call.method === "DELETE") {
        const name = decodeURIComponent(call.path.slice("/quickreplies/".length));
        if (name === "alpha" || name === "beta") {
          throw new ApiError(400, "could not delete");
        }
        callsDeleted.add(name);
        return {};
      }
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 6,
    );

    for (let index = 0; index < 5; index += 1) {
      const items = await openMenu(shown.container, index);
      await click(actionByLabel(items, "Select for bulk"));
    }
    await waitUntil(
      () => shown.container.querySelector("[data-ui-bulk-count]")?.textContent === "5 selected",
    );
    await click(shown.container.querySelector("[data-ui-bulk-delete]"));

    const confirm = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => (button.textContent ?? "").trim() === "Delete 5",
    );
    await click(confirm);
    await waitUntil(
      () => shown.container.querySelector("[data-ui-bulk-copy]") !== null,
    );
    expect(shown.container.querySelector("[data-ui-bulk-copy]")?.textContent).toBe(
      'Deleted 3 of 5 quick replies. Could not delete: "alpha", "beta". Retry failed.',
    );
    expect(shown.container.querySelector("[data-ui-bulk-count]")?.textContent).toBe("2 selected");
    expect(
      shown.container.querySelectorAll("[data-ui-collection-row]").length,
    ).toBe(3);
  });

  it("creates from the New row and selects the server result", async () => {
    const rows = [row("alpha", 0)];
    const calls = mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      if (call.method === "PUT") {
        const name = decodeURIComponent(call.path.slice("/quickreplies/".length));
        const created = { ...row(name, 1), text: "greeting", updated_at_token: "tok-new" };
        rows.push(created);
        return created;
      }
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 2,
    );
    await click(shown.container.querySelector("[data-ui-collection-row]"));
    await sleep(100);
    await waitUntil(() => control(shown.container, 'data-ui-qr-field="name"') !== null);

    const name = control<HTMLInputElement>(shown.container, 'data-ui-qr-field="name"');
    expect(name?.disabled).toBe(false);
    await type(name, "greet");
    await type(control<HTMLTextAreaElement>(shown.container, 'data-ui-qr-field="text"'), "greeting");
    await click(saveButton(shown.container));

    await waitUntil(() => calls.some((call) => call.method === "PUT"));
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.path).toBe("/quickreplies/greet");
    expect(put?.body).toEqual({ text: "greeting", shortcut: "", category: "" });
    await waitUntil(() => detailTitle(shown.container).includes("greet"));
  });

  it("refuses a create that would overwrite an existing name", async () => {
    const rows = [row("greet", 0)];
    const calls = mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 2,
    );
    await click(shown.container.querySelector("[data-ui-collection-row]"));
    await waitUntil(() => control(shown.container, 'data-ui-qr-field="name"') !== null);
    await type(control<HTMLInputElement>(shown.container, 'data-ui-qr-field="name"'), "greet");
    await type(
      control<HTMLTextAreaElement>(shown.container, 'data-ui-qr-field="text"'),
      "hello",
    );
    await click(saveButton(shown.container));
    await waitUntil(() => shown.container.querySelector('[data-ui-alert="error"]') !== null);
    expect(shown.container.textContent ?? "").toContain(
      'A quick reply named "greet" already exists.',
    );
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("keeps the name immutable after create and rejects reserved shortcuts inline", async () => {
    const rows = [row("alpha", 0, { updated_at_token: "tok-a" })];
    const calls = mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") return { quick_replies: rows };
      if (call.method === "PUT") return { ...rows[0], updated_at_token: "tok-b" };
      return {};
    });
    const shown = await show("qr:alpha");
    await waitUntil(
      () => control(shown.container, 'data-ui-qr-field="name"') !== null,
    );
    const name = control<HTMLInputElement>(shown.container, 'data-ui-qr-field="name"');
    expect(name?.disabled).toBe(true);

    const shortcut = control<HTMLInputElement>(shown.container, 'data-ui-qr-field="shortcut"');
    await type(shortcut, "image");
    await click(saveButton(shown.container));
    await waitUntil(
      () => shown.container.querySelector('[data-ui-alert="invalid"]') !== null,
    );
    expect(shown.container.textContent ?? "").toContain("The /image shortcut is reserved.");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    await type(shortcut, "hi");
    await click(saveButton(shown.container));
    await waitUntil(() => calls.some((call) => call.method === "PUT"));
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      shortcut: "/hi",
      expected_updated_at: "tok-a",
    });
  });

  it("puts Duplicate and Export in the one action region, never the detail header", async () => {
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") {
        return { quick_replies: [row("alpha", 0)] };
      }
      return {};
    });
    const shown = await show("qr:alpha");
    await waitUntil(() => shown.container.querySelector("[data-ui-save]") !== null);
    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown.container.querySelector('[data-ui-secondary-command="duplicate"]')).not.toBeNull();
    expect(shown.container.querySelector('[data-ui-secondary-command="export"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
  });

  it("shows the Add primary and no Save with no selection", async () => {
    mockApi((call) => {
      if (call.method === "GET" && call.path === "/quickreplies") {
        return { quick_replies: [] };
      }
      return {};
    });
    const shown = await show();
    await waitUntil(() => shown.container.querySelector("[data-ui-qr-add]") !== null);
    expect(shown.container.querySelector("[data-ui-action-region]")).toBeNull();
    expect(shown.container.querySelector("[data-ui-save]")).toBeNull();
    expect(shown.container.textContent ?? "").toContain("No quick replies yet");
  });
});

describe("quick-reply pure helpers", () => {
  it("exports the persisted objects as one JSON array", () => {
    const parsed = JSON.parse(quickReplyExportJson([row("alpha", 0)])) as QuickReply[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.name).toBe("alpha");
    expect(parsed[0]?.text).toBe("alpha body");
  });

  it("reports the plan's partial-failure copy", () => {
    const copy = quickReplyBulkCopy({
      ok: 3,
      total: 5,
      failed: ["alpha", "beta"],
      cancelled: false,
      capped: false,
    });
    expect(copy).toBe(
      'Deleted 3 of 5 quick replies. Could not delete: "alpha", "beta". Retry failed.',
    );
    expect(
      quickReplyBulkCopy({ ok: 0, total: 101, failed: [], cancelled: false, capped: true }),
    ).toBe("Select at most 100 quick replies.");
  });

  it("counts a 404 as a successful bulk delete and stops above the cap", async () => {
    mockApi((call) => {
      if (call.method === "DELETE") throw new ApiError(404, "gone");
      return {};
    });
    const outcome = await deleteQuickRepliesBulk(["alpha", "beta"]);
    expect(outcome.ok).toBe(2);
    expect(outcome.failed).toEqual([]);

    const capped = await deleteQuickRepliesBulk(
      Array.from({ length: 101 }, (_, index) => `row-${index}`),
    );
    expect(capped.capped).toBe(true);
    expect(capped.failed).toEqual([]);
  });
});
