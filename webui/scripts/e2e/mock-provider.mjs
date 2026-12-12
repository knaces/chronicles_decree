// Transient-state provider for P3A/P3B (ui-foundation.md Phase 0, I-35): not
// started by this harness yet. Port E2E_MOCK_PORT (default 4932), streaming
// chat completions honor ?chunks= and ?delay=, non-stream JSON fallback.
// Future consolidation: scripts/e2e/mock-provider.mjs is a start-on-import
// script with no reusable factory, so this file stays separate until the two
// share one server factory.
import http from "node:http";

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
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function contentChunks(count) {
  return Array.from({ length: count }, (_, index) => `chunk-${index + 1} `);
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
  if (req.method === "POST" && url.pathname.endsWith("/chat/completions")) {
    const raw = await readBody(req);
    let payload = {};
    try {
      payload = JSON.parse(raw) || {};
    } catch {
      payload = {};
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
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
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
