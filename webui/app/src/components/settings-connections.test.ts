// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  providers: { list: vi.fn() },
  clientInfo: vi.fn(),
  apis: { list: vi.fn(), models: vi.fn() },
  connections: { list: vi.fn(), models: vi.fn(), test: vi.fn(), create: vi.fn() },
  secrets: { list: vi.fn() },
}));

vi.mock("../api/client", () => ({ api: apiMock }));
vi.mock("../state/sync", () => ({ sync: { post: vi.fn() } }));
vi.mock("../state/toast", () => ({ toast: vi.fn() }));
vi.mock("./prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));

import "./settings-connections";
import type { SettingsConnections } from "./settings-connections";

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
  apiMock.secrets.list.mockResolvedValue({ secrets: [] });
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
