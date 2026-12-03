// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  providers: { list: vi.fn() },
  clientInfo: vi.fn(),
  defaults: { get: vi.fn() },
  profile: { effective: vi.fn() },
  apis: { list: vi.fn(), models: vi.fn(), providers: vi.fn() },
  connections: {
    list: vi.fn(),
    models: vi.fn(),
    test: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    cacheGroups: vi.fn(),
    scrollShares: vi.fn(),
  },
  secrets: { list: vi.fn() },
}));

const profileMock = vi.hoisted(() => ({
  loadProfile: vi.fn(),
  saveUserConfig: vi.fn(),
  subscribeProfile: vi.fn(() => () => {}),
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/sync", () => ({ sync: { post: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));
vi.mock("../../state/profile", () => profileMock);
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));

import "./settings-connections";
import {
  aggregateProviderKey,
  connectionTypesFor,
  defaultConnectionType,
  detectProviderForURL,
} from "./connection-form-views";
import type { SettingsConnections } from "./settings-connections";
import type { CacheGroup, ProviderSpec } from "../../api/types";
import { invalidateCacheGroups } from "../../state/connections";
import { invalidateEffectiveConfig } from "../../state/effective";

type VirtualListEl = HTMLElement & {
  items: unknown[];
  selectedKey: string | number | null;
  resetKey: string | number;
  rowHeight: number;
  updateComplete: Promise<unknown>;
  shadowRoot: ShadowRoot;
};

function list(el: SettingsConnections, panel: string): VirtualListEl {
  const node = el.shadowRoot!.querySelector(
    `virtual-list[data-panel="${panel}"]`,
  ) as VirtualListEl | null;
  if (!node) throw new Error(`missing ${panel} list`);
  return node;
}

async function settle(el: SettingsConnections): Promise<void> {
  await el.updateComplete;
  const lists = [...(el.shadowRoot?.querySelectorAll("virtual-list") ?? [])];
  await Promise.all(
    lists.map((node) => (node as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete),
  );
  await el.updateComplete;
}

async function expandCache(el: SettingsConnections): Promise<void> {
  if (el._cacheCollapsed) {
    el._cacheCollapsed = false;
    await settle(el);
  }
}

function connectionRow(el: SettingsConnections, id: number): HTMLElement {
  const items = list(el, "connections").items as { id: number }[];
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw new Error(`missing connection ${id}`);
  const row = list(el, "connections").shadowRoot.querySelectorAll(".row")[index];
  if (!row) throw new Error(`row ${id} not rendered`);
  return row as HTMLElement;
}

type PopoverEl = HTMLElement & { open: boolean; updateComplete: Promise<unknown> };

async function openDefaultMenu(
  el: SettingsConnections,
  id: number,
): Promise<PopoverEl> {
  const star = connectionRow(el, id).querySelector("button.star") as HTMLButtonElement | null;
  if (!star) throw new Error(`missing star for ${id}`);
  star.click();
  await settle(el);
  const popover = el.shadowRoot!.querySelector("ui-popover") as PopoverEl | null;
  if (!popover) throw new Error("missing popover");
  await popover.updateComplete;
  return popover;
}

function roleInput(el: SettingsConnections, need: string): HTMLInputElement {
  const input = el.shadowRoot!.querySelector(
    `input[data-default-role="${need}"]`,
  ) as HTMLInputElement | null;
  if (!input) throw new Error(`missing ${need} role`);
  return input;
}

async function mount() {
  const el = document.createElement("settings-connections") as SettingsConnections;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    const root = el.shadowRoot;
    if (!root || root.querySelectorAll(".panel").length !== 3) throw new Error("panels not rendered");
    if (root.querySelectorAll("virtual-list").length !== 3) throw new Error("not loaded");
  });
  await settle(el);
  return el;
}

