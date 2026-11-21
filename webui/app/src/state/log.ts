import { errorMessage } from "../api/errors";

// Client activity log: a bounded ring buffer plus cross-window relay.
//
// Every window keeps its own copy. The debug terminal subscribes locally and
// receives the master's lines over a dedicated BroadcastChannel, so a
// popped-out terminal can be watched next to the chat.
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  /** Local, monotonically increasing render key. */
  seq: number;
  ts: number;
  level: LogLevel;
  /** Coarse producer tag: http, sse, sync, chat, health, window. */
  source: string;
  text: string;
  chatId?: number;
  /** Display label of the producing window (master, debug, ...). */
  origin: string;
}

export const LOG_CAPACITY = 1000;

const CHANNEL = "chronicles-decree-log";

function windowLabel(): string {
  try {
    const kind = new URLSearchParams(location.search).get("window");
    return kind ? kind : "master";
  } catch {
    return "window";
  }
}

const ownId =
  globalThis.crypto?.randomUUID?.() ?? `w_${Date.now()}_${Math.random().toString(16).slice(2)}`;
const ownLabel = windowLabel();

let seq = 0;
let verbose = readVerboseMirror();
let entries: LogEntry[] = [];
const listeners = new Set<(entries: LogEntry[]) => void>();

const VERBOSE_KEY = "chronicles.log.verbose";

function readVerboseMirror(): boolean {
  try {
    return localStorage.getItem(VERBOSE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeVerboseMirror(value: boolean): void {
  try {
    localStorage.setItem(VERBOSE_KEY, value ? "1" : "0");
  } catch {
    // storage may be unavailable (private mode); the relay still applies
  }
}

type RelayMessage =
  | { type: "line"; entry: LogEntry; origin: string }
  | { type: "clear" }
  | { type: "verbose"; value: boolean };

const channel: BroadcastChannel | null =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;

if (channel) {
  channel.addEventListener("message", (ev: MessageEvent<RelayMessage>) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "line") {
      if (msg.origin === ownId) return;
      // Keep the producer's timestamp/level but assign a local render key.
      append({
        seq: ++seq,
        ts: msg.entry.ts,
        level: msg.entry.level,
        source: msg.entry.source,
        text: msg.entry.text,
        chatId: msg.entry.chatId,
        origin: msg.entry.origin,
      });
      return;
    }
    if (msg.type === "clear") {
      entries = [];
      emit();
      return;
    }
    if (msg.type === "verbose") {
      verbose = msg.value;
      writeVerboseMirror(msg.value);
    }
  });
}

function emit(): void {
  for (const listener of listeners) listener(entries);
}

function append(entry: LogEntry): void {
  if (entries.length >= LOG_CAPACITY) {
    entries = entries.slice(entries.length - LOG_CAPACITY + 1);
  }
  entries = [...entries, entry];
  emit();
}

/** Records one line (debug lines are dropped unless verbose is on). */
export function logLine(
  level: LogLevel,
  source: string,
  text: string,
  chatId?: number,
): void {
  if (level === "debug" && !verbose) return;
  const entry: LogEntry = {
    seq: ++seq,
    ts: Date.now(),
    level,
    source,
    text,
    chatId,
    origin: ownLabel,
  };
  append(entry);
  channel?.postMessage({ type: "line", entry, origin: ownId } satisfies RelayMessage);
}

/** Current snapshot (oldest first). */
export function logEntries(): LogEntry[] {
  return entries;
}

export function clearLog(): void {
  entries = [];
  emit();
  channel?.postMessage({ type: "clear" } satisfies RelayMessage);
}

export function subscribeLog(fn: (entries: LogEntry[]) => void): () => void {
  listeners.add(fn);
  fn(entries);
  return () => listeners.delete(fn);
}

/** Verbose capture is shared: the terminal's toggle applies to every window. */
export function logVerbose(): boolean {
  return verbose;
}

export function setLogVerbose(value: boolean): void {
  if (verbose === value) return;
  verbose = value;
  writeVerboseMirror(value);
  channel?.postMessage({ type: "verbose", value } satisfies RelayMessage);
}

/** MM:SS.mmm — the date is the same day in practice; keep lines narrow. */
export function formatLogTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** One plain-text line, used by the terminal's copy action. */
export function formatLogEntry(entry: LogEntry): string {
  const level = entry.level.toUpperCase().padEnd(5);
  return `${formatLogTime(entry.ts)} ${level} ${entry.source.padEnd(6)} ${entry.text}`;
}

/** Routes uncaught client errors into the terminal. */
export function captureWindowErrors(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("error", (event) => {
    const message = event.message || event.error?.message || "unknown error";
    logLine("error", "window", message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const message = errorMessage(reason);
    logLine("error", "window", `unhandled rejection: ${message}`);
  });
}
