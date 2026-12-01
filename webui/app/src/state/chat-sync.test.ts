import { describe, expect, it } from "vitest";
import {
  ChatSyncStore,
  StreamGapError,
  StreamMismatchError,
  SyncGapError,
} from "./chat-sync";
import type { ChatSyncEvent, ChatSyncSnapshot, ChatTurn } from "../api/types";

function turn(id: number, position: number, text = `turn ${id}`, role: ChatTurn["role"] = "assistant"): ChatTurn {
  return { id, ts: 0, role, member: role === "user" ? 0 : null, text, position, compressed: false };
}

function snapshot(): ChatSyncSnapshot {
  return {
    epoch: 7,
    seq: 4,
    history: [
      turn(1, 1000, "hello", "user"),
      turn(2, 2000, "Hi there"),
    ],
    current_turn: {
      anchor_id: 1,
      parent_id: 0,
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
          candidates: [{ id: "main:0", text: "Hi th" }],
          index: 0,
          committed: 0,
          position: 2000,
          pending: true,
        },
      ],
    },
  };
}

function harness() {
  const frames: Array<() => void> = [];
  const sync = new ChatSyncStore({ scheduleFlush: (flush) => frames.push(flush) });
  const changes: string[] = [];
  sync.subscribe((change) => {
    changes.push(
      `${change.history ? "h" : ""}${change.layout ? "l" : ""}[${[...change.slots].join(",")}]`,
    );
  });
  const flush = () => {
    const run = frames.splice(0);
    for (const frame of run) frame();
  };
  return { sync, frames, flush, changes };
}

