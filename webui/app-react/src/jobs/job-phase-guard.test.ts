// Structural guard for the P3B Phase 4 row `grep-no-stored-job-phase-outside-store`
// (ui-composer-jobs.md section 11, section 9): the job phase is declared and
// stored in the job layer only, and the G-2 ghost state fields never come back.
//
// A phase is "declared or stored" outside the allowlist when a file
//   1. introduces phase vocabulary: a named phase type, or a literal union of
//      three or more machine phase words (`"queued" | "running" | ...`), or a
//      two-word union on a `phase` field / `*Phase*` alias. Two unclaimed words
//      are a terminal pair, not a vocabulary: `turn-notice.tsx` types a notice
//      `kind` as `"error" | "cancelled"` and stays legal;
//   2. holds one in a state cell: `useState`/`useRef`/`useReducer` typed by
//      that vocabulary (or seeded with a machine word), or a second
//      `create`/`createStore` declaration carrying a `phase:` field; or
//   3. declares a G-2 ghost field (`generation`, `activeJobs`, `partyJobs`,
//      `queue`, `attachedJobId`) anywhere outside `jobs/`.
// A `.phase` / `.phaseLabel` read, a prop or argument annotated with the
// allowlisted type (`CommitInputs.phase: ReplyPhase` in composer.tsx), or a
// server wire mirror (`JobView.phase: string`, `WireTurnMeta.phase?: string`)
// is a read, not an owner, and stays legal.
//
// Allowlist (one reason per owner):
// - `jobs/**` (the only job surface layer):
//   - `job-types.ts`: declares `JobKind`/`JobPhase`/`JobRecord`;
//     `JobRecord.phase` is the only stored phase.
//   - `job-reducer.ts`: the only writer, pure over `{byId, order}`.
//   - `job-store.ts`: owns `JobStoreState` (no second store cell).
//   - `job-selectors.ts`: `JobPresentationStatus`/`JobDockStatus` are derived
//     display labels (`jobStatusLabel`); `job-card.tsx` and `job-toasts.ts`
//     read them and never store one.
// - `chat/state/reply-job.ts`: `ReplyPhase`/`ReplyJobState` is the derived
//   selector over the store (no state, no cache of its own).
// - `chat/composer/send-controller.ts`: `DispatchPhase`/`SendAttempt.dispatch`
//   is dispatch bookkeeping, never rendered.
// - `chat/data/wire.ts`: `JobState`/`JobView.phase`/`WireTurnMeta.phase` is the
//   read-only server projection; `JobPhase = JobState` derives from it.
// - `guided/types.ts`: `GuidedRequestStatus` is a guided request lifecycle
//   (pending/running/done/error), not a job phase; no job store reads it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The vitest root is `app-react/` while the npm script runs from `webui/`;
// resolve the tree from a marker file so both cwds find it.
const SRC_DIR = [
  join(process.cwd(), "app-react", "src"),
  join(process.cwd(), "src"),
].find((candidate) => existsSync(join(candidate, "jobs", "job-store.ts"))) as string;

/** Fixtures and helpers are not shipped source (same rule as the A2 guard). */
const SKIP_DIRS = new Set(["test"]);

const ALLOWED = new Set([
  "chat/state/reply-job.ts",
  "chat/composer/send-controller.ts",
  "chat/data/wire.ts",
  "guided/types.ts",
]);

/** The job layer itself: types, reducer, store, and the derived labels. */
const ALLOWED_PREFIXES = ["jobs/"];

function allowed(file: string): boolean {
  return ALLOWED.has(file) || ALLOWED_PREFIXES.some((prefix) => file.startsWith(prefix));
}

/** Comments may name the rule; only shipped declarations count. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Every shipped `.ts`/`.tsx` under `app-react/src`, labelled `chat/state/x.ts`. */
function shippedSources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;
      out.push({
        file: relative(SRC_DIR, full).split("\\").join("/"),
        text: stripComments(readFileSync(full, "utf8")),
      });
    }
  };
  walk(SRC_DIR);
  return out;
}

