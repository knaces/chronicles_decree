import { describe, expect, it } from "vitest";
import {
  commandSuggestions,
  parseDiceNotation,
  parseDBCommand,
  parseImageCommand,
  parsePartyCommand,
  parseRollCommand,
  parseSearchCommand,
  planPrompt,
  PROMPT_COMMANDS,
  resolveRollCommand,
  rollDice,
} from "./commands";

describe("image command parsing", () => {
  it("treats a plain prompt as direct text→image", () => {
    expect(parseImageCommand("/image Star Trek Diana Troi")).toEqual({
      mode: "raw",
      prompt: "Star Trek Diana Troi",
    });
    expect(parseImageCommand("/image")).toBeNull();
  });

  it("keeps raw/text as hidden direct aliases", () => {
    expect(parseImageCommand("/image raw a red fox")).toEqual({ mode: "raw", prompt: "a red fox" });
    expect(parseImageCommand("/image text a blue heron")).toEqual({
      mode: "raw",
      prompt: "a blue heron",
    });
    expect(parseImageCommand("/image raw")).toBeNull();
  });

  it("uses /img for two-step focus terms and custom text", () => {
    expect(parseImageCommand("/img")).toEqual({ mode: "scene", focus: "free" });
    expect(parseImageCommand("/img free")).toEqual({ mode: "scene", focus: "free" });
    expect(parseImageCommand("/img freefocus")).toEqual({ mode: "scene", focus: "free" });
    expect(parseImageCommand("/img env")).toEqual({ mode: "scene", focus: "env" });
    expect(parseImageCommand("/img environment")).toEqual({ mode: "scene", focus: "env" });
    expect(parseImageCommand("/img participant")).toEqual({ mode: "scene", focus: "active" });
    expect(parseImageCommand("/img blank")).toEqual({ mode: "scene", focus: "blank" });
    expect(parseImageCommand("/img a low-angle shot of the courier in the rain")).toEqual({
      mode: "scene",
      focusText: "a low-angle shot of the courier in the rain",
    });
    // Focus terms are exact tokens; extra words make the whole argument custom.
    expect(parseImageCommand("/img env a quiet harbor")).toEqual({
      mode: "scene",
      focusText: "env a quiet harbor",
    });
  });

  it("ignores non-image text", () => {
    expect(parseImageCommand("hello")).toBeNull();
    expect(parseImageCommand("/images are fun")).toBeNull();
  });
});

describe("dice command", () => {
  const fixed = (value: number) => () => value;

  it("parses notations with counts, sides, and modifiers", () => {
    expect(parseDiceNotation("2d6")).toEqual({ count: 2, sides: 6, modifier: 0 });
    expect(parseDiceNotation("d20")).toEqual({ count: 1, sides: 20, modifier: 0 });
    expect(parseDiceNotation(" 4D8 - 1 ")).toEqual({ count: 4, sides: 8, modifier: -1 });
    expect(parseDiceNotation("1d100+12")).toEqual({ count: 1, sides: 100, modifier: 12 });
  });

  it("rejects out-of-range and malformed notations", () => {
    for (const bad of ["", "d", "2x6", "0d6", "21d6", "d1", "d101", "2d6+100", "2d6++1"]) {
      expect(parseDiceNotation(bad)).toBeNull();
    }
  });

  it("rolls deterministically with an injected RNG", () => {
    const roll = rollDice("2d6+3", fixed(0.5));
    expect(roll).toMatchObject({ notation: "2d6+3", count: 2, sides: 6, modifier: 3 });
    expect(roll?.rolls).toEqual([4, 4]);
    expect(roll?.total).toBe(11);
    expect(roll?.line).toBe("2d6+3 = 11 (4 + 4 + 3)");
    expect(rollDice("d20", fixed(0))?.line).toBe("d20 = 1");
    expect(rollDice("d20", fixed(0.999))?.total).toBe(20);
    expect(rollDice("2d6-1", fixed(0))?.line).toBe("2d6-1 = 1 (1 + 1 - 1)");
  });

  it("defaults a bare /roll to d20 and keeps trailing prompt text", () => {
    const bare = parseRollCommand("/roll", fixed(0.5));
    expect(bare?.roll.total).toBe(11);
    expect(bare?.prompt).toBe("");
    const withPrompt = parseRollCommand("/roll 2d6+3 attack the goblin", fixed(0));
    expect(withPrompt?.roll.rolls).toEqual([1, 1]);
    expect(withPrompt?.prompt).toBe("attack the goblin");
    // A non-notation first word is part of the prompt, with a d20 roll.
    const word = parseRollCommand("/roll open the chest", fixed(0));
    expect(word?.roll.notation).toBe("d20");
    expect(word?.prompt).toBe("open the chest");
    expect(parseRollCommand("/rolls are fun")).toBeNull();
    expect(parseRollCommand("hello")).toBeNull();
  });

  it("resolves the composer text to the roll line plus prompt", () => {
    expect(resolveRollCommand("/roll 2d6", fixed(0))).toBe("2d6 = 2 (1 + 1)");
    expect(resolveRollCommand("  /roll 2d6+1 charge ", fixed(0))).toBe(
      "2d6+1 = 3 (1 + 1 + 1)\ncharge",
    );
    expect(resolveRollCommand("plain prompt")).toBe("plain prompt");
  });
});

