// Slash menu and insertion (ui-composer-jobs.md C-4, spec 2.6/4.2).
// Opens on `/` at the start of the draft or after whitespace, lists the static
// command tokens then profile quick replies, and inserts at the caret. The
// textarea keeps focus: the list is `role="listbox"`, items prevent `mousedown`,
// and Enter/Tab insert without sending.
//
// Insertion replaces the typed `/token` and appends one space, preserving the
// rest of the draft. The retired whole-text replacement is the bug this fixes.

import type { ReactElement } from "react";
import { Paper } from "@mantine/core";
import type { CSSProperties } from "react";
import type { QuickReplyOption } from "./use-composer-data";

export interface SlashCommand {
  name: string;
  /** Token shown in the list (`/image`). */
  token: string;
  /** What the suggestion inserts (a token plus one trailing space). */
  insert: string;
  description: string;
  keywords?: readonly string[];
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    name: "image",
    token: "/image",
    insert: "/image ",
    description: "Generate an image directly from this prompt",
    keywords: ["direct"],
  },
  {
    name: "img",
    token: "/img",
    insert: "/img ",
    description: "Two-step image: the text model writes the prompt",
  },
  {
    name: "search",
    token: "/search",
    insert: "/search ",
    description: "Show the in-chat search panel",
    keywords: ["find", "history"],
  },
  {
    name: "party",
    token: "/party",
    insert: "/party ",
    description: "Ask the party to react out of turn",
  },
  {
    name: "db",
    token: "/db",
    insert: "/db ",
    description: "Read or write one committed turn's stored summary",
    keywords: ["summary", "metadata"],
  },
  {
    name: "roll",
    token: "/roll",
    insert: "/roll ",
    description: "Roll dice in front of your message",
    keywords: ["dice", "d20"],
  },
];

export const SLASH_QUICK_REPLY_LIMIT = 8;

export interface SlashItem {
  id: string;
  token: string;
  label: string;
  description: string;
  insert: string;
  source: "command" | "quick-reply";
}

export interface SlashToken {
  /** Start index of the `/token` in the draft. */
  start: number;
  /** End index (exclusive) of the token. */
  end: number;
  /** Text after the slash, used to filter the list. */
  query: string;
}

/**
 * The whitespace-delimited token around the caret, when it starts with `/`.
 * A caret inside the token replaces the whole token; a following space closes
 * the menu because the token no longer reaches the caret.
 */
export function findSlashToken(text: string, caret: number): SlashToken | null {
  const position = Math.max(0, Math.min(text.length, caret));
  let start = position;
  while (start > 0 && !/\s/.test(text[start - 1] ?? "")) start -= 1;
  let end = position;
  while (end < text.length && !/\s/.test(text[end] ?? "")) end += 1;
  const token = text.slice(start, end);
  if (!token.startsWith("/")) return null;
  return { start, end, query: text.slice(start, position).slice(1).toLowerCase() };
}

function commandMatches(command: SlashCommand, query: string): boolean {
  if (query === "") return true;
  if (command.name.startsWith(query)) return true;
  if (command.keywords?.some((keyword) => keyword.startsWith(query))) return true;
  return command.description.toLowerCase().includes(query);
}

function quickReplyMatches(reply: QuickReplyOption, query: string): boolean {
  if (query === "") return true;
  const shortcut = (reply.shortcut ?? "").replace(/^\//, "").toLowerCase();
  if (shortcut.startsWith(query)) return true;
  return reply.name.toLowerCase().includes(query);
}

/** Static commands first, then at most eight quick replies (C-4 order). */
export function buildSlashItems(
  query: string,
  quickReplies: readonly QuickReplyOption[],
): SlashItem[] {
  const items: SlashItem[] = [];
  for (const command of SLASH_COMMANDS) {
    if (!commandMatches(command, query)) continue;
    items.push({
      id: `cmd:${command.name}`,
      token: command.token,
      label: command.token,
      description: command.description,
      insert: command.insert,
      source: "command",
    });
  }
  let replies = 0;
  for (const reply of quickReplies) {
    if (replies >= SLASH_QUICK_REPLY_LIMIT) break;
    if (!quickReplyMatches(reply, query)) continue;
    replies += 1;
    items.push({
      id: `qr:${reply.name}`,
      token: reply.shortcut ?? reply.name,
      label: reply.name,
      description: reply.text,
      insert: reply.text,
      source: "quick-reply",
    });
  }
  return items;
}

/**
 * Replaces `[start, end)` with `insert` plus one space and returns the new
 * caret. The tail of the draft is preserved untouched.
 */
export function insertSuggestion(
  text: string,
  token: SlashToken,
  insert: string,
): { text: string; caret: number } {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const needsSpace = insert !== "" && !insert.endsWith(" ");
  const inserted = needsSpace ? `${insert} ` : insert;
  const tail = after.startsWith(" ") ? after.slice(1) : after;
  return { text: `${before}${inserted}${tail}`, caret: before.length + inserted.length };
}

export function slashOptionId(item: SlashItem): string {
  return `slash-option-${item.id.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

const LIST_STYLE: CSSProperties = {
  position: "absolute",
  left: 0,
  bottom: "calc(100% + var(--ui-space-1))",
  width: "min(32rem, 100%)",
  zIndex: 20,
  border: "1px solid var(--ui-border)",
  background: "var(--ui-panel)",
  padding: "var(--ui-space-1)",
};

const ITEM_STYLE: CSSProperties = {
  display: "flex",
  width: "100%",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: 2,
  border: "none",
  borderRadius: "var(--ui-radius-sm)",
  background: "transparent",
  color: "var(--ui-text)",
  padding: "var(--ui-space-1) var(--ui-space-2)",
  cursor: "pointer",
  textAlign: "left",
  fontFamily: "var(--ui-font)",
};

const ITEM_ACTIVE_STYLE: CSSProperties = {
  ...ITEM_STYLE,
  background: "var(--ui-accent-soft)",
};

const TOKEN_STYLE: CSSProperties = {
  fontSize: "var(--ui-font-label)",
  fontWeight: 600,
};

const DESCRIPTION_STYLE: CSSProperties = {
  fontSize: "var(--ui-font-hint)",
  color: "var(--ui-muted)",
};

export interface SlashMenuProps {
  items: SlashItem[];
  activeIndex: number;
  onPick(item: SlashItem): void;
  onHover?(index: number): void;
}

/** Presentation only; the textarea owns the keys and the active descendant. */
export function SlashMenu({
  items,
  activeIndex,
  onPick,
  onHover,
}: SlashMenuProps): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <Paper
      role="listbox"
      aria-label="Commands and quick replies"
      data-ui-surface="slash-menu"
      style={LIST_STYLE}
    >
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="option"
          id={slashOptionId(item)}
          aria-selected={index === activeIndex}
          // Keep the caret in the textarea: focus never leaves the input.
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover?.(index)}
          onClick={() => onPick(item)}
          style={index === activeIndex ? ITEM_ACTIVE_STYLE : ITEM_STYLE}
        >
          <span style={TOKEN_STYLE}>{item.label}</span>
          <span style={DESCRIPTION_STYLE}>{item.description}</span>
        </button>
      ))}
    </Paper>
  );
}
