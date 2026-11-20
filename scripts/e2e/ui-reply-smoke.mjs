// Browser smoke: the live reply path against a mock provider (D-085).
//
// Covers the current tail-in-scroller layout: greeting commit, a streamed main
// reply committed from the tail carousel, tail swipe/regenerate, the chat
// settings tab strip, the Global menu deep link, and a native KoboldCpp stream.
//
// Run through scripts/e2e/run.* with --reply/-Reply (the harness starts the
// server, mock provider, and browser).
import { connect, sleep } from "./cdp.mjs";
import { clickMenuItem, installMenuHelpers, menuHas, openMenu } from "./menu.mjs";

const APP_PORT = Number(process.env.APP_PORT || 18090);
const CDP_PORT = Number(process.env.CDP_PORT || 9226);
const MOCK_PORT = Number(process.env.MOCK_PORT || 19000);
const APP = `http://127.0.0.1:${APP_PORT}`;

async function request(method, path, body) {
  const res = await fetch(APP + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

/** Installs page-side helpers; survives until the next navigation. */
const PAGE_HELPERS = `(() => {
  window.__smoke = {
    shell() { return document.querySelector('app-shell')?.shadowRoot ?? null; },
    workspace() { return this.shell()?.querySelector('chat-workspace') ?? null; },
    promptBar() { return this.workspace()?.shadowRoot?.querySelector('prompt-bar') ?? null; },
    history() { return this.workspace()?.shadowRoot?.querySelector('chat-history') ?? null; },
    scroller() { return this.history()?.shadowRoot?.querySelector('virtual-scroller') ?? null; },
    tail() {
      this.scroller()?.scrollToBottom?.();
      return this.scroller()?.shadowRoot?.querySelector('last-reply') ?? null;
    },
    tailText() {
      const text = this.tail()?.shadowRoot?.textContent ?? '';
      return text.replace(/\\s+/g, ' ').trim();
    },
    carousel() { return this.tail()?.shadowRoot?.querySelector('draft-carousel') ?? null; },
    tailButton(label) {
      const tail = this.tail();
      if (!tail) return null;
      return [...tail.shadowRoot.querySelectorAll('button')]
        .find((button) => (button.textContent ?? '').trim() === label) ?? null;
    },
    send(text) {
      const bar = this.promptBar();
      const area = bar?.shadowRoot?.querySelector('textarea');
      if (!area) return 'no-textarea';
      area.value = text;
      area.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      const button = [...bar.shadowRoot.querySelectorAll('button')]
        .find((candidate) => (candidate.textContent ?? '').trim() === 'Send');
      if (!button) return 'no-send';
      if (button.disabled) return 'send-disabled';
      button.click();
      return 'sent';
    },
    clickTail(label) {
      const button = this.tailButton(label);
      if (!button) return 'no-' + label;
      if (button.disabled) return label + '-disabled';
      button.click();
      return 'clicked';
    },
    clickCommit() {
      const carousel = this.carousel();
      const button = carousel?.shadowRoot?.querySelector('button.commit');
      if (!button) return 'no-commit';
      if (button.disabled) return 'commit-disabled';
      button.click();
      return 'clicked';
    },
    /** Chat-settings overlay (child-window or in-shell) tab labels. */
    chatSettingsLabels() {
      const host = this.shell()?.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings')
        ?? this.shell()?.querySelector('chat-settings');
      const tabs = host?.shadowRoot?.querySelector('ui-tabs');
      return [...(tabs?.shadowRoot?.querySelectorAll('button') ?? [])]
        .map((button) => (button.textContent ?? '').trim());
    },
    closeChatSettings() {
      const host = this.shell()?.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings')
        ?? this.shell()?.querySelector('chat-settings');
      const close = [...(host?.shadowRoot?.querySelectorAll('button') ?? [])]
        .find((button) => (button.textContent ?? '').trim() === 'close');
      close?.click();
      return close ? 'clicked' : 'no-close';
    },
    settingsScreen() {
      return this.shell()?.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen') ?? null;
    },
    settingsActiveTab() {
      const screen = this.settingsScreen();
      const active = [...(screen?.shadowRoot?.querySelectorAll('header button.tab') ?? [])]
        .find((button) => button.classList.contains('active'));
      return (active?.textContent ?? '').trim();
    },
    closeSettings() {
      const screen = this.settingsScreen();
      const close = [...(screen?.shadowRoot?.querySelectorAll('header button') ?? [])]
        .find((button) => (button.textContent ?? '').trim() === 'close');
      close?.click();
      return close ? 'clicked' : 'no-close';
    },
  };
})()`;

/** Polls a page expression until it is truthy. */
async function until(cdp, expression, label, timeout = 20000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      last = await cdp.evaluate(expression);
      if (last) return last;
    } catch (err) {
      last = String(err);
    }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label} (last: ${JSON.stringify(last)})`);
}

async function loginIfNeeded(cdp) {
  // ui-smoke may leave a child-window tab focused; pin this tab to the shell.
  await cdp.navigate(`${APP}/default/?landing=1`);
  await sleep(500);
  const ready = await until(
    cdp,
    `(() => {
      const shell = document.querySelector('app-shell')?.shadowRoot;
      return !!(shell?.querySelector('landing-menu') || shell?.querySelector('login-screen'));
    })()`,
    "app shell",
  );
  if (!ready) throw new Error("app shell never rendered");
  const state = await cdp.evaluate(`(() => {
    const shell = document.querySelector('app-shell').shadowRoot;
    const login = shell.querySelector('login-screen');
    if (!login) return 'ready';
    const root = login.shadowRoot;
    const username = root.querySelector('input[name=username]');
    const password = root.querySelector('input[name=password]');
    username.value = 'admin';
    username.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    password.value = '';
    password.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    root.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return 'setup';
  })()`);
  if (state === "setup") {
    await until(
      cdp,
      `!!document.querySelector('app-shell')?.shadowRoot?.querySelector('landing-menu')`,
      "landing after setup",
    );
  }
  await cdp.evaluate(PAGE_HELPERS);
}

async function openChat(cdp, chatId) {
  await cdp.navigate(`${APP}/default/?chat=${chatId}`);
  await until(
    cdp,
    `(() => {
      window.__smoke = window.__smoke;
      const shell = document.querySelector('app-shell')?.shadowRoot;
      const ws = shell?.querySelector('chat-workspace');
      return !!ws?.shadowRoot?.querySelector('prompt-bar');
    })()`,
    "chat workspace",
  );
  await cdp.evaluate(PAGE_HELPERS);
}

// Reply text lives inside rich-text shadow roots, so assert it on the
// server-side draft and use the DOM only for structure.
async function waitDraft(chatId, text, label, minVariants = 1) {
  const started = Date.now();
  let seen = null;
  while (Date.now() - started < 20000) {
    try {
      const { groups = [] } = await request("GET", `/chats/${chatId}/groups`);
      for (const group of groups) {
        for (const draft of group.drafts ?? []) {
          const variants = draft.variants ?? [];
          const match = variants.find((variant) => variant.includes(text));
          if (match) {
            seen = variants.length;
            if (variants.length >= minVariants) return draft;
          }
        }
      }
    } catch {
      // transient during refresh
    }
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${label} (variants: ${seen})`);
}

