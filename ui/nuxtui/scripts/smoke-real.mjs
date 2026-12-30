#!/usr/bin/env node
// Real-server smoke gate launcher: builds the Go server binary and the
// production UI bundle, then runs Playwright `tests/real-smoke.spec.ts`
// against that real server (no mock API or `/__mock` control endpoints).
// Separate gate, not part of `npm run verify`; one recorded run per gate.
//
// Usage (from ui/nuxtui): npm run smoke:real [-- <extra playwright args>]

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const uiDir = resolve(__dirname, '..');
const repoRoot = resolve(uiDir, '..', '..');
const serverDir = join(repoRoot, 'server');
const defaultsDir = join(serverDir, 'defaults');
const cacheDir = join(uiDir, 'node_modules', '.cache', 'realsmoke');
mkdirSync(cacheDir, { recursive: true });
const runDir = mkdtempSync(join(cacheDir, 'run-'));

function withPath(env, extraDir) {
  if (!existsSync(extraDir)) return env;
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  const current = env[key] ?? '';
  const parts = current.split(';').filter(Boolean);
  if (parts.some((part) => part.toLowerCase() === extraDir.toLowerCase())) return env;
  return { ...env, [key]: `${extraDir};${current}` };
}

function runStep(label, command, args, options) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) {
    console.error(`[smoke:real] ${label} failed: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[smoke:real] ${label} exited with status ${result.status ?? 'null'}`);
    process.exit(result.status ?? 1);
  }
}

const baseEnv =
  process.platform === 'win32'
    ? withPath({ ...process.env }, 'C:\\Program Files\\Go\\bin')
    : { ...process.env };

const binaryName = process.platform === 'win32' ? 'chronicles-decree.exe' : 'chronicles-decree';
const binaryPath = join(runDir, binaryName);
console.log(`[smoke:real] run directory: ${runDir}`);
runStep('go build', 'go', ['build', '-o', binaryPath, './cmd/chronicles'], {
  cwd: serverDir,
  env: baseEnv,
});

const viteCli = join(uiDir, 'node_modules', 'vite', 'bin', 'vite.js');
runStep('ui build', process.execPath, [viteCli, 'build'], { cwd: uiDir, env: baseEnv });
const themesDir = join(runDir, 'themes');
cpSync(join(uiDir, 'dist'), join(themesDir, 'nuxtui'), { recursive: true });
const playwrightCli = join(uiDir, 'node_modules', '@playwright', 'test', 'cli.js');
const smokeEnv = {
  ...baseEnv,
  SMOKE_REAL_SERVER_BIN: binaryPath,
  SMOKE_REAL_DEFAULTS: defaultsDir,
  SMOKE_REAL_THEMES: themesDir,
  SMOKE_REAL_WORK_DIR: runDir,
};
const playwrightArgs = [
  playwrightCli,
  'test',
  '--config',
  'playwright.realsmoke.config.ts',
  ...process.argv.slice(2),
];
const result = spawnSync(process.execPath, playwrightArgs, {
  cwd: uiDir,
  env: smokeEnv,
  stdio: 'inherit',
});
if (result.error) {
  console.error(`[smoke:real] playwright failed: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(
    `[smoke:real] playwright exited with status ${result.status ?? 'null'}; logs: ${runDir}`,
  );
  process.exit(result.status ?? 1);
}
