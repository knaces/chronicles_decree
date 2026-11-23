// Prompt command registry: one place that describes and parses `/commands`.
//
// The composer autocomplete and the command-help popup both read
// PROMPT_COMMANDS; dispatch (state/reply-runtime.ts) uses the parser below so
// the help text and the behavior cannot drift.

export interface PromptCommand {
  id: string;
  /** Usage line shown in help and autocomplete. */
  usage: string;
  /** Text inserted when the suggestion is picked (usually ends with a space). */
  insert: string;
  summary: string;
  examples?: string[];
  /** Extra words the autocomplete matches. */
  keywords?: string[];
}

export const IMAGE_FOCUS = ["freefocus", "environment", "user", "npc", "target"];

export interface MacroDoc {
  token: string;
  summary: string;
  where?: string;
}

// Macro reference shown by the help popup. Keep in sync with
// server/src/macros plus the image-only {{image_model}} expansion.
export const PROMPT_MACROS: MacroDoc[] = [
  {
    token: "{{user}}",
    summary: "Chat user persona name (falls back to the profile name).",
    where: "prompts, lorebooks, image textgen",
  },
  {
    token: "{{universe}}",
    summary: "Active universe/card display name.",
    where: "prompts, entity Imagine, image textgen",
  },
  {
    token: "{{party}}",
    summary: "Party builder only: the selected member or roster list.",
    where: "party prompts",
  },
  {
    token: "{{allparty}}",
    summary: "Every roster display name, including the user row.",
  },
  {
    token: "{{allnotuser}}",
    summary: "Every roster member except the user row.",
  },
  {
    token: "{{self}}",
    summary: "The entity that authored the text (character sheet, universe card, party post owner).",
  },
  {
    token: "{{selfid}}",
    summary: "Command text only: the reply owner (`0` user, a party id, or `universe`).",
    where: "regex commands and <db> bodies",
  },
  {
    token: "{{targetid}}",
    summary: "Command text only: the reply target (`0` user, a party id, `universe`, or `party`).",
    where: "regex commands and <db> bodies",
  },
  {
    token: "{{image_model}}",
    summary:
      "Model id of the image target connection; use it when a prompt should be phrased for that model.",
    where: "image style, textgen pre/post, prompt template, negative, focus text",
  },
];

export const PROMPT_COMMANDS: PromptCommand[] = [  {
    id: "image",
    usage: "/image <prompt>",
    insert: "/image ",
    summary: "Generate an image directly from this prompt (no text model).",
    examples: ["/image a red fox in a snowy forest"],
    keywords: ["image", "direct"],
  },
  {
    id: "image-scene",
    usage: "/image scene [text]",
    insert: "/image scene ",
    summary: "Let the text model write the image prompt from the current scene.",
    examples: ["/image scene the harbour at dusk"],
    keywords: ["image", "scene"],
  },
  {
    id: "image-focus",
    usage: "/image <focus> [text]",
    insert: "/image ",
    summary: `Scene mode with a focus: ${IMAGE_FOCUS.join(", ")}.`,
    examples: ["/image npc Mira drawing her sword"],
    keywords: ["image", "focus", ...IMAGE_FOCUS],
  },
  {
    id: "image-raw",
    usage: "/image raw <prompt>",
    insert: "/image raw ",
    summary: "Explicit direct text→image alias (`text` also works).",
    examples: ["/image raw cinematic portrait, 35mm film"],
    keywords: ["image", "raw", "text", "direct"],
  },
  {
    id: "search",
    usage: "/search [text]",
    insert: "/search ",
    summary: "Show the quick in-chat search panel; optional text runs the search immediately.",
    examples: ["/search", "/search dragon"],
    keywords: ["search", "find", "history", "fts"],
  },
  {
    id: "party",
    usage: "/party",
    insert: "/party",
    summary: "Ask the party to react out of turn (commits the current tail, no new prompt).",
    examples: ["/party"],
    keywords: ["party", "generate", "react", "out of turn"],
  },
  {
    id: "db",
    usage: "/db get|set [turn=<id>|back=<n>] field=summary text=<value>",
    insert: "/db get ",
    summary: "Read or write one committed turn's stored summary (owner/target/role/origin filters).",
    examples: [
      "/db get back=0 field=summary",
      "/db set turn=42 field=summary text=Gate opened, storm rising.",
      "/db set owner=party target=universe back=0 field=summary text=Draws the blade.",
    ],
    keywords: ["db", "summary", "metadata", "turn"],
  },
  {
    id: "roll",
    usage: "/roll [NdM±K] [prompt]",
    insert: "/roll ",
    summary: "Roll dice and put the result in front of your message (bare /roll is d20).",
    examples: ["/roll d20", "/roll 2d6+3 attack the goblin"],
    keywords: ["dice", "roll", "d20", "d6", "chance", "check"],
  },
];

