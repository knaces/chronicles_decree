// Dev-only stream demos for the kitchen sink (ui-chat-stream.md 9 A2.4). Pure
// rows -> projection through `createProjectionCache`, plus one `StageTextStore`
// and one `StreamUiStore` per demo, so the page owns no server row and the
// test-only fixture adapter stays out of the bundle.

import { createProjectionCache } from "../chat/stream/project-stream";
import { createStageTextStore } from "../chat/stream/stage-text";
import type { StageTextStore } from "../chat/stream/stage-text";
import { createStreamUi } from "../chat/state/stream-ui";
import type { StreamUiStore } from "../chat/state/stream-ui";
import type { MediaItem } from "../chat/stream/media-block";
import type {
  ChatTurn,
  Placeholder,
  StageAnnotation,
  StreamModel,
  TailAnnotation,
} from "../chat/stream/types";

export type StreamDemoScenario =
  | "idle"
  | "greeting"
  | "pending"
  | "streaming-primary"
  | "streaming-party"
  | "streaming-grouped"
  | "streaming-followup"
  | "completed"
  | "broken"
  | "orphan"
  | "sealed-61"
  | "retraction"
  | "placeholders"
  | "variants"
  | "system-rows"
  | "media";

export interface StreamDemo {
  model: StreamModel;
  stageText: StageTextStore;
  ui: StreamUiStore;
  memberNames: Record<number, string>;
  systemRows: ChatTurn[];
  reasoningFor(row: ChatTurn): { text: string; expanded: boolean } | null;
  mediaFor(row: ChatTurn): MediaItem[] | null;
  orphan: boolean;
}

export const STREAM_DEMO_SCENARIOS: readonly StreamDemoScenario[] = [
  "idle",
  "greeting",
  "pending",
  "streaming-primary",
  "streaming-party",
  "streaming-grouped",
  "streaming-followup",
  "completed",
  "broken",
  "orphan",
  "sealed-61",
  "retraction",
  "placeholders",
  "variants",
  "system-rows",
  "media",
];

const STEP = 1000;

const PARTY_NAMES: Record<number, string> = {
  1: "Aria",
  2: "Bran",
  3: "Cy",
};

const MEDIA_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='9'%3E%3Crect width='16' height='9' fill='%23232a35'/%3E%3C/svg%3E";

function makeRow(partial: Partial<ChatTurn> & { id: number }): ChatTurn {
  return {
    ts: 1,
    role: "assistant",
    member: null,
    text: "",
    position: partial.id * STEP,
    ...partial,
  };
}

function greetingRow(id: number, text: string): ChatTurn {
  return makeRow({
    id,
    role: "assistant",
    text,
    meta: { slot: "greeting", owner_kind: "greeting", system: true },
  });
}

function sealedPair(id: number): ChatTurn[] {
  return [
    makeRow({
      id,
      role: "user",
      text: `Prompt ${id}`,
      meta: { owner_kind: "user" },
    }),
    makeRow({ id: id + 1, text: `Reply ${id}`, meta: { slot: "main" } }),
  ];
}

/** A user boundary plus its provisional response row (`ts: 0`). */
function liveTurn(id: number, prompt: string, slot: string): ChatTurn[] {
  return [
    makeRow({
      id,
      role: "user",
      text: prompt,
      meta: { owner_kind: "user" },
    }),
    makeRow({ id: id + 1, ts: 0, text: "", meta: { slot } }),
  ];
}

function annotation(
  stages: StageAnnotation[],
  pending: boolean,
): TailAnnotation {
  return { stages, pending, phase: "reply" };
}

function primary(text: string, pending: boolean): StageAnnotation {
  return { stage: "primary", member: null, candidates: [text], index: 0, pending };
}

function defaultReasoning(row: ChatTurn): string | null {
  if (row.role !== "assistant" || row.ts <= 0) return null;
  if (row.meta?.system === true) return null;
  return `The reply weighs the silence before it answers (row ${row.id}).`;
}

interface Built {
  rows: ChatTurn[];
  annotation: TailAnnotation | null;
  anchorId: number | null;
}

