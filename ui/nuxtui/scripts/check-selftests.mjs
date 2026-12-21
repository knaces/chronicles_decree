#!/usr/bin/env node
// Negative-proof fixture tests for the project static checks.
//
// Each test builds an isolated temp project root and asserts both failures
// (violations, invalid allowlists, stale patterns, missing dirs/files) and
// allowed passes for every rule. Run with `node --test scripts/check-selftests.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVendorCheck } from './check-vendor.mjs';
import { runAllowlistCheck } from './check-allowlist.mjs';
import { runBoundaryLint } from './boundary-lint.mjs';
import { runDesignCheck } from './check-design.mjs';

const VENDOR_ALLOWLIST_EMPTY = JSON.stringify({ rules: [] });
const BOUNDARY_ALLOWLIST_EMPTY = JSON.stringify({ rules: [] });

function makeProject(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nuxtui-check-selftest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return root;
}

function boundaryProject(t, files = {}) {
  return makeProject(t, {
    'scripts/boundary-allowlist.json': BOUNDARY_ALLOWLIST_EMPTY,
    ...files,
  });
}

function vendorProject(t, vueText, allowlist = VENDOR_ALLOWLIST_EMPTY) {
  return makeProject(t, {
    'scripts/vendor-allowlist.json': allowlist,
    'src/components/Widget.vue': vueText,
  });
}

function messages(result) {
  return result.errors.join('\n');
}

// --- Vendor -----------------------------------------------------------------

test('vendor: comment-only primitive mentions are ignored', (t) => {
  const root = vendorProject(
    t,
    [
      '<script setup lang="ts">',
      '// <input> and <select> examples in a line comment',
      '/* <dialog> role="listbox" */',
      'const label = "Example label";',
      '</script>',
      '<template>',
      '  <!-- <textarea></textarea> <details></details> -->',
      '  <div class="ok">{{ label }}</div>',
      '</template>',
      '<style scoped>',
      '/* <summary> and role="listbox" */',
      '</style>',
      '',
    ].join('\n'),
  );
  const result = runVendorCheck({ projectRoot: root });
  assert.equal(result.scanned, 1);
  assert.deepEqual(result.errors, []);
});

test('vendor: comment-only allowed pattern still counts as zero occurrences', (t) => {
  const allowlist = JSON.stringify({
    rules: [
      {
        file: 'src/components/Widget.vue',
        patterns: ['raw-input'],
        reason: 'intentional wrapper',
      },
    ],
  });
  const root = vendorProject(t, '<template><!-- <input /> --><div>ok</div></template>\n', allowlist);
  const result = runVendorCheck({ projectRoot: root });
  assert.match(messages(result), /stale pattern "raw-input" for "src\/components\/Widget\.vue" matched 0 occurrences/);
});

test('vendor: case-insensitive raw tag match fails', (t) => {
  const root = vendorProject(t, '<template><INPUT type="text" /></template>\n');
  const result = runVendorCheck({ projectRoot: root });
  assert.match(messages(result), /\[raw-input\]/);
});

test('vendor: dynamic component :is and render functions fail', (t) => {
  const root = makeProject(t, {
    'scripts/vendor-allowlist.json': VENDOR_ALLOWLIST_EMPTY,
    'src/components/Dynamic.vue': [
      '<template>',
      '  <component :is="\'input\'" />',
      '  <component :is="\'Select\'" />',
      '</template>',
      '',
    ].join('\n'),
    'src/components/render-helper.ts': [
      "import { h } from 'vue';",
      "export const row = () => h('textarea', { class: 'x' });",
      "export const legacy = () => document.createElement('dialog');",
      "export const dynamic = () => resolveDynamicComponent('DETAILS');",
      "export const listbox = () => ({ role: 'listbox' });",
      '',
    ].join('\n'),
  });
  const result = runVendorCheck({ projectRoot: root });
  const text = messages(result);
  assert.match(text, /Dynamic\.vue:\d+: \[raw-input\]/);
  assert.match(text, /Dynamic\.vue:\d+: \[raw-select\]/);
  assert.match(text, /render-helper\.ts:2: \[raw-textarea\]/);
  assert.match(text, /render-helper\.ts:3: \[raw-dialog\]/);
  assert.match(text, /render-helper\.ts:4: \[raw-details\]/);
  assert.match(text, /render-helper\.ts:5: \[hand-rolled-listbox\]/);
  assert.equal(result.violations, 6);
});

