// Model ids, on-disk cache checks, and the load/compress state machine. The
// compression algorithm and the pinned ONNX models are the browser engine's
// (ui/nuxtui/src/compression); nothing here reimplements them.

import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CompressionOptions } from '../../ui/nuxtui/src/compression/algorithm';
import {
  BASE_TIER,
  LARGE_TIER,
  MODEL_MANIFEST,
} from '../../ui/nuxtui/src/compression/manifest';
import type { CompressionTierId } from '../../ui/nuxtui/src/compression/manifest';

export const DEFAULT_MODEL = 'microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank';
export const LARGE_MODEL = 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank';

const TIER_BY_NAME: Record<string, CompressionTierId> = {
  '': 'base',
  default: 'base',
  mbert: 'base',
  'mbert-base': 'base',
  base: 'base',
  large: 'large',
  [DEFAULT_MODEL.toLowerCase()]: 'base',
  [LARGE_MODEL.toLowerCase()]: 'large',
  [BASE_TIER.repo.toLowerCase()]: 'base',
  [LARGE_TIER.repo.toLowerCase()]: 'large',
};

/** The tier a requested model name means; undefined for a model we do not ship. */
export function tierFor(name: unknown): CompressionTierId | undefined {
  if (typeof (name ?? '') !== 'string') return undefined;
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return Object.hasOwn(TIER_BY_NAME, key) ? TIER_BY_NAME[key] : undefined;
}

export function modelId(tier: CompressionTierId): string {
  return tier === 'large' ? LARGE_MODEL : DEFAULT_MODEL;
}

/** A file changed this recently may still be downloading in another process. */
const SETTLED_MS = 60_000;

/**
 * Removes cached weights whose size differs from the manifest and cached JSON
 * that does not parse. A download cut off part-way would otherwise be reused
 * and fail to load for good.
 */
export async function dropPartialDownloads(cacheDir: string, tierId: CompressionTierId): Promise<void> {
  const tier = MODEL_MANIFEST[tierId];
  const entry = tier.files.int8;
  if (!entry) return;
  const wanted: [string, number][] = [[entry.file, entry.sizeBytes]];
  if (entry.externalDataFile && entry.externalDataSizeBytes) {
    wanted.push([entry.externalDataFile, entry.externalDataSizeBytes]);
  }
  const root = join(cacheDir, ...tier.repo.split('/'), tier.revision);
  const settled = (modified: number) => Date.now() - modified > SETTLED_MS;
  for (const [file, size] of wanted) {
    const path = join(root, ...file.split('/'));
    const found = await stat(path).catch(() => null);
    if (found && found.size !== size && settled(found.mtimeMs)) await rm(path, { force: true });
  }
  for (const name of await readdir(root).catch(() => [])) {
    if (!name.endsWith('.json')) continue;
    const path = join(root, name);
    try {
      JSON.parse(await readFile(path, 'utf8'));
    } catch (err) {
      const found = await stat(path).catch(() => null);
      if (err instanceof SyntaxError && found && settled(found.mtimeMs)) await rm(path, { force: true });
    }
  }
}

/** What runs the model; the real one lives on a worker thread. */
export interface Backend {
  /** Rejects when the runtime libraries cannot be loaded. */
  check(): Promise<void>;
  load(tier: CompressionTierId): Promise<void>;
  unload(tier: CompressionTierId): Promise<void>;
  compress(tier: CompressionTierId, text: string, options: CompressionOptions): Promise<string>;
}

export class NotReadyError extends Error {}

/** Which models may be held, and how many at once. */
export interface Residency {
  /** Unset or empty allows every shipped tier. */
  allowed?: readonly CompressionTierId[];
  /** Loaded models kept before the least recently used is unloaded; 0 is no limit. */
  maxResident?: number;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Loads models in the background: a load can download hundreds of MB, far
 * longer than a request may wait, so the first request for a model starts it
 * and answers not ready. A failed load is reported once, then tried again.
 */
export class Models {
  // Insertion order is use order: the first entry is the least recently used.
  private readonly loadedTiers = new Set<CompressionTierId>();
  private readonly loading = new Set<CompressionTierId>();
  private readonly failed = new Map<CompressionTierId, string>();
  private readonly backend: Backend;
  private readonly log: (line: string) => void;
  private settled = false;
  private runtimeError = '';
  private checking: Promise<void> | null = null;
  private readonly residency: Residency;

  constructor(backend: Backend, log: (line: string) => void = () => {}, residency: Residency = {}) {
    this.backend = backend;
    this.log = log;
    this.residency = residency;
  }

  allows(tier: CompressionTierId): boolean {
    const allowed = this.residency.allowed;
    return !allowed?.length || allowed.includes(tier);
  }

  private evict(): void {
    const max = this.residency.maxResident ?? 0;
    for (const tier of this.loadedTiers) {
      if (max < 1 || this.loadedTiers.size <= max) return;
      this.loadedTiers.delete(tier);
      // The backend runs calls in order, so work already queued on it finishes first.
      this.backend.unload(tier).then(
        () => this.log(`model ${modelId(tier)} unloaded`),
        (err: unknown) => this.log(`unloading ${modelId(tier)} failed: ${message(err)}`),
      );
    }
  }

  /** Imports the runtime once; the outcome holds for the life of the process. */
  warm(): Promise<void> {
    this.checking ??= this.backend.check().then(
      () => {
        this.settled = true;
      },
      (err: unknown) => {
        this.settled = true;
        this.runtimeError = message(err);
        this.log(`not ready: ${this.runtimeError}`);
      },
    );
    return this.checking;
  }

  get ready(): boolean {
    return this.settled && this.runtimeError === '';
  }

  get error(): string {
    return this.runtimeError;
  }

  loaded(): string[] {
    return [...this.loadedTiers].map(modelId).sort();
  }

  preload(tier: CompressionTierId): void {
    if (this.loadedTiers.has(tier) || this.loading.has(tier)) return;
    this.loading.add(tier);
    this.log(`loading ${modelId(tier)}`);
    this.backend.load(tier).then(
      () => {
        this.loading.delete(tier);
        this.loadedTiers.add(tier);
        this.log(`model ${modelId(tier)} loaded`);
        this.evict();
      },
      (err: unknown) => {
        this.loading.delete(tier);
        this.failed.set(tier, message(err));
        this.log(`loading ${modelId(tier)} failed: ${message(err)}`);
      },
    );
  }

  async compress(tier: CompressionTierId, text: string, options: CompressionOptions): Promise<string> {
    if (!this.loadedTiers.has(tier)) {
      const failure = this.failed.get(tier);
      if (failure !== undefined) {
        this.failed.delete(tier);
        throw new Error(`loading ${modelId(tier)} failed: ${failure}`);
      }
      this.preload(tier);
      throw new NotReadyError(`loading model ${modelId(tier)}`);
    }
    this.loadedTiers.delete(tier);
    this.loadedTiers.add(tier);
    return this.backend.compress(tier, text, options);
  }
}
