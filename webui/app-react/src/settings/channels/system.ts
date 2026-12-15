// Server settings channel (ui-editor-shell.md 9.2.3). `GET /system` returns the
// operator view (`auth_mode`, `listen`, `port` plus read-only version/sqlite/
// spaces); `PUT /system` accepts the three editable fields and answers
// `{restart_required}` only, so the writer re-reads the leaves instead of
// trusting the request body. Unconditional: token `""`, admin-only page.

import { apiJSON } from "../../api/http";
import type { DraftChannel } from "../../editor/draft-controller";

export interface SystemSettings {
  auth_mode: string;
  listen: string;
  /** Server renders it as a string; the form edits a number. */
  port: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPort(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function readSystem(body: unknown): SystemSettings {
  const record = isRecord(body) ? body : {};
  return {
    auth_mode: typeof record.auth_mode === "string" ? record.auth_mode : "",
    listen: typeof record.listen === "string" ? record.listen : "",
    port: readPort(record.port),
  };
}

export function createSystemChannel(): DraftChannel<SystemSettings> {
  return {
    id: "system",
    async load() {
      return { value: readSystem(await apiJSON<unknown>("/system")), token: "" };
    },
    async writer(next) {
      await apiJSON<unknown>("/system", {
        method: "PUT",
        body: {
          auth_mode: next.auth_mode,
          listen: next.listen,
          port: next.port,
        },
      });
      return { value: readSystem(await apiJSON<unknown>("/system")), token: "" };
    },
  };
}
