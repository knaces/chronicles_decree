import { _api } from '@iconify/vue';
import { vi } from 'vitest';

// The app has its icons in the build (main.ts installs them). A test mounts parts
// without that step, and the icon component would ask the public Iconify server.
_api.setFetch(async () => new Response(null, { status: 404 }));

// Token counters need the settings and counting stores, which component tests
// replace with their own mocks. They are stubbed everywhere; TokenCount.test.ts
// unmocks the real one.
vi.mock('@/components/tokens/TokenCount.vue', () => ({
  default: { name: 'TokenCount', props: ['text', 'connectionId', 'compact'], render: () => null },
}));
