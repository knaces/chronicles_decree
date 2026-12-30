import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  buildServer,
  DEFAULT_MODEL,
  dropPartialDownloads,
  Embedders,
  LARGE_MODEL,
  Models,
  tierFor,
} from '../dist/compressor_server.mjs';

function fakeBackend(overrides = {}) {
  return {
    check: async () => {},
    load: async () => {},
    unload: async () => {},
    compress: async (tier, text, options) => `${tier}:${options.rate}:${text}`,
    ...overrides,
  };
}

async function serve(t, models, token = '', stop = () => {}) {
  const server = buildServer(models, token, stop);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    health: async () => (await fetch(`${base}/health`)).json(),
    compress: (body) => fetch(`${base}/compress`, { method: 'POST', body: JSON.stringify(body) }),
    shutdown: (supplied) =>
      fetch(`${base}/shutdown`, { method: 'POST', headers: { 'X-Shutdown-Token': supplied } }),
  };
}

const tick = () => new Promise((done) => setImmediate(done));

test('model aliases map to the shipped tiers only', () => {
  for (const name of [undefined, '', 'default', 'MBERT', 'mbert-base', DEFAULT_MODEL]) {
    assert.equal(tierFor(name), 'base', String(name));
  }
  assert.equal(tierFor(LARGE_MODEL), 'large');
  assert.equal(tierFor('gpt2'), undefined);
  assert.equal(tierFor('constructor'), undefined);
});

test('the first request loads the model and answers 503 until it is ready', async (t) => {
  let release;
  const models = new Models(fakeBackend({ load: () => new Promise((done) => { release = done; }) }));
  const api = await serve(t, models);
  await models.warm();
  assert.deepEqual(await api.health(), { status: 'ok', ready: true, models: [], default: DEFAULT_MODEL, embed: true });
  assert.equal((await api.compress({ text: 'hello', rate: 0.5 })).status, 503);
  assert.equal((await api.health()).ready, true);
  release();
  await tick();
  const res = await api.compress({ text: 'hello', rate: 0.5 });
  assert.deepEqual(await res.json(), { text: 'base:0.5:hello', model: DEFAULT_MODEL, quantize: 'auto' });
  assert.deepEqual((await api.health()).models, [DEFAULT_MODEL]);
});

test('only allowed models are served', async (t) => {
  const api = await serve(t, new Models(fakeBackend(), () => {}, { allowed: ['base'] }));
  const res = await api.compress({ text: 'x', model: 'large' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not allowed/);
  assert.equal((await api.compress({ text: 'x' })).status, 503);
});

test('the least recently used model is unloaded past the resident limit', async () => {
  const unloaded = [];
  const backend = fakeBackend({ unload: async (tier) => unloaded.push(tier) });
  const one = new Models(backend, () => {}, { maxResident: 1 });
  one.preload('base');
  await tick();
  one.preload('large');
  await tick();
  assert.deepEqual(one.loaded(), [LARGE_MODEL]);
  assert.deepEqual(unloaded, ['base']);
  await assert.rejects(one.compress('base', 'x', {}), /loading model/);

  unloaded.length = 0;
  const unlimited = new Models(backend);
  unlimited.preload('base');
  unlimited.preload('large');
  await tick();
  assert.equal(unlimited.loaded().length, 2);
  assert.deepEqual(unloaded, []);
});

test('a failed load answers one 500 and the next request tries again', async (t) => {
  let loads = 0;
  const models = new Models(fakeBackend({ load: async () => { if (++loads === 1) throw new Error('offline'); } }));
  const api = await serve(t, models);
  await models.warm();
  assert.equal((await api.compress({ text: 'x' })).status, 503);
  await tick();
  const failed = await api.compress({ text: 'x' });
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /offline/);
  assert.equal((await api.compress({ text: 'x' })).status, 503);
  await tick();
  assert.equal((await api.compress({ text: 'x' })).status, 200);
});

