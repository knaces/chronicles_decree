import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { toast } from "../../state/toast";
import { downloadJson } from "../../state/download";
import { describeDiff, diffPrompts } from "../../state/prompt-diff";
import type { PayloadPreview } from "../../api/types";
import "../ui/ui-tabs";

type Tab = "body" | "messages" | "blocks" | "party";

const PAYLOAD_TABS = [
  { id: "body", label: "Request body" },
  { id: "messages", label: "Messages" },
  { id: "blocks", label: "Blocks" },
  { id: "party", label: "Party" },
];

/** Shorten a prefix hash for the metadata strip; the full hash stays in JSON. */
function shortPrefix(hash?: string): string {
  return hash ? hash.slice(0, 12) : "none";
}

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
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .tab-strip {
        display: flex;
        gap: var(--space-1);
        align-items: center;
      }
      pre {
        flex: 1;
        min-height: 160px;
        max-height: 58vh;
        overflow: auto;
        margin: 0;
        padding: var(--space-2);
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        font-family: Consolas, "Cascadia Mono", monospace;
        font-size: var(--font-hint);
        white-space: pre-wrap;
        word-break: break-word;
      }
      .warning {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .diffs {
        display: grid;
        gap: 2px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .diff {
        display: flex;
        gap: var(--space-2);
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
          kind: entry.kind,
          prefix_hash: entry.prefix_hash,
          total_tokens: entry.total_tokens,
          prompt_cache_key: entry.prompt_cache_key,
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
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    downloadJson(`chronicles-payload-${stamp}.json`, p);
    toast("payload downloaded", "success");
  }

  private partyDiffs() {
    const p = this.payload;
    if (!p?.party?.length) return [];
    return p.party.map((entry) => ({
      label: entry.label,
      kind: entry.kind ?? "party",
      prefix: shortPrefix(entry.prefix_hash),
      tokens: entry.total_tokens ?? 0,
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
        <span>${p.kind ?? "scene"} · ${p.blocks.length} block(s) · ${p.messages.length} message(s)</span>
        ${p.party?.length ? html`<span>${p.party.length} party prompt(s)</span>` : null}
        <span>${p.total_tokens ?? 0} tok · tail ${p.tail_tokens ?? 0} tok${p.budget_trimmed ? ` · trimmed ${p.budget_trimmed}` : ""}</span>
        <span>prefix ${shortPrefix(p.prefix_hash)}</span>
        ${p.prompt_cache_key ? html`<span>cache ${p.prompt_cache_key}</span>` : null}
        <span class="spacer"></span>
        <button @click=${this.copy}>copy</button>
        <button @click=${this.download}>download</button>
      </div>
      ${p.warning ? html`<div class="warning">${p.warning}</div>` : null}
      ${p.budget_over
        ? html`<div class="warning">prompt exceeds the context window even after trimming history</div>`
        : null}
      <div class="tab-strip">
        <ui-tabs
          .tabs=${PAYLOAD_TABS}
          .active=${this._tab}
          panel-prefix="payload-"
          @tab-change=${(event: CustomEvent<string>) => (this._tab = event.detail as Tab)}
        ></ui-tabs>
      </div>
      ${this._tab === "party" && this.partyDiffs().length
        ? html`<div class="diffs">
            ${this.partyDiffs().map(
              (entry) => html`<div class="diff">
                <span class="label">${entry.label}</span>
                <span>${entry.kind} · prefix ${entry.prefix} · ${entry.tokens} tok</span>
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
