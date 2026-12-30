// node --test scripts/bundle.test.mjs
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./bundle.mjs', import.meta.url));
const program = process.platform === 'win32' ? 'chronicles-decree.exe' : 'chronicles-decree';
let root, dist;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bundle-'));
  dist = join(root, 'dist', 'target');
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
const bundle = (name, files = {}) =>
  write(join(root, name), { [program]: name, VERSION: name, 'defaults/a.json': name, 'themes/nuxtui/index.html': name, 'companion/dist/x.mjs': name, ...files });
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const ok = (...args) => {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
};
const text = (path) => (existsSync(join(dist, path)) ? readFileSync(join(dist, path), 'utf8') : undefined);

const OWN = {
  'data/App_Core.db': 'chats', 'data/users/1/a.db': 'cards', 'companion/node_modules/p/i.js': 'package',
  'themes/mine/index.html': 'my theme', 'notes.txt': 'mine', 'defaults/mine.json': 'my default',
};
const ownIsThere = () => {
  for (const [path, want] of Object.entries(OWN)) assert.equal(text(path), want, path);
};

test('a new bundle replaces the old one and leaves everything else', () => {
  ok('place', bundle('one', { 'gone.cmd': '1', 'themes/nuxtui/assets/old-1.js': '1', 'defaults/gone/b.json': '1' }), dist);
  write(dist, OWN);
  ok('place', bundle('two', { 'themes/nuxtui/assets/new-2.js': '2' }), dist);
  ownIsThere();
  for (const path of [program, 'VERSION', 'defaults/a.json', 'themes/nuxtui/index.html', 'companion/dist/x.mjs']) assert.equal(text(path), 'two', path);
  assert.equal(text('themes/nuxtui/assets/new-2.js'), '2');
  for (const path of ['gone.cmd', 'themes/nuxtui/assets/old-1.js', 'defaults/gone']) assert.ok(!existsSync(join(dist, path)), path);
});

test('a bundle placed before there was a list keeps the data too', () => {
  const { 'defaults/mine.json': _, ...own } = OWN;
  write(dist, { [program]: 'old', 'themes/nuxtui/assets/old-1.js': '1', ...own });
  ok('place', bundle('two'), dist);
  for (const [path, want] of Object.entries(own)) assert.equal(text(path), want, path);
  assert.equal(text(program), 'two');
  assert.equal(text('themes/nuxtui/assets/old-1.js'), undefined);
});

test('an archive gets the bundle and nothing of the user', () => {
  ok('place', bundle('one'), dist);
  write(dist, OWN);
  const out = join(root, 'archive');
  ok('copy', dist, out);
  assert.equal(readFileSync(join(out, program), 'utf8'), 'one');
  for (const path of Object.keys(OWN)) assert.ok(!existsSync(join(out, path)), path);
  rmSync(`${dist}.files`);
  assert.notEqual(run('copy', dist, join(root, 'other')).status, 0);
});

test('a list or a bundle that names data is refused', () => {
  ok('place', bundle('one'), dist);
  write(dist, OWN);
  for (const line of ['data/App_Core.db', 'Data/App_Core.db', '../x', '/x', 'C:/x', 'a\\..\\data', 'companion/node_modules/p/i.js']) {
    writeFileSync(`${dist}.files`, `${line}\n`);
    assert.notEqual(run('place', bundle('two'), dist).status, 0, line);
  }
  rmSync(`${dist}.files`);
  assert.notEqual(run('place', bundle('three', { 'data/App_Core.db': 'empty' }), dist).status, 0);
  ownIsThere();
  assert.equal(text(program), 'one');
});

// macOS lets a running program be replaced; the process keeps the old one.
test('nothing changes while the program runs', { skip: process.platform === 'darwin' }, async () => {
  ok('place', bundle('one'), dist);
  write(dist, OWN);
  copyFileSync(process.execPath, join(dist, program));
  const child = execFile(join(dist, program), ['-e', 'console.log("up"); setInterval(() => {}, 1000)']);
  try {
    await new Promise((done, failed) => {
      child.stdout.once('data', done);
      child.once('error', failed);
    });
    for (const args of [['check', dist], ['place', bundle('two'), dist]]) {
      const result = run(...args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /close it first/);
    }
    assert.equal(text('VERSION'), 'one');
    ownIsThere();
  } finally {
    const closed = new Promise((done) => child.once('close', done));
    child.kill();
    await closed;
  }
  ok('place', bundle('two'), dist);
  assert.equal(text('VERSION'), 'two');
});
