// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptbookEntry } from "../../api/types";

const apiMock = vi.hoisted(() => ({
  user: { get: vi.fn() },
  promptbook: { list: vi.fn(), reset: vi.fn() },
}));
const toastMock = vi.hoisted(() => vi.fn());
const confirmMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: confirmMock }));

import "./promptbook-library";
import type { PromptbookLibrary } from "./promptbook-library";

function entry(overrides: Partial<PromptbookEntry> = {}): PromptbookEntry {
  return {
    name: "7L7_User agency",
    note: "shipped note",
    text: "shipped text",
    placement: "post",
    scope: ["user"],
    created_by: "System",
    version: "1.0.0",
    shipped: true,
    edited: false,
    ...overrides,
  };
}

async function mount(): Promise<PromptbookLibrary> {
  const el = document.createElement("promptbook-library") as PromptbookLibrary;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    const picker = el.shadowRoot!.querySelector("pick-panel") as HTMLElement & {
      items?: unknown[];
    };
    if (!picker?.items?.length) throw new Error("promptbook not loaded");
  });
  await el.updateComplete;
  return el;
}

async function select(el: PromptbookLibrary, name: string): Promise<void> {
  el.shadowRoot!.querySelector("pick-panel")!.dispatchEvent(
    new CustomEvent("select", { detail: name, bubbles: true, composed: true }),
  );
  await el.updateComplete;
}

function button(el: PromptbookLibrary, label: string): HTMLButtonElement | undefined {
  return [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label,
  );
}

beforeEach(() => {
  apiMock.user.get.mockResolvedValue({ name: "Knace", note: "", config: { promptbook: [] } });
  apiMock.promptbook.list.mockResolvedValue({ entries: [entry()] });
  apiMock.promptbook.reset.mockReset();
  toastMock.mockReset();
  confirmMock.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("promptbook library shipped presets", () => {
  it("badges a shipped entry and resets an edited preset in place", async () => {
    const edited = entry({ text: "local edit", edited: true });
    apiMock.promptbook.list.mockResolvedValue({ entries: [edited] });
    apiMock.promptbook.reset.mockImplementation(async () => {
      const reset = entry();
      apiMock.promptbook.list.mockResolvedValue({ entries: [reset] });
      return reset;
    });

    const el = await mount();
    await select(el, edited.name);
    expect(el.shadowRoot!.querySelector("h3")?.textContent).toContain("shipped");
    expect(el.shadowRoot!.querySelector("h3")?.textContent).toContain("edited");

    const reset = button(el, "reset to shipped");
    expect(reset).toBeTruthy();
    reset!.click();
    await vi.waitFor(() => expect(apiMock.promptbook.reset).toHaveBeenCalledWith(edited.name));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledWith("reset User agency to shipped", "success");
    await vi.waitFor(() => expect(button(el, "reset to shipped")).toBeUndefined());
    expect(el.shadowRoot!.querySelector("h3")?.textContent).toContain("shipped");
    expect(el.shadowRoot!.querySelector("h3")?.textContent).not.toContain("edited");
  });

  it("does not badge or reset an entry with no shipped mapping", async () => {
    const custom = entry({ name: "7L7_Custom", shipped: false, edited: false, text: "mine" });
    apiMock.promptbook.list.mockResolvedValue({ entries: [custom] });

    const el = await mount();
    await select(el, custom.name);
    const heading = el.shadowRoot!.querySelector("h3")?.textContent ?? "";
    expect(heading).toContain("Custom");
    expect(heading).not.toContain("shipped");
    expect(heading).not.toContain("edited");
    expect(button(el, "reset to shipped")).toBeUndefined();
  });

  it("offers no reset for a shipped preset that still matches the shipment", async () => {
    const el = await mount();
    await select(el, "7L7_User agency");
    expect(el.shadowRoot!.querySelector("h3")?.textContent).toContain("shipped");
    expect(button(el, "reset to shipped")).toBeUndefined();
  });
});
