import { describe, expect, it } from "vitest";
import { assertProjection, projectStream, turnOrdinals } from "./project-stream";
import {
  createFixtureModel,
  makeRows,
  makeTurn,
  sealedTurns,
} from "../../test/stream-fixtures";
import type {
  ChatTurn,
  Placeholder,
  StreamModel,
  TailAnnotation,
} from "./types";

function project(
  rows: ChatTurn[],
  options: {
    annotation?: TailAnnotation | null;
    anchorId?: number | null;
    placeholders?: Placeholder[];
    generationPending?: boolean;
  } = {},
): StreamModel {
  return projectStream({
    rows,
    annotation: options.annotation ?? null,
    anchorId: options.anchorId ?? null,
    placeholders: options.placeholders,
    structureRev: 0,
    ...(options.generationPending === undefined
      ? {}
      : { generationPending: options.generationPending }),
  });
}

function primaryAnnotation(text = "", pending = true): TailAnnotation {
  return {
    stages: [{ stage: "primary", member: null, candidates: [text], index: 0, pending }],
    pending,
    phase: "reply",
  };
}

function greeting(id = 1): ChatTurn {
  return makeTurn({
    id,
    role: "assistant",
    text: "hello",
    origin: "greeting",
    meta: { slot: "greeting", owner_kind: "greeting", system: true },
  });
}

describe("partition", () => {
  it("renders a boundary once and never inside a tail", () => {
    const model = project([
      makeTurn({ id: 1, role: "assistant", text: "orphan lead" }),
      makeTurn({ id: 2, role: "user", text: "prompt one" }),
      makeTurn({ id: 3, role: "assistant", text: "reply one", meta: { slot: "main" } }),
      makeTurn({ id: 4, role: "user", text: "prompt two" }),
      makeTurn({ id: 5, role: "assistant", text: "reply two a", meta: { slot: "main" } }),
      makeTurn({ id: 6, role: "assistant", text: "reply two b", meta: { slot: "universe:1" } }),
    ]);

    expect(model.items.map((item) => item.kind)).toEqual(["orphan", "turn", "turn"]);
    const ids = model.items.flatMap((item) => [
      item.opener?.id,
      ...item.tail.map((tail) => tail.row.id),
    ]);
    expect(ids.filter((id) => id === 4)).toHaveLength(1);
    expect(model.items[1].tail.map((tail) => tail.row.id)).toEqual([3]);
    expect(model.items[2].tail.map((tail) => tail.row.id)).toEqual([5, 6]);
    expect(model.orphanTail.map((row) => row.id)).toEqual([1]);
    expect(model.items[0].tail.map((tail) => tail.row.id)).toEqual([1]);
  });

  it("opens a turn for an appended greeting instead of joining the previous turn", () => {
    const model = project([
      makeTurn({ id: 1, role: "user", text: "question" }),
      makeTurn({ id: 2, role: "assistant", text: "answer", meta: { slot: "main" } }),
      greeting(3),
      makeTurn({ id: 4, role: "assistant", text: "after greeting" }),
    ]);

    expect(model.items.map((item) => item.kind)).toEqual(["turn", "greeting"]);
    expect(model.items[0].tail.map((tail) => tail.row.id)).toEqual([2]);
    expect(model.items[1].opener?.id).toBe(3);
    expect(model.items[1].tail.map((tail) => tail.row.id)).toEqual([4]);
  });
});

describe("ordinals", () => {
  it("starts a greeting-only chat at Turn 0", () => {
    const model = project([greeting()]);
    expect(model.items[0].kind).toBe("greeting");
    expect(model.items[0].ordinal).toBe(0);
    expect(model.status).toBe("greeting");
  });

  it("numbers multi-turn chats 0..n", () => {
    const model = project(makeRows(6));
    expect(model.items.map((item) => item.ordinal)).toEqual([0, 1, 2]);
  });

  it("puts an orphan-only chat at ordinal 0", () => {
    const model = project([
      makeTurn({ id: 1, role: "assistant", text: "ungrouped a" }),
      makeTurn({ id: 2, role: "assistant", text: "ungrouped b" }),
    ]);
    expect(model.items).toHaveLength(1);
    expect(model.items[0].kind).toBe("orphan");
    expect(model.items[0].ordinal).toBe(0);
    expect(model.status).toBe("completed");
  });
});

