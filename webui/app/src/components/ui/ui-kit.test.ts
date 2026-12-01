// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import "./ui-kit";
import type { UiKit } from "./ui-kit";

// The generated catalog is the source of truth for which elements the living
// reference must cover; `ui-combobox` is a helper with no element column.
// Vitest runs from `webui/`, so the generated catalog is one directory up.
const catalog = readFileSync("../docs/generated/ui-components.md", "utf8");
const CATALOG_TAGS = [...catalog.matchAll(/^\| `[^`]+` \| `([^`]+)` \|/gm)].map(
  (match) => match[1],
);

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-kit", () => {
  it("renders one example for every shared control in the catalog", async () => {
    const el = document.createElement("ui-kit") as UiKit;
    document.body.appendChild(el);
    await el.updateComplete;

    const root = el.shadowRoot!;
    expect(CATALOG_TAGS.length).toBeGreaterThan(0);
    const missing = CATALOG_TAGS.filter((tag) => !root.querySelector(tag));
    expect(missing).toEqual([]);
  });
});
