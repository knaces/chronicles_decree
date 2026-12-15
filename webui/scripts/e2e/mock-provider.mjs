// Transient-state provider for P3A/P3B (ui-foundation.md Phase 0, I-35) and
// P6 fixture seeding (ui-cutover.md 7.2). Port E2E_MOCK_PORT (default 4932).
// Streaming chat completions honor ?chunks= and ?delay=, non-stream JSON
// fallback. Native image requests (modalities includes "image") return a
// deterministic data-URL PNG; two-step POST .../images/generations returns the
// same PNG as b64_json. A prompt/message containing "[fail]" returns HTTP 500
// and "[slow]" delays the image response so fixture jobs can be cancelled while
// queued. Future consolidation: scripts/e2e/mock-provider.mjs is a
// start-on-import script with no reusable factory, so this file stays separate
// until the two share one server factory.
import http from "node:http";
import { deflateSync } from "node:zlib";

const PORT = Number(process.env.E2E_MOCK_PORT ?? 4932);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
};

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json", ...CORS });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
  });
}

function parseNonNegative(value, fallback) {
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function contentChunks(count) {
  return Array.from({ length: count }, (_, index) => `chunk-${index + 1} `);
}

// --- deterministic PNG ------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function hashText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** A small, byte-stable 32x32 PNG tinted from the prompt text. */
function makePng(text) {
  const width = 32;
  const height = 32;
  const hash = hashText(text);
  const baseR = 48 + (hash & 0x5f);
  const baseG = 64 + ((hash >>> 8) & 0x5f);
  const baseB = 80 + ((hash >>> 16) & 0x5f);
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const at = row + 1 + x * 4;
      const shade = (x + y) % 32;
      raw[at] = baseR + shade;
      raw[at + 1] = baseG + ((shade * 3) % 32);
      raw[at + 2] = baseB + ((shade * 5) % 32);
      raw[at + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function promptText(payload) {
  if (typeof payload.prompt === "string") return payload.prompt;
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  return messages
    .map((message) =>
      typeof message?.content === "string" ? message.content : JSON.stringify(message?.content ?? ""),
    )
    .join("\n");
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function prepareImage(res, text) {
  if (text.includes("[fail]")) {
    sendJson(res, 500, { error: "e2e forced failure" });
    return null;
  }
  if (text.includes("[slow]")) {
    await pause(1200);
    if (res.destroyed || res.writableEnded) return null;
  }
  return makePng(text).toString("base64");
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);

  if (req.method === "GET" && url.pathname === "/healthz") {
    sendJson(res, 200, { status: "ok" });
    return;
  }
  if (req.method === "GET" && url.pathname === "/v1/models") {
    sendJson(res, 200, {
      object: "list",
      data: [{ id: "e2e-mock", object: "model", created: 0, owned_by: "e2e" }],
    });
    return;
  }
  if (req.method === "POST" && url.pathname.endsWith("/images/generations")) {
    const raw = await readBody(req);
    let payload = {};
    try {
      payload = JSON.parse(raw) || {};
    } catch {
      payload = {};
    }
    const b64 = await prepareImage(res, promptText(payload));
    if (b64 === null) return;
    sendJson(res, 200, { created: 0, data: [{ b64_json: b64 }] });
    return;
  }
  if (req.method === "POST" && url.pathname.endsWith("/chat/completions")) {
    const raw = await readBody(req);
    let payload = {};
    try {
      payload = JSON.parse(raw) || {};
    } catch {
      payload = {};
    }
    const modalities = Array.isArray(payload.modalities) ? payload.modalities : [];
    if (modalities.includes("image")) {
      const b64 = await prepareImage(res, promptText(payload));
      if (b64 === null) return;
      sendJson(res, 200, {
        id: "e2e-mock",
        object: "chat.completion",
        created: 0,
        model: payload.model ?? "e2e-mock",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "",
              images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } }],
            },
          },
        ],
      });
      return;
    }
    const chunks = parseNonNegative(url.searchParams.get("chunks"), 4);
    const delay = parseNonNegative(url.searchParams.get("delay"), 50);
    const parts = contentChunks(chunks);

    if (payload.stream === false) {
      sendJson(res, 200, {
        id: "e2e-mock",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: parts.join("") } }],
      });
      return;
    }

    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      ...CORS,
    });
    for (const part of parts) {
      if (delay > 0) await pause(delay);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  sendJson(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[e2e:mock] listening on http://127.0.0.1:${PORT}`);
});
