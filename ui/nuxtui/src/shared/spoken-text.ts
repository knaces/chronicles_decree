// Text of a message as the browser's own voice speaks it: markup dropped, cut
// into short parts, with quoted speech and narration apart. Same rules as the
// server's parts for a speech connection (server/internal/speech/text.go).

export interface SpokenPart {
  text: string;
  /** Voice to use; empty: the browser's default. */
  voice: string;
}

/**
 * Chrome ends an online voice after about 15 seconds without telling anyone, so
 * a part stays well below that at normal speed.
 */
const PART_LENGTH = 160;

const DROPPED = [
  /```[\s\S]*?(?:```|$)/g,
  /<!--[\s\S]*?-->/g,
  /<\/?[a-zA-Z][^<>]*>/g,
  /!\[[^\]]*\]\([^)]*\)/g,
  /^[ \t]*(?:[-*_][ \t]*){3,}$/gm,
  /^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+/gm,
];

function plainText(text: string): string {
  let out = text.replaceAll('\r\n', '\n');
  for (const mark of DROPPED) out = out.replace(mark, '');
  return out
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*+|~~|`+/g, '')
    .replace(/(^|[^\p{L}\p{N}_])_+/gu, '$1')
    .replace(/_+([^\p{L}\p{N}_]|$)/gu, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

const CLOSING_QUOTE: Record<string, string> = { '"': '"', '“': '”', '«': '»', '「': '」', '『': '』' };

interface Passage {
  text: string;
  dialogue: boolean;
}

/** Quoted speech and the rest. A quote left open ends with its paragraph. */
function passages(text: string): Passage[] {
  const out: Passage[] = [];
  const add = (piece: string, dialogue: boolean): void => {
    if (piece.trim()) out.push({ text: piece, dialogue });
    else if (out.length > 0) out[out.length - 1]!.text += piece;
  };
  for (const paragraph of text.split(/(?<=\n)/)) {
    let start = 0;
    let closing = '';
    for (let i = 0; i < paragraph.length; i += 1) {
      const char = paragraph[i]!;
      if (closing) {
        if (char !== closing) continue;
        add(paragraph.slice(start, i + 1), true);
        start = i + 1;
        closing = '';
      } else if (CLOSING_QUOTE[char]) {
        add(paragraph.slice(start, i), false);
        start = i;
        closing = CLOSING_QUOTE[char];
      }
    }
    add(paragraph.slice(start), closing !== '');
  }
  return out;
}

/** Chinese, Japanese and Korean take several times as long to say per character. */
function spokenLength(text: string): number {
  return text.length + 3 * (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0);
}

/** Sentences or lines; a longer run is cut at a space. Joined, they are the text again. */
function sentences(text: string): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…]["'”’»)\]」』]*\s)|(?<=[。！？\n])/)) {
    let piece = '';
    for (const word of sentence.split(/(?<=\s)|(?<=[\u3040-\u30ff\u3400-\u9fff、，])/)) {
      if (piece && spokenLength(piece) + spokenLength(word) > PART_LENGTH) {
        out.push(piece);
        piece = '';
      }
      piece += word;
    }
    if (piece) out.push(piece);
  }
  return out;
}

/**
 * The parts to speak, in order. `dialogueOnly` keeps quoted text; text outside
 * quotes uses the narrator's voice when there is one.
 */
export function spokenParts(
  text: string,
  options: { dialogueOnly: boolean; voice: string; narrator: string },
): SpokenPart[] {
  const { dialogueOnly, voice } = options;
  const narrator = options.narrator || voice;
  const plain = plainText(text);
  const spoken: SpokenPart[] =
    !dialogueOnly && narrator === voice
      ? [{ text: plain, voice }]
      : passages(plain)
          .filter((passage) => passage.dialogue || !dialogueOnly)
          .map((passage) => ({ text: passage.text, voice: passage.dialogue ? voice : narrator }));
  const out: SpokenPart[] = [];
  let part: SpokenPart = { text: '', voice: '' };
  const flush = (): void => {
    if (/[\p{L}\p{N}]/u.test(part.text)) out.push({ ...part, text: part.text.trim() });
    part = { text: '', voice: '' };
  };
  for (const passage of spoken) {
    if (part.text && part.voice !== passage.voice) flush();
    if (part.text && dialogueOnly && !part.text.endsWith('\n')) part.text += ' ';
    for (const piece of sentences(passage.text)) {
      if (part.text && spokenLength(part.text) + spokenLength(piece) > PART_LENGTH) flush();
      part.voice = passage.voice;
      part.text += piece;
    }
  }
  flush();
  return out;
}
