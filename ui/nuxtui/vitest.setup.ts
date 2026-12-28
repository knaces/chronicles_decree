import { vi } from 'vitest';
import { keepIconsLocal } from './src/app/local-icons';

// Tests mount parts without the icons of the build, which main.ts installs.
keepIconsLocal();

// Token counters need the settings and counting stores, which component tests
// replace with their own mocks. They are stubbed everywhere; TokenCount.test.ts
// unmocks the real one.
vi.mock('@/components/tokens/TokenCount.vue', () => ({
  default: { name: 'TokenCount', props: ['text', 'connectionId', 'compact'], render: () => null },
}));
