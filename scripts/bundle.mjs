#!/usr/bin/env node
// The files of one release bundle in dist/<os>-<arch>/, and nothing else there:
//   node scripts/bundle.mjs check <dir>          stop if the program runs from <dir>
//   node scripts/bundle.mjs place <new> <dir>    put a new bundle in place of the old
//   node scripts/bundle.mjs copy <dir> <out>     copy only the bundle, for an archive
// People start the program where it was built, so <dir> can hold their data and
// installed companion packages. <dir>.files lists what a bundle put there; only
// those files are ever replaced, removed or archived.
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const PROGRAMS = ['chronicles-decree', 'chronicles-decree.exe'];
const NEVER = ['data', 'companion/node_modules'];
// Folders that hold only bundle files, for one placed before there was a list.
const WHOLE = ['defaults', 'themes/nuxtui', 'companion/dist'];

function fail(message) {
  console.error(`bundle: ${message}`);
  process.exit(1);
}

const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);
const kept = (path) => NEVER.some((folder) => within(path.toLowerCase(), folder));

function filesIn(dir, below = '') {
  if (!existsSync(join(dir, below))) return [];
  return readdirSync(join(dir, below), { withFileTypes: true }).flatMap((entry) => {
    const path = below ? `${below}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesIn(dir, path) : [path];
  });
}

function listed(dir) {
  const list = `${dir}.files`;
  if (!existsSync(list)) return undefined;
  const files = readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean);
  const bad = files.find((path) => kept(path) || /^[\\/]|\\|:/.test(path) || path.split('/').includes('..'));
  if (bad) fail(`${list} names ${bad}, which is not part of a bundle`);
  return files;
}

const writeList = (dir, files) => writeFileSync(`${dir}.files`, `${[...files].sort().join('\n')}\n`);

/** A running program cannot be opened for writing. */
function check(dir) {
  for (const name of PROGRAMS) {
    try {
      closeSync(openSync(join(dir, name), 'r+'));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      fail(`cannot replace ${join(dir, name)} (${error.code}). If the program is running, close it first. Nothing was changed there.`);
    }
  }
}

function copyFiles(from, to, files) {
  for (const path of files) {
    mkdirSync(dirname(join(to, path)), { recursive: true });
    copyFileSync(join(from, path), join(to, path));
  }
}

function place(from, dir) {
  const files = filesIn(from);
  if (!files.some((path) => PROGRAMS.includes(path))) fail(`no program in ${from}`);
  const foreign = files.find(kept);
  if (foreign) fail(`${from} has ${foreign}, which is not part of a bundle`);
  check(dir);
  const fresh = new Set(files);
  const old = listed(dir) ?? WHOLE.flatMap((folder) => filesIn(dir, folder));
  // Until all is done the list names both, so a build after a failure still clears the rest.
  mkdirSync(dir, { recursive: true });
  writeList(dir, new Set([...old, ...files]));
  for (const path of old.filter((path) => !fresh.has(path))) {
    rmSync(join(dir, path), { force: true });
    for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) {
      try {
        rmdirSync(join(dir, folder));
      } catch {
        break; // not empty, or gone
      }
    }
  }
  copyFiles(from, dir, files);
  writeList(dir, fresh);
}

function copy(dir, out) {
  const files = listed(dir);
  if (!files) fail(`missing ${dir}.files, the list of what belongs to the bundle; build it again`);
  copyFiles(dir, out, files);
}

const [command, ...dirs] = process.argv.slice(2);
const run = { check, place, copy }[command];
if (!run || dirs.length !== run.length || dirs.includes('')) fail('usage: bundle.mjs check <dir> | place <new> <dir> | copy <dir> <out>');
run(...dirs.map((dir) => resolve(dir)));
