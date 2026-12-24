import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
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

// Worker identity build id: package version plus a per-config-invocation
// timestamp, or an explicit APP_BUILD_ID override. Both the app and its worker
// bundle resolve the same value through Vite's `define` replacement.
function resolveAppBuildId(): string {
  const configured = (process.env.APP_BUILD_ID ?? '').trim();
  if (configured) return configured;
  const pkg = JSON.parse(
    readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
  ) as { version?: unknown };
  const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  return `${version}-${Date.now().toString(36)}`;
}

// Self-host the ONNX Runtime WASM binaries shipped inside
// @huggingface/transformers (dist/ort-wasm-*): copied to `ort/` in the
// build and served from node_modules in dev, so the compression runtime
// never fetches ORT binaries from a CDN (runtime.ts points
// env.backends.onnx.wasm.wasmPaths at `<base>ort/`).
function ortWasmPlugin(): Plugin {
  const distDir = fileURLToPath(
    new URL('./node_modules/@huggingface/transformers/dist', import.meta.url),
  );
  const wasmFiles = (): string[] =>
    existsSync(distDir)
      ? readdirSync(distDir).filter((name) => name.startsWith('ort-wasm-'))
      : [];
  return {
    name: 'chronicles-ort-wasm',
    configureServer(server) {
      server.middlewares.use('/ort/', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        if (!name || !wasmFiles().includes(name)) return next();
        res.setHeader(
          'Content-Type',
          name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
        );
        createReadStream(join(distDir, name)).pipe(res);
      });
    },
    generateBundle() {
      for (const name of wasmFiles()) {
        this.emitFile({
          type: 'asset',
          fileName: `ort/${name}`,
          source: readFileSync(join(distDir, name)),
        });
      }
    },
  };
}

export default defineConfig(({ command }) => {
  const appBuildId = resolveAppBuildId();
  return {
    base: command === 'serve' ? '/' : normalizeBase(process.env.UI_BASE),
    define: {
      __APP_BUILD_ID__: JSON.stringify(appBuildId),
    },
    plugins: [
      vue(),
      ui(nuxtUiOptions),
      mockApiPlugin(),
      ortWasmPlugin(),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    worker: {
      format: 'es',
      rolldownOptions: {
        output: {
          // Vite's worker sub-build defaults to assets/[name]-[hash].js for both
          // entry and chunks (bundleWorkerEntry in Vite's node chunk). The
          // SharedWorker (sync) entry keeps a deterministic URL so the static
          // host can serve it no-cache and browsers revalidate it on every
          // load; every other worker entry (compression) gets a hashed,
          // immutable-cacheable name. Chunks keep the default hashed names.
          entryFileNames: (chunk) => {
            const facade = (chunk.facadeModuleId ?? '').replace(/\\/g, '/');
            return facade.endsWith('sync/worker.ts')
              ? 'assets/worker.js'
              : 'assets/compression-worker-[hash].js';
          },
        },
      },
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
  };
});
