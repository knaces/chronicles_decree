// Test-only job fixtures. Production code must not import this module; live
// code reads `JobView` from the server. Defaults mirror one streaming reply
// job (`server/src/chat/jobs.go`, `jobs_submit.go`).

import type { JobView } from "../chat/data/wire";

/** One `JobView` with realistic defaults; every field overridable. */
export function fakeJobView(overrides: Partial<JobView> = {}): JobView {
  return {
    id: "job_0a1b2c3d",
    chat_id: 1,
    member: 0,
    kind: "reply",
    operation: "chat",
    state: "running",
    phase: "streaming",
    priority: 2,
    created_at: 1_700_000_000,
    prompt_text: "Tell me a story",
    ...overrides,
  };
}