beforeEach(() => {
  invalidateCacheGroups();
  invalidateEffectiveConfig();
  profileMock.loadProfile.mockReset();
  profileMock.saveUserConfig.mockReset();
  profileMock.loadProfile.mockResolvedValue({ name: "User", note: "", config: {} });
  profileMock.saveUserConfig.mockResolvedValue({});
  apiMock.profile.effective.mockResolvedValue({
    defaults: {
      image: {
        image_textgen_pre: "profile pre",
        image_textgen_post: "profile post",
        image_focus_instructions: { free: "profile free reference" },
        image_prompt: "{{prompt}} profile style",
        image_negativeprompt: "profile negative",
        image_width: 832,
        image_height: 1216,
        image_steps: 32,
        image_cfg: 7,
      },
    },
    connection_scroll: {
      budget: {
        mode: "simple",
        preset: "balanced",
        rebuild_turns: 0,
        current_turn_tokens: 0,
        current_turn_percent: 5,
        recent_rounds: 4,
        ramp_min: 8192,
        ramp_max: 65536,
      },
      cache: {
        ttl_secs: 86400,
        death_secs: 604800,
        previous_response_id: "auto",
        prompt_cache_key: "auto",
      },
    },
  });
  apiMock.providers.list.mockResolvedValue({
    providers: [
      {
        key: "koboldcpp",
        label: "KoboldCpp (native)",
        connection_types: ["chat"],
        endpoint_modes: ["api", "client", "fixed"],
        default_local_port: 5001,
        supports_stream: true,
        supports_models: true,
      },
      {
        key: "nanogpt",
        label: "NanoGPT",
        connection_types: ["chat", "image", "multimodal", "image_textgen"],
        endpoint_modes: ["api", "client", "fixed"],
        default_base_url: "https://api.nano-gpt.com",
        default_models_path: "/api/v1/models?detailed=true",
        models_paths: { image: "/api/v1/image-models" },
        supports_stream: true,
        supports_models: true,
      },
    ],
  });
  apiMock.clientInfo.mockResolvedValue({ remote_ip: "192.168.1.42" });
  apiMock.apis.list.mockResolvedValue({
    apis: [
      {
        id: 1,
        name: "Local Kobold",
        type: "chat",
        connection: "",
        protocol: "koboldcpp",
        config: {
          endpoint: {
            mode: "client",
            scheme: "http",
            port: 5001,
            client: { source: "hint", trust_proxy: true, use_webrtc: false },
          },
        },
      },
      {
        id: 2,
        name: "NanoGPT",
        connection: "https://api.nano-gpt.com",
        protocol: "nanogpt",
        config: { secret_name: "nano" },
      },
    ],
  });
  apiMock.apis.models.mockResolvedValue({ models: [] });
  apiMock.apis.providers.mockResolvedValue({ providers: [] });
  apiMock.connections.list.mockResolvedValue({
    connections: [
      {
        id: 1,
        type: "chat",
        name: "local",
        api_id: 1,
        config: { model: "local-model" },
      },
      {
        id: 2,
        type: "image",
        name: "pixels",
        api_id: 2,
        config: { model: "flux" },
      },
      {
        id: 3,
        type: "image_textgen",
        name: "prompt text",
        api_id: 2,
        config: { model: "text-model" },
      },
    ],
  });
  apiMock.connections.models.mockResolvedValue({ models: [] });
  apiMock.connections.scrollShares.mockReset();
  apiMock.connections.scrollShares.mockResolvedValue({
    mcw: 32768,
    reserved: 0.2,
    verbatim: 0.6,
    compression: 0.2,
    summary: 0,
    scale: 1,
    preset: "balanced",
  });
  apiMock.connections.cacheGroups.mockResolvedValue({ groups: [] });
  apiMock.connections.update.mockImplementation(async (id: number, payload: unknown) => ({
    ...(payload as Record<string, unknown>),
    id,
  }));
  apiMock.secrets.list.mockResolvedValue({
    secrets: [
      { name: "openai", account: "work" },
      { name: "local-key", account: "" },
    ],
  });
  apiMock.defaults.get.mockResolvedValue({
    app: { port: 8080, listen: "127.0.0.1" },
    user: { image: {} },
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  apiMock.connections.update.mockClear();
});

describe("settings connections local endpoint", () => {
  it("shows endpoint policy on the provider account", async () => {
    const el = await mount();
    (el as unknown as { select: (kind: string, id: number) => void }).select("api", 1);
    await el.updateComplete;
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("client address source");
    expect(text).toContain("trust proxy headers");
    expect(text).toContain("detect local address");
  });

  it("shows provider-specific profile fields on the connection", async () => {
    const el = await mount();
    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 1);
    await el.updateComplete;
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("prompt template");
    expect(text).toContain("max context length");
    expect(text).not.toContain("client address source");
  });

  it("shows the upstream provider selector only for aggregate routers", async () => {
    const providerField = () =>
      el.shadowRoot!.querySelector('ui-field[label="upstream provider"]');
    const el = await mount();
    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 1);
    await el.updateComplete;
    expect(providerField()).toBeNull();

    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 2);
    await el.updateComplete;
    expect(providerField()).not.toBeNull();
    await vi.waitFor(() => expect(apiMock.apis.providers).toHaveBeenCalledWith(2, "flux"));
  });

  it("keeps the upstream provider editable when the catalog is unavailable", async () => {
    apiMock.apis.providers.mockRejectedValue(new Error("catalog offline"));
    const el = await mount();
    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 2);
    await el.updateComplete;
    await vi.waitFor(() => {
      if (!(el.shadowRoot?.textContent ?? "").includes("catalog offline")) {
        throw new Error("catalog error not shown");
      }
    });
    const field = el.shadowRoot!.querySelector('ui-field[label="upstream provider"]');
    expect(field).not.toBeNull();
    const picker = field!.querySelector("ui-picker") as
      | (HTMLElement & { create: boolean; placeholder: string })
      | null;
    expect(picker).not.toBeNull();
    expect(picker!.create).toBe(true);
    expect(picker!.placeholder).toContain("auto");
    const input = el.shadowRoot!.querySelector('input[name="provider"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.value).toBe("");
  });

  it("saves a typed upstream provider slug", async () => {
    const el = await mount();
    el.select("connection", 2);
    await el.updateComplete;
    const picker = el.shadowRoot!.querySelector(
      'ui-field[label="upstream provider"] ui-picker',
    ) as HTMLElement | null;
    expect(picker).not.toBeNull();
    picker!.dispatchEvent(
      new CustomEvent("change", {
        detail: { key: "novita", custom: true },
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    apiMock.connections.update.mockClear();
    el.shadowRoot!.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(apiMock.connections.update).toHaveBeenCalled());
    const [, payload] = apiMock.connections.update.mock.calls[0] as [
      number,
      { provider?: string },
    ];
    expect(payload.provider).toBe("novita");
    apiMock.connections.update.mockClear();
  });

  it("shows the saved protocol on the provider form", async () => {
    const el = await mount();
    (el as unknown as { select: (kind: string, id: number) => void }).select("api", 2);
    await el.updateComplete;
    const protocol = el.shadowRoot!.querySelector('select[name="protocol"]') as HTMLSelectElement;
    expect(protocol.value).toBe("nanogpt");
  });

  it("asks the provider for models for the connection's type", async () => {
    const el = await mount();
    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 1);
    await vi.waitFor(() => expect(apiMock.connections.models).toHaveBeenCalledWith(1, "chat", false));
  });

  it("copies a connection with a COPY suffix", async () => {
    apiMock.connections.create.mockResolvedValue({
      id: 2,
      type: "chat",
      name: "local COPY",
      api_id: 1,
      config: { model: "local-model" },
    });
    const el = await mount();
    const copy = list(el, "connections").shadowRoot.querySelector(
      "button.copy",
    ) as HTMLButtonElement | null;
    expect(copy).not.toBeNull();
    copy!.click();
    await vi.waitFor(() => expect(apiMock.connections.create).toHaveBeenCalled());
    const payload = apiMock.connections.create.mock.calls[0][0] as { name: string; id?: number };
    expect(payload.name).toBe("local COPY");
    expect(payload.id).toBeUndefined();
  });
});

