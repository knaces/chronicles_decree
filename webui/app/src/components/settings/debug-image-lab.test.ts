// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  chats: { startImage: vi.fn() },
}));
const storeMock = vi.hoisted(() => ({
  activeChatId: 4,
  chatInfo: { image: { image_connection: 9 } },
  refreshImages: vi.fn(async () => {}),
}));
const toastMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));

import "./debug-image-lab";
import type { DebugImageLab } from "./debug-image-lab";

const response = {
  image: { id: 7, status: "queued" },
  job: { id: "job-1", state: "queued" },
};

beforeEach(() => {
  document.body.innerHTML = "";
  apiMock.chats.startImage.mockResolvedValue(response);
  storeMock.activeChatId = 4;
  storeMock.chatInfo = { image: { image_connection: 9 } };
  storeMock.refreshImages.mockClear();
  toastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

async function mount(): Promise<DebugImageLab> {
  const el = document.createElement("debug-image-lab") as unknown as DebugImageLab;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

describe("debug image lab", () => {
  it("queues a raw prompt without scene context", async () => {
    const el = await mount();
    const mode = el.shadowRoot!.querySelector("select") as HTMLSelectElement;
    mode.value = "raw";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    const prompt = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    prompt.value = "a red fox";
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
    const button = [...el.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "queue image",
    );
    button!.click();
    await vi.waitFor(() => expect(apiMock.chats.startImage).toHaveBeenCalled());
    expect(apiMock.chats.startImage).toHaveBeenCalledWith(4, {
      mode: "raw",
      prompt: "a red fox",
    });
    expect(storeMock.refreshImages).toHaveBeenCalled();
    await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("job-1"));
  });

  it("queues a scene request with focus text", async () => {
    const el = await mount();
    const textareas = el.shadowRoot!.querySelectorAll("textarea");
    const focusText = textareas[0] as HTMLTextAreaElement;
    focusText.value = "the harbour at dusk";
    focusText.dispatchEvent(new Event("input", { bubbles: true }));
    const button = [...el.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "queue image",
    );
    button!.click();
    await vi.waitFor(() => expect(apiMock.chats.startImage).toHaveBeenCalled());
    expect(apiMock.chats.startImage).toHaveBeenCalledWith(4, {
      focus: "freefocus",
      focus_text: "the harbour at dusk",
    });
  });
});
