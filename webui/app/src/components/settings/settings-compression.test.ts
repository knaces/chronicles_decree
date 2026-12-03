// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const configMock = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
}));

const storeMock = vi.hoisted(() => ({
  subscribe: vi.fn(() => () => undefined),
  setCompressorConfig: vi.fn(),
  compressorStatus: "off",
  compressorBacklog: 0,
  compressorProgress: 0,
  compressorProgressFile: "",
  compressorError: "",
  compressorFallback: null,
}));

vi.mock("../../state/config", () => ({
  loadCompressorConfig: configMock.load,
  saveCompressorConfig: configMock.save,
}));
vi.mock("../../state/store", () => ({ store: storeMock }));

import "./settings-compression";
import type { SettingsCompression } from "./settings-compression";
import { defaultCompressorConfig } from "../../state/compressor";

async function mount(patch: Record<string, unknown> = {}): Promise<SettingsCompression> {
  configMock.load.mockResolvedValue({ ...defaultCompressorConfig, ...patch });
  const el = document.createElement("settings-compression") as SettingsCompression;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (!(el as unknown as { _loaded: boolean })._loaded) throw new Error("not loaded");
  });
  await el.updateComplete;
  return el;
}

function selectByLabel(el: SettingsCompression, label: string): HTMLSelectElement {
  const found = [...el.shadowRoot!.querySelectorAll("label")].find((node) =>
    node.textContent?.trim().startsWith(label),
  );
  const select = found?.querySelector("select");
  if (!select) throw new Error(`select ${label} not found`);
  return select as HTMLSelectElement;
}

function inputByLabel(el: SettingsCompression, label: string): HTMLInputElement {
  const found = [...el.shadowRoot!.querySelectorAll("label")].find((node) =>
    node.textContent?.trim().startsWith(label),
  );
  const input = found?.querySelector("input");
  if (!input) throw new Error(`input ${label} not found`);
  return input as HTMLInputElement;
}

function saveButton(el: SettingsCompression): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "save compression",
  );
  if (!found) throw new Error("save button not found");
  return found as HTMLButtonElement;
}

beforeEach(() => {
  configMock.load.mockReset();
  configMock.save.mockReset();
  configMock.save.mockResolvedValue(undefined);
  storeMock.setCompressorConfig.mockReset();
  storeMock.subscribe.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("settings compression profile", () => {
  it("loads the stored profile and disables the custom rate", async () => {
    const el = await mount({ profile: "balanced", rate: 0.65 });
    expect((el as unknown as { _profile: string })._profile).toBe("balanced");
    const values = [...selectByLabel(el, "Profile").options].map((option) => option.value);
    expect(values).toEqual(["off", "light", "balanced", "strong", "custom"]);
    expect(inputByLabel(el, "Custom keep rate").disabled).toBe(true);
  });

  it("enables the custom rate only for the Custom profile", async () => {
    const el = await mount({ profile: "custom", rate: 0.55 });
    expect((el as unknown as { _profile: string })._profile).toBe("custom");
    const input = inputByLabel(el, "Custom keep rate");
    expect(input.disabled).toBe(false);
    expect(input.value).toBe("0.55");
  });

  it("saves the Custom profile with its rate", async () => {
    const el = await mount({ profile: "balanced", rate: 0.65 });
    const select = selectByLabel(el, "Profile");
    select.value = "custom";
    select.dispatchEvent(new Event("change"));
    const input = inputByLabel(el, "Custom keep rate");
    input.value = "0.45";
    input.dispatchEvent(new Event("change"));
    saveButton(el).click();
    await vi.waitFor(() => expect(configMock.save).toHaveBeenCalledTimes(1));
    const saved = configMock.save.mock.calls[0][0];
    expect(saved.profile).toBe("custom");
    expect(saved.rate).toBe(0.45);
  });

  it("saves a simple profile with its mapped rate", async () => {
    const el = await mount({ profile: "balanced", rate: 0.65 });
    const select = selectByLabel(el, "Profile");
    select.value = "light";
    select.dispatchEvent(new Event("change"));
    saveButton(el).click();
    await vi.waitFor(() => expect(configMock.save).toHaveBeenCalledTimes(1));
    const saved = configMock.save.mock.calls[0][0];
    expect(saved.profile).toBe("light");
    expect(saved.rate).toBe(0.8);
  });
});
