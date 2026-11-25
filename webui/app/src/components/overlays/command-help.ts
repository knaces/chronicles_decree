import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { PROMPT_COMMANDS, PROMPT_MACROS } from "../../state/commands";
import { APP_SHORTCUTS, formatShortcut } from "../../state/shortcuts";
import { loadQuickReplies, subscribeQuickReplies, quickRepliesSnapshot } from "../../state/quick-replies";
import type { QuickReply } from "../../api/types";
import "../ui/ui-dialog";

// Prompt command help popup. Rendered by the prompt bar; lists the registry
// so the documentation cannot drift from the parser.
export class CommandHelp extends LitElement {
  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: contents;
      }
      .section-title {
        margin-top: 6px;
        font-size: calc(var(--font-label) + 1px);
        color: var(--muted);
        text-transform: uppercase;
        letter-spacing: 0.05em;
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
    `,
  ];

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private replies: QuickReply[] = [];
  private unsubscribeReplies?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribeReplies = subscribeQuickReplies((items) => {
      this.replies = items;
      this.requestUpdate();
    });
    this.replies = quickRepliesSnapshot();
    void loadQuickReplies();
  }

  disconnectedCallback(): void {
    this.unsubscribeReplies?.();
    super.disconnectedCallback();
  }

  render() {
    return html`
      <ui-dialog
        .open=${true}
        heading="Commands &amp; macros"
        width="min(720px, 94vw)"
        @dialog-close=${() => this.close()}
      >
        <span class="hint">Type / in the composer to autocomplete.</span>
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
        <div slot="footer" class="actions">
          <button type="button" @click=${() => this.close()}>close</button>
        </div>
      </ui-dialog>
    `;
  }
}

customElements.define("command-help", CommandHelp);
