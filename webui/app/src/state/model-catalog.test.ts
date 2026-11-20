import { beforeEach, describe, expect, it, vi } from "vitest";
import { ModelCatalog } from "./model-catalog";

const mocks = vi.hoisted(() => ({
  apis: vi.fn(),
  conns: vi.fn(),
}));

vi.mock("../api/client", () => ({
  api: {
    apis: { models: mocks.apis },
    connections: { models: mocks.conns },
  },
}));

describe("model catalog", () => {
  beforeEach(() => {
    mocks.apis.mockReset();
    mocks.conns.mockReset();
  });

  it("caches one pull per api and connection type", async () => {
    mocks.apis.mockResolvedValue({ models: [{ id: "a" }, { id: "b" }] });
    const changed = vi.fn();
    const catalog = new ModelCatalog(changed);

    await catalog.loadAPI(1, false, "chat");
    await catalog.loadAPI(1, false, "chat");
    expect(mocks.apis).toHaveBeenCalledTimes(1);
    expect(catalog.models.map((m) => m.id)).toEqual(["a", "b"]);
    expect(catalog.apiId).toBe(1);
    expect(catalog.loading).toBe(false);

    await catalog.loadAPI(1, false, "image");
    expect(mocks.apis).toHaveBeenCalledTimes(2);

    await catalog.loadAPI(1, true, "image");
    expect(mocks.apis).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("records the resolved path and the show-all flag", async () => {
    mocks.apis.mockResolvedValue({
      models: [{ id: "a" }],
      models_path: "/api/v1/models?detailed=true",
      filtered: true,
    });
    const catalog = new ModelCatalog();

    await catalog.loadAPI(1, true, "image");
    expect(catalog.modelsPath).toBe("/api/v1/models?detailed=true");
    expect(catalog.filtered).toBe(true);
    expect(mocks.apis).toHaveBeenCalledWith(1, "image", false);

    mocks.apis.mockResolvedValue({ models: [{ id: "b" }], models_path: "/models", filtered: false });
    await catalog.loadAPI(1, true, "image", true);
    expect(mocks.apis).toHaveBeenCalledWith(1, "image", true);
    expect(catalog.filtered).toBe(false);

    // The escape hatch is part of the cache key.
    mocks.apis.mockClear();
    await catalog.loadAPI(1, false, "image", false);
    expect(mocks.apis).toHaveBeenCalledTimes(1);
  });

  it("records a failed pull against its target", async () => {
    mocks.apis.mockRejectedValue(new Error("boom"));
    const catalog = new ModelCatalog();

    await catalog.loadAPI(7, true, "chat");
    expect(catalog.models).toEqual([]);
    expect(catalog.error).toBe("boom");
    expect(catalog.apiId).toBe(7);
    expect(catalog.loading).toBe(false);
  });

  it("switches the cached target when a connection is loaded", async () => {
    mocks.apis.mockResolvedValue({ models: [{ id: "api" }] });
    mocks.conns.mockResolvedValue({ models: [{ id: "conn" }] });
    const catalog = new ModelCatalog();

    await catalog.loadAPI(2, true);
    expect(catalog.apiId).toBe(2);

    await catalog.loadConnection(5, true);
    expect(catalog.connectionId).toBe(5);
    expect(catalog.apiId).toBe(0);
    expect(catalog.models.map((m) => m.id)).toEqual(["conn"]);

    catalog.reset();
    expect(catalog.models).toEqual([]);
    expect(catalog.connectionId).toBe(0);
  });

  it("ignores a missing id", async () => {
    const catalog = new ModelCatalog();
    await catalog.loadAPI(0);
    await catalog.loadConnection(0);
    expect(mocks.apis).not.toHaveBeenCalled();
    expect(mocks.conns).not.toHaveBeenCalled();
  });
});
