// @vitest-environment happy-dom
// The page-facing bridge (ui-editor-shell.md 9.2.2/A-13): one action-region
// mapping, the per-field reset command, and the shape-tolerant pickers.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DraftController } from "../editor/draft-controller";
import { actionRegionProps, OverrideField, useConnections, useProfileSeeds } from "./page-kit";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(tree: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{tree}</MantineProvider>);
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

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function draft(overrides: Partial<DraftController> = {}): DraftController {
  const form = {
    validate: vi.fn(async () => ({ hasErrors: false, errors: {} })),
    isDirty: vi.fn(() => false),
    getInputProps: vi.fn(),
    setFieldValue: vi.fn(),
    setInitialValues: vi.fn(),
    getValues: vi.fn(() => ({})),
    getInitialValues: vi.fn(() => ({})),
    clearErrors: vi.fn(),
    values: {},
    errors: {},
  } as unknown as DraftController["form"];
  return {
    values: {},
    form,
    setValue: vi.fn(),
    isDirty: true,
    dirtyChannels: ["history"],
    status: "dirty",
    channelStatus: () => "dirty",
    saving: false,
    canSave: true,
    conflict: null,
    saveError: null,
    loadError: null,
    fieldErrors: {},
    save: vi.fn(async () => "saved" as const),
    discard: vi.fn(),
    reload: vi.fn(async () => {}),
    reloadChannel: vi.fn(async () => {}),
    overwrite: vi.fn(async () => "saved" as const),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("actionRegionProps", () => {
  it("maps the draft controller to one action region and keeps the save model", () => {
    const controller = draft({
      status: "invalid",
      fieldErrors: { history: { main_turns: "required", main_images: "bad" }, image: { style: "x" } },
      saveError: { channelId: "history", message: "write failed", requestId: "req-1" },
    });
    const props = actionRegionProps("settings:chat-config", controller, {
      saveModel: "draft",
      title: "Chat Config",
    });

    expect(props.mode).toBe("draft");
    expect(props.state).toBe("invalid");
    expect(props.invalidCount).toBe(3);
    expect(props.error).toEqual({ message: "write failed", requestId: "req-1" });
    expect(props.conflict).toBe(false);
    expect(props.onReload).toBeUndefined();
    expect(props.onOverwrite).toBeUndefined();
  });

  it("wires Reload/Overwrite to the conflicting channel only", () => {
    const controller = draft({
      status: "conflict",
      conflict: { channelId: "appearance", message: "changed" },
    });
    const props = actionRegionProps("settings:chat-config", controller, {
      saveModel: "draft",
      title: "Chat Config",
    });

    props.onReload?.();
    props.onOverwrite?.();
    expect(controller.reloadChannel).toHaveBeenCalledWith("appearance");
    expect(controller.overwrite).toHaveBeenCalledWith("appearance");
    expect(props.conflict).toBe(true);
  });

  it("passes command/readonly through and discards on Cancel", async () => {
    const controller = draft();
    const command = actionRegionProps("settings:shared", controller, {
      saveModel: "command",
      title: "Shared folders",
    });
    expect(command.mode).toBe("command");

    command.onCancel?.();
    await flush();
    expect(controller.discard).toHaveBeenCalledTimes(1);
  });
});

describe("OverrideField", () => {
  it("POSTs the shipped-reset body and reports success through onReset", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => "{}",
      };
    });
    const onReset = vi.fn();
    const view = await mount(
      <OverrideField
        label="Image style"
        ids={["image"]}
        fields={{ image: ["image_style"] }}
        onReset={onReset}
      />,
    );
    try {
      const reset = view.container.querySelector<HTMLButtonElement>(
        "[data-ui-override-reset]",
      );
      await act(async () => {
        reset?.click();
      });
      await flush();
      expect(calls).toEqual([
        {
          url: "/profile/seeds/reimport",
          body: { ids: ["image"], fields: { image: ["image_style"] }, mode: "accept" },
        },
      ]);
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector("[data-ui-override-error]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows the failure inline instead of a silent no-op", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "seed reimport failed" }),
      text: async () => "",
    }));
    const view = await mount(
      <OverrideField label="Focus" ids={["image"]} fields={{ image: ["focus"] }} />,
    );
    try {
      await act(async () => {
        view.container.querySelector<HTMLButtonElement>("[data-ui-override-reset]")?.click();
      });
      await flush();
      expect(
        view.container.querySelector("[data-ui-override-error]")?.textContent,
      ).toBe("seed reimport failed");
    } finally {
      await view.unmount();
    }
  });
});

function ConnectionsProbe(): ReactElement {
  const connections = useConnections();
  return (
    <div data-ui-probe>
      {connections.data === undefined ? "pending" : JSON.stringify(connections.data)}
    </div>
  );
}

function ProfileSeedsProbe(): ReactElement {
  const seeds = useProfileSeeds();
  return (
    <div data-ui-seeds-probe>
      {seeds.data === undefined ? "pending" : JSON.stringify(seeds.data)}
    </div>
  );
}

describe("useConnections", () => {
  it("tolerates `{ connections?: unknown[] }` and keeps rows with a numeric id", async () => {
    vi.stubGlobal("fetch", async () => {
      const body = {
        connections: [
          { id: 2, name: "Chat", type: "chat" },
          { id: "3", name: "Image", type: "image" },
          { name: "no id" },
          "junk",
        ],
      };
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = await mount(
      <QueryClientProvider client={client}>
        <ConnectionsProbe />
      </QueryClientProvider>,
    );
    try {
      await flush();
      await flush();
      const text = view.container.querySelector("[data-ui-probe]")?.textContent ?? "";
      expect(text).toContain('"id":2');
      expect(text).toContain('"name":"Image"');
      expect(text).not.toContain("no id");
      expect(text).not.toContain("junk");
    } finally {
      await view.unmount();
      client.clear();
    }
  });
});

describe("useProfileSeeds", () => {
  it("returns the raw `GET /profile/seeds` body for the page to narrow", async () => {
    vi.stubGlobal("fetch", async () => {
      const body = { seeds: [{ unit: "image" }], update: { available: false } };
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = await mount(
      <QueryClientProvider client={client}>
        <ProfileSeedsProbe />
      </QueryClientProvider>,
    );
    try {
      await flush();
      await flush();
      expect(
        view.container.querySelector("[data-ui-seeds-probe]")?.textContent,
      ).toContain('"unit":"image"');
    } finally {
      await view.unmount();
      client.clear();
    }
  });
});
