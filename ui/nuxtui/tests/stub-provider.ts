import http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

// Scripted local OpenAI-compatible provider used only by the real-server smoke
// gate (`tests/real-smoke.spec.ts`). Runs inside the Playwright test process on
// a loopback ephemeral port; the built Go server calls it through an API/chat
// connection seeded over REST. Scripts are FIFO per completion request and
// support paced text/reasoning chunks, explicit holds released by the test (or
// the server cancel/abort), pre-delta HTTP responses (429 throttle), and SSE
// error/socket-close terminals.

export type StubStep =
  | { kind: 'reasoning'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'hold' }
  | { kind: 'error'; message: string; type?: string; code?: string }
  | { kind: 'close' }
  | { kind: 'usage'; prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  | { kind: 'done' }
  | { kind: 'http'; status: number; headers?: Record<string, string>; body?: unknown };

export interface StubScript {
  steps: StubStep[];
  /** Pause after each text/reasoning chunk; scripted pacing only, never a test wait. */
  paceMs?: number;
}

export interface StubChatBody {
  model?: string;
  stream?: boolean;
  messages?: Array<{ role?: string; content?: unknown }>;
  [key: string]: unknown;
}

export interface StubRequestRecord {
  index: number;
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: StubChatBody | null;
  rawBody: string;
  script: StubScript | null;
  completed: boolean;
  aborted: boolean;
  httpStatus?: number;
}

export interface StubSpeechRequest {
  model?: string;
  input: string;
  voice?: string;
  speed?: number;
  instructions?: string;
  /** The caller went away before it was answered. */
  hungUp?: boolean;
}

/** Half a second of silence. */
function silentWav(): Buffer {
  const samples = 4000;
  const out = Buffer.alloc(44 + samples, 0x80);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(8000, 24);
  out.writeUInt32LE(8000, 28);
  out.writeUInt16LE(1, 32);
  out.writeUInt16LE(8, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples, 40);
  return out;
}

export interface StubProvider {
  /** Speech requests in order. */
  readonly spoken: StubSpeechRequest[];
  /** Answer only this many speech requests; later ones wait. */
  limitSpeech(count: number): void;
  readonly url: string;
  readonly port: number;
  readonly requests: StubRequestRecord[];
  enqueue(...scripts: StubScript[]): void;
  releaseAll(): void;
  waitForRequests(count: number): Promise<void>;
  waitForAbort(index: number): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_SCRIPT: StubScript = {
  steps: [{ kind: 'text', text: 'Stub reply.' }, { kind: 'done' }],
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseBody(raw: string): StubChatBody | null {
  if (raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return value as StubChatBody;
    }
    return null;
  } catch {
    return null;
  }
}

export async function startStubProvider(): Promise<StubProvider> {
  const spoken: StubSpeechRequest[] = [];
  let speechLimit = Number.POSITIVE_INFINITY;
  const waitingSpeech: Array<() => void> = [];
  const limitSpeech = (count: number): void => {
    speechLimit = count;
    for (const answer of waitingSpeech.splice(0)) answer();
  };
  const scripts: StubScript[] = [];
  const requests: StubRequestRecord[] = [];
  const holdGates = new Set<() => void>();
  let releaseRequested = false;
  const requestWaiters: Array<() => void> = [];
  const abortWaiters: Array<{ index: number; resolve: () => void }> = [];
  const activeResponses = new Set<ServerResponse>();

  const notifyRequests = (): void => {
    for (const waiter of requestWaiters.splice(0)) waiter();
  };
  const notifyAbort = (index: number): void => {
    for (let i = abortWaiters.length - 1; i >= 0; i -= 1) {
      if (abortWaiters[i].index === index) {
        abortWaiters[i].resolve();
        abortWaiters.splice(i, 1);
      }
    }
  };
  const releaseAll = (): void => {
    releaseRequested = true;
    for (const gate of [...holdGates]) gate();
  };

  const handleCompletion = async (
    req: IncomingMessage,
    res: ServerResponse,
    raw: string,
  ): Promise<void> => {
    const script = scripts.shift() ?? DEFAULT_SCRIPT;
    const record: StubRequestRecord = {
      index: requests.length,
      method: req.method ?? '',
      url: req.url ?? '',
      headers: { ...req.headers },
      body: parseBody(raw),
      rawBody: raw,
      script,
      completed: false,
      aborted: false,
    };
    requests.push(record);
    notifyRequests();
    activeResponses.add(res);
    let aborted = false;
    let ended = false;
    const abortPromise = new Promise<void>((resolve) => {
      res.on('close', () => {
        if (!res.writableEnded) {
          aborted = true;
          record.aborted = true;
          notifyAbort(record.index);
        }
        activeResponses.delete(res);
        resolve();
      });
    });
    const pace = script.paceMs ?? 10;
    const writeRaw = (data: string): void => {
      if (aborted || ended || res.destroyed) return;
      res.write(`data: ${data}\n\n`);
    };
    const ensureSse = (): void => {
      if (res.headersSent || aborted || ended) return;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
    };
    const writeChunk = (delta: Record<string, unknown>, finishReason: string | null = null): void => {
      if (aborted || ended) return;
      ensureSse();
      writeRaw(
        JSON.stringify({
          id: `chatcmpl-smoke-${record.index + 1}`,
          object: 'chat.completion.chunk',
          created: 0,
          model: record.body?.model ?? 'smoke-model',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        }),
      );
    };
    try {
      for (const step of script.steps) {
        if (aborted || res.destroyed) break;
        if (step.kind === 'reasoning') {
          writeChunk({ reasoning_content: step.text });
          if (pace > 0) await delay(pace);
        } else if (step.kind === 'text') {
          writeChunk({ content: step.text });
          if (pace > 0) await delay(pace);
        } else if (step.kind === 'usage') {
          ensureSse();
          writeRaw(
            JSON.stringify({
              id: `chatcmpl-smoke-${record.index + 1}`,
              object: 'chat.completion.chunk',
              created: 0,
              model: 'smoke-model',
              choices: [],
              usage: {
                prompt_tokens: step.prompt_tokens ?? 1,
                completion_tokens: step.completion_tokens ?? 1,
                total_tokens: step.total_tokens ?? 2,
              },
            }),
          );
        } else if (step.kind === 'hold') {
          if (!releaseRequested) {
            await new Promise<void>((resolve) => {
              let settled = false;
              const finish = (): void => {
                if (settled) return;
                settled = true;
                holdGates.delete(finish);
                resolve();
              };
              holdGates.add(finish);
              void abortPromise.then(finish);
            });
          }
        } else if (step.kind === 'error') {
          ensureSse();
          writeRaw(
            JSON.stringify({
              error: {
                message: step.message,
                type: step.type ?? 'server_error',
                ...(step.code ? { code: step.code } : {}),
              },
            }),
          );
          if (!aborted && !res.destroyed) {
            ended = true;
            record.completed = true;
            res.end();
          }
        } else if (step.kind === 'close') {
          if (!res.destroyed) res.destroy();
        } else if (step.kind === 'done') {
          writeChunk({}, 'stop');
          writeRaw('[DONE]');
          if (!aborted && !res.destroyed) {
            ended = true;
            record.completed = true;
            res.end();
          }
        } else if (step.kind === 'http') {
          if (!res.headersSent && !aborted && !res.destroyed) {
            record.httpStatus = step.status;
            res.writeHead(step.status, {
              'Content-Type': 'application/json',
              ...(step.headers ?? {}),
            });
            res.end(step.body === undefined ? '' : JSON.stringify(step.body));
            ended = true;
            record.completed = true;
          }
        }
        if (ended || aborted || res.destroyed) break;
      }
      if (!ended && !aborted && !res.destroyed) {
        writeChunk({}, 'stop');
        writeRaw('[DONE]');
        ended = true;
        record.completed = true;
        res.end();
      }
    } catch {
      if (!res.destroyed) res.destroy();
    }
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'smoke-model', object: 'model', created: 0, owned_by: 'smoke' }],
        }),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        void handleCompletion(req, res, raw).catch(() => {
          if (!res.destroyed) res.destroy();
        });
      });
      req.on('error', () => {
        if (!res.destroyed) res.destroy();
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/audio/speech') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const request = JSON.parse(Buffer.concat(chunks).toString('utf8')) as StubSpeechRequest;
        const place = spoken.push(request);
        res.on('close', () => {
          if (!res.writableEnded) request.hungUp = true;
        });
        const answer = (): void => {
          if (res.destroyed) return;
          if (place > speechLimit) {
            waitingSpeech.push(answer);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          res.end(silentWav());
        };
        answer();
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/audio/voices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ voices: [{ id: 'sky', name: 'Sky' }, 'gull', 'teller'] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          message: `stub provider: no route for ${req.method ?? ''} ${url.pathname}`,
          type: 'invalid_request_error',
        },
      }),
    );
  });
  server.on('error', () => {});

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('stub provider did not bind a TCP port');
  }
  const port = address.port;

  const enqueue = (...next: StubScript[]): void => {
    scripts.push(...next);
  };
  const waitForRequests = (count: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const check = (): void => {
        if (requests.length >= count) resolve();
        else requestWaiters.push(check);
      };
      check();
    });
  const waitForAbort = (index: number): Promise<void> =>
    new Promise<void>((resolve) => {
      if (requests[index]?.aborted) {
        resolve();
        return;
      }
      abortWaiters.push({ index, resolve });
    });
  const close = (): Promise<void> => {
    releaseAll();
    for (const response of activeResponses) response.destroy();
    return new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    spoken,
    limitSpeech,
    enqueue,
    releaseAll,
    waitForRequests,
    waitForAbort,
    close,
  };
}
