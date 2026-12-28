// Composer slash-command parsing, insertion, and client-side dice rolls.
// Pure functions (no stores/DOM) so they can be unit-tested in Node.

import type { CommandsResult, QuickReply } from '@/contracts/wire.generated';

export type ImageMode = 'scene' | 'focus' | 'raw';

export const IMAGE_MODES: readonly ImageMode[] = ['scene', 'focus', 'raw'];

export interface SlashCommandDef {
  name: string;
  aliases?: string[];
  summary: string;
  usage: string;
}

/** Composer commands offered in the slash menu (all fire-and-forget). */
export const SLASH_COMMANDS: readonly SlashCommandDef[] = [
  {
    name: 'image',
    aliases: ['img'],
    summary: 'Generate an image (scene, focus or raw mode)',
    usage: '/image [scene|focus|raw] <prompt>',
  },
  {
    name: 'party',
    summary: 'Generate an out-of-turn party response',
    usage: '/party',
  },
  {
    name: 'expression',
    summary: 'Set the picture shown for a reply',
    usage: '/expression [turn=<row id>] <name>|none',
  },
  {
    name: 'reword',
    summary: 'Let the rewording model write a reply again; the old text stays as a swipe',
    usage: '/reword [turn=<row id>] [<what to change>]',
  },
  {
    name: 'background',
    summary: 'Show a picture behind the chat, by its id or tags',
    usage: '/background <picture> [pick=random|<n>] [opacity=<1-100>] [fit=fill|fit|stretch] | none',
  },
  {
    name: 'scene',
    summary: 'Show the place of the story behind the chat; makes a picture when there is none',
    usage: '/scene [<place>] [new]',
  },
  {
    name: 'db',
    summary: 'Run a server metadata command on committed rows',
    usage: '/db <command> [args]',
  },
  {
    name: 'search',
    summary: 'Search this chat',
    usage: '/search [text]',
  },
  {
    name: 'roll',
    summary: 'Roll dice client-side and insert the result into the composer',
    usage: '/roll <NdM>[+K]',
  },
  {
    name: 'if',
    summary: 'Run a command when a condition holds',
    usage: '/if <condition> :: /<command> [;; /<next>] [:: /<other command>]',
  },
  {
    name: 'calc',
    summary: 'Show the result of an expression',
    usage: '/calc <expression>',
  },
  {
    name: 'store',
    summary: "Read or change the card's stored records",
    usage: '/store <ext_uid> <namespace> <entry> get|delete | set <json>',
  },
  {
    name: 'summary',
    summary: "Write a turn's summary",
    usage: '/summary <turnID> <text>',
  },
  {
    name: 'choices',
    summary: 'Set the answers offered under a reply',
    usage: '/choices [turn=<row id>] <first> | <second>|none',
  },
];

/** Server/rule-only commands documented in help but never offered or executed here. */
export const SERVER_ONLY_COMMANDS: readonly { name: string; note: string }[] = [
  {
    name: 'lastreply',
    note: 'Server/rule-only command; it cannot be run from the composer.',
  },
];

export interface ParsedSlash {
  raw: string;
  name: string;
  args: string;
}

/** Parse a composer draft that starts with `/name [args]` (trimmed). */
export function parseSlashInput(text: string): ParsedSlash | null {
  const trimmed = text.trim();
  const match = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const name = (match[1] ?? '').toLowerCase();
  if (!name) return null;
  return { raw: trimmed, name, args: (match[2] ?? '').trim() };
}

export function findCommandDef(name: string): SlashCommandDef | null {
  const lower = name.toLowerCase();
  for (const def of SLASH_COMMANDS) {
    if (def.name === lower) return def;
    if (def.aliases?.some((alias) => alias.toLowerCase() === lower)) return def;
  }
  return null;
}

export interface SlashContext {
  /** Index of the `/` in the draft text. */
  start: number;
  /** Caret index (end of the slash token). */
  end: number;
  /** Text typed after `/` (may be empty). */
  query: string;
}

/**
 * Find an active slash token at the caret: `/` at the start of the draft, a
 * line start, or after whitespace, followed by non-whitespace up to the caret.
 */
