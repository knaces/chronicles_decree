import { defineStore } from 'pinia';
import { computed, ref, shallowReactive, watch } from 'vue';
import { sync } from '@/sync';
import { readDocument, DocumentError, type ScannedPages } from '@/documents/document-text';
import {
  documentArtifact,
  documentEntries,
  knownNames,
  mergeEntries,
  splitDocument,
  type DocumentEntry,
} from '@/shared/document-lore';
import { useGuidedStore } from './guided';
import {
  GUIDED_LOREBOOK_KIND,
  type GuidedHostBinding,
  type GuidedRequestPayload,
} from './guided-helpers';
import { useSettingsStore } from './settings';
import { useTokenCountsStore } from './tokenCounts';
import { ownKey } from '@/shared/ui-id';

// Documents as material for a guided lorebook. With one attached, the step's
// documents, read pages and pasted text are cut into parts, each part is one
// guided request in the app's queue, and what they give is joined into one
// lorebook draft; web search adds a last part of its own. The run is kept in
// this browser until that draft is added or discarded, so a stop or a reload
// loses no finished part. A window whose copy is older than the stored run
// takes the stored one over, or drops its copy when the run is gone.

export const DOCUMENT_KIND = 'document';
export const DEFAULT_PART_TOKENS = 6000;
export const PART_TOKEN_PICKS = [3000, 6000, 12000];
/** Rough tokens a scanned page is billed as, and gives as entries, for the estimate. */
const SCAN_PAGE_TOKENS = 1500;
const SCAN_PAGE_OUTPUT = 200;
/** A rough share of a document that comes back as entries, for the estimate. */
const OUTPUT_SHARE = 0.3;

export interface DocumentFile {
  name: string;
  text: string;
  tokens: number;
  pages?: number;
  emptyPages?: number;
  scans?: ScannedPages[];
}

export interface DocumentPart {
  /** What the text is from, as the model and the progress line name it. */
  title: string;
  text: string;
  /** Looks the subject up on the web; it has no text of its own. */
  search?: boolean;
  /** Scanned pages of a file, sent as PDF; it has no text. */
  scan?: { file: number; index: number };
  state: 'todo' | 'done' | 'failed';
  entries?: DocumentEntry[];
  error?: string;
  /** Its answer hit the output limit: retrying it cuts it in two. */
  truncated?: boolean;
}

export interface DocumentRun {
  host: GuidedHostBinding;
  name: string;
  files: DocumentFile[];
  partTokens: number;
  connectionId: string;
  /** Made when reading starts, from the files and the step's other sources. */
  parts: DocumentPart[];
  /** The brief as it was when reading started. */
  instruction: string;
  /** Why the run stopped before its end. */
  stopped?: string;
  /** The finished draft as last edited, once there is one. */
  draftJson?: string;
}

export interface DocumentEstimate {
  inputTokens: number;
  outputTokens: number;
  /** US dollars; null when the model's price is not known. */
  cost: number | null;
  included: boolean;
}

const READ_ELSEWHERE = 'Another window is reading this document.';

/** Shorter text, a scan and a search have nothing worth cutting. */
const canSplit = (part: DocumentPart): boolean => part.text.length > 400;

export function documentKey(host: GuidedHostBinding): string {
  return `${host.hostKind}:${host.hostId}`;
}

