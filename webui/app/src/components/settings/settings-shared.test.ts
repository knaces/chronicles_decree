// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  shared: {
    list: vi.fn(),
    url: vi.fn((name: string) => `/shared/${name}`),
    upload: vi.fn(),
    remove: vi.fn(),
    profileList: vi.fn(),
    profileUrl: vi.fn((name: string) => `/shared/private/${name}`),
    profileUpload: vi.fn(),
    profileRemove: vi.fn(),
  },
  importArchive: vi.fn(),
  importBundle: vi.fn(),
}));
const toastMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));

import "./settings-shared";
import type { SettingsShared } from "./settings-shared";

beforeEach(() => {
  document.body.innerHTML = "";
  apiMock.shared.list.mockResolvedValue({
    files: [{ name: "universe_x.tar.zst", size: 2048, modified: 1 }],
  });
  apiMock.shared.profileList.mockResolvedValue({ files: [] });
  apiMock.importArchive.mockResolvedValue({
    kind: "universe",
    items: [{ kind: "universe", name: "X (2)", action: "renamed" }],
    added: 0,
    overwritten: 0,
    renamed: 1,
    skipped: 0,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
      json: async () => ({}),
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  apiMock.importArchive.mockReset();
  apiMock.importBundle.mockReset();
  toastMock.mockReset();
});

describe("shared folder", () => {
  it("imports a shared .zst archive through the bundle route", async () => {
    const el = document.createElement("settings-shared") as SettingsShared;
    document.body.appendChild(el);
    await el.updateComplete;
    await vi.waitFor(() => {
      if (!el.shadowRoot?.textContent?.includes("universe_x.tar.zst")) throw new Error("not loaded");
    });

    const button = [...el.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "import",
    );
    expect(button).toBeTruthy();
    button!.click();

    await vi.waitFor(() => {
      expect(apiMock.importArchive).toHaveBeenCalledTimes(1);
    });
    expect(apiMock.importBundle).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining("renamed: X (2)"), "success");
  });
});