describe("settings connections editor shell", () => {
  function panel(el: SettingsConnections): HTMLElement {
    const node = el.shadowRoot!.querySelector(".editor-panel") as HTMLElement | null;
    expect(node).not.toBeNull();
    return node!;
  }

  it("keeps the header, body, and footer as separate shell regions", async () => {
    const el = await mount();
    el.select("connection", 1);
    await el.updateComplete;

    const shell = panel(el);
    expect(shell.parentElement?.tagName).toBe("MAIN");
    const head = shell.querySelector(".editor-head") as HTMLElement;
    const form = shell.querySelector("form.editor-form") as HTMLFormElement;
    const body = form.querySelector(".editor-body") as HTMLElement;
    const foot = form.querySelector(".editor-foot") as HTMLElement;

    expect(head.textContent).toContain("Connection: local #1");
    expect(body.querySelector("h3")).toBeNull();
    expect(body.querySelector(".form-grid")).not.toBeNull();
    expect(body.contains(head)).toBe(false);
    expect(body.contains(foot)).toBe(false);
    expect(foot.querySelector('button[type="submit"]')?.textContent).toContain("save");
    expect(foot.textContent).toContain("test connection");
  });

  it("resets the editor body scroll when the selection changes", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    const body = () => el.shadowRoot!.querySelector(".editor-body") as HTMLElement;

    body().scrollTop = 120;
    expect(body().scrollTop).toBe(120);

    el.select("connection", 2);
    await settle(el);
    expect(body().scrollTop).toBe(0);
  });

  it("renders new-item headers with create actions in the footer", async () => {
    const el = await mount();

    el.select("secret", null);
    await el.updateComplete;
    expect(panel(el).querySelector(".editor-head h3")!.textContent).toBe("New secret");
    expect(panel(el).querySelector('.editor-body input[name="name"]')).not.toBeNull();
    expect(panel(el).querySelector(".editor-foot")!.textContent).toContain("create secret");
    expect(panel(el).querySelector(".editor-foot")!.textContent).not.toContain("delete");

    el.select("api", null);
    await el.updateComplete;
    expect(panel(el).querySelector(".editor-head h3")!.textContent).toBe("New provider endpoint");
    expect(panel(el).querySelector(".editor-foot")!.textContent).toContain("create provider endpoint");

    el.select("connection", null);
    await el.updateComplete;
    expect(panel(el).querySelector(".editor-head h3")!.textContent).toBe("New connection");
    expect(panel(el).querySelector('.editor-body input[name="name"]')).not.toBeNull();
    const foot = panel(el).querySelector(".editor-foot") as HTMLElement;
    expect(foot.textContent).toContain("create connection");
    expect(foot.textContent).toContain("save first to test");
  });

  it("keeps field names and hidden inputs inside the editor form", async () => {
    const el = await mount();
    el.select("connection", 2);
    await el.updateComplete;

    const form = panel(el).querySelector("form.editor-form") as HTMLFormElement;
    expect((form.querySelector('input[name="name"]') as HTMLInputElement).value).toBe("pixels");
    expect((form.querySelector('input[name="api_id"]') as HTMLInputElement).value).toBe("2");
    expect((form.querySelector('input[name="model"]') as HTMLInputElement).value).toBe("flux");
  });

  it("shows screen status in the footer, not above the editor", async () => {
    const el = await mount();
    el.select("connection", 1);
    await el.updateComplete;

    (el as unknown as { _error: string })._error = "provider exploded";
    (el as unknown as { _ok: string })._ok = "connection saved";
    await el.updateComplete;

    const foot = panel(el).querySelector(".editor-foot") as HTMLElement;
    expect(foot.textContent).toContain("provider exploded");
    expect(foot.textContent).toContain("connection saved");
    expect(el.shadowRoot!.querySelector("main > .error")).toBeNull();
  });

  it("shows the connection test result in the footer status", async () => {
    const el = await mount();
    el.select("connection", 1);
    await el.updateComplete;

    (el as unknown as { _test: unknown })._test = {
      ok: false,
      latency_ms: 0,
      error: "invalid api key",
    };
    await el.updateComplete;

    const status = panel(el).querySelector(".editor-foot .editor-status") as HTMLElement;
    expect(status).not.toBeNull();
    expect(status.textContent).toContain("failed");
    expect(status.textContent).toContain("invalid api key");
  });

  it("shows the empty placeholder inside the editor shell", async () => {
    const el = await mount();
    const shell = panel(el);
    expect(shell.querySelector(".editor-head h3")!.textContent).toBe("Connections");
    expect(shell.querySelector(".editor-body")!.textContent).toContain("Select an item");
    expect((shell.querySelector(".editor-foot") as HTMLElement).textContent?.trim()).toBe("");
  });
});

describe("settings connections party short payload", () => {
  function profileWith(config: Record<string, unknown>) {
    profileMock.loadProfile.mockResolvedValue({ name: "User", note: "", config });
  }

  function partyFieldset(el: SettingsConnections): HTMLFieldSetElement | null {
    return el.shadowRoot!.querySelector("fieldset.party-payload") as HTMLFieldSetElement | null;
  }

  function partyInput(el: SettingsConnections, name: string): HTMLInputElement {
    const input = el.shadowRoot!.querySelector(`input[name="${name}"]`) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    return input!;
  }

  it("renders a separate fieldset with the role hint, conditions, and corrected help", async () => {
    profileWith({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
      universe_generation: { party: { connection_id: 1 } },
    });
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    const fieldset = partyFieldset(el);
    expect(fieldset).not.toBeNull();
    expect(fieldset!.querySelector("legend")!.textContent).toContain("Party short payload");
    const text = fieldset!.textContent ?? "";
    expect(text).toContain("Force short party payload (specialization)");
    expect(text).toContain("Profile role: normal chat, party text, universe reaction");
    expect(text).toContain("Only applies when");
    expect(text).toContain("separate party connection");
    expect(text).toContain("default piggyback mode");
    expect(text).toContain("breaks provider cache");
    const minHelp = fieldset!.querySelector('ui-help[label="party min window"]');
    const maxHelp = fieldset!.querySelector('ui-help[label="party max window"]');
    expect(minHelp?.getAttribute("text")).toContain("Fallback floor");
    expect(minHelp?.getAttribute("text")).toContain("never raises the short-payload cap");
    expect(maxHelp?.getAttribute("text")).toContain("0 uses the connection context size");
    expect(el.shadowRoot!.textContent).not.toContain("Party specialization");
  });

  it("shows no profile role for an unassigned connection", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    const text = partyFieldset(el)!.textContent ?? "";
    expect(text).toContain("Profile role: none");
    expect(text).toContain("No profile role; a chat can still select this connection.");
  });

  it("disables both window inputs until the switch is on", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    const checkbox = partyInput(el, "party_specialized_enabled");
    const min = partyInput(el, "party_specialized_min");
    const max = partyInput(el, "party_specialized_max");
    expect(checkbox.checked).toBe(false);
    expect(min.disabled).toBe(true);
    expect(max.disabled).toBe(true);

    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(min.disabled).toBe(false);
    expect(max.disabled).toBe(false);
  });

  it("enables the windows for a connection that already has the switch on", async () => {
    apiMock.connections.list.mockResolvedValue({
      connections: [
        {
          id: 1,
          type: "chat",
          name: "local",
          api_id: 1,
          config: {
            model: "local-model",
            party_specialized: { enabled: true, min_window: 20000, max_window: 40000 },
          },
        },
      ],
    });
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    expect(partyInput(el, "party_specialized_enabled").checked).toBe(true);
    expect(partyInput(el, "party_specialized_min").value).toBe("20000");
    expect(partyInput(el, "party_specialized_max").value).toBe("40000");
    expect(partyInput(el, "party_specialized_min").disabled).toBe(false);
    expect(partyInput(el, "party_specialized_max").disabled).toBe(false);
  });

  it("does not render for image_textgen connections", async () => {
    const el = await mount();
    el.select("connection", 3);
    await settle(el);
    expect(partyFieldset(el)).toBeNull();
  });

  it("keeps the saved payload free of party settings when the switch is off", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    apiMock.connections.update.mockClear();
    el.shadowRoot!.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(apiMock.connections.update).toHaveBeenCalled());

    const [, payload] = apiMock.connections.update.mock.calls[0] as [
      number,
      { config: Record<string, unknown> },
    ];
    expect(payload.config.party_specialized).toBeUndefined();
    apiMock.connections.update.mockClear();
  });
});

