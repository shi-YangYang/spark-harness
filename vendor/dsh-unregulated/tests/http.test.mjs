import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installHttp, isJson, isOwnerPeer, routeHandlers, ROUTES, ROUTE_AUTH, sameOrigin } from "../lib/http.js";

function request(overrides = {}) {
  return { method: "GET", headers: {}, ...overrides };
}

function response() {
  return {
    status: 0,
    headers: null,
    body: "",
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = String(body || "");
    },
  };
}

function actions() {
  const calls = [];
  return {
    calls,
    readState: async () => {
      calls.push("state");
      return { ok: true, marker: "state" };
    },
    activate: async () => {
      calls.push("activate");
      return { ok: true, marker: "activate" };
    },
    restore: async () => {
      calls.push("restore");
      return { ok: true, marker: "restore" };
    },
    deactivate: async () => {
      calls.push("deactivate");
      return { ok: true, marker: "deactivate" };
    },
    readLogs: async (options) => {
      calls.push(["readLogs", options]);
      return { ok: true, marker: "logs" };
    },
    checkUpdate: async (options) => {
      calls.push(["checkUpdate", options]);
      return { ok: true, marker: "update" };
    },
  };
}

function route(routes, path) {
  const found = routes.find((entry) => entry.path === path);
  assert.ok(found, `route ${path} is registered`);
  return found;
}

/** The Peer the Web server admits for this machine's own page (0.3.0 `Principal`). */
const OWNER = { id: "peer-owner", principal: { kind: "owner" } };
/** A Peer that presented a credential but does not own this machine. */
const STRANGER = { id: "peer-stranger", principal: { kind: "guest" } };

/**
 * Dispatch one request as the Web server would: through the route's handler.
 * A rest parameter keeps an explicit `undefined` (no admission at all) distinct
 * from an omitted argument (the owner Peer).
 */
function dispatch(routes, path, req, res, ...peer) {
  return route(routes, path).handler(req, res, ...(peer.length > 0 ? peer : [OWNER]));
}

const PORT = "127.0.0.1:61006";
/** The desktop shell deletes host/origin/sec-fetch-site; the wire still carries Host. */
const LOOPBACK = { host: PORT };
const SAME_ORIGIN = { "sec-fetch-site": "same-origin", ...LOOPBACK };
const JSON_HEADERS = { "content-type": "application/json", ...SAME_ORIGIN };

test("the six routes keep their paths and methods", () => {
  const routes = routeHandlers({}, actions());
  assert.deepEqual(routes.map((entry) => [entry.path, entry.method]), [
    [ROUTES.state, "GET"],
    [ROUTES.activate, "POST"],
    [ROUTES.restore, "POST"],
    [ROUTES.deactivate, "POST"],
    [ROUTES.logs, "GET"],
    [ROUTES.update, "GET"],
  ]);
});

test("every route requires an authenticated Peer", () => {
  const routes = routeHandlers({}, actions());
  assert.equal(ROUTE_AUTH, "required", "the policy names the 0.3.0 default explicitly");
  for (const entry of routes) {
    assert.equal(entry.auth, ROUTE_AUTH, `${entry.path} declares its admission policy`);
  }
});

test("only the owner Peer may drive the bridge", () => {
  assert.equal(isOwnerPeer(OWNER), true);
  assert.equal(isOwnerPeer(STRANGER), false);
  assert.equal(isOwnerPeer({ principal: {} }), false);
  assert.equal(isOwnerPeer(undefined), false, "a call outside HTTP dispatch is not an admitted Peer");
});

test("a request without an admitted Peer never reaches the operation", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  for (const peer of [undefined, STRANGER]) {
    const res = response();
    await dispatch(routes, ROUTES.state, request({ headers: SAME_ORIGIN }), res, peer);
    assert.equal(res.status, 403);
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: "owner access required" });
  }
  const post = response();
  await dispatch(routes, ROUTES.activate, request({ method: "POST", headers: JSON_HEADERS }), post, undefined);
  assert.equal(post.status, 403, "a mutating route is refused before its method check");
  assert.deepEqual(stub.calls, [], "the refusals never reach the operation");
});

test("the logs route passes the requested line count through", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  const res = response();
  await dispatch(routes, ROUTES.logs, request({ url: `${ROUTES.logs}?lines=200`, headers: SAME_ORIGIN }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, marker: "logs" });
  assert.deepEqual(stub.calls, [["readLogs", { lines: "200" }]]);

  const bare = response();
  await dispatch(routes, ROUTES.logs, request({ url: ROUTES.logs, headers: SAME_ORIGIN }), bare);
  assert.deepEqual(stub.calls.at(-1), ["readLogs", { lines: "" }], "no query means the default tail");
});