/** The five wire values plus the composer's dispatch words. */
const PHASE_WORDS = new Set([
  "idle",
  "queued",
  "running",
  "dispatching",
  "accepted",
  "sealed",
  "done",
  "error",
  "cancelled",
  "failed",
]);

/** Rule 1a: a named phase type declaration. */
const VOCAB_DECL =
  /\b(?:type|interface|function|const|class|enum)\s+(?:JobPhase|ReplyPhase|DispatchPhase|ReplyJobState|JobState)\b/;

/** Rule 1b: a literal union that is phase vocabulary, not a notice kind. */
function phaseWordCount(text: string): number {
  return (text.match(/"[^"]*"/g) ?? []).filter((word) =>
    PHASE_WORDS.has(word.slice(1, -1)),
  ).length;
}

function phaseUnions(text: string): string[] {
  const hits: string[] = [];
  // Three or more machine words in one union is a vocabulary, whatever it names.
  for (const run of text.match(/"[^"\n]{1,24}"(?:\s*\|\s*"[^"\n]{1,24}")+/g) ?? []) {
    if (phaseWordCount(run) >= 3) hits.push(run);
  }
  // Two words are enough when the declaration itself claims to be a phase.
  const declared =
    text.match(/\b(?:\w*Phase\w*|phase)\s*\??\s*[=:]\s*"[^"\n]*"(?:\s*\|\s*"[^"\n]*")+/g) ?? [];
  for (const decl of declared) {
    if (phaseWordCount(decl) >= 2) hits.push(decl);
  }
  return hits;
}