describe("settings connections scroll", () => {
  function cacheFieldset(el: SettingsConnections): HTMLFieldSetElement | null {
    return el.shadowRoot!.querySelector("fieldset.connection-cache") as HTMLFieldSetElement | null;
  }

  function chatOptions(el: SettingsConnections): HTMLElement {
    const editor = el.shadowRoot!.querySelector("chat-options-editor") as HTMLElement | null;
    expect(editor).not.toBeNull();
    return editor!;
  }

  function modeSelect(el: SettingsConnections): HTMLSelectElement {
    const select = chatOptions(el).querySelector(
      '[slot="limits-before-context"] select',
    ) as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    return select!;
  }

  function presetSelect(el: SettingsConnections): HTMLSelectElement | null {
    const selects = chatOptions(el).querySelectorAll('[slot="limits-before-context"] select');
    return (selects[1] as HTMLSelectElement | undefined) ?? null;
  }

  function advancedSlot(el: SettingsConnections): HTMLElement | null {
    return chatOptions(el).querySelector('[slot="limits-after-context"]') as HTMLElement | null;
  }

  function contextInput(el: SettingsConnections): HTMLInputElement {
    const input = chatOptions(el).shadowRoot!.querySelector(
      ".limit.no-reset input",
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    return input!;
  }

  function advancedInput(el: SettingsConnections, label: string): HTMLInputElement | null {
    const labelEl = [...(advancedSlot(el)?.querySelectorAll("label") ?? [])].find((node) =>
      node.textContent?.trim().startsWith(label),
    );
    return (labelEl?.querySelector("input") as HTMLInputElement | undefined) ?? null;
  }

  it("renders the cache section only for chat-capable connections", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    expect(cacheFieldset(el)).not.toBeNull();
    expect(cacheFieldset(el)!.querySelector("legend")!.textContent).toContain("Cache lifecycle");

    el.select("connection", 3);
    await settle(el);
    expect(cacheFieldset(el)).toBeNull();
  });

  it("keeps one required Context size in Limits and moves Preset to Simple only", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    expect(contextInput(el).value).toBe("32768");
    expect(contextInput(el).required).toBe(true);
    expect(presetSelect(el)?.value).toBe("balanced");
    expect(advancedSlot(el)).toBeNull();

    const mode = modeSelect(el);
    mode.value = "advanced";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
    await settle(el);

    expect(contextInput(el).value).toBe("32768");
    expect(presetSelect(el)).toBeNull();
    expect(advancedSlot(el)).not.toBeNull();
    expect(advancedSlot(el)!.textContent).toContain("Allocation shares");
    expect(advancedSlot(el)!.textContent).toContain("Protected blocks");
    expect(advancedSlot(el)!.textContent).toContain("Rebuild cadence");
    expect(advancedSlot(el)!.textContent).not.toContain("Formula scale");
    expect(advancedSlot(el)!.querySelector("details")!.open).toBe(false);
  });

  it("prefills Advanced shares from the server Simple split", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    const mode = modeSelect(el);
    mode.value = "advanced";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(apiMock.connections.scrollShares).toHaveBeenCalled());
    await settle(el);

    expect(apiMock.connections.scrollShares).toHaveBeenCalledWith({
      context_size: 32768,
      preset: "balanced",
      ramp_min: 8192,
      ramp_max: 65536,
    });
    expect(advancedInput(el, "Reserved append headroom")?.value).toBe("20");
    expect(advancedInput(el, "Verbatim history")?.value).toBe("60");
    expect(advancedInput(el, "Compressed history")?.value).toBe("20");
    expect(advancedInput(el, "Summary")?.value).toBe("0");
  });

  it("preserves stored Advanced shares and never renders reset-to-shipped", async () => {
    apiMock.connections.list.mockResolvedValue({
      connections: [
        {
          id: 1,
          type: "chat",
          name: "local",
          api_id: 1,
          config: {
            model: "local-model",
            params: { chat: { context_size: 64000 } },
            scroll: {
              budget: {
                mode: "advanced",
                recent_rounds: 9,
                shares: { reserved: 0.3, verbatim: 0.5, compression: 0.2 },
              },
              cache: { ttl_secs: 60 },
            },
          },
        },
      ],
    });
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    expect(modeSelect(el).value).toBe("advanced");
    expect(advancedInput(el, "Reserved append headroom")?.value).toBe("30");
    expect(advancedInput(el, "Verbatim history")?.value).toBe("50");
    expect(advancedInput(el, "Compressed history")?.value).toBe("20");
    expect(el.shadowRoot!.textContent).not.toContain("reset to shipped");
    expect(apiMock.connections.scrollShares).not.toHaveBeenCalled();
  });

  it("blocks save when Advanced shares are incomplete", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    el.onScrollModeChange("advanced");
    await settle(el);
    el._scrollDraft = {
      ...el._scrollDraft,
      budget: { ...el._scrollDraft.budget, shares: { reserved: 0.2 } },
    };
    await settle(el);

    apiMock.connections.update.mockClear();
    el.shadowRoot!.querySelector("form")!.requestSubmit();
    await settle(el);
    expect(apiMock.connections.update).not.toHaveBeenCalled();
    expect(el._error).toContain("requires R, V, and C");
  });

  it("omits the scroll block when the user never touches it", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    apiMock.connections.update.mockClear();
    el.shadowRoot!.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(apiMock.connections.update).toHaveBeenCalled());
    const [, payload] = apiMock.connections.update.mock.calls[0] as [
      number,
      { config: Record<string, unknown> },
    ];
    expect(payload.config.scroll).toBeUndefined();
    const params = payload.config.params as { chat?: { context_size?: number } };
    expect(params.chat?.context_size).toBe(32768);
  });

  it("includes the edited scroll block on save without a stored summary", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);

    el.onConnectionScroll({
      budget: {
        mode: "advanced",
        preset: "traditional",
        rebuild_turns: 6,
        current_turn_tokens: 0,
        current_turn_percent: 5,
        recent_rounds: 4,
        shares: { reserved: 0.15, verbatim: 0.55, compression: 0.2, summary: 0 },
        ramp_min: 8192,
        ramp_max: 65536,
      },
      cache: {
        ttl_secs: 60,
        death_secs: 120,
        previous_response_id: "off",
        prompt_cache_key: "off",
      },
    });
    await settle(el);
    apiMock.connections.update.mockClear();
    el.shadowRoot!.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(apiMock.connections.update).toHaveBeenCalled());

    const [, payload] = apiMock.connections.update.mock.calls[0] as [
      number,
      {
        config: {
          scroll: { budget: { mode: string; shares: Record<string, number> }; cache: { ttl_secs: number } };
        };
      },
    ];
    expect(payload.config.scroll.budget.mode).toBe("advanced");
    expect(payload.config.scroll.budget.shares).not.toHaveProperty("summary");
    expect(payload.config.scroll.cache.ttl_secs).toBe(60);
  });
});

