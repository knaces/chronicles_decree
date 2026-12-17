import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { mockApiPlugin } from './scripts/mock-api.mjs';

// Base matches the serving path (`/` for the default project, `/<theme>/` under a prefix).
// API calls target the server origin root independent of this base.
export default defineConfig({
  base: process.env.UI_BASE || '/',
  plugins: [vue(), mockApiPlugin()],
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
              // entriesAware keeps route-only OpenVue components out of the
              // initial chunk; maxSize bounds the dev kitchen-sink sections.
              name: 'openvue',
              test: /node_modules[\\/](openvue|@openvue|@openuxkit)[\\/]/,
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
});
