// Chronicles Decree compression companion: a small loopback HTTP sidecar that
// hosts LLMLingua-2 for the Go server. Contract: ../docs/protocol.md.

import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isMainThread, Worker, workerData } from 'node:worker_threads';
import type { CompressionOptions } from '../../ui/nuxtui/src/compression/algorithm';
import { EMBED_MODELS, Embedders } from './embed';
import type { EmbedBackend } from './embed';
import { serveEngine } from './engine';
import { DEFAULT_MODEL, modelId, Models, NotReadyError, tierFor } from './models';
import type { Backend } from './models';

const MAX_BODY = 16 * 1024 * 1024;

export { EMBED_MODELS, Embedders } from './embed';
export { DEFAULT_MODEL, dropPartialDownloads, LARGE_MODEL, Models, NotReadyError, tierFor } from './models';

function log(line: string): void {
  console.error(line);
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': data.length });
  res.end(data);
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Keep draining so the client can read the answer.
    if (size <= MAX_BODY) chunks.push(chunk as Buffer);
  }
  return size > 0 && size <= MAX_BODY ? Buffer.concat(chunks) : null;
}

function tokenMatches(expected: string, supplied: unknown): boolean {
  if (!expected || typeof supplied !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function compress(models: Models, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const raw = await readBody(req);
  if (!raw) return reply(res, 413, { error: 'invalid body size' });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  } catch {
    return reply(res, 400, { error: 'invalid JSON' });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return reply(res, 400, { error: 'body must be a JSON object' });
  }
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) return reply(res, 400, { error: 'text is required' });
  const tier = tierFor(body.model);
  if (!tier) return reply(res, 400, { error: `unknown model ${String(body.model)}` });
  if (!models.allows(tier)) return reply(res, 400, { error: `model ${modelId(tier)} is not allowed` });
  const quantize = body.quantize ?? 'auto';
  if (quantize === 'fp16') {
    return reply(res, 400, { error: 'fp16 is not available on the CPU; set quantize to auto or int8' });
  }
  if (quantize !== 'auto' && quantize !== 'int8') {
    return reply(res, 400, { error: 'quantize must be auto or int8' });
  }
  // null is a setting that was left out.
  if (typeof (body.rate ?? 0) !== 'number') return reply(res, 400, { error: 'rate must be a number' });
  const tokens = body.force_tokens ?? [];
  if (!Array.isArray(tokens) || !tokens.every((token) => typeof token === 'string')) {
    return reply(res, 400, { error: 'force_tokens must be a list of strings' });
  }
  if (typeof (body.drop_consecutive ?? true) !== 'boolean') {
    return reply(res, 400, { error: 'drop_consecutive must be true or false' });
  }
  void models.warm();
  if (!models.ready) return reply(res, 503, { error: 'not ready' });
  const options: CompressionOptions = {
    rate: typeof body.rate === 'number' ? body.rate : undefined,
    forceTokens: Array.isArray(body.force_tokens) ? (body.force_tokens as string[]) : undefined,
    dropConsecutive: typeof body.drop_consecutive === 'boolean' ? body.drop_consecutive : undefined,
  };
  try {
    const out = await models.compress(tier, text, options);
    reply(res, 200, { text: out, model: modelId(tier), quantize });
  } catch (err) {
    if (err instanceof NotReadyError) return reply(res, 503, { error: err.message });
    const error = err instanceof Error ? err.message : String(err);
    log(`compression failed: ${error}`);
    reply(res, 500, { error });
  }
}

const MAX_EMBED_TEXTS = 64;

async function embed(embedders: Embedders, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const raw = await readBody(req);
  if (!raw) return reply(res, 413, { error: 'invalid body size' });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  } catch {
    return reply(res, 400, { error: 'invalid JSON' });
  }
  const model = typeof body?.model === 'string' ? body.model : '';
  if (!Object.hasOwn(EMBED_MODELS, model)) return reply(res, 400, { error: `unknown model ${model}` });
  const texts = body.texts;
  if (
    !Array.isArray(texts) ||
    texts.length < 1 ||
    texts.length > MAX_EMBED_TEXTS ||
    !texts.every((text) => typeof text === 'string')
  ) {
    return reply(res, 400, { error: `texts must be 1 to ${MAX_EMBED_TEXTS} strings` });
  }
  try {
    const vectors = await embedders.embed(model, texts as string[], body.query === true);
    if (!vectors) return reply(res, 503, { error: `loading model ${EMBED_MODELS[model].repo}` });
    reply(res, 200, { vectors, model: EMBED_MODELS[model].repo });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log(`embedding failed: ${error}`);
    reply(res, 500, { error });
  }
}

