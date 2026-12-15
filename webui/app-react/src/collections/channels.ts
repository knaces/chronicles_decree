// Entity/command channel factories (ui-collections-guided.md 5.2, 7.1). Each
// factory returns the P4A `DraftChannel` shape exactly, so a collection page
// builds one channel per server write and `useDraft` keeps its single baseline.
//
// Token rule (one owner here): `""` means unsupported, so the writer receives
// `""` and the API helper omits `expected_updated_at`; an overwrite also sends
// `""`. A 409 is never caught: the thrown `ApiError` travels out untouched so
// `editor/conflict.tsx` maps it. Command channels are not drafts at all.

import type { DraftChannel } from "../editor/draft-controller";
import { opaqueToken } from "../editor/draft-store";
import type { DraftToken } from "../editor/draft-store";

/** One load/write echo: the entity value plus its opaque conditional token. */
export interface EntityEcho<T> {
  value: T;
  token?: unknown;
}

export interface EntityChannelOptions<T> {
  /** Stable channel id inside one surface (`${surfaceId}#${entryKey}`). */
  id: string;
  load(): Promise<EntityEcho<T>>;
  write(
    next: T,
    token: DraftToken,
    opts: { overwrite: boolean },
  ): Promise<EntityEcho<T>>;
  validate?(next: T): Record<string, string> | null;
}

/**
 * One entity writer behind the conditional contract. The draft token is passed
 * through byte for byte; an overwrite always passes `""`, so the API helper
 * sends no `expected_updated_at` even if a token was loaded.
 */
export function entityChannel<T>(options: EntityChannelOptions<T>): DraftChannel<T> {
  return {
    id: options.id,
    async load() {
      const loaded = await options.load();
      return { value: loaded.value, token: opaqueToken(loaded.token) };
    },
    async writer(next, token, opts) {
      const writeToken = opts.overwrite ? "" : token;
      const echo = await options.write(next, writeToken, opts);
      return { value: echo.value, token: opaqueToken(echo.token) };
    },
    ...(options.validate ? { validate: options.validate } : {}),
  };
}

export interface CreateChannelOptions<T> {
  id: string;
  /** The blank create form value; never read from the server. */
  empty: T;
  write(next: T): Promise<EntityEcho<T>>;
  validate?(next: T): Record<string, string> | null;
}

/**
 * A create form channel. It always carries token `""`: a create has no prior
 * row to conflict with, and a name collision is the server's inline error.
 */
export function createChannel<T>(options: CreateChannelOptions<T>): DraftChannel<T> {
  return {
    id: options.id,
    async load() {
      return { value: options.empty, token: "" };
    },
    async writer(next) {
      const echo = await options.write(next);
      return { value: echo.value, token: "" };
    },
    ...(options.validate ? { validate: options.validate } : {}),
  };
}

export interface CommandChannelHandle {
  readonly id: string;
  /** True while `execute` runs; a second call while running is a no-op. */
  running: boolean;
  execute(): Promise<void>;
}

/**
 * A dependency-free command handle for duplicate/export/delete/test. It has no
 * values, no dirty baseline, and no conflict vocabulary: a failure rejects to
 * the caller, which owns the inline message.
 */
export function commandChannel(options: {
  id: string;
  run(): Promise<void>;
}): CommandChannelHandle {
  const handle: CommandChannelHandle = {
    id: options.id,
    running: false,
    async execute() {
      if (handle.running) return;
      handle.running = true;
      try {
        await options.run();
      } finally {
        handle.running = false;
      }
    },
  };
  return handle;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The opaque conditional token of one entity: the RFC3339Nano envelope token
 * (`updated_at_token`) when present, else the row `updated_at`. Anything else is
 * `""`, which the writer treats as an unconditional write.
 */
export function tokenOf(entity: unknown): DraftToken {
  if (!isRecord(entity)) return "";
  const envelope = opaqueToken(entity.updated_at_token);
  return envelope !== "" ? envelope : opaqueToken(entity.updated_at);
}
