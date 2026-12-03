// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  profile: {
    seeds: vi.fn(),
    reimportSeeds: vi.fn(),
  },
}));

const profileMock = vi.hoisted(() => ({
  loadProfile: vi.fn(),
  saveUserConfig: vi.fn(),
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/profile", () => ({
  ...profileMock,
  configObject: (profile: { config: Record<string, unknown> }, key: string) => {
    const value = profile.config[key];
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  },
}));
vi.mock("../../state/connections", () => ({
  connections: { load: async () => [] },
  connectionsFor: () => [],
  connectionOptions: () => [],
}));

import "./settings-images";
import type { SettingsImages } from "./settings-images";
import { PROFILE_IMAGE_KEYS } from "./override-domains";
import type { SeedStatus } from "../../api/types";

function imageProfile(image: Record<string, unknown>) {
  return { name: "User", note: "", config: { image } };
}

async function mount(image: Record<string, unknown>, seeds: SeedStatus[] = []): Promise<SettingsImages> {
  profileMock.loadProfile.mockResolvedValue(imageProfile(image));
  apiMock.profile.seeds.mockResolvedValue({ seeds, update: { catalog_version: "v1", outdated: [], prompt: false } });
  const el = document.createElement("settings-images") as SettingsImages;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    const fields = (el as unknown as { _f: Record<string, unknown> })._f;
    if (Object.keys(fields).length === 0) throw new Error("not loaded");
  });
  await el.updateComplete;
  return el;
}

function field(el: SettingsImages, name: string): HTMLLabelElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLLabelElement>("label.field")].find(
    (label) => label.querySelector(".name")?.textContent?.trim().startsWith(name),
  );
  if (!found) throw new Error(`field ${name} not found`);
  return found;
}

function networkToggle(el: SettingsImages): HTMLElement & { checked: boolean } {
  return field(el, "trust HTTP proxy").querySelector("ui-toggle") as HTMLElement & {
    checked: boolean;
  };
}

beforeEach(() => {
  apiMock.profile.seeds.mockReset();
  apiMock.profile.reimportSeeds.mockReset();
  profileMock.loadProfile.mockReset();
  profileMock.saveUserConfig.mockReset();
  profileMock.saveUserConfig.mockResolvedValue({});
});

describe("settings images", () => {
  it("renders the stored seeded value without an effective fallback", async () => {
    const el = await mount({ image_steps: 28, image_width: 1024 });
    expect((field(el, "steps").querySelector("input") as HTMLInputElement).value).toBe("28");
    expect((field(el, "width").querySelector("input") as HTMLInputElement).value).toBe("1024");
    // The field is seeded but unedited; no override badge or reset.
    expect(field(el, "steps").querySelector(".badge")?.textContent?.trim()).toBe("inherited");
    expect(field(el, "steps").querySelector("button.reset")).toBeNull();
    // An unresolved stored leaf stays empty rather than inventing a default.
    expect((field(el, "height").querySelector("input") as HTMLInputElement).value).toBe("");
  });

  it("marks an edited leaf and resets it through the image seed unit", async () => {
    const edited: SeedStatus = {
      id: "image",
      status: "edited",
      source: "configs/profile.json#profile.image",
      source_version: "v1",
      outdated: false,
      edited_fields: ["image_steps"],
      diff: [{ field: "image_steps", shipped: 28, current: 40 }],
    };
    apiMock.profile.reimportSeeds.mockResolvedValue({
      report: { updated: ["image"], unchanged: [], skipped: [] },
      seeds: [{ ...edited, status: "seeded", edited_fields: [], diff: undefined }],
      update: { catalog_version: "v1", outdated: [], prompt: false },
    });
    const el = await mount({ image_steps: 40 }, [edited]);
    const steps = field(el, "steps");
    expect(steps.querySelector(".badge")?.textContent?.trim()).toBe("override");
    const reset = steps.querySelector("button.reset") as HTMLButtonElement;
    expect(reset).toBeTruthy();

    reset.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(apiMock.profile.reimportSeeds).toHaveBeenCalledWith(
      ["image"],
      "accept",
      { image: ["image_steps"] },
    );
    expect((field(el, "steps").querySelector("input") as HTMLInputElement).value).toBe("28");
    expect(field(el, "steps").querySelector(".badge")?.textContent?.trim()).toBe("inherited");
  });

  it("keeps the network toggle and leaves connection defaults to Generation -> Defaults", async () => {
    const el = await mount({ image_steps: 28, trust_proxy: true });
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Settings → Generation → Defaults");
    expect(text).toContain("trust HTTP proxy for result URLs");
    expect(networkToggle(el).checked).toBe(true);
    expect(el.shadowRoot!.querySelectorAll("ui-picker")).toHaveLength(0);
    expect(text).not.toContain("image connection");
    expect(text).not.toContain("image text connection");
    for (const key of ["image_connection", "image_text_connection"] as const) {
      expect(PROFILE_IMAGE_KEYS).not.toContain(key);
    }
    expect(PROFILE_IMAGE_KEYS).toContain("trust_proxy");
    expect(PROFILE_IMAGE_KEYS).toContain("image_steps");
  });

  it("saves the result-URL proxy toggle with the image defaults", async () => {
    const el = await mount({ image_steps: 28, trust_proxy: true });
    networkToggle(el).dispatchEvent(
      new CustomEvent("change", { detail: false, bubbles: true, composed: true }),
    );
    await el.updateComplete;
    const save = [...el.shadowRoot!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "save image defaults",
    ) as HTMLButtonElement;
    save.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1);
    const patch = profileMock.saveUserConfig.mock.calls[0][0] as {
      image: Record<string, unknown>;
    };
    expect(patch.image.trust_proxy).toBe(false);
    expect(patch.image.image_steps).toBe(28);
  });

  it("saves only resolved fields", async () => {
    const el = await mount({
      image_steps: 40,
      image_prompt: "{{prompt}}",
      image_connection: 3,
      image_text_connection: 4,
      trust_proxy: true,
    });
    const save = [...el.shadowRoot!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "save image defaults",
    ) as HTMLButtonElement;
    save.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(profileMock.saveUserConfig).toHaveBeenCalledTimes(1);
    const patch = profileMock.saveUserConfig.mock.calls[0][0] as {
      image: Record<string, unknown>;
    };
    expect(patch.image.image_steps).toBe(40);
    expect(patch.image.image_prompt).toBe("{{prompt}}");
    expect(patch.image.trust_proxy).toBe(true);
    // Missing leaves are not materialized from the effective layer.
    expect(patch.image.image_width).toBeUndefined();
    expect(patch.image.image_textgen_pre).toBeUndefined();
    // The connection leaves belong to Generation -> Defaults.
    expect(patch.image.image_connection).toBeUndefined();
    expect(patch.image.image_text_connection).toBeUndefined();
  });
});