describe("party command", () => {
  it("matches the out-of-turn forms only", () => {
    expect(parsePartyCommand("/party")).toBe(true);
    expect(parsePartyCommand("/party generate")).toBe(true);
    expect(parsePartyCommand("  /party react ")).toBe(true);
    expect(parsePartyCommand("/party add")).toBe(false);
    expect(parsePartyCommand("/partying")).toBe(false);
  });

  it("is listed in the command registry", () => {
    expect(PROMPT_COMMANDS.some((command) => command.id === "party")).toBe(true);
  });
});

describe("search command", () => {
  it("opens empty or carries the query", () => {
    expect(parseSearchCommand("/search")).toEqual({ query: "" });
    expect(parseSearchCommand("  /search dragon ")).toEqual({ query: "dragon" });
    expect(parseSearchCommand("/searching")).toBeNull();
  });

  it("is listed in the command registry", () => {
    expect(PROMPT_COMMANDS.some((command) => command.id === "search")).toBe(true);
  });
});

describe("db command", () => {
  it("recognizes only the /db token and keeps the full command", () => {
    expect(parseDBCommand("  /db get back=0 field=summary ")).toEqual({
      command: "/db get back=0 field=summary",
    });
    expect(parseDBCommand("/db")).toEqual({ command: "/db" });
    expect(parseDBCommand("/database is not a command")).toBeNull();
    expect(parseDBCommand("hello")).toBeNull();
  });

  it("is listed in the command registry", () => {
    expect(PROMPT_COMMANDS.some((command) => command.id === "db")).toBe(true);
  });
});

describe("command suggestions", () => {
  it("lists commands while the slash token is still being typed", () => {
    const ids = commandSuggestions("/im").map((command) => command.id);
    expect(ids).toContain("image");
    expect(ids).toContain("img");
  });

  it("hides commands once arguments start", () => {
    expect(commandSuggestions("/image a fox")).toEqual([]);
    expect(commandSuggestions("hello")).toEqual([]);
  });

  it("every command exposes a usage line and insert text", () => {
    for (const command of PROMPT_COMMANDS) {
      expect(command.usage.startsWith("/")).toBe(true);
      expect(command.insert.startsWith("/")).toBe(true);
      expect(command.summary.length).toBeGreaterThan(0);
    }
  });
});

describe("prompt planning", () => {
  it("classifies each command once", () => {
    expect(planPrompt("/search dragon")).toEqual({ kind: "search", query: "dragon" });
    expect(planPrompt("/party")).toEqual({ kind: "party" });
    expect(planPrompt("/db get back=0 field=summary")).toEqual({
      kind: "db",
      command: "/db get back=0 field=summary",
    });
    expect(planPrompt("/image raw a fox")).toEqual({
      kind: "image",
      command: { mode: "raw", prompt: "a fox" },
    });
    expect(planPrompt("hello")).toEqual({ kind: "chat", text: "hello" });
  });

  it("resolves a roll into the chat text before classification", () => {
    const plan = planPrompt("/roll d20 hold the line", () => 0);
    expect(plan.kind).toBe("chat");
    if (plan.kind === "chat") {
      expect(plan.text.startsWith("d20 = 1")).toBe(true);
      expect(plan.text).toContain("hold the line");
    }
  });
});
