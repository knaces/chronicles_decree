import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import type { LibraryKind } from "./library-types";
import "./settings-promptbook";
import "./settings-universes";
import "./settings-characters";

export type { LibraryKind } from "./library-types";

// Full-screen library overlays moved out of Settings.
export class LibraryScreen extends LitElement {
  static properties = {
    kind: { type: String },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 55;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        padding: var(--space-2);
        border-bottom: 1px solid var(--border);
        background: var(--panel);
      }
      header strong {
        text-transform: capitalize;
      }
      .spacer {
        flex: 1;
      }
      main {
        flex: 1;
        overflow: hidden;
        padding: var(--space-3);
        display: flex;
      }
      main > * {
        flex: 1;
        min-height: 0;
      }
    `,
  ];

  declare kind: LibraryKind;

  constructor() {
    super();
    this.kind = "promptbook";
  }

  render() {
    return html`
      <header>
        <strong>${this.kind}</strong>
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <main>
        ${this.kind === "promptbook" ? html`<settings-promptbook></settings-promptbook>` : null}
        ${this.kind === "universes" ? html`<settings-universes></settings-universes>` : null}
        ${this.kind === "characters" ? html`<settings-characters></settings-characters>` : null}
      </main>
    `;
  }
}

customElements.define("library-screen", LibraryScreen);