/** Command tokens (with the leading slash) that quick replies must not shadow. */
export const PROMPT_COMMAND_NAMES: string[] = Array.from(
  new Set(PROMPT_COMMANDS.map((command) => command.insert.trim().split(/\s+/)[0].toLowerCase())),
);

export type ImageCommand =
  | { mode: "raw"; prompt: string }
  | { mode: "scene"; focus?: string; focusText?: string };

/** Dice limits: keep a typo from rolling 1000 dice or a d10000. */
export const DICE_LIMITS = { count: 20, sides: 100, modifier: 99 } as const;

export interface DiceRoll {
  /** Canonical notation, e.g. `2d6+3` or `d20`. */
  notation: string;
  count: number;
  sides: number;
  modifier: number;
  /** One entry per die, in roll order. */
  rolls: number[];
  total: number;
  /** Display line, e.g. `2d6+3 = 12 (4 + 5 + 3)`. */
  line: string;
}

export interface DiceSpec {
  count: number;
  sides: number;
  modifier: number;
}

/** Parses `2d6+3`, `d20`, `4d8-1` (outer spaces and case are ignored). */
export function parseDiceNotation(raw: string): DiceSpec | null {
  const match = /^\s*(\d*)\s*[dD]\s*(\d+)\s*(?:([+-])\s*(\d+))?\s*$/.exec(raw);
  if (!match) return null;
  const count = match[1] ? Number(match[1]) : 1;
  const sides = Number(match[2]);
  const modifier = match[4] ? Number(match[4]) * (match[3] === "-" ? -1 : 1) : 0;
  if (count < 1 || count > DICE_LIMITS.count) return null;
  if (sides < 2 || sides > DICE_LIMITS.sides) return null;
  if (Math.abs(modifier) > DICE_LIMITS.modifier) return null;
  return { count, sides, modifier };
}

/** Rolls a parsed notation. `random` is injectable so tests are deterministic. */
export function rollDice(
  notation: string,
  random: () => number = Math.random,
): DiceRoll | null {
  const spec = parseDiceNotation(notation);
  if (!spec) return null;
  const rolls: number[] = [];
  let sum = 0;
  for (let i = 0; i < spec.count; i++) {
    const value = Math.min(spec.sides, Math.max(1, Math.floor(random() * spec.sides) + 1));
    rolls.push(value);
    sum += value;
  }
  const total = sum + spec.modifier;
  const canonical =
    `${spec.count === 1 ? "" : spec.count}d${spec.sides}` +
    (spec.modifier === 0 ? "" : spec.modifier > 0 ? `+${spec.modifier}` : `${spec.modifier}`);
  const parts = rolls.map(String);
  const breakdown =
    spec.modifier === 0
      ? parts.join(" + ")
      : `${parts.join(" + ")} ${spec.modifier > 0 ? "+" : "-"} ${Math.abs(spec.modifier)}`;
  const line =
    spec.count === 1 && spec.modifier === 0
      ? `${canonical} = ${total}`
      : `${canonical} = ${total} (${breakdown})`;
  return {
    notation: canonical,
    count: spec.count,
    sides: spec.sides,
    modifier: spec.modifier,
    rolls,
    total,
    line,
  };
}

/**
 * Parses the dice command. A bare `/roll` rolls a d20; trailing text after the
 * notation becomes the prompt that follows the roll line.
 */
