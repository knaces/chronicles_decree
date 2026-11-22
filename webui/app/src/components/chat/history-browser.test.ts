// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "../../api/types";

const turnsMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({
  api: { chats: { turns: turnsMock } },
}));

vi.mock("../../state/store", () => ({
  store: {
    activeChatId: 1,
    partyRoster: [{ id: 0, persona: 0 }],
    historyConfig: {
      main_turns: 200,
      older_turns: 40,
      main_images: 50,
      older_images: 50,
      default_filter: "assistant",
    },
    effectiveHistoryConfig: () => ({
      main_turns: 200,
      older_turns: 40,
      main_images: 50,
      older_images: 50,
      default_filter: "assistant",
    }),
    memberName: () => "You",
  },
  mergeTurns: (a: ChatTurn[], b: ChatTurn[]) => [...a, ...b],
}));

import "./history-browser";

function turn(id: number): ChatTurn {
  return {
    id,
    ts: 0,
    role: "assistant",
    member: 0,
    text: `reply ${id}`,
    position: id * 1000,
    compressed: false,
  };
}

async function mount() {
  const el = document.createElement("history-browser") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (!el.shadowRoot?.querySelector("virtual-scroller")) throw new Error("not loaded");
  });
  return el;
}

beforeEach(() => {
  turnsMock.mockReset();
  turnsMock.mockResolvedValue({ turns: [turn(1), turn(2)], has_more: false, next_before: 1000 });
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("history browser", () => {
  it("starts from the configured role filter and pulls its own window", async () => {
    const el = await mount();
    expect(turnsMock).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ role: "assistant", limit: 40 }),
    );
    expect(el.shadowRoot?.textContent).toContain("History browser");
  });

  it("pulls an older window when the scroller asks for one", async () => {
    turnsMock
      .mockResolvedValueOnce({ turns: [turn(3), turn(4)], has_more: true, next_before: 3000 })
      .mockResolvedValueOnce({ turns: [turn(1), turn(2)], has_more: false, next_before: 1000 });
    const el = await mount();
    const scroller = el.shadowRoot!.querySelector("virtual-scroller")!;
    scroller.dispatchEvent(new CustomEvent("lazy-load"));
    await vi.waitFor(() => {
      if (turnsMock.mock.calls.length < 2) throw new Error("older window not requested");
    });
    expect(turnsMock).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ before: 3000, role: "assistant" }),
    );
  });
});
