// Browser smoke: live reply through ReplyRuntime with a mock provider.
import { connect } from "./cdp.mjs";

const APP_PORT = Number(process.env.APP_PORT || 18090);
const CDP_PORT = Number(process.env.CDP_PORT || 9226);
const MOCK_PORT = Number(process.env.MOCK_PORT || 19000);
const APP = `http://127.0.0.1:${APP_PORT}`;

async function post(path, body) {
  const res = await fetch(APP + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${path}: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

async function patch(path, body) {
  const res = await fetch(APP + path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${path}: ${res.status} ${await res.text()}`);
  }
}

async function main() {
  const chat = await post("/chats", { universe: "CYOA" });
  const api = await post("/apis", {
    type: "chat",
    connection: `http://127.0.0.1:${MOCK_PORT}`,
    api: "openai",
    config: { auth_scheme: "none" },
  });
  const conn = await post("/connections", {
    name: "mock",
    api_id: api.id,
    config: { model: "mock-a" },
  });
  await patch(`/chats/${chat.id}`, { connection_id: conn.id });

  const cdp = await connect({ debugPort: CDP_PORT, appPort: APP_PORT });
  try {
    await cdp.navigate(`${APP}/default/?chat=${chat.id}`);
    const ready = await cdp.evaluate(`new Promise((res) => {
      const t = setInterval(() => {
        const ws = document.querySelector('app-shell')?.shadowRoot?.querySelector('chat-workspace');
        if (ws?.shadowRoot?.querySelector('prompt-bar')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 12000);
    })`);
    if (!ready) throw new Error("chat workspace/prompt bar never rendered");

    const sent = await cdp.evaluate(`(() => {
      const ws = document.querySelector('app-shell').shadowRoot.querySelector('chat-workspace');
      const bar = ws.shadowRoot.querySelector('prompt-bar');
      const textarea = bar.shadowRoot.querySelector('textarea');
      textarea.value = 'Hello there';
      textarea.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      bar.shadowRoot.querySelector('button').click();
      return textarea.value;
    })()`);
    console.log("sent", JSON.stringify(sent));

    const result = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 15000;
      const t = setInterval(() => {
        const ws = document.querySelector('app-shell').shadowRoot.querySelector('chat-workspace');
        const history = ws?.shadowRoot?.querySelector('chat-history');
        if (!history) return;
        const root = history.shadowRoot;
        const turns = [...root.querySelectorAll('.turns .turn')];
        const text = turns.map((e) => e.textContent ?? '').join('\\n');
        if (text.includes('Pong!')) {
          clearInterval(t);
          const bar = ws.shadowRoot.querySelector('prompt-bar');
          res({ ok: true, turns: turns.length, buttonDisabled: bar.shadowRoot.querySelector('button')?.disabled ?? null });
        } else if (Date.now() > deadline) {
          clearInterval(t);
          res({ ok: false, turns: turns.length, text });
        }
      }, 150);
    })`);
    console.log("reply", JSON.stringify(result));
    if (!result.ok) throw new Error("reply never landed");
    if (result.buttonDisabled !== false) throw new Error("prompt bar stayed busy after the reply");
    console.log("REPLY UI SMOKE OK");
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error("REPLY UI SMOKE FAILED:", err.stack || err);
  process.exitCode = 1;
});
