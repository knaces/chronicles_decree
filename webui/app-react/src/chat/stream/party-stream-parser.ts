// Grouped-party live split (ui-chat-stream.md 4.2, 9 A2.1). `grouped` streams
// one text carrying `<turn character="Name">...</turn>` sections and commits
// one row per member. The parser is pure: it splits complete spans, renders an
// unterminated trailing span as plain text, drops empty sections, and strips
// the wrapper tokens and `OFFSTAGE` markers.

export interface PartyBlock {
  character: string | null;
  text: string;
}

export interface PartyParse {
  blocks: PartyBlock[];
  trailingOpen: boolean;
}

const WRAPPER_TOKEN = /<\/?turn\b[^>]*>/gi;
const OFFSTAGE_MARKER = /\s*[\[(]?\s*OFFSTAGE\s*[\])\]]?:?\s*/gi;
const CHARACTER_ATTRIBUTE =
  /character\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const TURN_CLOSE = "</turn>";

/** Wrapper tokens and `OFFSTAGE` markers are protocol, never prose. */
function cleanText(raw: string): string {
  return raw
    .replace(WRAPPER_TOKEN, "")
    .replace(OFFSTAGE_MARKER, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function characterOf(attributes: string): string | null {
  const match = CHARACTER_ATTRIBUTE.exec(attributes);
  if (!match) return null;
  const name = (match[1] ?? match[2] ?? match[3] ?? "").trim();
  return name === "" ? null : name;
}

/**
 * Re-parsing after one more delta yields the same completed prefix: a span is
 * only consumed once its closing token has arrived.
 */
export function parsePartyStream(text: string): PartyParse {
  const blocks: PartyBlock[] = [];
  let trailingOpen = false;

  const pushPlain = (raw: string): void => {
    const cleaned = cleanText(raw);
    if (cleaned !== "") blocks.push({ character: null, text: cleaned });
  };

  const turnOpen = /<turn\b([^>]*)>/g;
  let cursor = 0;

  for (;;) {
    turnOpen.lastIndex = cursor;
    const open = turnOpen.exec(text);
    if (!open) break;
    pushPlain(text.slice(cursor, open.index));
    const bodyStart = open.index + open[0].length;
    const close = text.indexOf(TURN_CLOSE, bodyStart);
    if (close === -1) {
      pushPlain(text.slice(bodyStart));
      trailingOpen = true;
      cursor = text.length;
      break;
    }
    const cleaned = cleanText(text.slice(bodyStart, close));
    if (cleaned !== "") {
      blocks.push({ character: characterOf(open[1] ?? ""), text: cleaned });
    }
    cursor = close + TURN_CLOSE.length;
  }

  if (cursor < text.length) pushPlain(text.slice(cursor));
  return { blocks, trailingOpen };
}
