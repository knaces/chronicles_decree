// Framework-free transport for per-UI state rows (ui-state-store.md 7, 8, 12,
// 13.1). No React, no cache, no concern names: the only identity is the ui id
// bound in the constructor. Callers below this layer never build a URL and
// never pass a ui id.
//
// Write state machine per row address: 300 ms debounce, single flight,
// deep-equal skip against the last server-returned value, patch 409 re-read +
// re-apply + retry (3 attempts), value 409 reports a conflict.

export interface RowAddress {
  namespace: string;
  key: string;
  scope: string;
}

export interface Row extends RowAddress {
  revision: number;
  schemaVersion: number;
  updatedAt: number;
  bytes: number;
  value: unknown;
}

export interface Limits {
  rowsPerUI: number;
  bytesPerUI: number;
  bytesPerProfile: number;
}

export interface IndexRow extends RowAddress {
  revision: number;
  schemaVersion: number;
  updatedAt: number;
  bytes: number;
}

export interface ReadResult {
  ui: string;
  limits: Limits;
  rows: Row[];
}

export interface IndexResult {
  ui: string;
  limits: Limits;
  rows: IndexRow[];
  usage: { rows: number; bytes: number };
}

export interface PutRequest {
  revision: number;
  schemaVersion?: number;
  value?: unknown;
  patch?: Record<string, unknown>;
  overwrite?: boolean;
}

export interface QueuedWrite {
  mode: "value" | "patch";
  value: unknown;
  patch?: Record<string, unknown>;
  revision: number;
  schemaVersion?: number;
}

export interface WriteSink {
  saved(row: Row): void;
  conflict(error: UiStateConflictError): void;
  limit(error: UiStateLimitError): void;
  tooLarge(error: UiStateTooLargeError): void;
  stale(error: Error): void;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class UiStateConflictError extends Error {
  readonly current?: Row;

  constructor(message: string, current?: Row) {
    super(message);
    this.name = "UiStateConflictError";
    this.current = current;
  }
}

export class UiStateLimitError extends Error {
  readonly limit: string;
  readonly cap: number;
  readonly current: number;

  constructor(message: string, limit: string, cap: number, current: number) {
    super(message);
    this.name = "UiStateLimitError";
    this.limit = limit;
    this.cap = cap;
    this.current = current;
  }
}

export class UiStateTooLargeError extends Error {
  readonly bytes: number;
  readonly cap: number;

  constructor(message: string, bytes: number, cap: number) {
    super(message);
    this.name = "UiStateTooLargeError";
    this.bytes = bytes;
    this.cap = cap;
  }
}

const JSON_HEADERS = { "content-type": "application/json" };

const DEFAULT_SCOPE = "ui";

const DEFAULT_DEBOUNCE_MS = 300;

// Total attempts for a patch that keeps hitting a revision conflict.
const DEFAULT_ATTEMPTS = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

function addressKey(address: RowAddress): string {
  // The grammar bans ":" from namespace and key, so this shape is unambiguous.
  return `${address.namespace}:${address.key}:${address.scope}`;
}

function toLimits(raw: unknown): Limits {
  const record = isRecord(raw) ? raw : {};
  return {
    rowsPerUI: numberOf(record.rowsPerUI, 0),
    bytesPerUI: numberOf(record.bytesPerUI, 0),
    bytesPerProfile: numberOf(record.bytesPerProfile, 0),
  };
}

function toRow(raw: unknown): Row {
  const record = isRecord(raw) ? raw : {};
  return {
    namespace: typeof record.namespace === "string" ? record.namespace : "",
    key: typeof record.key === "string" ? record.key : "",
    scope: typeof record.scope === "string" ? record.scope : DEFAULT_SCOPE,
    revision: numberOf(record.revision, 0),
    schemaVersion: numberOf(record.schemaVersion, 1),
    updatedAt: numberOf(record.updatedAt, 0),
    bytes: numberOf(record.bytes, 0),
    value: record.value,
  };
}

function toIndexRow(raw: unknown): IndexRow {
  const row = toRow(raw);
  return {
    namespace: row.namespace,
    key: row.key,
    scope: row.scope,
    revision: row.revision,
    schemaVersion: row.schemaVersion,
    updatedAt: row.updatedAt,
    bytes: row.bytes,
  };
}

function globalFetch(): FetchLike {
  const fetchFn = (globalThis as { fetch?: FetchLike }).fetch;
  if (typeof fetchFn !== "function") throw new Error("ui state: fetch is unavailable");
  // Bind the receiver: some browsers reject a detached window.fetch.
  return fetchFn.bind(globalThis) as FetchLike;
}

export class UIStateClient {
  readonly uiId: string;

