import { vi } from 'vitest';

// Token counters need the settings and counting stores, which component tests
// replace with their own mocks. They are stubbed everywhere; TokenCount.test.ts
// unmocks the real one.
vi.mock('@/components/tokens/TokenCount.vue', () => ({
  default: { name: 'TokenCount', props: ['text', 'connectionId', 'compact'], render: () => null },
}));