describe("row hygiene", () => {
  const model = project([
    makeTurn({ id: 1, role: "user", text: "prompt" }),
    makeTurn({ id: 2, role: "assistant", ts: 0, text: "draft" }),
    makeTurn({ id: 2, role: "assistant", ts: 7, text: "committed" }),
    makeTurn({ id: -3, role: "assistant", text: "optimistic" }),
  ]);

  it("never puts a user row in a tail", () => {
    expect(model.items.every((item) => item.tail.every((tail) => tail.row.role !== "user"))).toBe(
      true,
    );
  });

  it("dedupes by id keeping the ts > 0 copy and rejects negative ids", () => {
    const rendered = model.items.flatMap((item) => [
      ...(item.opener ? [item.opener] : []),
      ...item.tail.map((tail) => tail.row),
    ]);
    expect(model.items[0].tail.map((tail) => tail.row.text)).toEqual(["committed"]);
    expect(rendered.filter((row) => row.id === 2)).toHaveLength(1);
    expect(rendered.some((row) => row.id < 0)).toBe(false);
  });

  it("asserts when a user row leaks into a tail or an id repeats", () => {
    const leaked: StreamModel = {
      ...model,
      items: [
        {
          ...model.items[0],
          tail: [
            ...model.items[0].tail,
            {
              row: makeTurn({ id: 99, role: "user", text: "leak" }),
              stage: "primary",
              provisional: false,
            },
          ],
        },
      ],
    };
    expect(() => assertProjection(leaked)).toThrow(/user row/);

    const duplicated: StreamModel = {
      ...model,
      items: [
        {
          ...model.items[0],
          tail: [...model.items[0].tail, model.items[0].tail[0]],
        },
      ],
    };
    expect(() => assertProjection(duplicated)).toThrow(/duplicate/);
  });
});

describe("stage mapping", () => {
  it("maps main, party:<id>, and universe:<n>", () => {
    const model = project([
      makeTurn({ id: 1, role: "user", text: "question" }),
      makeTurn({ id: 2, role: "assistant", meta: { slot: "main" } }),
      makeTurn({ id: 3, role: "assistant", meta: { slot: "party:7" } }),
      makeTurn({ id: 4, role: "assistant", meta: { slot: "universe:2" } }),
    ]);
    expect(model.items[0].tail.map((tail) => tail.stage)).toEqual([
      "primary",
      "party",
      "followup",
    ]);
  });

  it("falls back to primary then followup when the slot is missing", () => {
    const model = project([
      makeTurn({ id: 1, role: "user", text: "question" }),
      makeTurn({ id: 2, role: "assistant" }),
      makeTurn({ id: 3, role: "assistant" }),
    ]);
    expect(model.items[0].tail.map((tail) => tail.stage)).toEqual([
      "primary",
      "followup",
    ]);
  });
});

describe("sealed vs live", () => {
  const rows = makeRows(6);
  const annotation = primaryAnnotation("");

  it("annotates only the anchored turn", () => {
    const model = project(rows, { annotation, anchorId: 5 });
    expect(model.items.map((item) => item.annotation === null)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("counts 0, 1, and n sealed turns", () => {
    expect(project(rows, { annotation, anchorId: 1 }).sealedCount).toBe(0);
    expect(project(rows, { annotation, anchorId: 3 }).sealedCount).toBe(1);
    expect(project(rows, { annotation, anchorId: 5 }).sealedCount).toBe(2);
  });

  it("treats every turn as sealed without an attached annotation", () => {
    expect(project(rows).sealedCount).toBe(3);
  });
});

describe("status", () => {
  it("(a) no rows is idle", () => {
    expect(project([]).status).toBe("idle");
    expect(project([makeTurn({ id: 1, role: "system", meta: { system: true } })]).status).toBe(
      "idle",
    );
  });

  it("(b) a lone greeting is greeting", () => {
    expect(project([greeting()]).status).toBe("greeting");
  });

  it("(c) reservations or pending-without-text is pending", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    const placeholder: Placeholder = {
      stage: "primary",
      member: null,
      afterRowId: 1,
      reservedPosition: 1001,
    };
    expect(project(rows, { placeholders: [placeholder] }).status).toBe("pending");
    expect(
      project(rows, { annotation: primaryAnnotation(""), anchorId: 1 }).status,
    ).toBe("pending");
  });

  it("(d) pending with text is streaming", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    expect(
      project(rows, { annotation: primaryAnnotation("hello"), anchorId: 1 }).status,
    ).toBe("streaming");
  });

  it("(d) a stage that has only streamed text is streaming", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    // Token text lives in `StageTextStore`; the stage carries the one mark.
    const annotation: TailAnnotation = {
      stages: [
        { stage: "primary", member: null, candidates: [], index: 0, pending: true, streaming: true },
      ],
      pending: true,
      phase: "reply",
    };
    expect(project(rows, { annotation, anchorId: 1 }).status).toBe("streaming");
  });

  it("(e) a finished annotation is completed", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    expect(
      project(rows, { annotation: primaryAnnotation("hello", false), anchorId: 1 }).status,
    ).toBe("completed");
  });

  it("(f) a dangling boundary is broken", () => {
    expect(project([makeTurn({ id: 1, role: "user", text: "question" })]).status).toBe(
      "broken",
    );
  });

  it("(f) a dangling boundary with a queued reply is pending, not broken", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    expect(project(rows, { generationPending: true }).status).toBe("pending");
    expect(project(rows, { generationPending: false }).status).toBe("broken");
  });

  it("(f) a dangling greeting boundary is pending while a reply is queued", () => {
    expect(project([greeting()], { generationPending: true }).status).toBe("greeting");
    const afterGreeting = [greeting(), makeTurn({ id: 2, role: "user", text: "ask" })];
    expect(project(afterGreeting, { generationPending: true }).status).toBe("pending");
  });

  it("(g) any other tail is completed", () => {
    expect(project(makeRows(2)).status).toBe("completed");
  });
});

