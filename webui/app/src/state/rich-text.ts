// Minimal, safe rich-text parser for chat message rendering.
//
// Supports the subset roleplay text actually uses: HTML comments are
// removed, fenced/inline code, headings, rules, quotes, flat lists,
// pipe tables, bold/italic/strikethrough, and dialogue/action styling.
// Everything is rendered as Lit templates (escaped); raw HTML never runs.

export type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: InlineNode[] }
  | { kind: "em"; children: InlineNode[] }
  | { kind: "del"; children: InlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "dialogue"; children: InlineNode[] };

export type TableAlign = "" | "left" | "center" | "right";

export interface ListItemNode {
  children: InlineNode[];
  sub: BlockNode[];
}

export type BlockNode =
  | { kind: "paragraph"; children: InlineNode[] }
  | { kind: "heading"; level: number; children: InlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "hr" }
  | { kind: "quote"; children: BlockNode[] }
  | { kind: "list"; ordered: boolean; items: ListItemNode[] }
  | { kind: "table"; header: string[]; align: TableAlign[]; rows: string[][] }
  | { kind: "blank"; lines: number };

/** Removes HTML comments (single or multi-line) from display text. */
export function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/<!--[\s\S]*$/g, "");
}

const INLINE_RULES: Array<{
  kind: "strong" | "em" | "del" | "code" | "dialogue";
  re: RegExp;
}> = [
  { kind: "code", re: /^`([^`\n]+)`/ },
  { kind: "strong", re: /^\*\*([\s\S]+?)\*\*/ },
  { kind: "del", re: /^~~([\s\S]+?)~~/ },
  { kind: "em", re: /^\*([^*\n]+)\*/ },
  { kind: "em", re: /^_([^_\n]+)_/ },
  { kind: "dialogue", re: /^"([^"\n]+)"/ },
  { kind: "dialogue", re: /^“([^”\n]+)”/ },
];

/** Parses inline emphasis/code/dialogue runs. */
export function parseInline(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let text = "";
  let i = 0;
  const flush = () => {
    if (text) {
      nodes.push({ kind: "text", text });
      text = "";
    }
  };
  while (i < input.length) {
    const rest = input.slice(i);
    let matched = false;
    for (const rule of INLINE_RULES) {
      const m = rule.re.exec(rest);
      if (!m) continue;
      flush();
      const inner = m[1] ?? "";
      if (rule.kind === "code") {
        nodes.push({ kind: "code", text: inner });
      } else if (rule.kind === "dialogue") {
        // Quotes are dialogue content, not formatting delimiters: keep the
        // original opening/closing characters around the styled text.
        nodes.push({
          kind: "dialogue",
          children: [
            { kind: "text", text: m[0][0] },
            ...parseInline(inner),
            { kind: "text", text: m[0][m[0].length - 1] },
          ],
        });
      } else {
        nodes.push({ kind: rule.kind, children: parseInline(inner) });
      }
      i += m[0].length;
      matched = true;
      break;
    }
    if (matched) continue;
    text += input[i];
    i++;
  }
  flush();
  return nodes;
}

function isPipeRow(line: string): boolean {
  const t = line.trim();
  return t.length > 1 && t.startsWith("|") && t.endsWith("|") && (t.match(/\|/g)?.length ?? 0) >= 2;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes("-")) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(t);
}

function splitCells(line: string): string[] {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return t.split("|").map((cell) => cell.trim());
}

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE_RE = /^\s*```/;

interface RawListItem {
  indent: number;
  ordered: boolean;
  text: string;
}

interface ListFrame {
  indent: number;
  node: Extract<BlockNode, { kind: "list" }>;
  last: ListItemNode | null;
}

function rawListItem(line: string): RawListItem | null {
  const match = LIST_RE.exec(line);
  if (!match) return null;
  return {
    indent: match[1].replace(/\t/g, "  ").length,
    ordered: /\d/.test(match[2]),
    text: match[3].trim(),
  };
}

