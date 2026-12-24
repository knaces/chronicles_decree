import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Browser compression parity gate (C2 phase P3, docs/plans/browser-compression-c2.md).
// Golden fixtures are recorded from the LIVE companion sidecar by
// `node scripts/record-compression-fixtures.mjs` (see that script's header for
// how to start the sidecar from the self-contained companion venv); regenerate
// tests/fixtures/compression-parity.json there, never by hand. This spec is a
// gated run only: own config (playwright.compression.config.ts, vite dev server
// on port 4179), NOT part of `npm run verify`. One recorded run per gate.
//
// Tier selection: the worker probes the adapter once (adapter present ->
// large tier, otherwise base tier; src/compression/runtime.ts); the EP is
// correctness-gated per dtype, so q8 runs on WASM in both tiers.
// Playwright projects in playwright.compression.config.ts drive the two
// launch environments (`base`: no adapter; `large`: --enable-unsafe-webgpu
// SwiftShader adapter) and the project name pins which recorded fixture
// model this gate expects, failing loud if the loaded tier differs.
// COMPRESSION_TIER=base|large overrides the project pin. Large runs the
// canary + two representative fixtures only (WASM inference of the 561 MB
// graph is slow); base runs the full set. Model download on first init may
// take minutes; timeouts are deliberately generous.

interface ParityFixture {
  id: string;
  model: string;
  rate: number;
  quantize?: string;
  force_tokens: string[];
  drop_consecutive: boolean;
  input: string;
  expected_text: string;
}

interface WorkerState {
  phase?: string;
  model?: string;
  quantize?: string;
  ep?: string;
  error?: string;
  [key: string]: unknown;
}

interface CompressResult {
  ok: boolean;
  text?: string;
  model?: string;
  quantize?: string;
  kind?: string;
  error?: string;
}

const MBERT_MODEL = 'microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank';
const XLARGE_MODEL = 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank';

const FIXTURES: ParityFixture[] = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'compression-parity.json'), 'utf8'),
) as ParityFixture[];

const READY_TIMEOUT_MS = 900_000;
const UNAVAILABLE_TIMEOUT_MS = 300_000;

function envTier(): '' | 'base' | 'large' {
  const raw = (process.env.COMPRESSION_TIER ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'auto') return '';
  if (raw === 'base' || raw === 'mbert') return 'base';
  if (raw === 'large') return 'large';
  throw new Error(`COMPRESSION_TIER must be base|large|auto, got ${JSON.stringify(process.env.COMPRESSION_TIER)}`);
}

function sidecarModelForTier(tier: 'base' | 'large'): string {
  return tier === 'large' ? XLARGE_MODEL : MBERT_MODEL;
}

// Playwright projects (playwright.compression.config.ts): `base` launches
// without a WebGPU adapter (probe -> wasm/base, full fixture set); `large`
// launches with --enable-unsafe-webgpu (SwiftShader adapter -> webgpu/
// large). The project name is the tier the worker must select.
function projectTier(testInfo: { project: { name: string } }): '' | 'base' | 'large' {
  if (testInfo.project.name === 'base') return 'base';
  if (testInfo.project.name === 'large') return 'large';
  return '';
}

// Large tier on WASM is slow: the gate runs the canary plus these two
// representative fixtures only (prose-only @0.5, mixed prose+dialogue
// @0.8). Fixture ids already embed the rate ('narrative-prose@0.5'), so
// the set keys match `fixture.id` directly. Tolerances are unchanged.
const LARGE_REPRESENTATIVE_FIXTURES: ReadonlySet<string> = new Set([
  'narrative-prose@0.5',
  'mixed-prose-dialogue@0.8',
]);

// Worker manifest (c2 spec): large tier is the xlm-roberta-large ONNX repo
// (q8 graph on the WASM EP -- correctness-gated per dtype); base tier is the
// mbert int8 ONNX repo on WASM. The sidecar fixtures
// are keyed by the upstream models those ONNX exports were verified against.
function expectedModelFromState(state: WorkerState | null): string | null {
  if (!state) return null;
  const model = (state.model ?? '').toLowerCase();
  if (model.includes('xlm-roberta-large')) return XLARGE_MODEL;
  if (model.includes('llmlingua-2-onnx') || model.includes('clarenceorg')) return MBERT_MODEL;
  if (state.ep === 'webgpu') return XLARGE_MODEL;
  if (state.ep === 'wasm') return MBERT_MODEL;
  return null;
}

