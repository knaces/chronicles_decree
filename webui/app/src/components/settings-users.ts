import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import "./ui-help";
import { auth } from "../state/auth";
import { toast } from "../state/toast";
import { confirmAction, promptText } from "./prompt-dialog";
import type { Account } from "../api/types";

// Admin-only account management. Admins see account metadata, never
// another user's profile or libraries.
export class SettingsUsers extends LitElement {
  static properties = {
    _users: { state: true },
    _username: { state: true },
    _password: { state: true },
    _role: { state: true },
    _inviteLink: { state: true },
    _inviteExpires: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 760px;
      }
      .card {
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px;
        display: grid;
        gap: 6px;
      }
      .row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .row .meta {
        color: var(--muted);
        font-size: 11px;
      }
      .spacer {
        flex: 1;
      }
      .badge {
        font-size: 10px;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 5px;
        color: var(--accent);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      input {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 3px 5px;
      }
      .invite-link {
        display: flex;
        gap: 5px;
        align-items: center;
      }
      .invite-link input {
        flex: 1;
        min-width: 0;
      }
      .error {
        color: var(--danger);
      }
    `,
  ];

  declare _users: Account[];
  declare _username: string;
  declare _password: string;
  declare _role: "admin" | "user";
  declare _inviteLink: string;
  declare _inviteExpires: number;
  declare _error: string;
  declare _busy: boolean;

  constructor() {
    super();
    this._users = [];
    this._username = "";
    this._password = "";
    this._role = "user";
    this._inviteLink = "";
    this._inviteExpires = 0;
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    if (!auth.isAdmin) return;
    try {
      this._users = (await api.users.list()).users;
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async create(): Promise<void> {
    const username = this._username.trim();
    if (!username || !this._password) {
      this._error = "username and password are required";
      return;
    }
    this._busy = true;
    this._error = "";
    try {
      await api.users.create(username, this._password, this._role);
      toast(`created ${username}`, "success");
      this._username = "";
      this._password = "";
      this._role = "user";
      await this.load();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    } finally {
      this._busy = false;
    }
  }

  private async createInvite(): Promise<void> {
    const username = this._username.trim();
    if (!username) {
      this._error = "username is required";
      return;
    }
    this._busy = true;
    this._error = "";
    try {
      const res = await api.users.invite(username, this._role);
      this.showInvite(res.invite.url, res.invite.expires_at);
      this._username = "";
      this._role = "user";
      await this.load();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    } finally {
      this._busy = false;
    }
  }

  private async reissueInvite(user: Account): Promise<void> {
    try {
      const res = await api.users.reissueInvite(user.id);
      this.showInvite(res.invite.url, res.invite.expires_at);
      await this.load();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async cancelInvite(user: Account): Promise<void> {
    if (!(await confirmAction("Cancel invite", `Cancel the pending invite for ${user.username}?`, true, "Cancel invite"))) {
      return;
    }
    try {
      await api.users.cancelInvite(user.id);
      this._inviteLink = "";
      this._inviteExpires = 0;
      await this.load();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private showInvite(link: string, expiresAt: number): void {
    this._inviteLink = link;
    this._inviteExpires = expiresAt;
    toast("invite link created", "success");
  }

  private async copyInvite(): Promise<void> {
    if (!this._inviteLink) return;
    try {
      await navigator.clipboard.writeText(this._inviteLink);
      toast("invite link copied", "success");
    } catch {
      this._error = "could not copy the link; select it manually";
    }
  }

  private async reset(user: Account): Promise<void> {
    const password = await promptText("Reset password", `New password for ${user.username}.`, "", "Password");
    if (!password) return;
    try {
      await api.users.resetPassword(user.id, password);
      toast(`password reset for ${user.username}`, "success");
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async removeUser(user: Account): Promise<void> {
    if (
      !(await confirmAction(
        "Delete account",
        `Delete account "${user.username}"? This permanently removes their profile, chats, images, secrets, and private universes.`,
        true,
        "Delete account and data",
      ))
    ) {
      return;
    }
    try {
      await api.users.remove(user.id);
      toast(`deleted ${user.username}`, "success");
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async setRole(user: Account, role: "admin" | "user"): Promise<void> {
    try {
      await api.users.setRole(user.id, role);
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  render() {
    if (!auth.isAdmin) return html`<div class="meta">admin required</div>`;
    const activeAdmins = this._users.filter(
      (user) =>
        user.role === "admin" &&
        (user.password_set || (auth.status?.mode === "single" && user.id === 1)),
    ).length;
    return html`
      <div class="card">
        <strong>Create account</strong>
        <div class="row">
          <label>username <ui-help label="username" text="Login name for the account; it cannot be an existing user."></ui-help> <input .value=${this._username} @input=${(e: Event) => (this._username = (e.target as HTMLInputElement).value)} /></label>
          <label>password <ui-help label="password" text="Required for multi-user accounts; single mode allows a blank password."></ui-help> <input type="password" .value=${this._password} @input=${(e: Event) => (this._password = (e.target as HTMLInputElement).value)} /></label>
          <label>role <ui-help label="role" text="Admins manage users, invites, system settings, and backups; users only see their own profile."></ui-help>
            <select .value=${this._role} @change=${(e: Event) => (this._role = (e.target as HTMLSelectElement).value as "admin" | "user")}>
              <option value="user">user</option>
              <option value="admin">admin</option>
            </select>
          </label>
          <button ?disabled=${this._busy} @click=${this.create}>create</button>
          <button ?disabled=${this._busy} @click=${this.createInvite}>create invite</button>
        </div>
        ${this._inviteLink
          ? html`<div class="invite-link">
              <input readonly .value=${this._inviteLink} @focus=${(e: Event) => (e.target as HTMLInputElement).select()} />
              <button @click=${this.copyInvite}>copy</button>
              <span class="meta">expires ${new Date(this._inviteExpires * 1000).toLocaleString()}</span>
            </div>`
          : null}
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
      </div>

      <div class="card">
        <strong>Accounts</strong>
        ${this._users.map((user) => {
          const activeAdmin =
            user.role === "admin" &&
            (user.password_set || (auth.status?.mode === "single" && user.id === 1));
          const lastAdmin = activeAdmin && activeAdmins <= 1;
          const singleAccount = user.id === 1 && auth.status?.mode === "single";
          return html`
            <div class="row">
              <span>${user.username}</span>
              ${lastAdmin ? html`<span class="badge">last admin</span>` : null}
              ${singleAccount ? html`<span class="badge">single-mode account</span>` : null}
              ${user.invite_pending ? html`<span class="badge">invite pending</span>` : null}
              <span class="meta">${user.role}${user.last_login_at ? ` · last login ${new Date(user.last_login_at * 1000).toLocaleString()}` : ""}${user.password_set ? "" : " · no password"}</span>
              <span class="spacer"></span>
              <select ?disabled=${lastAdmin || singleAccount} .value=${user.role} @change=${(e: Event) => this.setRole(user, (e.target as HTMLSelectElement).value as "admin" | "user")}>
                <option value="user">user</option>
                <option value="admin">admin</option>
              </select>
              <button @click=${() => this.reset(user)}>reset password</button>
              ${user.invite_pending
                ? html`<button @click=${() => this.reissueInvite(user)}>invite link</button>
                    <button @click=${() => this.cancelInvite(user)}>cancel invite</button>`
                : null}
              <button ?disabled=${lastAdmin || singleAccount || auth.user?.id === user.id} @click=${() => this.removeUser(user)}>delete</button>
            </div>
          `;
        })}
      </div>
    `;
  }
}

customElements.define("settings-users", SettingsUsers);
