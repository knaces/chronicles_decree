import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { toast } from "../state/toast";
import { describeDiff, diffPrompts } from "../state/prompt-diff";
import type { PayloadPreview } from "../api/types";

type Tab = "body" | "messages" | "blocks" | "party";

// Read-only payload inspector used by the debug tab and the pre-send modal.
export class PayloadViewer extends LitElement {
  static properties = {
    payload: { attribute: false },
    _tab: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        gap: 6px;
      }
      .meta {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        font-size: 11px;
        color: var(--muted);
      }
      .tabs {
        display: flex;
        gap: 4px;
        align-items: center;
      }
      .tabs button.active {
        border-color: var(--accent);
        color: var(--accent);
      }
      .spacer {
        flex: 1;
      }
      pre {
        flex: 1;
        min-height: 160px;
        max-height: 58vh;
        overflow: auto;
        margin: 0;
        padding: 8px;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 6px;
        font-family: Consolas, "Cascadia Mono", monospace;
        font-size: 11px;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .warning {
        color: var(--danger);
        font-size: 12px;
      }
      .diffs {
        display: grid;
        gap: 2px;
        font-size: 11px;
        color: var(--muted);
      }
      .diff {
        display: flex;
        gap: 8px;
        align-items: baseline;
        flex-wrap: wrap;
      }
      .diff .label {
        color: var(--fg);
        min-width: 140px;
      }
      .diff .chars {
        margin-left: auto;
      }
    `,
  ];

  declare payload: PayloadPreview | null;
  declare _tab: Tab;

  constructor() {
    super();
    this.payload = null;
    this._tab = "body";
  }

  private text(): string {
    const p = this.payload;
    if (!p) return "";
    if (this._tab === "blocks") return JSON.stringify(p.blocks ?? [], null, 2);
    if (this._tab === "messages") return JSON.stringify(p.messages ?? [], null, 2);
    if (this._tab === "party") {
      return JSON.stringify(
        (p.party ?? []).map((entry) => ({
          label: entry.label,
          member: entry.member,
          messages: entry.messages,
        })),
        null,
        2,
      );
    }
    return JSON.stringify(p.body ?? null, null, 2);
  }

  private async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.text());
      toast("payload copied", "success");
    } catch {
      toast("clipboard unavailable", "error");
    }
  }

  /** Downloads the whole preview (all tabs), not just the visible tab. */
  private download(): void {
    const p = this.payload;
    if (!p) return;
    const blob = new Blob([JSON.stringify(p, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    a.href = url;
    a.download = `chronicles-payload-${stamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast("payload downloaded", "success");
  }

  private partyDiffs() {
    const p = this.payload;
    if (!p?.party?.length) return [];
    return p.party.map((entry) => ({
      label: entry.label,
      diff: diffPrompts(p.messages ?? [], entry.messages ?? []),
    }));
  }

  render() {
    const p = this.payload;
    if (!p) return html`<span class="meta">No payload preview yet.</span>`;
    return html`
      <div class="meta">
        <span>${p.provider ?? "no provider"}</span>
        <span>${p.model ?? "no model"}</span>
        <span>stream: ${p.stream ? "on" : "off"}</span>
        <span>${p.blocks.length} block(s) · ${p.messages.length} message(s)</span>
        ${p.party?.length ? html`<span>${p.party.length} party prompt(s)</span>` : null}
        <span>tail ${p.tail_tokens ?? 0} tok${p.budget_trimmed ? ` · trimmed ${p.budget_trimmed}` : ""}</span>
        <span class="spacer"></span>
        <button @click=${this.copy}>copy</button>
        <button @click=${this.download}>download</button>
      </div>
      ${p.warning ? html`<div class="warning">${p.warning}</div>` : null}
      ${p.budget_over
        ? html`<div class="warning">prompt exceeds the context window even after trimming history</div>`
        : null}
      <div class="tabs">
        <button class=${this._tab === "body" ? "active" : ""} @click=${() => (this._tab = "body")}>Request body</button>
        <button class=${this._tab === "messages" ? "active" : ""} @click=${() => (this._tab = "messages")}>Messages</button>
        <button class=${this._tab === "blocks" ? "active" : ""} @click=${() => (this._tab = "blocks")}>Blocks</button>
        <button class=${this._tab === "party" ? "active" : ""} @click=${() => (this._tab = "party")}>Party</button>
      </div>
      ${this._tab === "party" && this.partyDiffs().length
        ? html`<div class="diffs">
            ${this.partyDiffs().map(
              (entry) => html`<div class="diff">
                <span class="label">${entry.label}</span>
                <span>${describeDiff(entry.diff)}</span>
                <span class="chars">${entry.diff.sharedChars} chars shared</span>
              </div>`,
            )}
          </div>`
        : null}
      <pre>${this.text()}</pre>
      <span class="meta">Auth headers and secrets are never included.</span>
    `;
  }
}

customElements.define("payload-viewer", PayloadViewer);