function buildRows(scenario: StreamDemoScenario): Built {
  switch (scenario) {
    case "idle":
      return { rows: [], annotation: null, anchorId: null };
    case "greeting":
      return {
        rows: [
          greetingRow(1, "Welcome to Ashfall. The gate is closed until dusk."),
        ],
        annotation: null,
        anchorId: null,
      };
    case "pending": {
      return {
        rows: [...sealedPair(1), ...liveTurn(3, "Knock on the gate.", "main")],
        annotation: annotation([primary("", true)], true),
        anchorId: 3,
      };
    }
    case "streaming-primary": {
      return {
        rows: [...sealedPair(1), ...liveTurn(3, "Hold the gate.", "main")],
        annotation: annotation(
          [primary("The gate holds, but its hinges are singing.", true)],
          true,
        ),
        anchorId: 3,
      };
    }
    case "streaming-party": {
      return {
        rows: [...sealedPair(1), ...liveTurn(3, "Call the watch.", "party:1")],
        annotation: annotation(
          [
            {
              stage: "party",
              member: 1,
              candidates: ["Aria answers from the wall."],
              index: 0,
              pending: true,
            },
          ],
          true,
        ),
        anchorId: 3,
      };
    }
    case "streaming-grouped": {
      return {
        rows: [...sealedPair(1), ...liveTurn(3, "Call both.", "party:group")],
        annotation: annotation(
          [
            {
              stage: "party",
              member: null,
              candidates: [
                '<turn character="Aria">I hear you.</turn><turn character="Bran">On my way.',
              ],
              index: 0,
              pending: true,
            },
          ],
          true,
        ),
        anchorId: 3,
      };
    }
    case "streaming-followup": {
      return {
        rows: [
          ...sealedPair(1),
          ...liveTurn(3, "Watch the horizon.", "universe:1"),
        ],
        annotation: annotation(
          [
            {
              stage: "followup",
              member: null,
              candidates: ["Smoke on the northern ridge."],
              index: 0,
              pending: true,
            },
          ],
          true,
        ),
        anchorId: 3,
      };
    }
    case "completed":
      return {
        rows: [...sealedPair(1), ...sealedPair(3)],
        annotation: null,
        anchorId: null,
      };
    case "broken":
      return {
        rows: [
          makeRow({
            id: 1,
            role: "user",
            text: "No answer came back.",
            meta: { owner_kind: "user" },
          }),
        ],
        annotation: null,
        anchorId: null,
      };
    case "orphan":
      return {
        rows: [
          makeRow({
            id: 1,
            text: "A stray reply written before any prompt.",
            meta: { slot: "main" },
          }),
          makeRow({
            id: 2,
            role: "user",
            text: "Start here.",
            meta: { owner_kind: "user" },
          }),
          makeRow({ id: 3, text: "Continuing.", meta: { slot: "main" } }),
        ],
        annotation: null,
        anchorId: null,
      };
    case "sealed-61": {
      const rows: ChatTurn[] = [];
      let id = 1;
      for (let index = 0; index < 61; index += 1) {
        rows.push(...sealedPair(id));
        id += 2;
      }
      rows.push(
        ...liveTurn(id, "After sixty-one turns, the gate speaks.", "main"),
      );
      return {
        rows,
        annotation: annotation(
          [primary("The sixty-second reply is arriving.", true)],
          true,
        ),
        anchorId: id,
      };
    }
    case "retraction":
      return {
        rows: [...sealedPair(1), ...liveTurn(3, "Cross the bridge.", "main")],
        annotation: annotation(
          [primary("The bridge holds against the flood for now.", true)],
          true,
        ),
        anchorId: 3,
      };
    case "placeholders":
      return {
        rows: [...sealedPair(1), ...liveTurn(3, "Split the party.", "main")],
        annotation: annotation([primary("", true)], true),
        anchorId: 3,
      };
    case "variants":
      return {
        rows: [
          ...sealedPair(1),
          makeRow({
            id: 3,
            role: "user",
            text: "Choose a reply.",
            meta: { owner_kind: "user" },
          }),
          makeRow({
            id: 4,
            text: "The second path.",
            meta: { slot: "main" },
          }),
        ],
        annotation: annotation(
          [
            {
              stage: "primary",
              member: null,
              candidates: [
                "The first path.",
                "The second path.",
                "The third path.",
              ],
              index: 1,
              pending: false,
            },
          ],
          false,
        ),
        anchorId: 3,
      };
    case "system-rows":
      return {
        rows: [
          ...sealedPair(1),
          makeRow({
            id: 3,
            role: "user",
            text: "What does the ledger say?",
            meta: { owner_kind: "user" },
          }),
          makeRow({
            id: 4,
            text: "The ledger names three debts.",
            meta: { slot: "main" },
          }),
        ],
        annotation: null,
        anchorId: null,
      };
    case "media":
      return {
        rows: [
          ...sealedPair(1),
          makeRow({
            id: 3,
            role: "user",
            text: "Show me the scene.",
            meta: { owner_kind: "user" },
          }),
          makeRow({ id: 4, text: "The gate at dusk.", meta: { slot: "main" } }),
        ],
        annotation: null,
        anchorId: null,
      };
  }
}

