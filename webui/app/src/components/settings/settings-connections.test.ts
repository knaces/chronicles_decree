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

async function mount() {
  const el = document.createElement("settings-connections") as SettingsConnections;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    const text = el.shadowRoot?.textContent ?? "";
    if (!text.includes("Connections") || !text.includes("Local Kobold")) throw new Error("not loaded");
  });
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
  apiMock.connections.cacheGroups.mockResolvedValue({ groups: [] });
  apiMock.connections.update.mockImplementation(async (id: number, payload: unknown) => ({
    ...(payload as Record<string, unknown>),
    id,
  }));
  apiMock.secrets.list.mockResolvedValue({ secrets: [] });
  apiMock.defaults.get.mockResolvedValue({
    app: { port: 8080, listen: "127.0.0.1" },
    user: { image: {} },
  });
});

afterEach(() => {
  document.body.innerHTML = "";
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
    const copy = el.shadowRoot!.querySelector("button.copy") as HTMLButtonElement | null;
    expect(copy).not.toBeNull();
    copy!.click();
    await vi.waitFor(() => expect(apiMock.connections.create).toHaveBeenCalled());
    const payload = apiMock.connections.create.mock.calls[0][0] as { name: string; id?: number };
    expect(payload.name).toBe("local COPY");
    expect(payload.id).toBeUndefined();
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
    (el as unknown as { select: (kind: string, id: number) => void }).select("connection", 1);
    await el.updateComplete;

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
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Cache groups (0)");
    expect(text).toContain("no text-capable connections yet");
  });
});

describe("settings connections profile defaults", () => {
  type Picker = HTMLElement & { value: string | number | null };

  function defaultPickers(el: SettingsConnections): Picker[] {
    return [...el.shadowRoot!.querySelectorAll<Picker>(".default-row ui-picker")];
  }

  it("shows the stored defaults and leaves absent ones unset", async () => {
    profileMock.loadProfile.mockResolvedValue({
      name: "User",
      note: "",
      config: {
        connections: { party_response_connection: 1, party_generation_connection: 1 },
        image: { image_connection: 2 },
      },
    });
    const el = await mount();
    const pickers = defaultPickers(el);
    expect(pickers).toHaveLength(3);
    expect(String(pickers[0].value)).toBe("1");
    expect(String(pickers[1].value)).toBe("2");
    expect(String(pickers[2].value)).toBe("unset");
  });

  it("writes only the changed owner and keeps absent defaults out of the patch", async () => {
    profileMock.saveUserConfig.mockResolvedValue({
      image: { image_connection: 2 },
    });
    const el = await mount();
    const pickers = defaultPickers(el);

    pickers[1].dispatchEvent(
      new CustomEvent("change", { detail: { key: "2" }, bubbles: true }),
    );
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    const [patch, clear] = profileMock.saveUserConfig.mock.calls[0] as [
      Record<string, unknown>,
      string[] | undefined,
    ];
    expect(patch).toEqual({ image: { image_connection: 2 } });
    expect(clear).toEqual([]);
    expect(patch).not.toHaveProperty("connections");
    expect((patch.image as Record<string, unknown>)).not.toHaveProperty(
      "image_text_connection",
    );
  });

  it("does not write when an unset default stays unset", async () => {
    const el = await mount();
    const pickers = defaultPickers(el);

    pickers[2].dispatchEvent(
      new CustomEvent("change", { detail: { key: "unset" }, bubbles: true }),
    );
    await el.updateComplete;

    expect(profileMock.saveUserConfig).not.toHaveBeenCalled();
  });

  it("clears only the selected owner when a stored default is unset", async () => {
    profileMock.loadProfile.mockResolvedValue({
      name: "User",
      note: "",
      config: { image: { image_connection: 2, image_text_connection: 3 } },
    });
    profileMock.saveUserConfig.mockResolvedValue({
      image: { image_text_connection: 3 },
    });
    const el = await mount();
    const pickers = defaultPickers(el);
    expect(String(pickers[1].value)).toBe("2");

    pickers[1].dispatchEvent(
      new CustomEvent("change", { detail: { key: "unset" }, bubbles: true }),
    );
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));

    expect(profileMock.saveUserConfig).toHaveBeenCalledWith({}, ["image.image_connection"]);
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
