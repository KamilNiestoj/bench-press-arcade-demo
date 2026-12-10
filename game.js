"use strict";

const $ = (selector) => document.querySelector(selector);
const STORAGE_KEY = "bench-press-arcade-demo";
const PENDING_VOTE_KEY = "bench-press-pending-vote";
const PUBLIC_REPO = "KamilNiestoj/bench-press-arcade-demo";
const PUBLIC_LABEL = "arcade: public";
const demoTasks = Array.from({ length: 17 }, (_, index) => {
  const number = index + 1;
  return {
    id: `task-${number}`,
    title: `Zadanie ${number}`,
    description: `To jest przykładowy punkt ${number} z listy pomysłów.`,
    yes: (number * 7) % 17,
    no: (number * 3) % 11,
  };
});
let tasks = demoTasks;

function readStorage() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    const votes = stored.votes && typeof stored.votes === "object" ? stored.votes : {};
    const seen = Array.isArray(stored.seen) ? stored.seen.filter((id) => typeof id === "string") : null;
    return { votes, seen };
  } catch {
    return { votes: {}, seen: null };
  }
}

function writeStorage() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      votes: state.votes,
      seen: tasks.map((task) => task.id),
    }));
  } catch {
    state.persistenceAvailable = false;
  }
}

const saved = readStorage();
const knownTaskIds = saved.seen || demoTasks.slice(0, -3).map((task) => task.id);
const state = {
  votes: Object.fromEntries(
    Object.entries(saved.votes).filter(([id, vote]) =>
      demoTasks.some((task) => task.id === id) && (vote === "yes" || vote === "no")),
  ),
  newTasks: new Set(demoTasks.filter((task) => !knownTaskIds.includes(task.id)).map((task) => task.id)),
  screen: "intro",
  index: 0,
  sessionVotes: new Set(),
  source: "demo",
  apiAvailable: false,
  authConfigured: false,
  user: null,
  authInProgress: false,
  sound: false,
  liftUntil: 0,
  busy: false,
  persistenceAvailable: true,
};

function setMessage(text, className = "") {
  const element = $("#game-message");
  if (!element) return;
  element.textContent = text;
  element.className = `game-message ${className}`.trim();
}

function taskTotals(task) {
  if (task.source === "github") return { yes: task.yes, no: task.no };
  const personalVote = state.votes[task.id];
  return {
    yes: task.yes + Number(personalVote === "yes"),
    no: task.no + Number(personalVote === "no"),
  };
}

function playTone(frequency, duration = 0.08, type = "square") {
  if (!state.sound) return;
  try {
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.055, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + duration);
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + duration);
    oscillator.onended = () => audio.close();
  } catch {
    state.sound = false;
  }
}

function showScreen(screen) {
  state.screen = screen;
  $("#intro-screen").hidden = screen !== "intro";
  $("#game-screen").hidden = screen !== "game";
  $("#results-screen").hidden = screen !== "results";
  if (screen === "game") renderTask();
  if (screen === "results") renderResults();
}

function startGame() {
  state.index = 0;
  state.sessionVotes.clear();
  $("#session-count").textContent = "00";
  showScreen("game");
  if (state.source === "github") writeStorage();
  playTone(440, 0.07);
  setTimeout(() => playTone(660, 0.09), 90);
}

