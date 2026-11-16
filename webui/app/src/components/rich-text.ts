import { LitElement, html, css, nothing, type TemplateResult } from "lit";
import { sharedStyles } from "./styles";
import {
  parseRichText,
  type BlockNode,
  type InlineNode,
} from "../state/rich-text";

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
        border-radius: 6px;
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
        color: var(--muted);
        font-style: italic;
      }
      .empty {
        color: var(--muted);
      }
    `,
  ];

  declare text: string;

  constructor() {
    super();
    this.text = "";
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
        return html`<pre><code>${node.text}</code></pre>`;
      case "hr":
        return html`<hr />`;
      case "blank":
        return html`<div class="blank" style=${`height:${Math.max(1, node.lines) * 1.4}em`}></div>`;
      case "quote":
        return html`<blockquote>${node.children.map((child) => this.block(child))}</blockquote>`;
      case "list":
        return node.ordered
          ? html`<ol>${node.items.map((item) => html`<li>${this.inline(item)}</li>`)}</ol>`
          : html`<ul>${node.items.map((item) => html`<li>${this.inline(item)}</li>`)}</ul>`;
      case "table":
        return html`<table>
          <thead>
            <tr>${node.header.map((cell) => html`<th>${this.inline([{ kind: "text", text: cell }])}</th>`)}</tr>
          </thead>
          <tbody>
            ${node.rows.map(
              (row) => html`<tr>${row.map((cell) => html`<td>${this.inline([{ kind: "text", text: cell }])}</td>`)}</tr>`,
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
    const blocks = parseRichText(this.text);
    return html`<div class="prose">${blocks.map((block) => this.block(block))}</div>`;
  }
}

customElements.define("rich-text", RichText);
