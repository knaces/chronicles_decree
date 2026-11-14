import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import "./settings-profile";
import "./settings-compression";
import "./settings-connections";
import "./settings-generation";
import "./settings-images";
import "./settings-regex";
import "./settings-debug";

type Tab = "profile" | "connections" | "compression" | "generation" | "images" | "regex" | "debug";

// Full settings surface: tabbed overlay and ?window=settings route.
export class SettingsScreen extends LitElement {
  static properties = {
    _tab: { state: true },
  };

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
        gap: 6px;
        align-items: center;
        padding: 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
      }
      header .spacer {
        flex: 1;
      }
      button.tab.active {
        border-color: var(--accent);
        color: var(--accent);
      }
      main {
        flex: 1;
        overflow: auto;
        padding: 12px;
      }
      main.fill {
        display: flex;
        overflow: hidden;
      }
      main.fill > * {
        flex: 1;
        min-height: 0;
      }
    `,
  ];

  declare _tab: Tab;

  constructor() {
    super();
    this._tab = "profile";
  }

  private tabs(): [Tab, string][] {
    return [
      ["profile", "Profile"],
      ["connections", "Connections"],
      ["compression", "Compression"],
      ["generation", "Generation"],
      ["images", "Images"],
      ["regex", "Regex"],
      ["debug", "Debug"],
    ];
  }

  render() {
    return html`
      <header>
        <strong>Settings</strong>
        ${this.tabs().map(
          ([id, label]) => html`<button
            class="tab ${this._tab === id ? "active" : ""}"
            @click=${() => (this._tab = id)}
          >${label}</button>`,
        )}
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <main class=${this._tab === "connections" ? "fill" : ""}>
        ${this._tab === "profile" ? html`<settings-profile></settings-profile>` : null}
        ${this._tab === "connections" ? html`<settings-connections></settings-connections>` : null}
        ${this._tab === "compression" ? html`<settings-compression></settings-compression>` : null}
        ${this._tab === "generation" ? html`<settings-generation></settings-generation>` : null}
        ${this._tab === "images" ? html`<settings-images></settings-images>` : null}
        ${this._tab === "regex" ? html`<settings-regex></settings-regex>` : null}
        ${this._tab === "debug" ? html`<settings-debug></settings-debug>` : null}
      </main>
    `;
  }
}

customElements.define("settings-screen", SettingsScreen);
