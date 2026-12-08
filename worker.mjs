const REPOSITORY = "KamilNiestoj/bench-press-arcade-demo";
const PUBLIC_LABEL = "arcade: public";
const SESSION_COOKIE = "bench_press_session";
const STATE_COOKIE = "bench_press_oauth_state";
const MAX_SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

function cookieValue(request, name) {
  const cookies = request.headers.get("Cookie") || "";
  const entry = cookies.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return entry ? entry.slice(name.length + 1) : null;
}

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlDecode(value) {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function sessionKey(secret) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptSession(session, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await sessionKey(secret);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(session)),
  ));
  const payload = new Uint8Array(iv.length + encrypted.length);
  payload.set(iv);
  payload.set(encrypted, iv.length);
  return base64UrlEncode(payload);
}

async function decryptSession(value, secret) {
  const payload = base64UrlDecode(value);
  if (payload.length < 29) throw new Error("Invalid session cookie");
  const key = await sessionKey(secret);
  const cleartext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: payload.slice(0, 12) },
    key,
    payload.slice(12),
  );
  const session = JSON.parse(decoder.decode(cleartext));
  if (!session.token || !session.login || session.expiresAt <= Date.now()) {
    throw new Error("Session expired");
  }
  return session;
}

function cookie(name, value, maxAge, path = "/") {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function redirect(url, headers = {}) {
  const responseHeaders = new Headers({ Location: url, "Cache-Control": "no-store" });
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "set-cookie" && Array.isArray(value)) {
      for (const cookieValue of value) responseHeaders.append(name, cookieValue);
    } else {
      responseHeaders.set(name, value);
    }
  }
  return new Response(null, { status: 302, headers: responseHeaders });
}

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Bench-Press-Arcade",
  };
}

async function githubRequest(path, token, options = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      ...githubHeaders(token),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `GitHub API returned ${response.status}`);
  }
  return response.status === 204 ? null : response.json();
}

async function getSession(request, env) {
  const value = cookieValue(request, SESSION_COOKIE);
  if (!value) return null;
  return decryptSession(value, env.SESSION_SECRET);
}

async function handleLogin(request, env) {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.SESSION_SECRET) {
    return new Response("GitHub sign-in is not configured yet.", { status: 503 });
  }
  const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const callback = new URL("/auth/callback", request.url).toString();
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", callback);
  authorize.searchParams.set("state", state);
  return redirect(authorize.toString(), {
    "Set-Cookie": cookie(STATE_COOKIE, state, 600, "/auth/callback"),
    "Cache-Control": "no-store",
  });
}

async function handleCallback(request, env) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const savedState = cookieValue(request, STATE_COOKIE);
  const clearState = cookie(STATE_COOKIE, "", 0, "/auth/callback");
  if (!state || !savedState || state !== savedState) {
    return redirect("/?auth=failed", { "Set-Cookie": clearState });
  }
  if (url.searchParams.has("error")) {
    return redirect("/?auth=cancelled", { "Set-Cookie": clearState });
  }
  const code = url.searchParams.get("code");
  if (!code || !env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.SESSION_SECRET) {
    return new Response("GitHub sign-in is not configured correctly.", {
      status: 503,
      headers: { "Set-Cookie": clearState, "Cache-Control": "no-store" },
    });
  }

  const callback = new URL("/auth/callback", request.url).toString();
  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callback,
    }),
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || tokenData.error || !tokenData.access_token) {
    console.error("GitHub OAuth token exchange failed:", tokenData.error || tokenResponse.status);
    return redirect("/?auth=failed", { "Set-Cookie": clearState });
  }

  const user = await githubRequest("/user", tokenData.access_token);
  const expiresIn = Math.min(Number(tokenData.expires_in) || MAX_SESSION_SECONDS, MAX_SESSION_SECONDS);
  const session = await encryptSession({
    token: tokenData.access_token,
    login: user.login,
    expiresAt: Date.now() + expiresIn * 1000,
  }, env.SESSION_SECRET);
  return redirect("/", {
    "Set-Cookie": [
      clearState,
      cookie(SESSION_COOKIE, session, expiresIn),
    ],
    "Cache-Control": "no-store",
  });
}

