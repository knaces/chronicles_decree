// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { chatSync } from "../../state/chat-sync";
import type { ChatSyncSnapshot } from "../../api/types";
import "./current-turn-panel";
import type { CurrentTurnPanel } from "./current-turn-panel";
import type { CurrentTurnSlot } from "./current-turn-slot";

function snapshot(): ChatSyncSnapshot {
  return {
    epoch: 3,
    seq: 2,
    history: [
      { id: 1, ts: 0, role: "user", member: 0, text: "hello", position: 1000, compressed: false },
    ],
    current_turn: {
      anchor_id: 1,
      position: 1000,
      slots: [
        {
          key: "user",
          member: 0,
          target_id: 0,
          candidates: [{ id: "user:0", text: "hello" }],
          index: 0,
          committed: 1,
          position: 1000,
          pending: false,
        },
        {
          key: "main",
          tmp_id: "TMP_1",
          member: 0,
          target_id: 1,
          candidates: [{ id: "main:0", text: "Hel" }],
          index: 0,
          committed: 0,
          position: 2000,
          pending: true,
        },
      ],
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  chatSync.reset();
  document.body.innerHTML = "";
});

describe("current turn panel", () => {
  it("renders the ordered slots and keeps the current anchor out of history", async () => {
    chatSync.applySnapshot(5, snapshot());
    const el = document.createElement("current-turn-panel") as CurrentTurnPanel;
    document.body.appendChild(el);
    await el.updateComplete;

    const slots = [...el.shadowRoot!.querySelectorAll("current-turn-slot")] as CurrentTurnSlot[];
    expect(slots.map((slot) => slot.slotKey)).toEqual(["user", "main"]);
    expect(el.hasAttribute("hidden")).toBe(false);
    expect(chatSync.historyForDisplay()).toEqual([]);
  });

  it("re-renders only the slot whose text changed", async () => {
    chatSync.applySnapshot(5, snapshot());
    const el = document.createElement("current-turn-panel") as CurrentTurnPanel;
    document.body.appendChild(el);
    await el.updateComplete;

    const slots = [...el.shadowRoot!.querySelectorAll("current-turn-slot")] as CurrentTurnSlot[];
    const user = slots.find((slot) => slot.slotKey === "user")!;
    const main = slots.find((slot) => slot.slotKey === "main")!;
    await user.updateComplete;
    await main.updateComplete;
    const userText = (user.shadowRoot!.querySelector("rich-text") as HTMLElement & { text: string }).text;
    expect(userText).toBe("hello");

    chatSync.applyEvent({
      seq: 3,
      name: "stream_delta",
      data: { slot: "main", text: "lo", stream_seq: 1, candidate_id: "main:0" },
    });
    chatSync.flush();
    await settle();
    await main.updateComplete;

    const mainText = (main.shadowRoot!.querySelector("rich-text") as HTMLElement & { text: string }).text;
    expect(mainText).toBe("Hello");
    const userAfter = (user.shadowRoot!.querySelector("rich-text") as HTMLElement & { text: string }).text;
    expect(userAfter).toBe(userText);
  });

  it("hides when the frontier closes", async () => {
    chatSync.applySnapshot(5, snapshot());
    const el = document.createElement("current-turn-panel") as CurrentTurnPanel;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.hasAttribute("hidden")).toBe(false);

    chatSync.applyEvent({ seq: 3, name: "current_turn_closed", data: {} });
    chatSync.flush();
    await settle();
    expect(el.hasAttribute("hidden")).toBe(true);
    expect(chatSync.historyForDisplay().map((turn) => turn.id)).toEqual([1]);
  });

  it("preserves slot DOM when another slot is reserved", async () => {
    chatSync.applySnapshot(5, snapshot());
    const el = document.createElement("current-turn-panel") as CurrentTurnPanel;
    document.body.appendChild(el);
    await el.updateComplete;

    const before = [...el.shadowRoot!.querySelectorAll("current-turn-slot")];
    chatSync.applyEvent({
      seq: 3,
      name: "slot_start",
      data: { slot: "party:2", tmp_id: "TMP_2", member: 2, target_id: 1, position: 3000 },
    });
    chatSync.flush();
    await settle();
    await el.updateComplete;
    const after = [...el.shadowRoot!.querySelectorAll("current-turn-slot")];
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it("renders a committed greeting-only turn", async () => {
    chatSync.applySnapshot(5, {
      epoch: 3,
      seq: 1,
      history: [
        { id: 1, ts: 0, role: "assistant", member: null, text: "opening", position: 1000, compressed: false },
      ],
      current_turn: {
        anchor_id: 1,
        position: 1000,
        locked: true,
        slots: [
          {
            key: "greeting",
            member: 0,
            target_id: 0,
            candidates: [{ id: "db:1", text: "opening" }],
            index: 0,
            committed: 1,
            position: 1000,
            pending: false,
            locked: true,
          },
        ],
      },
    });
    const el = document.createElement("current-turn-panel") as CurrentTurnPanel;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.hasAttribute("hidden")).toBe(false);
    const slot = el.shadowRoot!.querySelector("current-turn-slot") as CurrentTurnSlot;
    await slot.updateComplete;
    expect(slot.shadowRoot?.textContent).toContain("Greeting");
    expect(slot.shadowRoot?.textContent).toContain("#1");
  });
});
