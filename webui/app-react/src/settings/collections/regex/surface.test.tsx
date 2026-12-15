// @vitest-environment happy-dom
// The regex collection (ui-collections-guided.md 6.4, 8.1, 11.2): one rule per
// draft, one PATCH that merges the edited rule into the fresh set, no global
// Save, the dirty-selection guard, the standard 409 path, a gone rule that
// hard-errors, bulk commands that write once each, and stable ids.

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "../../../api/http";
import type { RegexRule, RegexRuleSet } from "../../../api/entities";
import { actionRegionProps } from "../../page-kit";
import { useDraft } from "../../../editor/draft-controller";
import type { DraftController } from "../../../editor/draft-controller";
import { clearDraftRuntime } from "../../../editor/draft-controller";
import { clearDraft } from "../../../editor/draft-store";
import { clearTabGuards, setLeaveGuard } from "../../../shell/tabs/dirty-guard";
import type { HostContext } from "../../../host/host-boot";
import { SETTINGS_TAB_MAP } from "../../tab-map";
import type { CollectionSurfaceContext, CollectionSurfaceDef } from "../surface";
import { flush, waitUntil } from "../../../test/wait-for";
import { surface } from "./surface";
import { clearRegexRuleSetCache } from "./rules";

// A full-suite run shares the CPU, and the shared `waitUntil` budget is 10 s;
// the per-file budget keeps a genuine hang reportable at 20 s, not 5 s.
vi.setConfig({ testTimeout: 20_000 });

const api = vi.hoisted(() => ({ json: vi.fn() }));

vi.mock("../../../api/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../api/http")>();
  return { ...actual, apiJSON: api.json, apiUpload: vi.fn() };
});

const SURFACE_ID = "settings:regex";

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

function fromRule(id: string, name: string, extra: Partial<RegexRule> = {}): RegexRule {
  return {
    id,
    name,
    find: `${name}-pattern`,
    replace: "",
    targets: ["to_user_response"],
    enabled: true,
    ...extra,
  };
}

