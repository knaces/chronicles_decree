import { describe, expect, it } from "vitest";
import { apiPayload, connectionPayload, parseObject } from "./connection-forms";
import { defaultChatDraft } from "./chat-options";

// The state tests run without a DOM; formValue only needs elements.namedItem.
function form(fields: Record<string, string | boolean>): HTMLFormElement {
  const controls: Record<string, { value: string; checked?: boolean }> = {};
  for (const [name, value] of Object.entries(fields)) {
    controls[name] =
      typeof value === "boolean" ? { value: "", checked: value } : { value };
  }
  return {
    elements: { namedItem: (name: string) => controls[name] ?? null },
  } as unknown as HTMLFormElement;
}

describe("connection form payloads", () => {
  it("builds an API row from the endpoint and account fields", () => {
    const payload = apiPayload(
      form({
        name: "Nano",
        protocol: "nanogpt",
        endpoint_mode: "api",
        connection: "https://api.nano-gpt.com",
        max_concurrency: "4",
        headers: `{"X-Test":"1"}`,
      }),
    );
    expect(payload.name).toBe("Nano");
    expect(payload.protocol).toBe("nanogpt");
    expect(payload.connection).toBe("https://api.nano-gpt.com");
    expect(payload.config?.max_concurrency).toBe(4);
    expect(payload.config?.headers).toEqual({ "X-Test": "1" });
  });

  it("keeps the stored URL when a client/fixed endpoint mode is chosen", () => {
    const payload = apiPayload(
      form({
        protocol: "openai",
        endpoint_mode: "fixed",
        endpoint_scheme: "http",
        endpoint_port: "8080",
        endpoint_host: "10.0.0.4",
      }),
      { id: 1, name: "Old", connection: "http://old", protocol: "openai" } as never,
    );
    expect(payload.connection).toBe("http://old");
    expect(payload.config?.endpoint).toMatchObject({
      mode: "fixed",
      scheme: "http",
      port: 8080,
      host: "10.0.0.4",
    });
  });

  it("builds a chat connection payload from the structured editor", () => {
    const payload = connectionPayload(
      form({
        type: "chat",
        name: "Chat",
        api_id: "2",
        model: "model-x",
        other_params: `{"temperature":0.3}`,
        advanced_chat: "{}",
        request_json: "{}",
        extra_header: "{}",
      }),
      { providerKey: "openai", chatDraft: defaultChatDraft() },
    );
    expect(payload.type).toBe("chat");
    expect(payload.api_id).toBe(2);
    expect(payload.config?.model).toBe("model-x");
    expect(payload.config?.params).toMatchObject({ temperature: 0.3 });
  });

  it("omits the party payload when the specialization switch is off", () => {
    const payload = connectionPayload(
      form({
        type: "chat",
        name: "Chat",
        api_id: "2",
        model: "model-x",
        other_params: "{}",
        advanced_chat: "{}",
        request_json: "{}",
        extra_header: "{}",
        party_specialized_enabled: false,
        party_specialized_min: "24000",
        party_specialized_max: "48000",
      }),
      { providerKey: "openai", chatDraft: defaultChatDraft() },
    );
    expect(payload.config?.party_specialized).toBeUndefined();
  });

  it("keeps the party payload shape when the switch is on", () => {
    const payload = connectionPayload(
      form({
        type: "chat",
        name: "Chat",
        api_id: "2",
        model: "model-x",
        other_params: "{}",
        advanced_chat: "{}",
        request_json: "{}",
        extra_header: "{}",
        party_specialized_enabled: true,
        party_specialized_min: "24000",
        party_specialized_max: "48000",
      }),
      { providerKey: "openai", chatDraft: defaultChatDraft() },
    );
    expect(payload.config?.party_specialized).toEqual({
      enabled: true,
      min_window: 24000,
      max_window: 48000,
    });
  });

  it("omits the connection scroll block when untouched", () => {
    const payload = connectionPayload(
      form({
        type: "chat",
        name: "Chat",
        api_id: "2",
        model: "model-x",
        other_params: "{}",
        advanced_chat: "{}",
        request_json: "{}",
        extra_header: "{}",
      }),
      { providerKey: "openai", chatDraft: defaultChatDraft() },
    );
    expect(payload.config?.scroll).toBeUndefined();
  });

  it("includes the connection scroll block when edited or stored", () => {
    const payload = connectionPayload(
      form({
        type: "chat",
        name: "Chat",
        api_id: "2",
        model: "model-x",
        other_params: "{}",
        advanced_chat: "{}",
        request_json: "{}",
        extra_header: "{}",
      }),
      {
        providerKey: "openai",
        chatDraft: defaultChatDraft(),
        scroll: {
          budget: { mode: "advanced", preset: "traditional", recent_rounds: 6 },
          cache: { ttl_secs: 60 },
        },
      },
    );
    expect(payload.config?.scroll).toEqual({
      budget: { mode: "advanced", preset: "traditional", recent_rounds: 6 },
      cache: { ttl_secs: 60 },
    });
  });

  it("keeps the party payload unchanged when only scroll is set", () => {
    const payload = connectionPayload(
      form({
        type: "chat",
        name: "Chat",
        api_id: "2",
        model: "model-x",
        other_params: "{}",
        advanced_chat: "{}",
        request_json: "{}",
        extra_header: "{}",
        party_specialized_enabled: false,
      }),
      {
        providerKey: "openai",
        chatDraft: defaultChatDraft(),
        scroll: { budget: { mode: "simple" } },
      },
    );
    expect(payload.config?.party_specialized).toBeUndefined();
    expect(payload.config?.scroll).toEqual({ budget: { mode: "simple" } });
  });

  it("rejects a non-object JSON field", () => {
    expect(() => parseObject("[1,2]", "params")).toThrow("expected a JSON object");
    expect(() => parseObject("{", "params")).toThrow("invalid JSON");
  });
});

  it("builds the image focus instruction map", () => {
    const payload = connectionPayload(
      form({
        type: "image",
        name: "Image",
        api_id: "2",
        model: "img",
        image_focus_npc: "custom npc",
        image_focus_env: "",
        image_focus_active: "custom active",
      }),
      { providerKey: "openai", chatDraft: defaultChatDraft() },
    );
    expect(payload.config?.image_focus_instructions).toEqual({
      npc: "custom npc",
      active: "custom active",
    });
  });
