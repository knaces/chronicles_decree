// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftState } from "../../api/types";

const storeMock = vi.hoisted(() => ({
  drafts: {} as Record<string, DraftState>,
  groups: [] as any[],
  partyJobs: {},
  partyOrder: [] as number[],
  generation: { streaming: false, buffer: "", error: "" },
  activeChatId: 1 as number | null,
  swipeOriginals: {} as Record<string, any[]>,
  partySettings: null as any,
  subscribe: vi.fn(() => () => {}),
  memberName: vi.fn((id: number) => `Member ${id}`),
}));

vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/drafts", () => ({
  selectDraft: vi.fn(),
  editDraft: vi.fn(),
  commitGroup: vi.fn(),
}));
vi.mock("../../state/regenerate", () => ({ regenerateDraft: vi.fn() }));

import "./last-reply";
import type { LastReply } from "./last-reply";
import type { ChatTurn } from "../../api/types";

async function mount() {
  const el = document.createElement("last-reply") as LastReply;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function draft(overrides: Partial<DraftState>): DraftState {
  return {
    draft_key: "group:g1:main",
    group_id: "g1",
    slot: "main",
    kind: "reply",
    owner_kind: "universe",
    target_kind: "user",
    variants: ["Reply A"],
    index: 0,
    total: 1,
    dirty: true,
    stale: false,
    can_regenerate: true,
    position: 2000,
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.drafts = {};
  storeMock.groups = [];
  storeMock.partyJobs = {};
  storeMock.swipeOriginals = {};
  storeMock.partySettings = null;
  storeMock.generation = { streaming: false, buffer: "", error: "" };
});

describe("last reply transient drafts", () => {
  it("keeps the committed tail visible while the next reply streams", async () => {
    storeMock.generation = { streaming: true, buffer: "partial", error: "" };
    const el = await mount();
    el.turns = [{
      id: 5,
      ts: 0,
      role: "assistant",
      member: null,
      text: "committed reply",
      position: 1000,
      origin: "",
      compressed: false,
      meta: { group_id: "g1", owner_kind: "universe", target_kind: "user", source: "llm" },
    }] as ChatTurn[];
    await el.updateComplete;
    const root = el.shadowRoot!;
    expect(root.querySelectorAll("turn-view")).toHaveLength(1);
    const pending = root.querySelector(".turn.pending");
    expect(pending).toBeTruthy();
    expect(pending?.textContent).toContain("pending");
  });

  it("renders the greeting draft without regeneration", async () => {
    storeMock.drafts = {
      greeting: draft({
        draft_key: "greeting",
        group_id: "greeting",
        slot: "greeting",
        kind: "greeting",
        owner_kind: "greeting",
        target_kind: "user",
        can_regenerate: false,
        variants: ["Hello A", "Hello B"],
        total: 2,
        index: 1,
      }),
    };
    storeMock.groups = [{ group_id: "greeting", drafts: [] }];
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("Greeting");
    expect(root.textContent).toContain("greeting");
    expect([...root.querySelectorAll("button")].some((b) => b.textContent?.trim() === "regen")).toBe(false);
  });

  it("renders an anchor identifier and regen for a reply draft", async () => {
    storeMock.drafts = {
      main: draft({ anchor_turn_id: 12 }),
    };
    storeMock.groups = [{ group_id: "g1", drafts: [] }];
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("main");
    expect(root.textContent).toContain("after #12");
    expect([...root.querySelectorAll("button")].some((b) => b.textContent?.trim() === "regen")).toBe(true);
  });

  it("renders the main draft before live party pending boxes", async () => {    storeMock.drafts = {
      main: draft({ anchor_turn_id: 12 }),
    };
    storeMock.groups = [{ group_id: "g1", drafts: [] }];
    storeMock.partyJobs = {
      2: { member: 2, name: "Mira", state: "generating", text: "Mira line." },
    };
    const el = await mount();
    const boxes = [...el.shadowRoot!.querySelectorAll(".turn")];
    expect(boxes).toHaveLength(2);
    expect(boxes[0].textContent).toContain("Universe");
    expect(boxes[1].textContent).toContain("Member 2");
  });

  it("hides party text in the tail when the panel is the reading surface", async () => {
    storeMock.partySettings = { display: "panel" };
    storeMock.drafts = {
      main: draft({ anchor_turn_id: 12 }),
      party: draft({
        draft_key: "group:g1:party:2",
        slot: "party:2",
        kind: "party",
        owner_kind: "party",
        owner_member: 2,
        variants: ["Mira line."],
      }),
    };
    storeMock.partyJobs = {
      2: { member: 2, name: "Mira", state: "done", text: "Mira line." },
    };
    storeMock.groups = [{ group_id: "g1", drafts: [] }];
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("Universe");
    expect(root.textContent).not.toContain("Mira line.");
  });

  it("renders a pending party placeholder with live job text", async () => {
    storeMock.drafts = {
      main: draft({ anchor_turn_id: 12 }),
      "party:2": draft({
        draft_key: "group:g1:party:2",
        slot: "party:2",
        kind: "party",
        owner_kind: "party",
        owner_member: 2,
        variants: [],
        total: 0,
        pending: true,
        position: 4000,
        can_regenerate: false,
      }),
    };
    storeMock.groups = [{ group_id: "g1", drafts: [] }];
    storeMock.partyJobs = {
      2: { member: 2, name: "Mira", state: "generating", text: "Mira line." },
    };
    const el = await mount();
    const boxes = [...el.shadowRoot!.querySelectorAll(".turn")];
    expect(boxes).toHaveLength(2);
    expect(boxes[1].textContent).toContain("Member 2");
    const rich = boxes[1].querySelector("rich-text") as
      | (HTMLElement & { text?: string })
      | null;
    expect(rich?.text).toBe("Mira line.");
  });

  it("keeps the swiped original visible above its draft", async () => {
    const original = {
      id: 9,
      ts: 0,
      role: "assistant",
      member: null,
      text: "original text",
      position: 2000,
      origin: "",
      compressed: false,
      meta: { group_id: "g1", owner_kind: "universe", target_kind: "user" },
    } as ChatTurn;
    storeMock.swipeOriginals = { g1: [original] };
    storeMock.generation = { streaming: true, buffer: "", error: "" };
    storeMock.drafts = { main: draft({ anchor_turn_id: 12 }) };
    storeMock.groups = [{ group_id: "g1", drafts: [] }];
    const el = await mount();
    const root = el.shadowRoot!;
    const views = [...root.querySelectorAll("turn-view")];
    expect(views).toHaveLength(1);
    expect((views[0] as unknown as { note: string }).note).toBe("original");
    const draftBox = root.querySelector(".turn.draft");
    expect(draftBox).toBeTruthy();
    expect(
      views[0].compareDocumentPosition(draftBox!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("moves edit into the header and supports compact mode", async () => {
    storeMock.drafts = {
      main: draft({ anchor_turn_id: 12 }),
    };
    storeMock.groups = [{ group_id: "g1", drafts: [] }];
    const el = await mount();
    el.compact = true;
    await el.updateComplete;
    expect(el.hasAttribute("compact")).toBe(true);
    const root = el.shadowRoot!;
    const edit = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "edit");
    expect(edit).toBeTruthy();
    const carousel = root.querySelector("draft-carousel") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await carousel?.updateComplete;
    const inline = carousel?.shadowRoot?.querySelector("inline-edit") as
      | (HTMLElement & { hideAction?: boolean })
      | null;
    expect(inline?.hideAction).toBe(true);
  });
});