describe("settings connections context size", () => {
  function contextInput(el: SettingsConnections): HTMLInputElement {
    const editor = el.shadowRoot!.querySelector("chat-options-editor") as HTMLElement;
    return editor.shadowRoot!.querySelector(".limit.no-reset input") as HTMLInputElement;
  }

  it("defaults to the model max and preserves an explicit value", async () => {
    apiMock.connections.models.mockResolvedValue({
      models: [{ id: "local-model", context_window: 128000 }],
    });
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    await vi.waitFor(() => expect(contextInput(el).value).toBe("128000"));

    el.select("connection", 1);
    await settle(el);
    expect(contextInput(el).value).toBe("128000");
  });

  it("never overwrites an explicit stored Context size", async () => {
    apiMock.connections.list.mockResolvedValue({
      connections: [
        {
          id: 1,
          type: "chat",
          name: "local",
          api_id: 1,
          config: {
            model: "local-model",
            params: { chat: { context_size: 64000 } },
          },
        },
      ],
    });
    apiMock.connections.models.mockResolvedValue({
      models: [{ id: "local-model", context_window: 128000 }],
    });
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    expect(contextInput(el).value).toBe("64000");
  });

  it("starts at 32k when the model has no max and updates only untouched values", async () => {
    apiMock.connections.models.mockResolvedValue({
      models: [
        { id: "local-model", context_window: 64000 },
        { id: "other-model", context_window: 128000 },
      ],
    });
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    await vi.waitFor(() => expect(contextInput(el).value).toBe("64000"));

    el.onConnectionModel("other-model");
    await settle(el);
    expect(contextInput(el).value).toBe("128000");

    const input = contextInput(el);
    input.value = "48000";
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    await settle(el);

    el.onConnectionModel("local-model");
    await settle(el);
    expect(contextInput(el).value).toBe("48000");
  });
});

describe("settings connections cache groups", () => {
  const groups: CacheGroup[] = [
    {
      key: "cg-1",
      endpoint: "https://cache.example/v1",
      provider: "openai",
      model: "gpt-5",
      variants: [
        {
          key: "ck-default",
          label: "default",
          connections: [
            { id: 1, name: "local", type: "chat" },
            { id: 2, name: "same cache", type: "chat" },
          ],
        },
        {
          key: "ck-high",
          label: "reasoning high",
          connections: [{ id: 3, name: "deep", type: "chat", reasoning: "high" }],
        },
      ],
    },
  ];

  it("renders cache groups and their variants", async () => {
    apiMock.connections.cacheGroups.mockResolvedValue({ groups });
    const el = await mount();
    await expandCache(el);
    await vi.waitFor(() => {
      if (!(el.shadowRoot?.textContent ?? "").includes("Cache groups (1)")) {
        throw new Error("cache groups not rendered");
      }
    });
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("gpt-5");
    expect(text).toContain("https://cache.example/v1");
    expect(text).toContain("default");
    expect(text).toContain("reasoning high");
  });

  it("highlights same-key members and labels other variants separate", async () => {
    apiMock.connections.cacheGroups.mockResolvedValue({ groups });
    const el = await mount();
    await expandCache(el);
    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 1);
    await settle(el);

    const same = [...el.shadowRoot!.querySelectorAll(".cache-member.same-cache")].map(
      (node) => node.textContent ?? "",
    );
    expect(same.some((text) => text.includes("local"))).toBe(true);
    expect(same.some((text) => text.includes("same cache"))).toBe(true);

    const separate = el.shadowRoot!.querySelector(".cache-member.separate-cache");
    expect(separate).not.toBeNull();
    expect(separate!.textContent).toContain("deep");
    expect(separate!.textContent).toContain("separate cache");
    expect(el.shadowRoot!.querySelector(".cache-variant.same-cache")).not.toBeNull();
  });

  it("renders an empty state when no cache groups exist", async () => {
    const el = await mount();
    await expandCache(el);
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Cache groups (0)");
    expect(text).toContain("no text-capable connections yet");
  });

  it("collapses to a rail and expands back", async () => {
    const el = await mount();
    const aside = () => el.shadowRoot!.querySelector("aside.cache-aside") as HTMLElement;
    const toggle = aside().querySelector(".cache-toggle") as HTMLButtonElement;
    const collapsed = aside().classList.contains("collapsed");

    expect(!!aside().querySelector(".cache-filter")).toBe(!collapsed);
    toggle.click();
    await settle(el);
    expect(aside().classList.contains("collapsed")).toBe(!collapsed);
    expect(!!aside().querySelector(".cache-filter")).toBe(collapsed);

    (aside().querySelector(".cache-toggle") as HTMLButtonElement).click();
    await settle(el);
    expect(aside().classList.contains("collapsed")).toBe(collapsed);
  });

  it("filters cache groups by group and member fields", async () => {
    apiMock.connections.cacheGroups.mockResolvedValue({ groups });
    const el = await mount();
    await expandCache(el);
    const input = el.shadowRoot!.querySelector('input[data-filter="cache"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    input.value = "deep";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelectorAll(".cache-group")).toHaveLength(1);
    expect(el.shadowRoot!.textContent).toContain("Cache groups (1)");

    input.value = "missing";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(el.shadowRoot!.querySelectorAll(".cache-group")).toHaveLength(0);
    expect(el.shadowRoot!.textContent).toContain("Cache groups (0)");
    expect(el.shadowRoot!.textContent).toContain("no matches");
  });
});

