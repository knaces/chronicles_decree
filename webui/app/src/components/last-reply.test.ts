// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftState } from "../api/types";

const storeMock = vi.hoisted(() => ({
  drafts: {} as Record<string, DraftState>,
  groups: [] as any[],
  partyJobs: {},
  partyOrder: [] as number[],
  generation: { streaming: false, buffer: "", error: "" },
  activeChatId: 1 as number | null,
  subscribe: vi.fn(() => () => {}),
  memberName: vi.fn((id: number) => `Member ${id}`),
}));

vi.mock("../state/store", () => ({ store: storeMock }));
vi.mock("../state/drafts", () => ({
  selectDraft: vi.fn(),
  editDraft: vi.fn(),
  commitGroup: vi.fn(),
}));
vi.mock("../state/regenerate", () => ({ regenerateDraft: vi.fn() }));

import "./last-reply";
import type { LastReply } from "./last-reply";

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
  storeMock.generation = { streaming: false, buffer: "", error: "" };
});

describe("last reply transient drafts", () => {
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
