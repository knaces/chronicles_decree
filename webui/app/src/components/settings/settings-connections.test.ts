// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  providers: { list: vi.fn() },
  clientInfo: vi.fn(),
  defaults: { get: vi.fn() },
  apis: { list: vi.fn(), models: vi.fn() },
  connections: {
    list: vi.fn(),
    models: vi.fn(),
    test: vi.fn(),
    create: vi.fn(),
    cacheGroups: vi.fn(),
  },
  secrets: { list: vi.fn() },
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/sync", () => ({ sync: { post: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));

import "./settings-connections";
import { connectionTypesFor, defaultConnectionType, detectProviderForURL } from "./connection-form-views";
import type { SettingsConnections } from "./settings-connections";
import type { CacheGroup, ProviderSpec } from "../../api/types";
import { invalidateCacheGroups } from "../../state/connections";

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
  apiMock.connections.list.mockResolvedValue({
    connections: [
      {
        id: 1,
        type: "chat",
        name: "local",
        api_id: 1,
        config: { model: "local-model" },
      },
    ],
  });
  apiMock.connections.models.mockResolvedValue({ models: [] });
  apiMock.connections.cacheGroups.mockResolvedValue({ groups: [] });
  apiMock.secrets.list.mockResolvedValue({ secrets: [] });
  apiMock.defaults.get.mockResolvedValue({
    app: { port: 8080, listen: "127.0.0.1" },
    user: {
      image: {
        textgen_pre: "default pre",
        textgen_post: "default post",
        prompt: "{{prompt}}",
      },
    },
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
