// Shared CDP helpers for the optional browser smoke harness.
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function connect({ debugPort, appPort, match }) {
  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = targets.find(
        (t) =>
          t.type === "page" &&
          t.url.includes(`:${appPort}`) &&
          (!match || t.url.includes(match)),
      );
      if (target) break;
    } catch {
      // browser still starting
    }
    await sleep(200);
  }
  if (!target) throw new Error(`no page target on debug port ${debugPort}`);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (!msg.id) return;
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.error) waiter.reject(new Error(msg.error.message));
    else waiter.resolve(msg.result);
  };

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const out = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.exceptionDetails) {
      throw new Error(
        out.exceptionDetails.text + ": " +
          (out.exceptionDetails.exception?.description ?? "") +
          "\nExpression: " + expression.slice(0, 400),
      );
    }
    return out.result.value;
  }

  async function navigate(url) {
    await send("Page.navigate", { url });
  }

  await send("Runtime.enable");
  await send("Page.enable");
  return { send, evaluate, navigate, close: () => ws.close() };
}
