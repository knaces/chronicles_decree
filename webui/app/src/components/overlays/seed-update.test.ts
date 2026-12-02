// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import "./seed-update";
import type { SeedUpdate } from "./seed-update";
import type { SeedStatus } from "../../api/types";

function seed(partial: Partial<SeedStatus> & { id: string }): SeedStatus {
  return {
    status: "seeded",
    source: "configs/profile.json#profile." + partial.id,
    source_version: "v1",
    outdated: false,
    ...partial,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("seed update review", () => {
  it("renders the server diff and emits accept or skip", async () => {
    const el = document.createElement("seed-update") as SeedUpdate;
    el.seeds = [
      seed({
        id: "image",
        outdated: true,
        diff: [{ field: "image_steps", shipped: 30, current: 28 }],
      }),
      seed({ id: "party" }),
    ];
    el.open = true;
    document.body.appendChild(el);
    await el.updateComplete;

    const text = el.shadowRoot?.textContent ?? "";
    expect(text).toContain("New shipped defaults are available");
    const dialog = el.shadowRoot?.querySelector("ui-dialog");
    expect(dialog?.shadowRoot?.textContent).toContain("Shipped defaults changed");
    expect(text).toContain("image_steps");
    expect(text).toContain("your value");
    expect(text).toContain("28");
    expect(text).toContain("30");
    // A current, non-outdated unit is not reviewed.
    expect(text).not.toContain("Party structure");

    const events: string[] = [];
    el.addEventListener("seed-accept", () => events.push("accept"));
    el.addEventListener("seed-skip", () => events.push("skip"));
    const buttons = [...(el.shadowRoot?.querySelectorAll("button") ?? [])];
    buttons.find((button) => button.textContent?.includes("keep my values"))?.click();
    buttons.find((button) => button.textContent?.includes("apply updates"))?.click();
    expect(events).toEqual(["skip", "accept"]);
  });

  it("does not render while closed", async () => {
    const el = document.createElement("seed-update") as SeedUpdate;
    el.seeds = [seed({ id: "image", outdated: true, diff: [] })];
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot?.textContent?.trim()).toBe("");
  });
});
