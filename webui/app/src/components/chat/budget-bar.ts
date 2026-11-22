import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { formatTokens } from "../../state/context";
import type { BudgetReport } from "../../api/types";

interface Segment {
  key: string;
  label: string;
  tokens: number;
  className: string;
  title: string;
}

// D-080 segmented context bar: the same numbers the engine planned, in
// priority order (hard blocks first, then the AT buckets). The UI never
// recomputes the budget; it renders the payload report.
export class BudgetBar extends LitElement {
  static properties = {
    budget: { attribute: false },
    compact: { type: Boolean },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-1);
        font-size: var(--font-hint);
      }
      .track {
        display: flex;
        height: 10px;
        border-radius: var(--radius-pill);
        overflow: hidden;
        background: var(--bg);
        border: 1px solid var(--border);
      }
      :host([compact]) .track {
        height: 6px;
      }
      .seg {
        height: 100%;
        min-width: 0;
      }
      .seg.instruct { background: #7c9cff; }
      .seg.current { background: #a78bfa; }
      .seg.recent { background: #38bdf8; }
      .seg.lore { background: #f59e0b; }
      .seg.verbatim { background: #34d399; }
      .seg.compression { background: #10b981; }
      .seg.summary { background: #6ee7b7; }
      .seg.reserved {
        background: repeating-linear-gradient(
          45deg,
          rgba(148, 163, 184, 0.45) 0 4px,
          rgba(148, 163, 184, 0.15) 4px 8px
        );
      }
      .seg.free { background: transparent; }
      .legend {
        display: flex;
        flex-wrap: wrap;
        gap: 3px 10px;
        color: var(--muted);
      }
      .legend span {
        white-space: nowrap;
      }
      .legend b {
        font-weight: 600;
        color: var(--text);
      }
      .warn {
        color: var(--danger);
      }
      /* Phone summary: the bar plus the total line; the per-segment legend
         returns in the activity panel/context inspector on a wider screen. */
      @media (max-width: 640px) {
        :host {
          gap: 2px;
        }
        .legend {
          flex-wrap: nowrap;
          overflow: hidden;
          white-space: nowrap;
        }
        .legend > span:not(.total) {
          display: none;
        }
      }
    `,
  ];

  declare budget: BudgetReport | null;
  declare compact: boolean;

  constructor() {
    super();
    this.budget = null;
    this.compact = false;
  }

  render() {
    const budget = this.budget;
    if (!budget) return html`<div class="legend">no budget report</div>`;
    const mcw = Math.max(1, budget.mcw || 0);
    const hard = budget.hard;
    const used = budget.used;
    const targets = budget.targets;
    const reserved = targets.reserved ?? 0;
    const segments: Segment[] = [
      {
        key: "instruct",
        label: "INSTRUCT",
        tokens: hard.instruct,
        className: "instruct",
        title: `Instructions + state ${formatTokens(hard.instruct)}${hard.state ? ` (state ${formatTokens(hard.state)})` : ""}`,
      },
      {
        key: "current",
        label: "CT",
        tokens: hard.current_turn,
        className: "current",
        title: `Current turn reserve ${formatTokens(hard.current_turn)}`,
      },
      {
        key: "recent",
        label: "MRT",
        tokens: hard.recent,
        className: "recent",
        title: `Most recent turns ${formatTokens(hard.recent)}`,
      },
      {
        key: "lore",
        label: "LB",
        tokens: hard.lore,
        className: "lore",
        title: `Lore actual ${formatTokens(hard.lore)} of ${formatTokens(budget.lore_budget ?? 0)} ceiling`,
      },
      {
        key: "verbatim",
        label: "V",
        tokens: used.verbatim,
        className: "verbatim",
        title: `Verbatim ${formatTokens(used.verbatim)} of ${formatTokens(targets.verbatim)}`,
      },
      {
        key: "compression",
        label: "C",
        tokens: used.compression,
        className: "compression",
        title: `Compression ${formatTokens(used.compression)} of ${formatTokens(targets.compression)}`,
      },
      {
        key: "summary",
        label: "S",
        tokens: used.summary,
        className: "summary",
        title: `Summary ${formatTokens(used.summary)} of ${formatTokens(targets.summary)}`,
      },
      {
        key: "reserved",
        label: "R",
        tokens: reserved,
        className: "reserved",
        title: `Append headroom ${formatTokens(reserved)}`,
      },
    ];
    const charged = segments.reduce((sum, seg) => sum + seg.tokens, 0);
    const free = Math.max(0, mcw - charged);
    const width = (tokens: number) => `${Math.min(100, (tokens / mcw) * 100)}%`;
    const warnings = budget.warnings ?? [];
    return html`
      <div class="track" title=${`${formatTokens(charged)} / ${formatTokens(mcw)} tokens`}>
        ${segments
          .filter((seg) => seg.tokens > 0)
          .map(
            (seg) =>
              html`<div
                class="seg ${seg.className}"
                style=${`width:${width(seg.tokens)}`}
                title=${seg.title}
              ></div>`,
          )}
        ${free > 0
          ? html`<div class="seg free" style=${`width:${width(free)}`} title=${`free ${formatTokens(free)}`}></div>`
          : null}
      </div>
      <div class="legend">
        ${segments
          .filter((seg) => seg.tokens > 0)
          .map(
            (seg) => html`<span title=${seg.title}><b>${seg.label}</b> ${formatTokens(seg.tokens)}</span>`,
          )}
        <span class="total">${formatTokens(charged)} / ${formatTokens(mcw)} · ${
          budget.mode === "advanced" ? `advanced${budget.preset ? `/${budget.preset}` : ""}` : "simple"
        }${budget.compression ? ` · ${budget.compression}` : ""}</span>
      </div>
      ${warnings.length
        ? html`<div class="warn">${warnings.join(" · ")}</div>`
        : null}
    `;
  }
}

customElements.define("budget-bar", BudgetBar);
