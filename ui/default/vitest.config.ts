import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    exclude: ['scripts/**', 'node_modules/**', 'dist/**'],
    // Heavy happy-dom mounts run under full-suite parallel load; keep headroom
    // above the default 5s so worker contention never reads as a hang.
    testTimeout: 15000,
  },
});
