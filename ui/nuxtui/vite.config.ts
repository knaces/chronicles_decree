import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import ui from '@nuxt/ui/vite';
import { nuxtUiOptions } from './src/design/theme.ts';
import { mockApiPlugin } from './scripts/mock-api.mjs';

// Base matches the serving path (`/` for the default project, `/<theme>/` under a prefix).
// Dev always serves `/` regardless of caller env; UI_BASE applies to production builds only.
// API calls target the server origin root independent of this base.
// @nuxt/ui/vite registers Tailwind CSS v4's Vite plugin internally; do not add a
// second Tailwind Vite plugin. Theme options live in src/design/theme.ts.
function normalizeBase(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (!value || value === '/') return '/';
  const withLeading = value.startsWith('/') ? value : `/${value}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export default defineConfig(({ command }) => ({
  base: command === 'serve' ? '/' : normalizeBase(process.env.UI_BASE),
  plugins: [
    vue(),
    ui(nuxtUiOptions),
    mockApiPlugin(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    // Split vendor libraries into cache-friendly chunks and bound every chunk
    // under the 500 kB warning threshold. Patterns use [\\/] for Windows.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vue',
              test: /node_modules[\\/](vue|@vue|vue-router|pinia)[\\/]/,
              priority: 40,
            },
            {
              name: 'vueuse',
              test: /node_modules[\\/](@vueuse|rxjs)[\\/]/,
              priority: 30,
              maxSize: 400 * 1024,
            },
            {
              name: 'zod',
              test: /node_modules[\\/]zod[\\/]/,
              priority: 30,
              maxSize: 400 * 1024,
            },
            {
              name: 'dexie',
              test: /node_modules[\\/]dexie[\\/]/,
              priority: 30,
              maxSize: 400 * 1024,
            },
            {
              // entriesAware keeps route-only Nuxt UI/Reka components out of the
              // initial chunk; maxSize bounds the vendor theme tables.
              name: 'nuxtui',
              test: /node_modules[\\/](@nuxt\/ui|reka-ui|@iconify|tailwind-variants|tailwind-merge)[\\/]/,
              priority: 30,
              entriesAware: true,
              entriesAwareMergeThreshold: 30000,
              maxSize: 400 * 1024,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              priority: 10,
              maxSize: 400 * 1024,
            },
          ],
        },
      },
    },
  },
}));
