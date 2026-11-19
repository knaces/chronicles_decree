import { afterEach, describe, expect, it } from "vitest";
import { store } from "../state/store";
import type { Character, PartyMember } from "../api/types";

afterEach(() => {
  store.characters = [];
  store.partyRoster = [];
  store.resetPartyJobs();
  store.activePartyMember = 0;
});

describe("party store helpers", () => {
  it("resolves member names from roster + character library", () => {
    const chars: Character[] = [
      { id: 7, name: "Mira", description: {}, notes: {} },
      { id: 8, name: "Jax", description: {}, notes: {} },
    ];
    const roster: PartyMember[] = [
      { id: 0, persona: 8 },
      { id: 1, persona: 7 },
      { id: 2, persona: 8 },
    ];
    store.characters = chars;
    store.partyRoster = roster;

    // Row 0 is the user slot: the original user when unedited, the
    // chosen character when edited.
    expect(store.memberName(0)).toBe("Jax");
    expect(store.memberName(null)).toBe("Universe");
    expect(store.memberName(1)).toBe("Mira");
    expect(store.memberName(2)).toBe("Jax");
    expect(store.memberName(99)).toBe("member 99");

    store.partyRoster = roster.slice(1);
    expect(store.memberName(0)).toBe("You");
  });

  it("tracks live party jobs in insertion order and overwrites in place", () => {
    store.setPartyJob({ member: 2, name: "Jax", state: "generating", text: "a" });
    store.setPartyJob({ member: 1, name: "Mira", state: "generating", text: "b" });
    expect(store.partyOrder).toEqual([2, 1]);

    store.setPartyJob({ member: 2, name: "Jax", state: "done", text: "ab" });
    expect(store.partyOrder).toEqual([2, 1]);
    expect(store.partyJobs[2].state).toBe("done");
    expect(store.partyJobs[2].text).toBe("ab");

    store.resetPartyJobs();
    expect(store.partyOrder).toEqual([]);
    expect(store.partyJobs).toEqual({});
  });

  it("clears the active chat view after deletion", () => {
    store.activeChatId = 4;
    store.turns = [
      { id: 1, ts: 1, role: "user", member: 0, text: "x", compressed: false, position: 0 },
    ];
    store.setPartyJob({ member: 1, name: "Mira", state: "done", text: "hi" });
    store.clearChat();
    expect(store.activeChatId).toBeNull();
    expect(store.turns).toEqual([]);
    expect(store.drafts).toEqual({});
    expect(store.groups).toEqual([]);
    expect(store.partyOrder).toEqual([]);
  });
});
