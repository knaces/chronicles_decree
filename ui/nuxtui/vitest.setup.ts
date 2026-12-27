import { beforeEach, vi } from 'vitest';
import { resetErrorNotice } from './src/composables/error-notice';

// Token counters need the settings and counting stores, which component tests
// replace with their own mocks. They are stubbed everywhere; TokenCount.test.ts
// unmocks the real one.
vi.mock('@/components/tokens/TokenCount.vue', () => ({
  default: { name: 'TokenCount', props: ['text', 'connectionId', 'compact'], render: () => null },
}));

// Errors gather in one notice per window; a test starts without those of the last.
beforeEach(resetErrorNotice);
