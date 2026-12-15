// ui-cutover.md 7.3 row 18 -- root redirect.
// Pass criterion: `/` -> 302 `/default/`, query preserved.
// Handler: server/src/httpapi/static.go ServeHTTP lines 60-68 (no-store 302).
import { expect, test } from "./fixtures";

test("@smoke GET / 302s to /default/", async ({ server, request }) => {
  const res = await request.get(`${server.url}/`, {
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  expect(res.status()).toBe(302);
  expect(res.headers()["location"]).toBe("/default/");
  expect(res.headers()["cache-control"]).toBe("no-store");
});

test("@smoke GET /?x=1 302s to /default/?x=1", async ({ server, request }) => {
  const res = await request.get(`${server.url}/?x=1`, {
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  expect(res.status()).toBe(302);
  expect(res.headers()["location"]).toBe("/default/?x=1");
});
