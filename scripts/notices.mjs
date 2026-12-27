#!/usr/bin/env node
// Writes the THIRD_PARTY_NOTICES.txt of one release bundle:
//   node scripts/notices.mjs --target <os>-<arch> --out <file>
// Read are the Go modules linked for that target, the npm packages the UI
// build names in ui/nuxtui/build/bundled-packages.json, and the texts kept by
// hand (server/THIRD_PARTY_NOTICES.txt, packaging/notices/). A part without a
// license text fails the build. The companion's own packages are installed by
// npm on the user's computer, so they are not in a bundle.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const serverDir = join(root, 'server');
const uiDir = join(root, 'ui', 'nuxtui');
const LICENSE_FILE = /^(licen[sc]e|copying|notice|patents)([-_.].*)?$/i;

// npm packages that name the MIT license but ship no text; the copyright
// lines are those of their repositories.
const MIT_WITHOUT_TEXT = {
  '@panzoom/panzoom': 'Copyright 2016-2019 Timmy Willison',
  'embla-carousel': 'Copyright (c) David Jerleke.',
  'embla-carousel-wheel-gestures': 'Copyright (c) 2020 Felix Leupold',
  'js-tiktoken': 'Copyright (c) 2022 OpenAI, Shantanu Jain',
  'onnxruntime-common': 'Copyright (c) Microsoft Corporation',
  'onnxruntime-web': 'Copyright (c) Microsoft Corporation',
  'vaul-vue': 'Copyright (c) 2025 unovue',
};
// Inside prebuilt files of bundled packages, so the build cannot name them.
const PREBUILT = ['@huggingface/jinja', 'onnxruntime-common', 'onnxruntime-web'];
const RULE = '='.repeat(72);

function fail(message) {
  console.error(`notices: ${message}`);
  process.exit(1);
}

function option(name) {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
}

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n?/g, '\n').trim();

function licenseTexts(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => read(join(dir, entry.name)));
}

function mit(copyright) {
  return `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
}

function goParts(target) {
  const [GOOS, GOARCH] = target.split('-');
  const env = { ...process.env, GOOS, GOARCH, CGO_ENABLED: '0' };
  const go = (...args) => execFileSync('go', args, { cwd: serverDir, env, encoding: 'utf8' }).trim();
  const parts = [{ name: `Go ${go('env', 'GOVERSION')}`, texts: licenseTexts(go('env', 'GOROOT')) }];
  const format = '{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}';
  for (const line of new Set(go('list', '-deps', '-f', format, './cmd/chronicles').split(/\r?\n/))) {
    if (!line) continue;
    const [path, version, dir] = line.split('\t');
    parts.push({ name: `${path} ${version}`, texts: licenseTexts(dir) });
  }
  return parts;
}

function npmParts() {
  const list = join(uiDir, 'build', 'bundled-packages.json');
  if (!existsSync(list)) fail(`missing ${list}; build the UI first`);
  const dirs = [...JSON.parse(readFileSync(list, 'utf8')), ...PREBUILT.map((name) => join(uiDir, 'node_modules', name))];
  return dirs.map((dir) => {
    const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    let texts = licenseTexts(dir);
    const copyright = MIT_WITHOUT_TEXT[name] ?? (name.startsWith('embla-carousel-') ? MIT_WITHOUT_TEXT['embla-carousel'] : undefined);
    if (texts.length === 0 && copyright) texts = [mit(copyright)];
    return { name: `${name} ${version}`, texts };
  });
}

function section(title, parts) {
  const byText = new Map();
  for (const { name, texts } of parts) {
    if (texts.length === 0) fail(`no license text for ${name}; add it to packaging/notices or to this script`);
    const text = texts.join('\n\n----\n\n');
    byText.set(text, (byText.get(text) ?? new Set()).add(name));
  }
  const groups = [...byText].map(([text, names]) => ({ text, names: [...names].sort() }));
  groups.sort((a, b) => (a.names[0] < b.names[0] ? -1 : 1));
  return [`${RULE}\n${title}\n${RULE}`, ...groups.map(({ names, text }) => `${RULE}\n${names.join('\n')}\n${RULE}\n\n${text}`)];
}

const target = option('--target');
const out = option('--out');
if (!target || !/^[a-z0-9]+-[a-z0-9]+$/.test(target) || !out) fail('usage: notices.mjs --target <os>-<arch> --out <file>');

const go = goParts(target);
const npm = npmParts();
const text = [
  read(join(serverDir, 'THIRD_PARTY_NOTICES.txt')),
  ...section('Go modules in the server program', go),
  ...section('npm packages in the web interface', npm),
  `${RULE}\nLucide icons in the web interface\nSource: https://github.com/lucide-icons/lucide\n${RULE}\n\n${read(join(root, 'packaging/notices/lucide.txt'))}`,
  `${RULE}\nParts of ONNX Runtime (themes/nuxtui/ort), as listed by its authors\n${RULE}\n\n${read(join(root, 'packaging/notices/onnxruntime.txt'))}`,
].join('\n\n');
writeFileSync(out, `${text}\n`);
console.log(`notices: ${go.length} Go parts and ${npm.length} npm packages in ${out}`);
