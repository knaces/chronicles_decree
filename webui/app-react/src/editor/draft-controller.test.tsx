// @vitest-environment happy-dom
// useDraft is the one dirty/save baseline for every editor surface
// (ui-editor-shell.md 4.6, 4.9, 4.10, E-03/E-04/E-12/E-18). These tests drive
// the hook through a real React root, so the effects, the module draft slice,
// and the tab registry are exercised together, including a host transfer and a
// StrictMode double mount.

import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UiStateConflictError } from "../host/ui-state-client";
import type { Row } from "../host/ui-state-client";
import { clearTabGuards, dirtySurfaceIds, isTabDirty } from "../shell/tabs/dirty-guard";
import type { KeyBinding } from "../shell/key-scope";
import { clearDraft, draftSnapshot } from "./draft-store";
import {
  SAVED_HOLD_MS,
  clearDraftRuntime,
  useDraft,
  useDraftKeyBinding,
} from "./draft-controller";
import type { DraftChannel, DraftController, DraftSaveOutcome } from "./draft-controller";
import {
  disposeUnloadGuard,
  installDirtyCountUnloadGuard,
  unloadListenerCount,
} from "./unload-guard";

const SURFACE = "settings:draft-test";
const OTHER_SURFACE = "settings:draft-other";

// Provenance proof: every form the hook builds is wrapped so the test can see
// that dirty comes from `form.isDirty`, not from a local comparer.
const isDirtyCalls = vi.hoisted(() => [] as string[]);

vi.mock("@mantine/form", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mantine/form")>();
  function useSpiedForm(input?: unknown) {
    const form = (actual.useForm as unknown as (value?: unknown) => Record<string, unknown>)(
      input,
    );
    const original = form.isDirty as (path?: string) => boolean;
    form.isDirty = ((path?: string) => {
      if (path !== undefined) isDirtyCalls.push(String(path));
      return original(path);
    }) as unknown;
    return form as unknown as ReturnType<typeof actual.useForm>;
  }
  return { ...actual, useForm: useSpiedForm as typeof actual.useForm };
});

interface WriteCall {
  next: unknown;
  token: string;
  overwrite: boolean;
}

interface Harness {
  channel: DraftChannel<unknown>;
  loads(): number;
  writes(): WriteCall[];
  /** Replaces what the next `load()` returns (an external write or re-read). */
  remote(value: Record<string, unknown>, token: string): void;
}

interface HarnessOptions {
  token?: string;
  validate?: (next: Record<string, unknown>) => Record<string, string> | null;
  reconcile?: DraftChannel<Record<string, unknown>>["reconcile"];
  writer?: (
    next: Record<string, unknown>,
    token: string,
  ) => Promise<{ value: Record<string, unknown>; token: string }>;
}

function harness(
  id: string,
  initial: Record<string, unknown>,
  options: HarnessOptions = {},
): Harness {
  let loads = 0;
  let remoteValue = initial;
  let remoteToken = options.token ?? "";
  const writes: WriteCall[] = [];
  const channel: DraftChannel<Record<string, unknown>> = {
    id,
    async load() {
      loads += 1;
      return { value: remoteValue, token: remoteToken };
    },
    async writer(next, token, writeOptions) {
      writes.push({ next, token, overwrite: writeOptions.overwrite });
      if (options.writer) return options.writer(next, token);
      remoteValue = next;
      remoteToken = `rev-${writes.length}`;
      return { value: next, token: remoteToken };
    },
    ...(options.validate ? { validate: options.validate } : {}),
    ...(options.reconcile ? { reconcile: options.reconcile } : {}),
  };
  return {
    channel: channel as DraftChannel<unknown>,
    loads: () => loads,
    writes: () => writes,
    remote(value, token) {
      remoteValue = value;
      remoteToken = token;
    },
  };
}

function conflictRow(value: unknown, revision: number): Row {
  return {
    namespace: "user",
    key: "config",
    scope: "profile",
    revision,
    schemaVersion: 1,
    updatedAt: 1000,
    bytes: 12,
    value,
  };
}