export const useDocumentLoreStore = defineStore('documentLore', () => {
  const guided = useGuidedStore();
  const settings = useSettingsStore();
  const tokenCounts = useTokenCountsStore();

  const runs = ref<Record<string, DocumentRun>>({});
  /** The run being worked through here, and where it is. */
  const active = ref<{ key: string; label: string; stopping: boolean } | null>(null);
  const reading = ref(false);
  const readError = ref<string | null>(null);
  /** The stored revision each copy here is from; none for a run not stored yet. */
  const revisions = new Map<string, string>();
  /** The draft card of each run that has one in this window. */
  const draftIds = shallowReactive(new Map<string, string>());

  const key = computed(() => (guided.boundHost ? documentKey(guided.boundHost) : ''));
  const run = computed<DocumentRun | null>(() => runs.value[key.value] ?? null);
  const running = computed(() => active.value !== null && active.value.key === key.value);

  /** Reads and writes go one after another, so each knows the revision before it. */
  let turn: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = turn.then(work);
    turn = result.catch(() => {});
    return result;
  }

  function forget(at: string): void {
    const next = { ...runs.value };
    delete next[at];
    runs.value = next;
    draftIds.delete(at);
  }

  /** Follow what another window did to the run; call it in turn. */
  async function takeStored(at: string): Promise<void> {
    const stored = await sync.getDocumentRun(at);
    const copy = runs.value[at];
    if (copy && stored?.revision === revisions.get(at)) return;
    const card = guided.drafts.find((request) => request.id === draftIds.get(at));
    forget(at);
    // A card with text of its own stays, as a draft without a run.
    if (card && card.draftJson === copy?.draftJson) guided.dismissRequest(card.id);
    revisions.delete(at);
    if (!stored) return;
    revisions.set(at, stored.revision);
    runs.value = { ...runs.value, [at]: stored.data as unknown as DocumentRun };
    showDraft(at);
  }

  /** False when `current` is no longer the run: removed, or changed by another window. */
  function save(at: string, current: DocumentRun): Promise<boolean> {
    return inTurn(async () => {
      if (runs.value[at] !== current) return false;
      // Plain JSON: a reactive object cannot be stored.
      const data = JSON.parse(JSON.stringify(current));
      const revision = await sync.putDocumentRun(at, data, revisions.get(at));
      if (revision !== null) {
        revisions.set(at, revision);
        return true;
      }
      if (runs.value[at] !== current) return false;
      // What was typed into the card here stays in it.
      draftIds.delete(at);
      await takeStored(at);
      const now = runs.value[at];
      if (now && !now.draftJson && active.value?.key === at) now.stopped = READ_ELSEWHERE;
      return false;
    });
  }

  function set(at: string, next: DocumentRun): void {
    runs.value = { ...runs.value, [at]: next };
    void save(at, runs.value[at]);
  }

  function remove(at: string): void {
    forget(at);
    void inTurn(async () => {
      if (await sync.deleteDocumentRun(at, revisions.get(at))) revisions.delete(at);
      else await takeStored(at);
    });
  }

  /** Bring back a run of this record from an earlier visit or another window. */
  async function load(): Promise<void> {
    const at = key.value;
    if (!at) return;
    await inTurn(() => takeStored(at));
    showDraft(at);
  }

  function showDraft(at: string): void {
    const current = runs.value[at];
    if (!current?.draftJson || draftIds.has(at)) return;
    const artifact = JSON.parse(current.draftJson) as Record<string, unknown>;
    draftIds.set(at, guided.addLocalDraft(current.host, artifact));
  }

  // Edits of the draft are kept with the run, and a draft that was added or
  // discarded takes its run with it.
  watch(
    () => guided.drafts,
    (drafts) => {
      for (const [at, id] of draftIds) {
        const draft = drafts.find((request) => request.id === id);
        const current = runs.value[at];
        if (!draft) remove(at);
        else if (current && !draft.draftError && draft.draftJson !== current.draftJson) {
          current.draftJson = draft.draftJson;
          void save(at, current);
        }
      }
    },
  );

  /** Characters one part may have, from the material's own characters per token. */
  function partLength(files: readonly DocumentFile[], partTokens: number): number {
    const tokens = files.reduce((sum, file) => sum + file.tokens, 0);
    const length = files.reduce((sum, file) => sum + file.text.length, 0);
    return tokens > 0 ? (length / tokens) * partTokens : partTokens * 4;
  }

  /** The provider's model list says the chosen model takes PDF files. */
  const listedPdf = ref(false);
  const connection = computed(() =>
    settings.chatConnections.find((entry) => entry.id === guided.activeConnectionId),
  );
  /** Whether scanned pages can go to the model as they are. */
  const takesPdf = computed(
    () =>
      connection.value?.takes_pdf === true ||
      // The list was read just now; the connection row may be from before that.
      (listedPdf.value && connection.value?.options.pdf_input !== 'off'),
  );
  /** OpenRouter charges for reading a PDF a model cannot read itself. */
  const chargesForReading = computed(
    () => settings.apis.find((api) => api.id === connection.value?.api_id)?.protocol === 'openrouter',
  );
  const scannedPages = computed(() =>
    (run.value?.files ?? []).reduce(
      (sum, file) => sum + (file.scans ?? []).reduce((pages, scan) => pages + scan.pages.length, 0),
      0,
    ),
  );

  function pageLabel(pages: readonly number[]): string {
    const first = pages[0];
    const last = pages[pages.length - 1];
    if (first === last) return `page ${first}`;
    return last - first === pages.length - 1 ? `pages ${first} to ${last}` : `pages ${first} and others`;
  }

  /** The parts the run would be read in, with what the step holds now. */
  function plan(current: DocumentRun): DocumentPart[] {
    const size = partLength(current.files, current.partTokens);
    const texts = [
      ...current.files.map((file) => ({ name: file.name, text: file.text })),
      ...guided.activeInput.sources
        .filter((source) => source.text.trim().length > 0)
        .map((source) => ({ name: source.title || source.url || 'Pasted text', text: source.text })),
    ];
    const parts: DocumentPart[] = texts.flatMap(({ name, text }) => {
      const pieces = splitDocument(text, size);
      return pieces.map((piece, index) => ({
        title: pieces.length > 1 ? `${name}, part ${index + 1}` : name,
        text: piece,
        state: 'todo' as const,
      }));
    });
    // Scans come after the text: a model that refuses them stops the run there,
    // with everything else read.
    if (takesPdf.value) {
      current.files.forEach((file, at) => {
        (file.scans ?? []).forEach((scan, index) => {
          parts.push({
            title: `${file.name}, ${pageLabel(scan.pages)}`,
            text: '',
            scan: { file: at, index },
            state: 'todo',
          });
        });
      });
    }
    if (guided.webSearchActive) {
      parts.push({ title: 'Web search', text: '', search: true, state: 'todo' });
    }
    return parts;
  }

  async function open(file: File): Promise<void> {
    const host = guided.boundHost;
    if (!host || reading.value) return;
    reading.value = true;
    readError.value = null;
    try {
      const read = await readDocument(file);
      const connectionId = guided.activeConnectionId;
      const { count } = await tokenCounts.count(read.text, connectionId || null);
      const at = documentKey(host);
      await inTurn(() => takeStored(at));
      const before = runs.value[at];
      if (before && before.parts.length > 0) {
        readError.value = 'Reading has started. Remove the documents and their draft to begin again.';
        return;
      }
      const added: DocumentFile = { name: file.name, text: read.text, tokens: count };
      if (read.pages !== undefined) {
        added.pages = read.pages;
        added.emptyPages = read.emptyPages ?? 0;
        if (read.scans?.length) added.scans = read.scans;
      }
      set(at, {
        host: { ...host },
        name: before?.name ?? file.name.replace(/\.[^.]+$/, ''),
        files: [...(before?.files ?? []), added],
        partTokens: before?.partTokens ?? DEFAULT_PART_TOKENS,
        connectionId,
        parts: [],
        instruction: '',
      });
    } catch (err) {
      readError.value =
        err instanceof DocumentError ? err.message : 'This document could not be read.';
    } finally {
      reading.value = false;
    }
  }

  const started = computed(() => (run.value?.parts.length ?? 0) > 0);
  /** The parts of the run: made already, or as they would be. */
  const parts = computed<DocumentPart[]>(() => {
    const current = run.value;
    if (!current) return [];
    return current.parts.length > 0 ? current.parts : plan(current);
  });

  /** Take one document out; only before reading started. */
  function removeFile(index: number): void {
    const current = run.value;
    if (!current || started.value) return;
    const files = current.files.filter((_, at) => at !== index);
    if (files.length === 0) remove(key.value);
    else set(key.value, { ...current, files });
  }

  /** Change the part size; only before reading started. */
  function setPartTokens(value: number): void {
    const current = run.value;
    if (!current || started.value || !(value >= 500)) return;
    set(key.value, { ...current, partTokens: Math.floor(value) });
  }

  function discard(): void {
    if (!key.value || running.value) return;
    const id = draftIds.get(key.value);
    draftIds.delete(key.value);
    if (id) guided.dismissRequest(id);
    remove(key.value);
  }

  // --- Estimate ----------------------------------------------------------------
  const price = ref<{ input: number; output: number; included: boolean } | null>(null);
  watch(
    () => guided.activeConnectionId,
    async (connectionId) => {
      price.value = null;
      listedPdf.value = false;
      const connection = settings.chatConnections.find((entry) => entry.id === connectionId);
      if (!connection) return;
      try {
        const { models } = await sync.providers.apis.models(connection.api_id, 'chat');
        const model = models.find((entry) => entry.id === connection.model);
        if (guided.activeConnectionId !== connectionId || !model) return;
        listedPdf.value = model.takes_pdf === true;
        const { input_cost_per_million: input, output_cost_per_million: output } = model;
        if (input !== undefined || output !== undefined || model.subscription_included) {
          price.value = {
            input: input ?? 0,
            output: output ?? 0,
            included: model.subscription_included === true,
          };
        }
      } catch {
        // No price: the estimate shows tokens only.
      }
    },
    { immediate: true },
  );

  const estimate = computed<DocumentEstimate | null>(() => {
    const current = run.value;
    if (!current) return null;
    const left = parts.value.filter((part) => part.state !== 'done');
    const length = current.files.reduce((sum, file) => sum + file.text.length, 0);
    const share = length > 0 ? current.files.reduce((sum, file) => sum + file.tokens, 0) / length : 0.25;
    const template = guided.catalogTemplate(DOCUMENT_KIND);
    const overhead = Math.ceil((template.length + 1200) / 4);
    const textTokens = left.reduce((sum, part) => sum + Math.ceil(part.text.length * share), 0);
    const scanPages = left.reduce(
      (sum, part) =>
        sum + (part.scan ? (current.files[part.scan.file]?.scans?.[part.scan.index]?.pages.length ?? 0) : 0),
      0,
    );
    const inputTokens = textTokens + scanPages * SCAN_PAGE_TOKENS + left.length * overhead;
    const outputTokens = Math.ceil(textTokens * OUTPUT_SHARE) + scanPages * SCAN_PAGE_OUTPUT;
    const known = price.value;
    return {
      inputTokens,
      outputTokens,
      cost: known
        ? (inputTokens * known.input + outputTokens * known.output) / 1_000_000
        : null,
      included: known?.included === true,
    };
  });

  // --- Running -----------------------------------------------------------------
  function entriesOf(current: DocumentRun): DocumentEntry[] {
    return current.parts.flatMap((part) => part.entries ?? []);
  }

  function payload(
    current: DocumentRun,
    brief: string,
    sources: GuidedRequestPayload['sources'],
    search = false,
  ): GuidedRequestPayload {
    const extra = current.instruction.trim();
    return {
      // Only the lorebook instructions may add what the sources do not say.
      kind: search ? GUIDED_LOREBOOK_KIND : DOCUMENT_KIND,
      brief: extra ? `${brief}\n\nWhat the user asks for: ${extra}` : brief,
      connection_id: current.connectionId,
      sources: sources ?? [],
      ...(search ? { web_search: true } : {}),
    };
  }

  /**
   * Only one window works on a run at a time; false when another one does.
   * Browsers have no locks over plain HTTP: there the window whose save is
   * refused stops.
   */
  async function alone(at: string, work: () => Promise<void>): Promise<boolean> {
    const locks = globalThis.navigator?.locks;
    if (!locks) {
      await work();
      return true;
    }
    return locks.request(ownKey(`chronicles-document:${at}`), { ifAvailable: true }, async (lock) => {
      if (lock) await work();
      return lock !== null;
    });
  }

  async function start(): Promise<void> {
    const at = key.value;
    if (!run.value || active.value) return;
    active.value = { key: at, label: '', stopping: false };
    try {
      const mine = await alone(at, async () => {
        // Another window may have read on since this one loaded the run.
        await inTurn(() => takeStored(at));
        const current = runs.value[at];
        if (!current) return;
        if (current.draftJson && current.parts.every((part) => part.state === 'done')) return showDraft(at);
        current.connectionId = guided.activeConnectionId || current.connectionId;
        if (current.parts.length === 0) {
          current.parts = plan(current);
          current.instruction = guided.activeInput.brief;
        }
        delete current.stopped;
        try {
          await work(at);
        } finally {
          await save(at, current);
        }
      });
      // Shown here only: the run is the other window's to write.
      const current = runs.value[at];
      if (!mine && current) current.stopped = READ_ELSEWHERE;
    } finally {
      active.value = null;
    }
  }

  async function work(at: string): Promise<void> {
    const current = runs.value[at];
    if (!current) return;
    const state = active.value;
    if (!state) return;
    for (let index = 0; index < current.parts.length; index += 1) {
      const part = current.parts[index];
      if (part.state === 'done') continue;
      if (state.stopping) break;
      if (part.truncated && canSplit(part)) {
        const halves = splitDocument(part.text, Math.ceil(part.text.length / 2) + 100).map(
          (text, half) => ({ title: `${part.title} (${half + 1})`, text, state: 'todo' as const }),
        );
        current.parts.splice(index, 1, ...halves);
        index -= 1;
        continue;
      }
      state.label = `Part ${index + 1} of ${current.parts.length}`;
      const names = knownNames(mergeEntries(entriesOf(current)));
      const scan = part.scan && current.files[part.scan.file]?.scans?.[part.scan.index];
      const sources = [
        ...(part.search || part.scan ? [] : [{ title: part.title, text: part.text }]),
        ...(names ? [{ title: 'Entries made from earlier parts', text: names }] : []),
      ];
      const brief = part.search
        ? `Search the web about "${current.name}" and the entries listed in the sources. Give entries for what they do not cover yet, and add to one by using exactly its title.`
        : scan
          ? `Make the entries for the attached PDF, scanned pages of "${part.title}", part ${index + 1} of ${current.parts.length} of the material for the lorebook "${current.name}".`
          : `Make the entries for part ${index + 1} of ${current.parts.length} of the material for the lorebook "${current.name}".`;
      const request = payload(current, brief, sources, part.search === true);
      if (scan) request.files = [{ name: `${part.title}.pdf`, data: scan.data }];
      const outcome = await guided.runHidden(current.host, request);
      if (outcome.state === 'done') {
        part.state = 'done';
        part.entries = documentEntries(outcome.artifact);
        delete part.error;
        delete part.truncated;
      } else if (outcome.state === 'cancelled') {
        state.stopping = true;
      } else {
        part.state = 'failed';
        part.error = outcome.truncated
          ? `The answer hit the output limit. ${canSplit(part) ? 'Retrying cuts this part in two.' : 'Raise the output limit of the connection, then retry.'}`
          : outcome.message || 'This part could not be read.';
        if (part.scan && !outcome.badResult) {
          part.error = `The scanned pages were not taken: ${part.error} "Use what is read" goes on without them.`;
        }
        if (outcome.truncated) part.truncated = true;
        // A provider that refuses or cannot be reached would refuse the rest too.
        if (!outcome.badResult) {
          current.stopped = part.error;
          return;
        }
      }
      if (!(await save(at, current))) return;
    }
    if (state.stopping) {
      current.stopped = 'Stopped. Finished parts are kept.';
    } else if (current.parts.every((part) => part.state === 'done')) {
      await finish(at, true);
    }
  }

  /** Join the finished parts into the draft; entries from several parts are shortened. */
  async function finish(at: string, shorten: boolean): Promise<void> {
    const current = runs.value[at];
    if (!current) return;
    const merged = mergeEntries(entriesOf(current));
    if (merged.length === 0) {
      current.stopped = 'Nothing in this material made an entry.';
      await save(at, current);
      return;
    }
    const long = shorten ? merged.filter((entry) => entry.pieces > 1) : [];
    const size = partLength(current.files, current.partTokens);
    while (long.length > 0 && !active.value?.stopping) {
      let batch = 0;
      let length = 0;
      while (batch < long.length && (batch === 0 || length + long[batch].description.length < size)) {
        length += long[batch].description.length;
        batch += 1;
      }
      const chosen = long.splice(0, batch);
      if (active.value) active.value.label = 'Shortening entries found in several parts';
      const text = chosen
        .map((entry) => `## ${entry.key}\nKeywords: ${entry.keywords.join(', ')}\n${entry.description}`)
        .join('\n\n');
      const brief =
        'The source holds entries that were put together from several parts of the material. Rewrite each as one short entry under exactly the same key, with its keywords. Drop repetition and add nothing.';
      const outcome = await guided.runHidden(
        current.host,
        payload(current, brief, [{ title: 'Entries to shorten', text }]),
      );
      // A failed rewrite keeps the joined text.
      if (outcome.state !== 'done') break;
      for (const short of documentEntries(outcome.artifact)) {
        const entry = chosen.find((item) => item.key.toLowerCase() === short.key.toLowerCase());
        if (entry) entry.description = short.description;
      }
    }
    delete current.stopped;
    current.draftJson = JSON.stringify(documentArtifact(current.name, merged), null, 2);
    if (await save(at, current)) showDraft(at);
  }

  /** Stop after what is written so far; the part in flight is cancelled. */
  async function stop(): Promise<void> {
    if (!active.value) return;
    active.value.stopping = true;
    await guided.cancelLive();
  }

  /** Make the draft from the parts that are done, leaving the rest out. */
  async function useDone(): Promise<void> {
    if (running.value || !run.value) return;
    await finish(key.value, false);
  }

  return {
    run,
    active,
    running,
    started,
    parts,
    takesPdf,
    chargesForReading,
    scannedPages,
    removeFile,
    reading,
    readError,
    estimate,
    load,
    open,
    setPartTokens,
    start,
    stop,
    useDone,
    discard,
  };
});
