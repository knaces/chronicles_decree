import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { PROMPT_COMMANDS, PROMPT_MACROS } from "../../state/commands";
import { APP_SHORTCUTS, formatShortcut } from "../../state/shortcuts";
import { loadQuickReplies, subscribeQuickReplies, quickRepliesSnapshot } from "../../state/quick-replies";
import type { QuickReply } from "../../api/types";

// Prompt command help popup. Rendered by the prompt bar; lists the registry
// so the documentation cannot drift from the parser.
export class CommandHelp extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 120;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
      }
      .dialog {
        width: min(720px, calc(100vw - 32px));
        max-height: min(80vh, 720px);
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 10px;
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
        padding: 14px 16px;
        display: grid;
        gap: 10px;
      }
      header {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
      }
      h3 {
        margin: 0;
        font-size: var(--font-body);
      }
      .section-title {
        margin-top: 6px;
        font-size: calc(var(--font-label) + 1px);
        color: var(--muted);
        text-transform: uppercase;
        letter-spacing: 0.05em;
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .command {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 8px 10px;
        display: grid;
        gap: 3px;
      }
      .usage {
        font-family: var(--mono, monospace);
        color: var(--accent);
        font-size: var(--font-label);
      }
      .summary {
        font-size: var(--font-label);
      }
      .examples {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .examples code {
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 1px 5px;
        font-size: var(--font-hint);
      }
      footer {
        display: flex;
        justify-content: flex-end;
      }
    `,
  ];

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private replies: QuickReply[] = [];
  private unsubscribeReplies?: () => void;

  private onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
    this.unsubscribeReplies = subscribeQuickReplies((items) => {
      this.replies = items;
      this.requestUpdate();
    });
    this.replies = quickRepliesSnapshot();
    void loadQuickReplies();
    void this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLButtonElement>(".dialog footer button")?.focus();
    });
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKey);
    this.unsubscribeReplies?.();
    super.disconnectedCallback();
  }

  render() {
    return html`
      <div
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="command-help-title"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget) this.close();
        }}
      >
        <header>
          <h3 id="command-help-title">Commands &amp; macros</h3>
          <span class="hint">Type / in the composer to autocomplete.</span>
        </header>
        ${PROMPT_COMMANDS.map(
          (command) => html`
            <div class="command">
              <span class="usage">${command.usage}</span>
              <span class="summary">${command.summary}</span>
              ${command.examples?.length
                ? html`<span class="examples">
                    ${command.examples.map((example) => html`<code>${example}</code>`)}
                  </span>`
                : null}
            </div>
          `,
        )}
        <h3 class="section-title">Macros</h3>
        <span class="hint">Expanded when the prompt text is built; use them in instructions and templates.</span>
        ${PROMPT_MACROS.map(
          (macro) => html`
            <div class="command macro">
              <span class="usage">${macro.token}</span>
              <span class="summary">${macro.summary}</span>
              ${macro.where ? html`<span class="hint">where: ${macro.where}</span>` : null}
            </div>
          `,
        )}
        <h3 class="section-title">Quick replies</h3>
        <span class="hint">
          Profile snippets; a leading shortcut (for example <code>/hi</code>) expands when you send. Edit them in Settings → Quick replies.
        </span>
        ${this.replies.length
          ? this.replies.map(
              (reply) => html`
                <div class="command quick">
                  <span class="usage">${reply.shortcut || reply.name}</span>
                  <span class="summary">${reply.name} · ${reply.text.split("\n")[0].slice(0, 120)}</span>
                </div>
              `,
            )
          : html`<span class="hint">No quick replies yet.</span>`}
        <h3 class="section-title">Keyboard shortcuts</h3>
        <span class="hint">Same commands as the menus; shortcuts are ignored while typing unless they use Ctrl/Cmd.</span>
        ${APP_SHORTCUTS.map(
          (shortcut) => html`
            <div class="command shortcut">
              <span class="usage">${shortcut.keys.map(formatShortcut).join(" / ")}</span>
              <span class="summary">${shortcut.label}</span>
            </div>
          `,
        )}
        <footer><button type="button" @click=${() => this.close()}>close</button></footer>
      </div>
    `;
  }
}

customElements.define("command-help", CommandHelp);
