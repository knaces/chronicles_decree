// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import type { GuidedRequest } from '@/stores/guided';

const mocks = vi.hoisted(() => ({ guided: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const state: any = reactive({
    open: true,
    boundHost: { hostKind: 'universe', hostId: 'u1' } as any,
    hostValue: { name: 'Ember', created_by: 'a', created_date: '2026-01-01', version: '1', tags: [], data: {} } as any,
    staleHost: false,
    catalogError: null as any,
    settingsError: null as any,
    connectionWarning: null as string | null,
    catalogLoading: false,
    catalogLoaded: true,
    connectionOptions: [{ label: 'Chatty (gpt-x)', value: 'chat-1' }],
    activeConnectionId: 'chat-1',
    settingsLoaded: true,
    settingsLoading: false,
    activeInput: {
      kind: 'universe',
      brief: '',
      connectionId: '',
      templateOverride: null,
      schemaOverride: null,
      greetingTargetScenario: '',
      greetingIndex: null,
      sources: [],
      webSearch: false,
      style: '',
    } as any,
    styles: [] as string[],
    setStyle: vi.fn(),
    researchStep: false,
    webSearchBlock: null as string | null,
    webSearchActive: false,
    pageLoading: false,
    pageError: null as any,
    setWebSearch: vi.fn(),
    readPage: vi.fn(async () => true),
    addSourceText: vi.fn(),
    updateSource: vi.fn(),
    removeSource: vi.fn(),
    isGreetingStep: false,
    rewriteOriginal: null as string | null,
    greetingScenarioOptions: ['Harbor'],
    templateText: 'Write it. {{BRIEF}}',
    schemaText: '{\n  "type": "object"\n}',
    activeTemplateError: null as string | null,
    activeSchemaError: null as string | null,
    hasLiveRequest: false,
    requests: [] as GuidedRequest[],
    get drafts() {
      return this.requests;
    },
    submitting: false,
    activeKind: 'universe',
    activeIndex: 0,
    stepList: [{ kind: 'universe', label: 'Universe' }],
    generateBlockReason: { code: 'brief', message: 'Enter a brief before generating.' } as any,
    finishBlockReason: {
      code: 'no_accepted',
      message: 'Accept at least one generated result before finishing.',
    } as any,
    previewResult: null as any,
    previewError: null as any,
    previewLoading: false,
    previewFitError: null as any,
    previewRequest: null as any,
    nextSteps: [] as any[],
    currentHostAccepted: [] as any[],
    pendingResults: [] as any[],
    unaddedDrafts: [] as any[],
    createsHost: false,
    entryKind: 'universe',
    hostState: null as any,
    acceptedArtifacts: [] as any[],
    init: vi.fn(async () => undefined),
    selectStep: vi.fn(),
    back: vi.fn(),
    continueTo: vi.fn(() => ({ ok: true })),
    retryCatalog: vi.fn(async () => undefined),
    retryConnections: vi.fn(async () => undefined),
    setConnectionId: vi.fn(),
    setBrief: vi.fn(),
    setGreetingTarget: vi.fn(),
    setTemplateOverride: vi.fn(),
    setSchemaOverride: vi.fn(),
    retryPreview: vi.fn(),
    generateCard: vi.fn(async () => ({ ok: true, requestId: 'req-new' })),
    acceptRequest: vi.fn(() => ({ ok: true })),
    leaveOut: vi.fn(),
    retryRequest: vi.fn(async () => ({ ok: true })),
    cancelRequest: vi.fn(async () => ({ ok: true })),
    cancelLive: vi.fn(async () => ({ ok: true })),
    close: vi.fn(() => {
      state.open = false;
    }),
    setRequestDraft: vi.fn(),
    dismissRequest: vi.fn(() => ({ ok: true })),
    finishGuided: vi.fn(() => ({ ok: true })),
  });
  mocks.guided = state;
  const reader = reactive({ run: null, parts: [], active: null, reading: false, readError: null, load: vi.fn() });
  return { useGuidedStore: () => state, useDocumentLoreStore: () => reader };
});

import GuidedDialog from '../GuidedDialog.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';

enableAutoUnmount(afterEach);

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

function makeRequest(overrides: Partial<GuidedRequest> = {}): GuidedRequest {
  const artifact = { name: 'New Ember', note: 'note', created_by: 'guided', version: '1', tags: ['a', 'b', 'c'], instructions: [], post_instructions: [] };
  const raw = JSON.stringify(artifact, null, 2);
  return {
    id: 'req-1',
    kind: 'universe',
    artifactKind: 'universe',
    stepIndex: 0,
    brief: 'a city',
    frozenBody: { kind: 'universe', brief: 'a city', connection_id: 'chat-1', context: '{"host":1}' },
    idempotencyKey: 'key-1',
    outboxSeq: 1,
    outboxMessageKey: 'key-1',
    actionId: 'act-1',
    jobId: 'job-1',
    host: { hostKind: 'universe', hostId: 'u1' },
    greetingTargetScenario: null,
    rewrites: null,
    state: 'done',
    phase: null,
    retryAttempt: null,
    retryAfter: null,
    retryAtMs: null,
    artifact,
    sources: [],
    rawJson: raw,
    draftJson: raw,
    draftError: null,
    accepted: false,
    responseId: 'resp-1',
    finishReason: 'stop',
    diagnostics: null,
    error: null,
    recovered: false,
    createdAt: 1,
    ...overrides,
  } as GuidedRequest;
}

const DIAGNOSTICS = {
  kind: 'universe',
  reason: 'truncated' as const,
  message: 'output truncated before JSON closed',
  raw_tail: '{"name":"New',
  finish_reason: 'length',
  response_id: 'resp-trunc',
  truncated: true,
  truncation_cause: 'output_cap',
  validation_errors: [{ path: 'name', message: 'is required' }],
};

function resetGuided(): void {
  const g = mocks.guided;
  g.open = true;
  g.boundHost = { hostKind: 'universe', hostId: 'u1' };
  g.hostValue = {
    name: 'Ember',
    created_by: 'a',
    created_date: '2026-01-01',
    version: '1',
    tags: [],
    data: {},
  };
  g.staleHost = false;
  g.catalogError = null;
  g.settingsError = null;
  g.connectionWarning = null;
  g.catalogLoading = false;
  g.catalogLoaded = true;
  g.connectionOptions = [{ label: 'Chatty (gpt-x)', value: 'chat-1' }];
  g.activeConnectionId = 'chat-1';
  g.settingsLoaded = true;
  g.settingsLoading = false;
  g.activeInput = {
    kind: 'universe',
    brief: '',
    connectionId: '',
    templateOverride: null,
    schemaOverride: null,
    greetingTargetScenario: '',
    greetingIndex: null,
    sources: [],
    webSearch: false,
    style: '',
  };
  g.styles = [];
  g.researchStep = false;
  g.webSearchBlock = null;
  g.webSearchActive = false;
  g.pageError = null;
  g.isGreetingStep = false;
  g.rewriteOriginal = null;
  g.greetingScenarioOptions = ['Harbor'];
  g.templateText = 'Write it. {{BRIEF}}';
  g.activeTemplateError = null;
  g.activeSchemaError = null;
  g.hasLiveRequest = false;
  g.requests = [];
  g.submitting = false;
  g.activeKind = 'universe';
  g.activeIndex = 0;
  g.stepList = [{ kind: 'universe', label: 'Universe' }];
  g.generateBlockReason = { code: 'brief', message: 'Enter a brief before generating.' };
  g.finishBlockReason = {
    code: 'no_accepted',
    message: 'Accept at least one generated result before finishing.',
  };
  g.previewResult = null;
  g.previewError = null;
  g.previewLoading = false;
  g.previewFitError = null;
  g.nextSteps = [];
  g.currentHostAccepted = [];
  g.pendingResults = [];
  g.unaddedDrafts = [];
  for (const method of [
    'init',
    'selectStep',
    'back',
    'continueTo',
    'retryCatalog',
    'retryConnections',
    'setConnectionId',
    'setBrief',
    'setGreetingTarget',
    'setTemplateOverride',
    'setSchemaOverride',
    'retryPreview',
    'generateCard',
    'acceptRequest',
    'retryRequest',
    'cancelRequest',
    'cancelLive',
    'close',
    'setRequestDraft',
    'dismissRequest',
    'finishGuided',
  ] as const) {
    g[method].mockClear();
  }
  g.generateCard.mockImplementation(async () => ({ ok: true, requestId: 'req-new' }));
  g.acceptRequest.mockImplementation(() => ({ ok: true }));
  g.retryRequest.mockImplementation(async () => ({ ok: true }));
  g.cancelRequest.mockImplementation(async () => ({ ok: true }));
  g.cancelLive.mockImplementation(async () => ({ ok: true }));
  g.dismissRequest.mockImplementation(() => ({ ok: true }));
  g.finishGuided.mockImplementation(() => ({ ok: true }));
  g.close.mockImplementation(() => {
    g.open = false;
  });
}

function mountDialog() {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(GuidedDialog, { context: { surfaceId: 'guided.dialog' } }),
    },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

function q<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

function qa<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.body.querySelectorAll<T>(selector));
}

