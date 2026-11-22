// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { store } from "../../state/store";
import type { ChatTurn, ImageView } from "../../api/types";
import "./media-rail";
import type { MediaRail } from "./media-rail";

const turn: ChatTurn = {
  id: 7,
  ts: 1718400000,
  role: "assistant",
  member: null,
  text: "reply",
  position: 1000,
  compressed: false,
};

const image: ImageView = {
  id: 3,
  url: "/chats/1/images/3",
  ts: 1718400000,
  position: 1000,
  anchor_turn_id: 7,
  member: 0,
  status: "ready",
  origin: "manual",
  created_at: 1718400000,
  updated_at: 1718400000,
};

function mount(props: { collapsed?: boolean; expanded?: boolean } = {}): MediaRail {
  const el = document.createElement("media-rail") as MediaRail;
  el.collapsed = props.collapsed ?? false;
  el.expanded = props.expanded ?? false;
  document.body.appendChild(el);
  return el;
}

function titles(el: MediaRail): string[] {
  return [...el.shadowRoot!.querySelectorAll("button")].map(
    (button) => button.getAttribute("title") ?? "",
  );
}

beforeEach(() => {
  store.turns = [turn];
  store.images = [image];
});

afterEach(() => {
  document.body.innerHTML = "";
  store.turns = [];
  store.images = [];
});

describe("media rail controls", () => {
  it("keeps expand-all, collapse-all, and pop-out in collapsed mode", async () => {
    const el = mount({ collapsed: true });
    await el.updateComplete;
    const labels = titles(el);
    expect(labels).toContain("Expand all image rows in history");
    expect(labels).toContain("Collapse all image rows in history");
    expect(labels).toContain("pop out media rail");
    // The rail is already collapsed, so hiding it again is not offered.
    expect(labels).not.toContain("collapse media rail");
    // The bar stays the rail's expand control.
    expect(el.shadowRoot!.textContent).toContain("Media (1)");
    expect(titles(el)[0]).toBe("expand media rail");
  });

  it("offers both row actions plus the rail controls while docked", async () => {
    const el = mount();
    await el.updateComplete;
    const labels = titles(el);
    expect(labels).toContain("Expand all image rows in history");
    expect(labels).toContain("Collapse all image rows in history");
    expect(labels).toContain("collapse media rail");
    expect(labels).toContain("pop out media rail");
  });

  it("disables the row action that is already applied", async () => {
    const el = mount();
    await el.updateComplete;
    // The shared layout preference starts expanded, so collapse is the live one.
    const buttons = [...el.shadowRoot!.querySelectorAll("button")];
    const expand = buttons.find((b) => b.title === "Expand all image rows in history")!;
    const collapse = buttons.find((b) => b.title === "Collapse all image rows in history")!;
    expect(expand.disabled).toBe(true);
    expect(collapse.disabled).toBe(false);
  });

  it("pops out from the collapsed bar", async () => {
    const el = mount({ collapsed: true });
    const opens: number[] = [];
    el.addEventListener("open-media-window", () => opens.push(1));
    await el.updateComplete;
    const popout = [...el.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.title === "pop out media rail",
    )!;
    popout.click();
    expect(opens).toHaveLength(1);
  });

  it("shows both row actions in the popped-out window", async () => {
    const el = mount({ expanded: true });
    await el.updateComplete;
    const labels = titles(el);
    expect(labels).toContain("Expand all image rows in history");
    expect(labels).toContain("Collapse all image rows in history");
    expect(labels).not.toContain("pop out media rail");
  });
});
