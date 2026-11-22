// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./party-settings-form";
import type { PartySettingsForm } from "./party-settings-form";
import type { PartySettingsDraft } from "../../state/party";
import { DEFAULT_PARTY_SETTINGS, settingsDraft } from "../../state/party";
import type { Connection } from "../../api/types";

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
    // No legacy split: there is exactly one connection select per group.
    expect(party.querySelectorAll("select")).toHaveLength(2); // connection + method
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
    const connection = party.querySelector("select") as HTMLSelectElement;
    connection.value = "7";
    connection.dispatchEvent(new Event("change"));
    expect(draft).toMatchObject({
      response_connection: 7,
      generation_connection: 7,
      group_connection: "party",
    });
  });

  it("keeps the volatile state-notes switch in the universe group", async () => {
    const el = await mount();
    const universe = section(el, "Universe generation");
    const toggle = universe.querySelector("ui-toggle") as HTMLElement & { label: string };
    expect(toggle.label).toContain("include volatile state notes in party reactions");
    const party = section(el, "Party generation");
    expect(party.querySelector("ui-toggle")).toBeNull();
  });

  it("does not render dead save/cancel buttons in profile mode", async () => {
    const chat = await mount();
    expect(chat.shadowRoot!.querySelector("button[type=submit]")).toBeTruthy();
    document.body.innerHTML = "";
    const profile = await mount("profile");
    expect(profile.shadowRoot!.querySelector("button[type=submit]")).toBeNull();
    expect(profile.shadowRoot!.textContent).toContain("profile defaults");
    // Profile connections default to the chat connection, not "inherit profile".
    const party = section(profile, "Party generation");
    expect(party.querySelector("select")!.textContent).toContain("chat connection");
  });
});