function placeholdersFor(scenario: StreamDemoScenario): Placeholder[] {
  if (scenario === "pending") {
    return [
      { stage: "primary", member: null, afterRowId: 3, reservedPosition: 9000 },
    ];
  }
  if (scenario === "placeholders") {
    return [
      { stage: "primary", member: null, afterRowId: 3, reservedPosition: 9000 },
      { stage: "party", member: 1, afterRowId: 3, reservedPosition: 9100 },
    ];
  }
  return [];
}

function systemRowsFor(scenario: StreamDemoScenario): ChatTurn[] {
  if (scenario !== "system-rows") return [];
  return [
    makeRow({
      id: 90,
      role: "system",
      text: "Lore: the Ashfall gate closes at dusk.",
      origin: "lore",
      position: 3500,
      meta: { system: true },
    }),
    makeRow({
      id: 91,
      role: "system",
      text: "Compressed four older turns into this window.",
      origin: "compressor",
      position: 3600,
      meta: { system: true },
    }),
  ];
}

function seedStageText(
  scenario: StreamDemoScenario,
  stageText: StageTextStore,
): void {
  switch (scenario) {
    case "streaming-primary":
      stageText.set("main", "The gate holds, but its hinges are singing.");
      break;
    case "streaming-party":
      stageText.set("party:1", "Aria answers from the wall.");
      break;
    case "streaming-grouped":
      // The `party` alias resolves to the first canonical `party:<n>` key.
      stageText.set(
        "party:1",
        '<turn character="Aria">I hear you.</turn><turn character="Bran">On my way.',
      );
      break;
    case "streaming-followup":
      stageText.set("universe:1", "Smoke on the northern ridge.");
      break;
    case "sealed-61":
      stageText.set("main", "The sixty-second reply is arriving.");
      break;
    case "retraction":
      stageText.set("main", "The bridge holds against the flood for now.");
      break;
    default:
      break;
  }
}

export function buildStreamDemo(scenario: StreamDemoScenario): StreamDemo {
  const stageText = createStageTextStore();
  const ui = createStreamUi();
  const built = buildRows(scenario);
  seedStageText(scenario, stageText);

  const project = createProjectionCache();
  const model = project({
    rows: built.rows,
    annotation: built.annotation,
    anchorId: built.anchorId,
    placeholders: placeholdersFor(scenario),
    structureRev: 0,
  });

  const mediaItems: MediaItem[] =
    scenario === "media"
      ? [
          {
            id: "demo-media-1",
            url: MEDIA_URL,
            alt: "The Ashfall gate at dusk",
            width: 16,
            height: 9,
          },
        ]
      : [];

  return {
    model,
    stageText,
    ui,
    memberNames: PARTY_NAMES,
    systemRows: systemRowsFor(scenario),
    reasoningFor: (row) => {
      const text = defaultReasoning(row);
      return text === null ? null : { text, expanded: false };
    },
    mediaFor: (row) =>
      scenario === "media" && row.id === 4 ? mediaItems : null,
    orphan: scenario === "orphan",
  };
}
