import { LitElement, html, css, type PropertyValues } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import {
  ACTIVITY_MAX,
  ACTIVITY_MIN,
  PARTY_MAX,
  PARTY_MIN,
  PROMPT_MAX,
  PROMPT_MIN,
  LAYOUT_DEFAULTS,
  layoutConfig,
  loadLayout,
  saveLayout,
} from "../../state/layout";
import "../ui/ui-splitter";
import "./chat-history";
import "./current-turn-panel";
import "./chat-search-panel";
import "./budget-bar";
import "./media-rail";
import "./activity-panel";
import "./prompt-bar";
import "./party-manager";

// Active-chat workspace: party rail (left), history + tail, composer,
// activity rail (right). Child components keep emitting their normal
// bubbling events; the shell listens on <chat-workspace> without this
// component re-dispatching them.
export class ChatWorkspace extends LitElement {
  static properties = {
    partyOpen: { type: Boolean },
    activityOpen: { type: Boolean },
    mediaCollapsed: { type: Boolean },
    _promptHeight: { state: true },
    _partyWidth: { state: true },
    _activityWidth: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        flex: 1;
        min-height: 0;
        display: flex;
        overflow: hidden;
        padding: 0 8px;
      }
      main {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: 1fr;
        gap: var(--space-2);
        overflow: hidden;
      }
      main.party-open {
        grid-template-columns: var(--party-w, 260px) 8px 1fr;
        gap: 0;
      }
      main.activity-open {
        grid-template-columns: 1fr 8px var(--activity-w, 260px);
        gap: 0;
      }
      main.party-open.activity-open {
        grid-template-columns: var(--party-w, 260px) 8px 1fr 8px var(--activity-w, 260px);
        gap: 0;
      }
      aside.party,
      aside.activity {
        display: none;
        min-height: 0;
      }
      main.party-open aside.party {
        display: block;
      }
      main.activity-open aside.activity {
        display: block;
        min-height: 0;
        overflow: hidden;
      }
      aside.activity activity-panel {
        height: 100%;
        min-height: 0;
      }
      .left {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      chat-history {
        flex: 1;
        min-height: 0;
      }
      current-turn-panel {
        flex: 0 1 auto;
        min-height: 0;
        margin-top: var(--space-2);
      }
      .budget-row {
        flex: 0 0 auto;
        padding: 4px 8px;
        border-bottom: 1px solid var(--border);
      }
      activity-box,
      prompt-bar {
        flex: 0 0 auto;
      }
      prompt-bar {
        height: var(--prompt-h, 150px);
      }
      .drawer-scrim,
      .drawer-close {
        display: none;
      }
      activity-box,
      prompt-bar {
        padding-left: 0;
        padding-right: 0;
      }
      ui-splitter {
        flex: 0 0 6px;
        align-self: stretch;
      }
      @media (max-width: 1100px) {
        main.party-open.activity-open {
          grid-template-columns:
            min(var(--party-w, 260px), 220px) 8px 1fr 8px
            min(var(--activity-w, 260px), 220px);
        }
      }
      @media (max-width: 900px) {
        main.activity-open,
        main.party-open.activity-open,
        main.party-open {
          grid-template-columns: 1fr;
        }
        .rail-splitter {
          display: none;
        }
        ui-splitter {
          display: none;
        }
        /* Rails become drawers instead of disappearing: the toolbar toggles
           stay usable and the connection selector/queue remain reachable. */
        main.party-open aside.party,
        main.activity-open aside.activity {
          position: fixed;
          top: 0;
          bottom: 0;
          z-index: 45;
          width: min(300px, 86vw);
          background: var(--bg);
          border: 1px solid var(--border);
          padding: var(--space-2);
          overflow-y: auto;
          box-shadow: 0 0 40px rgba(0, 0, 0, 0.45);
        }
        main.party-open aside.party {
          left: 0;
        }
        main.activity-open aside.activity {
          right: 0;
        }
        .drawer-scrim {
          display: block;
          position: fixed;
          inset: 0;
          z-index: 44;
          background: rgba(0, 0, 0, 0.52);
        }
        .drawer-close {
          display: block;
          position: sticky;
          top: 0;
          margin-left: auto;
          z-index: 1;
          width: 34px;
          height: 34px;
          border-radius: var(--radius-pill);
          background: var(--panel);
          border: 1px solid var(--border);
          color: var(--fg);
          font-size: 18px;
          line-height: 30px;
        }
        aside.party {
          padding-top: 6px;
        }
        aside.activity {
          padding-top: 6px;
        }
      }
      @media (max-width: 720px) {
        :host {
          padding: 0 4px;
        }
        .splitter {
          display: none;
        }
        prompt-bar {
          height: auto;
          min-height: 0;
        }
        .budget-row {
          padding: 3px 6px;
        }
      }
    `,
  ];

  declare partyOpen: boolean;
  declare activityOpen: boolean;
  declare mediaCollapsed: boolean;
  declare _promptHeight: number;
  declare _partyWidth: number;
  declare _activityWidth: number;
  private layoutTouched = false;
  private saveTimer?: number;
  private unsubscribeStore?: () => void;
  private lastBudget: unknown = null;

  constructor() {
    super();
    this.partyOpen = true;
    this.activityOpen = false;
    this.mediaCollapsed = false;
    const layout = layoutConfig();
    this._promptHeight = layout.promptHeight;
    this._partyWidth = layout.partyWidth;
    this._activityWidth = layout.activityWidth;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void loadLayout().then((layout) => {
      if (this.layoutTouched) return;
      this._promptHeight = layout.promptHeight;
      this._partyWidth = layout.partyWidth;
      this._activityWidth = layout.activityWidth;
    });
    // The budget bar lives above the history panel; re-render only when the
    // context payload (and therefore the bar) actually changes.
    this.unsubscribeStore = store.subscribe(() => {
      const budget = store.context?.budget ?? null;
      if (budget === this.lastBudget) return;
      this.lastBudget = budget;
      this.requestUpdate();
    });
  }

  disconnectedCallback(): void {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    super.disconnectedCallback();
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has("activityOpen") && this.activityOpen) {
      const panel = this.renderRoot.querySelector("activity-panel") as
        | (HTMLElement & { refresh?: () => Promise<void> })
        | null;
      void panel?.refresh?.();
    }
  }

  private setRailWidth(side: "party" | "activity", width: number): void {
    if (side === "party") {
      this._partyWidth = Math.min(PARTY_MAX, Math.max(PARTY_MIN, Math.round(width)));
    } else {
      this._activityWidth = Math.min(ACTIVITY_MAX, Math.max(ACTIVITY_MIN, Math.round(width)));
    }
  }

  private resizeRail(side: "party" | "activity", width: number): void {
    const current = side === "party" ? this._partyWidth : this._activityWidth;
    const next = Math.round(width);
    if (next === current) return;
    this.layoutTouched = true;
    this.setRailWidth(side, next);
    this.scheduleSave();
  }

  private resizePrompt(height: number): void {
    const next = Math.max(PROMPT_MIN, Math.min(PROMPT_MAX, Math.round(height)));
    if (next === this._promptHeight) return;
    this.layoutTouched = true;
    this._promptHeight = next;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = undefined;
      this.saveRailWidths();
    }, 300);
  }

  private saveRailWidths(): void {
    if (this.saveTimer) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    void saveLayout({
      partyWidth: this._partyWidth,
      activityWidth: this._activityWidth,
      promptHeight: this._promptHeight,
    });
  }

  /** Opens the inline search strip, optionally running a query. */
  showSearch(query = ""): void {
    const panel = this.renderRoot.querySelector("chat-search-panel") as
      | (HTMLElement & { show?: (value?: string) => void })
      | null;
    panel?.show?.(query);
  }

  render() {
    const classes = [this.partyOpen ? "party-open" : "", this.activityOpen ? "activity-open" : ""]
      .filter(Boolean)
      .join(" ");
    return html`
      <main
        class=${classes}
        style=${`--party-w:${this._partyWidth}px;--activity-w:${this._activityWidth}px`}
      >
        ${this.partyOpen
          ? html`
              <aside
                class="party"
                @pointerdown=${(e: PointerEvent) => this.startDrawerSwipe(e, "left")}
                @pointerup=${(e: PointerEvent) => this.endDrawerSwipe(e, "left")}
                @pointercancel=${() => (this.drawerSwipe = null)}
              >
                <button
                  type="button"
                  class="drawer-close"
                  aria-label="Close the party panel"
                  @click=${this.closeDrawers}
                >×</button>
                <party-manager></party-manager>
              </aside>
              <ui-splitter
                axis="x"
                .value=${this._partyWidth}
                .min=${PARTY_MIN}
                .max=${PARTY_MAX}
                .defaultValue=${LAYOUT_DEFAULTS.partyWidth}
                label="Resize the party rail"
                @resize=${(event: CustomEvent<number>) =>
                  this.resizeRail("party", event.detail)}
              ></ui-splitter>
            `
          : null}
        <div class="left">
          ${store.context?.budget
            ? html`<div class="budget-row">
                <budget-bar compact .budget=${store.context.budget}></budget-bar>
              </div>`
            : null}
          <chat-search-panel></chat-search-panel>
          <chat-history></chat-history>
          <current-turn-panel></current-turn-panel>
          <media-rail ?collapsed=${this.mediaCollapsed}></media-rail>
          <ui-splitter
            axis="y"
            invert
            .value=${this._promptHeight}
            .min=${PROMPT_MIN}
            .max=${PROMPT_MAX}
            .defaultValue=${LAYOUT_DEFAULTS.promptHeight}
            label="Resize the prompt"
            @resize=${(event: CustomEvent<number>) => this.resizePrompt(event.detail)}
          ></ui-splitter>
          <prompt-bar style=${`--prompt-h:${this._promptHeight}px`}></prompt-bar>
        </div>
        ${this.activityOpen
          ? html`
              <ui-splitter
                axis="x"
                invert
                .value=${this._activityWidth}
                .min=${ACTIVITY_MIN}
                .max=${ACTIVITY_MAX}
                .defaultValue=${LAYOUT_DEFAULTS.activityWidth}
                label="Resize the activity rail"
                @resize=${(event: CustomEvent<number>) =>
                  this.resizeRail("activity", event.detail)}
              ></ui-splitter>
              <aside
                class="activity"
                @pointerdown=${(e: PointerEvent) => this.startDrawerSwipe(e, "right")}
                @pointerup=${(e: PointerEvent) => this.endDrawerSwipe(e, "right")}
                @pointercancel=${() => (this.drawerSwipe = null)}
              >
                <button
                  type="button"
                  class="drawer-close"
                  aria-label="Close the activity panel"
                  @click=${this.closeDrawers}
                >×</button>
                <activity-panel></activity-panel>
              </aside>
            `
          : null}
      </main>
      ${this.partyOpen || this.activityOpen
        ? html`<div
            class="drawer-scrim"
            aria-hidden="true"
            @click=${this.closeDrawers}
          ></div>`
        : null}
    `;
  }

  /** Closes open rails; the shell owns their state. */
  private closeDrawers = (): void => {
    this.dispatchEvent(new CustomEvent("close-rails", { bubbles: true, composed: true }));
  };

  /** Horizontal drag origin for swipe-to-dismiss on a drawer. */
  private drawerSwipe: { x: number; y: number } | null = null;

  private startDrawerSwipe(e: PointerEvent, _side: "left" | "right"): void {
    if (e.pointerType === "mouse") return;
    this.drawerSwipe = { x: e.clientX, y: e.clientY };
  }

  /**
   * Swipe the left drawer right (or the right drawer left) to dismiss it.
   * Vertical movement is ignored so scrolling inside the drawer still works.
   */
  private endDrawerSwipe(e: PointerEvent, side: "left" | "right"): void {
    const start = this.drawerSwipe;
    this.drawerSwipe = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (side === "left" ? dx > 0 : dx < 0) this.closeDrawers();
  }
}

customElements.define("chat-workspace", ChatWorkspace);
