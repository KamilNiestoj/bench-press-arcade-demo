import assert from "node:assert/strict";
import test from "node:test";
import worker, { __test } from "./worker.mjs";

const sessionSecret = "test-session-secret-with-sufficient-entropy";
const authEnv = {
  GITHUB_CLIENT_ID: "test-client-id",
  SESSION_SECRET: sessionSecret,
};

async function sessionCookie(login = "voter") {
  const value = await __test.encryptSession({
    token: "test-token",
    login,
    expiresAt: Date.now() + 60 * 60_000,
  }, sessionSecret);
  return `bench_press_session=${value}`;
}

async function deviceCookie() {
  const value = await __test.encryptSession({
    deviceCode: "device-code",
    interval: 5,
    nextPollAt: Date.now() - 1,
    expiresAt: Date.now() + 60_000,
  }, sessionSecret);
  return `bench_press_device=${value}`;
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

test("starts GitHub Device Flow and stores its device code in a protected cookie", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), "https://github.com/login/device/code");
    return Response.json({
      device_code: "private-device-code",
      user_code: "ABCD-1234",
      verification_uri: "https://github.com/login/device",
      expires_in: 900,
      interval: 5,
    });
  });
  const response = await worker.fetch(new Request("https://arcade.example/auth/device", {
    method: "POST",
    headers: { Origin: "https://arcade.example", "Content-Type": "application/json" },
    body: "{}",
  }), {
    ...authEnv,
    ASSETS: { fetch: async () => new Response("site") },
  });
  const result = await response.json();
  const cookie = response.headers.get("Set-Cookie");
  assert.equal(response.status, 200);
  assert.equal(result.userCode, "ABCD-1234");
  assert.equal(result.interval, 5);
  assert.match(cookie, /^bench_press_device=/);
  assert.match(cookie, /Path=\/auth\/poll/);
  assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
  assert.ok(!JSON.stringify(result).includes("private-device-code"));
});

test("rejects Device Flow requests from a different origin", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("GitHub must not be called for a rejected origin.");
  });
  const response = await worker.fetch(new Request("https://arcade.example/auth/device", {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: "{}",
  }), authEnv);
  assert.equal(response.status, 403);
});

test("keeps polling at the interval requested by GitHub", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "authorization_pending" }));
  const response = await worker.fetch(new Request("https://arcade.example/auth/poll", {
    method: "POST",
    headers: {
      Origin: "https://arcade.example",
      "Content-Type": "application/json",
      Cookie: await deviceCookie(),
    },
    body: "{}",
  }), authEnv);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { status: "pending", interval: 5 });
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

test("refreshes an expired access token using its encrypted refresh token", async (t) => {
  const session = await __test.encryptSession({
    token: "expired-access-token",
    refreshToken: "private-refresh-token",
    refreshTokenExpiresAt: Date.now() + 60 * 60_000,
    login: "manager",
    expiresAt: Date.now() - 1,
  }, sessionSecret);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), "https://github.com/login/oauth/access_token");
    return Response.json({
      access_token: "new-access-token",
      refresh_token: "new-refresh-token",
      refresh_token_expires_in: 60 * 60_000,
      expires_in: 3600,
    });
  });
  const response = await worker.fetch(new Request("https://arcade.example/api/session", {
    headers: { Cookie: `bench_press_session=${session}` },
  }), authEnv);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { user: { login: "manager" } });
  assert.match(response.headers.get("Set-Cookie"), /^bench_press_session=/);
});

test("polls Device Flow until authorized and stores tokens only in encrypted cookies", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url) === "https://github.com/login/oauth/access_token") {
      return Response.json({
        access_token: "sensitive-access-token",
        expires_in: 3600,
        refresh_token: "sensitive-refresh-token",
        refresh_token_expires_in: 15_552_000,
      });
    }
    if (String(url) === "https://api.github.com/user") {
      return Response.json({ login: "manager" });
    }
    throw new Error(`Unexpected authentication request ${url}`);
  });
  const response = await worker.fetch(new Request("https://arcade.example/auth/poll", {
    method: "POST",
    headers: {
      Origin: "https://arcade.example",
      "Content-Type": "application/json",
      Cookie: await deviceCookie(),
    },
    body: "{}",
  }), {
    ...authEnv,
    ASSETS: { fetch: async () => new Response("site") },
  });
  const cookies = response.headers.getSetCookie();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "authorized", user: { login: "manager" } });
  assert.equal(cookies.length, 2);
  assert.ok(cookies.some((value) => value.startsWith("bench_press_session=")));
  assert.ok(cookies.every((value) =>
    !value.includes("sensitive-access-token") && !value.includes("sensitive-refresh-token")));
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