function similarityTokens(text: string): string[] {
  const lowered = text.normalize('NFKC').toLowerCase();
  // CJK characters are single tokens; other scripts use letter/digit runs.
  // Punctuation and whitespace differences from detokenization are ignored.
  return lowered.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)?/gu) ?? [];
}

function tokenSimilarity(actual: string, expected: string): number {
  const actualTokens = similarityTokens(actual);
  const expectedTokens = similarityTokens(expected);
  // Empty-output parity: the xlm-roberta-large sidecar genuinely returns
  // empty text for the japanese-narrative fixture at both rates (recorded
  // ground truth, never edited). Browser-empty vs expected-empty scores 1
  // (a faithful port reproduces the drop-all); browser-nonempty vs
  // expected-empty scores 0 and fails the gate.
  if (actualTokens.length === 0 && expectedTokens.length === 0) return 1;
  if (actualTokens.length === 0 || expectedTokens.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const token of expectedTokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  let overlap = 0;
  for (const token of actualTokens) {
    const remaining = counts.get(token) ?? 0;
    if (remaining > 0) {
      overlap += 1;
      counts.set(token, remaining - 1);
    }
  }
  const precision = overlap / actualTokens.length;
  const recall = overlap / expectedTokens.length;
  return precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
}

function achievedRate(input: string, output: string): number {
  return input.length === 0 ? 0 : output.length / input.length;
}

// Page-side harness: dynamic-imports the compression client and normalizes the
// plausible client shapes allowed by the c2 worker protocol contract
// (factory / class / singleton module; object-arg or positional compress;
// state via getter, property, or subscription). If none match it throws with
// the module's export list so the gate fails loud instead of guessing silently.
async function installHarnessOnce(page: Page, hints: { tier: string; model: string }): Promise<void> {
  await page.evaluate(async (hintsArg) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = globalThis as any;
    const states: any[] = [];
    const progress: any[] = [];
    const errors: string[] = [];
    const onState = (state: any) => {
      states.push(state);
      w.__cpLastState = state;
    };
    const onProgress = (event: any) => {
      progress.push(event);
    };
    const onError = (error: any) => {
      errors.push(error instanceof Error ? error.message : String(error));
    };
    w.__cpStates = states;
    w.__cpProgress = progress;
    w.__cpErrors = errors;
    w.__cpProgressHook = false;

    const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

    // Variable specifier: vite dev serves /src/compression/client.ts at
    // runtime, and TS must not statically resolve a module that lands with
    // the worker slice (keeps `npm run typecheck` green in the meantime).
    const clientModuleUrl: string = '/src/compression/client.ts';
    const mod: any = await import(/* @vite-ignore */ clientModuleUrl);
    let client: any = null;
    let via = '';
    const factory =
      mod.createCompressionClient ?? mod.createClient ?? mod.createCompressionWorkerClient ?? null;
    const Ctor = mod.CompressionClient ?? mod.Client ?? null;
    const defaultExport = mod.default ?? null;
    if (typeof factory === 'function') {
      // Actual client (src/compression/client.ts): createCompressionClient()
      // takes no arguments; the callbacks form is a fallback for other shapes.
      try {
        client = factory();
      } catch {
        client = factory({ onState, onProgress, onError });
      }
      via = 'factory';
    } else if (typeof Ctor === 'function') {
      // Actual CompressionClient's constructor takes an optional worker
      // factory, so no-arg construction must be tried first.
      try {
        client = new Ctor();
      } catch {
        client = new Ctor({ onState, onProgress, onError });
      }
      via = 'class';
    } else if (defaultExport && typeof defaultExport === 'object') {
      client = defaultExport;
      via = 'default-object';
    } else if (typeof defaultExport === 'function') {
      try {
        client = new defaultExport({ onState, onProgress, onError });
      } catch {
        client = defaultExport();
      }
      via = 'default-function';
    } else if (typeof mod.init === 'function' || typeof mod.compress === 'function') {
      client = mod;
      via = 'singleton-module';
    }
    if (!client || typeof (client.compress ?? mod.compress) !== 'function') {
      throw new Error(
        `no usable compression client in /src/compression/client.ts (exports: ${Object.keys(mod).join(', ') || 'none'}; resolved via: ${via || 'none'})`,
      );
    }
    w.__cpClient = client;
    w.__cpVia = via;

    let subscribed = false;
    const subscribeAttempts: Array<[string, (value: any) => void]> = [
      ['onState', onState],
      ['subscribe', onState],
      ['on', onState],
    ];
    for (const [name, listener] of subscribeAttempts) {
      if (typeof client[name] === 'function') {
        try {
          client[name](listener);
          subscribed = true;
        } catch {
          // try the next subscription shape
        }
      }
    }
    if (typeof client.onProgress === 'function') {
      try {
        client.onProgress(onProgress);
        w.__cpProgressHook = true;
      } catch {
        // progress may be unavailable; network requests are tracked in Node
      }
    }
    if (typeof client.addEventListener === 'function') {
      try {
        client.addEventListener('state', onState);
        subscribed = true;
      } catch {
        // ignore
      }
      try {
        client.addEventListener('progress', onProgress);
        w.__cpProgressHook = true;
      } catch {
        // ignore
      }
    }

    const getState = () => {
      if (typeof client.getState === 'function') {
        try {
          return client.getState();
        } catch {
          // fall through to pushed states
        }
      }
      if (typeof client.health === 'function') {
        try {
          return client.health();
        } catch {
          // fall through
        }
      }
      if (client.state && typeof client.state === 'object') return client.state;
      return w.__cpLastState ?? states[states.length - 1] ?? null;
    };
    w.__cpGetState = getState;

    const initArgs: any = { quantize: 'auto' };
    if (hintsArg.tier) initArgs.tier = hintsArg.tier;
    if (hintsArg.model) initArgs.model = hintsArg.model;
    if (!subscribed) {
      // No subscription surface found: offer callbacks through init instead.
      initArgs.onState = onState;
      initArgs.onProgress = onProgress;
      initArgs.onError = onError;
    }
    const initFn = client.init ?? client.start ?? client.load ?? mod.init;
    if (typeof initFn === 'function') {
      try {
        // Actual client: init(quantize?: 'auto'|'int8'|'fp16') positional, and
        // tier selection is the worker's (WebGPU -> large, WASM -> base); the
        // object form (with tier/model hints) is only for singleton modules.
        if (via === 'singleton-module') {
          await initFn.call(client, initArgs);
        } else {
          await initFn.call(client, 'auto');
        }
      } catch (error) {
        errors.push(errorText(error));
        onState({ phase: 'unavailable', error: errorText(error) });
      }
    }
    w.__cpInitResult = { via, state: getState(), errors: [...errors] };
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, hints);
}

// Vite's dep optimizer discovers @huggingface/transformers only when the
// client module is first imported in dev, prebundles it, and force-reloads
// the page mid-evaluate ("Execution context was destroyed"). That reload
// is a dev-server harness artifact, not a worker result: retry the install
// on the fresh document (bounded). Any other error fails loud immediately.
async function installHarness(page: Page, hints: { tier: string; model: string }): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await installHarnessOnce(page, hints);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('Execution context was destroyed') || attempt >= 4) throw error;
      await page.waitForLoadState('load').catch(() => undefined);
      await page.waitForTimeout(500);
    }
  }
}

