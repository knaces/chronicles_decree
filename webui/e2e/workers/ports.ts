// One source for the numbers that tie the base runner, the supervisor, and the
// worker fixtures together (ui-foundation.md Phase 0). The config stamps
// E2E_RUN_ID so the config process, the webServer child, and every worker
// resolve the same temp root even though their pids differ.
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WORKERS = 2;

export const PORT_BASE = Number(process.env.E2E_PORT_BASE ?? 4930);

/** Run-scoped temp folder name; defaults to this process's pid. */
export function runId(): string {
  return process.env.E2E_RUN_ID ?? String(process.pid);
}

/** Fresh per-worker data directory handed to `-data`. */
export function dataDirFor(index: number): string {
  return join(tmpdir(), "chronicles-e2e", runId(), `w${index}`, "data");
}

export function portFor(index: number): number {
  return PORT_BASE + index;
}

export function serverUrlFor(index: number): string {
  return `http://127.0.0.1:${portFor(index)}`;
}
