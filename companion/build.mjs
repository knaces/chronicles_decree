// Bundles src/ plus the compression algorithm the browser engine owns
// (ui/nuxtui/src/compression) into the one file the server launches.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist/compressor_server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // Installed from this folder's lockfile; onnxruntime ships native binaries.
  external: ['@huggingface/transformers', 'js-tiktoken'],
  logLevel: 'warning',
});
