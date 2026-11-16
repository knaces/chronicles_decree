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
  const chat = await post("/chats", {
    universe: "CYOA",
    scenario: "pokemon_adventure",
    greeting_index: 0,
  });
  const api = await post("/apis", {
    name: "Mock OpenAI",
    type: "chat",
    connection: `http://127.0.0.1:${MOCK_PORT}`,
    protocol: "openai",
    config: { auth_scheme: "none" },
  });
  const conn = await post("/connections", {
    name: "mock",
    api_id: api.id,
    config: { model: "mock-a" },
  });
  await patch(`/chats/${chat.id}`, { connection_id: conn.id });

  const koboldApi = await post("/apis", {
    name: "Mock Kobold",
    type: "chat",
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
  const koboldConn = await post("/connections", {
    name: "mock-kobold",
    api_id: koboldApi.id,
    config: {
      model: "mock-kobold",
    },
  });
  const koboldChat = await post("/chats", { universe: "CYOA" });
  await patch(`/chats/${koboldChat.id}`, { connection_id: koboldConn.id });
  const koboldModelsRes = await fetch(`${APP}/connections/${koboldConn.id}/models`);
  const koboldModels = await koboldModelsRes.json();
  console.log("kobold-models", JSON.stringify(koboldModels));
  if (!koboldModelsRes.ok || koboldModels.models?.[0]?.id !== "mock-kobold") {
    throw new Error("kobold model discovery failed");
  }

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

    const greetingState = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const ws = shell.querySelector('chat-workspace');
      const tray = ws?.shadowRoot?.querySelector('reply-tray');
      const last = tray?.shadowRoot?.querySelector('last-reply');
      if (!last) return { error: 'no last-reply' };
      const text = last.shadowRoot.textContent ?? '';
      const carousel = last.shadowRoot.querySelector('draft-carousel');
      const commit = carousel?.shadowRoot?.querySelector('button.commit');
      if (!carousel || !commit) return { error: 'no greeting carousel/commit', text };
      return {
        hasGreeting: text.includes('Greeting') && text.includes('greeting'),
        hasSwipe: !!carousel,
        commit: !!commit,
      };
    })()`);
    console.log("greeting", JSON.stringify(greetingState));
    if (greetingState.error) throw new Error(greetingState.error);
    if (!greetingState.hasGreeting || !greetingState.hasSwipe || !greetingState.commit) {
      throw new Error("greeting draft is not rendered in last-reply");
    }
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const last = shell.querySelector('chat-workspace')?.shadowRoot
        ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
      last?.shadowRoot?.querySelector('draft-carousel')
        ?.shadowRoot?.querySelector('button.commit')?.click();
    })()`);
    const greetingCommitted = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 10000;
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell').shadowRoot;
        const history = shell.querySelector('chat-workspace')?.shadowRoot?.querySelector('chat-history');
        const root = history?.shadowRoot?.querySelector('virtual-scroller')?.shadowRoot;
        const text = root?.textContent ?? '';
        if (text.includes('assistant · internal') && root?.querySelector('inline-edit')) {
          clearInterval(t);
          res({ ok: true, meta: text.includes('Greeting → User'), text });
        } else if (Date.now() > deadline) {
          clearInterval(t); res({ ok: false, text });
        }
      }, 100);
    })`);
    console.log("greeting-commit", JSON.stringify({ ok: greetingCommitted.ok, meta: greetingCommitted.meta }));
    if (!greetingCommitted.ok) throw new Error("greeting commit did not reach history: " + greetingCommitted.text);
    if (!greetingCommitted.meta) throw new Error("greeting ownership metadata missing from history");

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

    const draftReady = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 15000;
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell').shadowRoot;
        const last = shell.querySelector('chat-workspace')?.shadowRoot
          ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
        const text = last?.shadowRoot?.textContent ?? '';
        const commit = last?.shadowRoot?.querySelector('draft-carousel')
          ?.shadowRoot?.querySelector('button.commit');
        if (text.includes('main') && commit) {
          clearInterval(t); res({ ok: true, text });
        } else if (Date.now() > deadline) {
          clearInterval(t); res({ ok: false, text });
        }
      }, 150);
    })`);
    console.log("reply-draft", JSON.stringify({ ok: draftReady.ok }));
    if (!draftReady.ok) throw new Error("transient reply draft never appeared: " + draftReady.text);
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const last = shell.querySelector('chat-workspace')?.shadowRoot
        ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
      last?.shadowRoot?.querySelector('draft-carousel')
        ?.shadowRoot?.querySelector('button.commit')?.click();
    })()`);
    const result = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 15000;
      const t = setInterval(() => {
        const ws = document.querySelector('app-shell').shadowRoot.querySelector('chat-workspace');
        const history = ws?.shadowRoot?.querySelector('chat-history');
        if (!history) return;
        const root = history.shadowRoot;
        const scroller = root.querySelector('virtual-scroller');
        const turns = [...(scroller?.shadowRoot?.querySelectorAll('.row .turn') ?? [])];
        const text = turns
          .map((e) => (e.textContent ?? '') + ' ' + (e.querySelector('inline-edit')?.shadowRoot?.textContent ?? ''))
          .join('\\n');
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

    const regenStarted = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const history = shell.querySelector('chat-workspace')?.shadowRoot?.querySelector('chat-history');
      const root = history?.shadowRoot?.querySelector('virtual-scroller')?.shadowRoot;
      const row = [...(root?.querySelectorAll('.row .turn') ?? [])]
        .find((el) => {
          const text = (el.textContent ?? '') + ' ' +
            (el.querySelector('inline-edit')?.shadowRoot?.textContent ?? '');
          return text.includes('Pong!');
        });
      const btn = [...(row?.querySelectorAll('.actions button') ?? [])]
        .find((b) => b.textContent.trim() === 'regen');
      if (!btn) return 'no-regen';
      btn.click();
      return 'clicked';
    })()`);
    if (regenStarted !== "clicked") throw new Error("history regen: " + regenStarted);
    const regenState = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 12000;
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell').shadowRoot;
        const last = shell.querySelector('chat-workspace')?.shadowRoot
          ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
        const text = last?.shadowRoot?.textContent ?? '';
        const carousel = last?.shadowRoot?.querySelector('draft-carousel');
        if (text.includes('main') && text.includes('after #') && carousel) {
          clearInterval(t); res({ ok: true, text });
        } else if (Date.now() > deadline) {
          clearInterval(t); res({ ok: false, text });
        }
      }, 150);
    })`);
    console.log("regen-swipe", JSON.stringify({ ok: regenState.ok, text: regenState.text }));
    if (!regenState.ok) throw new Error("regenerate did not create a transient swipe box");
    const edited = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const last = shell.querySelector('chat-workspace')?.shadowRoot
        ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
      const carousel = last?.shadowRoot?.querySelector('draft-carousel');
      const editor = carousel?.shadowRoot?.querySelector('inline-edit');
      const edit = [...(editor?.shadowRoot?.querySelectorAll('button') ?? [])]
        .find((b) => b.textContent.trim() === 'edit');
      if (!edit) return 'no-inline-edit';
      edit.click();
      return 'editing';
    })()`);
    if (edited !== "editing") throw new Error("inline edit: " + edited);
    await new Promise((r) => setTimeout(r, 100));
    const savedVariant = await cdp.evaluate(`(async () => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const last = shell.querySelector('chat-workspace')?.shadowRoot
        ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
      const carousel = last?.shadowRoot?.querySelector('draft-carousel');
      const editor = carousel?.shadowRoot?.querySelector('inline-edit');
      const textarea = editor?.shadowRoot?.querySelector('textarea');
      if (!textarea) return 'no-textarea';
      textarea.value = 'Edited Pong!';
      textarea.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      const save = [...(editor.shadowRoot.querySelectorAll('button') ?? [])]
        .find((b) => b.textContent.trim() === 'save');
      save?.click();
      await new Promise((r) => setTimeout(r, 500));
      const commit = carousel?.shadowRoot?.querySelector('button.commit');
      if (!commit) return 'no-commit';
      commit.click();
      return 'committed';
    })()`);
    if (savedVariant !== "committed") throw new Error("swipe edit: " + savedVariant);
    const editedLanded = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 10000;
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell').shadowRoot;
        const root = shell.querySelector('chat-workspace')?.shadowRoot
          ?.querySelector('chat-history')?.shadowRoot
          ?.querySelector('virtual-scroller')?.shadowRoot;
        const text = [...(root?.querySelectorAll('.row .turn') ?? [])]
          .map((e) => (e.textContent ?? '') + ' ' + (e.querySelector('inline-edit')?.shadowRoot?.textContent ?? ''))
          .join('\\n');
        if (text.includes('Edited Pong!')) {
          clearInterval(t); res(true);
        } else if (Date.now() > deadline) {
          clearInterval(t); res(false);
        }
      }, 100);
    })`);
    if (!editedLanded) throw new Error("edited swipe variant did not commit to history");

    const chatSettingsOpened = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const menu = shell.querySelector('chat-menu')?.shadowRoot;
      const btn = [...(menu?.querySelectorAll('button') ?? [])].find((b) =>
        b.textContent.trim() === 'Chat settings'
      );
      if (!btn) return 'no-chat-settings-button';
      btn.click();
      return 'clicked';
    })()`);
    if (chatSettingsOpened !== "clicked") throw new Error("open chat settings: " + chatSettingsOpened);
    await new Promise((r) => setTimeout(r, 600));
    const chatSettingsState = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const panel = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings');
      if (!panel) return { error: 'no chat-settings' };
      const root = panel.shadowRoot;
      const tabs = [...(root.querySelector('ui-tabs')?.shadowRoot?.querySelectorAll('button') ?? [])]
        .map((b) => b.textContent.trim());
      return { tabs, text: root.textContent };
    })()`);
    console.log("chat-settings", JSON.stringify(chatSettingsState));
    if (chatSettingsState.error) throw new Error(chatSettingsState.error);
    if (!chatSettingsState.tabs.includes("Images") || !chatSettingsState.tabs.includes("History")) {
      throw new Error("chat settings tabs are missing");
    }
    if (chatSettingsState.text.includes("Greeting")) {
      throw new Error("chat settings still expose the greeting selector");
    }
    const imageTab = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const panel = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings');
      const tabs = panel?.shadowRoot?.querySelector('ui-tabs');
      const btn = [...(tabs?.shadowRoot?.querySelectorAll('button') ?? [])].find((b) =>
        b.textContent.trim() === 'Images'
      );
      if (!btn) return 'no-images-tab';
      btn.click();
      return 'clicked';
    })()`);
    if (imageTab !== "clicked") throw new Error(imageTab);
    await new Promise((r) => setTimeout(r, 600));
    const imagePanel = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const panel = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings');
      const images = panel?.shadowRoot?.querySelector('chat-images-panel');
      if (!images) return { error: 'no chat-images-panel' };
      return { text: images.shadowRoot.textContent };
    })()`);
    if (imagePanel.error) throw new Error(imagePanel.error);
    if (!imagePanel.text.includes("Automatic generation") || !imagePanel.text.includes("reset all to defaults")) {
      throw new Error("chat image override panel is incomplete");
    }
    const historyTab = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const panel = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings');
      const tabs = panel?.shadowRoot?.querySelector('ui-tabs');
      const btn = [...(tabs?.shadowRoot?.querySelectorAll('button') ?? [])].find((b) =>
        b.textContent.trim() === 'History'
      );
      if (!btn) return 'no-history-tab';
      btn.click();
      return 'clicked';
    })()`);
    if (historyTab !== "clicked") throw new Error(historyTab);
    await new Promise((r) => setTimeout(r, 600));
    const historyPanel = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const panel = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings');
      const history = panel?.shadowRoot?.querySelector('chat-history-panel');
      if (!history) return { error: 'no chat-history-panel' };
      return { text: history.shadowRoot.textContent };
    })()`);
    if (historyPanel.error) throw new Error(historyPanel.error);
    if (!historyPanel.text.includes("Main chat pull") || !historyPanel.text.includes("History browser pull")) {
      throw new Error("chat history override panel is incomplete");
    }
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const panel = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('chat-settings');
      panel?.shadowRoot?.querySelector('.head button')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));

    // Global → Settings → History opens the full Settings surface on History.
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const menu = shell.querySelector('chat-menu')?.shadowRoot;
      const app = menu?.querySelector('app-menu')?.shadowRoot;
      const btn = app?.querySelector('.menubar [data-menu-id="global"]');
      btn?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    const globalMenu = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const menu = shell.querySelector('chat-menu')?.shadowRoot;
      const app = menu?.querySelector('app-menu')?.shadowRoot;
      const panel = app?.querySelector('[data-panel-path="global"]');
      if (!panel) return { error: 'no global panel' };
      const direct = [...panel.children]
        .map((child) => child.querySelector('button')?.textContent?.trim() ?? '')
        .filter(Boolean);
      const settings = panel.querySelector('[data-menu-id="settings"]');
      settings?.click();
      return { direct };
    })()`);
    console.log("chat-global", JSON.stringify(globalMenu));
    if (globalMenu.error) throw new Error(globalMenu.error);
    if (globalMenu.direct.some((label) => label === 'Users')) {
      throw new Error("Users should be nested under Settings in Global");
    }
    await new Promise((r) => setTimeout(r, 300));
    const nestedSettings = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const menu = shell.querySelector('chat-menu')?.shadowRoot;
      const app = menu?.querySelector('app-menu')?.shadowRoot;
      const panel = app?.querySelector('[data-panel-path="global|settings"]');
      if (!panel) return { error: 'no nested settings panel' };
      const text = panel.textContent;
      const history = panel.querySelector('[data-menu-id="settings:history"]');
      history?.click();
      return { text };
    })()`);
    if (nestedSettings.error) throw new Error(nestedSettings.error);
    if (!nestedSettings.text.includes('Users') || !nestedSettings.text.includes('History')) {
      throw new Error("nested Settings menu is incomplete");
    }
    await new Promise((r) => setTimeout(r, 600));
    const chatSettingsHistory = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const settings = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen');
      if (!settings) return { error: 'no settings-screen' };
      return {
        history: !!settings.shadowRoot.querySelector('settings-history'),
        profile: !!settings.shadowRoot.querySelector('settings-profile'),
      };
    })()`);
    console.log("chat-settings-tab", JSON.stringify(chatSettingsHistory));
    if (chatSettingsHistory.error) throw new Error(chatSettingsHistory.error);
    if (!chatSettingsHistory.history || chatSettingsHistory.profile) {
      throw new Error("chat Global did not open Settings on History");
    }
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const settings = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen');
      settings?.shadowRoot?.querySelector('header button:last-child')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));

    const opened = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const ws = shell.querySelector('chat-workspace');
      const root = ws?.shadowRoot?.querySelector('chat-history')?.shadowRoot;
      const btn = [...(root?.querySelectorAll('.head button') ?? [])].find((b) =>
        b.textContent.trim() === 'browse'
      );
      if (!btn) return 'no-browse-button';
      btn.click();
      return 'clicked';
    })()`);
    if (opened !== "clicked") throw new Error("open history browser: " + opened);
    await new Promise((r) => setTimeout(r, 500));
    const browserState = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const browser = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('history-browser');
      if (!browser) return { error: 'no history-browser' };
      const scroller = browser.shadowRoot.querySelector('virtual-scroller');
      return { rows: scroller?.shadowRoot?.querySelectorAll('.row').length ?? 0 };
    })()`);
    console.log("history-browser", JSON.stringify(browserState));
    if (browserState.error) throw new Error(browserState.error);
    if (!browserState.rows) throw new Error("history browser loaded no turns");
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const browser = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('history-browser');
      browser?.shadowRoot?.querySelector('header button')?.click();
    })()`);

    // Native KoboldCpp connection using the client-IP endpoint mode.
    await cdp.navigate(`${APP}/default/?chat=${koboldChat.id}`);
    const koboldReady = await cdp.evaluate(`new Promise((res) => {
      const t = setInterval(() => {
        const ws = document.querySelector('app-shell')?.shadowRoot?.querySelector('chat-workspace');
        if (ws?.shadowRoot?.querySelector('prompt-bar')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 12000);
    })`);
    if (!koboldReady) throw new Error("kobold chat workspace never rendered");
    await cdp.evaluate(`(() => {
      const ws = document.querySelector('app-shell').shadowRoot.querySelector('chat-workspace');
      const bar = ws.shadowRoot.querySelector('prompt-bar');
      const textarea = bar.shadowRoot.querySelector('textarea');
      textarea.value = 'Kobold hello';
      textarea.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      bar.shadowRoot.querySelector('button').click();
    })()`);
    const koboldDraft = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 15000;
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell').shadowRoot;
        const last = shell.querySelector('chat-workspace')?.shadowRoot
          ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
        const text = last?.shadowRoot?.textContent ?? '';
        const commit = last?.shadowRoot?.querySelector('draft-carousel')
          ?.shadowRoot?.querySelector('button.commit');
        if (text.includes('main') && commit) {
          clearInterval(t); res({ ok: true, text });
        } else if (Date.now() > deadline) {
          clearInterval(t); res({ ok: false, text });
        }
      }, 150);
    })`);
    if (!koboldDraft.ok) throw new Error("kobold transient draft never appeared");
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const last = shell.querySelector('chat-workspace')?.shadowRoot
        ?.querySelector('reply-tray')?.shadowRoot?.querySelector('last-reply');
      last?.shadowRoot?.querySelector('draft-carousel')
        ?.shadowRoot?.querySelector('button.commit')?.click();
    })()`);
    const koboldResult = await cdp.evaluate(`new Promise((res) => {
      const deadline = Date.now() + 15000;
      const t = setInterval(() => {
        const ws = document.querySelector('app-shell').shadowRoot.querySelector('chat-workspace');
        const history = ws?.shadowRoot?.querySelector('chat-history');
        if (!history) return;
        const scroller = history.shadowRoot.querySelector('virtual-scroller');
        const text = [...(scroller?.shadowRoot?.querySelectorAll('.row .turn') ?? [])]
          .map((e) => (e.textContent ?? '') + ' ' + (e.querySelector('inline-edit')?.shadowRoot?.textContent ?? ''))
          .join('\\n');
        if (text.includes('Kobold Pong!')) {
          clearInterval(t); res({ ok: true, text });
        } else if (Date.now() > deadline) {
          clearInterval(t); res({ ok: false, text });
        }
      }, 150);
    })`);
    console.log("kobold-reply", JSON.stringify(koboldResult));
    if (!koboldResult.ok) throw new Error("kobold reply never landed");

    await cdp.navigate(`${APP}/default/?window=chat-lorebook&chat=${chat.id}`);
    const chatLorebookReady = await cdp.evaluate(`new Promise((res) => {
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell')?.shadowRoot;
        const lore = shell?.querySelector('chat-lorebook');
        if (lore?.shadowRoot?.querySelector('.body')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 12000);
    })`);
    if (!chatLorebookReady) throw new Error("chat lorebook popout did not render");
    const chatLorebookText = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      return shell.querySelector('chat-lorebook').shadowRoot.textContent;
    })()`);
    console.log("chat-lorebook-text", JSON.stringify(chatLorebookText.slice(0, 600)));
    if (!chatLorebookText.includes("Lorebooks")) {
      throw new Error("chat lorebook popout did not render");
    }
    if (!chatLorebookText.includes("attach user book")) {
      throw new Error("chat lorebook popout is not chat-scoped: " + chatLorebookText.slice(0, 300));
    }
    console.log("chat-lorebook-popout", JSON.stringify({ chat: chat.id }));

    console.log("REPLY UI SMOKE OK");
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error("REPLY UI SMOKE FAILED:", err.stack || err);
  process.exitCode = 1;
});
