import { LitElement, html, css, nothing, type TemplateResult } from "lit";
import { sharedStyles } from "./styles";
import { toast } from "../../state/toast";
import {
  parseRichText,
  parseRichTextIncremental,
  type BlockNode,
  type InlineNode,
  type TableAlign,
} from "../../state/rich-text";

// Renders parsed chat text (never raw HTML) with roleplay-friendly styling.
export class RichText extends LitElement {
  static properties = {
    text: { type: String },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .prose {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .prose p,
      .prose h1,
      .prose h2,
      .prose h3,
      .prose h4,
      .prose h5,
      .prose h6,
      .prose blockquote,
      .prose ul,
      .prose ol,
      .prose pre,
      .prose table,
      .prose hr {
        margin: 0;
      }
      .prose ul,
      .prose ol,
      .prose table,
      .prose thead,
      .prose tbody,
      .prose tr,
      .prose th,
      .prose td {
        white-space: normal;
      }
      .blank {
        display: block;
      }
      h1,
      h2,
      h3,
      h4,
      h5,
      h6 {
        font-size: 1em;
        color: var(--accent);
        letter-spacing: 0.02em;
      }
      h1 {
        font-size: 1.15em;
      }
      h2 {
        font-size: 1.08em;
      }
      pre {
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
        overflow-x: auto;
        white-space: pre;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 0.94em;
      }
      code {
        background: rgba(255, 255, 255, 0.06);
        border-radius: 3px;
        padding: 0 3px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 0.94em;
      }
      pre code {
        background: none;
        padding: 0;
      }
      hr {
        border: none;
        border-top: 1px solid var(--border);
        margin: 8px 0;
      }
      blockquote {
        margin: 0 0 6px;
        padding: 2px 0 2px 8px;
        border-left: 2px solid var(--border);
        color: var(--muted);
      }
      ul,
      ol {
        margin: 0 0 6px;
        padding-left: 18px;
      }
      table {
        border-collapse: collapse;
        margin: 0 0 6px;
        font-size: 0.96em;
      }
      th,
      td {
        border: 1px solid var(--border);
        padding: 2px 8px;
        text-align: left;
        vertical-align: top;
      }
      th {
        background: rgba(255, 255, 255, 0.04);
        color: var(--fg);
      }
      .dialogue {
        color: var(--dialogue, #d9c48a);
      }
      .action {
        color: var(--action, var(--muted));
        font-style: italic;
      }
      .code-block {
        position: relative;
      }
      .code-block .copy {
        position: absolute;
        top: 4px;
        right: 4px;
        padding: 0 6px;
        font-size: calc(var(--font-hint) - 1px);
        line-height: 16px;
        color: var(--muted);
        background: var(--panel);
        opacity: 0.35;
      }
      .code-block:hover .copy,
      .code-block .copy:focus-visible {
        opacity: 1;
      }
      .empty {
        color: var(--muted);
      }
    `,
  ];

  declare text: string;
  private cacheSource = "";
  private cacheBlocks: BlockNode[] = [];

  constructor() {
    super();
    this.text = "";
  }

  private blocks(): BlockNode[] {
    if (this.text === this.cacheSource) return this.cacheBlocks;
    const incremental = parseRichTextIncremental(
      this.cacheSource,
      this.cacheBlocks,
      this.text,
    );
    this.cacheSource = this.text;
    this.cacheBlocks = incremental ?? parseRichText(this.text);
    return this.cacheBlocks;
  }

  private async copyCode(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      toast("code copied", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "copy failed", "error");
    }
  }

  private alignStyle(align: TableAlign[] | undefined, index: number): string {
    const value = align?.[index] ?? "";
    return value ? `text-align:${value}` : "";
  }

  private inline(nodes: InlineNode[]): unknown {
    return nodes.map((node) => {
      switch (node.kind) {
        case "text":
          return node.text;
        case "strong":
          return html`<strong>${this.inline(node.children)}</strong>`;
        case "em":
          return html`<em class="action">${this.inline(node.children)}</em>`;
        case "del":
          return html`<del>${this.inline(node.children)}</del>`;
        case "code":
          return html`<code>${node.text}</code>`;
        case "dialogue":
          return html`<span class="dialogue">${this.inline(node.children)}</span>`;
        default:
          return nothing;
      }
    });
  }

  private block(node: BlockNode): TemplateResult {
    switch (node.kind) {
      case "paragraph":
        return html`<p>${this.inline(node.children)}</p>`;
      case "heading": {
        const tag = `h${Math.min(6, Math.max(1, node.level))}` as
          | "h1"
          | "h2"
          | "h3"
          | "h4"
          | "h5"
          | "h6";
        return tag === "h1"
          ? html`<h1>${this.inline(node.children)}</h1>`
          : tag === "h2"
            ? html`<h2>${this.inline(node.children)}</h2>`
            : tag === "h3"
              ? html`<h3>${this.inline(node.children)}</h3>`
              : tag === "h4"
                ? html`<h4>${this.inline(node.children)}</h4>`
                : tag === "h5"
                  ? html`<h5>${this.inline(node.children)}</h5>`
                  : html`<h6>${this.inline(node.children)}</h6>`;
      }
      case "code":
        return html`<div class="code-block">
          <button class="copy" title="Copy code" @click=${() => void this.copyCode(node.text)}>copy</button>
          <pre><code>${node.text}</code></pre>
        </div>`;
      case "hr":
        return html`<hr />`;
      case "blank":
        return html`<div class="blank" style=${`height:${Math.max(1, node.lines) * 1.4}em`}></div>`;
      case "quote":
        return html`<blockquote>${node.children.map((child) => this.block(child))}</blockquote>`;
      case "list": {
        const items = node.items.map(
          (item) => html`<li>
            ${this.inline(item.children)}
            ${item.sub.length > 0 ? item.sub.map((child) => this.block(child)) : nothing}
          </li>`,
        );
        return node.ordered ? html`<ol>${items}</ol>` : html`<ul>${items}</ul>`;
      }
      case "table":
        return html`<table>
          <thead>
            <tr>${node.header.map(
              (cell, index) =>
                html`<th style=${this.alignStyle(node.align, index)}>${this.inline([
                  { kind: "text", text: cell },
                ])}</th>`,
            )}</tr>
          </thead>
          <tbody>
            ${node.rows.map(
              (row) =>
                html`<tr>${row.map(
                  (cell, index) =>
                    html`<td style=${this.alignStyle(node.align, index)}>${this.inline([
                      { kind: "text", text: cell },
                    ])}</td>`,
                )}</tr>`,
            )}
          </tbody>
        </table>`;
      default:
        return html``;
    }
  }

  render() {
    if (!this.text || !this.text.trim()) {
      return html`<div class="prose empty">No text.</div>`;
    }
    const blocks = this.blocks();
    return html`<div class="prose">${blocks.map((block) => this.block(block))}</div>`;
  }
}

customElements.define("rich-text", RichText);
