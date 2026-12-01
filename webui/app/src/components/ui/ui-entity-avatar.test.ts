// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-entity-avatar";
import type { EntityAvatar } from "./ui-entity-avatar";

async function mount(attrs: Partial<EntityAvatar> = {}): Promise<EntityAvatar> {
  const el = document.createElement("entity-avatar") as EntityAvatar;
  Object.assign(el, attrs);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("entity-avatar", () => {
  it("falls back to initials for a missing image", async () => {
    const el = await mount({ name: "Mira Vale" });
    expect(el.shadowRoot!.querySelector("img")).toBeNull();
    expect(el.shadowRoot!.querySelector("span")!.textContent).toBe("MV");
  });

  it("handles single names and the empty fallback", async () => {
    const single = await mount({ name: "Mira" });
    expect(single.shadowRoot!.querySelector("span")!.textContent).toBe("MI");

    const empty = await mount({ name: "   " });
    expect(empty.shadowRoot!.querySelector("span")!.textContent).toBe("?");
  });

  it("renders the image, accessible name, and requested size", async () => {
    const el = await mount({ src: "/mira.png", name: "Mira", size: 48, round: true });
    const img = el.shadowRoot!.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/mira.png");
    expect(img.getAttribute("alt")).toBe("Mira avatar");
    expect(el.hasAttribute("round")).toBe(true);
    expect(el.style.width).toBe("48px");
    expect(el.style.height).toBe("48px");
    expect(el.style.fontSize).toBe("16px");
  });

  it("uses a generic alt when the entity has no name", async () => {
    const el = await mount({ src: "/cover.png" });
    expect(el.shadowRoot!.querySelector("img")!.getAttribute("alt")).toBe("avatar");
  });
});