async function getWorkerState(page: Page): Promise<WorkerState | null> {
  return page.evaluate(() => {
    const w = globalThis as unknown as { __cpGetState?: () => unknown };
    const state = typeof w.__cpGetState === 'function' ? w.__cpGetState() : null;
    return (state ?? null) as WorkerState | null;
  });
}

async function waitForPhase(page: Page, phase: string, timeoutMs: number): Promise<WorkerState> {
  const deadline = Date.now() + timeoutMs;
  let last: WorkerState | null = null;
  while (Date.now() < deadline) {
    last = await getWorkerState(page);
    if (last?.phase === phase) return last;
    if (last?.phase === 'unavailable' && phase !== 'unavailable') {
      throw new Error(`compression worker became unavailable while waiting for ${phase}: ${JSON.stringify(last)}`);
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for phase ${phase}; last state: ${JSON.stringify(last)}`);
}

async function compressFixture(page: Page, fixture: ParityFixture): Promise<CompressResult> {
  return page.evaluate(async (args) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = globalThis as any;
    const client = w.__cpClient;
    if (!client) throw new Error('compression harness not installed on this page');
    const compressFn = client.compress;
    if (typeof compressFn !== 'function') throw new Error('compression client exposes no compress method');
    const objectArg = {
      text: args.input,
      rate: args.rate,
      force_tokens: args.force_tokens,
      drop_consecutive: args.drop_consecutive,
      quantize: 'auto',
    };
    const positionalArgs: [string, Record<string, unknown>] = [
      args.input,
      {
        rate: args.rate,
        force_tokens: args.force_tokens,
        drop_consecutive: args.drop_consecutive,
      },
    ];
    // Actual client: compress(text, options) positional (see client.ts).
    // Singleton-module clients take the object form first.
    const positionalFirst = w.__cpVia !== 'singleton-module';
    let result: any;
    let firstError: unknown = null;
    try {
      result = positionalFirst
        ? await compressFn.call(client, ...positionalArgs)
        : await compressFn.call(client, objectArg);
    } catch (error) {
      firstError = error;
      try {
        result = positionalFirst
          ? await compressFn.call(client, objectArg)
          : await compressFn.call(client, ...positionalArgs);
      } catch {
        throw firstError;
      }
    }
    if (typeof result === 'string') return { ok: true, text: result };
    if (result && typeof result === 'object') {
      return {
        ok: result.ok !== false && typeof result.text === 'string',
        text: typeof result.text === 'string' ? result.text : undefined,
        model: result.model,
        quantize: result.quantize,
        kind: result.kind,
        error: result.error,
      };
    }
    throw new Error(`unexpected compress result shape: ${JSON.stringify(result)}`);
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, fixture);
}

async function resolveExpectedModel(
  page: Page,
  state: WorkerState,
  tierHint: '' | 'base' | 'large',
): Promise<string> {
  if (tierHint) return sidecarModelForTier(tierHint);
  const fromState = expectedModelFromState(state);
  if (fromState) return fromState;
  // State carried neither a recognizable model nor an execution provider:
  // probe both tier canaries and keep the golden the worker actually matches.
  const canaries = FIXTURES.filter((fixture) => fixture.id === 'canary');
  expect(canaries.length, 'canary fixtures must exist for tier auto-detection').toBeGreaterThan(0);
  let bestModel = '';
  let bestSimilarity = -1;
  for (const canary of canaries) {
    const result = await compressFixture(page, canary);
    if (!result.ok || typeof result.text !== 'string') continue;
    const similarity = tokenSimilarity(result.text, canary.expected_text);
    if (similarity > bestSimilarity) {
      bestSimilarity = similarity;
      bestModel = canary.model;
    }
  }
  expect(bestSimilarity, 'worker matches no canary golden; cannot determine tier').toBeGreaterThanOrEqual(0.9);
  return bestModel;
}

test('browser worker matches sidecar goldens for the tier under test', async ({ page }, testInfo) => {
  const tier = envTier() || projectTier(testInfo);
  const isLarge = tier === 'large';
  test.setTimeout(isLarge ? 3_600_000 : 1_800_000);
  const readyTimeout = isLarge ? 1_800_000 : READY_TIMEOUT_MS;
  const hfRequests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('huggingface.co')) hfRequests.push(url);
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await installHarness(page, {
    tier,
    model: tier ? sidecarModelForTier(tier) : '',
  });
  const readyState = await waitForPhase(page, 'ready', readyTimeout);
  const expectedModel = await resolveExpectedModel(page, readyState, tier);

  const recorded = FIXTURES.filter((fixture) => fixture.model === expectedModel && fixture.id !== 'canary');
  expect(
    recorded.length,
    `no parity fixtures recorded for model ${expectedModel}; regenerate with scripts/record-compression-fixtures.mjs`,
  ).toBeGreaterThan(0);

  // Large (SwiftShader): canary + two representative fixtures only. Base:
  // the full set. Same similarity/rate assertions either way.
  const canaryFixtures = FIXTURES.filter((fixture) => fixture.model === expectedModel && fixture.id === 'canary');
  let tierFixtures = recorded;
  if (isLarge) {
    tierFixtures = recorded.filter((fixture) =>
      LARGE_REPRESENTATIVE_FIXTURES.has(fixture.id),
    );
    expect(
      tierFixtures.length,
      `large representative subset must resolve 2 fixtures, got: ${tierFixtures.map((f) => `${f.id}@${f.rate}`).join(', ')}`,
    ).toBe(2);
    expect(canaryFixtures, 'large tier must have a recorded canary fixture').toHaveLength(1);
    tierFixtures = [...canaryFixtures, ...tierFixtures];
  }

  const failures: string[] = [];
  for (const fixture of tierFixtures) {
    let result: CompressResult;
    try {
      result = await compressFixture(page, fixture);
    } catch (error) {
      failures.push(`${fixture.id}@${fixture.rate}: compress threw: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!result.ok || typeof result.text !== 'string') {
      failures.push(
        `${fixture.id}@${fixture.rate}: compress not ok (kind=${result.kind ?? '?'} error=${result.error ?? '?'} model=${result.model ?? '?'})`,
      );
      continue;
    }
    const similarity = tokenSimilarity(result.text, fixture.expected_text);
    if (similarity < 0.9) {
      failures.push(`${fixture.id}@${fixture.rate}: token similarity ${similarity.toFixed(3)} < 0.90`);
    }
    const actualRate = achievedRate(fixture.input, result.text);
    const sidecarRate = achievedRate(fixture.input, fixture.expected_text);
    if (Math.abs(actualRate - sidecarRate) > 0.03) {
      failures.push(
        `${fixture.id}@${fixture.rate}: achieved chars rate ${actualRate.toFixed(3)} differs from sidecar ${sidecarRate.toFixed(3)} by > 0.03`,
      );
    }
  }
  expect(failures, `parity failures for ${expectedModel}:\n${failures.join('\n')}`).toEqual([]);

  // Reload: the model must come from the Cache API, with no re-download.
  // The current client does not surface progress events (client.ts drops
  // them), so the operative assertion is zero model-host requests after
  // reload; the progress-events check below applies if a hook is exposed.
  hfRequests.length = 0;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await installHarness(page, {
    tier,
    model: tier ? sidecarModelForTier(tier) : '',
  });
  await waitForPhase(page, 'ready', readyTimeout);
  expect(hfRequests, `re-init after reload re-downloaded from the model host: ${hfRequests.join(', ')}`).toEqual([]);
  const progressAfterReload: unknown = await page.evaluate(() => {
    const w = globalThis as unknown as { __cpProgress?: unknown[]; __cpProgressHook?: boolean };
    return w.__cpProgressHook ? (w.__cpProgress ?? []) : 'no-progress-hook-exposed';
  });
  if (Array.isArray(progressAfterReload)) {
    expect(progressAfterReload, 're-init after reload emitted download progress events').toEqual([]);
  }
});

test('blocked model host yields unavailable state with an error', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const tier = envTier() || projectTier(testInfo);
  // Fresh context: an empty Cache API, so a cached model cannot mask the block.
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.route(/huggingface\.co/, (route) => route.abort());
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await installHarness(page, { tier, model: '' });
    const state = await waitForPhase(page, 'unavailable', UNAVAILABLE_TIMEOUT_MS);
    const harnessErrors: string[] = await page.evaluate(() => {
      const w = globalThis as unknown as { __cpErrors?: string[] };
      return w.__cpErrors ?? [];
    });
    expect(state.phase).toBe('unavailable');
    expect(
      typeof state.error === 'string' && state.error.length > 0 ? state.error : harnessErrors.join('; '),
      'unavailable state must carry an error',
    ).toBeTruthy();
  } finally {
    await context.close();
  }
});
