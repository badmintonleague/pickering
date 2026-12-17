const container = document.getElementById("tournaments");

let CURRENT = {
  tournamentId: null,
  gameNumber: null,
  scoreA: 0,
  scoreB: 0,
  completeTournamentId: null,
  cancelTournamentId: null
};

// ✅ FIX #2: tournament cache
let TOURNAMENT_CACHE = null;

async function getTournamentsCached(force = false) {
  if (TOURNAMENT_CACHE && !force) return TOURNAMENT_CACHE;
  TOURNAMENT_CACHE = await apiGet("getTournaments");
  return TOURNAMENT_CACHE;
}

/****************
 * SPEED HELPERS
 * - rankings (only used for win odds) are cached, not re-fetched on every render
 * - writes run through one queue (the backend takes a lock per write)
 * - saves / complete / cancel update the screen immediately, then sync in the background
 ****************/

let RANKINGS_CACHE = null;

async function getRankingsStats(force = false) {
  if (RANKINGS_CACHE && !force) return RANKINGS_CACHE;

  const rows = await apiGet("getRankings");
  const byId = {};
  rows.forEach(r => (byId[r.playerId] = r));
  RANKINGS_CACHE = byId;
  return byId;
}

let WRITE_QUEUE = Promise.resolve();
let PENDING_OPS = 0;   // writes not yet confirmed by the server
let MUTATION_SEQ = 0;  // bumped on every local (optimistic) change
let LAST_ACTIVE_COUNT = 0;

function enqueueWrite(fn) {
  const run = WRITE_QUEUE.then(fn);
  WRITE_QUEUE = run.catch(() => {}); // a failure must not block later writes
  return run;
}

function refreshEyebrow() {
  const eyebrow = document.getElementById("tournamentsEyebrow");
  if (!eyebrow) return;

  eyebrow.textContent = PENDING_OPS > 0
    ? "SAVING…"
    : LAST_ACTIVE_COUNT === 0
      ? "NO ACTIVE MATCHES"
      : `${LAST_ACTIVE_COUNT} ACTIVE ${LAST_ACTIVE_COUNT === 1 ? "MATCH" : "MATCHES"}`;
}

