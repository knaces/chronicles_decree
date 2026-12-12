// Grouped-party split (ui-chat-stream.md 4.2, 9 A2.1): complete spans split,
// an unterminated trailing span renders as plain text, empty sections drop,
// markers strip, and a re-parse after one more delta keeps the same prefix.

import { describe, expect, it } from "vitest";
import { parsePartyStream } from "./party-stream-parser";

describe("parsePartyStream", () => {
  it("renders text with no spans as one plain block", () => {
    expect(parsePartyStream("plain text")).toEqual({
      blocks: [{ character: null, text: "plain text" }],
      trailingOpen: false,
    });
    expect(parsePartyStream("")).toEqual({ blocks: [], trailingOpen: false });
  });

  it("splits two complete spans in order", () => {
    const parse = parsePartyStream(
      '<turn character="Aria">one</turn><turn character="Bran">two</turn>',
    );
    expect(parse.blocks).toEqual([
      { character: "Aria", text: "one" },
      { character: "Bran", text: "two" },
    ]);
    expect(parse.trailingOpen).toBe(false);
  });

  it("renders an unterminated trailing span as a plain block", () => {
    const parse = parsePartyStream(
      '<turn character="Aria">one</turn><turn character="Bran">two',
    );
    expect(parse.blocks).toEqual([
      { character: "Aria", text: "one" },
      { character: null, text: "two" },
    ]);
    expect(parse.trailingOpen).toBe(true);
  });

  it("drops an empty section and strips OFFSTAGE markers", () => {
    const parse = parsePartyStream(
      '<turn character="Aria">   </turn>' +
        '<turn character="Bran">[OFFSTAGE]</turn>' +
        '<turn character="Cy">hi</turn>',
    );
    expect(parse.blocks).toEqual([{ character: "Cy", text: "hi" }]);
  });

  it("strips an inline OFFSTAGE marker from prose", () => {
    const parse = parsePartyStream(
      '<turn character="Aria">before OFFSTAGE: after</turn>',
    );
    expect(parse.blocks).toEqual([{ character: "Aria", text: "before after" }]);
  });

  it("accepts single-quoted attributes", () => {
    const parse = parsePartyStream("<turn character='Bran'>quoted</turn>");
    expect(parse.blocks).toEqual([{ character: "Bran", text: "quoted" }]);
  });

  it("never leaks a wrapper token from nested-looking text", () => {
    const parse = parsePartyStream(
      '<turn character="Aria">before <turn character="Bran">inner</turn> after</turn>',
    );
    expect(parse.blocks[0]).toEqual({ character: "Aria", text: "before inner" });
    expect(parse.blocks.every((block) => !block.text.includes("<turn"))).toBe(true);
    expect(parse.trailingOpen).toBe(false);
  });

  it("keeps the completed prefix when one more delta arrives", () => {
    const partial = '<turn character="Aria">one</turn><turn character="Bran">tw';
    const first = parsePartyStream(partial);
    const second = parsePartyStream(`${partial}o</turn>`);

    expect(first.trailingOpen).toBe(true);
    expect(second.trailingOpen).toBe(false);
    expect(second.blocks[0]).toEqual(first.blocks[0]);
    expect(second.blocks).toEqual([
      { character: "Aria", text: "one" },
      { character: "Bran", text: "two" },
    ]);
    // Pure: an identical input yields an identical parse.
    expect(parsePartyStream(partial)).toEqual(first);
  });
});
