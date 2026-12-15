// Playwright global setup (ui-cutover.md 7.2): verify the committed fixture
// hash, confirm every worker server booted on its fixture copy, and produce the
// per-fixture auth storageState once.
//
// Deviation from 7.2: Playwright starts the webServer plugin BEFORE global
// setup, and this harness passes CHRONICLES_DATA/CHRONICLES_LISTEN to per-worker
// servers through `-data`/`-listen` CLI flags. The fixture copy to each worker's
// data directory therefore happens in `e2e/workers/serve.mjs` before the server
// spawn (each worker gets a fresh copy; no fixture directory is shared), while
// global setup owns hash validation and the one-per-run auth state.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { request } from "@playwright/test";
import { serverUrlFor, WORKERS } from "./workers/ports";
import { verifyFixtureHash } from "./fixtures/hash.mjs";
import { fixtureName, loadFixtureMeta } from "./fixtures/index";

const e2eDir = dirname(fileURLToPath(import.meta.url));

export default async function globalSetup(): Promise<void> {
  const name = fixtureName();
  const fixturesDir = join(e2eDir, "fixtures");
  const check = verifyFixtureHash(fixturesDir);
  if (!check.ok) {
    throw new Error(`fixture hash check failed:\n  ${check.errors.join("\n  ")}`);
  }
  const meta = loadFixtureMeta(name);

  // Every worker server is already healthy: verify each serves a copy of this
  // fixture's primary chat (isolation is per-worker data dirs, same fixture).
  for (let index = 0; index < WORKERS; index += 1) {
    const url = serverUrlFor(index);
    const res = await fetch(`${url}/chats`);
    if (!res.ok) {
      throw new Error(`worker ${index} (${url}) /chats returned ${res.status}`);
    }
    const body = (await res.json()) as { chats?: Array<{ id?: number | string }> };
    const ids = (body.chats ?? []).map((chat) => String(chat.id ?? ""));
    if (!ids.includes(meta.chatId)) {
      throw new Error(
        `worker ${index} (${url}) is missing fixture chat ${meta.chatId}; found ${ids.join(",") || "none"}`,
      );
    }
  }

  // Auth: single mode with a passwordless user 1 autologs in, so `/auth/status`
  // reports authenticated/autologin without a login request. The produced
  // storageState therefore holds no cookies (empty origins/cookies) unless a
  // future fixture enables a password; it is still written once per fixture and
  // applied to every test context by playwright.config.ts instead of a login
  // per spec.
  const authDir = join(e2eDir, ".auth");
  mkdirSync(authDir, { recursive: true });
  const authPath = join(authDir, `${name}.json`);
  const context = await request.newContext({ baseURL: serverUrlFor(0) });
  try {
    const res = await context.get("/auth/status");
    if (!res.ok()) {
      throw new Error(`/auth/status returned ${res.status()}`);
    }
    const status = (await res.json()) as {
      mode?: string;
      setup_required?: boolean;
      authenticated?: boolean;
      autologin?: boolean;
    };
    if (!status.authenticated) {
      throw new Error(`fixture auth is not ready: ${JSON.stringify(status)}`);
    }
    if (status.setup_required) {
      throw new Error("fixture profile has no account (setup_required=true)");
    }
    await context.storageState({ path: authPath });
  } finally {
    await context.dispose();
  }
  const summary = {
    fixture: name,
    files: check.files,
    storageState: authPath,
    authMode: "single",
    autologin: true,
  };
  writeFileSync(join(authDir, `${name}.meta.json`), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(
    `[e2e] global setup ok: fixture=${name} files=${check.files} auth=${authPath} (single-mode passwordless autologin; empty cookie storageState)`,
  );
}