describe("progress", () => {
  it("is {0,0} without stages", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    expect(project(rows).progress).toEqual({ steps: 0, done: 0 });
    expect(
      project(rows, {
        annotation: { stages: [], pending: true },
        anchorId: 1,
      }).progress,
    ).toEqual({ steps: 0, done: 0 });
  });

  it("counts 3 stages with 1 committed", () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "question" }),
      makeTurn({ id: 2, role: "assistant", text: "primary text", meta: { slot: "main" } }),
      makeTurn({ id: 3, role: "assistant", ts: 0, text: "", meta: { slot: "party:1" } }),
      makeTurn({ id: 4, role: "assistant", ts: 0, text: "", meta: { slot: "universe:1" } }),
    ];
    const annotation: TailAnnotation = {
      stages: [
        { stage: "primary", member: null, candidates: ["primary text"], index: 0, pending: true },
        { stage: "party", member: 1, candidates: ["party text"], index: 0, pending: true },
        { stage: "followup", member: null, candidates: ["follow text"], index: 0, pending: true },
      ],
      pending: true,
      phase: "reply",
    };
    const model = project(rows, { annotation, anchorId: 1 });
    expect(model.progress).toEqual({ steps: 3, done: 1 });
    expect(model.progress.done).toBeLessThanOrEqual(model.progress.steps);
  });

  it("excludes an empty party stage (grouped placeholder without text)", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    const model = project(rows, {
      annotation: {
        stages: [
          { stage: "primary", member: null, candidates: ["ok"], index: 0, pending: true },
          { stage: "party", member: null, candidates: [""], index: 0, pending: true },
          { stage: "followup", member: null, candidates: [], index: 0, pending: true },
        ],
        pending: true,
      },
      anchorId: 1,
    });
    expect(model.progress).toEqual({ steps: 1, done: 0 });
  });

  it("counts a stage whose text is still only a streaming mark", () => {
    const rows = [makeTurn({ id: 1, role: "user", text: "question" })];
    const model = project(rows, {
      annotation: {
        stages: [
          { stage: "primary", member: null, candidates: [], index: 0, pending: true, streaming: true },
          { stage: "followup", member: null, candidates: [], index: 0, pending: true },
        ],
        pending: true,
      },
      anchorId: 1,
    });
    expect(model.progress).toEqual({ steps: 1, done: 0 });
  });

  it("excludes greeting and sealed turns", () => {
    const matrix = sealedTurns(3);
    const model = projectStream({
      rows: matrix.rows,
      annotation: primaryAnnotation("live text"),
      anchorId: matrix.anchorId,
      structureRev: 0,
    });
    // Three sealed primary rows exist, but only the live stage counts.
    expect(model.progress).toEqual({ steps: 1, done: 0 });
    expect(model.progress.done).toBeLessThanOrEqual(model.progress.steps);
  });

  it("does not count provisional rows as done", () => {
    const rows = [
      makeTurn({ id: 1, role: "user", text: "question" }),
      makeTurn({ id: 2, role: "assistant", ts: 0, text: "primary text", meta: { slot: "main" } }),
    ];
    const model = project(rows, {
      annotation: primaryAnnotation("primary text"),
      anchorId: 1,
    });
    expect(model.progress).toEqual({ steps: 1, done: 0 });
  });
});