test('vendor: valid allowlist suppresses matching rule and passes', (t) => {
  const allowlist = JSON.stringify({
    rules: [
      {
        file: 'src/components/Widget.vue',
        patterns: ['raw-input'],
        reason: 'intentional file input wrapper',
      },
    ],
  });
  const root = vendorProject(t, '<template><input type="file" /></template>\n', allowlist);
  const result = runVendorCheck({ projectRoot: root });
  assert.deepEqual(result.errors, []);
});

test('vendor: stale zero-occurrence allowlist pattern fails', (t) => {
  const allowlist = JSON.stringify({
    rules: [
      {
        file: 'src/components/Widget.vue',
        patterns: ['raw-input'],
        reason: 'stale entry',
      },
    ],
  });
  const root = vendorProject(t, '<template><div>ok</div></template>\n', allowlist);
  const result = runVendorCheck({ projectRoot: root });
  assert.match(messages(result), /stale pattern "raw-input"/);
});

test('vendor: invalid allowlist schema fails', (t) => {
  const allowlist = JSON.stringify({
    rules: [
      {
        file: 'src/components/Widget.vue',
        patterns: ['not-a-rule'],
      },
    ],
  });
  const root = vendorProject(t, '<template><div>ok</div></template>\n', allowlist);
  const result = runVendorCheck({ projectRoot: root });
  const text = messages(result);
  assert.match(text, /unknown pattern "not-a-rule"/);
  assert.match(text, /missing non-empty "reason"/);
});

// --- Allowlist --------------------------------------------------------------

test('allowlist: missing directory fails', (t) => {
  const root = makeProject(t, {});
  const result = runAllowlistCheck({ projectRoot: root });
  assert.match(messages(result), /missing src\/components\/ui directory/);
});

test('allowlist: missing allowlist file fails', (t) => {
  const root = makeProject(t, { 'src/components/ui/placeholder.txt': '' });
  const result = runAllowlistCheck({ projectRoot: root });
  assert.match(messages(result), /missing src\/components\/ui\/allowlist\.json/);
});

test('allowlist: invalid JSON fails', (t) => {
  const root = makeProject(t, { 'src/components/ui/allowlist.json': '{ bad json' });
  const result = runAllowlistCheck({ projectRoot: root });
  assert.match(messages(result), /not valid JSON/);
});

test('allowlist: invalid entry fields and keys fail', (t) => {
  const root = makeProject(t, {
    'src/components/ui/Widget.vue': '<template><div /></template>\n',
    'src/components/ui/allowlist.json': JSON.stringify({
      'Widget.vue': { component: '', reason: ' ' },
      '../Escape.vue': { component: 'UInput', reason: 'not allowed' },
    }),
  });
  const result = runAllowlistCheck({ projectRoot: root });
  const text = messages(result);
  assert.match(text, /invalid entry key "\.\.\/Escape\.vue"/);
  assert.match(text, /"Widget\.vue" is missing a non-empty "component"/);
  assert.match(text, /"Widget\.vue" is missing a non-empty "reason"/);
});

test('allowlist: explicit empty object passes with no wrapper files', (t) => {
  const root = makeProject(t, { 'src/components/ui/allowlist.json': '{}' });
  const result = runAllowlistCheck({ projectRoot: root });
  assert.deepEqual(result.errors, []);
  assert.equal(result.files.length, 0);
});

test('allowlist: explicit empty object fails when wrapper files exist', (t) => {
  const root = makeProject(t, {
    'src/components/ui/Widget.vue': '<template><div /></template>\n',
    'src/components/ui/allowlist.json': '{}',
  });
  const result = runAllowlistCheck({ projectRoot: root });
  assert.match(messages(result), /Widget\.vue: missing allowlist entry/);
});