// Warn before leaving the page while something is still saving
window.addEventListener("beforeunload", e => {
  if (PENDING_OPS > 0) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// Pull fresh data from the server, unless local changes happened meanwhile
// (a later sync will pick things up once all writes have landed).
async function syncFromServer() {
  if (PENDING_OPS > 0) return;

  const seq = MUTATION_SEQ;
  const fresh = await apiGet("getTournaments");

  if (PENDING_OPS > 0 || seq !== MUTATION_SEQ) return;

  TOURNAMENT_CACHE = fresh;
  render({ silent: true });

  // stats changed on the server; refresh odds data for the next render
  getRankingsStats(true).catch(() => {});
}

// Same ordering the backend uses to pick the "current" game
function localCurrentGame(t) {
  let next = null;
  let max = 0;

  t.games.forEach(g => {
    max = Math.max(max, Number(g.gameNumber));
    const a = Number(g.scoreTeam1) || 0;
    const b = Number(g.scoreTeam2) || 0;
    if (a === 0 && b === 0 && (next === null || g.gameNumber < next)) next = g.gameNumber;
  });

  return next === null ? max + 1 : next;
}

// Optimistic write: apply locally now, send in the background, roll back on failure
async function optimisticWrite({ apply, undo, send, failMessage }) {
  MUTATION_SEQ++;
  apply();
  render({ silent: true });

  PENDING_OPS++;
  refreshEyebrow();

  try {
    const res = await enqueueWrite(send);
    if (res && res.error) throw new Error(res.error);
  } catch (err) {
    console.error(err);
    MUTATION_SEQ++;
    undo();
    render({ silent: true });
    alert(failMessage);
  } finally {
    PENDING_OPS--;
    refreshEyebrow();
  }

  syncFromServer().catch(err => console.warn("Background sync failed", err));
}

/****************
 * RENDER PAGE
 ****************/

async function render({ silent = false } = {}) {
  // ✅ FIX #1: instant UI paint (skipped for silent re-renders so nothing flashes)
  if (!silent) {
    container.innerHTML = `
      <button class="start-btn">+ Start New Tournament</button>
      <p class="loading">Loading tournaments…</p>
    `;
  }

  // load in parallel; players/tournaments/rankings are cached after the first load
  const [players, data, statsById] = await Promise.all([
    loadPlayers(),
    getTournamentsCached(),
    getRankingsStats().catch(() => ({})) // odds are optional; never block the page on them
  ]);

  container.innerHTML = "";

  // START TOURNAMENT BUTTON
  const startBtn = document.createElement("button");
  startBtn.className = "start-btn";
  startBtn.innerText = "+ Start New Tournament";
  startBtn.onclick = () => openStartModal(players, data);
  container.appendChild(startBtn);

  const active = data.filter(t => t.status === "active");

  LAST_ACTIVE_COUNT = active.length;
  refreshEyebrow();

  if (active.length === 0) {
    const msg = document.createElement("p");
    msg.className = "empty-msg";
    msg.innerText = "No active tournaments.";
    container.appendChild(msg);
    return;
  }

  active.forEach(t => {
    const tCard = document.createElement("div");
    tCard.className = "t-card";

    const completedCount = t.games.filter(g => g.scoreTeam1 || g.scoreTeam2).length;

    tCard.innerHTML = `
      <div class="t-header-row">
        <div class="t-id">
          <span class="t-label">TOURNAMENT</span>
          <span class="t-number">#${t.tournamentId}</span>
        </div>
        <button class="stats-btn">Stats ▾</button>
      </div>
      <span class="progress-chip">${completedCount} / ${t.games.length} GAMES</span>
      <div class="tournament-stats hidden"></div>
      <div class="games"></div>
    `;

    // STATS TOGGLE
    const statsBtn = tCard.querySelector(".stats-btn");
    const statsContainer = tCard.querySelector(".tournament-stats");

    statsBtn.onclick = () => {
      const isHidden = statsContainer.classList.contains("hidden");
      statsContainer.classList.toggle("hidden");
      statsBtn.innerText = isHidden ? "Hide Stats ▴" : "Stats ▾";

      if (isHidden && statsContainer.innerHTML === "") {
        renderTournamentStats(t, players, statsContainer);
      }
    };

    // GAMES
    const gamesEl = tCard.querySelector(".games");

    t.games.forEach(g => {
      const gameDiv = document.createElement("div");
      gameDiv.className =
        "game-row" + (g.gameNumber === t.currentGame ? " current" : "");

      const team1Names = g.team1.map(id => players[id]).join(" + ");
      const team2Names = g.team2.map(id => players[id]).join(" + ");

      const hasScore = g.scoreTeam1 || g.scoreTeam2;
      const team1Won = hasScore && g.scoreTeam1 > g.scoreTeam2;
      const team2Won = hasScore && g.scoreTeam2 > g.scoreTeam1;

      if (hasScore) gameDiv.classList.add("completed");

      let odds1Html = "";
      let odds2Html = "";
      let centerHtml = `<span class="vs">VS</span>`;

      if (!hasScore) {
        const odds = getTeamWinOdds(g.team1, g.team2, statsById);
        const pct1 = Math.round(odds.p1 * 100);
        const pct2 = 100 - pct1;

        odds1Html = `<span class="odds-badge ${pct1 >= pct2 ? "fav" : "dog"}">${pct1}%</span>`;
        odds2Html = `<span class="odds-badge ${pct2 > pct1 ? "fav" : "dog"}">${pct2}%</span>`;
      } else {
        centerHtml = `<span class="score">${g.scoreTeam1}–${g.scoreTeam2}</span>`;
      }

      gameDiv.innerHTML = `
        <div class="game-num">G${g.gameNumber}</div>
        <div class="matchup">
          <div class="side ${team1Won ? "win" : ""}">
            <span class="side-names">${team1Names}</span>
            ${odds1Html}
          </div>
          <div class="vs-score">${centerHtml}</div>
          <div class="side ${team2Won ? "win" : ""}">
            <span class="side-names">${team2Names}</span>
            ${odds2Html}
          </div>
        </div>
      `;

      gameDiv.onclick = () =>
        openScoreModal(t, g, team1Names, team2Names);

      gamesEl.appendChild(gameDiv);
    });

    // ACTION BUTTONS
    const buttonRow = document.createElement("div");
    buttonRow.className = "tournament-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "cancel-tournament-btn";
    cancelBtn.innerText = "Cancel";
    cancelBtn.onclick = () => openCancelModal(t.tournamentId);

    const completeBtn = document.createElement("button");
    completeBtn.className = "complete-btn";
    completeBtn.innerText = "Complete";
    completeBtn.onclick = () => openCompleteModal(t.tournamentId);

    buttonRow.appendChild(cancelBtn);
    buttonRow.appendChild(completeBtn);
    tCard.appendChild(buttonRow);

    container.appendChild(tCard);
  });
}

/***********************
 * WIN ODDS (based on career winPct)
 ***********************/

function getTeamWinOdds(team1, team2, statsById) {
  const teamStrength = ids => {
    const vals = ids.map(id => {
      const s = statsById[id];
      if (!s || !s.gamesPlayed) return 0.5; // no history yet -> coin flip
      return Number(s.winPct);
    });
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  };

  const s1 = teamStrength(team1);
  const s2 = teamStrength(team2);
  const total = s1 + s2;

  let p1 = total > 0 ? s1 / total : 0.5;
  p1 = Math.min(0.9, Math.max(0.1, p1)); // never show a "sure thing"

  return { p1, p2: 1 - p1 };
}

/***********************
 * TOURNAMENT STATS
 ***********************/

function renderTournamentStats(tournament, players, container) {
  const stats = {};

  tournament.games.forEach(g => {
    if (!g.scoreTeam1 && !g.scoreTeam2) return;

    const team1 = g.team1;
    const team2 = g.team2;
    const scoreA = g.scoreTeam1;
    const scoreB = g.scoreTeam2;

    [...team1, ...team2].forEach(p => {
      if (!stats[p]) stats[p] = { gp: 0, w: 0, l: 0, pf: 0, pa: 0 };
      stats[p].gp++;
    });

    if (scoreA > scoreB) {
      team1.forEach(p => stats[p].w++);
      team2.forEach(p => stats[p].l++);
    } else {
      team2.forEach(p => stats[p].w++);
      team1.forEach(p => stats[p].l++);
    }

    team1.forEach(p => {
      stats[p].pf += scoreA;
      stats[p].pa += scoreB;
    });

    team2.forEach(p => {
      stats[p].pf += scoreB;
      stats[p].pa += scoreA;
    });
  });

  Object.entries(stats)
    .sort((a, b) => {
      // 1️⃣ Wins
      if (b[1].w !== a[1].w) {
        return b[1].w - a[1].w;
      }
    
      // 2️⃣ Point Differential (PF - PA)
      const diffA = a[1].pf - a[1].pa;
      const diffB = b[1].pf - b[1].pa;
      return diffB - diffA;
    })

    .forEach(([pid, s]) => {
      const row = document.createElement("div");
      row.className = "player-stat";

      row.innerHTML = `
        <div class="stat-name">${players[pid]}</div>
        <div class="stat-row">
          <div><span>GP</span><strong>${s.gp}</strong></div>
          <div><span>W</span><strong>${s.w}</strong></div>
          <div><span>L</span><strong>${s.l}</strong></div>
          <div><span>PF</span><strong>${s.pf}</strong></div>
          <div><span>PA</span><strong>${s.pa}</strong></div>
        </div>
      `;

      container.appendChild(row);
    });
}

/****************
 * START TOURNAMENT
 ****************/

function openStartModal(players, tournaments) {
  const activePlayers = new Set();

  tournaments
    .filter(t => t.status === "active")
    .forEach(t => {
      t.games.forEach(g => {
        [...g.team1, ...g.team2].forEach(p => activePlayers.add(p));
      });
    });

  const list = document.getElementById("playerSelect");
  list.innerHTML = "";

  const createBtn = document.querySelector("#startModal .submit-btn");
  createBtn.innerText = "Create Tournament";
  createBtn.disabled = true;

  function updateButton() {
    const checked = document.querySelectorAll(
      "#playerSelect input[type=checkbox]:checked"
    ).length;

    createBtn.innerText =
      checked === 0
        ? "Create Tournament"
        : `Create Tournament (${checked} players)`;

    createBtn.disabled = checked < 4;
  }

  Object.entries(players).forEach(([id, name]) => {
    const disabled = activePlayers.has(Number(id));

    const row = document.createElement("div");
    row.style.marginBottom = "8px";

    row.innerHTML = `
      <label>
        <input type="checkbox" value="${id}" ${disabled ? "disabled" : ""}>
        ${name} ${disabled ? "(in active tournament)" : ""}
      </label>
    `;

    row.querySelector("input").addEventListener("change", updateButton);
    list.appendChild(row);
  });

  updateButton();

  document.getElementById("startBackdrop").classList.remove("hidden");
  document.getElementById("startModal").classList.remove("hidden");
}

function closeStartModal() {
  document.getElementById("startBackdrop").classList.add("hidden");
  document.getElementById("startModal").classList.add("hidden");
}

async function createTournament() {
  const btn = document.getElementById("createTournamentBtn");

  btn.disabled = true;
  btn.innerText = "Creating…";

  const checkboxes = document.querySelectorAll(
    "#playerSelect input[type=checkbox]:checked"
  );

  const playerIds = Array.from(checkboxes).map(cb => Number(cb.value));

  if (playerIds.length < 4) {
    alert("Select at least 4 players.");
    btn.disabled = false;
    btn.innerText = "Create Tournament";
    return;
  }

  try {
    // queue behind any scores still saving (the backend locks per write)
    const res = await enqueueWrite(() => apiPost({
      action: "startTournament",
      playerIds
    }));

    if (res.error) throw new Error(res.error);

    // fetch the new schedule first, then swap it in with no loading flash
    MUTATION_SEQ++;
    TOURNAMENT_CACHE = await apiGet("getTournaments");
    closeStartModal();
    render({ silent: true });

  } catch (err) {
    console.error(err);
    btn.disabled = false;
    btn.innerText = "Create Tournament";
  }
}

/****************
 * SCORE MODAL
 ****************/

async function saveScore() {
  const { tournamentId, gameNumber, scoreA, scoreB } = CURRENT;

  const t = TOURNAMENT_CACHE.find(x => x.tournamentId === tournamentId);
  const g = t && t.games.find(x => x.gameNumber === gameNumber);

  if (!g) {
    alert("Couldn't find that game. Please refresh.");
    return;
  }

  const prev = {
    scoreTeam1: g.scoreTeam1,
    scoreTeam2: g.scoreTeam2,
    winner: g.winner,
    currentGame: t.currentGame
  };

  closeModal(); // the score shows on screen right away; saving continues in the background

  optimisticWrite({
    apply: () => {
      g.scoreTeam1 = scoreA;
      g.scoreTeam2 = scoreB;
      g.winner = scoreA > scoreB ? 1 : 2; // same rule as the backend
      t.currentGame = localCurrentGame(t);
    },
    undo: () => {
      // only roll back if nothing newer was entered for this game meanwhile
      if (g.scoreTeam1 === scoreA && g.scoreTeam2 === scoreB) {
        g.scoreTeam1 = prev.scoreTeam1;
        g.scoreTeam2 = prev.scoreTeam2;
        g.winner = prev.winner;
        t.currentGame = localCurrentGame(t);
      }
    },
    send: () => apiPost({
      action: "submitScore",
      tournamentId,
      gameNumber,
      scoreTeam1: scoreA,
      scoreTeam2: scoreB
    }),
    failMessage: `Couldn't save Game ${gameNumber}. The score was reverted, so please try again.`
  });
}

function openScoreModal(tournament, game, team1, team2) {
  CURRENT.tournamentId = tournament.tournamentId;
  CURRENT.gameNumber = game.gameNumber;
  CURRENT.scoreA = game.scoreTeam1 || 0;
  CURRENT.scoreB = game.scoreTeam2 || 0;

  document.getElementById("modalTitle").innerText = `Game ${game.gameNumber}`;
  document.getElementById("modalTeamA").innerText = team1;
  document.getElementById("modalTeamB").innerText = team2;

  document.getElementById("scoreA").innerText = CURRENT.scoreA;
  document.getElementById("scoreB").innerText = CURRENT.scoreB;

  const saveBtn = document.getElementById("saveScoreBtn");
  saveBtn.disabled = false;
  saveBtn.innerText = "Save Score";

  document.getElementById("modalBackdrop").classList.remove("hidden");
  document.getElementById("scoreModal").classList.remove("hidden");
}

function closeModal() {
  document.getElementById("modalBackdrop").classList.add("hidden");
  document.getElementById("scoreModal").classList.add("hidden");
}

function changeScore(team, delta) {
  if (team === "a") {
    CURRENT.scoreA = Math.max(0, CURRENT.scoreA + delta);
    document.getElementById("scoreA").innerText = CURRENT.scoreA;
  } else {
    CURRENT.scoreB = Math.max(0, CURRENT.scoreB + delta);
    document.getElementById("scoreB").innerText = CURRENT.scoreB;
  }
}

/***********************
 * COMPLETE / CANCEL
 ***********************/

function openCompleteModal(tournamentId) {
  CURRENT.completeTournamentId = tournamentId;
  document.getElementById("completeBackdrop").classList.remove("hidden");
  document.getElementById("completeModal").classList.remove("hidden");
}

function openCancelModal(tournamentId) {
  CURRENT.cancelTournamentId = tournamentId;
  document.getElementById("cancelBackdrop").classList.remove("hidden");
  document.getElementById("cancelModal").classList.remove("hidden");
}

function closeCompleteModal() {
  document.getElementById("completeBackdrop").classList.add("hidden");
  document.getElementById("completeModal").classList.add("hidden");
}

function closeCancelModal() {
  document.getElementById("cancelBackdrop").classList.add("hidden");
  document.getElementById("cancelModal").classList.add("hidden");
}



function confirmCompleteTournament() {
  const tournamentId = CURRENT.completeTournamentId;
  const t = TOURNAMENT_CACHE.find(x => x.tournamentId === tournamentId);
  if (!t) return;

  const prevStatus = t.status;
  closeCompleteModal();

  optimisticWrite({
    apply: () => { t.status = "complete"; },
    undo: () => { t.status = prevStatus; },
    send: () => apiPost({ action: "completeTournament", tournamentId }),
    failMessage: "Couldn't complete the tournament. It was restored, so please try again."
  });
}


function confirmCancelTournament() {
  const tournamentId = CURRENT.cancelTournamentId;
  const t = TOURNAMENT_CACHE.find(x => x.tournamentId === tournamentId);
  if (!t) return;

  const prevStatus = t.status;
  closeCancelModal();

  optimisticWrite({
    apply: () => { t.status = "deleted"; },
    undo: () => { t.status = prevStatus; },
    send: () => apiPost({ action: "cancelTournament", tournamentId }),
    failMessage: "Couldn't cancel the tournament. It was restored, so please try again."
  });
}


// ✅ initial load
render();
