import { describe, expect, it } from 'vitest';
import { parseSseStream } from '../sse';
import type { SseFrame } from '../sse';

function streamOf(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

async function collect(body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  for await (const frame of parseSseStream(body, signal)) frames.push(frame);
  return frames;
}

describe('parseSseStream', () => {
  it('parses events split across chunks with CRLF and splits CRLF across chunk edges', async () => {
    const frames = await collect(
      streamOf([
        'id: 1\r',
        '\nevent: delta\r\ndata: {"stage":"main","sequence":1,"text":"hi"}\r\n\r',
        '\nid: 2\nevent: commit\ndata: {"rows":[]}\n\n',
      ]),
    );
    expect(frames).toEqual([
      { id: '1', event: 'delta', data: '{"stage":"main","sequence":1,"text":"hi"}' },
      { id: '2', event: 'commit', data: '{"rows":[]}' },
    ]);
  });

  it('derives event names from the frame event line; JSON data has no event field', async () => {
    const frames = await collect(
      streamOf([
        'id: 3\nevent: job_done\ndata: {"job_id":"j1","outcome":{"status":"ok"}}\n\n',
      ]),
    );
    expect(frames).toHaveLength(1);
    expect(frames[0]?.event).toBe('job_done');
    const data = JSON.parse(frames[0]?.data ?? '{}') as Record<string, unknown>;
    expect('event' in data).toBe(false);
    expect(data.job_id).toBe('j1');
  });

  it('parses data-only ui-state feed frames without an event line', async () => {
    const frames = await collect(
      streamOf([
        'id: 1\ndata: {"seq":1,"op":"put","ui":"default","namespace":"ui.prefs","key":"theme","scope":"ui","revision":1,"created_at":1}\n\n',
      ]),
    );
    expect(frames).toEqual([
      {
        id: '1',
        data: JSON.stringify({
          seq: 1,
          op: 'put',
          ui: 'default',
          namespace: 'ui.prefs',
          key: 'theme',
          scope: 'ui',
          revision: 1,
          created_at: 1,
        }),
      },
    ]);
    expect(frames[0]?.event).toBeUndefined();
  });

  it('joins multi-line data with newlines, strips one leading space and ignores comments', async () => {
    const frames = await collect(
      streamOf([
        ': ping\n\n',
        'event: note\ndata: line1\ndata:  line2  \ndata:line3\n\n',
        ': another heartbeat\n',
        'data: tail\n',
      ]),
    );
    expect(frames).toEqual([
      { event: 'note', data: 'line1\n line2  \nline3' },
      { data: 'tail' },
    ]);
  });

  it('handles UTF-8 decoded incrementally across byte chunk boundaries', async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode('data: {"text":"a😀b"}\n\n');
    const split = bytes.length - 1 - '{"text":"a😀b"}\n\n'.length + 1;
    const frames = await collect(streamOf([bytes.slice(0, split), bytes.slice(split)]));
    expect(frames).toEqual([{ data: '{"text":"a😀b"}' }]);
  });

  it('flushes a trailing buffered data line when the stream closes without a blank line', async () => {
    const frames = await collect(streamOf(['id: 9\nevent: error\ndata: {"x":1}']));
    expect(frames).toEqual([{ id: '9', event: 'error', data: '{"x":1}' }]);
  });

  it('ignores blank lines without data and unknown fields', async () => {
    const frames = await collect(
      streamOf(['\n\nretry: 1000\nid: 3\nevent: x\ndata: y\n\n\n']),
    );
    expect(frames).toEqual([{ id: '3', event: 'x', data: 'y' }]);
  });

  it('throws AbortError when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(collect(streamOf(['data: x\n\n']), controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
