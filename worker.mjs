const REPOSITORY = "KamilNiestoj/bench-press-arcade-demo";
const PUBLIC_LABEL = "arcade: public";
const SESSION_COOKIE = "bench_press_session";
const DEVICE_COOKIE = "bench_press_device";
const MAX_SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(data, status = 200, headers = {}) {
  const responseHeaders = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "set-cookie" && Array.isArray(value)) {
      for (const cookieValue of value) responseHeaders.append(name, cookieValue);
    } else {
      responseHeaders.set(name, value);
    }
  }
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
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
  const isExpired = session.expiresAt <= Date.now();
  const hasSession = session.token && session.login &&
    (!isExpired || (session.refreshToken && session.refreshTokenExpiresAt > Date.now()));
  const hasDevice = session.deviceCode && session.interval;
  if (!hasSession && !hasDevice) {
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
  const session = await decryptSession(value, env.SESSION_SECRET);
  if (session.expiresAt > Date.now() + 60_000) return { session };
  if (!session.refreshToken || session.refreshTokenExpiresAt <= Date.now()) return null;

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    }),
  });
  const result = await response.json();
  if (!response.ok || result.error || !result.access_token) return null;

  const expiresIn = Math.min(Number(result.expires_in) || MAX_SESSION_SECONDS, MAX_SESSION_SECONDS);
  const refreshed = {
    ...session,
    token: result.access_token,
    refreshToken: result.refresh_token || session.refreshToken,
    refreshTokenExpiresAt: result.refresh_token_expires_in
      ? Date.now() + Number(result.refresh_token_expires_in) * 1000
      : session.refreshTokenExpiresAt,
    expiresAt: Date.now() + expiresIn * 1000,
  };
  const refreshExpiresIn = Math.max(0, Math.ceil(
    (refreshed.refreshTokenExpiresAt - Date.now()) / 1000,
  ));
  const encrypted = await encryptSession(refreshed, env.SESSION_SECRET);
  return {
    session: refreshed,
    setCookie: cookie(SESSION_COOKIE, encrypted, refreshExpiresIn || expiresIn),
  };
}

function sameOrigin(request) {
  return request.headers.get("Origin") === new URL(request.url).origin;
}

async function handleDeviceStart(request, env) {
  if (!sameOrigin(request)) return json({ error: "Origin check failed." }, 403);
  if (!env.GITHUB_CLIENT_ID || !env.SESSION_SECRET) {
    return json({ error: "Logowanie do GitHuba nie jest jeszcze skonfigurowane." }, 503);
  }

  const response = await fetch("https://github.com/login/device/code", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, scope: "offline_access" }),
  });
  const result = await response.json();
  if (!response.ok || result.error || !result.device_code || !result.user_code) {
    throw new Error(result.error_description || `GitHub sign-in returned ${response.status}`);
  }

  const expiresIn = Math.max(60, Math.min(Number(result.expires_in) || 900, 900));
  const interval = Math.max(5, Number(result.interval) || 5);
  const device = await encryptSession({
    deviceCode: result.device_code,
    interval,
    nextPollAt: Date.now() + interval * 1000,
    expiresAt: Date.now() + expiresIn * 1000,
  }, env.SESSION_SECRET);
  return json({
    userCode: result.user_code,
    verificationUri: result.verification_uri,
    interval,
    expiresIn,
  }, 200, {
    "Set-Cookie": cookie(DEVICE_COOKIE, device, expiresIn, "/auth/poll"),
  });
}

