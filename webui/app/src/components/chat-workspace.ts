import { LitElement, html, css, type PropertyValues } from "lit";
import { sharedStyles } from "./styles";
import "./chat-history";
import "./media-rail";
import "./chat-connection";
import "./activity-box";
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
        gap: 8px;
        overflow: hidden;
      }
      main.party-open {
        grid-template-columns: 260px 1fr;
      }
      main.activity-open {
        grid-template-columns: 1fr 260px;
      }
      main.party-open.activity-open {
        grid-template-columns: 260px 1fr 260px;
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
        display: flex;
        flex-direction: column;
        gap: 8px;
        overflow-y: auto;
        overscroll-behavior: contain;
      }
      aside.activity chat-connection {
        flex: 0 0 auto;
        width: 100%;
      }
      aside.activity activity-box {
        flex: 0 0 auto;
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
      activity-box,
      prompt-bar {
        flex: 0 0 auto;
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
      @media (max-width: 1100px) {
        main.party-open.activity-open {
          grid-template-columns: 220px 1fr;
        }
      }
      @media (max-width: 900px) {
        main.activity-open,
        main.party-open.activity-open {
          grid-template-columns: 1fr;
        }
        main.activity-open aside.activity {
          display: none;
        }
      }
    `,
  ];

  declare partyOpen: boolean;
  declare activityOpen: boolean;
  declare mediaCollapsed: boolean;
  declare _promptHeight: number;

  constructor() {
    super();
    this.partyOpen = true;
    this.activityOpen = false;
    this.mediaCollapsed = false;
    this._promptHeight = initialPromptHeight();
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has("activityOpen") && this.activityOpen) {
      const conn = this.renderRoot.querySelector("chat-connection") as
        | (HTMLElement & { refresh?: () => Promise<void> })
        | null;
      void conn?.refresh?.();
    }
  }

  private startPromptResize(event: PointerEvent): void {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = this._promptHeight;
    const onMove = (move: PointerEvent) => {
      this._promptHeight = Math.max(70, Math.min(420, startHeight - (move.clientY - startY)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      localStorage.setItem("chronicles.promptHeight", String(this._promptHeight));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  render() {
    const classes = [this.partyOpen ? "party-open" : "", this.activityOpen ? "activity-open" : ""]
      .filter(Boolean)
      .join(" ");
    return html`
      <main class=${classes}>
        <aside class="party"><party-manager></party-manager></aside>
        <div class="left">
          <chat-history></chat-history>
          <media-rail ?collapsed=${this.mediaCollapsed}></media-rail>
          <div class="splitter" title="drag to resize prompt" @pointerdown=${this.startPromptResize}></div>
          <prompt-bar style=${`height:${this._promptHeight}px`}></prompt-bar>
        </div>
        <aside class="activity">
          <activity-box></activity-box>
          <chat-connection></chat-connection>
        </aside>
      </main>
    `;
  }
}

customElements.define("chat-workspace", ChatWorkspace);

function initialPromptHeight(): number {
  try {
    const raw = Number(localStorage.getItem("chronicles.promptHeight"));
    if (Number.isFinite(raw) && raw >= 70 && raw <= 420) return raw;
  } catch {
    // storage unavailable
  }
  return 150;
}
