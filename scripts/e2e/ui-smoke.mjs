// Browser smoke: landing, universe editor tabs, lorebook entry, save.
import { connect } from "./cdp.mjs";
import { clickMenuItem, installMenuHelpers, openMenu } from "./menu.mjs";

const APP_PORT = Number(process.env.APP_PORT || 18090);
const CDP_PORT = Number(process.env.CDP_PORT || 9226);
const APP = `http://127.0.0.1:${APP_PORT}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const cdp = await connect({ debugPort: CDP_PORT, appPort: APP_PORT });
  try {
    const ready = await cdp.evaluate(`new Promise((res) => {
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell')?.shadowRoot;
        if (shell?.querySelector('landing-menu') || shell?.querySelector('login-screen')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 10000);
    })`);
    if (!ready) throw new Error("app shell never rendered");

    const setup = await cdp.evaluate(`(() => {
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
    if (setup === "setup") {
      const afterSetup = await cdp.evaluate(`new Promise((res) => {
        const t = setInterval(() => {
          if (document.querySelector('app-shell')?.shadowRoot?.querySelector('landing-menu')) {
            clearInterval(t); res(true);
          }
        }, 100);
        setTimeout(() => { clearInterval(t); res(false); }, 10000);
      })`);
      if (!afterSetup) throw new Error("landing page did not appear after setup");
    }

    // Admin-only Users screen is reachable from Settings and shows the last-admin guard.
    await installMenuHelpers(cdp);
    const settingsDropdownOpened = await openMenu(cdp, "settings");
    if (settingsDropdownOpened !== "clicked") throw new Error("open settings dropdown: " + settingsDropdownOpened);
    await sleep(300);
    const usersOpened = await clickMenuItem(cdp, "settings", "users");
    if (usersOpened !== "clicked") throw new Error("open users: " + usersOpened);
    await sleep(600);
    const usersState = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const overlay = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('user-management');
      if (!overlay) return { error: 'no user-management' };
      const screen = overlay.shadowRoot.querySelector('settings-users');
      if (!screen) return { error: 'no settings-users' };
      return { text: screen.shadowRoot.textContent };
    })()`);
    if (usersState.error) throw new Error(usersState.error);
    if (!usersState.text.includes("last admin") || !usersState.text.includes("admin")) {
      throw new Error("user management did not show the last admin guard");
    }
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const overlay = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('user-management');
      overlay?.shadowRoot?.querySelector('header button')?.click();
    })()`);

    // Profile → Account should reflect passwordless autologin.
    const settingsOpened = await openMenu(cdp, "settings");
    if (settingsOpened !== "clicked") throw new Error("open settings: " + settingsOpened);
    await sleep(300);
    const profilePicked = await clickMenuItem(cdp, "settings", "settings:profile");
    if (profilePicked !== "clicked") throw new Error("pick settings tab: " + profilePicked);
    await sleep(600);
    const accountState = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const settings = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen');
      if (!settings) return { error: 'no settings-screen' };
      if (!settings.shadowRoot) {
        return {
          error: 'settings-screen has no shadow root',
          tag: settings.tagName,
          connected: settings.isConnected,
          cls: settings.constructor?.name,
        };
      }
      const profile = settings.shadowRoot.querySelector('settings-profile');
      if (!profile) return { error: 'no settings-profile' };
      const account = profile.shadowRoot.querySelector('settings-account');
      if (!account) return { error: 'no settings-account' };
      return { text: account.shadowRoot.textContent };
    })()`);
    if (accountState.error) throw new Error(accountState.error);
    if (!accountState.text.includes("No password is set") || !accountState.text.includes("Autologin is active")) {
      throw new Error("account settings did not show passwordless autologin");
    }
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const settings = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen');
      settings?.shadowRoot?.querySelector('header button:last-child')?.click();
    })()`);

    // Generation is a top-level menu entry; its panes open the workspace.
    const generationOpened = await openMenu(cdp, "generation");
    if (generationOpened !== "clicked") throw new Error("open generation: " + generationOpened);
    await sleep(300);
    const imagesPicked = await clickMenuItem(cdp, "generation", "settings:images");
    if (imagesPicked !== "clicked") throw new Error("pick generation pane: " + imagesPicked);
    await sleep(600);
    const imagesTab = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const settings = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen');
      if (!settings) return { error: 'no settings-screen' };
      return {
        images: !!settings.shadowRoot.querySelector('settings-images'),
        profile: !!settings.shadowRoot.querySelector('settings-profile'),
      };
    })()`);
    console.log("landing-generation-pane", JSON.stringify(imagesTab));
    if (imagesTab.error) throw new Error(imagesTab.error);
    if (!imagesTab.images || imagesTab.profile) {
      throw new Error("Generation menu did not open the Images pane");
    }
    await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const settings = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('settings-screen');
      settings?.shadowRoot?.querySelector('header button:last-child')?.click();
    })()`);

    const opened = await openMenu(cdp, "library:universes");
    if (opened !== "clicked") throw new Error("open library: " + opened);

    await sleep(1200);
    const state = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const lib = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen');
      if (!lib) return { error: 'no library-screen' };
      const unis = lib.shadowRoot.querySelector('settings-universes');
      if (!unis) return { error: 'no settings-universes' };
      const ed = unis.shadowRoot.querySelector('universe-editor');
      if (!ed) return { error: 'no universe-editor' };
      const form = ed.shadowRoot.querySelector('form.editor-form');
      if (!form) return { error: 'no editor form' };
      const name = form.querySelector('input[name=name]');
      const tabsRoot = ed.shadowRoot.querySelector('ui-tabs')?.shadowRoot;
      return {
        name: name?.value ?? null,
        nameDisabled: !!name?.disabled,
        hasActions: !!unis.shadowRoot.querySelector('.actions'),
        tabs: [...(tabsRoot?.querySelectorAll('button') ?? [])].map((b) => b.textContent.trim()),
      };
    })()`);
    console.log("editor-state", JSON.stringify(state));
    if (state.error) throw new Error(state.error);

    const openedTab = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const unis = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen').shadowRoot.querySelector('settings-universes');
      const ed = unis.shadowRoot.querySelector('universe-editor');
      for (const tabs of ed.shadowRoot.querySelectorAll('ui-tabs')) {
        const tab = [...(tabs.shadowRoot?.querySelectorAll('button') ?? [])]
          .find((b) => b.textContent.trim() === 'Lorebook');
        if (tab) {
          tab.click();
          return 'clicked';
        }
      }
      return 'no-lorebook-tab';
    })()`);
    if (openedTab !== "clicked") throw new Error(openedTab);
    await sleep(200);

    const added = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const unis = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen').shadowRoot.querySelector('settings-universes');
      const ed = unis.shadowRoot.querySelector('universe-editor');
      const tab = ed.shadowRoot.querySelector('universe-lorebook-tab');
      if (!tab) return 'no universe-lorebook-tab';
      const add = tab.shadowRoot.querySelector('.lorebook-list .block-head button');
      if (!add) return 'no add button';
      add.click();
      return 'added';
    })()`);
    if (added !== "added") throw new Error(added);
    await sleep(200);

    const entryState = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const unis = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen').shadowRoot.querySelector('settings-universes');
      const ed = unis.shadowRoot.querySelector('universe-editor');
      const tab = ed.shadowRoot.querySelector('universe-lorebook-tab');
      const entry = tab?.shadowRoot?.querySelector('lorebook-entry-editor');
      if (!entry) return { error: 'no lorebook-entry-editor' };
      return {
        panel: !!tab.shadowRoot.querySelector('pick-panel'),
        rows: tab.shadowRoot.querySelector('pick-panel')?.shadowRoot?.querySelectorAll('.row').length ?? 0,
        nameValue: entry.shadowRoot.querySelector('input')?.value ?? null,
      };
    })()`);
    console.log("lorebook-state", JSON.stringify(entryState));
    if (entryState.error) throw new Error(entryState.error);

    const saved = await cdp.evaluate(`(async () => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const unis = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen').shadowRoot.querySelector('settings-universes');
      const ed = unis.shadowRoot.querySelector('universe-editor');
      const form = ed.shadowRoot.querySelector('form.editor-form');
      const note = form.querySelector('input[name=note]');
      if (!note) return { error: 'no note input' };
      note.value = 'phase3-smoke';
      note.dispatchEvent(new Event('input', { bubbles: true }));
      const entry = ed.shadowRoot.querySelector('universe-lorebook-tab')?.shadowRoot?.querySelector('lorebook-entry-editor');
      const description = entry?.shadowRoot?.querySelector('textarea');
      if (description) {
        description.value = 'Smoke entry description.';
        description.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      }
      await new Promise((r) => setTimeout(r, 100));
      const btn = form.querySelector('button[type=submit]');
      if (!btn) return { error: 'no submit button' };
      btn.click();
      await new Promise((r) => setTimeout(r, 1500));
      return { ok: true };
    })()`);
    if (saved.error) throw new Error(saved.error);

    // Universe names carry the identity prefix (7L7_CYOA), so resolve the key
    // from the list instead of assuming the display name.
    const listRes = await fetch(APP + "/universes");
    const list = await listRes.json();
    const key = (list.universes ?? []).map((u) => u.name).find((name) => name.endsWith("CYOA"));
    if (!key) throw new Error("CYOA universe missing from the library list");
    const cardRes = await fetch(APP + "/universes/" + encodeURIComponent(key));
    const card = await cardRes.json();
    console.log("saved", JSON.stringify({ key, note: card.note, entries: Object.keys(card.lorebook ?? {}) }));
    if (card.note !== "phase3-smoke") throw new Error("universe note was not saved");
    if (!Object.keys(card.lorebook ?? {}).includes("entry")) throw new Error("lorebook entry was not saved");

    await cdp.navigate(`${APP}/default/?window=debug`);
    const debugReady = await cdp.evaluate(`new Promise((res) => {
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell')?.shadowRoot;
        const screen = shell?.querySelector('debug-screen');
        if (screen?.shadowRoot?.querySelector('settings-debug')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 10000);
    })`);
    if (!debugReady) throw new Error("debug popout did not render");
    const debugText = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      return shell.querySelector('debug-screen').shadowRoot.querySelector('settings-debug').shadowRoot.textContent;
    })()`);
    if (!debugText.includes("Payload") || !debugText.includes("Connection checks")) {
      throw new Error("debug popout is incomplete");
    }

    await cdp.navigate(`${APP}/default/?window=global-lorebook`);
    const lorebookReady = await cdp.evaluate(`new Promise((res) => {
      const t = setInterval(() => {
        const shell = document.querySelector('app-shell')?.shadowRoot;
        const lore = shell?.querySelector('chat-lorebook');
        if (lore?.shadowRoot?.querySelector('.body')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 10000);
    })`);
    if (!lorebookReady) throw new Error("global lorebook popout did not render");
    const lorebookText = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      return shell.querySelector('chat-lorebook').shadowRoot.textContent;
    })()`);
    if (!lorebookText.includes("Lorebooks") || !lorebookText.includes("Books")) {
      throw new Error("global lorebook popout is incomplete");
    }
    console.log("window-popouts", JSON.stringify({ debug: true, globalLorebook: true }));

    console.log("UI SMOKE OK");
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error("UI SMOKE FAILED:", err.stack || err);
  process.exitCode = 1;
});
