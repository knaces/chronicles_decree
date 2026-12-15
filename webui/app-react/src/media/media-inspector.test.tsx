// @vitest-environment happy-dom
// Image inspector (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a): every metadata
// row renders, regenerate sends only the edited overrides (empty inherits the
// source on the server) and invalidates the gallery, delete waits for the
// confirm dialog and names the image id, and a failed delete keeps the dialog
// with the server message.
//
// The inspector body uses the document Query singleton, so the tree supplies
// only the Mantine providers; the fake chat server answers the two image routes.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import type { ChatImage } from "../chat/data/wire";
import { chatKeys } from "../chat/data/keys";
import { getChatQueryClient } from "../chat/data/query-client";
import { overlayStack } from "../shell/overlay-stack";
import { createFakeChatServer } from "../test/chat-server";
import type { FakeChatServer, FakeRequest } from "../test/chat-server";
import { flush, waitUntil } from "../test/wait-for";
import { openInspectorDialog } from "./media-inspector";

vi.setConfig({ testTimeout: 20_000 });

const IMAGE: ChatImage = {
  id: 7,
  url: "/chats/1/images/7",
  ts: 1_700_000_000,
  position: 3,
  anchor_turn_id: 4,
  member: 2,
  status: "ready",
  origin: "manual",
  prompt: "a keep by the sea",
  negative: "blur",
  focus: "character:3",
  focus_text: "Mira",
  width: 1024,
  height: 768,
  seed: 1234,
  steps: 28,
  cfg: 7,
  provider: "mock",
  model: "image-1",
  created_at: 1_700_000_000,
  updated_at: 1_700_000_600,
};

const META_FIELDS = [
  "status",
  "prompt",
  "negative",
  "focus",
  "size",
  "seed",
  "steps",
  "cfg",
  "model",
  "provider",
  "anchor-turn",
  "created",
  "updated",
  "id",
];

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function tree(): ReactElement {
  return (
    <MantineProvider>
      <ModalsProvider>
        <div data-test-anchor />
      </ModalsProvider>
    </MantineProvider>
  );
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function inspectorRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-media-inspector]");
}

function metaField(name: string): HTMLElement | null {
  return inspectorRoot()?.querySelector<HTMLElement>(`[data-media-field="${name}"]`) ?? null;
}

function action(name: string): HTMLButtonElement | null {
  return inspectorRoot()?.querySelector<HTMLButtonElement>(`[data-media-action="${name}"]`) ?? null;
}

function overrideField(name: string): HTMLInputElement | HTMLTextAreaElement | null {
  return (
    inspectorRoot()?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `input[data-media-override="${name}"], textarea[data-media-override="${name}"]`,
    ) ?? null
  );
}

/** The confirm sheet is the newest dialog in the portal. */
function confirmButton(label: string): HTMLButtonElement | null {
  const scope = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).at(-1);
  if (scope === undefined) return null;
  return (
    Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
      (node) => (node.textContent ?? "").trim() === label,
    ) ?? null
  );
}