interface MountedDraft {
  api(): DraftController;
  bindings(): KeyBinding[];
  unmount(): Promise<void>;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mountDraft(
  channels: DraftChannel<unknown>[],
  options: { strict?: boolean; surfaceId?: string } = {},
): Promise<MountedDraft> {
  const surfaceId = options.surfaceId ?? SURFACE;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let latest: DraftController | null = null;
  let latestBindings: KeyBinding[] = [];
  function Probe(): null {
    const draft = useDraft(surfaceId, channels);
    latest = draft;
    latestBindings = useDraftKeyBinding(draft);
    return null;
  }
  const probe = <Probe />;
  await act(async () => {
    root.render(options.strict ? <StrictMode>{probe}</StrictMode> : probe);
  });
  await flush();
  return {
    api(): DraftController {
      if (!latest) throw new Error("draft hook is not mounted");
      return latest;
    },
    bindings: () => latestBindings,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  clearDraft(SURFACE);
  clearDraftRuntime(SURFACE);
  clearTabGuards(SURFACE);
  clearDraft(OTHER_SURFACE);
  clearDraftRuntime(OTHER_SURFACE);
  clearTabGuards(OTHER_SURFACE);
  disposeUnloadGuard();
  vi.useRealTimers();
});

describe("useDraft loading", () => {
  it("loads every channel once per surface and starts clean", async () => {
    const history = harness("history", { pull: 2 });
    const view = await mountDraft([history.channel]);
    try {
      expect(history.loads()).toBe(1);
      expect(view.api().values).toEqual({ history: { pull: 2 } });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      expect(view.api().canSave).toBe(false);
      expect(draftSnapshot(SURFACE)?.history.token).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("leaves a failed load in error and recovers through reload", async () => {
    let fail = true;
    const channel: DraftChannel<unknown> = {
      id: "history",
      async load() {
        if (fail) throw new Error("network down");
        return { value: { pull: 3 }, token: "rev-1" };
      },
      async writer(next) {
        return { value: next, token: "rev-2" };
      },
    };
    const view = await mountDraft([channel]);
    try {
      expect(view.api().status).toBe("error");
      expect(view.api().loadError).toMatchObject({
        channelId: "history",
        message: "network down",
      });
      fail = false;
      await act(async () => {
        await view.api().reload("history");
      });
      expect(view.api().values.history).toEqual({ pull: 3 });
      expect(view.api().status).toBe("clean");
      expect(view.api().loadError).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps the draft across a host transfer without a second load", async () => {
    const history = harness("history", { pull: 2 });
    const first = await mountDraft([history.channel], { strict: true });
    await act(async () => {
      first.api().setValue("history", "pull", 9);
    });
    expect(first.api().isDirty).toBe(true);
    expect(history.loads()).toBe(1);
    await first.unmount();
    // Unmount alone never clears the draft (E-04); only the owner's clearDraft.
    expect(draftSnapshot(SURFACE)?.history.values).toEqual({ pull: 9 });
    const second = await mountDraft([history.channel]);
    try {
      expect(history.loads()).toBe(1);
      expect(second.api().values.history).toEqual({ pull: 9 });
      expect(second.api().isDirty).toBe(true);
      expect(second.api().status).toBe("dirty");
    } finally {
      await second.unmount();
    }
  });
});

describe("useDraft dirty state", () => {
  it("derives dirty from the baseline and returns to clean at the baseline", async () => {
    const history = harness("history", { pull: 2, nested: { a: [1, 2] } });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      expect(view.api().isDirty).toBe(true);
      expect(view.api().status).toBe("dirty");
      expect(view.api().dirtyChannels).toEqual(["history"]);
      await act(async () => {
        view.api().setValue("history", "pull", 2);
      });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      await act(async () => {
        view.api().setValue("history", "nested.a", [1, 3]);
      });
      expect(view.api().isDirty).toBe(true);
      await act(async () => {
        view.api().setValue("history", "nested.a", [1, 2]);
      });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      expect(history.writes()).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});

describe("useDraft save", () => {
  it("validates before writing and reports invalid", async () => {
    const history = harness("history", { pull: 2 }, {
      validate: (next) => (next.pull === 1 ? { pull: "Pick a different pull" } : null),
    });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 1);
      });
      let outcome: DraftSaveOutcome = "saved";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("invalid");
      expect(history.writes()).toHaveLength(0);
      expect(view.api().status).toBe("invalid");
      expect(view.api().isDirty).toBe(true);
      expect(view.api().fieldErrors).toMatchObject({
        history: { pull: "Pick a different pull" },
      });
      expect(view.api().saveError).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("saves only dirty channels, adopts the echo, and holds saved then clean", async () => {
    const history = harness("history", { pull: 2 });
    const appearance = harness("appearance", { scheme: "dark" });
    const view = await mountDraft([history.channel, appearance.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
        view.api().setValue("appearance", "scheme", "light");
        view.api().setValue("appearance", "scheme", "dark");
      });
      expect(view.api().dirtyChannels).toEqual(["history"]);
      let outcome: DraftSaveOutcome = "error";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("saved");
      expect(history.writes()).toHaveLength(1);
      expect(history.writes()[0]).toMatchObject({ token: "", overwrite: false });
      expect(appearance.writes()).toHaveLength(0);
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("saved");
      expect(draftSnapshot(SURFACE)?.history.token).toBe("rev-1");
      await act(async () => {
        vi.advanceTimersByTime(SAVED_HOLD_MS);
      });
      expect(view.api().status).toBe("clean");
      expect(view.api().channelStatus("history")).toBe("clean");
    } finally {
      await view.unmount();
    }
  });

  it("adopts a server-derived echo so an untouched channel returns to clean", async () => {
    // Card/sheet writers echo a server-owned field (`updated_at`, an integer
    // revision) the client never sends: the echo must become the live value as
    // well as the baseline, or the region stays dirty after every clean save.
    const card = harness("card", { pull: 2, updated_at: "t1" }, {
      writer: (next) =>
        Promise.resolve({ value: { ...next, updated_at: "t2" }, token: "rev-2" }),
    });
    const view = await mountDraft([card.channel]);
    try {
      await act(async () => {
        view.api().setValue("card", "pull", 5);
      });
      let outcome: DraftSaveOutcome = "error";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("saved");
      expect(view.api().values.card).toEqual({ pull: 5, updated_at: "t2" });
      expect(draftSnapshot(SURFACE)?.card.initial).toEqual({ pull: 5, updated_at: "t2" });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().canSave).toBe(false);
      expect(view.api().channelStatus("card")).toBe("saved");
      await act(async () => {
        vi.advanceTimersByTime(SAVED_HOLD_MS);
      });
      expect(view.api().channelStatus("card")).toBe("clean");
      expect(view.api().status).toBe("clean");
    } finally {
      await view.unmount();
    }
  });

  it("adopts an integer-revision echo for a schema channel the same way", async () => {
    // Characters and promptbook echo an integer revision that is part of the
    // sheet value; the opaque token is its string form.
    const sheet = harness("sheet", { name: "Asha", updated_at: 4 }, {
      writer: (next) => Promise.resolve({ value: { ...next, updated_at: 5 }, token: "5" }),
    });
    const view = await mountDraft([sheet.channel]);
    try {
      await act(async () => {
        view.api().setValue("sheet", "name", "Rin");
      });
      let outcome: DraftSaveOutcome = "error";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("saved");
      expect(view.api().values.sheet).toEqual({ name: "Rin", updated_at: 5 });
      expect(draftSnapshot(SURFACE)?.sheet.token).toBe("5");
      expect(view.api().isDirty).toBe(false);
      expect(view.api().channelStatus("sheet")).toBe("saved");
      await act(async () => {
        vi.advanceTimersByTime(SAVED_HOLD_MS);
      });
      expect(view.api().channelStatus("sheet")).toBe("clean");
    } finally {
      await view.unmount();
    }
  });

  it("leaves a sibling channel's clean baseline alone when an echo lands", async () => {
    const card = harness("card", { pull: 2, updated_at: "t1" }, {
      writer: (next) =>
        Promise.resolve({ value: { ...next, updated_at: "t2" }, token: "rev-2" }),
    });
    const appearance = harness("appearance", { scheme: "dark" });
    const view = await mountDraft([card.channel, appearance.channel]);
    try {
      await act(async () => {
        view.api().setValue("card", "pull", 5);
      });
      await act(async () => {
        await view.api().save();
      });
      // The echo is scoped to one channel: the sibling keeps its value, its
      // baseline, and its clean status, and later edits still make it dirty.
      expect(view.api().channelStatus("appearance")).toBe("clean");
      expect(view.api().values.appearance).toEqual({ scheme: "dark" });
      expect(draftSnapshot(SURFACE)?.appearance.initial).toEqual({ scheme: "dark" });
      expect(view.api().channelStatus("card")).toBe("saved");
      await act(async () => {
        view.api().setValue("appearance", "scheme", "light");
      });
      expect(view.api().dirtyChannels).toEqual(["appearance"]);
      // Not dirty, but the `saved` hold ends: v9 clones the whole values tree on
      // any write, so the sibling edit re-mirrors every channel.
      expect(view.api().channelStatus("card")).toBe("clean");
      expect(view.api().channelStatus("appearance")).toBe("dirty");
      expect(draftSnapshot(SURFACE)?.card.initial).toEqual({ pull: 5, updated_at: "t2" });
    } finally {
      await view.unmount();
    }
  });

  it("sends the empty token on the first save and the adopted token after", async () => {
    const history = harness("history", { pull: 2 });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      await act(async () => {
        await view.api().save();
      });
      expect(history.writes()[0].token).toBe("");
      expect(draftSnapshot(SURFACE)?.history.token).toBe("rev-1");
      await act(async () => {
        view.api().setValue("history", "pull", 6);
      });
      await act(async () => {
        await view.api().save();
      });
      expect(history.writes()[1].token).toBe("rev-1");
      expect(draftSnapshot(SURFACE)?.history.token).toBe("rev-2");
    } finally {
      await view.unmount();
    }
  });

  it("keeps one save in flight and makes a second save a no-op", async () => {
    let release!: () => void;
    const history = harness("history", { pull: 2 }, {
      writer: (next) =>
        new Promise((resolve) => {
          release = () => resolve({ value: next, token: "t2" });
        }),
    });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      let first: Promise<DraftSaveOutcome> = Promise.resolve<DraftSaveOutcome>("saved");
      act(() => {
        first = view.api().save();
      });
      expect(view.api().saving).toBe(true);
      expect(view.api().status).toBe("saving");
      expect(view.api().canSave).toBe(false);
      const second = view.api().save();
      expect(second).toBe(first);
      expect(history.writes()).toHaveLength(1);
      await act(async () => {
        release();
        await first;
      });
      expect(view.api().saving).toBe(false);
      expect(history.writes()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("reports a partial two-channel save honestly", async () => {
    const history = harness("history", { pull: 2 });
    const appearance = harness("appearance", { scheme: "dark" }, {
      writer: () => Promise.reject(new Error("appearance write failed")),
    });
    const view = await mountDraft([history.channel, appearance.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
        view.api().setValue("appearance", "scheme", "light");
      });
      let outcome: DraftSaveOutcome = "saved";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("error");
      expect(history.writes()).toHaveLength(1);
      expect(appearance.writes()).toHaveLength(1);
      expect(view.api().saveError).toMatchObject({
        channelId: "appearance",
        message: "appearance write failed",
      });
      expect(view.api().channelStatus("history")).toBe("saved");
      expect(view.api().channelStatus("appearance")).toBe("error");
      expect(view.api().dirtyChannels).toEqual(["appearance"]);
      expect(view.api().isDirty).toBe(true);
      expect(view.api().status).toBe("error");
    } finally {
      await view.unmount();
    }
  });

  it("advances the baseline to the echo but keeps keystrokes typed during the write", async () => {
    let release!: () => void;
    const history = harness("history", { pull: 2, updated_at: "t1" }, {
      writer: (next) =>
        new Promise((resolve) => {
          release = () => resolve({ value: { ...next, updated_at: "t2" }, token: "t2" });
        }),
    });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      let pending: Promise<DraftSaveOutcome> = Promise.resolve<DraftSaveOutcome>("saved");
      act(() => {
        pending = view.api().save();
      });
      await act(async () => {
        view.api().setValue("history", "pull", 7);
      });
      expect(view.api().status).toBe("saving");
      await act(async () => {
        release();
        await pending;
      });
      // The edit replaced the channel value object, so the echo is not adopted
      // into the live value: the user's text survives untouched.
      expect(view.api().values.history).toEqual({ pull: 7, updated_at: "t1" });
      expect(view.api().isDirty).toBe(true);
      expect(view.api().channelStatus("history")).toBe("dirty");
      expect(draftSnapshot(SURFACE)?.history.initial).toEqual({ pull: 5, updated_at: "t2" });
      expect(draftSnapshot(SURFACE)?.history.token).toBe("t2");
      await act(async () => {
        vi.advanceTimersByTime(SAVED_HOLD_MS);
      });
      // No saved hold either: an edited channel never reports `saved`.
      expect(view.api().channelStatus("history")).toBe("dirty");
    } finally {
      await view.unmount();
    }
  });

  it("turns a token mismatch into a conflict and adopts the row on reloadChannel", async () => {
    const row = conflictRow({ pull: 9 }, 5);
    const history = harness("history", { pull: 2 }, {
      writer: () => Promise.reject(new UiStateConflictError("config changed", row)),
    });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      let outcome: DraftSaveOutcome = "saved";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("conflict");
      expect(view.api().status).toBe("conflict");
      expect(view.api().conflict).toMatchObject({
        channelId: "history",
        current: { pull: 9 },
        currentToken: "5",
      });
      expect(view.api().values.history).toEqual({ pull: 5 });
      expect(view.api().isDirty).toBe(true);
      await act(async () => {
        await view.api().reloadChannel("history");
      });
      expect(view.api().conflict).toBeNull();
      expect(view.api().values.history).toEqual({ pull: 9 });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      expect(draftSnapshot(SURFACE)?.history.token).toBe("5");
      expect(history.loads()).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("retries once with the 409 row when the channel reports a scoped reconcile", async () => {
    const row = conflictRow({ pull: 2 }, 6);
    const tokens: string[] = [];
    let draft: Record<string, unknown> = {};
    const history = harness("history", { pull: 2 }, {
      writer: (next, token) => {
        tokens.push(token);
        draft = next;
        if (tokens.length === 1) {
          return Promise.reject(new UiStateConflictError("config changed", row));
        }
        return Promise.resolve({ value: { ...next, updated_at: "t9" }, token: "rev-7" });
      },
      // Plan 4.10: the retry merges this channel's draft onto the 409 row (its
      // own domain is unchanged there), so the echo carries the user's text.
      reconcile: (current) => ({ merged: { ...current, ...draft } }),
    });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      let outcome: DraftSaveOutcome = "error";
      await act(async () => {
        outcome = await view.api().save();
      });
      expect(outcome).toBe("saved");
      expect(tokens).toEqual(["", "6"]);
      expect(history.writes()[1]).toMatchObject({ next: { pull: 5 }, token: "6" });
      expect(view.api().conflict).toBeNull();
      expect(draftSnapshot(SURFACE)?.history.token).toBe("rev-7");
      // Formerly pinned the defect: the retry's echo is adopted like any other
      // echo, so the draft keeps the user's text and the channel goes clean.
      expect(view.api().values.history).toEqual({ pull: 5, updated_at: "t9" });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().channelStatus("history")).toBe("saved");
    } finally {
      await view.unmount();
    }
  });

  it("overwrites only after validation and always without a token", async () => {
    const history = harness("history", { pull: 2 }, {
      validate: (next) =>
        typeof next.pull === "number" && next.pull > 0 ? null : { pull: "Enter a pull" },
    });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 0);
      });
      let outcome: DraftSaveOutcome = "saved";
      await act(async () => {
        outcome = await view.api().overwrite("history");
      });
      expect(outcome).toBe("invalid");
      expect(history.writes()).toHaveLength(0);
      expect(view.api().fieldErrors).toMatchObject({ history: { pull: "Enter a pull" } });
      await act(async () => {
        view.api().setValue("history", "pull", 4);
      });
      await act(async () => {
        outcome = await view.api().overwrite("history");
      });
      expect(outcome).toBe("saved");
      expect(history.writes()).toHaveLength(1);
      expect(history.writes()[0]).toMatchObject({ next: { pull: 4 }, token: "", overwrite: true });
      expect(draftSnapshot(SURFACE)?.history.token).toBe("rev-1");
    } finally {
      await view.unmount();
    }
  });
});

