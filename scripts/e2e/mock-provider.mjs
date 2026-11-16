import http from "node:http";

const port = Number(process.env.MOCK_PORT || 19000);

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.url?.endsWith("/chat/completions")) {
      let stream = true;
      try {
        stream = JSON.parse(body).stream !== false;
      } catch {
        // default to streaming
      }
      if (stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"Pong"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"!"}}]}\n\n');
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Pong!" } }] }));
      return;
    }
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"data":[{"id":"mock-a"}]}');
      return;
    }
    if (req.url?.endsWith("/api/v1/model")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"result":"mock-kobold"}');
      return;
    }
    if (req.url?.endsWith("/api/extra/generate/stream")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"token":"Kobold "}\n\n');
      res.write('data: {"token":"Pong!"}\n\n');
      res.write('data: {"finish_reason":"stop"}\n\n');
      res.end();
      return;
    }
    if (req.url?.endsWith("/api/v1/generate")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"results":[{"text":"Kobold Pong!"}]}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mock provider on ${port}`);
});
