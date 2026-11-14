import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import "./chat-history";
import "./media-rail";
import "./reply-tray";
import "./chat-connection";
import "./activity-box";
import "./prompt-bar";
import "./party-manager";

// Active-chat workspace: party rail, history, reply tray, composer.
// Child components keep emitting their normal bubbling events; the shell
// listens on <chat-workspace> without this component re-dispatching them.
export class ChatWorkspace extends LitElement {
  static properties = {
    partyOpen: { type: Boolean },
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
      aside.party {
        display: none;
        min-height: 0;
      }
      main.party-open aside.party {
        display: block;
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
      reply-tray {
        flex: 0 1 auto;
        min-height: 0;
        max-height: 50%;
      }
      .activity-row {
        display: flex;
        gap: 8px;
        align-items: stretch;
        min-height: 0;
      }
      .activity-row activity-box {
        flex: 1;
        min-width: 0;
      }
      .activity-row chat-connection {
        flex: 0 0 180px;
      }
      activity-box,
      prompt-bar {
        flex: 0 0 auto;
      }
      reply-tray,
      last-reply,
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
        border-top: 1px solid transparent;
        border-bottom: 1px solid transparent;
        background: transparent;
      }
      .splitter:hover {
        border-top-color: var(--accent);
        border-bottom-color: var(--accent);
      }
    `,
  ];

  declare partyOpen: boolean;
  declare mediaCollapsed: boolean;
  declare _promptHeight: number;

  constructor() {
    super();
    this.partyOpen = true;
    this.mediaCollapsed = false;
    this._promptHeight = initialPromptHeight();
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
    return html`
      <main class=${this.partyOpen ? "party-open" : ""}>
        <aside class="party"><party-manager></party-manager></aside>
        <div class="left">
          <chat-history></chat-history>
          <media-rail ?collapsed=${this.mediaCollapsed}></media-rail>
          <reply-tray></reply-tray>
          <div class="activity-row">
            <chat-connection></chat-connection>
            <activity-box></activity-box>
          </div>
          <div class="splitter" title="drag to resize prompt" @pointerdown=${this.startPromptResize}></div>
          <prompt-bar style=${`height:${this._promptHeight}px`}></prompt-bar>
        </div>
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