describe("useDraft discard and reload", () => {
  it("discards one channel or every channel back to the baseline", async () => {
    const history = harness("history", { pull: 2 });
    const appearance = harness("appearance", { scheme: "dark" });
    const view = await mountDraft([history.channel, appearance.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
        view.api().setValue("appearance", "scheme", "light");
      });
      await act(async () => {
        view.api().discard("history");
      });
      expect(view.api().values.history).toEqual({ pull: 2 });
      expect(view.api().channelStatus("history")).toBe("clean");
      expect(view.api().values.appearance).toEqual({ scheme: "light" });
      expect(view.api().channelStatus("appearance")).toBe("dirty");
      await act(async () => {
        view.api().discard();
      });
      expect(view.api().values.appearance).toEqual({ scheme: "dark" });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
    } finally {
      await view.unmount();
    }
  });

  it("reload re-runs load and resets the baseline", async () => {
    const history = harness("history", { pull: 2 });
    const view = await mountDraft([history.channel]);
    try {
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      history.remote({ pull: 8 }, "rev-9");
      await act(async () => {
        await view.api().reload("history");
      });
      expect(history.loads()).toBe(2);
      expect(view.api().values.history).toEqual({ pull: 8 });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      expect(draftSnapshot(SURFACE)?.history.token).toBe("rev-9");
    } finally {
      await view.unmount();
    }
  });
});

