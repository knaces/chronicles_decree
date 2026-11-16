import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import "./settings-debug";

// Full-window wrapper for the Debug tab (?window=debug).
export class DebugScreen extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 60;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }
      header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
      }
      header .spacer {
        flex: 1;
      }
      main {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 12px;
        display: flex;
        justify-content: center;
      }
      main > settings-debug {
        flex: 0 1 960px;
        min-width: 0;
      }
    `,
  ];

  private close(): void {
    this.dispatchEvent(new CustomEvent("close"));
  }

  render() {
    return html`
      <header>
        <strong>Debug</strong>
        <span class="spacer"></span>
        <button @click=${this.close}>close</button>
      </header>
      <main>
        <settings-debug .standalone=${true}></settings-debug>
      </main>
    `;
  }
}

customElements.define("debug-screen", DebugScreen);