function click(selector: string): void {
  const element = q<HTMLButtonElement>(selector);
  expect(element, `element ${selector}`).not.toBeNull();
  element!.click();
}

async function setNativeValue(
  selector: string,
  value: string,
): Promise<void> {
  const element = q<HTMLTextAreaElement | HTMLInputElement>(selector);
  expect(element, `field ${selector}`).not.toBeNull();
  element!.value = value;
  element!.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetGuided();
});

afterEach(() => {
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  }
});

describe('GuidedDialog web sources', () => {
  it('shows the section only on a step that takes sources', async () => {
    mountDialog();
    await flush();
    expect(q('[data-guided-sources]')).toBeNull();
    mocks.guided.researchStep = true;
    await flush();
    expect(q('[data-guided-sources]')).not.toBeNull();
  });

  it('offers a style of chat only where the step has one, with none chosen', async () => {
    mountDialog();
    await flush();
    expect(q('[data-guided-style]')).toBeNull();
    mocks.guided.styles = ['party', 'story'];
    await flush();
    const options = [...q('[data-guided-style]')!.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    options[2]!.click();
    await flush();
    expect(mocks.guided.setStyle).toHaveBeenCalledWith('party');
  });

  it('reads pages, lists sources as plain text, and explains a missing search', async () => {
    const g = mocks.guided;
    g.researchStep = true;
    g.webSearchBlock = 'This connection cannot search the web.';
    g.activeInput.sources = [
      { id: 's1', url: 'https://example.com/a', title: '<b>Guild</b>', text: '<img src=x onerror=alert(1)>', truncated: true },
      { id: 's2', url: '', title: '', text: '', truncated: false },
    ];
    mountDialog();
    await flush();
    expect(q('[data-guided-web-search-note]')!.textContent).toContain('cannot search the web');
    expect(q<HTMLButtonElement>('[data-guided-web-search]')!.matches(':disabled')).toBe(true);
    const rows = qa('[data-guided-source]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('<b>Guild</b>');
    expect(rows[0]!.textContent).toContain('Only the first part');
    // Pasted text is open for typing; a page that was read opens on demand.
    expect(rows[0]!.querySelector('textarea')).toBeNull();
    expect(rows[1]!.querySelector('textarea')).not.toBeNull();
    rows[0]!.querySelector<HTMLButtonElement>('[data-guided-source-toggle]')!.click();
    await flush();
    expect(rows[0]!.querySelector('textarea')!.value).toBe('<img src=x onerror=alert(1)>');
    expect(rows[0]!.querySelector('img')).toBeNull();

    await setNativeValue('input[data-guided-page-url], [data-guided-page-url] input', 'https://example.com/b');
    click('[data-guided-read-page]');
    await flush();
    expect(g.readPage).toHaveBeenCalledWith('https://example.com/b');
    click('[data-guided-add-text]');
    expect(g.addSourceText).toHaveBeenCalledTimes(1);
    click('[data-guided-source-remove]');
    expect(g.removeSource).toHaveBeenCalledWith('s1');
  });

  it('links the pages behind a result and says when a search named none', async () => {
    const picked = { url: 'https://example.com/a', title: 'Guild' };
    const frozenBody = { kind: 'lorebook', brief: 'x', web_search: true, sources: [{ ...picked, text: 'facts' }] };
    mocks.guided.requests = [makeRequest({ kind: 'lorebook', artifactKind: 'lorebook', frozenBody, sources: [picked] })];
    mountDialog();
    await flush();
    const link = q<HTMLAnchorElement>('[data-guided-card-sources] a')!;
    expect([link.href, link.target, link.rel, link.textContent]).toEqual([picked.url, '_blank', 'noopener noreferrer', 'Guild']);
    expect(q('[data-guided-card-no-sources]')).not.toBeNull();
    mocks.guided.requests = [
      makeRequest({ kind: 'lorebook', artifactKind: 'lorebook', frozenBody, sources: [picked, { url: 'https://example.org/', title: 'Docks' }] }),
    ];
    await flush();
    expect(qa('[data-guided-card-sources] a')).toHaveLength(2);
    expect(q('[data-guided-card-no-sources]')).toBeNull();
  });
});

describe('GuidedDialog layout and disabled reasons', () => {
  it('renders its own fullscreen dialog with inputs pane, requests pane, and explicit reasons', async () => {
    mountDialog();
    await flush();

    const dialog = q('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.className).toContain('inset-0');
    expect(q('[role="dialog"] [data-slot="title"]')?.textContent).toContain('Guided add: universe');
    expect(q('[data-guided-dialog]')).not.toBeNull();
    expect(q('[data-guided-inputs-pane]')).not.toBeNull();
    const requestsPane = q('[data-guided-requests-pane]');
    expect(requestsPane).not.toBeNull();
    expect(requestsPane?.className).not.toContain('hidden');
    expect(requestsPane?.className).toContain('flex');
    expect(q('[data-guided-dialog]')?.className).toContain('flex-col');
    expect(q('[data-guided-dialog]')?.className).toContain('min-[760px]:flex-row');
    expect(q('[data-guided-requests-empty]')?.textContent).toContain('Nothing written yet');
    expect(q('[data-guided-host-label]')?.textContent).toContain('For the universe Ember');

    expect(q('[data-guided-connection-select]')).not.toBeNull();
    expect(q('[data-guided-brief]')).not.toBeNull();
    expect(q('[data-guided-template-override]')).not.toBeNull();
    expect(q('[data-guided-schema-override]')).not.toBeNull();
    expect(q('[data-guided-preview-idle]')?.textContent).toContain('Describe it above');

    mocks.guided.activeConnectionId = '';
    await flush();
    expect(q('[data-guided-preview-idle]')?.textContent).toContain('Choose a connection');
    mocks.guided.activeConnectionId = 'chat-1';
    await flush();

    const generate = q<HTMLButtonElement>('[data-guided-generate]');
    const generateReason = q('[data-guided-generate-reason]');
    expect(generate).not.toBeNull();
    expect(generate?.classList.contains('touch-target')).toBe(true);
    expect(generate?.disabled).toBe(true);
    expect(generateReason?.textContent).toContain('Enter a brief before generating.');
    expect(generate?.getAttribute('aria-describedby')).toBe(generateReason?.id);

    // A single step: nothing to go to.
    expect(q('[data-guided-next]')).toBeNull();

    const finish = q<HTMLButtonElement>('[data-guided-finish]');
    const finishReason = q('[data-guided-finish-reason]');
    expect(finish?.classList.contains('touch-target')).toBe(true);
    expect(finish?.disabled).toBe(true);
    expect(finishReason?.textContent).toContain('Accept at least one generated result');
    expect(finish?.getAttribute('aria-describedby')).toBe(finishReason?.id);

    expect(q('[data-guided-cancel-session]')?.classList.contains('touch-target')).toBe(true);
    expect(q('[data-guided-footer]')).not.toBeNull();
    expect(q('[data-guided-action-error]')).toBeNull();
  });

  it('shows connection warnings, settings/catalog errors with retry, and stale-host warning', async () => {
    mocks.guided.connectionWarning =
      'No valid Guided default connection is set. Select a chat connection to continue.';
    mocks.guided.staleHost = true;
    mountDialog();
    await flush();

    expect(q('[data-guided-connection-warning]')?.textContent).toContain(
      'No valid Guided default connection',
    );
    expect(q('[data-guided-stale-host]')?.textContent).toContain('The record changed');

    mocks.guided.catalogError = { message: 'catalog down', code: 'internal' };
    mocks.guided.settingsError = { message: 'connections down', code: 'internal' };
    await flush();
    expect(q('[data-guided-catalog-error]')?.textContent).toContain('catalog down');
    expect(q('[data-guided-catalog-error]')?.textContent).toContain('catalog down - Code: internal');
    expect(q('[data-guided-settings-error]')?.textContent).toContain('connections down');
    expect(q('[data-guided-settings-error]')?.textContent).toContain(
      'connections down - Code: internal',
    );

    click('[data-guided-catalog-retry]');
    click('[data-guided-settings-retry]');
    await flush();
    expect(mocks.guided.retryCatalog).toHaveBeenCalledTimes(1);
    expect(mocks.guided.retryConnections).toHaveBeenCalledTimes(1);

    // With settingsError present the connection warning/select remains hidden by the error alert.
    mocks.guided.settingsError = null;
    mocks.guided.catalogError = null;
    await flush();
    expect(q('[data-guided-connection-warning]')?.textContent).toContain(
      'No valid Guided default connection',
    );
  });

  it('omits absent error meta segments and renders preview meta canonically', async () => {
    mocks.guided.catalogError = { message: 'catalog message only' };
    mountDialog();
    await flush();
    const catalog = q('[data-guided-catalog-error]');
    expect(catalog?.textContent).toContain('catalog message only');
    expect(catalog?.textContent).not.toContain('Code:');

    mocks.guided.catalogError = null;
    mocks.guided.previewResult = null;
    mocks.guided.previewError = { message: 'preview message only', code: 'internal' };
    await flush();
    const preview = q('[data-guided-preview-error]');
    expect(preview?.textContent).toContain('preview message only');
    expect(preview?.textContent).toContain('Code: internal');
    expect(preview?.textContent).not.toContain('Request ID:');
  });

  it('shows the catalog loading status before the catalog loads', async () => {
    mocks.guided.catalogLoaded = false;
    mocks.guided.catalogLoading = true;
    mocks.guided.generateBlockReason = { code: 'kind', message: 'Loading guided catalog...' };
    mountDialog();
    await flush();
    expect(q('[data-guided-catalog-loading]')?.textContent).toContain('Loading');
    expect(q('[data-guided-generate-reason]')?.textContent).toContain('Loading guided catalog');
  });
});

describe('GuidedDialog preview readout and inputs', () => {
  it('renders preview loading, success readout, blocks, and fit failures with retry', async () => {
    mocks.guided.previewLoading = true;
    mountDialog();
    await flush();
    expect(q('[data-guided-preview-loading]')?.textContent).toContain('Checking prompt fit');

    mocks.guided.previewLoading = false;
    mocks.guided.previewResult = {
      kind: 'universe',
      prompt: 'prompt',
      prompt_tokens: 28,
      context_size: 4096,
      output_cap: 512,
      fits: true,
      blocks: [
        { name: 'system', role: 'system', text: 'You generate JSON.', tokens: 20 },
        { name: 'user', role: 'user', text: 'Brief: a city', tokens: 8 },
      ],
      template_source: 'shipped',
      schema_source: 'profile',
      connection_id: 'chat-1',
    };
    await flush();
    expect(q('[data-guided-preview-fits]')?.textContent).toContain('Prompt fits');
    expect(q('[data-guided-preview-tokens]')?.textContent).toContain('28');
    expect(q('[data-guided-preview-context-size]')?.textContent).toContain('4096');
    expect(q('[data-guided-preview-output-cap]')?.textContent).toContain('512');
    expect(q('[data-guided-preview-connection]')?.textContent).toContain('Chatty');
    expect(qa('[data-guided-preview-block]')).toHaveLength(2);
    expect(qa('[data-guided-preview-block]')[0]?.textContent).toContain('Instructions and what is already there');
    expect(qa('[data-guided-preview-block]')[0]?.textContent).toContain('20 tokens');

    click('[data-guided-preview-block-toggle]');
    await flush();
    expect(q('[data-guided-preview-block-text]')?.textContent).toContain('You generate JSON.');

    mocks.guided.previewResult = null;
    mocks.guided.previewError = {
      message:
        'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
      code: 'validation',
      status: 400,
      requestId: 'req-fit',
    };
    mocks.guided.previewFitError = {
      message:
        'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
      prompt_tokens: 90,
      output_cap: 16,
      context_size: 40,
    };
    await flush();
    expect(q('[data-guided-preview-error]')?.textContent).toContain('guided prompt does not fit');
    expect(q('[data-guided-preview-error]')?.textContent).toContain('Code: validation');
    expect(q('[data-guided-preview-error]')?.textContent).toContain(
      'Request ID: req-fit',
    );
    expect(q('[data-guided-preview-error]')?.textContent).toContain(
      'Code: validation - Request ID: req-fit',
    );
    expect(q('[data-guided-fit-details]')?.textContent).toContain('90 tokens');
    expect(q('[data-guided-fit-details]')?.textContent).toContain('40');
    click('[data-guided-preview-retry]');
    await flush();
    expect(mocks.guided.retryPreview).toHaveBeenCalledTimes(1);
  });

  it('says there is no reply limit instead of 0', async () => {
    mocks.guided.previewResult = {
      kind: 'universe', prompt: '', prompt_tokens: 10, context_size: 20, output_cap: 0, fits: true,
      blocks: [], template_source: 'shipped', schema_source: 'shipped', connection_id: 'chat-1',
    };
    mountDialog();
    await flush();
    expect(q('[data-guided-preview-output-cap]')?.textContent?.trim()).toBe('no limit set');
  });

  it('fills in the instructions and result format, with a Reset only once edited', async () => {
    mountDialog();
    await flush();
    const template = q('[data-guided-template-override]') as HTMLTextAreaElement;
    const schema = q('[data-guided-schema-override]') as HTMLTextAreaElement;
    expect(template.value).toBe('Write it. {{BRIEF}}');
    expect(schema.value).toContain('"type": "object"');
    expect(q('[data-guided-template-reset]')).toBeNull();
    expect(q('[data-guided-schema-reset]')).toBeNull();

    mocks.guided.activeInput = { ...mocks.guided.activeInput, templateOverride: 'Mine {{BRIEF}}' };
    await flush();
    expect(q('[data-guided-schema-reset]')).toBeNull();
    click('[data-guided-template-reset]');
    expect(mocks.guided.setTemplateOverride).toHaveBeenLastCalledWith(null);
  });

  it('renders a 200 fits:false preview reason', async () => {
    mocks.guided.previewResult = {
      kind: 'universe',
      prompt: '',
      prompt_tokens: 10,
      context_size: 20,
      output_cap: 20,
      fits: false,
      reason: 'prompt too large',
      blocks: [],
      template_source: 'shipped',
      schema_source: 'shipped',
      connection_id: 'chat-1',
    };
    mountDialog();
    await flush();
    expect(q('[data-guided-preview-fits]')?.textContent).toContain('Does not fit');
    expect(q('[data-guided-preview-reason]')?.textContent).toContain('prompt too large');
  });

  it('wires connection, brief, override, greeting target/mode, and schema error controls', async () => {
    mountDialog();
    await flush();

    // Textareas fall through data attributes to native textarea elements.
    await setNativeValue('[data-guided-brief]', 'a city of ash');
    expect(mocks.guided.setBrief).toHaveBeenCalledWith('a city of ash');
    await setNativeValue('[data-guided-template-override]', '{{SCHEMA}} {{BRIEF}}');
    expect(mocks.guided.setTemplateOverride).toHaveBeenCalledWith('{{SCHEMA}} {{BRIEF}}');
    await setNativeValue('[data-guided-schema-override]', '{"type":"object"}');
    expect(mocks.guided.setSchemaOverride).toHaveBeenCalledWith('{"type":"object"}');

    const selects = qa('[data-guided-connection-select]');
    expect(selects.length).toBe(1);
    const wrapper = mountDialog();
    await flush();
    const selectComponents = wrapper.findAllComponents(USelectMenu) as any[];
    expect(selectComponents.length).toBeGreaterThan(0);
    await selectComponents[0].vm.$emit('update:modelValue', 'chat-2');
    expect(mocks.guided.setConnectionId).toHaveBeenCalledWith('chat-2');

    mocks.guided.activeSchemaError = 'Schema override must be valid JSON: Unexpected token';
    await flush();
    const schemaError = q('[data-guided-schema-error]');
    expect(schemaError?.textContent).toContain('must be valid JSON');
    expect(q('[data-guided-schema-override]')).not.toBeNull();

    mocks.guided.isGreetingStep = true;
    mocks.guided.activeKind = 'greeting';
    mocks.guided.greetingScenarioOptions = ['Harbor', 'Depths'];
    mocks.guided.activeInput = {
      ...mocks.guided.activeInput,
      greetingTargetScenario: 'Harbor',
    };
    await flush();
    expect(q('[data-guided-greeting-fields]')).not.toBeNull();
    expect(mocks.guided.activeKind).toBe('greeting');
    expect(q('[data-guided-greeting-target]')).not.toBeNull();

    mocks.guided.greetingScenarioOptions = [];
    await flush();
    expect(q('[data-guided-greeting-target-empty]')?.textContent).toContain(
      'Add a scenario first',
    );
  });

  it('calls generateCard and surfaces a start failure inline; step navigation buttons wire to the store', async () => {
    mocks.guided.generateBlockReason = null;
    mocks.guided.generateCard.mockResolvedValueOnce({ ok: false, reason: 'start failed' });
    mocks.guided.activeIndex = 1;
    mocks.guided.stepList = [
      { kind: 'universe', label: 'Universe' },
      { kind: 'scenario', label: 'Scenario' },
      { kind: 'greeting', label: 'Greeting' },
    ];
    mocks.guided.nextSteps = [{ kind: 'greeting', label: 'Greeting' }];
    mocks.guided.activeKind = 'scenario';
    mountDialog();
    await flush();

    click('[data-guided-generate]');
    await flush();
    expect(mocks.guided.generateCard).toHaveBeenCalledTimes(1);
    expect(q('[data-guided-action-error]')?.textContent).toContain('start failed');

    // The level below needs a draft to build on.
    const further = q<HTMLButtonElement>('[data-guided-continue="greeting"]')!;
    expect(further.textContent).toContain('Continue to a greeting');
    expect(further.disabled).toBe(true);
    mocks.guided.currentHostAccepted = [{}];
    await flush();
    click('[data-guided-continue="greeting"]');
    expect(mocks.guided.continueTo).toHaveBeenCalledWith('greeting');
    click('[data-guided-back]');
    expect(mocks.guided.back).toHaveBeenCalledTimes(1);

    const stepItems = qa('[data-slot="item"]');
    expect(stepItems).toHaveLength(3);
    expect(stepItems[0]?.textContent).toContain('Universe');
    expect(stepItems[1]?.textContent).toContain('Scenario');
    const universe = stepItems[0]?.querySelector<HTMLButtonElement>('button');
    const scenario = stepItems[1]?.querySelector<HTMLButtonElement>('button');
    expect(universe).not.toBeNull();
    expect(scenario?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(stepItems[1]?.getAttribute('aria-current')).toBe('true');
    universe!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(mocks.guided.selectStep).toHaveBeenCalledWith('universe');
  });
});

describe('GuidedDialog request cards', () => {
  it('keeps the requests pane visible with stacked panes and reachable card actions below 760px', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-narrow', state: 'done' })];
    mountDialog();
    await flush();
    const pane = q('[data-guided-requests-pane]');
    expect(pane).not.toBeNull();
    expect(pane?.className).not.toContain('hidden');
    expect(q('[data-guided-dialog]')?.className).toContain('flex-col');
    const accept = pane?.querySelector<HTMLButtonElement>('[data-guided-card-accept]');
    expect(accept).not.toBeNull();
    expect(accept?.disabled).toBe(false);
    const finish = q<HTMLButtonElement>('[data-guided-finish]');
    expect(finish).not.toBeNull();
    expect(q('[data-guided-footer]')).not.toBeNull();
  });

  it('renders done card actions: edit draft, accept, dismiss, frozen/raw collapsibles', async () => {
    mocks.guided.requests = [
      makeRequest({ id: 'req-done', accepted: false, jobId: 'job-1' }),
    ];
    mountDialog();
    await flush();

    const card = q('[data-guided-request="req-done"]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('data-guided-request-state')).toBe('done');
    expect(q('[data-guided-card-kind]')?.textContent).toContain('Universe');
    expect(q('[data-guided-card-state]')?.textContent).toContain('Completed');
    // The bound host is named in the dialog header, not repeated as an id.
    expect(q('[data-guided-card-host]')?.textContent?.trim()).toBe('');
    expect(q('[data-guided-card-body]')).toBeNull();
    expect(q('[data-guided-card-finish-reason]')?.textContent).toContain('How it ended: stop');

    card!.querySelector<HTMLButtonElement>('[data-guided-card-frozen-toggle]')!.click();
    await flush();
    expect(q('[data-guided-card-frozen-body]')?.textContent).toContain('"brief": "a city"');
    card!.querySelector<HTMLButtonElement>('[data-guided-card-raw-toggle]')!.click();
    await flush();
    expect(q('[data-guided-card-raw-json]')?.textContent).toContain('"name": "New Ember"');

    const draft = q<HTMLTextAreaElement>('[data-guided-card-draft]');
    expect(draft).not.toBeNull();
    expect(draft?.disabled).toBe(false);
    draft!.value = '{"name":"Edited"}';
    draft!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(mocks.guided.setRequestDraft).toHaveBeenCalledWith('req-done', '{"name":"Edited"}');

    click('[data-guided-card-accept]');
    await flush();
    expect(mocks.guided.acceptRequest).toHaveBeenCalledWith('req-done');

    click('[data-guided-card-dismiss]');
    await flush();
    expect(mocks.guided.dismissRequest).toHaveBeenCalledWith('req-done');
  });

  it('disables Accept with an inline JSON error and reflects accepted badges', async () => {
    mocks.guided.requests = [
      makeRequest({
        id: 'req-invalid',
        draftJson: '{"name":',
        draftError: 'Invalid JSON: Unexpected end of input',
        accepted: false,
      }),
    ];
    mountDialog();
    await flush();
    expect(q('[data-guided-card-json-error]')?.textContent).toContain('Invalid JSON');
    const accept = q<HTMLButtonElement>('[data-guided-card-accept]');
    const reason = q('[data-guided-card-accept-reason]');
    expect(accept?.disabled).toBe(true);
    expect(reason?.textContent).toContain('Invalid JSON');
    expect(accept?.getAttribute('aria-describedby')).toBe(reason?.id);

    mocks.guided.requests = [makeRequest({ id: 'req-accepted', accepted: true })];
    await flush();
    expect(q('[data-guided-card-accepted]')?.textContent).toContain('Kept');
  });

  it('renders a live card with phase/attempt/countdown, disables accept/dismiss, and wires Cancel', async () => {
    const retryAtMs = Date.now() + 5000;
    mocks.guided.hasLiveRequest = true;
    mocks.guided.requests = [
      makeRequest({
        id: 'req-live',
        state: 'running',
        phase: 'streaming',
        retryAttempt: 3,
        retryAfter: 5,
        retryAtMs,
        artifact: null,
        artifactKind: null,
        rawJson: null,
        draftJson: '',
        responseId: null,
        finishReason: null,
      }),
    ];
    mountDialog();
    await flush();
    expect(q('[data-guided-card-state]')?.textContent).toContain('Running');
    expect(q('[data-guided-card-progress]')?.textContent).toContain('Phase: streaming');
    expect(q('[data-guided-card-attempt]')?.textContent).toContain('Attempt 3');
    expect(q('[data-guided-card-retry-countdown]')?.textContent).toMatch(/Retry in \d+s/);
    expect(q<HTMLButtonElement>('[data-guided-card-accept]')?.disabled).toBe(true);
    expect(q('[data-guided-card-accept-reason]')?.textContent).toContain(
      'Only a finished draft can be kept.',
    );
    expect(q<HTMLButtonElement>('[data-guided-card-dismiss]')?.disabled).toBe(true);
    expect(q('[data-guided-card-dismiss-reason]')?.textContent).toContain(
      'Stop the draft',
    );
    expect(q('[data-guided-card-retry]')).toBeNull();
    const cancel = q<HTMLButtonElement>('[data-guided-card-cancel]');
    expect(cancel).not.toBeNull();
    cancel!.click();
    await flush();
    expect(mocks.guided.cancelRequest).toHaveBeenCalledWith('req-live');
  });

  it('renders guided_invalid diagnostics inline with copy, validation errors, hint, and the single card Retry', async () => {
    const writeText = stubClipboard();
    mocks.guided.requests = [
      makeRequest({
        id: 'req-diag',
        state: 'error',
        artifact: null,
        artifactKind: null,
        rawJson: null,
        draftJson: '',
        responseId: 'resp-trunc',
        finishReason: 'length',
        diagnostics: DIAGNOSTICS,
        error: { message: 'guided output is invalid', code: 'guided_invalid', requestId: 'http-1' },
      }),
    ];
    mocks.guided.stepList = [];
    mocks.guided.activeKind = '';
    mountDialog();
    await flush();

    expect(q('[data-guided-card-state]')?.textContent).toContain('Failed');
    expect(qa('[data-guided-diagnostics]')).toHaveLength(1);
    expect(q('[data-guided-diagnostics-retry]')).toBeNull();
    expect(qa('[data-guided-card-retry]')).toHaveLength(1);
    const diagnostics = q('[data-guided-diagnostics]')!;
    expect(diagnostics.textContent).toContain('Output truncated');
    expect(diagnostics.textContent).toContain('output truncated before JSON closed');
    expect(q('[data-guided-diagnostics-finish-reason]')?.textContent).toContain('length');
    expect(q('[data-guided-diagnostics-truncation]')?.textContent).toContain('Output cap reached');
    expect(q('[data-guided-diagnostics-response-id]')?.textContent).toContain('resp-trunc');
    expect(q('[data-guided-diagnostics-validation-error]')?.textContent).toContain('name');
    expect(q('[data-guided-diagnostics-validation-error]')?.textContent).toContain('is required');
    expect(q('[data-guided-diagnostics-raw-tail]')?.textContent).toContain('{"name":"New');
    expect(q('[data-guided-diagnostics-shorten-hint]')?.textContent).toContain('output cap');
    expect(q('[data-guided-card-error]')).toBeNull();

    click('[data-guided-diagnostics-copy-tail]');
    await flush();
    expect(writeText).toHaveBeenCalledWith('{"name":"New');
    expect(q('[data-guided-diagnostics-copy-feedback]')?.textContent).toContain('Raw tail copied');
    click('[data-guided-diagnostics-copy-response]');
    await flush();
    expect(writeText).toHaveBeenCalledWith('resp-trunc');

    const retry = q<HTMLButtonElement>('[data-guided-card-retry]');
    expect(retry).not.toBeNull();
    expect(retry?.disabled).toBe(false);
    retry!.click();
    await flush();
    expect(mocks.guided.retryRequest).toHaveBeenCalledWith('req-diag');
  });

  it('renders upstream errors with code + request id + copy + Retry and disables Retry when body unavailable', async () => {
    const writeText = stubClipboard();
    mocks.guided.requests = [
      makeRequest({
        id: 'req-upstream',
        state: 'error',
        artifact: null,
        artifactKind: null,
        rawJson: null,
        draftJson: '',
        diagnostics: null,
        error: { message: 'provider failed', code: 'upstream', requestId: 'req-up-1' },
      }),
    ];
    mocks.guided.stepList = [];
    mocks.guided.activeKind = '';
    mountDialog();
    await flush();
    expect(q('[data-guided-card-error]')?.textContent).toContain('provider failed');
    expect(q('[data-guided-card-error-code]')?.textContent).toContain('Code: upstream');
    expect(q('[data-guided-card-error-request-id]')?.textContent).toContain(
      'Request ID: req-up-1',
    );
    click('[data-guided-card-copy-request-id]');
    await flush();
    expect(writeText).toHaveBeenCalledWith('req-up-1');
    expect(q<HTMLButtonElement>('[data-guided-card-accept]')?.disabled).toBe(true);
    const retry = q<HTMLButtonElement>('[data-guided-card-retry]');
    expect(retry?.disabled).toBe(false);
    retry!.click();
    await flush();
    expect(mocks.guided.retryRequest).toHaveBeenCalledWith('req-upstream');
    click('[data-guided-card-dismiss]');
    await flush();
    expect(mocks.guided.dismissRequest).toHaveBeenCalledWith('req-upstream');

    // Recovered error without a frozen body: Retry disabled with visible reason.
    mocks.guided.requests = [
      makeRequest({
        id: 'req-recovered',
        state: 'error',
        frozenBody: null,
        artifact: null,
        artifactKind: null,
        rawJson: null,
        draftJson: '',
        diagnostics: DIAGNOSTICS,
        error: { message: 'guided output is invalid', code: 'guided_invalid' },
        recovered: true,
      }),
    ];
    await flush();
    const recoverRetry = q<HTMLButtonElement>('[data-guided-card-retry]');
    expect(recoverRetry?.disabled).toBe(true);
    expect(q('[data-guided-card-retry-reason]')?.textContent).toContain(
      'no longer known',
    );
    expect(q('[data-guided-card-recovered]')?.textContent).toContain('Recovered');
  });

  it('renders unbound recovered cards as read-only with visible reasons', async () => {
    mocks.guided.boundHost = null;
    mocks.guided.hostValue = null;
    mocks.guided.requests = [
      makeRequest({
        id: 'req-unbound',
        host: null,
        recovered: true,
        frozenBody: null,
      }),
    ];
    mountDialog();
    await flush();
    expect(q('[data-guided-host-label]')?.textContent).toContain('is not open');
    expect(q('[data-guided-card-host]')?.textContent).toContain('No host');
    expect(q<HTMLButtonElement>('[data-guided-card-accept]')?.disabled).toBe(true);
    expect(q('[data-guided-card-accept-reason]')?.textContent).toContain('only be read');
  });
});

describe('GuidedDialog footer lifecycle and confirms', () => {
  it('confirms Cancel when requests exist, cancels the live card, then closes', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-live', state: 'queued' })];
    mocks.guided.hasLiveRequest = true;
    mountDialog();
    await flush();
    click('[data-guided-cancel-session]');
    await flush();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(document.body.textContent).toContain('Close guided add?');
    expect(document.body.textContent).toContain('The draft being written stops');
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.cancelLive).toHaveBeenCalledTimes(1);
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
  });

  it('closes directly without confirm when no session requests exist', async () => {
    mocks.guided.requests = [];
    mountDialog();
    await flush();
    click('[data-guided-cancel-session]');
    await flush();
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('confirms Cancel for terminal-only requests without cancelling any live card', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-done', state: 'done' })];
    mocks.guided.hasLiveRequest = false;
    mountDialog();
    await flush();
    click('[data-guided-cancel-session]');
    await flush();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.cancelLive).not.toHaveBeenCalled();
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
  });

  it('keeps the confirm open with an inline error when cancelling the live card fails', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-live', state: 'running' })];
    mocks.guided.hasLiveRequest = true;
    mocks.guided.cancelLive.mockResolvedValueOnce({
      ok: false,
      error: { message: 'cancel failed', code: 'upstream' },
    });
    mountDialog();
    await flush();
    click('[data-guided-cancel-session]');
    await flush();
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.close).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('cancel failed');
    click('[data-confirm-dialog-cancel]');
    await flush();
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
    expect(mocks.guided.close).not.toHaveBeenCalled();
  });

  it('header close with requests opens cancel-session confirm, cancels the live card, then closes', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-live', state: 'queued' })];
    mocks.guided.hasLiveRequest = true;
    mountDialog();
    await flush();
    const close = q<HTMLButtonElement>(
      '[role="dialog"] button[aria-label="Close"]',
    );
    expect(close).not.toBeNull();
    close!.click();
    await flush();
    expect(mocks.guided.close).not.toHaveBeenCalled();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(document.body.textContent).toContain('Close guided add?');
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.cancelLive).toHaveBeenCalledTimes(1);
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
  });

  it('Esc dismissal routes through the same cancel-session confirm', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-live', state: 'running' })];
    mocks.guided.hasLiveRequest = true;
    mountDialog();
    await flush();
    const dialog = q('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const eventTarget = document.defaultView ?? window;
    // A close-button tooltip layer can sit above the dialog in the dismissable
    // stack; its own Escape dismisses the tooltip first, then the dialog.
    for (let attempt = 0; attempt < 2; attempt++) {
      eventTarget.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await flush();
      if (q('[data-confirm-dialog-confirm]') !== null) break;
    }
    expect(mocks.guided.close).not.toHaveBeenCalled();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(document.body.textContent).toContain('Close guided add?');
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.cancelLive).toHaveBeenCalledTimes(1);
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
  });

  it('overlay dismissal routes through the same cancel-session confirm', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-done', state: 'done' })];
    mocks.guided.hasLiveRequest = false;
    const wrapper = mountDialog();
    await flush();
    const guidedDialog = wrapper.findComponent(GuidedDialog);
    guidedDialog.findComponent(DialogContainer).vm.$emit('update:open', false);
    await flush();
    expect(mocks.guided.close).not.toHaveBeenCalled();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.cancelLive).not.toHaveBeenCalled();
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
  });

  it('header close with zero requests closes directly', async () => {
    mocks.guided.requests = [];
    mountDialog();
    await flush();
    const close = q<HTMLButtonElement>(
      '[role="dialog"] button[aria-label="Close"]',
    );
    expect(close).not.toBeNull();
    close!.click();
    await flush();
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('blocks repeated dismiss triggers and double-close while the cancel-session confirm is busy', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-live', state: 'queued' })];
    mocks.guided.hasLiveRequest = true;
    let release!: (value: unknown) => void;
    mocks.guided.cancelLive.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const wrapper = mountDialog();
    await flush();
    click('[data-guided-cancel-session]');
    await flush();
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.cancelLive).toHaveBeenCalledTimes(1);
    expect(q<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.disabled).toBe(true);

    click('[data-guided-cancel-session]');
    await flush();
    wrapper.findComponent(GuidedDialog).findComponent(DialogContainer).vm.$emit('update:open', false);
    await flush();
    expect(mocks.guided.cancelLive).toHaveBeenCalledTimes(1);
    expect(mocks.guided.close).not.toHaveBeenCalled();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();

    release({ ok: true });
    await flush();
    expect(mocks.guided.close).toHaveBeenCalledTimes(1);
  });

  it('confirms dismiss when the card holds an accepted result and dismisses directly otherwise', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-accepted', accepted: true })];
    mountDialog();
    await flush();
    click('[data-guided-card-dismiss]');
    await flush();
    expect(document.body.textContent).toContain('Discard this draft?');
    expect(mocks.guided.dismissRequest).not.toHaveBeenCalled();
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.dismissRequest).toHaveBeenCalledWith('req-accepted');

    mocks.guided.dismissRequest.mockClear();
    mocks.guided.requests = [makeRequest({ id: 'req-plain', accepted: false })];
    await flush();
    click('[data-guided-card-dismiss]');
    await flush();
    expect(mocks.guided.dismissRequest).toHaveBeenCalledWith('req-plain');
  });

  it('keeps the dismiss confirm open with an inline error when dismiss is refused', async () => {
    mocks.guided.requests = [makeRequest({ id: 'req-accepted', accepted: true })];
    mocks.guided.dismissRequest.mockReturnValueOnce({
      ok: false,
      reason: 'Request cannot be dismissed right now.',
    });
    mountDialog();
    await flush();
    click('[data-guided-card-dismiss]');
    await flush();
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(document.body.textContent).toContain('Request cannot be dismissed right now.');
    expect(mocks.guided.close).not.toHaveBeenCalled();
    click('[data-confirm-dialog-cancel]');
    await flush();
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('finishes at once: nothing in the record is replaced', async () => {
    mocks.guided.finishBlockReason = null;
    mountDialog();
    await flush();
    click('[data-guided-finish]');
    await flush();
    expect(mocks.guided.finishGuided).toHaveBeenCalledTimes(1);
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('says how many drafts finishing adds, and asks before it drops one', async () => {
    mocks.guided.finishBlockReason = null;
    mocks.guided.pendingResults = [{ id: 'a' }, { id: 'b' }];
    mocks.guided.unaddedDrafts = [{ id: 'c' }];
    mountDialog();
    await flush();
    expect(q('[data-guided-finish]')?.textContent).toContain('Add 2 drafts and finish');
    click('[data-guided-finish]');
    await flush();
    expect(mocks.guided.finishGuided).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('One draft is not added. Finishing discards it.');
    click('[data-confirm-dialog-confirm]');
    await flush();
    expect(mocks.guided.finishGuided).toHaveBeenCalledTimes(1);
  });

  it('surfaces a direct Finish failure inline and leaves the dialog open', async () => {
    mocks.guided.finishBlockReason = null;
    mocks.guided.finishGuided.mockReturnValue({ ok: false, reason: 'Unable to finish' });
    mountDialog();
    await flush();
    click('[data-guided-finish]');
    await flush();
    expect(q('[data-guided-action-error]')?.textContent).toContain('Unable to finish');
  });

  it('shows the greeting that a rewrite replaces, and names the actions after it', async () => {
    mocks.guided.isGreetingStep = true;
    mocks.guided.activeKind = 'greeting';
    mocks.guided.rewriteOriginal = 'The rain has not stopped.';
    mocks.guided.requests = [
      makeRequest({ kind: 'greeting', rewrites: { index: 1, text: 'The rain has not stopped.' } }),
    ];
    mountDialog();
    await flush();
    expect(q('[data-slot="title"]')?.textContent).toContain('Guided rewrite: greeting');
    expect(q('[data-guided-rewrite-original]')?.textContent).toBe('The rain has not stopped.');
    expect(q('[data-guided-greeting-target]')).toBeNull();
    expect(q('[data-guided-finish]')?.textContent).toContain('Replace and finish');
    expect(q('[data-guided-card-kind]')?.textContent).toContain('Greeting 2, rewritten');
  });
});
