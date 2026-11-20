import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { toast } from "../state/toast";
import { confirmAction } from "./prompt-dialog";
import type { ArchiveImportReport, SharedFile } from "../api/types";

type SharedScope = "public" | "profile";

// Shared folders: a public cross-user drop area and a profile-private one with
// the same file rules. Both accept JSON bundles, .tar.zst archives, and notes.
export class SettingsShared extends LitElement {
  static properties = {
    _files: { state: true },
    _profileFiles: { state: true },
    _mode: { state: true },
    _error: { state: true },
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
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .spacer {
        flex: 1;
      }
      .meta {
        color: var(--muted);
        font-size: 11px;
      }
      .error {
        color: var(--danger);
      }
    `,
  ];

  declare _files: SharedFile[];
  declare _profileFiles: SharedFile[];
  declare _mode: "skip" | "overwrite" | "copy";
  declare _error: string;

  constructor() {
    super();
    this._files = [];
    this._profileFiles = [];
    this._mode = "skip";
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [publicFiles, profileFiles] = await Promise.all([
        api.shared.list(),
        api.shared.profileList(),
      ]);
      this._files = publicFiles.files;
      this._profileFiles = profileFiles.files;
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async upload(e: Event, scope: SharedScope): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (scope === "profile") await api.shared.profileUpload(file.name, file);
      else await api.shared.upload(file.name, file);
      toast(`uploaded ${file.name}`, "success");
      input.value = "";
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async importFile(file: SharedFile, scope: SharedScope): Promise<void> {
    try {
      const url = scope === "profile" ? api.shared.profileUrl(file.name) : api.shared.url(file.name);
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`download: ${res.status}`);
      if (file.name.toLowerCase().endsWith(".zst")) {
        const report = await api.importArchive(await res.arrayBuffer(), this._mode);
        toast(this.archiveSummary(report), "success");
        return;
      }
      const bundle = await res.json();
      const result = await api.importBundle(bundle, this._mode);
      const extras = [
        result.duplicates ? `duplicates ${result.duplicates}` : "",
        result.updated ? `updated ${result.updated}` : "",
      ].filter(Boolean);
      toast(
        `imported ${result.imported}${extras.length ? `, ${extras.join(", ")}` : ""}, skipped ${result.skipped}`,
        "success",
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** Imports a local .tar.zst archive (external sharing). */
  private async importLocalBundle(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const report = await api.importArchive(await file.arrayBuffer(), this._mode);
      toast(this.archiveSummary(report), "success");
      input.value = "";
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private archiveSummary(report: ArchiveImportReport): string {
    const installed = report.added + report.overwritten + report.renamed + report.updated;
    const renamed = report.items
      .filter((item) => item.action === "renamed")
      .map((item) => item.name);
    const suffix = renamed.length ? ` (renamed: ${renamed.join(", ")})` : "";
    const extras = [
      report.duplicates ? `duplicates ${report.duplicates}` : "",
      report.updated ? `updated ${report.updated}` : "",
    ].filter(Boolean);
    return `imported ${installed}${extras.length ? `, ${extras.join(", ")}` : ""}, skipped ${report.skipped}${suffix}`;
  }

  private async removeFile(file: SharedFile, scope: SharedScope): Promise<void> {
    const where = scope === "profile" ? "the profile shared folder" : "the public shared folder";
    if (!(await confirmAction("Delete shared file", `Delete "${file.name}" from ${where}?`, true, "Delete"))) return;
    try {
      if (scope === "profile") await api.shared.profileRemove(file.name);
      else await api.shared.remove(file.name);
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private renderFiles(files: SharedFile[], scope: SharedScope) {
    if (files.length === 0) return html`<span class="meta">No files.</span>`;
    return files.map(
      (file) => html`
        <div class="row">
          <a
            href=${scope === "profile" ? api.shared.profileUrl(file.name) : api.shared.url(file.name)}
            download=${file.name}
          >${file.name}</a>
          <span class="meta">${Math.ceil(file.size / 1024)} KB</span>
          <span class="spacer"></span>
          <button @click=${() => this.importFile(file, scope)}>import</button>
          <button @click=${() => this.removeFile(file, scope)}>delete</button>
        </div>
      `,
    );
  }

  render() {
    return html`
      <div class="card">
        <strong>Public shared folder</strong>
        <span class="meta">JSON bundles, .tar.zst archives, and small .md/.txt notes visible to every profile.</span>
        <div class="row">
          <span class="meta">upload</span>
          <input type="file" accept=".json,.md,.txt,.zst" @change=${(e: Event) => this.upload(e, "public")} />
          <span class="meta">import local archive</span>
          <input type="file" accept=".zst,.tar.zst" @change=${this.importLocalBundle} />
          <span class="spacer"></span>
          <label class="meta">import mode
            <select .value=${this._mode} @change=${(e: Event) => (this._mode = (e.target as HTMLSelectElement).value as "skip" | "overwrite" | "copy")}>
              <option value="skip">skip duplicates</option>
              <option value="overwrite">overwrite</option>
              <option value="copy">copy</option>
            </select>
          </label>
          <button @click=${this.load}>refresh</button>
        </div>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
      </div>

      <div class="card">
        <strong>Profile shared folder</strong>
        <span class="meta">Private to this profile: same file rules, never listed by another account.</span>
        <div class="row">
          <span class="meta">upload</span>
          <input type="file" accept=".json,.md,.txt,.zst" @change=${(e: Event) => this.upload(e, "profile")} />
          <span class="spacer"></span>
        </div>
      </div>

      <div class="card">
        <strong>Public files</strong>
        ${this.renderFiles(this._files, "public")}
      </div>

      <div class="card">
        <strong>Profile files</strong>
        ${this.renderFiles(this._profileFiles, "profile")}
      </div>
    `;
  }
}

customElements.define("settings-shared", SettingsShared);
