// One JSON artifact for support: app/system identity, the current chat's
// context, active jobs, recent capture entries, and the terminal tail. Built
// client-side so it never needs a privileged server route.
import type { ChatInfo, ContextPayload, JobView, SystemInfo } from "../api/types";
import type { CaptureJob } from "./capture";
import type { LogEntry } from "./log";

export interface DiagnosticBundle {
  format: "chronicles-diagnostics";
  version: 1;
  created_at: string;
  system: SystemInfo | null;
  chat: {
    id: number;
    name?: string;
    universe: string;
    scenario?: string;
    connection_id?: number;
    turns?: number;
  } | null;
  context: ContextPayload | null;
  jobs: JobView[];
  capture: CaptureJob[];
  terminal: LogEntry[];
}

export interface DiagnosticInput {
  system: SystemInfo | null;
  chat: ChatInfo | null;
  chatId: number | null;
  context: ContextPayload | null;
  jobs: JobView[];
  capture: CaptureJob[];
  log: LogEntry[];
  /** Injectable clock for tests. */
  now?: Date;
  /** Terminal entries kept (newest last); the log ring is 1000 lines. */
  logLimit?: number;
}

export function buildDiagnosticBundle(input: DiagnosticInput): DiagnosticBundle {
  const now = input.now ?? new Date();
  const limit = input.logLimit ?? 200;
  const log = input.log.slice(Math.max(0, input.log.length - limit));
  const chat = input.chatId === null
    ? null
    : {
        id: input.chatId,
        name: input.chat?.name,
        universe: input.chat?.universe ?? "",
        scenario: input.chat?.scenario,
        connection_id: input.chat?.connection_id,
        turns: input.chat?.turns,
      };
  return {
    format: "chronicles-diagnostics",
    version: 1,
    created_at: now.toISOString(),
    system: input.system,
    chat,
    context: input.context,
    jobs: input.jobs,
    capture: input.capture,
    terminal: log,
  };
}

/** Triggers a browser download of one JSON value. */
export function downloadJSON(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** `chronicles-diagnostics-2026-11-20T01-02-03.json` */
export function diagnosticFilename(now: Date): string {
  return `chronicles-diagnostics-${now.toISOString().replace(/[:.]/g, "-")}.json`;
}