test('allowlist: valid entry passes and nested new files are scanned', (t) => {
  const root = makeProject(t, {
    'src/components/ui/Foo.vue': '<template><div /></template>\n',
    'src/components/ui/sub/Bar.vue': '<template><div /></template>\n',
    'src/components/ui/allowlist.json': JSON.stringify({
      'Foo.vue': { component: 'UInput', reason: 'project wrapper' },
    }),
  });
  const result = runAllowlistCheck({ projectRoot: root });
  assert.match(messages(result), /src\/components\/ui\/sub\/Bar\.vue: missing allowlist entry/);

  writeFileSync(
    join(root, 'src/components/ui/allowlist.json'),
    JSON.stringify({
      'Foo.vue': { component: 'UInput', reason: 'project wrapper' },
      'src/components/ui/sub/Bar.vue': { component: 'UButton', reason: 'project button wrapper' },
    }),
    'utf8',
  );
  const passing = runAllowlistCheck({ projectRoot: root });
  assert.deepEqual(passing.errors, []);
  assert.equal(passing.files.length, 2);
});

// --- Boundary ---------------------------------------------------------------

test('boundary: window.fetch and explicit/member/optional-chain fetch forms fail', (t) => {
  const root = boundaryProject(t, {
    'src/components/FetchProbe.ts': [
      "export const a = () => window.fetch('/a');",
      "export const b = () => globalThis.fetch('/b');",
      "export const c = () => self.fetch('/c');",
      "export const d = () => window?.fetch?.('/d');",
      "export const e = () => globalThis['fetch']('/e');",
      "export const f = () => window?.['fetch']('/f');",
      "export const g = () => api.fetch('/g');",
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  const transport = result.violations.filter((v) => v.rule === 'transport-global');
  assert.equal(transport.length, 7, JSON.stringify(result.violations, null, 2));
  assert.deepEqual(
    transport.map((v) => v.line).sort((x, y) => x - y),
    [1, 2, 3, 4, 5, 6, 7],
  );
});

test('boundary: template expression fetch calls fail; static text/attributes pass', (t) => {
  const root = boundaryProject(t, {
    'src/components/TemplateProbe.vue': [
      '<template>',
      '  <div :title="fetch(\'/x\')">{{ fetch(\'/y\') }}</div>',
      '  <p>SharedWorker fetch() EventSource WebSocket XMLHttpRequest</p>',
      '  <div aria-label="fetch()" data-x="EventSource">ok</div>',
      '</template>',
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  assert.equal(result.violations.length, 2, JSON.stringify(result.violations, null, 2));
  for (const violation of result.violations) {
    assert.equal(violation.rule, 'transport-global');
    assert.equal(violation.line, 2);
  }
});

test('boundary: allowed non-sync script and sync transport pass', (t) => {
  const root = boundaryProject(t, {
    'src/components/Safe.vue': [
      '<script setup lang="ts">',
      '// fetch() docs comment',
      'const path = window.location.pathname;',
      '</script>',
      '<template><p>fetch() SharedWorker EventSource</p></template>',
      '',
    ].join('\n'),
    'src/sync/transport.ts': [
      "export const request = () => window.fetch('/ok');",
      "export const events = () => new EventSource('/events');",
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  assert.deepEqual(result.violations, []);
});

test('boundary: shared purity rule still fails banned imports and allows pure shared', (t) => {
  const root = boundaryProject(t, {
    'src/shared/bad.ts': [
      "import { useChat } from '../stores/chat';",
      "import { z } from 'zod';",
      'export const bad = [useChat, z];',
      '',
    ].join('\n'),
    'src/shared/ok.ts': [
      "import { errorMessage } from './errors';",
      "import type { ThemePreference } from '@/contracts/theme';",
      'export const ok = [errorMessage, null as unknown as ThemePreference];',
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  const rules = result.violations.map((v) => `${v.rel}:${v.rule}`).sort();
  assert.deepEqual(rules, ['shared/bad.ts:shared-imports', 'shared/bad.ts:shared-layer-import']);
});

test('boundary: composables reject sync/views and allow UI layers', (t) => {
  const root = boundaryProject(t, {
    'src/composables/bad-sync.ts': "import { sync } from '@/sync';\nexport const a = sync;\n",
    'src/composables/bad-relative-sync.ts':
      "import { sync } from '../sync/facade';\nexport const b = sync;\n",
    'src/composables/bad-views.ts': [
      "import ChatView from '@/views/ChatView.vue';",
      "import { useChatComposer } from '@/composables/use-draft-binding';",
      "import { useChatsStore } from '@/stores';",
      "import type { ThemePreference } from '@/contracts/theme';",
      "import { errorMessage } from '@/shared/errors';",
      "import { icons } from '@/design/icons';",
      "import { getSurface } from '@/surfaces/registry';",
      "import { useHotkeys } from '@/app/hotkeys';",
      'export const items = [ChatView, useChatComposer, useChatsStore, errorMessage, icons, getSurface, useHotkeys];',
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  const layer = result.violations
    .filter((v) => v.rule === 'composables-layer-import')
    .map((v) => `${v.rel}:${v.line}`)
    .sort();
  assert.deepEqual(layer, [
    'composables/bad-relative-sync.ts:1',
    'composables/bad-sync.ts:1',
    'composables/bad-views.ts:1',
  ]);
  assert.equal(result.violations.length, 3, JSON.stringify(result.violations, null, 2));
});

test('boundary: surfaces reject sync/dexie and allow stores/contracts/router/UI layers', (t) => {
  const root = boundaryProject(t, {
    'src/surfaces/bad-sync.ts': "import { sync } from '@/sync';\nexport const a = sync;\n",
    'src/surfaces/bad-dexie.ts': "import Dexie from 'dexie';\nexport const db = Dexie;\n",
    'src/surfaces/ok.ts': [
      "import { useChatsStore } from '@/stores';",
      "import type { SurfaceContext } from '@/contracts/common';",
      "import { errorMessage } from '@/shared/errors';",
      "import { icons } from '@/design/icons';",
      "import ChatView from '@/views/ChatView.vue';",
      "import AppContainer from '@/components/container/AppContainer.vue';",
      "import { routeLayout } from '@/app/guards';",
      "import { useRouter } from 'vue-router';",
      "export const items = [useChatsStore, errorMessage, icons, ChatView, AppContainer, routeLayout, useRouter, null as unknown as SurfaceContext];",
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  const rules = result.violations.map((v) => `${v.rel}:${v.rule}`).sort();
  assert.deepEqual(rules, [
    'surfaces/bad-dexie.ts:dexie-outside-sync',
    'surfaces/bad-sync.ts:surfaces-layer-import',
  ]);
});

test('boundary: app rejects sync and allows stores/router/views/components/surfaces', (t) => {
  const root = boundaryProject(t, {
    'src/app/bad-sync.ts': "import { sync } from '@/sync';\nexport const a = sync;\n",
    'src/app/bad-relative-sync.ts': "import { sync } from '../sync/index';\nexport const b = sync;\n",
    'src/app/ok.ts': [
      "import { useChatsStore } from '@/stores';",
      "import { getSurface } from '@/surfaces/registry';",
      "import { errorMessage } from '@/shared/errors';",
      "import { icons } from '@/design/icons';",
      "import ChatView from '@/views/ChatView.vue';",
      "import AppContainer from '@/components/container/AppContainer.vue';",
      "import { createRouter } from 'vue-router';",
      "import { watch } from 'vue';",
      'export const items = [useChatsStore, getSurface, errorMessage, icons, ChatView, AppContainer, createRouter, watch];',
      '',
    ].join('\n'),
  });
  const result = runBoundaryLint({ projectRoot: root });
  const rules = result.violations.map((v) => `${v.rel}:${v.rule}`).sort();
  assert.deepEqual(rules, ['app/bad-relative-sync.ts:app-layer-import', 'app/bad-sync.ts:app-layer-import']);
});

test('boundary: allowlist entry suppresses matching violation and stale entries fail', (t) => {
  const allowedRoot = boundaryProject(t, {
    'src/app/boot.ts': "import { sync } from '@/sync';\nexport const a = sync;\n",
    'scripts/boundary-allowlist.json': JSON.stringify({
      rules: [
        {
          file: 'src/app/boot.ts',
          rule: 'app-layer-import',
          specifier: '@/sync',
          reason: 'documented bootstrap exception fixture',
        },
      ],
    }),
  });
  const allowed = runBoundaryLint({ projectRoot: allowedRoot });
  assert.deepEqual(allowed.violations, []);

  const staleRoot = boundaryProject(t, {
    'src/app/boot.ts': 'export const a = 1;\n',
    'scripts/boundary-allowlist.json': JSON.stringify({
      rules: [
        {
          file: 'src/app/boot.ts',
          rule: 'app-layer-import',
          specifier: '@/sync',
          reason: 'stale entry fixture',
        },
      ],
    }),
  });
  const stale = runBoundaryLint({ projectRoot: staleRoot });
  assert.match(
    stale.violations.map((v) => v.message).join('\n'),
    /stale allowlist entry for "src\/app\/boot\.ts" \[app-layer-import\] "@\/sync" matched 0 violations/,
  );
});

test('boundary: invalid or missing allowlist fails', (t) => {
  const missingRoot = makeProject(t, { 'src/app/boot.ts': 'export const a = 1;\n' });
  const missing = runBoundaryLint({ projectRoot: missingRoot });
  assert.match(missing.violations.map((v) => v.message).join('\n'), /missing scripts\/boundary-allowlist\.json/);

  const invalidRoot = boundaryProject(t, {
    'src/app/boot.ts': 'export const a = 1;\n',
    'scripts/boundary-allowlist.json': JSON.stringify({
      rules: [{ file: 'src/app/boot.ts', rule: 'not-a-rule', specifier: '', reason: ' ' }],
    }),
  });
  const invalid = runBoundaryLint({ projectRoot: invalidRoot });
  const text = invalid.violations.map((v) => v.message).join('\n');
  assert.match(text, /unknown rule "not-a-rule"/);
  assert.match(text, /missing non-empty "specifier"/);
  assert.match(text, /missing non-empty "reason"/);
});

// --- Design -----------------------------------------------------------------

test('design: directional and arbitrary palette utilities fail', (t) => {
  const root = makeProject(t, {
    'src/components/PaletteProbe.vue': [
      '<template>',
      '  <div class="border-t-red-500" />',
      '  <div class="bg-[color:var(--color-red-500)]" />',
      '  <div class="text-[rgb(255_0_0)]" />',
      '  <div class="text-[#ff0000]" />',
      '  <div class="[color:red]" />',
      '  <div class="text-[14px] max-w-[68ch] grid-cols-[auto_1fr] bg-[url(/x.png)]" />',
      '</template>',
      '',
    ].join('\n'),
  });
  const result = runDesignCheck({ projectRoot: root });
  const text = messages(result);
  assert.match(text, /\[raw-palette\] raw palette utility "border-t-red-500"/);
  assert.match(text, /\[raw-palette\] arbitrary raw color utility "bg-\[color:var\(--color-red-500\)\]"/);
  assert.match(text, /\[raw-palette\] arbitrary raw color utility "text-\[rgb\(255_0_0\)\]"/);
  assert.match(text, /\[raw-palette\] arbitrary color property "\[color:red\]"/);
  assert.match(text, /\[hex-color\] hex color literal "#ff0000"/);
  assert.doesNotMatch(text, /text-\[14px\]|max-w-\[68ch\]|grid-cols-\[auto_1fr\]|bg-\[url/);
});

test('design: non-color arbitrary utilities pass', (t) => {
  const root = makeProject(t, {
    'src/components/AllowedProbe.vue':
      '<template><div class="text-[14px] max-w-[68ch] grid-cols-[auto_1fr] bg-[url(/x.png)]" /></template>\n',
  });
  const result = runDesignCheck({ projectRoot: root });
  assert.deepEqual(result.errors, []);
});

test('design: palette and hex are allowed inside src/design', (t) => {
  const root = makeProject(t, {
    'src/design/tokens.ts':
      "export const tokens = { className: 'border-t-red-500 bg-red-500', hex: '#ff0000' };\n",
  });
  const result = runDesignCheck({ projectRoot: root });
  assert.deepEqual(result.errors, []);
});

test('design: cross-literal, array/object, inline-style, and view nested scroll fail', (t) => {
  const root = makeProject(t, {
    'src/views/ScrollProbe.vue': [
      '<script setup lang="ts">',
      "const SCROLL = 'overflow-y-auto';",
      "const HEIGHT = 'h-48';",
      '</script>',
      '<template>',
      '  <div :class="[\'overflow-y-auto\', \'h-64\']" />',
      '  <div class="overflow-y-auto" :class="{ \'h-64\': true }" />',
      '  <div :class="{ \'overflow-y-auto\': true, \'h-40\': true }" />',
      '  <div class="overflow-y-auto" :style="{ height: \'200px\' }" />',
      '  <div class="overflow-y-auto" style="max-height: 12rem" />',
      '  <div :class="[SCROLL, HEIGHT]" />',
      '</template>',
      '',
    ].join('\n'),
    'src/components/script-const.ts':
      "export const classes = ['overflow-y-auto', 'h-20'];\nexport const style = { maxHeight: '10rem' };\n",
  });
  const result = runDesignCheck({ projectRoot: root });
  const nested = result.errors.filter((error) => error.includes('[nested-scroll]'));
  assert.ok(nested.length >= 7, messages(result));
  assert.ok(nested.some((error) => error.includes('ScrollProbe.vue:6:') && error.includes('h-64')));
  assert.ok(nested.some((error) => error.includes('script-const.ts:1:')));
});

test('design: separate elements, min-height, and overflow-hidden passes', (t) => {
  const root = makeProject(t, {
    'src/views/OkayView.vue': [
      '<template>',
      '  <div class="flex min-h-dvh overflow-y-auto" />',
      '  <div class="h-64 overflow-hidden" />',
      '  <div class="overflow-y-auto"><div class="h-64" /></div>',
      '</template>',
      '',
    ].join('\n'),
  });
  const result = runDesignCheck({ projectRoot: root });
  assert.deepEqual(result.errors, []);
});

test('design: test paths are skipped for all design rules', (t) => {
  const root = makeProject(t, {
    'src/components/__tests__/probe.test.ts':
      "export const sample = 'bg-red-500 border-t-red-500 #fff overflow-y-auto h-64';\n",
    'src/views/probe.spec.ts':
      "export const sample = 'bg-[color:red] overflow-y-auto h-64';\n",
  });
  const result = runDesignCheck({ projectRoot: root });
  assert.deepEqual(result.errors, []);
});

// --- Contract check ----------------------------------------------------------

// contract-check.mjs runs whole-project checks at top level (no exported
// runner), so fixtures execute it as a child process against a temp root via
// the documented `CONTRACT_PROJECT_ROOT` override. `--allow-missing-server-
// contract` skips the repo-root server parity pass, which a fixture cannot
// satisfy; route/schema/RPC/literal checks still run fully.

const contractScriptPath = fileURLToPath(new URL('./contract-check.mjs', import.meta.url));

function runContractCheck(root) {
  return spawnSync(process.execPath, [contractScriptPath, '--allow-missing-server-contract'], {
    encoding: 'utf8',
    env: { ...process.env, CONTRACT_PROJECT_ROOT: root },
  });
}

function contractProject(t, sourceFiles = {}) {
  return makeProject(t, {
    'src/contracts/route-table.json': JSON.stringify([
      { id: 'probe.get', method: 'GET', path: '/probe' },
    ]),
    'src/contracts/endpoints.ts': "import ROUTES from './route-table.json';\nexport { ROUTES };\n",
    'src/sync/rpc-contract.ts': "export const RPC_METHOD_IDS = ['probe.rpc'];\n",
    'src/sync/rpc-methods.ts': "export const rpcMethodHandlers = { 'probe.rpc': () => 1 };\n",
    'src/sync/facade.ts': "import { rpc } from './rpc-methods';\nexport const ping = () => rpc('probe.rpc');\n",
    ...sourceFiles,
  });
}

test('contract: literal routePath("unknown") fails against route-table ids', (t) => {
  const root = contractProject(t, {
    'src/probe/bad.ts':
      "import { routePath } from '../contracts/endpoints';\nexport const p = routePath('probe.missing', {});\n",
  });
  const result = runContractCheck(root);
  assert.equal(result.status, 1, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  assert.match(result.stderr, /routePath\("probe\.missing"\) is not a route-table id/);
});

test('contract: literal routePath("probe.get") passes and dynamic args are skipped', (t) => {
  const root = contractProject(t, {
    'src/probe/ok.ts': [
      "import { routePath } from '../contracts/endpoints';",
      "export const p = routePath('probe.get', {});",
      'export const dyn = (id: string) => routePath(id, {});',
      '',
    ].join('\n'),
  });
  const result = runContractCheck(root);
  assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
  assert.match(result.stdout, /routePath 1 literal calls \(1 dynamic skipped\)/);
});
