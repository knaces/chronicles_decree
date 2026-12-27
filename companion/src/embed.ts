// Embedding models for matching lore by meaning. Each is a small pinned ONNX
// model; the server picks one and asks for vectors of length 1.

export interface EmbedModel {
  repo: string;
  revision: string;
  /** Written before a text, for models trained to tell a question from a passage. */
  queryPrefix: string;
  passagePrefix: string;
}

export const EMBED_MODELS: Record<string, EmbedModel> = {
  'small-english': {
    repo: 'Xenova/all-MiniLM-L6-v2',
    revision: '751bff37182d3f1213fa05d7196b954e230abad9',
    queryPrefix: '',
    passagePrefix: '',
  },
  'small-multilingual': {
    repo: 'Xenova/multilingual-e5-small',
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
};

/** What runs the model; the real one lives on the worker thread. */
export interface EmbedBackend {
  loadEmbedding(name: string): Promise<void>;
  embed(name: string, texts: string[]): Promise<number[][]>;
}

/**
 * Loads a model in the background: a first load downloads it, longer than a
 * request may wait. A failed load is reported once, then tried again.
 */
export class Embedders {
  private readonly loaded = new Set<string>();
  private readonly loading = new Set<string>();
  private readonly failed = new Map<string, string>();
  private readonly backend: EmbedBackend;
  private readonly log: (line: string) => void;

  constructor(backend: EmbedBackend, log: (line: string) => void = () => {}) {
    this.backend = backend;
    this.log = log;
  }

  /** Vectors for texts, or null while the model is loading. */
  async embed(name: string, texts: string[], query: boolean): Promise<number[][] | null> {
    const model = EMBED_MODELS[name];
    if (!this.loaded.has(name)) {
      const failure = this.failed.get(name);
      if (failure !== undefined) {
        this.failed.delete(name);
        throw new Error(`loading ${model.repo} failed: ${failure}`);
      }
      if (!this.loading.has(name)) {
        this.loading.add(name);
        this.log(`loading ${model.repo} (downloaded once)`);
        this.backend.loadEmbedding(name).then(
          () => {
            this.loading.delete(name);
            this.loaded.add(name);
            this.log(`model ${model.repo} loaded`);
          },
          (err: unknown) => {
            this.loading.delete(name);
            const reason = err instanceof Error ? err.message : String(err);
            this.failed.set(name, reason);
            this.log(`loading ${model.repo} failed: ${reason}`);
          },
        );
      }
      return null;
    }
    const prefix = query ? model.queryPrefix : model.passagePrefix;
    return this.backend.embed(name, prefix ? texts.map((text) => prefix + text) : texts);
  }
}
