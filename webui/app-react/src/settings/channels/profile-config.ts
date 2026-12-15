// Profile-config channels (ui-editor-shell.md 9.2.3, A-18).
//
// One writer per channel, transport-shaped and never page-shaped. A config
// channel loads and writes only its own dotted `user.config` leaves through
// `GET`/`PATCH /user`; it never reads or rewrites a whole config root, so two
// pages that share one root (`image`, `universe_generation`) cannot clobber each
// other's fields.
//
// Channel value shape: the leaf set keyed by the path BELOW its first segment.
// `history.main_turns` -> `{ main_turns }`, so the form path is
// `history.main_turns` (channel id + page field) and the config root is restored
// on write. Two paths in one channel may not share that key, which is what makes
// the mapping unambiguous; a duplicate throws at construction.
//
// A dotless path is a whole config root (`characters`, `promptbook`) and is
// keyed by the path itself, so a root array is read and replaced whole while
// sibling roots stay untouched (A-18 extension). Root and dotted paths share
// one key namespace: `characters` collides with `x.characters`.
//
// Write shape: one nested `PATCH /user` partial plus `clear`. The token is the
// profile row `updated_at`; it is loaded and returned but NOT sent until the
// A-12 write-route half lands, so no P4A config page renders a fabricated
// conflict (plan 4.10 last bullet). `reconcile` is deliberately absent.

import { apiJSON } from "../../api/http";
import type { DraftChannel } from "../../editor/draft-controller";
import { opaqueToken } from "../../editor/draft-store";

export interface ProfileResponse {
  name?: string;
  note?: string;
  config?: Record<string, unknown>;
  updated_at?: string;
  [key: string]: unknown;
}

export interface ProfilePatchBody {
  name?: string;
  note?: string;
  config?: Record<string, unknown>;
  clear?: string[];
  /** A-12 conditional token; omitted (not blank) means an unconditional write. */
  expected_updated_at?: string;
}

export function readProfile(): Promise<ProfileResponse> {
  return apiJSON<ProfileResponse>("/user");
}

/** Sparse profile update; `config` deep-merges and `clear` removes dotted leaves. */
export function patchProfile(body: ProfilePatchBody): Promise<ProfileResponse> {
  return apiJSON<ProfileResponse>("/user", { method: "PATCH", body });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads one dotted leaf; `undefined` when any segment is absent or not an object. */
export function readConfigPath(config: unknown, path: string): unknown {
  let cursor: unknown = config;
  for (const segment of path.split(".")) {
    if (!isRecord(cursor)) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

function writeConfigPath(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const segments = path.split(".");
  let cursor = target;
  for (const segment of segments.slice(0, -1)) {
    const next = cursor[segment];
    if (isRecord(next)) {
      cursor = next;
    } else {
      const created: Record<string, unknown> = {};
      cursor[segment] = created;
      cursor = created;
    }
  }
  cursor[segments[segments.length - 1]] = value;
}

/**
 * The page-facing field key: everything below the config root segment, or the
 * whole path for a root key (`characters`). Exported so a page binds
 * `setValue(channelId, configFieldKey("party.enabled"), value)` without
 * re-deriving the keying rule.
 */
export function configFieldKey(path: string): string {
  const index = path.indexOf(".");
  return index < 0 ? path : path.slice(index + 1);
}

/**
 * Copies only the named leaves of `config`, keyed by their field key. A dotless
 * path copies a whole root value (an array, e.g. `characters`). Absent leaves
 * are omitted, never defaulted here.
 */
export function pickPaths(
  config: unknown,
  paths: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of paths) {
    const value = readConfigPath(config, path);
    if (value === undefined) continue;
    writeConfigPath(out, configFieldKey(path), value);
  }
  return out;
}

/**
 * Rebuilds one nested PATCH partial from a field-keyed channel value: each full
 * path reads its key in `values` and is written back under its config root.
 */
export function buildNestedPatch(
  paths: readonly string[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of paths) {
    const value = readConfigPath(values, configFieldKey(path));
    if (value === undefined) continue;
    writeConfigPath(out, path, value);
  }
  return out;
}

export interface ConfigChannelOptions {
  /** Stable channel id inside one surface (`history`, `images`, `roles`, ...). */
  id: string;
  /** Dotted `user.config` leaves, or one dotless root (`characters`). */
  paths: readonly string[];
  /** Fills absent leaves (a page's resolved defaults) before the baseline lands. */
  fill?(
    current: Record<string, unknown>,
  ): Record<string, unknown> | Promise<Record<string, unknown>>;
  validate?(next: Record<string, unknown>): Record<string, string> | null;
  /** Full config paths to remove instead of writing (e.g. a `0` role id). */
  clear?(next: Record<string, unknown>): readonly string[];
}

/** One leaf- or root-scoped profile config channel (A-18). */
export function createConfigChannel(
  opts: ConfigChannelOptions,
): DraftChannel<Record<string, unknown>> {
  const paths = [...opts.paths];
  const keys = new Set<string>();
  for (const path of paths) {
    const key = configFieldKey(path);
    if (keys.has(key)) {
      throw new Error(
        `profile config channel "${opts.id}": duplicate leaf "${key}" (${path})`,
      );
    }
    keys.add(key);
  }

  return {
    id: opts.id,
    async load() {
      const profile = await readProfile();
      let value = pickPaths(profile.config, paths);
      if (opts.fill) value = await opts.fill(value);
      return { value, token: opaqueToken(profile.updated_at) };
    },
    // `_token` is carried for the A-12 conditional half only; until the route
    // accepts `expectedUpdatedAt` this write is unconditional.
    async writer(next, _token) {
      const cleared = [...(opts.clear?.(next) ?? [])];
      const clearedSet = new Set(cleared);
      const config = buildNestedPatch(
        paths.filter((path) => !clearedSet.has(path)),
        next,
      );
      const body: ProfilePatchBody = {};
      if (Object.keys(config).length > 0) body.config = config;
      if (cleared.length > 0) body.clear = cleared;
      const profile =
        body.config === undefined && body.clear === undefined
          ? await readProfile()
          : await patchProfile(body);
      return { value: pickPaths(profile.config, paths), token: opaqueToken(profile.updated_at) };
    },
    validate: opts.validate,
  };
}

export interface IdentityValue {
  name: string;
  note: string;
}

/** Profile & account identity (5.5); `updated_at` is the token, unconditional. */
export function createIdentityChannel(): DraftChannel<IdentityValue> {
  return {
    id: "identity",
    async load() {
      const profile = await readProfile();
      return {
        value: { name: profile.name ?? "", note: profile.note ?? "" },
        token: opaqueToken(profile.updated_at),
      };
    },
    async writer(next, _token) {
      const name = typeof next.name === "string" ? next.name : "";
      const note = typeof next.note === "string" ? next.note : "";
      const profile = await patchProfile({ name, note });
      return {
        value: { name: profile.name ?? "", note: profile.note ?? "" },
        token: opaqueToken(profile.updated_at),
      };
    },
    validate(next) {
      return typeof next.name === "string" && next.name.trim() !== ""
        ? null
        : { name: "Name is required" };
    },
  };
}
