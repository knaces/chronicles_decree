// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import "./party-settings-form";
import type { PartySettingsForm } from "./party-settings-form";
import type { PartySettingsDraft } from "../../state/party";
import { settingsDraft } from "../../state/party";
import type { Connection, PartySettings } from "../../api/types";

// Shipped defaults pinned by the server test; the client does not mirror them.
const DEFAULT_PARTY_SETTINGS: PartySettings = {
  enabled: true,
  trigger_mode: "normal",
  party_response: "grouped",
  universe_response: "user",
  sort: "position",
  group_connection: "party",
  chain_limit: 4,
  party_response_connection: 0,
  party_generation_connection: 0,
  display: "both",
  party_generation: {
    single: "",
    single_sticky: "",
    group: "",
    group_sticky: "",
    post_instruct: "",
    post_instruct_piggyback: "",
  },
  universe_generation: {
    user: { header: "", footer: "", final_instruct: "" },
    party: {
      pacing: { select: [], index: 0 },
      header: "",
      footer: "",
      post_instruct: "",
      final_instruct: "",
      connection_id: 0,
    },
  },
};

const connections = [
  { id: 7, name: "Party LLM", type: "chat" },
  { id: 8, name: "Universe LLM", type: "chat" },
] as unknown as Connection[];

async function mount(mode: "chat" | "profile" = "chat"): Promise<PartySettingsForm> {
  const el = document.createElement("party-settings-form") as PartySettingsForm;
  el.mode = mode;
  el.draft = settingsDraft({}, DEFAULT_PARTY_SETTINGS);
  el.effective = DEFAULT_PARTY_SETTINGS;
  el.connections = connections;
  el.pacingOptions = ["none", "slow"];
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function heading(section: Element): string {
  return section.querySelector("h4")?.textContent?.trim() ?? "";
}

function section(el: PartySettingsForm, title: string): Element {
  const found = [...el.shadowRoot!.querySelectorAll("section")].find((s) => heading(s) === title);
  if (!found) throw new Error(`section ${title} not found`);
  return found;
}

function labels(root: Element): string[] {
  return [...root.querySelectorAll("label")]
    .map((label) => (label.firstChild?.textContent ?? "").trim())
    .filter(Boolean);
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("party settings form", () => {
  it("groups the form into General, Party generation, and Universe generation", async () => {
    const el = await mount();
    const titles = [...el.shadowRoot!.querySelectorAll("section")].map(heading);
    expect(titles).toEqual(["General", "Party generation", "Universe generation"]);
  });

  it("puts one connection and the method first in each generation group", async () => {
    const el = await mount();
    const party = section(el, "Party generation");
    expect(labels(party).slice(0, 3)).toEqual(["connection", "method", "chain limit"]);
    const universe = section(el, "Universe generation");
    expect(labels(universe).slice(0, 2)).toEqual(["connection", "method"]);
    expect(labels(universe)).toContain("pacing");
    // No legacy split: there is exactly one connection picker per group.
    expect(party.querySelectorAll("ui-picker")).toHaveLength(1);
    expect(party.querySelectorAll("select")).toHaveLength(1); // method
    expect(party.textContent).not.toContain("single response connection");
    expect(party.textContent).not.toContain("group connection");
  });

  it("keeps instruction sets collapsed under one summary per group", async () => {
    const el = await mount();
    for (const title of ["Party generation", "Universe generation"]) {
      const details = section(el, title).querySelector("details.sets");
      expect(details).toBeTruthy();
      expect(details!.querySelector("summary")!.textContent).toContain("Instruction sets");
      expect(details!.hasAttribute("open")).toBe(false);
    }
  });

  it("writes one connection for both party call kinds", async () => {
    const el = await mount();
    let draft: PartySettingsDraft | null = null;
    el.addEventListener("draft-change", (event) => {
      draft = (event as CustomEvent<PartySettingsDraft>).detail;
    });
    const party = section(el, "Party generation");
    const connection = party.querySelector("ui-picker")!;
    connection.dispatchEvent(
      new CustomEvent("change", { detail: { key: "7" }, bubbles: true, composed: true }),
    );
    expect(draft).toMatchObject({
      response_connection: 7,
      generation_connection: 7,
      group_connection: "party",
    });
  });

  it("stores the pacing option index as a number", async () => {
    const el = await mount();
    let draft: PartySettingsDraft | null = null;
    el.addEventListener("draft-change", (event) => {
      draft = (event as CustomEvent<PartySettingsDraft>).detail;
    });
    const universe = section(el, "Universe generation");
    const pickers = universe.querySelectorAll("ui-picker");
    const pacing = pickers[pickers.length - 1];
    pacing.dispatchEvent(
      new CustomEvent("change", { detail: { key: "1" }, bubbles: true, composed: true }),
    );
    expect(draft).toMatchObject({ pacing_index: 1 });
  });

  it("does not render dead save/cancel buttons in profile mode", async () => {
    const chat = await mount();
    expect(chat.shadowRoot!.querySelector("button[type=submit]")).toBeTruthy();
    document.body.innerHTML = "";
    const profile = await mount("profile");
    expect(profile.shadowRoot!.querySelector("button[type=submit]")).toBeNull();
    expect(profile.shadowRoot!.textContent).toContain("profile defaults");
    // Connection defaults are owned by Generation -> Defaults in profile mode.
    const party = section(profile, "Party generation");
    const universe = section(profile, "Universe generation");
    expect(party.querySelector("ui-picker")).toBeNull();
    expect(labels(party)).not.toContain("connection");
    expect(labels(universe)).not.toContain("connection");
    // The pacing picker is unrelated to connections and stays.
    expect(universe.querySelector("ui-picker")).toBeTruthy();
  });

  it("keeps append semantics in chat mode", async () => {
    const el = await mount("chat");
    expect(el.shadowRoot!.querySelector(".field-state")).toBeNull();
    const textarea = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.getAttribute("placeholder")).toBe("append on top of base/profile");
  });

  it("shows seed state and resets one profile prompt field", async () => {
    const el = await mount("profile");
    const reset = vi.fn();
    el.isFieldEdited = (unit, field) => unit === "party_generation" && field === "single";
    el.onResetField = reset;
    await el.updateComplete;

    const party = section(el, "Party generation");
    const states = [...party.querySelectorAll(".field-state .badge")].map((badge) =>
      badge.textContent?.trim(),
    );
    expect(states).toContain("edited");
    expect(states).toContain("default");

    const button = party.querySelector("button.reset") as HTMLButtonElement;
    expect(button).toBeTruthy();
    button.click();
    expect(reset).toHaveBeenCalledWith("party_generation", "single");

    const textarea = party.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.getAttribute("placeholder")).toContain("empty disables");
  });
});
