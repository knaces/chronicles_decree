// Shared fixtures and vendor wiring for component accessibility tests.
import type { App } from 'vue';
import OpenVueConfig from 'openvue/config';
import { openVueOptions, openVueServices, tooltipDirective } from '@/design';
import type { LiveStageVM, Row, TurnVM } from '@/stores';

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

/** Mirrors src/main.ts OpenVue wiring for test mounts. */
export const openVueTestPlugin = {
  install(app: App): void {
    app.use(OpenVueConfig, openVueOptions);
    for (const service of openVueServices) app.use(service);
    app.directive('tooltip', tooltipDirective);
  },
};

export function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

export function makeTurn(key: string, rows: Row[]): TurnVM {
  return {
    key,
    turnOrdinal: 1,
    boundary: null,
    rows,
    tailRows: rows,
    isTail: true,
    orphan: false,
    liveStages: [],
    variantGroups: [],
    hasLive: false,
  };
}

export function makeStage(overrides: Partial<LiveStageVM> & { id: string }): LiveStageVM {
  return {
    jobId: 'job-1',
    state: 'streaming',
    memberId: null,
    position: 0,
    text: '',
    error: null,
    code: null,
    provisional: true,
    author: 'Aria',
    origin: '',
    phase: 'reply',
    index: 0,
    ...overrides,
  };
}