/** Builds a nested list tree from indentation levels. */
function buildList(raw: RawListItem[]): BlockNode {
  const root: ListFrame = {
    indent: raw[0].indent,
    node: { kind: "list", ordered: raw[0].ordered, items: [] },
    last: null,
  };
  const stack: ListFrame[] = [root];
  for (const entry of raw) {
    while (stack.length > 1 && entry.indent < stack[stack.length - 1].indent) {
      stack.pop();
    }
    let top = stack[stack.length - 1];
    if (entry.indent > top.indent) {
      const nested: ListFrame = {
        indent: entry.indent,
        node: { kind: "list", ordered: entry.ordered, items: [] },
        last: null,
      };
      if (top.last) top.last.sub.push(nested.node);
      stack.push(nested);
      top = nested;
    }
    const item: ListItemNode = { children: parseInline(entry.text), sub: [] };
    top.node.items.push(item);
    top.last = item;
  }
  return root.node;
}

function tableAlignments(separator: string): TableAlign[] {
  return splitCells(separator).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  });
}

/** Parses message text into block nodes in one pass. */
export function parseRichText(input: string): BlockNode[] {
  const text = stripComments(input ?? "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      let blanks = 0;
      while (i < lines.length && !lines[i].trim()) {
        blanks++;
        i++;
      }
      // Keep internal blank runs (source spacing); drop trailing ones.
      if (blocks.length > 0 && i < lines.length) {
        blocks.push({ kind: "blank", lines: blanks });
      }
      continue;
    }

    if (FENCE_RE.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // closing fence
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        children: parseInline(heading[2].trim()),
      });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    if (isPipeRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitCells(line);
      const align = tableAlignments(lines[i + 1]);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isPipeRow(lines[i])) {
        rows.push(splitCells(lines[i]));
        i++;
      }
      blocks.push({ kind: "table", header, align, rows });
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const m = QUOTE_RE.exec(lines[i]);
        if (!m) break;
        body.push(m[1]);
        i++;
      }
      blocks.push({ kind: "quote", children: parseRichText(body.join("\n")) });
      continue;
    }

    const listItem = rawListItem(line);
    if (listItem) {
      const base = listItem.indent;
      const raw: RawListItem[] = [];
      while (i < lines.length) {
        const current = rawListItem(lines[i]);
        if (!current || current.indent < base) break;
        if (current.indent === base && current.ordered !== listItem.ordered) break;
        raw.push(current);
        i++;
      }
      blocks.push(buildList(raw));
      continue;
    }

    // Paragraph: contiguous plain lines keep their hard line breaks.
    const paragraph: string[] = [];
    while (i < lines.length) {
      const current = lines[i];
      if (!current.trim()) break;
      if (
        FENCE_RE.test(current) ||
        HEADING_RE.test(current) ||
        HR_RE.test(current) ||
        QUOTE_RE.test(current) ||
        rawListItem(current) !== null ||
        (isPipeRow(current) && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paragraph.push(current);
      i++;
    }
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", children: parseInline(paragraph.join("\n")) });
    } else {
      // Never stall on a line no rule consumed.
      paragraph.push(lines[i]);
      i++;
      blocks.push({ kind: "paragraph", children: parseInline(paragraph.join("\n")) });
    }
  }
  return blocks;
}

/**
 * Streaming helper: reuses the parsed prefix when text only grew at a safe
 * boundary (blank line outside an open code fence). Returns null when the
 * caller must do a full parse.
 */
export function parseRichTextIncremental(
  previousText: string,
  previousBlocks: BlockNode[],
  nextText: string,
): BlockNode[] | null {
  if (!previousText || !nextText.startsWith(previousText)) return null;
  let trailing = 0;
  while (trailing < previousText.length && previousText[previousText.length - 1 - trailing] === "\n") {
    trailing++;
  }
  // Need at least one complete blank line as a stable block boundary.
  if (trailing < 2) return null;
  const fences = previousText
    .split("\n")
    .filter((line) => FENCE_RE.test(line)).length;
  if (fences % 2 !== 0) return null;
  const suffix = nextText.slice(previousText.length);
  if (!suffix) return previousBlocks;
  const suffixBlocks = parseRichText(suffix);
  if (suffixBlocks.length === 0) return null;
  return [
    ...previousBlocks,
    { kind: "blank", lines: trailing - 1 },
    ...suffixBlocks,
  ];
}
