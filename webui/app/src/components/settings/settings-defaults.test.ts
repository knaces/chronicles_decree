// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const profileMock = vi.hoisted(() => ({
  loadProfile: vi.fn(),
  saveUserConfig: vi.fn(),
}));

const connectionList = vi.hoisted(() => ({
  items: [] as Array<{ id: number; name: string; type: string; config?: Record<string, unknown> }>,
}));

vi.mock("../../state/profile", () => profileMock);
vi.mock("../../api/client", () => ({
  api: {
    connections: {
      list: async () => ({ connections: connectionList.items }),
    },
  },
}));

import "./settings-defaults";
import type { SettingsDefaults } from "./settings-defaults";

type Picker = HTMLElement & {
  items: Array<{ key: string; label: string }>;
  value: string;
};

function profile(config: Record<string, unknown>) {
  return { name: "User", note: "", config };
}

function pickerFor(el: SettingsDefaults, need: string): Picker {
  const found = el.shadowRoot!.querySelector<Picker>(
    `ui-picker[data-default="${need}"]`,
  );
  if (!found) throw new Error(`picker ${need} not found`);
  return found;
}

function pickerKeys(el: SettingsDefaults, need: string): string[] {
  return pickerFor(el, need).items.map((item) => item.key);
}

function toggle(el: SettingsDefaults): HTMLElement & { checked: boolean } {
  return el.shadowRoot!.querySelector("ui-toggle") as HTMLElement & { checked: boolean };
}

function saveButton(el: SettingsDefaults): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "save defaults",
  );
  if (!found) throw new Error("save defaults button not found");
  return found;
}

async function choose(el: SettingsDefaults, need: string, key: string): Promise<void> {
  pickerFor(el, need).dispatchEvent(
    new CustomEvent("change", { detail: { key }, bubbles: true, composed: true }),
  );
  await el.updateComplete;
}

async function setTrustProxy(el: SettingsDefaults, value: boolean): Promise<void> {
  toggle(el).dispatchEvent(
    new CustomEvent("change", { detail: value, bubbles: true, composed: true }),
  );
  await el.updateComplete;
}

async function mount(config: Record<string, unknown>): Promise<SettingsDefaults> {
  profileMock.loadProfile.mockResolvedValue(profile(config));
  const el = document.createElement("settings-defaults") as SettingsDefaults;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (pickerFor(el, "party").items.length <= 1) throw new Error("not loaded");
  });
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  connectionList.items = [
    { id: 1, name: "Chat model", type: "chat", config: { model: "chat-1" } },
    { id: 2, name: "Image model", type: "image", config: { model: "image-1" } },
    { id: 3, name: "Describe model", type: "image_textgen", config: { model: "describe-1" } },
    {
      id: 4,
      name: "Multimodal model",
      type: "multimodal",
      config: { model: "multi-1", multimodal: { image: true } },
    },
  ];
  profileMock.loadProfile.mockReset();
  profileMock.saveUserConfig.mockReset();
  profileMock.saveUserConfig.mockResolvedValue({});
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("settings defaults", () => {
  it("renders the stored profile defaults and proxy policy", async () => {
    const el = await mount({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
      universe_generation: { party: { connection_id: 2 } },
      image: { image_connection: 2, image_text_connection: 3, trust_proxy: true },
    });
    expect(pickerFor(el, "chat").value).toBe("1");
    expect(pickerFor(el, "party").value).toBe("1");
    expect(pickerFor(el, "universe").value).toBe("2");
    expect(pickerFor(el, "image").value).toBe("2");
    expect(pickerFor(el, "image_text").value).toBe("3");
    expect(toggle(el).checked).toBe(true);
  });

  it("filters every picker by its connection capability", async () => {
    const el = await mount({});
    expect(pickerKeys(el, "chat")).toEqual(["0", "1", "4"]);
    expect(pickerKeys(el, "party")).toEqual(["0", "1", "4"]);
    expect(pickerKeys(el, "universe")).toEqual(["0", "1", "4"]);
    expect(pickerKeys(el, "image")).toEqual(["0", "2", "4"]);
    expect(pickerKeys(el, "image_text")).toEqual(["0", "1", "3", "4"]);
  });

  it("saves all five defaults and the proxy policy as leaf writes", async () => {
    const el = await mount({});
    await choose(el, "chat", "1");
    await choose(el, "party", "1");
    await choose(el, "universe", "1");
    await choose(el, "image", "2");
    await choose(el, "image_text", "3");
    await setTrustProxy(el, true);

    saveButton(el).click();
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));
    const [config, clear] = profileMock.saveUserConfig.mock.calls[0] as [
      Record<string, unknown>,
      string[],
    ];
    expect(config).toEqual({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
      universe_generation: { party: { connection_id: 1 } },
      image: {
        image_connection: 2,
        image_text_connection: 3,
        trust_proxy: true,
      },
    });
    expect(clear).toEqual([]);
  });

  it("clears only the paths of unset roles", async () => {
    const el = await mount({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
      universe_generation: { party: { connection_id: 4 } },
      image: { image_connection: 2, image_text_connection: 3 },
    });
    await choose(el, "chat", "0");
    await choose(el, "party", "0");
    await choose(el, "image", "0");

    saveButton(el).click();
    await vi.waitFor(() => expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1));
    const [config, clear] = profileMock.saveUserConfig.mock.calls[0] as [
      Record<string, unknown>,
      string[],
    ];
    expect(config).toEqual({});
    expect(clear).toEqual([
      "connections.chat_connection",
      "connections.party_response_connection",
      "connections.party_generation_connection",
      "image.image_connection",
    ]);
  });

  it("restores the previous defaults and reports a failed save", async () => {
    const el = await mount({
      connections: {
        chat_connection: 1,
        party_response_connection: 1,
        party_generation_connection: 1,
      },
      image: { image_connection: 2 },
    });
    profileMock.saveUserConfig.mockRejectedValue(new Error("save denied"));
    await choose(el, "chat", "4");
    await choose(el, "party", "4");
    await setTrustProxy(el, true);

    saveButton(el).click();
    await vi.waitFor(() => {
      if (!(el.shadowRoot!.textContent ?? "").includes("save denied")) {
        throw new Error("error not shown");
      }
    });
    await el.updateComplete;
    expect(pickerFor(el, "chat").value).toBe("1");
    expect(pickerFor(el, "party").value).toBe("1");
    expect(pickerFor(el, "image").value).toBe("2");
    expect(toggle(el).checked).toBe(false);
  });
});
