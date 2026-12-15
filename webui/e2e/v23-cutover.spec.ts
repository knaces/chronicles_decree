// ui-cutover.md 7.3 row 21 -- v23 cutover.
// Pass criterion: `cutover` fixture: rows relabelled to `default`; archival
// `classic` rows untouched and unread; `user.config.ui`/`layout` gone.
//
// PHASE 3 GATE: the server has no profile v23 migration yet (ui-cutover.md
// sec. 12). The assertions below are the post-v23 contract; each test is marked
// `test.fail` with the PHASE 3 annotation so the Phase 2 run stays green and
// the Phase 3 gate goes red the moment the migration lands (unexpected pass).
//
// Fixture rows (webui/e2e/fixtures/build.ts seedCutover):
//   react   theme dark/comfortable, layout wide 260/300, tabs seeded=true,
//           windows empty, prefs safeMode=false
//   default preview light/compact, layout wide 280/320, tabs seeded=false
//   classic theme contrast/spacious, layout wide 240/280, tabs seeded=true,
//           prefs safeMode=true
//   user.config.ui / user.config.layout present
// Expected after v23: step 1 (default -> classic, no overwrite) conflicts
// because both ids hold rows, so it is skipped; step 3 (react -> default,
// overwrite) replaces default with react's rows and removes react; classic is
// retained untouched; config.ui/layout are deleted.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { gotoReady, skipUnlessFixture } from "./lib/harness";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("cutover");
});

const PHASE3_REASON =
  "PHASE 3: profile v23 not implemented yet (ui-cutover.md sec. 12); Phase 3 gate";

const EXPECTED_ROW_KEYS = [
  "layout/shell",
  "prefs/safeMode",
  "tabs/rails",
  "theme/active",
  "windows/popouts",
  "windows/registry",
] as const;

const REACT_THEME = {
  activeId: "default",
  themes: [
    {
      id: "default",
      name: "Default",
      config: { colorScheme: "dark", sizePreset: "comfortable" },
    },
  ],
};

const CLASSIC_THEME = {
  activeId: "classic",
  themes: [
    {
      id: "classic",
      name: "Classic",
      config: { colorScheme: "contrast", sizePreset: "spacious" },
    },
  ],
};

function emptyTabsRails(seeded: boolean): Record<string, unknown> {
  return {
    rails: {
      left: { order: [], active: null, pinned: [] },
      right: { order: [], active: null, pinned: [] },
    },
    seeded,
  };
}

interface IndexRow {
  namespace: string;
  key: string;
  scope: string;
}

async function indexRows(server: E2EServer, uiId: string): Promise<IndexRow[]> {
  const res = await fetch(`${server.url}/ui-state/${encodeURIComponent(uiId)}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GET /ui-state/${uiId}: HTTP ${res.status}`);
  const body = (await res.json()) as { rows?: IndexRow[] };
  return Array.isArray(body.rows) ? body.rows : [];
}

async function getRow(
  server: E2EServer,
  uiId: string,
  namespace: string,
  key: string,
): Promise<unknown> {
  const url =
    `${server.url}/ui-state/${encodeURIComponent(uiId)}/${encodeURIComponent(namespace)}/` +
    `${encodeURIComponent(key)}?scope=ui`;
  const res = await fetch(url);
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  const body = (await res.json()) as { value?: unknown };
  return body.value;
}

async function bootCutoverApp(page: Page, server: E2EServer): Promise<void> {
  await gotoReady(page, server.uiUrl(""));
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
}

test("v23 relabels react rows to default and removes the react id", async ({
  page,
  server,
}) => {
  // PHASE 3 GATE
  test.fail(true, PHASE3_REASON);
  await bootCutoverApp(page, server);

  const reactRows = await indexRows(server, "react");
  expect(reactRows, "react rows are relabelled away").toEqual([]);

  const defaultRows = await indexRows(server, "default");
  const keys = defaultRows
    .filter((row) => row.scope === "ui")
    .map((row) => `${row.namespace}/${row.key}`)
    .sort();
  expect(keys).toEqual([...EXPECTED_ROW_KEYS].sort());
});

test("v23 leaves default holding react's previous values", async ({ page, server }) => {
  // PHASE 3 GATE
  test.fail(true, PHASE3_REASON);
  await bootCutoverApp(page, server);

  expect(await getRow(server, "default", "theme", "active")).toEqual(REACT_THEME);
  expect(await getRow(server, "default", "layout", "shell")).toEqual({
    lastClass: "wide",
    wide: { left: 260, right: 300 },
  });
  expect(await getRow(server, "default", "tabs", "rails")).toEqual(emptyTabsRails(true));
  expect(await getRow(server, "default", "windows", "registry")).toEqual({
    open: [],
    host: {},
  });
  expect(await getRow(server, "default", "windows", "popouts")).toEqual({ byKey: {} });
  expect(await getRow(server, "default", "prefs", "safeMode")).toBe(false);
  expect(await indexRows(server, "react")).toEqual([]);
});

test("v23 keeps archival classic rows untouched and the app never reads them", async ({
  page,
  server,
}) => {
  // PHASE 3 GATE
  test.fail(true, PHASE3_REASON);
  const classicRequests: string[] = [];
  page.on("request", (request) => {
    try {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/ui-state/classic")) classicRequests.push(url.pathname);
    } catch {
      // ignore unparsable request URLs
    }
  });
  await bootCutoverApp(page, server);

  // Classic remains byte-for-byte the fixture's archival snapshot.
  expect(await getRow(server, "classic", "theme", "active")).toEqual(CLASSIC_THEME);
  expect(await getRow(server, "classic", "layout", "shell")).toEqual({
    lastClass: "wide",
    wide: { left: 240, right: 280 },
  });
  expect(await getRow(server, "classic", "tabs", "rails")).toEqual(emptyTabsRails(true));
  expect(await getRow(server, "classic", "windows", "registry")).toEqual({
    open: [],
    host: {},
  });
  expect(await getRow(server, "classic", "windows", "popouts")).toEqual({ byKey: {} });
  expect(await getRow(server, "classic", "prefs", "safeMode")).toBe(true);
  const classicRows = await indexRows(server, "classic");
  expect(classicRows.length).toBe(6);

  // Post-v23 the default id holds react's rows, not the archival classic ones.
  expect(await getRow(server, "default", "theme", "active")).toEqual(REACT_THEME);
  expect(classicRequests).toEqual([]);
});

test("v23 deletes user.config.ui and user.config.layout while keeping other domains", async ({
  page,
  server,
}) => {
  // PHASE 3 GATE
  test.fail(true, PHASE3_REASON);
  await bootCutoverApp(page, server);

  const res = await fetch(`${server.url}/user`);
  expect(res.status).toBe(200);
  const profile = (await res.json()) as {
    name?: string;
    config?: Record<string, unknown>;
  };
  expect(profile.name).toBe("E2E");
  const config = profile.config ?? {};
  expect(config).not.toHaveProperty("ui");
  expect(config).not.toHaveProperty("layout");
  // Other config domains are untouched by the retirement.
  expect(config).toHaveProperty("image");
});
