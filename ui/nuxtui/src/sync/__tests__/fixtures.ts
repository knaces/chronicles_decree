import {
  ActionResponseSchema,
  ChatImageResponseSchema,
  ChatLorebookEntrySchema,
  ChatLorebookResponseSchema,
  ChatRowSchema,
  ChatSchema,
  ChatSettingsSchema,
  ChatStateResponseSchema,
  JobResponseSchema,
  StarredEntrySchema,
  UIStateEventResponseSchema,
  UIStateRowSchema,
} from '../../contracts/wire.generated';
import type {
  ActionResponse,
  Chat,
  ChatImageResponse,
  ChatLorebookResponse,
  ChatLorebookEntry,
  ChatRow,
  ChatSettings,
  ChatStateResponse,
  JobResponse,
  StarredEntry,
  UIStateEventResponse,
  UIStateRow,
} from '../../contracts/wire.generated';

export function makeChat(overrides: Record<string, unknown> = {}): Chat {
  return ChatSchema.parse({
    id: 'c1',
    name: 'Chat 1',
    active_at: 1,
    preview: {},
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    revision: 1,
    ...overrides,
  });
}

export function makeSettings(overrides: Record<string, unknown> = {}): ChatSettings {
  return ChatSettingsSchema.parse({
    values: {},
    revision: 1,
    updated_at: 1_700_000_000_000,
    ...overrides,
  });
}

export function makeRow(overrides: Record<string, unknown> = {}): ChatRow {
  return ChatRowSchema.parse({
    id: 'r1',
    position: 10,
    parent: '',
    role: 'assistant',
    author: 'Universe',
    member_id: '',
    text: 'row text',
    origin: '',
    meta: {},
    turn_ordinal: 1,
    variants: [],
    variant_index: 0,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    revision: 1,
    ...overrides,
  });
}

export function makeImage(overrides: Record<string, unknown> = {}): ChatImageResponse {
  return ChatImageResponseSchema.parse({
    id: 'img1',
    position: 5,
    anchor_turn_id: null,
    variant_of: '',
    short_id: 'picture-1',
    tags: [],
    status: 'ready',
    origin: 'scene',
    prompt: 'prompt',
    negative: '',
    focus: '',
    width: 512,
    height: 512,
    seed: 0,
    steps: 20,
    cfg: 7,
    provider: 'p',
    model: 'm',
    mime: 'image/png',
    error: '',
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    revision: 1,
    ...overrides,
  });
}

export function makeJob(overrides: Record<string, unknown> = {}): JobResponse {
  return JobResponseSchema.parse({
    id: 'j1',
    action_id: 'a1',
    kind: 'reply',
    priority: 1,
    state: 'running',
    owner: { kind: 'chat', id: 'c1' },
    chat_id: 'c1',
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  });
}

export function makeAction(overrides: Record<string, unknown> = {}): ActionResponse {
  return ActionResponseSchema.parse({
    id: 'a1',
    owner: { kind: 'chat', id: 'c1' },
    type: 'send',
    payload: { text: 'hi' },
    state: 'queued',
    seq: 1,
    job_id: 'j1',
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    revision: 1,
    ...overrides,
  });
}

export function makeChatState(overrides: Partial<ChatStateResponse> = {}): ChatStateResponse {
  return ChatStateResponseSchema.parse({
    chat: makeChat(),
    settings: makeSettings({ values: { connection_id: 'conn-1' } }),
    rows: [makeRow(), makeRow({ id: 'r2', position: 20, text: 'row 2' })],
    has_more_rows: false,
    images: [],
    has_more_images: false,
    actions: [],
    jobs: [],
    ...overrides,
  });
}

export function makeUiStateRow(overrides: Record<string, unknown> = {}): UIStateRow {
  return UIStateRowSchema.parse({
    namespace: 'ui.prefs',
    key: 'theme',
    scope: 'ui',
    revision: 1,
    schema_version: 1,
    updated_at: 1_700_000_000_000,
    bytes: 12,
    value: { mode: 'dark' },
    ...overrides,
  });
}

export function makeUiStateEvent(overrides: Record<string, unknown> = {}): UIStateEventResponse {
  return UIStateEventResponseSchema.parse({
    seq: 1,
    op: 'put',
    ui: 'nuxtui',
    namespace: 'ui.prefs',
    key: 'theme',
    scope: 'ui',
    revision: 1,
    created_at: 1_700_000_000_000,
    ...overrides,
  });
}

export const makeSize = (entries: number) => ({
  entries,
  tokens: entries * 10,
  always_entries: 0,
  always_tokens: 0,
  ignore_budget_entries: 0,
  ignore_budget_tokens: 0,
});

/** The lorebook of a chat, as the server sends it. */
export function makeChatLorebook(...entries: ChatLorebookEntry[]): ChatLorebookResponse {
  return ChatLorebookResponseSchema.parse({ entries, size: makeSize(entries.length) });
}

export function makeChatLorebookEntry(overrides: Record<string, unknown> = {}): ChatLorebookEntry {
  return ChatLorebookEntrySchema.parse({
    id: 'cen1',
    key: 'entry-key',
    position: 0,
    character_id: '',
    spec: { enabled: true, description: 'entry text' },
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    revision: 1,
    ...overrides,
  });
}

export function makeStarredEntry(overrides: Record<string, unknown> = {}): StarredEntry {
  return StarredEntrySchema.parse({
    id: 'sn1',
    entry_id: 'cen1',
    lorebook_id: 'cb1',
    book_scope: 'chat',
    position: 0,
    enabled: true,
    comment: '',
    title: 'entry-key',
    text: 'entry text',
    missing: false,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    revision: 1,
    ...overrides,
  });
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function sseResponse(frames: string[], headers: Record<string, string> = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(frames.join('')));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', ...headers },
  });
}