/** The HTTP surface over a model set; stop() ends the process after /shutdown. */
export function buildServer(
  models: Models,
  shutdownToken: string,
  stop: () => void,
  embedders?: Embedders,
): Server {
  return createServer((req, res) => {
    const path = (req.url ?? '').split('?', 1)[0].replace(/\/+$/, '');
    if (req.method === 'GET' && path === '') {
      return reply(res, 200, {
        service: 'chronicles-compressor',
        protocol: 'http',
        endpoints: ['/health', '/compress', '/embed'],
        hint: 'loopback compression sidecar; the web UI is served by chronicles-decree',
      });
    }
    if (req.method === 'GET' && path === '/health') {
      // Always 200: answering is liveness, `ready` is whether it can compress.
      void models.warm();
      return reply(res, 200, {
        status: models.ready ? 'ok' : 'not_ready',
        ready: models.ready,
        models: models.loaded(),
        default: DEFAULT_MODEL,
        embed: true,
        ...(models.error ? { error: models.error } : {}),
      });
    }
    if (req.method === 'POST' && path === '/shutdown') {
      if (!tokenMatches(shutdownToken, req.headers['x-shutdown-token'])) {
        return reply(res, 403, { error: 'shutdown disabled' });
      }
      reply(res, 200, { status: 'shutting down' });
      res.on('finish', stop);
      return;
    }
    if (req.method === 'POST' && path === '/compress') {
      compress(models, req, res).catch((err: unknown) => {
        log(`request failed: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) reply(res, 500, { error: 'request failed' });
      });
      return;
    }
    if (req.method === 'POST' && path === '/embed' && embedders) {
      embed(embedders, req, res).catch((err: unknown) => {
        log(`request failed: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) reply(res, 500, { error: 'request failed' });
      });
      return;
    }
    reply(res, 404, { error: 'not found' });
  });
}

/** Runs the engine on a worker thread; a crashed worker ends the process so the supervisor restarts it. */
function workerBackend(script: string, cacheDir: string): Backend & EmbedBackend {
  const worker = new Worker(script, { workerData: { cacheDir } });
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  let next = 0;
  worker.on('message', ({ id, ok, value, error }: { id: number; ok: boolean; value: unknown; error: string }) => {
    const call = pending.get(id);
    pending.delete(id);
    if (ok) call?.resolve(value);
    else call?.reject(new Error(error));
  });
  worker.on('error', (err) => {
    log(`engine stopped: ${err.message}`);
    process.exit(1);
  });
  function call<T>(method: keyof Backend | keyof EmbedBackend, ...args: unknown[]): Promise<T> {
    return new Promise<T>((ok, fail) => {
      const id = ++next;
      pending.set(id, { resolve: ok as (value: unknown) => void, reject: fail });
      worker.postMessage({ id, method, args });
    });
  }
  return {
    check: () => call('check'),
    load: (tier) => call('load', tier),
    unload: (tier) => call('unload', tier),
    compress: (tier, text, options) => call('compress', tier, text, options),
    loadEmbedding: (name) => call('loadEmbedding', name),
    embed: (name, texts) => call('embed', name, texts),
  };
}

/** Downloads and verifies the default model, for setup. */
async function prepare(backend: Backend, names: string[]): Promise<void> {
  await backend.check();
  for (const name of names.length > 0 ? names : [DEFAULT_MODEL]) {
    const tier = tierFor(name);
    if (!tier) throw new Error(`unknown model ${name}`);
    log(`preparing ${modelId(tier)} (downloaded once)`);
    await backend.load(tier);
    log(`${modelId(tier)} is ready`);
  }
}

async function main(script: string): Promise<void> {
  const { values } = parseArgs({
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '8099' },
      preload: { type: 'string', multiple: true, default: [] },
      prepare: { type: 'boolean', default: false },
      allow: { type: 'string', multiple: true, default: [] },
      'max-resident': { type: 'string', default: '0' },
    },
  });
  const allowed = values.allow.map((name) => {
    const tier = tierFor(name);
    if (!tier) throw new Error(`unknown model ${name}`);
    return tier;
  });
  const maxResident = Number(values['max-resident']);
  if (!Number.isInteger(maxResident) || maxResident < 0) {
    throw new Error('--max-resident must be a whole number (0 for no limit)');
  }
  const cacheDir = resolve(process.env.CHRONICLES_COMPANION_CACHE || join(dirname(script), '..', 'models'));
  const backend = workerBackend(script, cacheDir);
  if (values.prepare) {
    await prepare(backend, values.preload);
    process.exit(0);
  }
  const models = new Models(backend, log, { allowed, maxResident });
  const server = buildServer(
    models,
    process.env.CHRONICLES_SHUTDOWN_TOKEN ?? '',
    () => process.exit(0),
    new Embedders(backend, log),
  );
  const host = values.host;
  const port = Number(values.port);
  server.on('error', (err) => {
    log(`cannot listen on ${host}:${port}: ${err.message}`);
    process.exit(1);
  });
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    log(`bound to ${host}: this sidecar has no authentication or TLS; keep it loopback-only`);
  }
  server.listen(port, host, () => {
    log(`listening on http://${host}:${port}`);
    void models.warm().then(() => {
      if (!models.ready) return;
      const wanted = [...new Set(values.preload.map(tierFor))].filter((tier) => tier !== undefined);
      // Loading more than can stay resident would only unload it again.
      for (const tier of wanted.filter((t) => models.allows(t)).slice(0, maxResident || undefined)) {
        models.preload(tier);
      }
    });
  });
}

const self = fileURLToPath(import.meta.url);
if (!isMainThread) {
  serveEngine((workerData as { cacheDir: string }).cacheDir);
} else if (process.argv[1] && resolve(process.argv[1]) === self) {
  main(self).catch((err: unknown) => {
    log(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