export function parseRollCommand(
  text: string,
  random: () => number = Math.random,
): { roll: DiceRoll; prompt: string } | null {
  const match = /^\/roll(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (!rest) {
    const roll = rollDice("d20", random);
    return roll ? { roll, prompt: "" } : null;
  }
  const [head, ...tail] = rest.split(/\s+/);
  const notation = parseDiceNotation(head) ? head : "d20";
  const roll = rollDice(notation, random);
  if (!roll) return null;
  const prompt = parseDiceNotation(head) ? tail.join(" ") : rest;
  return { roll, prompt };
}

/**
 * Rewrites a composer message that starts with `/roll` into the final prompt:
 * the roll line, then the rest of the text. Returns the input unchanged when it
 * is not a dice command.
 */
export function resolveRollCommand(text: string, random: () => number = Math.random): string {
  const parsed = parseRollCommand(text, random);
  if (!parsed) return text;
  return parsed.prompt ? `${parsed.roll.line}\n${parsed.prompt}` : parsed.roll.line;
}

function sceneCommand(text: string, explicitFocus?: string): ImageCommand {
  const trimmed = text.trim();
  if (explicitFocus) {
    return { mode: "scene", focus: explicitFocus, focusText: trimmed || undefined };
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  const first = parts[0] ?? "";
  if (IMAGE_FOCUS.includes(first)) {
    return { mode: "scene", focus: first, focusText: parts.slice(1).join(" ") || undefined };
  }
  return { mode: "scene", focusText: trimmed || undefined };
}

/**
 * Parses the image command family. Returns null when the text is not an image
 * command or when a direct prompt is missing.
 *
 * `/image <prompt>` is direct; `/image scene`, a focus keyword, or bare
 * `/image` is scene mode; `raw`/`text` are explicit direct aliases.
 */
export function parseImageCommand(text: string): ImageCommand | null {
  const trimmed = text.trim();
  // The command token must be exactly `/image` (so `/images` is plain text).
  const match = /^\/image(?:[ \t]+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (!rest) return { mode: "scene" };
  const [first, ...tail] = rest.split(/\s+/);
  const mode = first.toLowerCase();
  if (mode === "raw" || mode === "text") {
    const prompt = tail.join(" ").trim();
    return prompt ? { mode: "raw", prompt } : null;
  }
  if (mode === "scene") return sceneCommand(tail.join(" "));
  if (IMAGE_FOCUS.includes(mode)) return sceneCommand(tail.join(" "), mode);
  return { mode: "raw", prompt: rest };
}

/**
 * Matches the out-of-turn party command. `/party` (and `/party generate`)
 * commits the current tail and asks the party to react without a new prompt.
 */
export function parsePartyCommand(text: string): boolean {
  return /^\/party(?:\s+(?:generate|react|respond))?$/i.test(text.trim());
}

/** `/search [text]`: the UI-only quick history search panel. */
export function parseSearchCommand(text: string): { query: string } | null {
  const match = /^\/search(?:[ \t]+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return { query: (match[1] ?? "").trim() };
}

/**
 * `/db ...`: one metadata command. The server parses filters and the ordinal;
 * the client only recognizes the token so it is never queued as a chat prompt.
 */
export function parseDBCommand(text: string): { command: string } | null {
  const trimmed = text.trim();
  if (!/^\/db(?:\s|$)/i.test(trimmed)) return null;
  return { command: trimmed };
}

/** One composer submission after command parsing. */
export type PromptPlan =
  | { kind: "search"; query: string }
  | { kind: "image"; command: ImageCommand }
  | { kind: "party" }
  | { kind: "db"; command: string }
  | { kind: "chat"; text: string };

/**
 * Parses one composer submission once. Roll resolution happens first so the
 * queued text (and its de-dupe key) is final; `/search` is UI-only, `/image`
 * is a job, `/party` is an out-of-turn phase, and `/db` is metadata.
 */
export function planPrompt(text: string, random: () => number = Math.random): PromptPlan {
  const trimmed = text.trim();
  const rolled = resolveRollCommand(trimmed, random);
  if (rolled !== trimmed) return { kind: "chat", text: rolled };
  const search = parseSearchCommand(trimmed);
  if (search) return { kind: "search", query: search.query };
  const image = parseImageCommand(trimmed);
  if (image) return { kind: "image", command: image };
  if (parsePartyCommand(trimmed)) return { kind: "party" };
  const db = parseDBCommand(trimmed);
  if (db) return { kind: "db", command: db.command };
  return { kind: "chat", text: trimmed };
}

/**
 * Autocomplete matches for a command token still being typed. Returns [] once
 * the composer has a space (the arguments have started).
 */
export function commandSuggestions(text: string): PromptCommand[] {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/")) return [];
  if (/\s/.test(trimmed)) return [];
  const query = trimmed.slice(1).toLowerCase();
  return PROMPT_COMMANDS.filter((command) => {
    const tokens = command.insert
      .trim()
      .slice(1)
      .split(/\s+/)
      .concat(command.keywords ?? []);
    return (
      tokens.some((token) => token.startsWith(query)) ||
      command.summary.toLowerCase().includes(query)
    );
  });
}
