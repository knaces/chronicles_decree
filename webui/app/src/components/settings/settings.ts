import { LitElement, html, css, type PropertyValues } from "lit";
import { sharedStyles } from "../ui/styles";
import { auth } from "../../state/auth";
import {
  GENERATION_PANES,
  availableSettingsTabs,
  generationPane,
  type GenerationPane,
  type SettingsTab,
} from "./settings-tabs";
import "./settings-profile";
import "./settings-appearance";
import "./settings-quick-replies";
import "./settings-compression";
import "./settings-scroll";
import "./settings-connections";
import "./settings-defaults";
import "./settings-generation";
import "./settings-images";
import "./settings-history";
import "./settings-regex";
import "./settings-debug";
import "./settings-about";
import "./settings-system";
import "./settings-backup";
import "./settings-shared";
import "../ui/ui-tabs";

// Full settings surface: tabbed overlay and ?window=settings route.
export class SettingsScreen extends LitElement {
  static properties = {
    initialTab: { attribute: false },
    _tab: { state: true },
    _pane: { state: true },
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
        padding: var(--space-2);
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
      }
      header ui-tabs {
        min-width: 0;
      }
      @media (max-width: 700px) {
        header {
          flex-wrap: nowrap;
          gap: var(--space-1);
          padding: 6px;
        }
        header strong {
          display: none;
        }
        header > button {
          margin-left: 4px;
          border-left-color: var(--border-strong);
          flex: 0 0 auto;
        }
        header .spacer {
          flex: 0 0 0;
        }
        .workspace-flow {
          display: none;
        }
      }
      main {
        flex: 1;
        overflow: auto;
        padding: var(--space-3);
      }
      main.fill {
        display: flex;
        overflow: hidden;
      }
      main.fill > * {
        flex: 1;
        min-height: 0;
      }
      .workspace {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        min-height: 0;
      }
      .workspace-nav {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
        flex: 0 0 auto;
      }
      .workspace-flow {
        margin-left: auto;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .workspace-hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .workspace-body {
        min-height: 0;
      }
      main.fill .workspace {
        flex: 1;
      }
      main.fill .workspace-body {
        flex: 1;
        display: flex;
        min-height: 0;
        overflow: hidden;
      }
      main.fill .workspace-body > * {
        flex: 1;
        min-height: 0;
      }
    `,
  ];

  declare initialTab: SettingsTab | "";
  declare _tab: SettingsTab;
  declare _pane: GenerationPane;

  constructor() {
    super();
    this.initialTab = "";
    this._tab = "profile";
    this._pane = "connections";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.applyInitialTab();
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("initialTab")) this.applyInitialTab();
  }

  /** Deep links (including the old separated tabs) land in the workspace. */
  private applyInitialTab(): void {
    const tab = this.initialTab;
    if (!tab) return;
    const pane = generationPane(tab);
    if (pane) {
      this._tab = "generation";
      this._pane = pane;
      return;
    }
    if (this.tabs().some((candidate) => candidate.id === tab)) this._tab = tab;
  }

  private tabs(): { id: SettingsTab; label: string }[] {
    return availableSettingsTabs(auth.isAdmin).map((tab) => ({ id: tab.id, label: tab.label }));
  }

  /** The connections pane is a master-detail layout and owns the height. */
  private fillScreen(): boolean {
    return this._tab === "generation" && this._pane === "connections";
  }

  /** Hint links dispatch this; the workspace opens the requested pane. */
  private openGenerationPane(event: CustomEvent<string>): void {
    const pane = generationPane(event.detail);
    if (!pane) return;
    this._tab = "generation";
    this._pane = pane;
  }

  private renderGeneration() {
    const pane = GENERATION_PANES.find((candidate) => candidate.id === this._pane) ?? GENERATION_PANES[0];
    return html`
      <section class="workspace">
        <div class="workspace-nav">
          <ui-tabs
            id="workspace-tabs"
            .tabs=${GENERATION_PANES.map((candidate) => ({
              id: candidate.id,
              label: candidate.label,
            }))}
            .active=${this._pane}
            @tab-change=${(event: CustomEvent<string>) =>
              (this._pane = event.detail as GenerationPane)}
          ></ui-tabs>
          <span class="workspace-flow">providers → connections → defaults → queue → image defaults</span>
        </div>
        <div class="workspace-hint">${pane.hint}</div>
        <div class="workspace-body" role="tabpanel" aria-label=${pane.label}>
          ${this._pane === "connections" ? html`<settings-connections></settings-connections>` : null}
          ${this._pane === "defaults" ? html`<settings-defaults></settings-defaults>` : null}
          ${this._pane === "queue" ? html`<settings-generation></settings-generation>` : null}
          ${this._pane === "images" ? html`<settings-images></settings-images>` : null}
        </div>
      </section>
    `;
  }

  render() {
    return html`
      <header>
        <strong>${this._tab === "generation" ? "Generation" : "Settings"}</strong>
        <ui-tabs
          id="settings-tabs"
          .tabs=${this.tabs()}
          .active=${this._tab}
          scrollable
          @tab-change=${(event: CustomEvent<string>) =>
            (this._tab = event.detail as SettingsTab)}
        ></ui-tabs>
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <main
        class=${this.fillScreen() ? "fill" : ""}
        @open-generation-pane=${this.openGenerationPane}
      >
        ${this._tab === "generation" ? this.renderGeneration() : null}
        ${this._tab === "profile" ? html`<settings-profile></settings-profile>` : null}
        ${this._tab === "appearance" ? html`<settings-appearance></settings-appearance>` : null}
        ${this._tab === "quickreplies" ? html`<settings-quick-replies></settings-quick-replies>` : null}
        ${this._tab === "compression" ? html`<settings-compression></settings-compression>` : null}
        ${this._tab === "scroll" ? html`<settings-scroll></settings-scroll>` : null}
        ${this._tab === "history" ? html`<settings-history></settings-history>` : null}
        ${this._tab === "regex" ? html`<settings-regex></settings-regex>` : null}
        ${this._tab === "system" ? html`<settings-system></settings-system>` : null}
        ${this._tab === "backup" ? html`<settings-backup></settings-backup>` : null}
        ${this._tab === "shared" ? html`<settings-shared></settings-shared>` : null}
        ${this._tab === "debug" ? html`<settings-debug></settings-debug>` : null}
      ${this._tab === "about" ? html`<settings-about></settings-about>` : null}
      </main>
    `;
  }
}

customElements.define("settings-screen", SettingsScreen);
