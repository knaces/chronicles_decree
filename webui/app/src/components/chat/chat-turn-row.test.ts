// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./chat-turn-row";
import type { ChatTurnRow } from "./chat-turn-row";
import type { ChatTurn } from "../../api/types";

function turn(over: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 7,
    ts: new Date(2024, 0, 2, 3, 4).getTime() / 1000,
    role: "assistant",
    member: 0,
    text: "hello",
    position: 1000,
    origin: "",
    compressed: false,
    ...over,
  } as ChatTurn;
}

async function mount(value: ChatTurn, props: Partial<ChatTurnRow> = {}): Promise<ChatTurnRow> {
  const el = document.createElement("chat-turn-row") as ChatTurnRow;
  el.turn = value;
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

/** Descends through the row wrapper into the shared turn view. */
async function viewRoot(el: ChatTurnRow): Promise<ShadowRoot> {
  const view = el.shadowRoot!.querySelector("turn-view") as HTMLElement & {
    shadowRoot: ShadowRoot | null;
    updateComplete: Promise<unknown>;
  };
  await view.updateComplete;
  return view.shadowRoot!;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat turn row", () => {
  it("renders the #N: owner - time header with inline actions", async () => {
    const el = await mount(turn({ member: 0 }));
    const root = el.shadowRoot!;
    const view = await viewRoot(el);
    expect(view.querySelector(".turn-no")?.textContent).toContain("#7");
    expect(view.querySelector(".owner")?.textContent).toContain("You");
    expect(view.querySelector(".time")?.textContent).toContain("3:04");
    expect(view.querySelector(".turn-head")).toBeTruthy();
    const icons = root.querySelector(".icons");
    expect(icons).toBeTruthy();
    expect(icons?.getAttribute("slot")).toBe("actions");
  });

  it("emits branch, move, delete, and save events", async () => {
    const el = await mount(turn(), { prevId: 6, downBefore: 9 });
    const events: Array<{ name: string; detail: unknown }> = [];
    for (const name of ["branch-turn", "move-turn", "delete-turn", "save-turn"]) {
      el.addEventListener(name, (e) => events.push({ name, detail: (e as CustomEvent).detail }));
    }
    const root = el.shadowRoot!;
    const button = (title: string) =>
      root.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
    button("Branch chat from this turn").click();
    button("Move up").click();
    button("Move down").click();
    button("Delete turn").click();
    const view = await viewRoot(el);
    const editor = view.querySelector("inline-edit") as HTMLElement & {
      beginEdit?: () => void;
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    };
    editor.beginEdit?.();
    await editor.updateComplete;
    const textarea = editor.shadowRoot!.querySelector("textarea")!;
    textarea.value = "edited text";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const save = [...editor.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "save",
    ) as HTMLButtonElement;
    save.click();

    expect(events.map((e) => e.name)).toEqual([
      "branch-turn",
      "move-turn",
      "move-turn",
      "delete-turn",
      "save-turn",
    ]);
    expect(events[1].detail).toMatchObject({ before: 6 });
    expect(events[2].detail).toMatchObject({ before: 9 });
    expect(events[4].detail).toMatchObject({ text: "edited text" });
  });

  it("exposes edit in the header and hides the inline action", async () => {
    const el = await mount(turn());
    const root = el.shadowRoot!;
    const edit = root.querySelector<HTMLButtonElement>('button[title="Edit this turn"]');
    expect(edit).toBeTruthy();
    const view = await viewRoot(el);
    const editor = view.querySelector("inline-edit") as HTMLElement & {
      hideAction?: boolean;
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    };
    expect(editor.hideAction).toBe(true);
    edit!.click();
    await editor.updateComplete;
    expect(editor.shadowRoot!.querySelector("textarea")).toBeTruthy();
  });

  it("shows a summary and a jump action in browser mode", async () => {
    const el = await mount(turn({ summary: "a summary" }), { browser: true });
    const root = el.shadowRoot!;
    const view = await viewRoot(el);
    expect(view.querySelector(".turn-summary")?.textContent).toContain("a summary");
    expect(root.querySelector('button[title="Jump to this turn in history"]')).toBeTruthy();
    expect(root.querySelector('button[title="Delete turn"]')).toBeNull();
  });

  it("renders saved reasoning collapsed", async () => {
    const el = await mount(turn({ meta: { extra: { reasoning: "because" } } }));
    const view = await viewRoot(el);
    const details = view.querySelector("details.thinking");
    expect(details?.textContent).toContain("because");
    expect(details?.hasAttribute("open")).toBe(false);
  });
});