function renderTask() {
  state.busy = false;
  if (state.index >= tasks.length) {
    showScreen("results");
    return;
  }

  const task = tasks[state.index];
  const totals = taskTotals(task);
  const totalVotes = totals.yes + totals.no;
  const isGitHubTask = task.source === "github";
  $("#round-status").textContent = `ZADANIE ${String(state.index + 1).padStart(2, "0")} / ${tasks.length}`;
  $("#task-number").textContent = `NO. ${String(state.index + 1).padStart(3, "0")}`;
  $("#task-title").textContent = task.title;
  $("#task-description").textContent = task.description;
  $("#issue-link").hidden = !isGitHubTask;
  if (isGitHubTask) $("#issue-link").href = task.githubUrl;
  $("#skip-button").textContent = isGitHubTask ? "DALEJ ↷" : "POMIŃ ↷";
  $("#session-metric").hidden = isGitHubTask;
  $("#new-badge").hidden = !state.newTasks.has(task.id);
  $("#yes-total").textContent = totals.yes;
  $("#no-total").textContent = totals.no;
  $("#yes-meter").style.width = `${totalVotes ? (totals.yes / totalVotes) * 100 : 0}%`;
  $("#no-meter").style.width = `${totalVotes ? (totals.no / totalVotes) * 100 : 0}%`;
  $("#progress-bar").style.width = `${((state.index + 1) / tasks.length) * 100}%`;
  $("#session-count").textContent = String(state.sessionVotes.size).padStart(2, "0");

  const previousVote = isGitHubTask ? null : state.votes[task.id];
  $("#saved-vote").hidden = !previousVote;
  $("#saved-vote").textContent = previousVote
    ? `★ TWÓJ GŁOS: ${previousVote === "yes" ? "TAK" : "NIE"} · ZAGŁOSUJ PONOWNIE, BY GO ZMIENIĆ`
    : "";
  setMessage(isGitHubTask
    ? state.apiAvailable
      ? state.user
        ? "KLIKNIJ TAK LUB NIE — GŁOS ZAPISZE SIĘ W GITHUBIE."
        : "ZALOGUJ SIĘ PRZYCISKIEM U GÓRY. TAK/NIE ZAPISZE GŁOS PO ZALOGOWANIU."
      : "KLIKNIJ TAK/NIE, ABY OTWORZYĆ ZGŁOSZENIE. ZAGŁOSUJ REAKCJĄ 👍/👎, POTEM WRÓĆ I KLIKNIJ DALEJ."
    : !state.persistenceAvailable
    ? "PRZEGLĄDARKA NIE ZAPISAŁA DANYCH — GŁOS JEST TYLKO W TEJ SESJI."
    : previousVote ? "MOŻESZ ZMIENIĆ SWÓJ GŁOS." : "TWÓJ GŁOS, TWOJA SIŁA.",
  isGitHubTask || state.persistenceAvailable ? "" : "message-warning");
  drawScene();
}

async function submitVote(choice) {
  const task = tasks[state.index];
  if (!task || state.busy || (choice !== "yes" && choice !== "no")) return;
  if (task.source === "github") {
    if (state.apiAvailable) {
      if (!state.authConfigured) {
        setMessage("GŁOSOWANIE JEDNYM KLIKNIĘCIEM NIE JEST JESZCZE SKONFIGUROWANE.", "message-warning");
        return;
      }
      if (!state.user) {
        sessionStorage.setItem(PENDING_VOTE_KEY, JSON.stringify({
          issueNumber: Number(task.id.slice("issue-".length)),
          choice,
        }));
        await startGitHubAuth();
        return;
      }

      state.busy = true;
      setMessage("ZAPISUJĘ GŁOS…");
      try {
        const response = await fetch("/api/vote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            issueNumber: Number(task.id.slice("issue-".length)),
            choice,
          }),
          cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `Błąd głosowania (${response.status}).`);
        task.yes = result.yes;
        task.no = result.no;
        state.votes[task.id] = choice;
        state.sessionVotes.add(task.id);
        state.liftUntil = performance.now() + 550;
        playTone(choice === "yes" ? 880 : 190, 0.14, choice === "yes" ? "square" : "triangle");
        drawScene();
        state.index += 1;
        setTimeout(renderTask, 120);
      } catch (error) {
        console.error("Could not save GitHub vote:", error);
        setMessage(error.message || "NIE UDAŁO SIĘ ZAPISAĆ GŁOSU. SPRÓBUJ PONOWNIE.", "message-warning");
        state.busy = false;
      }
      return;
    }
    window.open(task.githubUrl, "_blank", "noopener,noreferrer");
    setMessage(`W OTWARTEJ KARCIE DODAJ REAKCJĘ ${choice === "yes" ? "👍" : "👎"}. WRÓĆ I KLIKNIJ DALEJ.`);
    return;
  }
  state.busy = true;
  state.votes[task.id] = choice;
  state.sessionVotes.add(task.id);
  state.liftUntil = performance.now() + 550;
  writeStorage();
  playTone(choice === "yes" ? 880 : 190, 0.14, choice === "yes" ? "square" : "triangle");
  drawScene();
  state.index += 1;
  setTimeout(renderTask, 120);
}

