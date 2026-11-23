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
  layoutConfig,
  loadLayout,
  railKeyWidth,
  saveLayout,
} from "../../state/layout";
import "./chat-history";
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
      .splitter {
        flex: 0 0 6px;
        cursor: ns-resize;
        touch-action: none;
        user-select: none;
        border: 1px solid #333;
        background: transparent;
      }
      .splitter:hover {
        border-color: var(--accent);
      }
      .rail-splitter {
        position: relative;
        cursor: ew-resize;
        touch-action: none;
        user-select: none;
        background: transparent;
        align-self: stretch;
        min-height: 0;
        transition: background 0.15s;
      }
      .rail-splitter:hover {
        background: rgba(124, 156, 255, 0.07);
      }
      .rail-splitter::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 3px;
        width: 2px;
        border-radius: 1px;
        background: var(--border-strong);
      }
      .rail-splitter::after {
        content: "";
        position: absolute;
        top: 50%;
        left: 2px;
        width: 4px;
        height: 24px;
        transform: translateY(-50%);
        border-radius: 2px;
        opacity: 0.85;
        background-image: radial-gradient(var(--muted) 1px, transparent 1px);
        background-size: 4px 4px;
      }
      .rail-splitter:hover::before,
      .rail-splitter:focus-visible::before {
        background: var(--accent);
      }
      .rail-splitter:hover::after,
      .rail-splitter:focus-visible::after {
        opacity: 1;
        background-image: radial-gradient(var(--accent) 1px, transparent 1px);
      }
      .rail-splitter:focus-visible {
        outline: none;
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
  /** Active splitter drag cleanup (listeners + body selection). */
  private dragCleanup: (() => void) | null = null;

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
    this.dragCleanup?.();
    this.dragCleanup = null;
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

  private startRailResize(event: PointerEvent, side: "party" | "activity"): void {
    event.preventDefault();
    this.layoutTouched = true;
    this.dragCleanup?.();
    const startX = event.clientX;
    const startWidth = side === "party" ? this._partyWidth : this._activityWidth;
    const previousSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    const onMove = (move: PointerEvent) => {
      const delta = move.clientX - startX;
      this.setRailWidth(side, side === "party" ? startWidth + delta : startWidth - delta);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = previousSelect;
      if (this.dragCleanup === stop) this.dragCleanup = null;
    };
    const onUp = () => {
      stop();
      this.saveRailWidths();
    };
    this.dragCleanup = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /** Arrow keys move the divider; Home/End jump to the bounds. */
  private onRailKey(event: KeyboardEvent, side: "party" | "activity"): void {
    const current = side === "party" ? this._partyWidth : this._activityWidth;
    const next = railKeyWidth(side, event.key, current);
    if (next === null) return;
    event.preventDefault();
    this.layoutTouched = true;
    this.setRailWidth(side, next);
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

  private startPromptResize(event: PointerEvent): void {
    event.preventDefault();
    this.layoutTouched = true;
    this.dragCleanup?.();
    const startY = event.clientY;
    const startHeight = this._promptHeight;
    const previousSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    const onMove = (move: PointerEvent) => {
      const next = startHeight - (move.clientY - startY);
      this._promptHeight = Math.max(PROMPT_MIN, Math.min(PROMPT_MAX, Math.round(next)));
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.userSelect = previousSelect;
      if (this.dragCleanup === stop) this.dragCleanup = null;
    };
    const onUp = () => {
      stop();
      this.saveRailWidths();
    };
    this.dragCleanup = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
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
              <div
                class="rail-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the party rail"
                aria-valuemin=${PARTY_MIN}
                aria-valuemax=${PARTY_MAX}
                aria-valuenow=${this._partyWidth}
                tabindex="0"
                title="drag or use arrow keys to resize the party rail"
                @pointerdown=${(e: PointerEvent) => this.startRailResize(e, "party")}
                @keydown=${(e: KeyboardEvent) => this.onRailKey(e, "party")}
              ></div>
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
          <media-rail ?collapsed=${this.mediaCollapsed}></media-rail>
          <div class="splitter" title="drag to resize prompt" @pointerdown=${this.startPromptResize}></div>
          <prompt-bar style=${`--prompt-h:${this._promptHeight}px`}></prompt-bar>
        </div>
        ${this.activityOpen
          ? html`
              <div
                class="rail-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the activity rail"
                aria-valuemin=${ACTIVITY_MIN}
                aria-valuemax=${ACTIVITY_MAX}
                aria-valuenow=${this._activityWidth}
                tabindex="0"
                title="drag or use arrow keys to resize the activity rail"
                @pointerdown=${(e: PointerEvent) => this.startRailResize(e, "activity")}
                @keydown=${(e: KeyboardEvent) => this.onRailKey(e, "activity")}
              ></div>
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
