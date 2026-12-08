import assert from "node:assert/strict";
import test from "node:test";
import worker, { __test } from "./worker.mjs";

const sessionSecret = "test-session-secret-with-sufficient-entropy";
const authEnv = {
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  SESSION_SECRET: sessionSecret,
};

async function sessionCookie(login = "voter") {
  const value = await __test.encryptSession({
    token: "test-token",
    login,
    expiresAt: Date.now() + 60_000,
  }, sessionSecret);
  return `bench_press_session=${value}`;
}

function createEnv() {
  return {
    SESSION_SECRET: sessionSecret,
    ASSETS: { fetch: async () => new Response("site") },
  };
}

test("serves static game assets through the configured asset binding", async () => {
  const response = await worker.fetch(new Request("https://arcade.example/"), {
    ASSETS: { fetch: async () => new Response("game") },
  });
  assert.equal(await response.text(), "game");
});

test("starts GitHub authorization with a CSRF state and the matching callback URL", async () => {
  const response = await worker.fetch(new Request("https://arcade.example/auth/login"), {
    ...authEnv,
    ASSETS: { fetch: async () => new Response("site") },
  });
  const authorization = new URL(response.headers.get("Location"));
  const stateCookie = response.headers.get("Set-Cookie");
  assert.equal(response.status, 302);
  assert.equal(authorization.origin, "https://github.com");
  assert.equal(authorization.pathname, "/login/oauth/authorize");
  assert.equal(authorization.searchParams.get("redirect_uri"), "https://arcade.example/auth/callback");
  assert.equal(authorization.searchParams.get("state"), stateCookie.match(/=([^;]+)/)?.[1]);
});

test("returns only the authenticated GitHub login from the encrypted session", async () => {
  const response = await worker.fetch(new Request("https://arcade.example/api/session", {
    headers: { Cookie: await sessionCookie("manager") },
  }), {
    ...authEnv,
    ASSETS: { fetch: async () => new Response("site") },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { user: { login: "manager" } });
});

test("exchanges the OAuth code and stores the access token only in an encrypted cookie", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "sensitive-access-token", expires_in: 3600 });
    }
    if (String(url) === "https://api.github.com/user") {
      return Response.json({ login: "manager" });
    }
    throw new Error(`Unexpected authentication request ${url}`);
  });
  const response = await worker.fetch(new Request(
    "https://arcade.example/auth/callback?code=one-time-code&state=state-value",
    { headers: { Cookie: "bench_press_oauth_state=state-value" } },
  ), {
    ...authEnv,
    ASSETS: { fetch: async () => new Response("site") },
  });
  const cookies = response.headers.getSetCookie();
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "/");
  assert.equal(cookies.length, 2);
  assert.ok(cookies.some((value) => value.startsWith("bench_press_session=")));
  assert.ok(cookies.every((value) => !value.includes("sensitive-access-token")));
});

test("rejects votes from a different origin", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("GitHub must not be called for a rejected origin.");
  });
  const response = await worker.fetch(new Request("https://arcade.example/api/vote", {
    method: "POST",
    headers: {
      Origin: "https://attacker.example",
      "Content-Type": "application/json",
      Cookie: await sessionCookie(),
    },
    body: JSON.stringify({ issueNumber: 20, choice: "yes" }),
  }), createEnv());
  assert.equal(response.status, 403);
});

test("rejects votes without an authenticated session", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("GitHub must not be called without a session.");
  });
  const response = await worker.fetch(new Request("https://arcade.example/api/vote", {
    method: "POST",
    headers: { Origin: "https://arcade.example", "Content-Type": "application/json" },
    body: JSON.stringify({ issueNumber: 20, choice: "yes" }),
  }), createEnv());
  assert.equal(response.status, 401);
});

test("accepts a vote only for an open issue marked public and returns shared totals", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const parsedUrl = new URL(url);
    calls.push({ url: parsedUrl, options });
    if (parsedUrl.pathname.endsWith("/issues/20/reactions") && options.method !== "POST") {
      return Response.json([{ id: 7, content: "-1", user: { login: "voter" } }], {
        headers: { Link: "" },
      });
    }
    if (parsedUrl.pathname.endsWith("/issues/20/reactions/7")) {
      return new Response(null, { status: 204 });
    }
    if (parsedUrl.pathname.endsWith("/issues/20")) {
      return Response.json({
        state: "open",
        labels: [{ name: "arcade: public" }],
        reactions: { "+1": 4, "-1": 2 },
      });
    }
    if (parsedUrl.pathname.endsWith("/issues/20/reactions")) {
      return Response.json({ content: "+1" }, { status: 201 });
    }
    throw new Error(`Unexpected GitHub request ${parsedUrl.pathname}`);
  });
  const response = await worker.fetch(new Request("https://arcade.example/api/vote", {
    method: "POST",
    headers: {
      Origin: "https://arcade.example",
      "Content-Type": "application/json",
      Cookie: await sessionCookie(),
    },
    body: JSON.stringify({ issueNumber: 20, choice: "yes" }),
  }), createEnv());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { login: "voter", yes: 4, no: 2 });
  assert.ok(calls.some(({ url }) => url.pathname.endsWith("/issues/20/reactions/7")));
  assert.ok(calls.some(({ url, options }) =>
    url.pathname.endsWith("/issues/20/reactions") && options.method === "POST"));
});

test("rejects votes for an issue without the public label", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    state: "open",
    labels: [],
  }));
  const response = await worker.fetch(new Request("https://arcade.example/api/vote", {
    method: "POST",
    headers: {
      Origin: "https://arcade.example",
      "Content-Type": "application/json",
      Cookie: await sessionCookie(),
    },
    body: JSON.stringify({ issueNumber: 20, choice: "yes" }),
  }), createEnv());
  assert.equal(response.status, 404);
});
