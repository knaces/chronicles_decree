// Browser smoke: landing, universe editor tabs, lorebook entry, save.
import { connect } from "./cdp.mjs";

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
        if (document.querySelector('app-shell')?.shadowRoot?.querySelector('landing-menu')) {
          clearInterval(t); res(true);
        }
      }, 100);
      setTimeout(() => { clearInterval(t); res(false); }, 10000);
    })`);
    if (!ready) throw new Error("landing page never rendered");

    const opened = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const menu = shell.querySelector('landing-menu').shadowRoot;
      const btn = [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Universes');
      if (!btn) return 'no-universes-button';
      btn.click();
      return 'clicked';
    })()`);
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
      return {
        name: name?.value ?? null,
        nameDisabled: !!name?.disabled,
        hasActions: !!unis.shadowRoot.querySelector('.actions'),
        tabs: [...ed.shadowRoot.querySelectorAll('.tabs button')].map((b) => b.textContent.trim()),
      };
    })()`);
    console.log("editor-state", JSON.stringify(state));
    if (state.error) throw new Error(state.error);

    const openedTab = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const unis = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen').shadowRoot.querySelector('settings-universes');
      const ed = unis.shadowRoot.querySelector('universe-editor');
      const tab = [...ed.shadowRoot.querySelectorAll('.tabs button')].find((b) => b.textContent.trim() === 'Lorebook');
      if (!tab) return 'no-lorebook-tab';
      tab.click();
      return 'clicked';
    })()`);
    if (openedTab !== "clicked") throw new Error(openedTab);
    await sleep(200);

    const added = await cdp.evaluate(`(() => {
      const shell = document.querySelector('app-shell').shadowRoot;
      const unis = shell.querySelector('app-overlays')?.shadowRoot?.querySelector('library-screen').shadowRoot.querySelector('settings-universes');
      const ed = unis.shadowRoot.querySelector('universe-editor');
      const tab = ed.shadowRoot.querySelector('universe-lorebook-tab');
      if (!tab) return 'no universe-lorebook-tab';
      const add = tab.shadowRoot.querySelector('.block-head button');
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
      const entry = tab.shadowRoot.querySelector('lorebook-entry-editor');
      if (!entry) return { error: 'no lorebook-entry-editor' };
      return {
        rows: tab.shadowRoot.querySelectorAll('.lorebook-row').length,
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
      const res = await fetch('/universes/CYOA');
      const card = await res.json();
      return { note: card.note, entries: Object.keys(card.lorebook ?? {}) };
    })()`);
    console.log("saved", JSON.stringify(saved));
    if (saved.error) throw new Error(saved.error);
    if (saved.note !== "phase3-smoke") throw new Error("universe note was not saved");
    if (!saved.entries.includes("entry")) throw new Error("lorebook entry was not saved");

    console.log("UI SMOKE OK");
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error("UI SMOKE FAILED:", err.stack || err);
  process.exitCode = 1;
});
