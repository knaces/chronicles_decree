// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  defaults: { catalog: vi.fn(), import: vi.fn() },
}));

vi.mock("../../api/client", () => ({ api: apiMock }));

import "./defaults-picker";
import type { DefaultsPicker } from "./defaults-picker";

function catalog(imported: boolean) {
  return {
    universes: [
      { name: "7L7_LIES", display_name: "LIES", imported, starter: true },
      { name: "7L7_CYOA", display_name: "CYOA", imported: false, starter: false },
    ],
    characters: [{ key: "Hero", name: "Hero", imported: false, starter: false }],
  };
}

async function mount(mode: "starter" | "reload"): Promise<DefaultsPicker> {
  const el = document.createElement("defaults-picker") as DefaultsPicker;
  document.body.appendChild(el);
  el.show(mode);
  await vi.waitFor(() => {
    if (!el.shadowRoot?.textContent?.includes("selected")) throw new Error("not loaded");
  });
  return el;
}

beforeEach(() => {
  apiMock.defaults.catalog.mockReset();
  apiMock.defaults.import.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("defaults picker", () => {
  it("preselects only the shipped starter set on first load", async () => {
    apiMock.defaults.catalog.mockResolvedValue(catalog(false));
    const el = await mount("starter");
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("1 selected");
    expect(text).toContain("0 selected");
    expect(text).not.toContain("Everything is selected");
  });

  it("preselects only missing entries on reload", async () => {
    apiMock.defaults.catalog.mockResolvedValue(catalog(true));
    const el = await mount("reload");
    const text = el.shadowRoot!.textContent ?? "";
    // LIES is imported (skipped); CYOA and the Hero character are missing.
    expect((text.match(/1 selected/g) ?? []).length).toBe(2);
  });
});