async function listUserReactions(issueNumber, session) {
  const reactions = [];
  let next = `/repos/${REPOSITORY}/issues/${issueNumber}/reactions?per_page=100`;
  for (let page = 0; next && page < 20; page += 1) {
    const response = await fetch(`https://api.github.com${next}`, {
      headers: githubHeaders(session.token),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.message || `GitHub API returned ${response.status}`);
    }
    const pageReactions = await response.json();
    reactions.push(...pageReactions.filter((reaction) =>
      reaction.user?.login?.toLowerCase() === session.login.toLowerCase() &&
      (reaction.content === "+1" || reaction.content === "-1")));
    const link = response.headers.get("Link") || "";
    next = link.match(/<([^>]+)>;\s*rel="next"/)?.[1]?.replace("https://api.github.com", "") || null;
  }
  return reactions;
}

async function handleVote(request, env) {
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    return json({ error: "Origin check failed." }, 403);
  }
  if (!request.headers.get("Content-Type")?.includes("application/json")) {
    return json({ error: "Expected a JSON request." }, 415);
  }
  const session = await getSession(request, env);
  if (!session) return json({ error: "Zaloguj się do GitHuba, aby oddać głos." }, 401);

  const input = await request.json().catch(() => null);
  const issueNumber = Number(input?.issueNumber);
  const content = input?.choice === "yes" ? "+1" : input?.choice === "no" ? "-1" : null;
  if (!Number.isSafeInteger(issueNumber) || issueNumber < 1 || !content) {
    return json({ error: "Nieprawidłowy głos." }, 400);
  }

  const issue = await githubRequest(`/repos/${REPOSITORY}/issues/${issueNumber}`, session.token);
  const isPublished = issue.state === "open" &&
    !issue.pull_request &&
    issue.labels?.some((label) => label.name === PUBLIC_LABEL);
  if (!isPublished) return json({ error: "Ten pomysł nie jest już dostępny do głosowania." }, 404);

  const reactions = await listUserReactions(issueNumber, session);
  const existingChoice = reactions.find((reaction) => reaction.content === content);
  for (const reaction of reactions) {
    if (reaction.content !== content) {
      await githubRequest(
        `/repos/${REPOSITORY}/issues/${issueNumber}/reactions/${reaction.id}`,
        session.token,
        { method: "DELETE" },
      );
    }
  }
  if (!existingChoice) {
    await githubRequest(`/repos/${REPOSITORY}/issues/${issueNumber}/reactions`, session.token, {
      method: "POST",
      body: JSON.stringify({ content }),
    });
  }

  const updatedIssue = await githubRequest(`/repos/${REPOSITORY}/issues/${issueNumber}`, session.token);
  return json({
    login: session.login,
    yes: Number(updatedIssue.reactions?.["+1"] || 0),
    no: Number(updatedIssue.reactions?.["-1"] || 0),
  });
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/api/session" && request.method === "GET") {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.SESSION_SECRET) {
      return json({ error: "Voting sign-in is not configured yet." }, 503);
    }
    const session = await getSession(request, env).catch(() => null);
    return json({ user: session ? { login: session.login } : null });
  }
  if (url.pathname === "/api/vote" && request.method === "POST") {
    return handleVote(request, env);
  }
  if (url.pathname === "/auth/login" && request.method === "GET") {
    return handleLogin(request, env);
  }
  if (url.pathname === "/auth/callback" && request.method === "GET") {
    return handleCallback(request, env);
  }
  if (url.pathname === "/auth/logout" && request.method === "POST") {
    if (request.headers.get("Origin") !== new URL(request.url).origin) {
      return json({ error: "Origin check failed." }, 403);
    }
    return redirect("/", {
      "Set-Cookie": cookie(SESSION_COOKIE, "", 0),
      "Cache-Control": "no-store",
    });
  }
  return json({ error: "Not found." }, 404);
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) {
    try {
      return await handleApi(request, env);
    } catch (error) {
      console.error("Bench Press request failed:", error);
      return json({ error: error.message || "Unexpected server error." }, 502);
    }
  }
  return env.ASSETS.fetch(request);
}

export const __test = { encryptSession };

export default {
  fetch: handleRequest,
};