function toRule(id: string, name: string, extra: Partial<RegexRule> = {}): RegexRule {
  return {
    id,
    name,
    find: `${name}-pattern`,
    replace: "",
    targets: ["user_message"],
    instruction: true,
    lore: false,
    scenario: false,
    history: false,
    older_than: -1,
    enabled: true,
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
  const entry = SETTINGS_TAB_MAP.find((candidate) => candidate.id === "regex");
  if (!entry) throw new Error("the regex tab row is missing");
  return { uiId: "react", isAdmin: false, entry, surfaceId: SURFACE_ID, host: fakeHost() };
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

function control<T extends HTMLElement>(
  container: HTMLElement,
  attribute: string,
): T | null {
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

async function type(
  element: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
): Promise<void> {
  if (!element) throw new Error("input missing");
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error("the value setter is missing");
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

async function openKebab(container: HTMLElement, index: number): Promise<HTMLElement[]> {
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
});

afterEach(async () => {
  if (view) {
    await view.unmount();
    view = null;
  }
  clearDraft(SURFACE_ID);
  clearDraftRuntime(SURFACE_ID);
  clearTabGuards(SURFACE_ID);
  clearRegexRuleSetCache();
  setLeaveGuard(null);
  queryClient.clear();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function show(initial: string | null = null): Promise<Mounted> {
  view = await mount(initial);
  return view;
}

/** A mutable profile the fake GET/PATCH share, so each write is observable. */
function fakeProfile(rules: RegexRuleSet): {
  get(): unknown;
  patch(call: Call): unknown;
  writes(): number;
} {
  let current: RegexRuleSet = rules;
  let token = 1;
  let writes = 0;
  return {
    get() {
      return { name: "Ann", config: { regex: current }, updated_at: `t${token}` };
    },
    patch(call) {
      const body = call.body as {
        config?: { regex?: RegexRuleSet };
        expected_updated_at?: string;
      };
      writes += 1;
      if (body.config?.regex) current = body.config.regex;
      token += 1;
      return { name: "Ann", config: { regex: current }, updated_at: `t${token}` };
    },
    writes: () => writes,
  };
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

describe("regex surface", () => {
  it("virtualizes 500 rules and pins the section's New row", async () => {
    const rules = Array.from({ length: 500 }, (_, index) =>
      fromRule(`rx_${index}`, `rule-${index}`),
    );
    const profile = fakeProfile({ from_provider: rules, to_provider: [] });
    mockApi((call) => (call.method === "GET" ? profile.get() : {}));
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
        "from_provider|new",
      );
    } finally {
      restore();
    }
  });

  it("writes one PATCH merging the edited rule into the set with the profile token", async () => {
    const profile = fakeProfile({
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [toRule("rx_c", "gamma")],
    });
    const calls = mockApi((call) => {
      if (call.method === "GET") return profile.get();
      if (call.method === "PATCH") return profile.patch(call);
      return {};
    });
    const shown = await show("rx:from_provider:rx_a");
    await waitUntil(
      () => control(shown.container, 'data-ui-rx-field="find"') !== null,
    );
    await type(control(shown.container, 'data-ui-rx-field="find"'), "edited-pattern");
    await click(shown.container.querySelector("[data-ui-save]"));

    await waitUntil(() => calls.some((call) => call.method === "PATCH"));
    const patches = calls.filter((call) => call.method === "PATCH");
    expect(patches).toHaveLength(1);
    const body = patches[0]?.body as {
      config?: { regex?: RegexRuleSet };
      expected_updated_at?: string;
    };
    expect(body.expected_updated_at).toBe("t1");
    expect(body.config?.regex?.from_provider?.map((rule) => rule.id)).toEqual([
      "rx_a",
      "rx_b",
    ]);
    expect(body.config?.regex?.from_provider?.[0]?.find).toBe("edited-pattern");
    expect(body.config?.regex?.to_provider?.map((rule) => rule.id)).toEqual(["rx_c"]);
  });

  it("renders one footer Save for the open rule, disabled while clean", async () => {
    const profile = fakeProfile({
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [],
    });
    mockApi((call) => (call.method === "GET" ? profile.get() : {}));
    const shown = await show("rx:from_provider:rx_a");
    await waitUntil(() => shown.container.querySelector("[data-ui-save]") !== null);
    expect(shown.container.querySelectorAll("[data-ui-action-region]")).toHaveLength(1);
    expect(shown.container.querySelectorAll("[data-ui-save]")).toHaveLength(1);
    expect(shown.container.querySelector('[data-ui-secondary-command="duplicate"]')).not.toBeNull();
    expect(shown.container.querySelector('[data-ui-secondary-command="export"]')).not.toBeNull();
    expect(shown.container.querySelector("[data-ui-action-destructive]")).not.toBeNull();
    expect(shown.container.querySelector("[data-collection-detail-actions]")).toBeNull();
    expect(shown.container.querySelector<HTMLButtonElement>("[data-ui-save]")?.disabled).toBe(
      true,
    );
    expect(profile.writes()).toBe(0);
  });

  it("runs the leave guard when a dirty rule is switched away from", async () => {
    const profile = fakeProfile({
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [],
    });
    mockApi((call) => (call.method === "GET" ? profile.get() : {}));
    const guard = vi.fn(async () => "stay" as const);
    setLeaveGuard(guard);
    const shown = await show("rx:from_provider:rx_a");
    await waitUntil(() => control(shown.container, 'data-ui-rx-field="find"') !== null);
    await type(control(shown.container, 'data-ui-rx-field="find"'), "changed");

    const rows = shown.container.querySelectorAll<HTMLElement>("[data-ui-collection-row]");
    await click(rows[2]);
    expect(guard).toHaveBeenCalledTimes(1);
    // Stay kept the first rule open.
    expect(
      (control(shown.container, 'data-ui-rx-field="find"') as HTMLTextAreaElement | null)?.value,
    ).toBe("changed");
  });

  it("maps a 409 through the standard conflict Alert", async () => {
    const profile = fakeProfile({ from_provider: [fromRule("rx_a", "alpha")], to_provider: [] });
    mockApi((call) => {
      if (call.method === "GET") return profile.get();
      if (call.method === "PATCH") {
        throw new ApiError(409, "changed elsewhere", "conflict", {
          config: { regex: { from_provider: [fromRule("rx_a", "alpha")], to_provider: [] } },
          updated_at: "t9",
        });
      }
      return {};
    });
    const shown = await show("rx:from_provider:rx_a");
    await waitUntil(() => control(shown.container, 'data-ui-rx-field="find"') !== null);
    await type(control(shown.container, 'data-ui-rx-field="find"'), "changed");
    await click(shown.container.querySelector("[data-ui-save]"));
    await waitUntil(
      () => shown.container.querySelector('[data-ui-alert="conflict"]') !== null,
    );
    expect(shown.container.querySelector('[data-ui-save-state="conflict"]')).not.toBeNull();
  });

  it("hard-errors when the edited rule is gone and keeps the draft", async () => {
    let hidden = false;
    mockApi((call) => {
      if (call.method === "GET") {
        const rules = hidden
          ? { from_provider: [], to_provider: [] }
          : { from_provider: [fromRule("rx_a", "alpha")], to_provider: [] };
        return { name: "Ann", config: { regex: rules }, updated_at: "t1" };
      }
      return {};
    });
    const shown = await show("rx:from_provider:rx_a");
    await waitUntil(() => control(shown.container, 'data-ui-rx-field="find"') !== null);
    await type(control(shown.container, 'data-ui-rx-field="find"'), "changed");
    hidden = true;
    await click(shown.container.querySelector("[data-ui-save]"));
    await waitUntil(() => shown.container.querySelector('[data-ui-alert="error"]') !== null);
    expect(shown.container.textContent ?? "").toContain("no longer exists");
    expect(
      (control(shown.container, 'data-ui-rx-field="find"') as HTMLTextAreaElement | null)?.value,
    ).toBe("changed");
  });

  it("writes the set once for each bulk enable, disable, and delete", async () => {
    const profile = fakeProfile({
      from_provider: [
        fromRule("rx_a", "alpha", { enabled: false }),
        fromRule("rx_b", "beta", { enabled: false }),
      ],
      to_provider: [],
    });
    const calls = mockApi((call) => {
      if (call.method === "GET") return profile.get();
      if (call.method === "PATCH") return profile.patch(call);
      return {};
    });
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 3,
    );

    for (let index = 0; index < 2; index += 1) {
      const items = await openKebab(shown.container, index);
      await click(actionByLabel(items, "Select for bulk"));
    }
    await waitUntil(
      () => shown.container.querySelector("[data-ui-bulk-count]")?.textContent === "2 selected",
    );

    const patches = (): Call[] => calls.filter((call) => call.method === "PATCH");

    await click(shown.container.querySelector("[data-ui-rx-bulk-enable]"));
    await waitUntil(() => patches().length === 1);
    const enabled = patches()[0]?.body as { config?: { regex?: RegexRuleSet } };
    expect(enabled.config?.regex?.from_provider?.map((rule) => rule.enabled)).toEqual([
      true,
      true,
    ]);

    await click(shown.container.querySelector("[data-ui-rx-bulk-disable]"));
    await waitUntil(() => patches().length === 2);
    const disabled = patches()[1]?.body as { config?: { regex?: RegexRuleSet } };
    expect(disabled.config?.regex?.from_provider?.map((rule) => rule.enabled)).toEqual([
      false,
      false,
    ]);

    await click(shown.container.querySelector("[data-ui-rx-bulk-delete]"));
    const confirm = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => (button.textContent ?? "").trim() === "Delete 2",
    );
    await click(confirm);
    await waitUntil(() => patches().length === 3);
    const deleted = patches()[2]?.body as { config?: { regex?: RegexRuleSet } };
    expect(deleted.config?.regex?.from_provider).toEqual([]);
  });

  it("keeps rule ids stable across re-renders", async () => {
    const profile = fakeProfile({
      from_provider: [fromRule("rx_a", "alpha"), fromRule("rx_b", "beta")],
      to_provider: [],
    });
    mockApi((call) => (call.method === "GET" ? profile.get() : {}));
    const shown = await show();
    await waitUntil(
      () => shown.container.querySelectorAll("[data-ui-collection-row]").length === 3,
    );
    const keys = (): string[] =>
      Array.from(shown.container.querySelectorAll<HTMLElement>("[data-ui-row-key]")).map(
        (element) => element.dataset.uiRowKey ?? "",
      );
    const before = keys();
    await click(shown.container.querySelector('[data-collection-filter="state:on"] input'));
    await click(shown.container.querySelector('[data-collection-filter="state:on"] input'));
    expect(keys()).toEqual(before);
    expect(before).toEqual(["from_provider|new", "from_provider|rx_a", "from_provider|rx_b"]);
  });
});