async function typeInto(
  element: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
): Promise<void> {
  if (element === null) throw new Error(`field missing: ${inspectorRoot()?.innerHTML ?? "no root"}`);
  const prototype =
    element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (setter === undefined) throw new Error("value setter missing");
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function press(node: Element | null): Promise<void> {
  if (node === null) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

async function openInspector(image: ChatImage = IMAGE): Promise<Mounted> {
  const view = await mount(tree());
  await act(async () => {
    openInspectorDialog(image, 1);
  });
  await waitUntil(() => inspectorRoot() !== null);
  return view;
}

let server: FakeChatServer;

function requests(method: string, path: string): FakeRequest[] {
  return server.requests.filter((request) => request.method === method && request.path === path);
}

beforeEach(() => {
  server = createFakeChatServer();
  vi.stubGlobal("fetch", server.fetch);
  getChatQueryClient().clear();
});

afterEach(() => {
  modals.closeAll();
  overlayStack.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MediaInspectorDialog metadata", () => {
  it("renders every metadata row", async () => {
    const view = await openInspector();
    try {
      for (const name of META_FIELDS) {
        expect(metaField(name), name).not.toBeNull();
      }
      expect(metaField("status")?.textContent).toContain("ready");
      expect(metaField("prompt")?.textContent).toContain("a keep by the sea");
      expect(metaField("negative")?.textContent).toContain("blur");
      expect(metaField("focus")?.textContent).toContain("character:3");
      expect(metaField("size")?.textContent).toContain("1024x768");
      expect(metaField("seed")?.textContent).toContain("1234");
      expect(metaField("steps")?.textContent).toContain("28");
      expect(metaField("cfg")?.textContent).toContain("7");
      expect(metaField("model")?.textContent).toContain("image-1");
      expect(metaField("provider")?.textContent).toContain("mock");
      expect(metaField("anchor-turn")?.textContent).toContain("4");
      expect(metaField("created")?.textContent).toMatch(/2023/);
      expect(metaField("updated")?.textContent).toMatch(/2023/);
      expect(metaField("id")?.textContent).toContain("7");
      // No failure recorded, so the error row is absent.
      expect(metaField("error")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("adds the error row only when the row carries one", async () => {
    const view = await openInspector({ ...IMAGE, status: "error", error: "provider lost" });
    try {
      expect(metaField("error")?.textContent).toContain("provider lost");
    } finally {
      await view.unmount();
    }
  });
});

describe("MediaInspectorDialog regenerate", () => {
  it("sends only the edited overrides and invalidates the gallery", async () => {
    let body: unknown = null;
    let release: (() => void) | null = null;
    server.route("/chats/1/images/7/regenerate", async (request) => {
      body = request.body;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { status: 202, body: { image: IMAGE, job: {} } };
    });
    const invalidate = vi.spyOn(getChatQueryClient(), "invalidateQueries");

    const view = await openInspector();
    try {
      await typeInto(overrideField("prompt"), "a keep at dusk");
      await typeInto(overrideField("width"), "512");

      await act(async () => {
        action("regenerate")?.click();
      });
      // In flight: the button reports loading and is disabled.
      await waitUntil(() => action("regenerate")?.getAttribute("data-ui-state") === "loading");
      expect(action("regenerate")?.disabled).toBe(true);

      await act(async () => {
        release?.();
      });
      await flush();

      expect(requests("POST", "/chats/1/images/7/regenerate")).toHaveLength(1);
      expect(body).toEqual({ prompt: "a keep at dusk", width: 512 });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.images(1) });
      // The dialog stays open with the queued confirmation.
      expect(inspectorRoot()).not.toBeNull();
      expect(inspectorRoot()?.querySelector("[data-media-success]")?.textContent).toContain(
        "variant",
      );
      // The untouched fields were not sent, so the server inherits them.
      expect(body).not.toHaveProperty("negative");
      expect(body).not.toHaveProperty("status");
      expect(body).not.toHaveProperty("model");
    } finally {
      await view.unmount();
    }
  });

  it("reports a rejected regenerate inline", async () => {
    server.route("/chats/1/images/7/regenerate", () => ({
      status: 400,
      body: { error: "image connection is not configured", code: "not_configured" },
    }));

    const view = await openInspector();
    try {
      await press(action("regenerate"));
      await waitUntil(() => inspectorRoot()?.querySelector("[data-media-error]") !== null);
      expect(inspectorRoot()?.querySelector("[data-media-error]")?.textContent).toContain(
        "image connection is not configured",
      );
      expect(inspectorRoot()).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe("MediaInspectorDialog delete", () => {
  it("deletes only after the confirm, then invalidates and closes", async () => {
    server.route("/chats/1/images/7", () => ({ status: 204 }));
    const invalidate = vi.spyOn(getChatQueryClient(), "invalidateQueries");

    const view = await openInspector();
    try {
      await press(action("delete"));
      await waitUntil(() => confirmButton("Delete") !== null);
      // Opening the sheet issues nothing; the copy names the image id.
      expect(requests("DELETE", "/chats/1/images/7")).toHaveLength(0);
      expect(document.body.textContent).toContain("image #7");

      await press(confirmButton("Delete"));
      await waitUntil(() => inspectorRoot() === null);

      expect(requests("DELETE", "/chats/1/images/7")).toHaveLength(1);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.images(1) });
    } finally {
      await view.unmount();
    }
  });

  it("keeps the dialog and shows the server message when the delete fails", async () => {
    server.route("/chats/1/images/7", () => ({
      status: 409,
      body: { error: "image is pinned to a turn", code: "conflict" },
    }));

    const view = await openInspector();
    try {
      // The confirm sheet replaces the inspector body (the provider renders one
      // `Modal` and swaps its content), so the typed value has to survive.
      await typeInto(overrideField("prompt"), "kept");
      await press(action("delete"));
      await waitUntil(() => confirmButton("Delete") !== null);
      await press(confirmButton("Delete"));
      await waitUntil(() => inspectorRoot()?.querySelector("[data-media-error]") !== null);

      expect(inspectorRoot()).not.toBeNull();
      expect(inspectorRoot()?.querySelector("[data-media-error]")?.textContent).toContain(
        "image is pinned to a turn",
      );
      expect(overrideField("prompt")?.value).toBe("kept");
    } finally {
      await view.unmount();
    }
  });
});