describe("useDraftKeyBinding", () => {
  it("binds Ctrl/Cmd+S only while dirty and no-ops during a save", async () => {
    let release!: () => void;
    const history = harness("history", { pull: 2 }, {
      writer: (next) =>
        new Promise((resolve) => {
          release = () => resolve({ value: next, token: "t2" });
        }),
    });
    const view = await mountDraft([history.channel]);
    try {
      expect(view.bindings()).toEqual([]);
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      const bindings = view.bindings();
      expect(bindings).toHaveLength(1);
      const binding = bindings[0];
      expect(binding.chord).toEqual({ key: "s", ctrl: true });
      expect(binding.allowInEditable).toBe(true);
      expect(binding.when?.()).toBe(true);
      act(() => {
        binding.run({} as KeyboardEvent);
      });
      expect(history.writes()).toHaveLength(1);
      expect(view.api().saving).toBe(true);
      const savingBindings = view.bindings();
      expect(savingBindings).toHaveLength(1);
      expect(savingBindings[0].when?.()).toBe(false);
      savingBindings[0].run({} as KeyboardEvent);
      expect(history.writes()).toHaveLength(1);
      await act(async () => {
        release();
        await Promise.resolve();
      });
      expect(view.api().saving).toBe(false);
      expect(view.api().isDirty).toBe(false);
      // Saved and clean again: the shortcut is gone rather than left stale.
      expect(view.bindings()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("registers one predicate under StrictMode and disposes it on unmount", async () => {
    const history = harness("history", { pull: 2 });
    const view = await mountDraft([history.channel], { strict: true });
    await act(async () => {
      view.api().setValue("history", "pull", 5);
    });
    expect(isTabDirty(SURFACE)).toBe(true);
    expect(dirtySurfaceIds()).toContain(SURFACE);
    await view.unmount();
    expect(isTabDirty(SURFACE)).toBe(false);
    expect(dirtySurfaceIds()).not.toContain(SURFACE);
  });
});

describe("unload guard driver", () => {
  it("arms one listener while any surface is dirty and disarms when all are clean", async () => {
    const disposeGuard = installDirtyCountUnloadGuard();
    const history = harness("history", { pull: 2 });
    const appearance = harness("appearance", { scheme: "dark" });
    const one = await mountDraft([history.channel]);
    const two = await mountDraft([appearance.channel], { surfaceId: OTHER_SURFACE });
    try {
      expect(unloadListenerCount()).toBe(0);
      await act(async () => {
        one.api().setValue("history", "pull", 5);
      });
      expect(unloadListenerCount()).toBe(1);
      await act(async () => {
        await one.api().save();
      });
      expect(unloadListenerCount()).toBe(0);
      await act(async () => {
        one.api().setValue("history", "pull", 6);
        two.api().setValue("appearance", "scheme", "light");
      });
      // Two dirty surfaces, one document listener.
      expect(unloadListenerCount()).toBe(1);
      await act(async () => {
        await one.api().save();
      });
      expect(unloadListenerCount()).toBe(1);
      await act(async () => {
        await two.api().save();
      });
      expect(unloadListenerCount()).toBe(0);
    } finally {
      await one.unmount();
      await two.unmount();
      disposeGuard();
    }
  });
});

describe("form-derived dirty", () => {
  it("consults form.isDirty and clears through the form snapshot", async () => {
    isDirtyCalls.length = 0;
    const history = harness("history", { pull: 2 });
    const view = await mountDraft([history.channel]);
    try {
      expect(isDirtyCalls).toContain("history");
      await act(async () => {
        view.api().setValue("history", "pull", 5);
      });
      expect(view.api().isDirty).toBe(true);
      expect(isDirtyCalls.filter((id) => id === "history").length).toBeGreaterThan(0);
      await act(async () => {
        await view.api().save();
      });
      // The echo advanced the snapshot and the form re-evaluated: clean with
      // no local compare helper involved.
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("saved");
      expect(draftSnapshot(SURFACE)?.history.dirty).toBe(false);
      expect(isDirtyCalls).toContain("history");
    } finally {
      await view.unmount();
    }
  });

  it("uses the form's deep compare for array channels such as party defaults", async () => {
    const defaults = harness("defaults", { party: [{ id: "a", role: "lead" }] });
    const view = await mountDraft([defaults.channel]);
    try {
      // A new array with identical content is clean (the plan's risk row).
      await act(async () => {
        view.api().setValue("defaults", "party", [{ id: "a", role: "lead" }]);
      });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      expect(draftSnapshot(SURFACE)?.defaults.dirty).toBe(false);
      await act(async () => {
        view.api().setValue("defaults", "party", [{ id: "a", role: "support" }]);
      });
      expect(view.api().isDirty).toBe(true);
      expect(view.api().status).toBe("dirty");
      expect(draftSnapshot(SURFACE)?.defaults.dirty).toBe(true);
      await act(async () => {
        view.api().setValue("defaults", "party", [{ id: "a", role: "lead" }]);
      });
      expect(view.api().isDirty).toBe(false);
      expect(draftSnapshot(SURFACE)?.defaults.dirty).toBe(false);
      expect(defaults.writes()).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });

  it("edits a nested object channel to dirty and back to clean", async () => {
    const appearance = harness("appearance", { theme: { scheme: "dark", radius: 4 } });
    const view = await mountDraft([appearance.channel]);
    try {
      await act(async () => {
        view.api().setValue("appearance", "theme.radius", 8);
      });
      expect(view.api().isDirty).toBe(true);
      expect(view.api().values.appearance).toEqual({
        theme: { scheme: "dark", radius: 8 },
      });
      await act(async () => {
        view.api().setValue("appearance", "theme.radius", 4);
      });
      expect(view.api().isDirty).toBe(false);
      expect(view.api().status).toBe("clean");
      expect(draftSnapshot(SURFACE)?.appearance.dirty).toBe(false);
    } finally {
      await view.unmount();
    }
  });
});