test("the update route hands the configured feed to the checker", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub, { updateUrl: "https://example.test/latest.json" });
  const res = response();
  await dispatch(routes, ROUTES.update, request({ headers: SAME_ORIGIN }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, marker: "update" });
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(stub.calls, [["checkUpdate", { updateUrl: "https://example.test/latest.json", current: version }]]);
});

test("the deactivate route takes a JSON POST and refuses everything else", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);

  const ok = response();
  await dispatch(routes, ROUTES.deactivate, request({ method: "POST", headers: JSON_HEADERS }), ok);
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { ok: true, marker: "deactivate" });
  assert.deepEqual(stub.calls, ["deactivate"]);

  const wrongMethod = response();
  await dispatch(routes, ROUTES.deactivate, request({ method: "GET", headers: SAME_ORIGIN }), wrongMethod);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, "POST");

  const wrongType = response();
  await dispatch(routes, ROUTES.deactivate, request({ method: "POST", headers: SAME_ORIGIN }), wrongType);
  assert.equal(wrongType.status, 415);

  const crossSite = response();
  await dispatch(
    routes,
    ROUTES.deactivate,
    request({ method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "cross-site", ...LOOPBACK } }),
    crossSite,
  );
  assert.equal(crossSite.status, 403);
  assert.deepEqual(stub.calls, ["deactivate"], "the refusals never reach the operation");
});

test("the read-only routes refuse a wrong method and a cross-site request", async () => {
  for (const path of [ROUTES.logs, ROUTES.update]) {
    const stub = actions();
    const routes = routeHandlers({}, stub);
    const wrongMethod = response();
    await dispatch(routes, path, request({ method: "POST", headers: SAME_ORIGIN }), wrongMethod);
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.allow, "GET");

    const crossSite = response();
    await dispatch(routes, path, request({ headers: { "sec-fetch-site": "cross-site", ...LOOPBACK } }), crossSite);
    assert.equal(crossSite.status, 403);
    assert.deepEqual(stub.calls, [], `${path} refuses before the operation runs`);
  }
});

test("a cross-site request is refused before the operation runs", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  for (const site of ["cross-site", "same-site"]) {
    const res = response();
    await dispatch(routes, ROUTES.state, request({ headers: { "sec-fetch-site": site, ...LOOPBACK } }), res);
    assert.equal(res.status, 403);
    assert.match(res.body, /cross-origin blocked/);
  }
  assert.deepEqual(stub.calls, []);
});

test("the desktop shell request carries no origin headers and still reaches the operation", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  const res = response();
  await dispatch(routes, ROUTES.state, request({ headers: { accept: "application/json", ...LOOPBACK } }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, marker: "state" });
  assert.deepEqual(stub.calls, ["state"]);
});

test("the shell origin is accepted even without a Host header", async () => {
  const res = response();
  const routes = routeHandlers({}, actions());
  await dispatch(routes, ROUTES.state, request({ headers: { origin: "dsh-app://app" } }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, marker: "state" });
});

test("a request without an origin header and with a foreign host is refused", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  const res = response();
  await dispatch(routes, ROUTES.state, request({ headers: { host: "evil.example" } }), res);
  assert.equal(res.status, 403);
  assert.match(res.body, /cross-origin blocked/);
  assert.deepEqual(stub.calls, []);
});

test("a request that names only sec-fetch-site: same-origin is accepted over a loopback host", async () => {
  const res = response();
  const routes = routeHandlers({}, actions());
  await dispatch(routes, ROUTES.state, request({ headers: { "sec-fetch-site": "same-origin", ...LOOPBACK } }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, marker: "state" });
});

test("a navigation header is not treated as cross-site", async () => {
  const res = response();
  const routes = routeHandlers({}, actions());
  await dispatch(routes, ROUTES.state, request({ headers: { "sec-fetch-site": "none", ...LOOPBACK } }), res);
  assert.equal(res.status, 200);
});

test("an origin naming another host is refused", async () => {
  const res = response();
  const routes = routeHandlers({}, actions());
  await dispatch(
    routes,
    ROUTES.state,
    request({ headers: { "sec-fetch-site": "same-origin", origin: "http://evil.example", host: PORT } }),
    res,
  );
  assert.equal(res.status, 403);
});

test("a same-origin request runs the operation", async () => {
  const res = response();
  const routes = routeHandlers({}, actions());
  await dispatch(
    routes,
    ROUTES.state,
    request({ headers: { "sec-fetch-site": "same-origin", origin: `http://${PORT}`, host: PORT } }),
    res,
  );
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, marker: "state" });
  assert.equal(res.headers["cache-control"], "no-store");
});

test("a POST without a JSON content type is refused", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  for (const headers of [{ ...SAME_ORIGIN }, { "content-type": "text/plain", ...SAME_ORIGIN }]) {
    const res = response();
    await dispatch(routes, ROUTES.activate, request({ method: "POST", headers }), res);
    assert.equal(res.status, 415);
  }
  assert.deepEqual(stub.calls, []);
});

