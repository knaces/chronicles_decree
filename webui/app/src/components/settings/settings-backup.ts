import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { auth } from "../../state/auth";
import { confirmAction } from "../overlays/prompt-dialog";
import { toast } from "../../state/toast";
import type { BackupManifest, BackupSummary, PendingRestore } from "../../api/types";
import { errorMessage } from "../../api/errors";

// Admin-only data backups. Creating a backup snapshots the live data through
// VACUUM INTO; restoring only stages the copy and asks for a server restart.
export class SettingsBackup extends LitElement {
  static properties = {
    _backups: { state: true },
    _pending: { state: true },
    _manifest: { state: true },
    _detailName: { state: true },
    _busy: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 860px;
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .error {
        color: var(--danger);
      }
      .banner {
        padding: 8px 10px;
        border: 1px solid var(--danger);
        border-radius: var(--radius-sm);
        background: rgba(200, 70, 70, 0.12);
        font-size: var(--font-label);
      }
      .toolbar {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .list {
        display: grid;
        gap: 6px;
      }
      .backup {
        display: grid;
        gap: 6px;
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        background: var(--panel);
      }
      .row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .name {
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: var(--font-label);
      }
      .meta {
        color: var(--muted);
        font-size: var(--font-hint);
        flex: 1;
        min-width: 160px;
      }
      .actions {
        display: flex;
        gap: var(--space-1);
        align-items: center;
      }
      .link-button {
        padding: 3px 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        background: var(--bg);
        color: var(--fg);
        text-decoration: none;
        font-size: var(--font-hint);
      }
      .link-button:hover {
        border-color: var(--accent);
      }
      .files {
        max-height: 180px;
        overflow: auto;
        margin: 0;
        padding: 6px 8px;
        border-top: 1px solid var(--border);
        color: var(--muted);
        font-size: calc(var(--font-hint) - 1px);
        white-space: pre-wrap;
      }
    `,
  ];

  declare _backups: BackupSummary[];
  declare _pending: PendingRestore | null;
  declare _manifest: BackupManifest | null;
  declare _detailName: string;
  declare _busy: boolean;
  declare _error: string;

  constructor() {
    super();
    this._backups = [];
    this._pending = null;
    this._manifest = null;
    this._detailName = "";
    this._busy = false;
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    if (!auth.isAdmin) return;
    this._error = "";
    try {
      const [list, pending] = await Promise.all([
        api.system.backups.list(),
        api.system.backups.pending(),
      ]);
      this._backups = list.backups;
      this._pending = pending.staged ? pending.pending : null;
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async create(): Promise<void> {
    if (this._busy) return;
    this._busy = true;
    this._error = "";
    try {
      const created = await api.system.backups.create();
      toast(`backup ${created.name} created`, "success");
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private async details(name: string): Promise<void> {
    if (this._detailName === name) {
      this._detailName = "";
      this._manifest = null;
      return;
    }
    this._error = "";
    try {
      const detail = await api.system.backups.get(name);
      this._detailName = name;
      this._manifest = detail.manifest;
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async restore(name: string): Promise<void> {
    const ok = await confirmAction(
      "Stage this backup for restore?",
      `The current data stays live until the server restarts. On the next start, "${name}" replaces App_Core.db, users/, and shared/. Download a current backup first if you are unsure.`,
      true,
      "Stage restore",
    );
    if (!ok) return;
    this._busy = true;
    this._error = "";
    try {
      const result = await api.system.backups.restore(name);
      this._pending = result.pending;
      toast("restore staged; restart the server to apply it", "success");
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private async removeBackup(name: string): Promise<void> {
    const ok = await confirmAction(
      "Delete this backup?",
      `"${name}" will be removed from the backup folder.`,
      true,
      "Delete",
    );
    if (!ok) return;
    this._busy = true;
    this._error = "";
    try {
      await api.system.backups.remove(name);
      if (this._detailName === name) {
        this._detailName = "";
        this._manifest = null;
      }
      toast("backup deleted", "success");
      await this.load();
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private when(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString();
  }

  render() {
    if (!auth.isAdmin) return html`<div class="hint">admin required</div>`;
    return html`
      <div class="hint">
        Backups live under the data directory's backups folder. A backup copies
        every system/profile/chat database with VACUUM INTO plus secrets,
        universes, images, and the shared folder. Restore stages a copy; the
        swap happens before the next server start.
      </div>
      ${this._pending
        ? html`<div class="banner">
            <strong>Restore staged:</strong> ${this._pending.source}
            (${this.when(this._pending.created_at)}). Restart the server to
            apply it. Until then the live data is unchanged.
          </div>`
        : null}
      <div class="toolbar">
        <button ?disabled=${this._busy} @click=${this.create}>create backup</button>
        <button ?disabled=${this._busy} @click=${this.load}>refresh</button>
        ${this._busy ? html`<span class="hint">working…</span>` : null}
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._backups.length === 0
        ? html`<div class="hint">No backups yet.</div>`
        : html`<div class="list">
            ${this._backups.map(
              (backup) => html`<div class="backup">
                <div class="row">
                  <span class="name">${backup.name}</span>
                  <span class="meta"
                    >${this.when(backup.created_at)} · ${backup.files} ${backup.files === 1 ? "file" : "files"}</span
                  >
                  <span class="actions">
                    <a
                      class="link-button"
                      href=${api.system.backups.downloadUrl(backup.name)}
                      download
                      >download</a
                    >
                    <button ?disabled=${this._busy} @click=${() => this.details(backup.name)}>
                      ${this._detailName === backup.name ? "hide" : "details"}
                    </button>
                    <button ?disabled=${this._busy} @click=${() => this.restore(backup.name)}>
                      restore
                    </button>
                    <button
                      ?disabled=${this._busy}
                      @click=${() => this.removeBackup(backup.name)}
                    >
                      delete
                    </button>
                  </span>
                </div>
                ${this._detailName === backup.name && this._manifest
                  ? html`<pre class="files">${this._manifest.files.join("\n")}</pre>`
                  : null}
              </div>`,
            )}
          </div>`}
    `;
  }
}

customElements.define("settings-backup", SettingsBackup);
