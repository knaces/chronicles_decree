import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { auth } from "../../state/auth";
import { confirmAction } from "../overlays/prompt-dialog";
import type { SessionInfo } from "../../api/types";
import "../ui/ui-help";
import { errorMessage } from "../../api/errors";

// Profile → Account: password state and active login sessions.
export class SettingsAccount extends LitElement {
  static properties = {
    _mode: { state: true },
    _passwordSet: { state: true },
    _autologin: { state: true },
    _current: { state: true },
    _newPassword: { state: true },
    _revokeOthers: { state: true },
    _sessions: { state: true },
    _error: { state: true },
    _notice: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        display: grid;
        gap: var(--space-2);
      }
      legend {
        font-size: var(--font-label);
        color: var(--muted);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      input {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .row .spacer {
        flex: 1;
      }
      .hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .ok {
        color: #6fbf73;
        font-size: var(--font-label);
      }
      .session {
        border-top: 1px solid var(--border);
        padding-top: 5px;
        font-size: var(--font-label);
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .session:first-of-type {
        border-top: none;
      }
      .badge {
        font-size: calc(var(--font-hint) - 1px);
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 0 5px;
        color: var(--accent);
      }
      .badge.risk {
        color: var(--danger);
        border-color: var(--danger);
      }
    `,
  ];

  declare _mode: "single" | "multi";
  declare _passwordSet: boolean;
  declare _autologin: boolean;
  declare _current: string;
  declare _newPassword: string;
  declare _revokeOthers: boolean;
  declare _sessions: SessionInfo[];
  declare _error: string;
  declare _notice: string;
  declare _busy: boolean;

  constructor() {
    super();
    this._mode = "single";
    this._passwordSet = false;
    this._autologin = false;
    this._current = "";
    this._newPassword = "";
    this._revokeOthers = true;
    this._sessions = [];
    this._error = "";
    this._notice = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const status = await auth.load();
      this._mode = status.mode;
      this._autologin = status.autologin === true;
      this._passwordSet = status.user?.password_set === true;
      const res = await api.account.sessions();
      this._sessions = res.sessions;
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async savePassword(): Promise<void> {
    this._busy = true;
    this._error = "";
    this._notice = "";
    try {
      await api.account.changePassword({
        current_password: this._current,
        new_password: this._newPassword,
        revoke_others: this._revokeOthers,
      });
      this._current = "";
      this._newPassword = "";
      this._notice = "password updated";
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private async removePassword(): Promise<void> {
    if (!(await confirmAction("Remove password", "Return to single-user autologin?", true, "Remove password"))) return;
    this._busy = true;
    this._error = "";
    this._notice = "";
    try {
      await api.account.changePassword({
        current_password: this._current,
        new_password: "",
      });
      this._current = "";
      this._newPassword = "";
      this._notice = "password removed; autologin is active";
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private async revoke(session: SessionInfo): Promise<void> {
    if (session.current) return;
    if (!(await confirmAction("Revoke session", "That browser will need to sign in again.", true, "Revoke"))) return;
    try {
      await api.account.revokeSession(session.id);
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async revokeOthers(): Promise<void> {
    if (!(await confirmAction("Revoke other sessions", "Revoke every session except this one?", true, "Revoke others"))) return;
    try {
      await api.account.revokeOtherSessions();
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private signOut(): void {
    this.dispatchEvent(new CustomEvent("logout", { bubbles: true, composed: true }));
  }

  render() {
    return html`
      <fieldset>
        <legend>Password</legend>
        <div class="hint">
          ${this._passwordSet
            ? "A password is set. Signing in is required on new browsers."
            : "No password is set. Single-user mode opens directly."}
        </div>
        ${this._passwordSet && this._mode === "single"
          ? html`<div class="hint">Removing the password restores autologin.</div>`
          : null}
        ${this._passwordSet
          ? html`<label>current password <ui-help label="current password" text="Required to set a new password on an account that already has one."></ui-help>
              <input
                type="password"
                autocomplete="current-password"
                .value=${this._current}
                @input=${(e: Event) => (this._current = (e.target as HTMLInputElement).value)}
              />
            </label>`
          : null}
        <label>${this._passwordSet ? "new password" : "password"} <ui-help label="new password" text="New password. In single mode, leaving it blank removes the password and restores autologin."></ui-help>
          <input
            type="password"
            autocomplete="new-password"
            .value=${this._newPassword}
            @input=${(e: Event) => (this._newPassword = (e.target as HTMLInputElement).value)}
          />
        </label>
        <label class="row">
          <input
            type="checkbox"
            .checked=${this._revokeOthers}
            @change=${(e: Event) => (this._revokeOthers = (e.target as HTMLInputElement).checked)}
          />
          revoke other sessions after changing the password <ui-help label="revoke sessions" text="Signs out every other active session for this account after the change."></ui-help>
        </label>
        <div class="row">
          <button ?disabled=${this._busy} @click=${this.savePassword}>
            ${this._passwordSet ? "change password" : "set password"}
          </button>
          ${this._passwordSet && this._mode === "single"
            ? html`<button ?disabled=${this._busy} @click=${this.removePassword}>remove password</button>`
            : null}
          ${this._mode === "multi" || this._passwordSet
            ? html`<button ?disabled=${this._busy} @click=${this.signOut}>sign out</button>`
            : null}
        </div>
        ${this._autologin ? html`<div class="hint">Autologin is active.</div>` : null}
      </fieldset>

      <fieldset>
        <legend>Active sessions</legend>
        ${this._sessions.length === 0
          ? html`<div class="hint">No active sessions.</div>`
          : this._sessions.map(
              (session) => html`
                <div class="session">
                  <span>${new Date(session.last_seen_at * 1000).toLocaleString()}</span>
                  <span class="hint">created ${new Date(session.created_at * 1000).toLocaleString()}</span>
                  ${session.current ? html`<span class="badge">current</span>` : null}
                  ${session.risk
                    ? html`<span class="badge risk" title="The browser device, user agent, or network changed since login. The session stays valid; this is a risk signal, not a logout.">${session.risk}</span>`
                    : null}
                  <span class="spacer"></span>
                  <button ?disabled=${session.current} @click=${() => this.revoke(session)}>revoke</button>
                </div>
              `,
            )}
        ${this._sessions.filter((s) => !s.current).length > 0
          ? html`<div><button @click=${this.revokeOthers}>revoke other sessions</button></div>`
          : null}
      </fieldset>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._notice ? html`<div class="ok">${this._notice}</div>` : null}
    `;
  }
}

customElements.define("settings-account", SettingsAccount);