describe("placeholders", () => {
  const rows = [
    makeTurn({ id: 1, role: "user", text: "question" }),
    makeTurn({ id: 2, role: "assistant", text: "answer", meta: { slot: "main" } }),
  ];

  it("orders by reservedPosition and inserts no items", () => {
    const model = project(rows, {
      placeholders: [
        { stage: "party", member: 2, afterRowId: 2, reservedPosition: 2000 },
        { stage: "primary", member: null, afterRowId: 1, reservedPosition: 1000 },
      ],
    });
    expect(model.placeholders.map((placeholder) => placeholder.reservedPosition)).toEqual([
      1000, 2000,
    ]);
    expect(model.items).toHaveLength(1);
  });

  it("inserts nothing when a placeholder is cancelled", () => {
    const withPlaceholder = project(rows, {
      placeholders: [
        { stage: "primary", member: null, afterRowId: 1, reservedPosition: 1000 },
      ],
    });
    const cancelled = project(rows);
    expect(cancelled.placeholders).toEqual([]);
    expect(cancelled.items).toHaveLength(withPlaceholder.items.length);
  });

  it("asserts when afterRowId does not exist", () => {
    const model = project(rows, {
      placeholders: [
        { stage: "primary", member: null, afterRowId: 1, reservedPosition: 1000 },
      ],
    });
    const invalid: StreamModel = {
      ...model,
      placeholders: [
        { stage: "primary", member: null, afterRowId: 999, reservedPosition: 1000 },
      ],
    };
    expect(() => assertProjection(invalid)).toThrow(/placeholder after unknown row/);
  });
});

describe("turn matrices", () => {
  it.each([60, 61, 500])("projects %i sealed turns in one pass", (n) => {
    const matrix = sealedTurns(n);
    const model = projectStream({
      rows: matrix.rows,
      annotation: matrix.annotation,
      anchorId: matrix.anchorId,
      structureRev: 0,
    });
    expect(model.sealedCount).toBe(n);
    expect(model.items).toHaveLength(n + 1);
    expect(model.items.filter((item) => item.opener !== null)).toHaveLength(n + 1);
    expect(new Set(model.items.map((item) => item.opener?.id)).size).toBe(n + 1);
  });
});

describe("projection cache", () => {
  const rows = [
    makeTurn({ id: 1, role: "user", text: "question" }),
    makeTurn({ id: 2, role: "assistant", ts: 0, text: "a", meta: { slot: "main" } }),
  ];

  it("returns the same model until structureRev changes while text stays visible", () => {
    const fixture = createFixtureModel(rows, {
      annotation: primaryAnnotation(""),
      anchorId: 1,
    });

    const first = fixture.snapshot();
    expect(fixture.snapshot()).toBe(first);

    fixture.appendText("primary", " world");
    expect(fixture.structureRev()).toBe(0);
    const third = fixture.snapshot();
    expect(third).toBe(first);
    expect(third.items[0].tail[0].row.text).toBe("a world");

    fixture.bumpStructure();
    expect(fixture.structureRev()).toBe(1);
    const fourth = fixture.snapshot();
    expect(fourth).not.toBe(first);
  });
});

describe("system rows", () => {
  it("drops non-greeting system rows from the tail without changing status", () => {
    const user = makeTurn({ id: 1, role: "user", text: "question" });
    const system = makeTurn({
      id: 2,
      role: "system",
      text: "lore injection",
      meta: { system: true },
    });
    const reply = makeTurn({ id: 3, role: "assistant", text: "answer", meta: { slot: "main" } });

    const model = project([user, system, reply]);
    const withoutSystem = project([user, reply]);

    expect(model.items).toHaveLength(1);
    expect(model.items[0].tail.map((tail) => tail.row.id)).toEqual([3]);
    expect(model.status).toBe(withoutSystem.status);
    expect(model.status).toBe("completed");
  });

  it("keeps a system-flagged greeting as an opener", () => {
    expect(project([greeting()]).status).toBe("greeting");
  });
});

describe("turnOrdinals", () => {
  it("matches the projection's own ordinals for the same rows", () => {
    const rows = [
      ...makeRows(6),
      greeting(7),
      makeTurn({ id: 8, role: "assistant", text: "after greeting" }),
    ];
    const model = project(rows);
    const ordinals = turnOrdinals(rows);

    for (const item of model.items) {
      if (item.opener === null) continue;
      expect(ordinals.get(item.opener.id)).toBe(item.ordinal);
    }
    expect(ordinals.size).toBe(model.items.filter((item) => item.opener !== null).length);
    // The greeting opens its own item after the three user/assistant pairs.
    expect(ordinals.get(7)).toBe(3);
  });

  it("names no ordinal for a leading orphan", () => {
    const rows = [
      makeTurn({ id: 1, role: "assistant", text: "ungrouped" }),
      makeTurn({ id: 2, role: "user", text: "prompt" }),
      makeTurn({ id: 3, role: "assistant", text: "reply", meta: { slot: "main" } }),
    ];
    const model = project(rows);
    const ordinals = turnOrdinals(rows);

    expect(model.items.map((item) => item.kind)).toEqual(["orphan", "turn"]);
    // The orphan item holds ordinal 0 but owns no opener; the real turn keeps 1.
    expect(ordinals.size).toBe(1);
    expect(ordinals.get(2)).toBe(1);
    expect(ordinals.has(1)).toBe(false);
  });
});