describe("chat sync store", () => {
  it("applies a snapshot and filters committed current rows from history", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());

    expect(sync.active).toBe(true);
    expect(sync.epoch).toBe(7);
    expect(sync.seq).toBe(4);
    expect(sync.hasCurrentTurn()).toBe(true);
    expect(sync.slotKeys()).toEqual(["user", "main"]);
    expect(sync.history()).toHaveLength(2);
    expect(sync.historyForDisplay().map((row) => row.id)).toEqual([2]);
    expect(sync.committedIds()).toEqual(new Set([1]));
  });

  it("ignores duplicate chat seq values and throws on a gap", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());

    sync.applyEvent({ seq: 4, name: "stream_delta", data: { slot: "main", text: "dup", stream_seq: 2 } });
    expect(sync.slot("main")?.candidates[0].text).toBe("Hi th");

    expect(() =>
      sync.applyEvent({ seq: 6, name: "stream_delta", data: { slot: "main", text: "gap" } }),
    ).toThrow(SyncGapError);
  });

  it("coalesces delta notifications and retracts the exact tail", () => {
    const { sync, flush, changes } = harness();
    sync.applySnapshot(9, snapshot());
    changes.length = 0;

    sync.applyEvent({
      seq: 5,
      name: "stream_delta",
      data: { slot: "main", text: "ere", stream_seq: 2, candidate_id: "main:0" },
    });
    sync.applyEvent({
      seq: 6,
      name: "stream_delta",
      data: { slot: "main", text: " <sta", stream_seq: 3, candidate_id: "main:0" },
    });
    // No listener ran until the scheduled frame.
    expect(changes).toEqual([]);
    expect(sync.slot("main")?.candidates[0].text).toBe("Hi there <sta");

    flush();
    expect(changes).toEqual(["[main]"]);

    sync.applyEvent({
      seq: 7,
      name: "stream_retract",
      data: { slot: "main", chars: 4, text: "<sta", stream_seq: 4, candidate_id: "main:0" },
    });
    flush();
    expect(sync.slot("main")?.candidates[0].text).toBe("Hi there ");
  });

  it("rejects a retraction that does not match the held tail", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());

    expect(() =>
      sync.applyEvent({
        seq: 5,
        name: "stream_retract",
        data: { slot: "main", chars: 3, text: "nope", stream_seq: 2 },
      }),
    ).toThrow(StreamMismatchError);
  });

  it("rejects a per-candidate stream gap", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    sync.applyEvent({
      seq: 5,
      name: "stream_delta",
      data: { slot: "main", text: "x", stream_seq: 2, candidate_id: "main:0" },
    });

    expect(() =>
      sync.applyEvent({
        seq: 6,
        name: "stream_delta",
        data: { slot: "main", text: "y", stream_seq: 4, candidate_id: "main:0" },
      }),
    ).toThrow(StreamGapError);
  });

  it("maps a pending TMP slot to a committed row and keeps history order", () => {
    const { sync, flush } = harness();
    sync.applySnapshot(9, snapshot());

    sync.applyEvent({
      seq: 5,
      name: "slot_start",
      data: { slot: "party:2", tmp_id: "TMP_2", member: 2, target_id: 2, position: 3000 },
    });
    sync.applyEvent({
      seq: 6,
      name: "stream_delta",
      data: {
        slot: "party:2",
        member: 2,
        text: "Mira",
        stream_seq: 1,
        candidate_id: "party:2:0",
      },
    });
    sync.applyEvent({
      seq: 7,
      name: "turn_committed",
      data: {
        slot: "party:2",
        tmp_id: "TMP_2",
        turn_id: "3",
        committed_id: 3,
        position: 3000,
        text: "Mira",
      },
    });
    flush();

    expect(sync.slot("party:2")?.committed).toBe(3);
    // Row 3 is committed to history but still belongs to the current panel.
    expect(sync.history().map((row) => row.id)).toEqual([1, 2, 3]);
    expect(sync.historyForDisplay().map((row) => row.id)).toEqual([2]);
    expect(sync.committedIds()).toEqual(new Set([1, 3]));
  });

  it("closes the frontier so its committed rows render in history", () => {
    const { sync, flush } = harness();
    sync.applySnapshot(9, snapshot());
    sync.applyEvent({
      seq: 5,
      name: "current_turn_closed",
      data: { slots: snapshot().current_turn.slots },
    });
    flush();

    expect(sync.hasCurrentTurn()).toBe(false);
    expect(sync.historyForDisplay().map((row) => row.id)).toEqual([1, 2]);
  });

  it("accepts a snapshot event and discards the previous epoch", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    sync.applyEvent({
      seq: 0,
      name: "sync_snapshot",
      data: {
        epoch: 8,
        seq: 1,
        history: [turn(4, 1000, "new chat", "user")],
        current_turn: {
          anchor_id: 4,
          position: 1000,
          slots: [
            {
              key: "user",
              member: 0,
              target_id: 0,
              candidates: [{ id: "user:0", text: "new chat" }],
              index: 0,
              committed: 4,
              position: 1000,
              pending: false,
            },
          ],
        },
      } as ChatSyncEvent["data"],
    });

    expect(sync.epoch).toBe(8);
    expect(sync.seq).toBe(1);
    expect(sync.historyForDisplay()).toEqual([]);
    expect(sync.slot("main")).toBeUndefined();
  });

  it("resets the view when the client stops", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    sync.reset();
    expect(sync.active).toBe(false);
    expect(sync.hasCurrentTurn()).toBe(false);
    expect(sync.historyForDisplay()).toEqual([]);
  });

  it("patches and deletes committed history rows", () => {
    const { sync, flush } = harness();
    sync.applySnapshot(9, snapshot());
    changesAfter(sync, flush, () => {
      sync.applyEvent({
        seq: 5,
        name: "history_patch",
        data: { turn: turn(2, 2500, "patched") },
      });
    });
    expect(sync.history().map((row) => row.id)).toEqual([1, 2]);
    expect(sync.historyTurn(2)?.text).toBe("patched");
    expect(sync.historyForDisplay().map((row) => row.text)).toEqual(["patched"]);

    changesAfter(sync, flush, () => {
      sync.applyEvent({ seq: 6, name: "history_delete", data: { ids: [2] } });
    });
    expect(sync.history().map((row) => row.id)).toEqual([1]);
    expect(sync.historyTurn(2)).toBeUndefined();
  });

  it("updates an existing candidate instead of appending a duplicate", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    sync.applyEvent({
      seq: 5,
      name: "slot_candidate_add",
      data: { slot: "main", candidate_id: "main:0", text: "edited" },
    });
    expect(sync.slot("main")?.candidates).toHaveLength(1);
    expect(sync.slot("main")?.candidates[0].text).toBe("edited");
  });

  it("re-renders only the slot that received a delta", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    const hits: string[] = [];
    sync.subscribeSlot("user", () => hits.push("user"));
    sync.subscribeSlot("main", () => hits.push("main"));
    sync.applyEvent({
      seq: 5,
      name: "stream_delta",
      data: { slot: "main", text: "!", stream_seq: 1, candidate_id: "main:0" },
    });
    sync.flush();
    expect(hits).toEqual(["main"]);
  });

  it("never puts streamed preplan text into the history view", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    sync.applyEvent({
      seq: 5,
      name: "stream_delta",
      data: { slot: "main", text: "<preplan>hidden", stream_seq: 1, candidate_id: "main:0" },
    });
    const historyText = sync.historyForDisplay().map((row) => row.text).join("\n");
    expect(historyText).not.toContain("<pre");
  });

  it("keeps a mid-stream snapshot after reload", () => {
    const { sync } = harness();
    sync.applySnapshot(9, snapshot());
    sync.applyEvent({
      seq: 5,
      name: "stream_delta",
      data: { slot: "main", text: "ere", stream_seq: 1, candidate_id: "main:0" },
    });
    const partial = sync.slot("main")?.candidates[0].text;
    sync.reset();
    const reloaded = snapshot();
    reloaded.current_turn.slots[1].candidates[0].text = partial ?? "";
    reloaded.current_turn.slots[1].pending = true;
    sync.applySnapshot(9, reloaded);
    expect(sync.slot("main")?.candidates[0].text).toBe(partial);
    expect(sync.slot("main")?.pending).toBe(true);
  });

  it("switches chats and returns to the same snapshot", () => {
    const { sync } = harness();
    sync.applySnapshot(11, snapshot());
    sync.begin(12);
    sync.applySnapshot(12, {
      ...snapshot(),
      epoch: 8,
      history: [turn(21, 1000, "other", "user")],
      current_turn: {
        anchor_id: 21,
        slots: [
          {
            key: "user", member: 0, target_id: 0,
            candidates: [{ id: "user:0", text: "other" }],
            index: 0, committed: 21, position: 1000, pending: false,
          },
        ],
      },
    });
    expect(sync.chatId).toBe(12);
    expect(sync.historyForDisplay().map((row) => row.id)).toEqual([]);
    sync.begin(11);
    sync.applySnapshot(11, snapshot());
    expect(sync.chatId).toBe(11);
    expect(sync.historyForDisplay().map((row) => row.id)).toEqual([2]);
  });

  it("keeps two windows identical from the same event stream", () => {
    const a = harness();
    const b = harness();
    a.sync.applySnapshot(11, snapshot());
    b.sync.applySnapshot(11, snapshot());
    const events: ChatSyncEvent[] = [
      { seq: 5, name: "stream_delta", data: { slot: "main", text: "lo", stream_seq: 1, candidate_id: "main:0" } },
      { seq: 6, name: "turn_committed", data: { slot: "main", committed_id: 2, turn_id: "2", position: 2000, text: "Hi therelo" } },
    ];
    for (const ev of events) {
      a.sync.applyEvent(ev);
      b.sync.applyEvent(ev);
    }
    a.flush();
    b.flush();
    expect(a.sync.slot("main")?.candidates[0].text).toBe(b.sync.slot("main")?.candidates[0].text);
    expect(a.sync.committedIds()).toEqual(b.sync.committedIds());
  });

  it("shows a committed greeting-only turn", () => {
    const { sync } = harness();
    sync.applySnapshot(5, {
      epoch: 3,
      seq: 1,
      history: [turn(1, 1000, "opening", "assistant")],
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
    expect(sync.hasCurrentTurn()).toBe(true);
    expect(sync.currentLocked).toBe(true);
    expect(sync.slot("greeting")?.committed).toBe(1);
    expect(sync.historyForDisplay()).toEqual([]);
  });
});

function changesAfter(sync: ChatSyncStore, flush: () => void, run: () => void): void {
  run();
  flush();
  expect(sync.historyRevision).toBeGreaterThan(0);
}