async function handleDevicePoll(request, env) {
  if (!sameOrigin(request)) return json({ error: "Origin check failed." }, 403);
  if (!env.GITHUB_CLIENT_ID || !env.SESSION_SECRET) {
    return json({ error: "Logowanie do GitHuba nie jest jeszcze skonfigurowane." }, 503);
  }

  const value = cookieValue(request, DEVICE_COOKIE);
  if (!value) return json({ error: "Kod logowania wygasł. Spróbuj ponownie." }, 410);
  const device = await decryptSession(value, env.SESSION_SECRET);
  if (!device.deviceCode) return json({ error: "Nieprawidłowa sesja logowania." }, 400);
  if (device.nextPollAt > Date.now()) {
    return json({ status: "pending", interval: device.interval }, 202);
  }
  if (device.expiresAt <= Date.now()) {
    return json({ error: "Kod logowania wygasł. Spróbuj ponownie." }, 410, {
      "Set-Cookie": cookie(DEVICE_COOKIE, "", 0, "/auth/poll"),
    });
  }

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      device_code: device.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  });
  const result = await response.json();
  if (result.error === "authorization_pending" || result.error === "slow_down") {
    if (result.error === "slow_down") device.interval += 5;
    device.nextPollAt = Date.now() + device.interval * 1000;
    const updatedDevice = await encryptSession(device, env.SESSION_SECRET);
    return json({ status: "pending", interval: device.interval }, 202, {
      "Set-Cookie": cookie(DEVICE_COOKIE, updatedDevice, Math.ceil((device.expiresAt - Date.now()) / 1000), "/auth/poll"),
    });
  }
  if (result.error === "authorization_declined") {
    return json({ error: "Logowanie zostało anulowane w GitHubie." }, 403, {
      "Set-Cookie": cookie(DEVICE_COOKIE, "", 0, "/auth/poll"),
    });
  }
  if (result.error === "expired_token") {
    return json({ error: "Kod logowania wygasł. Spróbuj ponownie." }, 410, {
      "Set-Cookie": cookie(DEVICE_COOKIE, "", 0, "/auth/poll"),
    });
  }
  if (!response.ok || result.error || !result.access_token) {
    throw new Error(result.error_description || `GitHub sign-in returned ${response.status}`);
  }

  const user = await githubRequest("/user", result.access_token);
  const expiresIn = Math.min(Number(result.expires_in) || MAX_SESSION_SECONDS, MAX_SESSION_SECONDS);
  const refreshExpiresIn = Number(result.refresh_token_expires_in) || 0;
  const session = await encryptSession({
    token: result.access_token,
    refreshToken: result.refresh_token,
    refreshTokenExpiresAt: Date.now() + refreshExpiresIn * 1000,
    login: user.login,
    expiresAt: Date.now() + expiresIn * 1000,
  }, env.SESSION_SECRET);
  return json({ status: "authorized", user: { login: user.login } }, 200, {
    "Set-Cookie": [
      cookie(DEVICE_COOKIE, "", 0, "/auth/poll"),
      cookie(SESSION_COOKIE, session, refreshExpiresIn || expiresIn),
    ],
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
  const sessionInfo = await getSession(request, env);
  if (!sessionInfo) return json({ error: "Zaloguj się do GitHuba, aby oddać głos." }, 401);
  const session = sessionInfo.session;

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
  }, 200, sessionInfo.setCookie ? { "Set-Cookie": sessionInfo.setCookie } : {});
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/api/session" && request.method === "GET") {
    if (!env.GITHUB_CLIENT_ID || !env.SESSION_SECRET) {
      return json({ error: "Voting sign-in is not configured yet." }, 503);
    }
    const session = await getSession(request, env).catch(() => null);
    return json({ user: session ? { login: session.session.login } : null }, 200,
      session?.setCookie ? { "Set-Cookie": session.setCookie } : {});
  }
  if (url.pathname === "/api/vote" && request.method === "POST") {
    return handleVote(request, env);
  }
  if (url.pathname === "/auth/device" && request.method === "POST") {
    return handleDeviceStart(request, env);
  }
  if (url.pathname === "/auth/poll" && request.method === "POST") {
    return handleDevicePoll(request, env);
  }
  if (url.pathname === "/auth/cancel" && request.method === "POST") {
    if (!sameOrigin(request)) return json({ error: "Origin check failed." }, 403);
    return json({ ok: true }, 200, {
      "Set-Cookie": cookie(DEVICE_COOKIE, "", 0, "/auth/poll"),
    });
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
