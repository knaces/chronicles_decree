import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type { ChatInfo, RegexRule, RegexRuleSet } from "../../api/types";
import { loadProfile } from "../../state/profile";
import { store } from "../../state/store";
import { subscribeChange } from "../../state/changes";
import "../ui/ui-help";

interface EffectiveRule {
  side: "from_provider" | "to_provider";
  source: "card" | "profile";
  rule: RegexRule;
}

// Chat Settings → Regex: per-chat enable overrides for the effective rules.
// Rule editing lives in Settings → Regex and the universe editor.
export class ChatRegexPanel extends LitElement {
  static properties = {
    chatId: { type: Number },
    _rules: { state: true },
    _disabled: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-2);
      }
      .group {
        display: grid;
        gap: var(--space-1);
      }
      .group-head {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        flex-wrap: wrap;
      }
      .rule {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        flex-wrap: wrap;
        padding: 3px 6px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
      }
      .rule .name {
        font-weight: 600;
      }
      .rule .note {
        color: var(--muted);
        font-size: var(--font-label);
        flex: 1 1 220px;
        min-width: 0;
      }
      .badge {
        font-size: var(--font-hint);
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
      }
      .badge.danger {
        color: var(--danger);
        border-color: var(--danger);
      }
      .error {
        color: var(--danger);
      }
      .muted {
        color: var(--muted);
        font-size: var(--font-label);
      }
    `,
  ];

  declare chatId: number;
  declare _rules: EffectiveRule[];
  declare _disabled: string[];
  declare _error: string;
  declare _busy: boolean;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.chatId = 0;
    this._rules = [];
    this._disabled = [];
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeChange(["universes", "profile"], () => void this.load());
    this._disabled = [...(store.chatInfo?.regex_disabled ?? [])];
    void this.load();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private async load(): Promise<void> {
    if (!this.chatId) return;
    try {
      const profile = await loadProfile();
      const profileSet = normalize(profile.config.regex);
      let cardSet: RegexRuleSet = {};
      const universe = store.chatInfo?.universe;
      if (universe) {
        try {
          cardSet = normalize((await api.universes.get(universe)).regex);
        } catch {
          // A deleted card leaves profile rules usable.
        }
      }
      const rules: EffectiveRule[] = [];
      for (const side of ["from_provider", "to_provider"] as const) {
        for (const rule of cardSet[side] ?? []) rules.push({ side, source: "card", rule });
        for (const rule of profileSet[side] ?? []) rules.push({ side, source: "profile", rule });
      }
      this._rules = rules;
      this._error = "";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async toggle(id: string, enabled: boolean): Promise<void> {
    if (!this.chatId || this._busy) return;
    const next = new Set(this._disabled);
    if (enabled) next.delete(id);
    else next.add(id);
    this._busy = true;
    try {
      const info: ChatInfo = await api.chats.updateSettings(this.chatId, {
        regex_disabled: [...next],
      });
      store.setChatInfo(info);
      this._disabled = [...next];
      this._error = "";
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private section(side: "from_provider" | "to_provider") {
    const rules = this._rules.filter((row) => row.side === side);
    const from = side === "from_provider";
    return html`
      <section class="group">
        <div class="group-head">
          <strong>${from ? "from_provider" : "to_provider"}</strong>
          <span class="badge ${from ? "danger" : ""}">
            ${from ? "rewrites the saved message" : "request patching"}
          </span>
          <span class="muted">${rules.length} active rule(s)</span>
        </div>
        ${rules.length
          ? rules.map(({ rule, source }) => {
              const id = rule.id ?? "";
              const enabled = !id || !this._disabled.includes(id);
              return html`
                <label class="rule" title=${rule.note ?? ""}>
                  <input
                    type="checkbox"
                    .checked=${enabled}
                    ?disabled=${!id || this._busy}
                    @change=${(e: Event) =>
                      id && void this.toggle(id, (e.target as HTMLInputElement).checked)}
                  />
                  <code>${id || "no id"}</code>
                  <span class="name">${rule.name || "(unnamed)"}</span>
                  <span class="note">${rule.note ?? ""}</span>
                  <span class="badge">${source}</span>
                  ${id
                    ? null
                    : html`<span class="badge danger">save the rule to assign an id</span>`}
                </label>
              `;
            })
          : html`<span class="muted">No ${from ? "response" : "request"} rules.</span>`}
      </section>
    `;
  }

  render() {
    return html`
      <div class="muted">
        Toggle a rule for this chat only. Rules are edited in Settings → Regex
        (profile) or the universe editor (card); disabling here never changes
        the stored rule.
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this.section("from_provider")} ${this.section("to_provider")}
    `;
  }
}

function normalize(raw: unknown): RegexRuleSet {
  const value = (raw ?? {}) as RegexRuleSet;
  return {
    to_provider: Array.isArray(value.to_provider) ? value.to_provider : [],
    from_provider: Array.isArray(value.from_provider) ? value.from_provider : [],
  };
}

customElements.define("chat-regex-panel", ChatRegexPanel);

declare global {
  interface HTMLElementTagNameMap {
    "chat-regex-panel": ChatRegexPanel;
  }
}
