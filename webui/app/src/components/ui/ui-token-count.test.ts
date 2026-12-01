// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  tokens: { count: vi.fn() },
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({ store: { chatInfo: null } }));

import "./ui-token-count";
import type { TokenCount } from "./ui-token-count";

async function mount(props: Partial<TokenCount>): Promise<TokenCount> {
  const el = document.createElement("token-count") as TokenCount;
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function label(el: TokenCount): string {
  return el.shadowRoot!.querySelector(".count")?.textContent?.trim() ?? "";
}

beforeEach(() => {
  apiMock.tokens.count.mockReset();
  apiMock.tokens.count.mockImplementation(async ({ texts }: { texts: string[] }) => ({
    counts: texts.map((text) => Math.max(1, text.length)),
    tokens: texts.reduce((sum, text) => sum + Math.max(1, text.length), 0),
    encoding: "cl100k_base",
  }));
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("token-count", () => {
  it("debounces one count and renders the total", async () => {
    vi.useFakeTimers();
    const el = await mount({ text: "abcd", label: "entry" });
    expect(label(el)).toBe("");
    await vi.advanceTimersByTimeAsync(400);
    await el.updateComplete;
    expect(label(el)).toBe("4 tok");
    expect(apiMock.tokens.count).toHaveBeenCalledTimes(1);
    expect(el.shadowRoot!.querySelector(".count")?.getAttribute("title")).toContain(
      "cl100k_base",
    );
  });

  it("sums several texts for a book or prompt estimate", async () => {
    vi.useFakeTimers();
    const el = await mount({ texts: ["abc", "de"], label: "book total" });
    await vi.advanceTimersByTimeAsync(400);
    await el.updateComplete;
    expect(label(el)).toBe("5 tok");
    expect(el.shadowRoot!.querySelector(".count")?.getAttribute("aria-label")).toBe(
      "book total: 5 cl100k_base tokens",
    );
  });

  it("skips the request for empty text", async () => {
    vi.useFakeTimers();
    const el = await mount({ text: "" });
    await vi.advanceTimersByTimeAsync(400);
    await el.updateComplete;
    expect(label(el)).toBe("0 tok");
    expect(apiMock.tokens.count).not.toHaveBeenCalled();
  });
});
