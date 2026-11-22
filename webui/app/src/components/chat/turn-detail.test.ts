// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "../../api/types";

const turn: ChatTurn = {
  id: 2,
  ts: 0,
  role: "assistant",
  member: null,
  text: "Hello",
  compressed: false,
  position: 2000,
  meta: {
    prompt: {
      prompt_tokens: 1234,
      completion_tokens: 7,
      total_tokens: 1241,
      cache_read_tokens: 900,
      cache_creation_tokens: 100,
      time_to_generate_ms: 2500,
      first_token_ms: 400,
      generated_at: 1700000000000,
      finished_at: 1700000002500,
      stale: true,
      model: "mock-model",
      connection_id: 4,
      source: "usage",
    },
  },
};

vi.mock("../../api/client", () => ({
  api: { chats: { turn: vi.fn(async () => turn) } },
}));

import "./turn-detail";
import type { TurnDetail } from "./turn-detail";

beforeEach(() => {
  window.history.replaceState({}, "", "/default/?window=turn-detail&chat=1&turn=2");
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("turn detail prompt tab", () => {
  it("renders stored prompt metadata and the stale state", async () => {
    const el = document.createElement("turn-detail") as TurnDetail;
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;

    (el as unknown as { _tab: string })._tab = "prompt";
    await el.updateComplete;
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("prompt tokens");
    expect(text).toContain("1,234");
    expect(text).toContain("2.50 s");
    expect(text).toContain("read 900 · created 100");
    expect(text).toContain("stale after edit");
    expect(text).toContain("provider usage");
    expect(text).toContain("mock-model");
  });
});