function skipTask() {
  if (state.index >= tasks.length || state.busy) return;
  state.busy = true;
  playTone(260, 0.06, "triangle");
  state.index += 1;
  renderTask();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function renderResults() {
  let totalYes = 0;
  let totalNo = 0;
  for (const task of tasks) {
    const totals = taskTotals(task);
    totalYes += totals.yes;
    totalNo += totals.no;
  }
  $("#results-summary").textContent = state.source === "github"
    ? `REAKCJE W GITHUBIE: ${totalYes} × TAK / ${totalNo} × NIE.` +
      (state.apiAvailable ? ` GŁOSY ZAPISANE PRZEZ ${state.sessionVotes.size} KLIKNIĘĆ W TEJ SERII.` : " ZALOGUJ SIĘ W GITHUBIE, ABY ZAGŁOSOWAĆ.")
    : `W TEJ SERII ZAGŁOSOWAŁEŚ NA ${state.sessionVotes.size} ZADAŃ. ` +
      `PRZYKŁADOWY WYNIK WSZYSTKICH GRACZY: ${totalYes} × TAK / ${totalNo} × NIE.`;
  $("#results-list").innerHTML = tasks.map((task, index) => {
    const totals = taskTotals(task);
    const vote = state.votes[task.id];
    return `<button class="result-row" type="button" data-task-index="${index}">
      <span class="result-task">${state.newTasks.has(task.id) ? '<span class="result-new">★ NOWE · </span>' : ""}${escapeHtml(task.title)}</span>
      <span class="result-votes"><b>▲ ${totals.yes}</b> · <em>▼ ${totals.no}</em>${vote ? ` · TWÓJ GŁOS: ${vote === "yes" ? "TAK" : "NIE"}` : ""}</span>
      <span class="result-open">OTWÓRZ ↗</span>
    </button>`;
  }).join("");

  $("#results-list").querySelectorAll("[data-task-index]").forEach((button) => {
    button.addEventListener("click", () => {
      state.index = Number(button.dataset.taskIndex);
      showScreen("game");
    });
  });
}

function drawScene() {
  const canvas = $("#scene-canvas");
  const context = canvas.getContext("2d", { alpha: false });
  const palette = {
    sky: "#79c9e8", sun: "#ffda69", ocean: "#4c8ee8", wave: "#81def2",
    sand: "#e5ba79", sandLight: "#f4d395", purple: "#7352bf", dark: "#282447",
    mint: "#36e6a1", coral: "#ff708f", teal: "#238f9a", white: "#fff2d6",
    shadow: "#88669a", wood: "#bc7849",
  };
  const pixel = (x, y, width, height, color) => {
    context.fillStyle = color;
    context.fillRect(x, y, width, height);
  };

  pixel(0, 0, 320, 55, palette.sky);
  pixel(254, 12, 26, 26, palette.sun);
  pixel(259, 8, 16, 4, palette.sun);
  pixel(259, 38, 16, 4, palette.sun);
  pixel(250, 17, 4, 16, palette.sun);
  pixel(280, 17, 4, 16, palette.sun);

  pixel(0, 54, 320, 34, palette.ocean);
  for (let x = 0; x < 320; x += 37) {
    pixel(x + 4, 61 + (x % 3) * 3, 18, 2, palette.wave);
    pixel(x + 21, 76 - (x % 4) * 2, 12, 2, palette.wave);
  }
  pixel(0, 87, 320, 41, palette.sand);
  pixel(0, 87, 320, 4, palette.sandLight);
  for (let x = 13; x < 320; x += 29) pixel(x, 101 + (x % 3) * 5, 2, 2, palette.sandLight);

  // Venice palm and lifeguard tower.
  pixel(24, 35, 7, 58, palette.wood);
  pixel(8, 31, 25, 5, palette.teal);
  pixel(4, 37, 22, 4, palette.mint);
  pixel(29, 34, 20, 4, palette.mint);
  pixel(37, 40, 4, 7, palette.teal);
  pixel(10, 26, 6, 5, palette.mint);
  pixel(45, 28, 8, 5, palette.mint);
  pixel(7, 20, 18, 6, palette.teal);
  pixel(32, 24, 20, 5, palette.teal);
  pixel(205, 45, 24, 4, palette.coral);
  pixel(210, 49, 3, 27, palette.wood);
  pixel(223, 49, 3, 27, palette.wood);
  pixel(207, 54, 19, 3, palette.white);

  // Original gym buddy lifting a tiny pixel barbell.
  const bounce = state.liftUntil > performance.now() ? 3 : 0;
  const mascotY = 76 - bounce;
  pixel(101, 55 - bounce, 4, 34 + bounce, palette.dark);
  pixel(218, 55 - bounce, 4, 34 + bounce, palette.dark);
  pixel(97, 54 - bounce, 10, 4, palette.dark);
  pixel(216, 54 - bounce, 10, 4, palette.dark);
  pixel(100, 58 - bounce, 125, 3, palette.shadow);
  pixel(122, 85, 100, 5, palette.dark);
  pixel(130, 90, 4, 15, palette.dark);
  pixel(210, 90, 4, 15, palette.dark);
  pixel(122, 102, 98, 4, palette.purple);

  pixel(147, 63 - bounce, 8, 17, palette.coral);
  pixel(155, 61 - bounce, 13, 5, palette.coral);
  pixel(174, 61 - bounce, 13, 5, palette.coral);
  pixel(186, 63 - bounce, 8, 17, palette.coral);
  pixel(133, 47 - bounce, 76, 4, palette.dark);
  pixel(138, 42 - bounce, 8, 14, palette.purple);
  pixel(197, 42 - bounce, 8, 14, palette.purple);
  pixel(132, 45 - bounce, 4, 9, palette.white);
  pixel(207, 45 - bounce, 4, 9, palette.white);

  pixel(154, mascotY + 10, 34, 20, palette.mint);
  pixel(159, mascotY + 5, 24, 7, palette.mint);
  pixel(150, mascotY + 15, 5, 12, palette.mint);
  pixel(187, mascotY + 15, 5, 12, palette.mint);
  pixel(158, mascotY + 27, 8, 7, palette.teal);
  pixel(176, mascotY + 27, 8, 7, palette.teal);
  pixel(159, mascotY + 13, 5, 6, palette.dark);
  pixel(177, mascotY + 13, 5, 6, palette.dark);
  pixel(160, mascotY + 14, 2, 2, palette.white);
  pixel(178, mascotY + 14, 2, 2, palette.white);
  pixel(165, mascotY + 22, 12, 3, palette.dark);
  pixel(166, mascotY + 26, 3, 2, palette.white);
  pixel(174, mascotY + 26, 3, 2, palette.white);
  pixel(157, mascotY + 7, 28, 4, palette.coral);
  pixel(149, mascotY + 18, 5, 5, palette.sun);
  pixel(188, mascotY + 18, 5, 5, palette.sun);

  if (bounce) {
    pixel(120, 35, 4, 4, palette.sun);
    pixel(228, 39, 3, 3, palette.sun);
    pixel(190, 31, 3, 3, palette.coral);
    requestAnimationFrame(drawScene);
  }
}

async function loadPublicTasks() {
  const status = $("#local-note");
  const apiUrl = `https://api.github.com/repos/${PUBLIC_REPO}/issues?state=open&labels=${encodeURIComponent(PUBLIC_LABEL)}&per_page=100`;
  try {
    const response = await fetch(apiUrl, {
      headers: {
        Accept: "application/vnd.github.squirrel-girl-preview+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
    const issues = await response.json();
    if (!Array.isArray(issues)) throw new Error("GitHub API returned an invalid issue list");

    const publishedTasks = issues
      .filter((issue) =>
        !issue.pull_request &&
        Array.isArray(issue.labels) &&
        issue.labels.some((label) => label.name === PUBLIC_LABEL) &&
        Number.isSafeInteger(issue.number))
      .map((issue) => ({
        id: `issue-${issue.number}`,
        title: issue.title,
        description: issue.body || "Brak dodatkowego opisu.",
        yes: Number(issue.reactions?.["+1"] || 0),
        no: Number(issue.reactions?.["-1"] || 0),
        githubUrl: `https://github.com/${PUBLIC_REPO}/issues/${issue.number}`,
        source: "github",
      }));

    if (!publishedTasks.length) {
      status.textContent = "Brak publicznych pomysłów. Na razie możesz zagrać w demo z 17 przykładowymi zadaniami.";
      return;
    }

    tasks = publishedTasks;
    state.source = "github";
    state.newTasks = new Set(tasks.filter((task) => !knownTaskIds.includes(task.id)).map((task) => task.id));
    $("#demo-label").textContent = "GŁOSY W GITHUBIE";
    $("#footer-status").textContent = `${tasks.length} PUBLICZNYCH POMYSŁÓW`;
    await initializeAuth();
    status.textContent = state.apiAvailable && !state.authConfigured
      ? "Głosowanie jednym kliknięciem oczekuje na konfigurację logowania."
      : state.apiAvailable
      ? state.user
        ? `Zalogowano jako @${state.user.login}. Głosuj przyciskiem TAK lub NIE.`
        : "Zaloguj się do GitHuba, aby głosować bezpośrednio w grze."
      : "Głosowanie wymaga konta GitHub. Kliknij TAK/NIE, aby otworzyć zgłoszenie i dodać reakcję 👍/👎.";
  } catch (error) {
    console.error("Could not load public GitHub issues:", error);
    status.textContent = "Nie udało się pobrać publicznych pomysłów z GitHuba. Możesz zagrać w lokalne demo.";
  } finally {
    $("#start-button").disabled = false;
  }
}

async function initializeAuth() {
  const response = await fetch("/api/session", { cache: "no-store" }).catch(() => null);
  if (!response || !response.headers.get("content-type")?.includes("application/json")) return;
  if (!response.ok) {
    state.apiAvailable = response.status !== 404;
    state.authConfigured = response.status !== 503;
    $("#local-note").textContent = "Logowanie do głosowania nie jest jeszcze skonfigurowane.";
    updateAuthButton();
    return;
  }
  const data = await response.json();
  state.apiAvailable = true;
  state.authConfigured = true;
  state.user = data.user;
  updateAuthButton();

  if (!state.user) return;
  await completePendingVote();
}

async function completePendingVote() {
  let pendingVote;
  try {
    pendingVote = JSON.parse(sessionStorage.getItem(PENDING_VOTE_KEY) || "null");
  } catch {
    sessionStorage.removeItem(PENDING_VOTE_KEY);
    return false;
  }
  if (!pendingVote || !["yes", "no"].includes(pendingVote.choice)) return false;
  const index = tasks.findIndex((task) => task.id === `issue-${pendingVote.issueNumber}`);
  sessionStorage.removeItem(PENDING_VOTE_KEY);
  if (index < 0) return false;
  startGame();
  state.index = index;
  renderTask();
  await submitVote(pendingVote.choice);
  return true;
}

function updateAuthButton() {
  $("#auth-button").hidden = !state.apiAvailable;
  $("#auth-button").textContent = state.user ? `WYLOGUJ · @${state.user.login}` : "ZALOGUJ GITHUB";
  $("#auth-button").setAttribute("aria-label", state.user
    ? `Wyloguj ${state.user.login} z GitHuba`
    : "Zaloguj się do GitHuba, aby głosować");
}

async function startGitHubAuth() {
  if (state.authInProgress) return;
  state.authInProgress = true;
  $("#auth-user-code").textContent = "…";
  $("#auth-verification-link").href = "https://github.com/login/device";
  $("#auth-dialog-status").textContent = "Łączenie z GitHubem…";
  $("#auth-dialog").showModal();
  try {
    const response = await fetch("/auth/device", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Nie udało się rozpocząć logowania.");

    $("#auth-user-code").textContent = result.userCode;
    $("#auth-verification-link").href = result.verificationUri || "https://github.com/login/device";
    $("#auth-dialog-status").textContent = "Oczekiwanie na potwierdzenie w GitHubie…";
    let interval = result.interval;
    const deadline = Date.now() + result.expiresIn * 1000;
    while (state.authInProgress && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, interval * 1000));
      if (!state.authInProgress) return;
      const pollResponse = await fetch("/auth/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      const pollResult = await pollResponse.json();
      if (!state.authInProgress) return;
      if (pollResponse.status === 202 && pollResult.status === "pending") {
        interval = pollResult.interval;
        continue;
      }
      if (!pollResponse.ok) throw new Error(pollResult.error || "Logowanie do GitHuba nie powiodło się.");
      if (pollResult.status !== "authorized" || !pollResult.user?.login) {
        throw new Error("GitHub nie potwierdził logowania.");
      }
      state.user = pollResult.user;
      $("#auth-dialog").close();
      updateAuthButton();
      const resumedVote = await completePendingVote();
      if (!resumedVote) setMessage(`ZALOGOWANO JAKO @${state.user.login}. MOŻESZ ODDAĆ GŁOS.`);
      return;
    }
    if (state.authInProgress) throw new Error("Kod logowania wygasł. Spróbuj ponownie.");
  } catch (error) {
    console.error("Could not complete GitHub device sign-in:", error);
    $("#auth-dialog-status").textContent = error.message || "Nie udało się rozpocząć logowania.";
    setMessage(error.message || "NIE UDAŁO SIĘ ZALOGOWAĆ DO GITHUBA.", "message-warning");
  } finally {
    state.authInProgress = false;
  }
}

$("#start-button").addEventListener("click", startGame);
$("#again-button").addEventListener("click", startGame);
$("#vote-no").addEventListener("click", () => submitVote("no"));
$("#vote-yes").addEventListener("click", () => submitVote("yes"));
$("#skip-button").addEventListener("click", skipTask);
$("#auth-button").addEventListener("click", async () => {
  if (!state.user) {
    await startGitHubAuth();
    return;
  }
  const response = await fetch("/auth/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  if (!response.ok) {
    setMessage("NIE UDAŁO SIĘ WYLOGOWAĆ. SPRÓBUJ PONOWNIE.", "message-warning");
    return;
  }
  window.location.reload();
});
$("#auth-cancel-button").addEventListener("click", () => {
  state.authInProgress = false;
  sessionStorage.removeItem(PENDING_VOTE_KEY);
  $("#auth-dialog").close();
  fetch("/auth/cancel", { method: "POST", headers: { "Content-Type": "application/json" } })
    .catch((error) => console.error("Could not cancel GitHub device sign-in:", error));
});
$("#auth-dialog").addEventListener("cancel", () => {
  state.authInProgress = false;
  sessionStorage.removeItem(PENDING_VOTE_KEY);
  fetch("/auth/cancel", { method: "POST", headers: { "Content-Type": "application/json" } })
    .catch((error) => console.error("Could not cancel GitHub device sign-in:", error));
});
$("#sound-toggle").addEventListener("click", (event) => {
  state.sound = !state.sound;
  event.currentTarget.textContent = state.sound ? "♫ ON" : "♫ OFF";
  event.currentTarget.setAttribute("aria-pressed", String(state.sound));
  event.currentTarget.setAttribute("aria-label", state.sound ? "Wyłącz dźwięk" : "Włącz dźwięk");
  if (state.sound) playTone(520);
});

document.addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
  if (state.screen === "intro" && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    startGame();
    return;
  }
  if (state.screen !== "game") return;
  const key = event.key.toLowerCase();
  if (key === "y") submitVote("yes");
  if (key === "n") submitVote("no");
  if (key === "arrowright") skipTask();
});

showScreen("intro");
writeStorage();
drawScene();
loadPublicTasks();