test('a request does not wait for the libraries', async (t) => {
  let release;
  const models = new Models(fakeBackend({ check: () => new Promise((done) => { release = done; }) }));
  const api = await serve(t, models);
  assert.equal((await api.compress({ text: 'x' })).status, 503);
  release();
  await models.warm();
  await api.compress({ text: 'x' });
  await tick();
  assert.equal((await api.compress({ text: 'x', rate: null })).status, 200);
});

test('bad requests are rejected', async (t) => {
  const api = await serve(t, new Models(fakeBackend()));
  assert.equal((await api.compress({ text: '  ' })).status, 400);
  assert.equal((await api.compress({ text: 'x', model: 'gpt2' })).status, 400);
  assert.equal((await api.compress({ text: 'x', quantize: 'fp16' })).status, 400);
  assert.equal((await api.compress([])).status, 400);
  for (const wrong of [
    { quantize: 'int4' }, { model: 7 }, { rate: '0.5' }, { force_tokens: ['a', 1] }, { force_tokens: 'a' }, { drop_consecutive: 'yes' },
  ]) {
    assert.equal((await api.compress({ text: 'x', ...wrong })).status, 400, JSON.stringify(wrong));
  }
});

test('a runtime that cannot load stays alive and reports why', async (t) => {
  const models = new Models(fakeBackend({ check: async () => { throw new Error('missing package'); } }));
  const api = await serve(t, models);
  await models.warm();
  const health = await api.health();
  assert.equal(health.ready, false);
  assert.equal(health.error, 'missing package');
  assert.equal((await api.compress({ text: 'x' })).status, 503);
});

test('shutdown needs the launch token', async (t) => {
  let stopped = 0;
  const api = await serve(t, new Models(fakeBackend()), 'secret', () => stopped++);
  assert.equal((await api.shutdown('wrong')).status, 403);
  assert.equal((await api.shutdown('secret')).status, 200);
  await tick();
  assert.equal(stopped, 1);
  const open = await serve(t, new Models(fakeBackend()));
  assert.equal((await open.shutdown('')).status, 403);
});

test('a cut-off model download is removed', async (t) => {
  const cache = await mkdtemp(join(tmpdir(), 'companion-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const file = join(cache, 'clarenceorg', 'llmlingua-2-onnx', '487fa3b1f6412ec331c5bed27c4b5ea50d604b55', 'onnx', 'model_quantized.onnx');
  await mkdir(dirname(file), { recursive: true });
  const root = dirname(dirname(file));
  const cut = join(root, 'tokenizer.json');
  const whole = join(root, 'config.json');
  await writeFile(file, 'partial');
  await writeFile(cut, '{"model": {"vo');
  await writeFile(whole, '{}');
  await dropPartialDownloads(cache, 'base');
  await stat(file); // may still be downloading
  await stat(cut);
  const old = new Date(Date.now() - 600_000);
  for (const path of [file, cut, whole]) await utimes(path, old, old);
  await dropPartialDownloads(cache, 'base');
  await assert.rejects(stat(file));
  await assert.rejects(stat(cut));
  await stat(whole);
});

test('embedding loads the model first, adds its prefix, and rejects unknown models', async (t) => {
  let release;
  const embedders = new Embedders({
    loadEmbedding: () => new Promise((done) => { release = done; }),
    embed: async (name, texts) => texts.map((text) => [text.length]),
  });
  const server = buildServer(new Models(fakeBackend()), '', () => {}, embedders);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const post = (body) =>
    fetch(`http://127.0.0.1:${server.address().port}/embed`, { method: 'POST', body: JSON.stringify(body) });
  const request = { model: 'small-multilingual', texts: ['hello'], query: true };
  assert.equal((await post(request)).status, 503);
  release();
  await tick();
  assert.deepEqual((await (await post(request)).json()).vectors, [['query: hello'.length]]);
  assert.equal((await post({ model: 'gpt2', texts: ['x'] })).status, 400);
  assert.equal((await post({ model: 'small-english', texts: [] })).status, 400);
});