test("a JSON POST reaches the operation", async () => {
  const stub = actions();
  const routes = routeHandlers({}, stub);
  const activate = response();
  await dispatch(routes, ROUTES.activate, request({ method: "POST", headers: JSON_HEADERS }), activate);
  assert.equal(activate.status, 200);
  assert.deepEqual(JSON.parse(activate.body), { ok: true, marker: "activate" });

  const restore = response();
  await dispatch(routes, ROUTES.restore, request({ method: "POST", headers: JSON_HEADERS }), restore);
  assert.deepEqual(JSON.parse(restore.body), { ok: true, marker: "restore" });
  assert.deepEqual(stub.calls, ["activate", "restore"]);
});

test("a wrong method answers 405 with the allowed one", async () => {
  const res = response();
  const routes = routeHandlers({}, actions());
  await dispatch(routes, ROUTES.state, request({ method: "DELETE", headers: SAME_ORIGIN }), res);
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, "GET");
});

test("a throwing operation answers 500 with its reason", async () => {
  const routes = routeHandlers({}, {
    readState: async () => {
      throw new Error("probe failed");
    },
    activate: async () => ({}),
    restore: async () => ({}),
  });
  const res = response();
  await dispatch(routes, ROUTES.state, request({ headers: SAME_ORIGIN }), res);
  assert.equal(res.status, 500);
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: "probe failed" });
});

test("installHttp registers the routes on the injected web server and disposes them", () => {
  const registered = [];
  const disposed = [];
  const ctx = {
    inject(services, callback) {
      assert.deepEqual(services, ["webServer"]);
      let cleanup = () => {};
      callback({
        effect(factory) {
          cleanup = factory();
          return cleanup;
        },
        webServer: {
          register(entry) {
            registered.push(entry);
            return () => disposed.push(entry.path);
          },
        },
      });
      return () => cleanup();
    },
  };
  const dispose = installHttp(ctx, { updateUrl: "" });
  assert.equal(registered.length, 6);
  assert.deepEqual(registered.map((entry) => entry.kind), ["exact", "exact", "exact", "exact", "exact", "exact"]);
  assert.deepEqual(registered.map((entry) => entry.path), [
    ROUTES.state,
    ROUTES.activate,
    ROUTES.restore,
    ROUTES.deactivate,
    ROUTES.logs,
    ROUTES.update,
  ]);
  assert.deepEqual(registered.map((entry) => entry.auth), [ROUTE_AUTH, ROUTE_AUTH, ROUTE_AUTH, ROUTE_AUTH, ROUTE_AUTH, ROUTE_AUTH]);
  assert.equal(typeof registered[0].handler, "function");
  dispose();
  assert.equal(disposed.length, 6);
});

test("sameOrigin and isJson read the headers the bridge relies on", () => {
  // The desktop shell and local tools: no origin headers, loopback Host.
  assert.equal(sameOrigin(request({ headers: { host: PORT } })), true);
  assert.equal(sameOrigin(request({ headers: { host: "LocalHost:61006" } })), true);
  assert.equal(sameOrigin(request({ headers: { host: "[::1]:61006" } })), true);
  assert.equal(sameOrigin(request({ headers: { host: "::1" } })), true);
  assert.equal(sameOrigin(request()), false, "a request with no Host is not loopback");
  assert.equal(sameOrigin(request({ headers: { accept: "application/json" } })), false);
  assert.equal(sameOrigin(request({ headers: { host: "evil.example" } })), false);
  assert.equal(sameOrigin(request({ headers: { host: "127.0.0.1.evil.example" } })), false);
  // The shell forwards its own origin only.
  assert.equal(sameOrigin(request({ headers: { origin: "dsh-app://app" } })), true);
  assert.equal(sameOrigin(request({ headers: { origin: "null" } })), false);
  // Browser requests.
  assert.equal(sameOrigin(request({ headers: { "sec-fetch-site": "same-origin", ...LOOPBACK } })), true);
  assert.equal(sameOrigin(request({ headers: { "sec-fetch-site": "none", ...LOOPBACK } })), true);
  assert.equal(sameOrigin(request({ headers: { "sec-fetch-site": "cross-site", ...LOOPBACK } })), false);
  assert.equal(sameOrigin(request({ headers: { "sec-fetch-site": "same-site", ...LOOPBACK } })), false);
  assert.equal(sameOrigin(request({ headers: { origin: `http://${PORT}`, host: PORT } })), true);
  assert.equal(sameOrigin(request({ headers: { origin: `http://${PORT}`, host: "evil.example" } })), false);
  assert.equal(sameOrigin(request({ headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } })), false);
  assert.equal(sameOrigin(request({ headers: { origin: "not a url" } })), false);
  assert.equal(isJson(request({ headers: { "content-type": "application/json; charset=utf-8" } })), true);
  assert.equal(isJson(request({ headers: { "content-type": "application/x-www-form-urlencoded" } })), false);
});
