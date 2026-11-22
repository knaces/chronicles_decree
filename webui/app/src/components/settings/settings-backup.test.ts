// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  system: {
    backups: {
      list: vi.fn(),
      create: vi.fn(),
      get: vi.fn(),
      remove: vi.fn(),
      restore: vi.fn(),
      pending: vi.fn(),
      downloadUrl: vi.fn((name: string) => `/system/backups/${name}/download`),
    },
  },
}));
const toastMock = vi.hoisted(() => vi.fn());
const confirmMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/auth", () => ({ auth: { isAdmin: true } }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: confirmMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));

import "./settings-backup";
import type { SettingsBackup } from "./settings-backup";

const backup = { name: "20260101-120000", created_at: "2026-01-01T12:00:00Z", files: 4 };

beforeEach(() => {
  document.body.innerHTML = "";
  apiMock.system.backups.list.mockResolvedValue({ backups: [backup] });
  apiMock.system.backups.pending.mockResolvedValue({ pending: null, staged: false });
  apiMock.system.backups.create.mockResolvedValue(backup);
  apiMock.system.backups.get.mockResolvedValue({
    backup,
    manifest: {
      format: "chronicles-decree-backup",
      version: 1,
      created_at: backup.created_at,
      files: ["App_Core.db", "users/1/profile.db"],
    },
  });
  apiMock.system.backups.restore.mockResolvedValue({
    restart_required: true,
    pending: { source: backup.name, staged: ".restore-staging", created_at: backup.created_at },
  });
  apiMock.system.backups.remove.mockResolvedValue(undefined);
  confirmMock.mockClear();
  toastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

async function mount(): Promise<SettingsBackup> {
  const el = document.createElement("settings-backup") as unknown as SettingsBackup;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (!el.shadowRoot?.textContent?.includes(backup.name)) throw new Error("not loaded");
  });
  return el;
}

function button(el: SettingsBackup, label: string): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

describe("backup settings", () => {
  it("lists, creates, and reveals a manifest", async () => {
    const el = await mount();
    expect(el.shadowRoot!.textContent).toContain("20260101-120000");
    expect(el.shadowRoot!.textContent).toContain("4 files");

    button(el, "create backup").click();
    await vi.waitFor(() => expect(apiMock.system.backups.create).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect((el as unknown as { _busy: boolean })._busy).toBe(false),
    );
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining("created"), "success");

    button(el, "details").click();
    await vi.waitFor(() =>
      expect(el.shadowRoot!.textContent).toContain("users/1/profile.db"),
    );
  });

  it("stages a restore and shows the restart banner", async () => {
    const el = await mount();
    button(el, "restore").click();
    await vi.waitFor(() => expect(apiMock.system.backups.restore).toHaveBeenCalledWith(backup.name));
    expect(confirmMock).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(el.shadowRoot!.textContent).toContain("Restore staged"),
    );
    expect(el.shadowRoot!.textContent).toContain("Restart the server");
  });

  it("deletes a backup after confirmation", async () => {
    const el = await mount();
    button(el, "delete").click();
    await vi.waitFor(() => expect(apiMock.system.backups.remove).toHaveBeenCalledWith(backup.name));
    expect(toastMock).toHaveBeenCalledWith("backup deleted", "success");
  });
});