describe("settings connections workspace", () => {
  it("renders the cache aside, three list panels, and the editor shell", async () => {
    const el = await mount();
    expect(el.shadowRoot!.querySelector("aside.cache-aside")).not.toBeNull();

    const panels = [...el.shadowRoot!.querySelectorAll(".panels .panel")];
    expect(panels.map((panel) => panel.getAttribute("data-panel"))).toEqual([
      "secrets",
      "apis",
      "connections",
    ]);
    for (const id of ["secrets", "apis", "connections"]) {
      const header = el.shadowRoot!.querySelector(
        `.panel[data-panel="${id}"] .panel-head`,
      ) as HTMLElement;
      expect(header).not.toBeNull();
      expect(header.querySelector("button")?.textContent).toContain("+");
      expect(el.shadowRoot!.querySelector(`.panel[data-panel="${id}"] virtual-list`)).not.toBeNull();
    }

    expect(el.shadowRoot!.querySelector(".panel[data-panel='secrets'] .panel-head")!.textContent).toContain("2");
    expect(el.shadowRoot!.querySelector(".panel[data-panel='apis'] .panel-head")!.textContent).toContain("2");
    expect(el.shadowRoot!.querySelector(".panel[data-panel='connections'] .panel-head")!.textContent).toContain("3");
    expect(el.shadowRoot!.querySelector("main .editor-panel")).not.toBeNull();
  });

  it("narrows each panel through its own filter", async () => {
    const el = await mount();
    expect(list(el, "secrets").items).toHaveLength(2);

    const secretsInput = el.shadowRoot!.querySelector(
      'input[data-filter="secrets"]',
    ) as HTMLInputElement;
    secretsInput.value = "work";
    secretsInput.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(list(el, "secrets").items).toHaveLength(1);
    expect(list(el, "secrets").items[0]).toMatchObject({ name: "openai" });

    const apisInput = el.shadowRoot!.querySelector(
      'input[data-filter="apis"]',
    ) as HTMLInputElement;
    apisInput.value = "nano";
    apisInput.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(list(el, "apis").items).toHaveLength(1);
    expect(list(el, "apis").items[0]).toMatchObject({ id: 2 });

    const connectionsInput = el.shadowRoot!.querySelector(
      'input[data-filter="connections"]',
    ) as HTMLInputElement;
    connectionsInput.value = "pixels";
    connectionsInput.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(list(el, "connections").items).toHaveLength(1);
    expect(list(el, "connections").items[0]).toMatchObject({ id: 2 });

    connectionsInput.value = "";
    connectionsInput.dispatchEvent(new Event("input", { bubbles: true }));
    const typeFilter = el.shadowRoot!.querySelector(
      'select[data-filter="connection-type"]',
    ) as HTMLSelectElement;
    typeFilter.value = "chat";
    typeFilter.dispatchEvent(new Event("change", { bubbles: true }));
    await settle(el);
    expect(list(el, "connections").items).toHaveLength(1);
    expect(list(el, "connections").items[0]).toMatchObject({ id: 1 });
  });

  it("uses typed virtual-list selection keys", async () => {
    const el = await mount();
    el.select("connection", 1);
    await settle(el);
    expect(list(el, "connections").selectedKey).toBe("connection:1");
    expect(list(el, "connections").shadowRoot.querySelector(".row.selected")?.textContent).toContain(
      "local",
    );

    el.select("secret", "openai");
    await settle(el);
    expect(list(el, "secrets").selectedKey).toBe("secret:openai");

    el.select("api", 2);
    await settle(el);
    expect(list(el, "apis").selectedKey).toBe("api:2");
  });

  it("switches the active panel from the mobile tabs", async () => {
    const el = await mount();
    const tabs = el.shadowRoot!.querySelector("ui-tabs.mobile-tabs") as HTMLElement & {
      tabs: { id: string; label: string }[];
    };
    expect(tabs).not.toBeNull();
    expect(tabs.tabs.map((tab) => tab.id)).toEqual(["secrets", "apis", "connections"]);
    expect(tabs.tabs.map((tab) => tab.label)).toEqual([
      "Secrets (2)",
      "APIs (2)",
      "Connections (3)",
    ]);
    expect(
      el.shadowRoot!.querySelector('.panel[data-panel="connections"]')!.classList.contains("active"),
    ).toBe(true);

    tabs.dispatchEvent(new CustomEvent("tab-change", { detail: "secrets", bubbles: true }));
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('.panel[data-panel="secrets"]')!.classList.contains("active"),
    ).toBe(true);
    expect(
      el.shadowRoot!.querySelector('.panel[data-panel="connections"]')!.classList.contains("active"),
    ).toBe(false);
  });

  it("switches to the connections tab when a cache member is selected on compact view", async () => {
    const group: CacheGroup = {
      key: "cg-compact",
      endpoint: "https://cache.example/v1",
      provider: "openai",
      model: "gpt-5",
      variants: [
        {
          key: "ck-default",
          label: "default",
          connections: [{ id: 1, name: "local", type: "chat" }],
        },
      ],
    };
    apiMock.connections.cacheGroups.mockResolvedValue({ groups: [group] });
    const compact = vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query.includes("860"),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    try {
      const el = await mount();
      el._mobileList = "apis";
      await settle(el);

      const member = el.shadowRoot!.querySelector(".cache-member") as HTMLButtonElement;
      expect(member).not.toBeNull();
      member.click();
      await settle(el);
      expect(el._mobileList).toBe("connections");
    } finally {
      compact.mockRestore();
    }
  });

  it("drops the old nav and profile-defaults block", async () => {
    const el = await mount();
    expect(el.shadowRoot!.querySelector("nav")).toBeNull();
    expect(el.shadowRoot!.querySelector(".profile-defaults")).toBeNull();
    expect(el.shadowRoot!.querySelector(".default-row")).toBeNull();
    expect(el.shadowRoot!.querySelector("ui-picker.default-row")).toBeNull();
  });
});

