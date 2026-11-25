import { afterEach, describe, expect, it } from "vitest";
import "./lorebook-entry-editor";
import type { LorebookEntryEditor } from "./lorebook-entry-editor";
import type { LorebookSpec } from "../../api/types";

function blank(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    match: { keyword: { list: [], fuzzy: true }, score_match: { enabled: true } },
    scope: { chat: true, active_party: true },
  };
}

async function mount(): Promise<LorebookEntryEditor> {
  const el = document.createElement("lorebook-entry-editor") as LorebookEntryEditor;
  el.spec = blank();
  el.name = "entry";
  el.entryKey = "k";
  el.nameEditable = true;
  el.showActions = true;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("lorebook entry editor", () => {
  it("leaves the enabled gate to the entry-row switch", async () => {
    const el = await mount();
    const labels = [...el.shadowRoot!.querySelectorAll(".primary-checks label")].map(
      (label) => label.textContent?.trim() ?? "",
    );
    expect(labels).not.toContain("enabled (gate only)");
    expect(labels).toContain("transient");
    expect(labels).toContain("ignore budget");
    expect(el.shadowRoot!.textContent).toContain("switch on the entry row");
  });

  it("emits spec changes for description and keywords", async () => {
    const el = await mount();
    const specs: LorebookSpec[] = [];
    el.addEventListener("spec-change", (e) => specs.push((e as CustomEvent<LorebookSpec>).detail));
    const root = el.shadowRoot!;

    const description = root.querySelector("textarea") as HTMLTextAreaElement;
    description.value = "A dark forest.";
    description.dispatchEvent(new Event("input", { bubbles: true }));
    expect(specs.at(-1)?.description).toBe("A dark forest.");

    const keywordLabel = [...root.querySelectorAll("label")].find((l) =>
      l.textContent?.includes("keywords"),
    );
    const keywords = keywordLabel?.querySelector("ui-multiselect") as HTMLElement;
    keywords.dispatchEvent(
      new CustomEvent("change", {
        detail: ["forest", "fog"],
        bubbles: true,
        composed: true,
      }),
    );
    expect(specs.at(-1)?.match?.keyword?.list).toEqual(["forest", "fog"]);
  });

  it("keeps the matcher config inside the nested match block", async () => {
    const el = await mount();
    el.spec = {
      description: "canonical",
      match: { keyword: { list: ["gate"], fuzzy: false }, match_turns: 6 },
      scope: { chat: true },
    };
    el.entryKey = "canonical";
    await el.updateComplete;
    const specs: LorebookSpec[] = [];
    el.addEventListener("spec-change", (e) => specs.push((e as CustomEvent<LorebookSpec>).detail));

    const keywordLabel = [...el.shadowRoot!.querySelectorAll("label")].find((l) =>
      l.textContent?.includes("keywords"),
    );
    const keywords = keywordLabel?.querySelector("ui-multiselect") as HTMLElement & {
      values: string[];
      currentValues?: string[];
    };
    expect(keywords.currentValues ?? keywords.values).toEqual(["gate"]);
    keywords.dispatchEvent(
      new CustomEvent("change", {
        detail: ["gate", "seal"],
        bubbles: true,
        composed: true,
      }),
    );

    const next = specs.at(-1)!;
    expect(next.match?.keyword?.list).toEqual(["gate", "seal"]);
    expect(next.match?.match_turns).toBe(6);
    expect(next).not.toHaveProperty("keyword");
    expect(next).not.toHaveProperty("match_turns");
  });

  it("writes nested BM25 and vector settings", async () => {
    const el = await mount();
    el.spec = {
      description: "scored",
      match: { keyword: { list: ["gate"] }, score_match: { BM25: { k: 2, b: 0.1, tk: 4 } } },
      scope: { chat: true },
    };
    el.entryKey = "scored";
    await el.updateComplete;
    const specs: LorebookSpec[] = [];
    el.addEventListener("spec-change", (e) => specs.push((e as CustomEvent<LorebookSpec>).detail));

    const field = (label: string) =>
      [...el.shadowRoot!.querySelectorAll("label")]
        .find((l) => l.textContent?.includes(label))
        ?.querySelector("input") as HTMLInputElement | undefined;

    const topK = field("top K")!;
    topK.value = "6";
    topK.dispatchEvent(new Event("change", { bubbles: true }));
    let score = specs.at(-1)?.match?.score_match;
    expect(score?.BM25).toEqual({ k: 2, b: 0.1, tk: 6 });
    expect(score as unknown as Record<string, unknown>).not.toHaveProperty("k");
    expect(score as unknown as Record<string, unknown>).not.toHaveProperty("tk");

    const sim = field("similarity threshold")!;
    sim.value = "0.8";
    sim.dispatchEvent(new Event("change", { bubbles: true }));
    score = specs.at(-1)?.match?.score_match;
    expect(score?.vector?.st).toBe(0.8);
    expect(score?.BM25?.tk).toBe(6);
  });

  it("summarizes the configured trigger methods in priority order", async () => {
    const el = await mount();
    expect(el.shadowRoot!.querySelector(".badge.accent")?.textContent).toContain("always on");

    el.spec = {
      ...blank(),
      on_turn_count: 3,
      match: { keyword: { list: ["gate", "seal"], fuzzy: true } },
      probability: 25,
    };
    el.entryKey = "summary";
    await el.updateComplete;
    const badge = el.shadowRoot!.querySelector(".badge.accent")?.textContent ?? "";
    expect(badge).toContain("every 3 turns");
    expect(badge).toContain("2 keywords");
    expect(badge).toContain("25% chance");
  });

  it("maps the cadence control onto on_turn_count", async () => {
    const el = await mount();
    const specs: LorebookSpec[] = [];
    el.addEventListener("spec-change", (e) => specs.push((e as CustomEvent<LorebookSpec>).detail));
    const select = el.shadowRoot!.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("off");

    select.value = "every";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(specs.at(-1)?.on_turn_count).toBe(1);

    select.value = "custom";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(specs.at(-1)?.on_turn_count).toBe(2);

    select.value = "off";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(specs.at(-1)?.on_turn_count).toBe(0);
  });

  it("commits the name on change and emits save/remove", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const names: string[] = [];
    let saved: { name: string; spec: LorebookSpec } | undefined;
    let removed = false;
    el.addEventListener("name-change", (e) => names.push((e as CustomEvent<string>).detail));
    el.addEventListener("save", (e) => (saved = (e as CustomEvent).detail));
    el.addEventListener("remove", () => (removed = true));

    const nameInput = root.querySelector('label:first-child input') as HTMLInputElement;
    nameInput.value = "renamed";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    nameInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(names).toEqual(["renamed"]);

    const save = [...root.querySelectorAll("button")].find((b) => b.textContent === "save");
    save?.click();
    expect(saved?.name).toBe("renamed");

    const remove = [...root.querySelectorAll("button")].find((b) => b.textContent === "delete entry");
    remove?.click();
    expect(removed).toBe(true);
  });

  it("keeps keyword search and score match as peer methods", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const titles = [...root.querySelectorAll(".group-title")].map((node) => node.textContent?.trim());
    expect(titles).toEqual(["turn cadence", "keyword search", "score match", "probability"]);

    const score = [...root.querySelectorAll(".group")].find(
      (group) => group.querySelector(".group-title")?.textContent?.trim() === "score match",
    ) as HTMLElement;
    expect(score.textContent).toContain("BM25");
    expect(score.textContent).toContain("RRF");
    expect(score.textContent).toContain("vector retrieval");
    // The old nested "BM25 score match" label is gone: BM25 is a sub-block of Score match.
    expect(root.textContent).not.toContain("BM25 score match");

    // BM25 knobs still live under the score match block.
    expect(score.textContent).toContain("top K");
  });
});