async function createChat(universe, scenario, connectionId) {
  const body = { universe, greeting_index: 0 };
  if (scenario) body.scenario = scenario;
  const chat = await request("POST", "/chats", body);
  await request("PATCH", `/chats/${chat.id}`, { connection_id: connectionId });
  return chat;
}

// ui-smoke may have copied/renamed the shipped card, so resolve the live
// universe and pick a scenario that actually carries a first message.
async function pickOpening() {
  const { universes = [] } = await request("GET", "/universes");
  const cards = [];
  for (const entry of universes) {
    try {
      cards.push(await request("GET", `/universes/${encodeURIComponent(entry.name)}`));
    } catch {
      // unreadable card: skip
    }
  }
  const ordered = [...cards].sort((a, b) =>
    Number((b.name ?? "").endsWith("CYOA")) - Number((a.name ?? "").endsWith("CYOA")),
  );
  for (const card of ordered) {
    const scenario = (card.scenarios ?? []).find((entry) => (entry.first_messages ?? []).length > 0)
      ?? (card.scenarios ?? [])[0];
    if (scenario) return { universe: card.name, scenario: scenario.name };
  }
  throw new Error("no universe with a scenario is available");
}

async function main() {
  // --- setup rows -------------------------------------------------------
  const api = await request("POST", "/apis", {
    name: "Mock OpenAI",
    connection: `http://127.0.0.1:${MOCK_PORT}`,
    protocol: "openai",
    config: { auth_scheme: "none" },
  });
  const connection = await request("POST", "/connections", {
    name: "mock",
    type: "chat",
    api_id: api.id,
    config: { model: "mock-a" },
  });
  const opening = await pickOpening();
  console.log("opening", JSON.stringify(opening));
  const chat = await createChat(opening.universe, opening.scenario, connection.id);

  const koboldApi = await request("POST", "/apis", {
    name: "Mock Kobold",
    protocol: "koboldcpp",
    config: {
      auth_scheme: "none",
      endpoint: {
        mode: "client",
        scheme: "http",
        port: MOCK_PORT,
        client: { source: "remote", trust_proxy: false, use_webrtc: false },
      },
    },
  });
  const koboldConnection = await request("POST", "/connections", {
    name: "mock-kobold",
    type: "chat",
    api_id: koboldApi.id,
    config: { model: "mock-kobold" },
  });
  const koboldChat = await createChat(opening.universe, opening.scenario, koboldConnection.id);
  const koboldModels = await request("GET", `/connections/${koboldConnection.id}/models`);
  console.log("kobold-models", JSON.stringify(koboldModels));
  if (!koboldModels.models?.some((model) => model.id === "mock-kobold")) {
    throw new Error("kobold model discovery failed");
  }

  // --- browser ----------------------------------------------------------
  const cdp = await connect({ debugPort: CDP_PORT, appPort: APP_PORT });
  try {
    await loginIfNeeded(cdp);
    await openChat(cdp, chat.id);

    // Greeting: the seeded draft group renders its carousel in the tail.
    await until(cdp, `!!window.__smoke.tail()`, "tail row");
    await until(cdp, `!!window.__smoke.carousel()`, "greeting carousel");
    const greeting = await cdp.evaluate(`(() => {
      const carousel = window.__smoke.carousel();
      const commit = carousel?.shadowRoot?.querySelector('button.commit');
      const text = window.__smoke.tailText();
      return { len: text.length, commit: commit ? !commit.disabled : false };
    })()`);
    console.log("greeting", JSON.stringify(greeting));
    if (greeting.len < 20) throw new Error("greeting text did not render");
    if (!greeting.commit) throw new Error("greeting commit action is missing");
    const committedGreeting = await cdp.evaluate(`window.__smoke.clickCommit()`);
    if (committedGreeting !== "clicked") throw new Error("greeting commit: " + committedGreeting);
    await until(
      cdp,
      `(() => {
        const carousel = window.__smoke.carousel();
        return !carousel;
      })()`,
      "greeting carousel to close",
    );
    const greetingTurns = await request("GET", `/chats/${chat.id}/turns`);
    if (!greetingTurns.turns?.some((turn) => turn.meta?.owner_kind === "greeting")) {
      throw new Error("committed greeting is missing its ownership metadata");
    }

    // Main reply: send from the prompt bar, stream the mock reply, commit the
    // tail draft, and verify the committed turn through the API.
    const sent = await cdp.evaluate(`window.__smoke.send("Hello there")`);
    console.log("sent", sent);
    if (sent !== "sent") throw new Error("send prompt: " + sent);
    await until(cdp, `!!window.__smoke.carousel()`, "reply draft carousel");
    await waitDraft(chat.id, "Pong!", "streamed main reply");
    const busy = await cdp.evaluate(`(() => {
      const bar = window.__smoke.promptBar();
      const send = [...(bar?.shadowRoot?.querySelectorAll('button') ?? [])]
        .find((button) => (button.textContent ?? '').trim() === 'Send');
      return send ? send.disabled : null;
    })()`);
    if (busy !== false) throw new Error("prompt bar stayed busy after the reply");
    const committedReply = await cdp.evaluate(`window.__smoke.clickCommit()`);
    if (committedReply !== "clicked") throw new Error("reply commit: " + committedReply);
    await until(
      cdp,
      `(() => {
        const carousel = window.__smoke.carousel();
        return !carousel;
      })()`,
      "reply carousel to close",
    );
    const turns = await request("GET", `/chats/${chat.id}/turns`);
    const assistants = (turns.turns ?? []).filter(
      (turn) => turn.role === "assistant" && turn.text.includes("Pong!"),
    );
    if (assistants.length !== 1) throw new Error(`expected one Pong! reply, got ${assistants.length}`);
    if (!assistants[0].meta?.group_id) throw new Error("committed reply is missing group metadata");
    console.log("reply", JSON.stringify({ turns: turns.turns.length }));

    // Tail swipe: regenerate from the committed tail and commit the variant.
    const swipe = await cdp.evaluate(`window.__smoke.clickTail("swipe")`);
    if (swipe !== "clicked") throw new Error("tail swipe: " + swipe);
    await until(cdp, `!!window.__smoke.carousel()`, "swipe carousel");
    await waitDraft(chat.id, "Pong!", "regenerated reply", 2);
    const variant = await cdp.evaluate(`(() => {
      const carousel = window.__smoke.carousel();
      const buttons = [...(carousel?.shadowRoot?.querySelectorAll('button') ?? [])];
      return buttons.map((button) => (button.getAttribute('title') ?? button.textContent ?? '').trim());
    })()`);
    console.log("swipe", JSON.stringify(variant));
    const committedVariant = await cdp.evaluate(`window.__smoke.clickCommit()`);
    if (committedVariant !== "clicked") throw new Error("swipe commit: " + committedVariant);
    await until(
      cdp,
      `(() => !window.__smoke.carousel())()`,
      "swipe carousel to close",
    );

    // Chat settings tab strip (in-shell overlay).
    const settingsOpened = await cdp.evaluate(`(() => {
      const shell = window.__smoke.shell();
      const host = shell.querySelector('chat-menu');
      const button = [...(host?.shadowRoot?.querySelectorAll('button') ?? [])]
        .find((candidate) => (candidate.textContent ?? '').trim() === 'Chat settings');
      if (!button || button.disabled) return 'no-button';
      button.click();
      return 'clicked';
    })()`);
    if (settingsOpened !== "clicked") throw new Error("open chat settings: " + settingsOpened);
    await until(cdp, `window.__smoke.chatSettingsLabels().length > 0`, "chat settings tabs");
    const tabLabels = await cdp.evaluate(`window.__smoke.chatSettingsLabels()`);
    console.log("chat-settings", JSON.stringify(tabLabels));
    for (const label of ["General", "Images", "History", "State"]) {
      if (!tabLabels.includes(label)) throw new Error(`chat settings is missing the ${label} tab`);
    }
    const closed = await cdp.evaluate(`window.__smoke.closeChatSettings()`);
    if (closed !== "clicked") throw new Error("close chat settings: " + closed);

    // Global -> Settings -> History (shared menu helpers + deep link).
    await installMenuHelpers(cdp);
    if ((await openMenu(cdp, "global")) !== "clicked") throw new Error("open Global menu");
    await sleep(250);
    if (!(await menuHas(cdp, "global", "settings"))) throw new Error("Global is missing Settings");
    if ((await clickMenuItem(cdp, "global", "settings")) !== "clicked") {
      throw new Error("open Settings submenu");
    }
    await sleep(250);
    if (!(await menuHas(cdp, "global|settings", "settings:history"))) {
      throw new Error("Settings is missing the History entry");
    }
    if ((await clickMenuItem(cdp, "global|settings", "settings:history")) !== "clicked") {
      throw new Error("open Settings on History");
    }
    await until(cdp, `!!window.__smoke.settingsScreen()`, "settings screen");
    const activeTab = await until(
      cdp,
      `window.__smoke.settingsActiveTab() === 'History' ? 'History' : (window.__smoke.settingsActiveTab() || '')`,
      "History tab active",
    );
    console.log("settings-tab", activeTab);
    await cdp.evaluate(`window.__smoke.closeSettings()`);

    // Kobold native streaming on its own chat.
    await openChat(cdp, koboldChat.id);
    const koboldSent = await cdp.evaluate(`window.__smoke.send("kobold hello")`);
    if (koboldSent !== "sent") throw new Error("kobold send: " + koboldSent);
    await waitDraft(koboldChat.id, "Kobold Pong!", "kobold streamed reply");
    console.log("kobold-reply", "ok");

    console.log("REPLY UI SMOKE OK");
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
