// Visual gate, turn family (ui-cutover.md 8.1, 8.2; design spec 3.3, 18 Phase
// 2): 13 turn states x dark/light = 26 baselines plus the canonical contrast
// baseline for sealed-universe = 27, at
// e2e/__screenshots__/<scheme>/turn/<state>.png.
//
// Each baseline screenshots the smallest stable state root (a card, tail, live
// tail, turn notice or sealed turn), never the viewport. State sources and
// isolation:
// - fixture chats 1-4 (Greeting, Broken, Stale, Media States) for greeting,
//   boundary, broken-pipeline, stale-out-of-sync and media-turn;
// - chat 5's browser `/turns` + `/sync` routes for synthetic sealed-universe,
//   sealed-party, follow-up, reasoning and sealed-historical rows (the fixture
//   DB is never written);
// - a REST-created scratch chat + connection 1 config patch for live
//   current-pending, current-streaming and current-failed, restored/deleted in
//   finally (the connection config and theme/active row are restored too).
import { test } from "./fixtures";
import { skipUnlessFixture } from "./lib/harness";
import {
  captureTurnState,
  TURN_VISUAL_SCHEMES,
  TURN_VISUAL_STATES,
} from "./lib/visual-turns";

test.use({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce",
});

test.beforeEach(() => {
  skipUnlessFixture("states");
});

for (const scheme of TURN_VISUAL_SCHEMES) {
  for (const state of TURN_VISUAL_STATES) {
    test(`@visual turn ${scheme} ${state}`, async ({ page, server, fixtureMeta }) => {
      await captureTurnState(page, server, fixtureMeta, scheme, state);
    });
  }
}

// sec. 8.2 canonical contrast state for the turn family.
test("@visual turn contrast sealed-universe", async ({ page, server, fixtureMeta }) => {
  await captureTurnState(page, server, fixtureMeta, "contrast", "sealed-universe");
});
