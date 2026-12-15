// Navigator projections (ui-collections-guided.md 6.2, 11.2). Pure helpers:
// typed keys, the three row contracts, filtering/sorting, and the cache-section
// projection. No DOM, no fetch.

import { describe, expect, it } from "vitest";
import { CONNECTION_TYPES } from "../../../api/entities";
import type { API, CacheGroup, Connection } from "../../../api/entities";
import { cacheMembership, cacheSections, groupCaption, useCacheGroups } from "./cache-grouping";
import { CONNECTION_TYPE_OPTIONS } from "../../options";
import {
  API_SORTS,
  CACHE_HEADER_HEIGHT,
  CONNECTION_SORTS,
  NEW_SELECTION,
  ROW_HEIGHT,
  SECRET_SORTS,
  apiRow,
  connectionRow,
  filterActive,
  filterApiRows,
  filterConnectionRows,
  filterSecretRows,
  isCreateKey,
  rowKey,
  secretRow,
  selectionId,
  selectionKind,
  sortConnectionRows,
  sortSecretRows,
} from "./rows";

const API_ROW: API = {
  id: 3,
  name: "OpenRouter",
  connection: "https://openrouter.ai/api/v1",
  protocol: "openrouter",
};

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: 1,
    type: "chat",
    name: "Claude",
    api_id: 3,
    config: { model: "anthropic/claude" },
    ...overrides,
  };
}

const GROUP: CacheGroup = {
  key: "g1",
  endpoint: "https://openrouter.ai/api/v1",
  provider: "anthropic",
  model: "anthropic/claude",
  variants: [
    {
      key: "v1",
      label: "standard",
      connections: [{ id: 1, name: "Claude", type: "chat" }],
    },
    {
      key: "v2",
      label: "reasoning",
      connections: [{ id: 2, name: "Claude reasoning", type: "chat" }],
    },
  ],
};

describe("connection rows", () => {
  it("keeps the three heights and the cache header height from 6.2", () => {
    expect(ROW_HEIGHT).toEqual({ secret: 56, api: 56, connection: 60 });
    expect(CACHE_HEADER_HEIGHT).toBe(60);
  });

  it("builds the typed keys, including the create rows", () => {
    expect(rowKey("secret", "alpha")).toBe("secret:alpha");
    expect(rowKey("api", 3)).toBe("api:3");
    expect(rowKey("connection", 7)).toBe("connection:7");
    expect(NEW_SELECTION).toEqual({
      secret: "secret:new",
      api: "api:new",
      connection: "connection:new",
    });
    expect(isCreateKey("connection:new")).toBe(true);
    expect(isCreateKey("connection:1")).toBe(false);
    expect(selectionKind("secret:alpha")).toBe("secret");
    expect(selectionKind("api:3")).toBe("api");
    expect(selectionKind("user:1")).toBeNull();
    expect(selectionId("secret:7L7_alpha")).toBe("7L7_alpha");
  });

  it("renders the secret contract: name, account / in use / write-only", () => {
    const row = secretRow({ name: "openai", account: "work" }, true);
    expect(row).toMatchObject({ key: "secret:openai", name: "openai", account: "work" });
    expect(row.meta).toBe("work / in use");
    expect(secretRow({ name: "bare", account: "" }, false).meta).toBe(
      "no account / write-only",
    );
  });

  it("renders the API contract: name or protocol API, protocol / id / endpoint / count", () => {
    expect(apiRow(API_ROW, 2)).toMatchObject({ key: "api:3", title: "OpenRouter" });
    expect(apiRow(API_ROW, 2).meta).toBe(
      "openrouter / #3 / https://openrouter.ai/api/v1 / 2 connection(s)",
    );
    expect(apiRow({ ...API_ROW, name: "" }, 0).title).toBe("openrouter API");
  });

  it("renders the connection contract: name, API label / model, type + default", () => {
    const row = connectionRow(connection(), {
      api: "OpenRouter / openrouter #3",
      isDefault: true,
    });
    expect(row.title).toBe("Claude");
    expect(row.meta).toBe("OpenRouter / openrouter #3 / anthropic/claude");
    expect(row.badges).toEqual(["chat", "default"]);
    const plain = connectionRow(connection({ config: { model: "" } }), {
      api: "api",
      isDefault: false,
    });
    expect(plain.meta).toBe("api / no model");
    expect(plain.badges).toEqual(["chat"]);
  });

  it("filters and sorts each panel", () => {
    const secrets = [
      secretRow({ name: "zeta", account: "b" }, false),
      secretRow({ name: "alpha", account: "a" }, true),
    ];
    expect(filterSecretRows(secrets, "alp").map((row) => row.name)).toEqual(["alpha"]);
    expect(sortSecretRows(secrets, "name").map((row) => row.name)).toEqual(["alpha", "zeta"]);
    expect(sortSecretRows(secrets, "account").map((row) => row.name)).toEqual(["alpha", "zeta"]);

    const apis = [apiRow(API_ROW, 1), apiRow({ ...API_ROW, id: 4, name: "Local", protocol: "openai" }, 0)];
    expect(filterApiRows(apis, "openai").map((row) => row.id)).toEqual([4]);
    expect(API_SORTS.map((option) => option.id)).toEqual(["name", "protocol"]);

    const rows = [
      connectionRow(connection({ type: "image", name: "Img" }), { api: "a", isDefault: false }),
      connectionRow(connection({ type: "chat", name: "Chat" }), { api: "a", isDefault: false }),
    ];
    expect(filterConnectionRows(rows, "", "chat").map((row) => row.title)).toEqual(["Chat"]);
    expect(sortConnectionRows(rows, "name").map((row) => row.title)).toEqual(["Chat", "Img"]);
    expect(CONNECTION_SORTS).toHaveLength(2);
    expect(SECRET_SORTS).toHaveLength(2);
    expect(filterActive(" ", "")).toBe(false);
    expect(filterActive("", "chat")).toBe(true);
  });
});

