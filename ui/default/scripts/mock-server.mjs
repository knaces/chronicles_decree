#!/usr/bin/env node
// Standalone dev server for the in-memory mock API plus the built ui/default
// bundle (dist/) when present. Tooling only: never imported by src/.
//
// Usage: node scripts/mock-server.mjs  (or npm run mock:server)
// Port: MOCK_PORT or PORT (default 8787).

import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockHandler, resetMockState } from './mock-api.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, '..', 'dist');
const portArg = process.env.MOCK_PORT || process.env.PORT || '8787';
const port = Number.parseInt(portArg, 10);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

const mockHandler = createMockHandler();

function resolveStaticFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  const full = resolve(distDir, rel);
  const rootWithSep = distDir.endsWith(sep) ? distDir : distDir + sep;
  if (full !== distDir && !full.startsWith(rootWithSep)) return null;
  return full;
}

function serveFile(res, filePath, status = 200) {
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME[ext] ?? 'application/octet-stream';
  const data = readFileSync(filePath);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
  });
  res.end(data);
  return true;
}

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('method not allowed');
    return;
  }
  const url = new URL(req.url ?? '/', 'http://mock.local');
  const pathname = url.pathname || '/';
  if (!existsSync(distDir)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ui/default/dist not found. Run "npm run build" in ui/default to serve the built app, or use "npm run dev" with the Vite mock plugin.');
    return;
  }
  let filePath = resolveStaticFile(pathname);
  if (filePath) {
    try {
      if (statSync(filePath).isFile()) {
        if (serveFile(res, filePath)) return;
      } else if (statSync(filePath).isDirectory()) {
        const indexFile = join(filePath, 'index.html');
        if (existsSync(indexFile) && serveFile(res, indexFile)) return;
      }
    } catch {
      // fall through to SPA fallback
    }
  }
  const accept = String(req.headers.accept ?? '').toLowerCase();
  const hasExtension = /\.[A-Za-z0-9]+$/.test(pathname);
  const wantsHtml = accept.includes('text/html') || accept.includes('*/*') || accept === '';
  if (!hasExtension && wantsHtml) {
    const indexFile = join(distDir, 'index.html');
    if (existsSync(indexFile) && serveFile(res, indexFile)) return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
}

if (!Number.isFinite(port) || port <= 0 || port > 65535) {
  console.error(`mock-server: invalid port "${portArg}"`);
  process.exit(1);
}

const sockets = new Set();
const server = http.createServer((req, res) => {
  if (mockHandler(req, res)) return;
  serveStatic(req, res);
});

server.on('connection', (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});

server.on('error', (error) => {
  console.error(`mock-server: ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  resetMockState();
  console.log(`mock-server: mock API listening at http://127.0.0.1:${port}`);
  if (existsSync(distDir)) {
    console.log(`mock-server: serving built UI from ${relative(process.cwd(), distDir) || distDir} (SPA fallback enabled)`);
  } else {
    console.log('mock-server: ui/default/dist not built; API-only mode (run npm run build to serve the app)');
  }
  console.log('mock-server: seeded chat c1 (The Tavern Meeting), c2 (Docking Bay Check-in); see scripts/mock-smoke.mjs');
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`mock-server: ${signal} received, shutting down`);
  for (const socket of sockets) {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  }
  resetMockState();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
