// Minimal, safe rich-text parser for chat message rendering.
//
// Supports the subset roleplay text actually uses: HTML comments are
// removed, fenced/inline code, headings, rules, quotes, flat lists,
// pipe tables, bold/italic/strikethrough, and dialogue/action styling.
// Everything is rendered as Lit templates (escaped); raw HTML never runs.
//
// TODO(formatting): nested lists, table alignment, per-theme dialogue/action
// palettes, code copy, and streaming-safe incremental parsing (D-043).

export type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: InlineNode[] }
  | { kind: "em"; children: InlineNode[] }
  | { kind: "del"; children: InlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "dialogue"; children: InlineNode[] };

export type BlockNode =
  | { kind: "paragraph"; children: InlineNode[] }
  | { kind: "heading"; level: number; children: InlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "hr" }
  | { kind: "quote"; children: BlockNode[] }
  | { kind: "list"; ordered: boolean; items: InlineNode[][] }
  | { kind: "table"; header: string[]; rows: string[][] }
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
        nodes.push({ kind: "dialogue", children: parseInline(inner) });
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
const UL_RE = /^\s*[-*+]\s+(.*)$/;
const OL_RE = /^\s*\d+[.)]\s+(.*)$/;
const FENCE_RE = /^\s*```/;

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
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isPipeRow(lines[i])) {
        rows.push(splitCells(lines[i]));
        i++;
      }
      blocks.push({ kind: "table", header, rows });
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

    const ul = UL_RE.exec(line);
    const ol = OL_RE.exec(line);
    if (ul || ol) {
      const ordered = !ul;
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const current = ordered ? OL_RE.exec(lines[i]) : UL_RE.exec(lines[i]);
        if (!current) break;
        items.push(parseInline(current[1].trim()));
        i++;
      }
      blocks.push({ kind: "list", ordered, items });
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
        UL_RE.test(current) ||
        OL_RE.test(current) ||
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