describe("settings connections default quick set", () => {
  function profileWith(config: Record<string, unknown>) {
    profileMock.loadProfile.mockResolvedValue({ name: "User", note: "", config });
  }

  it("shows a filled star and one default badge only on assigned rows", async () => {
    profileWith({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
    });
    const el = await mount();

    const row = connectionRow(el, 1);
    const badge = row.querySelector(".badge.default") as HTMLElement | null;
    const star = row.querySelector("button.star") as HTMLButtonElement;
    expect(row.querySelectorAll(".badge.default")).toHaveLength(1);
    expect(badge).not.toBeNull();
    expect(badge!.title).toContain("normal chat");
    expect(badge!.title).toContain("party text");
    expect(star.textContent).toContain("★");
    expect(star.title).toContain("normal chat");

    const other = connectionRow(el, 2);
    expect(other.querySelector(".badge.default")).toBeNull();
    expect(other.querySelector("button.star")!.textContent).toContain("☆");

    expect(list(el, "secrets").shadowRoot.querySelector("button.star")).toBeNull();
    expect(list(el, "apis").shadowRoot.querySelector("button.star")).toBeNull();
    expect(list(el, "secrets").shadowRoot.querySelector(".badge.default")).toBeNull();
    expect(list(el, "apis").shadowRoot.querySelector(".badge.default")).toBeNull();
  });

  it("opens one five-role quick set and disables roles the row cannot serve", async () => {
    const el = await mount();
    const popover = await openDefaultMenu(el, 1);
    expect(popover.open).toBe(true);
    expect(el._defaultMenu?.connectionId).toBe(1);

    expect(
      [...el.shadowRoot!.querySelectorAll(".default-role span")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["normal chat", "party text", "universe reaction", "image", "image text"]);
    expect(roleInput(el, "chat").disabled).toBe(false);
    expect(roleInput(el, "party").disabled).toBe(false);
    expect(roleInput(el, "universe").disabled).toBe(false);
    expect(roleInput(el, "image").disabled).toBe(true);
    expect(roleInput(el, "image_text").disabled).toBe(false);

    await openDefaultMenu(el, 2);
    expect(el._defaultMenu?.connectionId).toBe(2);
    expect(roleInput(el, "chat").disabled).toBe(true);
    expect(roleInput(el, "party").disabled).toBe(true);
    expect(roleInput(el, "universe").disabled).toBe(true);
    expect(roleInput(el, "image").disabled).toBe(false);
    expect(roleInput(el, "image_text").disabled).toBe(true);
  });

  it("checks only the role where this row is the stored default", async () => {
    profileWith({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
      image: { image_connection: 2 },
    });
    const el = await mount();

    await openDefaultMenu(el, 1);
    expect(roleInput(el, "chat").checked).toBe(true);
    expect(roleInput(el, "party").checked).toBe(true);
    expect(roleInput(el, "universe").checked).toBe(false);

    await openDefaultMenu(el, 2);
    expect(roleInput(el, "image").checked).toBe(true);
  });

  it("writes only the normal chat leaf when the chat default is toggled", async () => {
    const el = await mount();
    await openDefaultMenu(el, 1);

    const chat = roleInput(el, "chat");
    chat.checked = true;
    chat.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith(
      { connections: { chat_connection: 1 } },
      [],
    );
  });

  it("writes both party keys when party is toggled", async () => {
    const el = await mount();
    await openDefaultMenu(el, 1);

    const party = roleInput(el, "party");
    party.checked = true;
    party.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith(
      {
        connections: {
          party_response_connection: 1,
          party_generation_connection: 1,
        },
      },
      [],
    );
  });

  it("writes only the universe leaf when universe reaction is toggled", async () => {
    const el = await mount();
    await openDefaultMenu(el, 1);

    const universe = roleInput(el, "universe");
    universe.checked = true;
    universe.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith(
      { universe_generation: { party: { connection_id: 1 } } },
      [],
    );
  });

  it("writes only the image leaf when image is toggled", async () => {
    const el = await mount();
    await openDefaultMenu(el, 2);

    const image = roleInput(el, "image");
    image.checked = true;
    image.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith(
      { image: { image_connection: 2 } },
      [],
    );
  });

  it("writes only the image text leaf when image text is toggled", async () => {
    const el = await mount();
    await openDefaultMenu(el, 3);

    const imageText = roleInput(el, "image_text");
    imageText.checked = true;
    imageText.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith(
      { image: { image_text_connection: 3 } },
      [],
    );
  });

  it("clears only the toggled role and leaves other roles absent", async () => {
    profileWith({ image: { image_connection: 2 } });
    const el = await mount();
    await openDefaultMenu(el, 2);

    const image = roleInput(el, "image");
    expect(image.checked).toBe(true);
    image.checked = false;
    image.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith(
      {},
      ["image.image_connection"],
    );
    await vi.waitFor(() =>
      expect(connectionRow(el, 2).querySelector(".badge.default")).toBeNull(),
    );
  });

  it("does not write when the role is already unset", async () => {
    const el = await mount();
    await el.setProfileDefault("image_text", 0);
    expect(profileMock.saveUserConfig).not.toHaveBeenCalled();
  });

  it("restores the previous badge and reports a failed write in the editor footer", async () => {
    profileWith({
      connections: {
        party_response_connection: 1,
        party_generation_connection: 1,
      },
    });
    profileMock.saveUserConfig.mockRejectedValue(new Error("save failed"));
    const el = await mount();
    await openDefaultMenu(el, 1);

    const party = roleInput(el, "party");
    expect(party.checked).toBe(true);
    party.checked = false;
    party.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(el.shadowRoot!.querySelector(".editor-foot")!.textContent).toContain("save failed"),
    );
    expect(el._profileDefaults.party).toBe(1);
    expect(connectionRow(el, 1).querySelector(".badge.default")).not.toBeNull();
  });

  it("closes on selection change, list scroll, mobile tab, outside pointerdown, and Escape", async () => {
    const el = await mount();

    let popover = await openDefaultMenu(el, 1);
    el.select("connection", 2);
    await settle(el);
    expect(el._defaultMenu).toBeNull();
    expect(popover.open).toBe(false);

    popover = await openDefaultMenu(el, 1);
    el.shadowRoot!.querySelector(".panels")!.dispatchEvent(
      new CustomEvent("list-scroll", {
        detail: { scrollTop: 20 },
        bubbles: true,
        composed: true,
      }),
    );
    await settle(el);
    expect(el._defaultMenu).toBeNull();
    expect(popover.open).toBe(false);

    popover = await openDefaultMenu(el, 1);
    el.shadowRoot!.querySelector("ui-tabs.mobile-tabs")!.dispatchEvent(
      new CustomEvent("tab-change", { detail: "secrets", bubbles: true }),
    );
    await settle(el);
    expect(el._defaultMenu).toBeNull();
    expect(popover.open).toBe(false);

    popover = await openDefaultMenu(el, 1);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    await settle(el);
    expect(el._defaultMenu).toBeNull();
    expect(popover.open).toBe(false);

    popover = await openDefaultMenu(el, 1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(el);
    expect(el._defaultMenu).toBeNull();
    expect(popover.open).toBe(false);
  });
});

describe("settings connections image defaults", () => {
  function field(el: SettingsConnections, name: string): HTMLInputElement | HTMLTextAreaElement {
    const input = el.shadowRoot!.querySelector(`[name="${name}"]`) as
      | HTMLInputElement
      | HTMLTextAreaElement
      | null;
    expect(input).not.toBeNull();
    return input!;
  }

  async function openNewImageConnection(el: SettingsConnections): Promise<void> {
    el.select("connection", null);
    (el as unknown as { _connectionApiId: number })._connectionApiId = 2;
    (el as unknown as { _connectionType: string })._connectionType = "image";
    await el.updateComplete;
  }

  it("prefills a new image connection with the effective profile values", async () => {
    const el = await mount();
    await openNewImageConnection(el);
    expect(field(el, "image_textgen_pre").value).toBe("profile pre");
    expect(field(el, "image_textgen_post").value).toBe("profile post");
    expect(field(el, "image_focus_free").value).toBe("profile free reference");
    expect(field(el, "image_prompt").value).toBe("{{prompt}} profile style");
    expect(field(el, "image_negativeprompt").value).toBe("profile negative");
    expect(field(el, "image_width").value).toBe("832");
    expect(field(el, "image_height").value).toBe("1216");
    expect(field(el, "image_steps").value).toBe("32");
    expect(field(el, "image_cfg").value).toBe("7");
    for (const name of ["image_textgen_pre", "image_textgen_post", "image_prompt"]) {
      expect(field(el, name).getAttribute("placeholder")).toBeNull();
    }
  });

  it("shows the stored connection value instead of the profile default", async () => {
    apiMock.connections.list.mockResolvedValue({
      connections: [
        {
          id: 2,
          type: "image",
          name: "pixels",
          api_id: 2,
          config: {
            model: "flux",
            image_textgen_pre: "stored pre",
            image_width: 512,
          },
        },
      ],
    });
    const el = await mount();
    el.select("connection", 2);
    await el.updateComplete;
    expect(field(el, "image_textgen_pre").value).toBe("stored pre");
    expect(field(el, "image_width").value).toBe("512");
    expect(field(el, "image_textgen_post").value).toBe("");
    expect(field(el, "image_textgen_post").getAttribute("placeholder")).toBeNull();
    expect(el.shadowRoot!.textContent ?? "").toContain("override");
  });

  it("resets a group to the profile image default and saves it", async () => {
    const el = await mount();
    el.select("connection", 2);
    await el.updateComplete;
    const button = el.shadowRoot!.querySelector(
      'button.image-default-reset[data-group="text"]',
    ) as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    button!.click();
    await vi.waitFor(() => expect(apiMock.connections.update).toHaveBeenCalled());
    const [id, payload] = apiMock.connections.update.mock.calls[0] as [
      number,
      { config: Record<string, unknown> },
    ];
    expect(id).toBe(2);
    expect(payload.config.image_textgen_pre).toBe("profile pre");
    expect(payload.config.image_textgen_post).toBe("profile post");
  });
});

describe("provider URL detection", () => {
  const providers: ProviderSpec[] = [
    {
      key: "openai",
      label: "OpenAI-compatible",
      connection_types: ["chat"],
      endpoint_modes: ["api"],
      supports_stream: true,
      supports_models: true,
    },
    {
      key: "nanogpt",
      label: "NanoGPT",
      connection_types: ["chat"],
      endpoint_modes: ["api"],
      default_base_url: "https://api.nano-gpt.com",
      supports_stream: true,
      supports_models: true,
    },
    {
      key: "openrouter",
      label: "OpenRouter",
      connection_types: ["chat"],
      endpoint_modes: ["api"],
      default_base_url: "https://openrouter.ai/api/v1",
      supports_stream: true,
      supports_models: true,
    },
  ];

  it("matches a preset by host even with a path suffix", () => {
    expect(detectProviderForURL(providers, "https://api.nano-gpt.com/")?.key).toBe("nanogpt");
    expect(detectProviderForURL(providers, "https://openrouter.ai/api/v1")?.key).toBe("openrouter");
  });

  it("returns undefined for unknown or empty URLs", () => {
    expect(detectProviderForURL(providers, "")).toBeUndefined();
    expect(detectProviderForURL(providers, "not a url")).toBeUndefined();
    expect(detectProviderForURL(providers, "https://example.com/v1")).toBeUndefined();
  });

  it("selects an aggregate key only for router protocols or detected URLs", () => {
    const api = (protocol: string, connection = "") =>
      ({ id: 1, name: protocol, protocol, connection }) as never;
    expect(aggregateProviderKey(providers, api("openrouter"))).toBe("openrouter");
    expect(aggregateProviderKey(providers, api("nanogpt"))).toBe("nanogpt");
    expect(aggregateProviderKey(providers, api("openai", "https://openrouter.ai/api/v1"))).toBe(
      "openrouter",
    );
    expect(aggregateProviderKey(providers, api("openai", "https://api.openai.com/v1"))).toBe("");
    expect(aggregateProviderKey(providers, api("koboldcpp"))).toBe("");
    expect(aggregateProviderKey(providers, undefined)).toBe("");
  });
});

describe("connection type capability", () => {
  const kobold: ProviderSpec = {
    key: "koboldcpp",
    label: "KoboldCpp (native)",
    connection_types: ["chat"],
    endpoint_modes: ["api"],
    supports_stream: true,
    supports_models: true,
  };
  const openai: ProviderSpec = {
    key: "openai",
    label: "OpenAI-compatible",
    connection_types: ["chat", "image", "multimodal", "image_textgen"],
    endpoint_modes: ["api"],
    supports_stream: true,
    supports_models: true,
  };

  it("offers only the types the provider supports", () => {
    expect(connectionTypesFor(kobold)).toEqual(["chat"]);
    expect(connectionTypesFor(openai)).toEqual(["chat", "image", "multimodal", "image_textgen"]);
    expect(connectionTypesFor(undefined)).toEqual(["chat", "image", "multimodal", "image_textgen"]);
  });

  it("defaults to chat and ignores types the provider cannot serve", () => {
    expect(defaultConnectionType(kobold)).toBe("chat");
    expect(defaultConnectionType({ ...kobold, connection_types: ["image"] })).toBe("image");
  });
});