describe("cache grouping", () => {
  it("locates a membership and marks the selected variant", () => {
    expect(cacheMembership([GROUP], 2)?.variant.key).toBe("v2");
    expect(cacheMembership([GROUP], 9)).toBeUndefined();
    expect(cacheMembership([GROUP], null)).toBeUndefined();
  });

  it("projects group and variant headers with non-selectable members", () => {
    const rows = [
      connectionRow(connection({ id: 1, name: "Claude" }), { api: "a", isDefault: true }),
      connectionRow(connection({ id: 2, name: "Claude reasoning" }), { api: "a", isDefault: false }),
    ];
    const sections = cacheSections(rows, [GROUP], 1);
    const kinds = sections.map((section) => section.kind);
    expect(kinds).toEqual(["group", "variant", "member", "variant", "member"]);
    const first = sections[2];
    if (first.kind !== "member") throw new Error("expected a member");
    expect(first.row.badges).toEqual(["default", "same-cache"]);
    expect(first.row.meta.startsWith("chat / ")).toBe(true);
    const second = sections[4];
    if (second.kind !== "member") throw new Error("expected a member");
    expect(second.row.badges).toEqual(["separate-cache"]);
    expect(groupCaption(GROUP)).toBe(
      "anthropic/claude / anthropic / https://openrouter.ai/api/v1",
    );
  });

  it("keeps filtered-out groups out and ungrouped rows visible", () => {
    const rows = [
      connectionRow(connection({ id: 2, name: "Claude reasoning" }), { api: "a", isDefault: false }),
      connectionRow(connection({ id: 5, name: "Unlisted" }), { api: "a", isDefault: false }),
    ];
    const sections = cacheSections(rows, [GROUP], null);
    const headers = sections.filter((section) => section.kind === "group");
    expect(headers.map((header) => (header.kind === "group" ? header.key : ""))).toEqual([
      "g1",
      "ungrouped",
    ]);
    const members = sections.filter((section) => section.kind === "member");
    expect(members).toHaveLength(2);
  });

  it("exposes the groups hook result shape", () => {
    expect(typeof useCacheGroups).toBe("function");
  });
});

describe("option vocabulary", () => {
  it("keeps the display order in sync with the wire connection types", () => {
    expect(CONNECTION_TYPE_OPTIONS.map((option) => option.value)).toEqual([
      ...CONNECTION_TYPES,
    ]);
  });
});
