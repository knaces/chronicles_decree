import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import ui from '@nuxt/ui/vite';
import { nuxtUiOptions } from './src/design/theme.ts';
import { mockApiPlugin } from './scripts/mock-api.mjs';

// The server serves each interface at `/<folder>/`, so the project's folder name
// is the address its build is made for. A copy of this folder under another name
// is an interface of its own (docs/own-ui.md in the root). Dev serves `/`.
// API calls target the server origin root independent of this base.
// @nuxt/ui/vite registers Tailwind CSS v4's Vite plugin internally; do not add a
// second Tailwind Vite plugin. Theme options live in src/design/theme.ts.
function ownAddress(): string {
  const name = basename(fileURLToPath(new URL('.', import.meta.url)));
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) {
    throw new Error(
      `The folder "${name}" cannot be an address. Rename it: only lower-case letters, digits and "-", at most 40 characters.`,
    );
  }
  return `/${name}/`;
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

// Names the npm packages whose code is in the build, workers included, for the
// third-party notices of a release (scripts/notices.mjs in the root). The list
// is written beside dist/, because it is not part of the interface.
function bundledPackagesPlugin(packages: Set<string>): Plugin {
  return {
    name: 'chronicles-bundled-packages',
    apply: 'build',
    generateBundle() {
      // Greedy, so a nested package names itself; \0 marks a virtual module.
      const packageDir = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/?]+)\//;
      for (const id of this.getModuleIds()) {
        const dir = packageDir.exec(id.replace(/\\/g, '/'))?.[1];
        if (dir) packages.add(dir);
      }
      const dir = fileURLToPath(new URL('./build', import.meta.url));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'bundled-packages.json'), JSON.stringify([...packages].sort(), null, 2));
    },
  };
}

export default defineConfig(({ command }) => {
  const packages = new Set<string>();
  return {
    base: command === 'serve' ? '/' : ownAddress(),
    plugins: [
      vue(),
      ui(nuxtUiOptions),
      mockApiPlugin(),
      ortWasmPlugin(),
      bundledPackagesPlugin(packages),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    worker: {
      format: 'es',
      plugins: () => [bundledPackagesPlugin(packages)],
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
