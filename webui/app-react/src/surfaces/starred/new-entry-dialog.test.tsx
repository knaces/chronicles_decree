// @vitest-environment happy-dom
// New starred entry dialog (ui-remaining-surfaces.md 13 P5.4b row 13, D-4b-6):
// the `note <n>` prefill, the two-step create-then-star flow, an inline 409 from
// step 1, and the step-2 failure whose Retry repeats only the starring write.
// The dialog never closes before step 2 succeeds.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { ModalsProvider, modals } from "@mantine/modals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "../../api/http";
import { overlayStack } from "../../shell/overlay-stack";
import { flush, waitUntil } from "../../test/wait-for";
import { firstFreeNoteName } from "./starred-queries";
import { openNewEntryDialog } from "./new-entry-dialog";
import type { NewEntryHost } from "./new-entry-dialog";

vi.setConfig({ testTimeout: 20_000 });

function dialogRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-ui-starred-dialog="new"]');
}

function nameInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>("input[data-ui-starred-name]");
}

function noteInput(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>("textarea[data-ui-starred-note]");
}

function submitButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>("[data-ui-starred-dialog-submit]");
}

async function type(
  input: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
): Promise<void> {
  if (!input) throw new Error("input missing");
  const prototype =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error("value setter missing");
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function click(node: Element | null): Promise<void> {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    (node as HTMLElement).click();
  });
  await flush();
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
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

let client: QueryClient;

async function open(host: NewEntryHost): Promise<Mounted> {
  const view = await mount(
    <MantineProvider>
      <ModalsProvider>
        <QueryClientProvider client={client}>
          <button type="button" data-open onClick={() => openNewEntryDialog(host)}>
            open
          </button>
        </QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>,
  );
  await click(view.container.querySelector("[data-open]"));
  await waitUntil(() => dialogRoot() !== null);
  return view;
}

function host(overrides: Partial<NewEntryHost> = {}): {
  host: NewEntryHost;
  create: ReturnType<typeof vi.fn>;
  star: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn(async () => {});
  const star = vi.fn(async () => {});
  return {
    create,
    star,
    host: { initialName: "note 1", create, star, ...overrides },
  };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(async () => {
  await act(async () => {
    modals.closeAll();
  });
  client.clear();
  vi.restoreAllMocks();
  overlayStack.clear();
  document.body.innerHTML = "";
});

describe("new entry dialog", () => {
  it("prefills the first free `note <n>` name", async () => {
    const { host: entryHost } = host({ initialName: firstFreeNoteName(["note 1", "note 3"]) });
    const view = await open(entryHost);
    try {
      expect(nameInput()?.value).toBe("note 2");
      expect(noteInput()).not.toBeNull();
      expect((submitButton()?.textContent ?? "").trim()).toBe("Create");
    } finally {
      await view.unmount();
    }
  });

  it("creates the entry, then stars it, and only then closes", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const { host: entryHost, create, star } = host();
    create.mockImplementation(async () => {
      calls.push("create");
    });
    star.mockImplementation(async () => {
      calls.push("star");
      await gate;
    });

    const view = await open(entryHost);
    try {
      await type(noteInput(), "my note");
      await click(submitButton());
      await waitUntil(() => star.mock.calls.length === 1);

      expect(create).toHaveBeenCalledWith("note 1", "my note");
      expect(star).toHaveBeenCalledWith("note 1");
      expect(calls).toEqual(["create", "star"]);
      // Step 2 is still in flight: the dialog must stay open.
      expect(dialogRoot()).not.toBeNull();

      await act(async () => {
        release?.();
      });
      await waitUntil(() => dialogRoot() === null);
    } finally {
      await view.unmount();
    }
  });

  it("keeps a 409 from step 1 inline without starring", async () => {
    const { host: entryHost, create, star } = host();
    create.mockRejectedValueOnce(new ApiError(409, "entry already exists", "conflict"));

    const view = await open(entryHost);
    try {
      await click(submitButton());
      await waitUntil(() => dialogRoot() !== null);
      expect(
        dialogRoot()?.querySelector('[data-ui-starred-dialog-error="true"]')?.textContent,
      ).toContain("entry already exists");
      expect(star).not.toHaveBeenCalled();
      expect(nameInput()?.value).toBe("note 1");
    } finally {
      await view.unmount();
    }
  });

  it("retries only the starring write after step 2 fails", async () => {
    const { host: entryHost, create, star } = host();
    star.mockRejectedValueOnce(new ApiError(500, "star failed"));

    const view = await open(entryHost);
    try {
      await click(submitButton());
      await waitUntil(
        () => dialogRoot()?.querySelector('[data-ui-starred-dialog-error="true"]') !== null,
      );
      const error = dialogRoot()?.querySelector('[data-ui-starred-dialog-error="true"]')?.textContent;
      expect(error).toContain('Entry "note 1" was created');
      expect(error).toContain("star failed");
      expect((submitButton()?.textContent ?? "").trim()).toBe("Retry");
      expect(create).toHaveBeenCalledTimes(1);

      await click(submitButton());
      await waitUntil(() => dialogRoot() === null);
      expect(create).toHaveBeenCalledTimes(1);
      expect(star).toHaveBeenCalledTimes(2);
      expect(star.mock.calls[1]).toEqual(["note 1"]);
    } finally {
      await view.unmount();
    }
  });
});