export function findSlashContext(text: string, caret: number): SlashContext | null {
  if (caret < 0 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const lineStart = before.lastIndexOf('\n') + 1;
  const line = before.slice(lineStart);
  const match = /(^|\s)\/([^\s]*)$/.exec(line);
  if (!match) return null;
  const leading = match[1] ?? '';
  const query = match[2] ?? '';
  const start = lineStart + (match.index ?? 0) + leading.length;
  return { start, end: caret, query };
}

/** Replace the slash token range with replacement text and return the new caret. */
export function applySlashInsertion(
  text: string,
  start: number,
  end: number,
  replacement: string,
): { text: string; caret: number } {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  const next = text.slice(0, safeStart) + replacement + text.slice(safeEnd);
  return { text: next, caret: safeStart + replacement.length };
}

/** Insert text at the caret range without completing a slash command. */
export function insertAtCaret(
  text: string,
  caretStart: number,
  caretEnd: number,
  insertion: string,
): { text: string; caret: number } {
  return applySlashInsertion(text, Math.max(0, caretStart), Math.max(0, caretEnd), insertion);
}

export interface SlashMenuItem {
  id: string;
  kind: 'command' | 'quickReply';
  /** Display label, e.g. `/image` or `/roll`. */
  label: string;
  detail: string;
  /** Command canonical name or quick-reply id. */
  target: string;
}

/**
 * Minimal quick-reply shape accepted by the slash palette: works with full
 * contract `QuickReply` rows and local/partial quick-reply entries.
 */
export type SlashQuickReply = Pick<QuickReply, 'id' | 'name' | 'text'> &
  Partial<Pick<QuickReply, 'shortcut' | 'category' | 'position'>>;

/** Names the server or the composer keeps for itself. */
const RESERVED_COMMANDS = new Set(['store', 'lastreply']);

/**
 * Commands the chat's card declares, from the extension definition envelopes.
 * Only a command with a `target` namespace runs; the first declaration of a
 * name wins, as on the server.
 */
export function declaredCommands(definitions: readonly unknown[]): SlashCommandDef[] {
  const out: SlashCommandDef[] = [];
  const seen = new Set<string>();
  for (const definition of definitions) {
    const commands = (definition as { commands?: unknown } | null)?.commands;
    if (!Array.isArray(commands)) continue;
    for (const command of commands as { name?: unknown; target?: unknown; description?: unknown }[]) {
      if (typeof command?.name !== 'string' || typeof command.target !== 'string') continue;
      const name = command.name.trim().toLowerCase();
      if (!name || !command.target || seen.has(name)) continue;
      if (RESERVED_COMMANDS.has(name) || findCommandDef(name)) continue;
      seen.add(name);
      out.push({
        name,
        summary:
          typeof command.description === 'string' && command.description
            ? command.description
            : `Read or change ${command.target}`,
        usage: `/${name} <entry> get|set|update|add|delete ...`,
      });
    }
  }
  return out;
}

/** Build filtered slash-menu items from commands + quick replies. */
export function buildSlashItems(
  query: string,
  quickReplies: readonly SlashQuickReply[],
  declared: readonly SlashCommandDef[] = [],
): SlashMenuItem[] {
  const needle = query.trim().toLowerCase();
  const items: SlashMenuItem[] = [];
  for (const def of [...SLASH_COMMANDS, ...declared]) {
    const names = [def.name, ...(def.aliases ?? [])].map((value) => value.toLowerCase());
    if (needle && !names.some((name) => name.startsWith(needle))) continue;
    items.push({
      id: `cmd:${def.name}`,
      kind: 'command',
      label: `/${def.name}`,
      detail: def.summary,
      target: def.name,
    });
  }
  const sortedReplies = [...quickReplies].sort((a, b) => {
    const ao = a.position ?? 0;
    const bo = b.position ?? 0;
    if (ao !== bo) return ao - bo;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  for (const reply of sortedReplies) {
    const shortcut = (reply.shortcut ?? '').replace(/^\//, '');
    if (!shortcut) continue;
    const haystack = `${shortcut} ${reply.name} ${reply.category ?? ''}`.toLowerCase();
    if (needle && !haystack.includes(needle)) continue;
    const preview = reply.text.replace(/\s+/g, ' ').trim();
    items.push({
      id: `qr:${reply.id}`,
      kind: 'quickReply',
      label: `/${shortcut}`,
      detail: `${reply.name}: ${preview.length > 60 ? `${preview.slice(0, 57)}...` : preview}`,
      target: reply.id,
    });
  }
  return items;
}

// --- `/image` argument parsing ----------------------------------------------

export interface ParsedImageArgs {
  mode: ImageMode;
  prompt: string;
  modeExplicit: boolean;
}

export function parseImageArgs(args: string): ParsedImageArgs {
  const trimmed = args.trim();
  if (!trimmed) return { mode: 'scene', prompt: '', modeExplicit: false };
  const parts = trimmed.split(/\s+/);
  const first = (parts[0] ?? '').toLowerCase();
  if ((IMAGE_MODES as readonly string[]).includes(first)) {
    return {
      mode: first as ImageMode,
      prompt: parts.slice(1).join(' ').trim(),
      modeExplicit: true,
    };
  }
  return { mode: 'scene', prompt: trimmed, modeExplicit: false };
}

// --- Client-side dice (`/roll NdM[+K]`) --------------------------------------

export interface DiceSpec {
  count: number;
  sides: number;
  modifier: number;
}

export type RollOutcome =
  | { ok: true; total: number; notation: string; rolls: number[]; modifier: number; text: string }
  | { ok: false; error: string };

const ROLL_ERROR = 'Invalid dice expression. Use NdM[+K], e.g. 2d6 or 1d20+3.';

/** Parse `NdM[+K]` (count optional, modifier optional and signed). */
export function parseDiceExpression(expr: string): DiceSpec | null {
  const match = /^\s*(\d*)d(\d+)\s*(?:([+-])\s*(\d+))?\s*$/i.exec(expr ?? '');
  if (!match) return null;
  const count = match[1] ? Number.parseInt(match[1], 10) : 1;
  const sides = Number.parseInt(match[2] ?? '', 10);
  const sign = match[3] === '-' ? -1 : 1;
  const mod = match[4] ? Number.parseInt(match[4], 10) : 0;
  if (!Number.isFinite(count) || count < 1 || count > 100) return null;
  if (!Number.isFinite(sides) || sides < 2 || sides > 1000) return null;
  const modifier = sign * mod;
  if (!Number.isFinite(modifier) || Math.abs(modifier) > 10000) return null;
  return { count, sides, modifier };
}

export function formatDiceNotation(spec: DiceSpec): string {
  const base = `${spec.count}d${spec.sides}`;
  if (spec.modifier === 0) return base;
  return spec.modifier > 0 ? `${base}+${spec.modifier}` : `${base}${spec.modifier}`;
}

/** Roll dice with an injectable RNG (returns [0, 1)) for deterministic tests. */
export function rollDice(expr: string, rng: () => number = Math.random): RollOutcome {
  const spec = parseDiceExpression(expr);
  if (!spec) return { ok: false, error: ROLL_ERROR };
  const rolls: number[] = [];
  let sum = 0;
  for (let i = 0; i < spec.count; i++) {
    const raw = rng();
    const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999) : 0;
    const value = Math.floor(clamped * spec.sides) + 1;
    rolls.push(value);
    sum += value;
  }
  const total = sum + spec.modifier;
  const notation = formatDiceNotation(spec);
  return {
    ok: true,
    total,
    notation,
    rolls,
    modifier: spec.modifier,
    text: `[roll ${notation}: ${total}]`,
  };
}

/** Render and restore markdown-free roll text for the composer. */
export function resolveRollText(expr: string, rng: () => number = Math.random): string | null {
  const outcome = rollDice(expr, rng);
  return outcome.ok ? outcome.text : null;
}

// --- Command results --------------------------------------------------------

const COMMAND_RESULT_FALLBACKS: Record<string, string> = {
  row_change: 'Row updated',
  summary_write: 'Summary updated',
  job_start: 'Job started',
  toast: 'Command completed',
  ui_only: 'Command completed',
};

export function describeCommandResult(result: CommandsResult | null): {
  ok: boolean;
  text: string;
} {
  if (!result) return { ok: false, text: 'No command result' };
  const message = (result.message ?? '').trim();
  if (message) return { ok: true, text: message };
  if (result.data !== undefined) {
    try {
      return { ok: true, text: JSON.stringify(result.data, null, 2) };
    } catch {
      return { ok: true, text: String(result.data) };
    }
  }
  const fallback = COMMAND_RESULT_FALLBACKS[result.kind];
  if (fallback) return { ok: true, text: fallback };
  return { ok: true, text: 'Command completed' };
}
