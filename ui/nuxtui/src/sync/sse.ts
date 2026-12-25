// Incremental Server-Sent Events frame parser over a fetch Response body.
// The server writes `id: <seq>`, `event: <name>` (omitted for data-only
// ui-state feed frames), `data: <single-line JSON>` and `: ping` heartbeats.
// Event payloads never carry the event name; callers derive it from the frame
// `event:` line. Handles CRLF/LF/CR endings, chunk boundaries, multi-line data,
// comments/heartbeats, trailing flush and abort.

/** One parsed SSE frame. `event` comes from the frame `event:` line. */
export interface SseFrame {
  data: string;
  event?: string;
  id?: string;
}

export class SseParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SseParseError';
  }
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  return new DOMException('Aborted', 'AbortError');
}

/** Extract complete lines from `buffer`; returns remaining partial text. */
function extractLines(buffer: string, final: boolean): { lines: string[]; rest: string } {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    const c = buffer[i];
    if (c === '\n') {
      lines.push(buffer.slice(start, i));
      start = i + 1;
    } else if (c === '\r') {
      if (i + 1 >= buffer.length && !final) {
        // A trailing CR may be the first half of a CRLF split across chunks.
        break;
      }
      lines.push(buffer.slice(start, i));
      if (buffer[i + 1] === '\n') i++;
      start = i + 1;
    }
  }
  return { lines, rest: buffer.slice(start) };
}

function createFrameAccumulator(): {
  pushLine: (line: string) => SseFrame | null;
  flush: () => SseFrame | null;
} {
  let id: string | undefined;
  let event: string | undefined;
  let dataLines: string[] = [];

  const take = (force: boolean): SseFrame | null => {
    if (dataLines.length === 0) {
      if (force) return null;
      // Blank line with no data: reset event/id per SSE dispatch rules.
      id = undefined;
      event = undefined;
      return null;
    }
    const frame: SseFrame = { data: dataLines.join('\n') };
    if (id !== undefined) frame.id = id;
    if (event !== undefined) frame.event = event;
    id = undefined;
    event = undefined;
    dataLines = [];
    return frame;
  };

  return {
    pushLine(line: string): SseFrame | null {
      if (line === '') return take(false);
      if (line.startsWith(':')) return null; // comment / heartbeat
      const colon = line.indexOf(':');
      let field: string;
      let value: string;
      if (colon === -1) {
        field = line;
        value = '';
      } else {
        field = line.slice(0, colon);
        value = line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
      }
      switch (field) {
        case 'id':
          id = value;
          break;
        case 'event':
          event = value;
          break;
        case 'data':
          dataLines.push(value);
          break;
        default:
          // Unknown fields (e.g. `retry`) are ignored by the frame contract.
          break;
      }
      return null;
    },
    flush(): SseFrame | null {
      return take(true);
    },
  };
}

export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  onChunk?: () => void,
): AsyncGenerator<SseFrame, void, void> {
  if (signal?.aborted) throw abortReason(signal);
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const accumulator = createFrameAccumulator();
  let buffer = '';

  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    for (;;) {
      if (signal?.aborted) throw abortReason(signal);
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (signal?.aborted) throw abortReason(signal);
        throw err;
      }
      if (chunk.done) break;
      onChunk?.();
      const text = decoder.decode(chunk.value, { stream: true });
      if (text.length === 0) continue;
      buffer += text;
      const { lines, rest } = extractLines(buffer, false);
      buffer = rest;
      for (const line of lines) {
        const frame = accumulator.pushLine(line);
        if (frame) yield frame;
      }
    }
    // Stream end: flush decoder and any buffered line (trailing flush).
    const tail = decoder.decode();
    if (tail.length > 0) buffer += tail;
    const { lines, rest } = extractLines(buffer, true);
    buffer = '';
    for (const line of lines) {
      const frame = accumulator.pushLine(line);
      if (frame) yield frame;
    }
    if (rest.length > 0) {
      const frame = accumulator.pushLine(rest);
      if (frame) yield frame;
      const lastLineFrame = accumulator.pushLine('');
      if (lastLineFrame) yield lastLineFrame;
    } else {
      const finalFrame = accumulator.flush();
      if (finalFrame) yield finalFrame;
    }
    if (signal?.aborted) throw abortReason(signal);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Reader already released/cancelled.
    }
  }
}
