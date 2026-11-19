import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { toast } from "../state/toast";
import { confirmAction } from "./prompt-dialog";
import type { ArchiveImportReport, SharedFile } from "../api/types";

// Cross-user shared folder: bundles and small notes.
export class SettingsShared extends LitElement {
  static properties = {
    _files: { state: true },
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
  declare _mode: "skip" | "overwrite" | "copy";
  declare _error: string;

  constructor() {
    super();
    this._files = [];
    this._mode = "skip";
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this._files = (await api.shared.list()).files;
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async upload(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      await api.shared.upload(file.name, file);
      toast(`uploaded ${file.name}`, "success");
      input.value = "";
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async importFile(file: SharedFile): Promise<void> {
    try {
      const res = await fetch(api.shared.url(file.name), { credentials: "same-origin" });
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

  private async removeFile(file: SharedFile): Promise<void> {
    if (!(await confirmAction("Delete shared file", `Delete "${file.name}" from the shared folder?`, true, "Delete"))) return;
    try {
      await api.shared.remove(file.name);
      await this.load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  render() {
    return html`
      <div class="card">
        <strong>Shared folder</strong>
        <span class="meta">JSON bundles, .tar.zst archives, and small .md/.txt notes visible to every profile.</span>
        <div class="row">
          <span class="meta">upload to shared</span>
          <input type="file" accept=".json,.md,.txt,.zst" @change=${this.upload} />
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
        <strong>Files</strong>
        ${this._files.length
          ? this._files.map(
              (file) => html`
                <div class="row">
                  <a href=${api.shared.url(file.name)} download=${file.name}>${file.name}</a>
                  <span class="meta">${Math.ceil(file.size / 1024)} KB</span>
                  <span class="spacer"></span>
                  <button @click=${() => this.importFile(file)}>import</button>
                  <button @click=${() => this.removeFile(file)}>delete</button>
                </div>
              `,
            )
          : html`<span class="meta">No shared files.</span>`}
      </div>
    `;
  }
}

customElements.define("settings-shared", SettingsShared);