/** Rule 2a: a local phase state cell. */
const PHASE_CELL =
  /use(?:State|Ref|Reducer)\s*<[^>\n]*(?:JobPhase|ReplyPhase|DispatchPhase|ReplyJobState|JobState)\b|use(?:State|Ref|Reducer)\s*\(\s*"(?:queued|running|dispatching|accepted|sealed)"/;

/** Rule 2b: a second store declaration carrying a phase field. */
const PHASE_STORE_CELL = /\b(?:create|createStore)\s*<[^>]{0,400}\bphase\s*\??\s*:/;

/** Rule 3: the G-2 ghost state fields (state, props, or record fields). */
const GHOST_FIELD =
  /\b(?:generation|activeJobs|partyJobs|attachedJobId)\s*\??\s*:|\bqueue\s*\??\s*:/;

/**
 * A `queue:` key that names a surface, not a job field: the P5 surface/size table
 * (`ui-remaining-surfaces.md` section 6) has a `queue` row, and its `sizeFor` map
 * key is a kind id. The file declares no phase vocabulary and no job state.
 */
const GHOST_FIELD_ALLOWED = new Set(["surfaces/sizes.ts"]);

function offenders(rule: (text: string) => boolean, skipJobs = false) {
  return shippedSources()
    .filter(({ file }) => (skipJobs ? !file.startsWith("jobs/") : true))
    .filter(({ file, text }) => !allowed(file) && rule(text))
    .map(({ file }) => file);
}

function read(file: string): string {
  return stripComments(readFileSync(join(SRC_DIR, file), "utf8"));
}

describe("grep-no-stored-job-phase-outside-store", () => {
  it("declares the phase vocabulary only in the allowlist", () => {
    expect(offenders((text) => VOCAB_DECL.test(text))).toEqual([]);
    expect(offenders((text) => phaseUnions(text).length > 0)).toEqual([]);
  });

  it("keeps no phase state cell outside the allowlist", () => {
    expect(offenders((text) => PHASE_CELL.test(text))).toEqual([]);
    expect(offenders((text) => PHASE_STORE_CELL.test(text))).toEqual([]);
  });

  it("keeps the G-2 ghost state fields out of every non-job source", () => {
    // `job-store.test.ts` asserts the store's own `{byId, order}` shape; this is
    // the cross-source half only.
    expect(
      offenders((text) => GHOST_FIELD.test(text), true).filter(
        (file) => !GHOST_FIELD_ALLOWED.has(file),
      ),
    ).toEqual([]);
  });

  it("matches the allowlisted declarations (the rules are not vacuous)", () => {
    const declared = [
      "jobs/job-types.ts",
      "chat/state/reply-job.ts",
      "chat/composer/send-controller.ts",
      "chat/data/wire.ts",
    ].filter((file) => VOCAB_DECL.test(read(file)));
    expect(declared).toEqual([
      "jobs/job-types.ts",
      "chat/state/reply-job.ts",
      "chat/composer/send-controller.ts",
      "chat/data/wire.ts",
    ]);
    expect(phaseUnions(read("jobs/job-selectors.ts")).length).toBeGreaterThan(0);
    expect(phaseUnions(read("chat/state/reply-job.ts")).length).toBeGreaterThan(0);
    expect(phaseUnions(read("chat/composer/send-controller.ts")).length).toBeGreaterThan(0);
    expect(phaseUnions(read("chat/data/wire.ts")).length).toBeGreaterThan(0);
  });

  it("fails on each regression shape (the rules are not too broad or narrow)", () => {
    const caught = [
      // A prop interface re-declares the vocabulary instead of importing it.
      'interface JobCardProps { phase: "queued" | "running"; }',
      // A component mirrors the reply phase locally (a second status owner).
      'const [phase, setPhase] = useState<ReplyPhase>("idle");',
      'const seen = useRef<JobPhase[]>([]);',
      'const [phase] = useState("queued");',
      // A second store cell holding a phase.
      'const jobs = create<{ phase: JobPhase }>()(() => ({ phase: "queued" }));',
      // A fresh alias for the same words.
      'export type SendPhase = "dispatching" | "accepted" | "failed";',
      // A re-introduced G-2 ghost field.
      "interface Legacy { generation: string; }",
      "interface Legacy { activeJobs: Record<string, unknown>; }",
      "interface Legacy { queue: string[]; }",
      "interface Legacy { attachedJobId?: string; }",
    ].filter(
      (snip) =>
        VOCAB_DECL.test(snip) ||
        phaseUnions(snip).length > 0 ||
        PHASE_CELL.test(snip) ||
        PHASE_STORE_CELL.test(snip) ||
        GHOST_FIELD.test(snip),
    );
    expect(caught).toHaveLength(10);
  });

  it("tolerates phase reads, typed props, and the wire mirror", () => {
    const legal = [
      // A read of the allowlisted record field and its display label.
      'if (record.phase === "running") return record.phaseLabel;',
      // A prop or argument typed by the allowlisted derivation (composer.tsx).
      "interface CommitInputs { phase: ReplyPhase; text: string; }",
      "function SendControl({ phase }: { phase: ReplyPhase }) {}",
      // The server wire projection: a string-typed mirror, never a union.
      "interface JobView { state: JobState; phase: string; }",
      // The stream stage vocabulary is a different phase (reply/party).
      'interface StreamMeta { phase?: "reply" | "party" | "universe_reaction"; }',
      // A two-word terminal pair is a notice kind, not a phase vocabulary.
      'interface TurnNotice { kind: "error" | "cancelled"; }',
      // An actor's job id, not a stored phase.
      "const jobId = view.job_id;",
      // A derived display label read from the allowlisted selector.
      "const label = jobStatusLabel(record);",
    ].filter(
      (snip) =>
        VOCAB_DECL.test(snip) ||
        phaseUnions(snip).length > 0 ||
        PHASE_CELL.test(snip) ||
        PHASE_STORE_CELL.test(snip) ||
        GHOST_FIELD.test(snip),
    );
    expect(legal).toEqual([]);
  });
});