  private readonly fetchFn: FetchLike;
  private readonly debounceMs: number;
  private readonly maxAttempts: number;

  private readonly pending = new Map<string, QueuedWrite>();
  private readonly addresses = new Map<string, RowAddress>();
  private readonly sinks = new Map<string, WriteSink>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly lastSaved = new Map<string, Row>();

  private disposed = false;

  constructor(opts: {
    uiId: string;
    fetch?: FetchLike;
    debounceMs?: number;
    retries?: number;
    now?: () => number;
  }) {
    this.uiId = opts.uiId;
    this.fetchFn = opts.fetch ?? globalFetch();
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    // retries is the total attempt budget for one patch conflict chain.
    this.maxAttempts = Math.max(1, opts.retries ?? DEFAULT_ATTEMPTS);
  }

  async read(request: { scopes: string[]; select: Record<string, string[]> }): Promise<ReadResult> {
    const { res, body } = await this.send("/ui-state/read", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ ui: this.uiId, scopes: request.scopes, select: request.select }),
    });
    if (!res.ok) throw this.errorFor(res.status, body);
    const record = isRecord(body) ? body : {};
    const rawRows = Array.isArray(record.rows) ? record.rows : [];
    return {
      ui: typeof record.ui === "string" ? record.ui : this.uiId,
      limits: toLimits(record.limits),
      rows: rawRows.map(toRow),
    };
  }

  async get(namespace: string, key: string, scope: string = DEFAULT_SCOPE): Promise<Row | undefined> {
    const { res, body } = await this.send(this.rowUrl(namespace, key, scope));
    if (res.status === 404) return undefined;
    if (!res.ok) throw this.errorFor(res.status, body);
    return toRow(body);
  }

  async put(
    namespace: string,
    key: string,
    request: PutRequest,
    scope: string = DEFAULT_SCOPE,
  ): Promise<Row> {
    const payload: Record<string, unknown> = {};
    if (request.overwrite) {
      payload.overwrite = true;
      payload.value = request.value;
    } else {
      payload.revision = request.revision;
      if (request.schemaVersion !== undefined) payload.schemaVersion = request.schemaVersion;
      if (request.patch !== undefined) payload.patch = request.patch;
      else payload.value = request.value;
    }
    const { res, body } = await this.send(this.rowUrl(namespace, key, scope), {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw this.errorFor(res.status, body);
    return toRow(body);
  }

  async remove(namespace: string, key: string, scope: string = DEFAULT_SCOPE): Promise<void> {
    const { res, body } = await this.send(this.rowUrl(namespace, key, scope), { method: "DELETE" });
    if (!res.ok) throw this.errorFor(res.status, body);
  }

  async resetNamespace(namespace: string, scope: string = DEFAULT_SCOPE): Promise<void> {
    const url = `/ui-state/${encode(this.uiId)}/${encode(namespace)}?scope=${encode(scope)}`;
    const { res, body } = await this.send(url, { method: "DELETE" });
    if (!res.ok) throw this.errorFor(res.status, body);
  }

  async resetUI(): Promise<void> {
    const { res, body } = await this.send(`/ui-state/${encode(this.uiId)}`, { method: "DELETE" });
    if (!res.ok) throw this.errorFor(res.status, body);
  }

  async index(opts: { scope?: string; namespace?: string } = {}): Promise<IndexResult> {
    const params = new URLSearchParams();
    if (opts.scope) params.set("scope", opts.scope);
    if (opts.namespace) params.set("namespace", opts.namespace);
    const query = params.toString();
    const url = `/ui-state/${encode(this.uiId)}${query ? `?${query}` : ""}`;
    const { res, body } = await this.send(url);
    if (!res.ok) throw this.errorFor(res.status, body);
    const record = isRecord(body) ? body : {};
    const rawRows = Array.isArray(record.rows) ? record.rows : [];
    const usage = isRecord(record.usage) ? record.usage : {};
    return {
      ui: typeof record.ui === "string" ? record.ui : this.uiId,
      limits: toLimits(record.limits),
      rows: rawRows.map(toIndexRow),
      usage: { rows: numberOf(usage.rows, 0), bytes: numberOf(usage.bytes, 0) },
    };
  }

  /**
   * The only write path a row store uses. A newer write supersedes a queued
   * one; the first queued write arms the debounce timer.
   */
  queue(address: RowAddress, write: QueuedWrite, sink: WriteSink): void {
    if (this.disposed) return;
    const key = addressKey(address);
    this.pending.set(key, write);
    this.addresses.set(key, address);
    this.sinks.set(key, sink);
    if (!this.timers.has(key) && !this.inFlight.has(key)) {
      const timer = setTimeout(() => {
        this.timers.delete(key);
        void this.start(key, address);
      }, this.debounceMs);
      this.timers.set(key, timer);
    }
  }

  hasPending(address: RowAddress): boolean {
    const key = addressKey(address);
    return this.pending.has(key) || this.inFlight.has(key);
  }

  async flush(address?: RowAddress): Promise<void> {
    if (this.disposed) return;
    if (address) {
      const key = addressKey(address);
      this.clearTimer(key);
      this.addresses.set(key, address);
      await this.drain(key, address);
      return;
    }
    // Flush every address and await every in-flight write, including writes
    // queued while a flight was running.
    for (;;) {
      const keys = new Set([...this.pending.keys(), ...this.inFlight.keys()]);
      if (keys.size === 0) return;
      for (const key of keys) this.clearTimer(key);
      await Promise.all(
        [...keys].map(async (key) => {
          const known = this.addresses.get(key);
          if (known) await this.drain(key, known);
          else {
            const flight = this.inFlight.get(key);
            if (flight) await flight;
          }
        }),
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
    this.addresses.clear();
  }

  private rowUrl(namespace: string, key: string, scope: string): string {
    return `/ui-state/${encode(this.uiId)}/${encode(namespace)}/${encode(key)}?scope=${encode(scope)}`;
  }

  private async send(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<{ res: { ok: boolean; status: number }; body: unknown }> {
    const res = await this.fetchFn(url, init);
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { res, body };
  }

  private errorFor(status: number, body: unknown): Error {
    const record = isRecord(body) ? body : {};
    const message = typeof record.error === "string" ? record.error : `HTTP ${status}`;
    const code = typeof record.code === "string" ? record.code : "";
    if (status === 409 && code === "ui_state_conflict") {
      const current = isRecord(record.current) ? toRow(record.current) : undefined;
      return new UiStateConflictError(message, current);
    }
    if (status === 409 && code === "ui_state_limit") {
      return new UiStateLimitError(
        message,
        typeof record.limit === "string" ? record.limit : "",
        numberOf(record.cap, 0),
        numberOf(record.current, 0),
      );
    }
    if (status === 413 && code === "ui_state_too_large") {
      return new UiStateTooLargeError(message, numberOf(record.bytes, 0), numberOf(record.cap, 0));
    }
    return new Error(`ui state: ${status} ${message}`);
  }

  private clearTimer(key: string): void {
    const timer = this.timers.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(key);
  }

  private start(key: string, address: RowAddress): Promise<void> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const flight = this.run(key, address).finally(() => {
      if (this.inFlight.get(key) === flight) this.inFlight.delete(key);
    });
    this.inFlight.set(key, flight);
    return flight;
  }

  private async drain(key: string, address: RowAddress): Promise<void> {
    for (;;) {
      const flight = this.inFlight.get(key);
      if (flight) {
        await flight;
        continue;
      }
      if (!this.pending.has(key)) return;
      await this.start(key, address);
    }
  }

  private async run(key: string, address: RowAddress): Promise<void> {
    while (this.pending.has(key)) {
      const write = this.pending.get(key);
      if (!write) return;
      this.pending.delete(key);
      const sink = this.sinks.get(key);
      if (!sink) continue;
      const keepGoing = await this.push(key, address, write, sink);
      if (!keepGoing) {
        // Terminal failure: drop anything queued behind it so a stale write
        // cannot immediately run the same losing race again.
        this.drop(key);
        return;
      }
    }
  }

  private drop(key: string): void {
    this.pending.delete(key);
    this.clearTimer(key);
  }

  private remember(key: string, row: Row): void {
    this.lastSaved.set(key, row);
  }

  /** One queued write. True means "keep the loop going", false means terminal. */
  private async push(
    key: string,
    address: RowAddress,
    write: QueuedWrite,
    sink: WriteSink,
  ): Promise<boolean> {
    if (this.lastSaved.has(key)) {
      const last = this.lastSaved.get(key);
      if (last && deepEqual(write.value, last.value)) {
        // The server already holds this exact value; no request is needed.
        sink.saved(last);
        return true;
      }
    }
    if (write.mode === "patch") return this.pushPatch(key, address, write, sink);
    try {
      const row = await this.put(
        address.namespace,
        address.key,
        { revision: write.revision, schemaVersion: write.schemaVersion, value: write.value },
        address.scope,
      );
      this.remember(key, row);
      sink.saved(row);
      return true;
    } catch (err) {
      this.fail(key, write, sink, err);
      return false;
    }
  }

  private fail(key: string, write: QueuedWrite, sink: WriteSink, err: unknown): void {
    if (err instanceof UiStateConflictError) {
      // A stale full document must never overwrite another window's work.
      sink.conflict(err);
      return;
    }
    if (err instanceof UiStateLimitError) {
      sink.limit(err);
      return;
    }
    if (err instanceof UiStateTooLargeError) {
      sink.tooLarge(err);
      return;
    }
    sink.stale(err instanceof Error ? err : new Error(String(err)));
  }

  private async pushPatch(
    key: string,
    address: RowAddress,
    write: QueuedWrite,
    sink: WriteSink,
  ): Promise<boolean> {
    const patch = write.patch ?? {};
    let revision = write.revision;
    let schemaVersion = write.schemaVersion;
    let value = write.value;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        // The first attempt is the cheap merge; a retry rewrites the merged
        // document at the fresh revision so the compare token stays exact.
        const request: PutRequest =
          attempt === 1
            ? { revision, schemaVersion, patch }
            : { revision, schemaVersion, value };
        const row = await this.put(address.namespace, address.key, request, address.scope);
        this.remember(key, row);
        sink.saved(row);
        return true;
      } catch (err) {
        if (!(err instanceof UiStateConflictError)) {
          this.fail(key, write, sink, err);
          return false;
        }
        if (attempt >= this.maxAttempts) {
          sink.stale(err);
          return false;
        }
        let current: Row | undefined = err.current;
        if (!current) {
          try {
            current = await this.get(address.namespace, address.key, address.scope);
          } catch (readErr) {
            sink.stale(readErr instanceof Error ? readErr : err);
            return false;
          }
        }
        if (!current) {
          // The row was deleted underneath the patch; a merge has no target.
          sink.stale(err);
          return false;
        }
        revision = current.revision;
        schemaVersion = current.schemaVersion;
        value = mergePatch(current.value, patch);
      }
    }
    return false;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** RFC 7396 merge patch: null deletes, objects merge, everything else replaces. */
export function mergePatch(target: unknown, patch: Record<string, unknown>): unknown {
  const result: Record<string, unknown> = isPlainObject(target) ? { ...target } : {};
  for (const [name, next] of Object.entries(patch)) {
    if (next === null) {
      delete result[name];
    } else if (isPlainObject(next)) {
      result[name] = mergePatch(result[name], next);
    } else {
      result[name] = next;
    }
  }
  return result;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const aArray = Array.isArray(a);
  const bArray = Array.isArray(b);
  if (aArray !== bArray) return false;
  if (aArray && bArray) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((name) => Object.prototype.hasOwnProperty.call(bRecord, name) && deepEqual(aRecord[name], bRecord[name]));
}
