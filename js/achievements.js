let PLAYERS = {};

const container = document.getElementById("achievements");

let SEASONS = [];
let CURRENT_SEASON = "all";
let ALL_TOURNAMENTS = null;
let ALLTIME_ROWS = null;
let ALLTIME_DUOS = null;
let RENDER_TOKEN = 0;

(async function initAchievements() {
  const [players, seasons, tournaments] = await Promise.all([
    loadPlayers(),
    apiGet("getSeasons"),
    apiGet("getTournaments")
  ]);

  PLAYERS = players;
  SEASONS = seasons;
  ALL_TOURNAMENTS = tournaments;

  const activeSeason = SEASONS.find(s => s.isActive);
  CURRENT_SEASON = activeSeason ? activeSeason.seasonId : "all";

  renderSeasonDropdown();
  renderAchievements();
})();

/***********************
 * SEASON DROPDOWN (header)
 ***********************/

let SEASON_LOADING = false;

async function switchSeason(seasonId) {
  if (SEASON_LOADING) return;
  SEASON_LOADING = true;

  const menu = document.getElementById("seasonDropdownMenu");
  if (menu) menu.classList.add("hidden");

  const pillBtn = document.getElementById("seasonPillBtn");
  const pillIcon = document.getElementById("seasonPillIcon");
  if (pillBtn) pillBtn.disabled = true;
  if (pillIcon) {
    pillIcon.textContent = "⟳";
    pillIcon.classList.add("spinning");
  }

  CURRENT_SEASON = seasonId;

  try {
    await renderAchievements();
  } finally {
    SEASON_LOADING = false;
    if (pillBtn) pillBtn.disabled = false;
    if (pillIcon) {
      pillIcon.textContent = "⌄";
      pillIcon.classList.remove("spinning");
    }
    renderSeasonDropdown();
  }
}

function toggleSeasonDropdown(e) {
  e.stopPropagation();
  const menu = document.getElementById("seasonDropdownMenu");
  if (menu) menu.classList.toggle("hidden");
}

document.addEventListener("click", (e) => {
  const wrap = document.querySelector(".season-dropdown");
  const menu = document.getElementById("seasonDropdownMenu");
  if (wrap && menu && !wrap.contains(e.target)) {
    menu.classList.add("hidden");
  }
});

function renderSeasonDropdown() {
  const label = document.getElementById("seasonPillLabel");
  const menu = document.getElementById("seasonDropdownMenu");

  const activeSeason = SEASONS.find(s => s.isActive);
  const currentLabel = CURRENT_SEASON === "all"
    ? "All-time"
    : (SEASONS.find(s => s.seasonId === CURRENT_SEASON)?.name || "Season");

  if (label) label.textContent = currentLabel.toUpperCase();
  if (!menu) return;

  menu.innerHTML = `
    ${activeSeason ? `<div onclick="switchSeason(${activeSeason.seasonId})">${activeSeason.name}</div>` : ""}
    <div onclick="switchSeason('all')">All-time</div>
    ${SEASONS.filter(s => !s.isActive).map(s => `<div onclick="switchSeason(${s.seasonId})">${s.name}</div>`).join("")}
  `;
}

/***********************
 * SEASON ACHIEVEMENTS (computed from tournaments)
 * Mirrors rebuildAchievements() / recomputeDuos() in the Apps Script,
 * but scoped to one season.
 ***********************/

function computeSeasonAchievements(tournaments, season) {
  const inSeason = tournaments
    .filter(t => tournamentInSeason(t, season))
    .sort((a, b) => Number(a.tournamentId) - Number(b.tournamentId));

  const A = {};   // playerId -> row
  const duos = {}; // "a-b" -> { p1, p2, gamesPlayed, wins }
  const streak = {};

  const ensure = p => {
    if (!A[p]) {
      A[p] = {
        playerId: p,
        name: PLAYERS[p] || `Player ${p}`,
        tournamentWins: 0,
        longestWinStreak: 0,
        gamesPlayed: 0,
        clutchWins: 0
      };
      streak[p] = 0;
    }
  };

  inSeason.forEach(t => {
    const perT = { wins: {}, pf: {}, pa: {} };

    t.games
      .slice()
      .sort((a, b) => Number(a.gameNumber) - Number(b.gameNumber))
      .forEach(g => {
        if (!g.winner) return; // completed games only

        const scoreA = Number(g.scoreTeam1);
        const scoreB = Number(g.scoreTeam2);
        const winners = g.winner === 1 ? g.team1 : g.team2;
        const losers = g.winner === 1 ? g.team2 : g.team1;

        [...g.team1, ...g.team2].forEach(ensure);
        [...g.team1, ...g.team2].forEach(p => A[p].gamesPlayed++);

        // Clutch wins
        const maxScore = Math.max(scoreA, scoreB);
        const diff = Math.abs(scoreA - scoreB);
        if (maxScore > 7 && (diff === 2 || (maxScore === 11 && diff === 1))) {
          winners.forEach(p => A[p].clutchWins++);
        }

        // Win streaks (continuous across tournaments within the season)
        winners.forEach(p => {
          streak[p]++;
          A[p].longestWinStreak = Math.max(A[p].longestWinStreak, streak[p]);
        });
        losers.forEach(p => { streak[p] = 0; });

        // Per-tournament tallies (for tournament wins)
        winners.forEach(p => { perT.wins[p] = (perT.wins[p] || 0) + 1; });
        g.team1.forEach(p => {
          perT.pf[p] = (perT.pf[p] || 0) + scoreA;
          perT.pa[p] = (perT.pa[p] || 0) + scoreB;
        });
        g.team2.forEach(p => {
          perT.pf[p] = (perT.pf[p] || 0) + scoreB;
          perT.pa[p] = (perT.pa[p] || 0) + scoreA;
        });

        // Duos
        [[g.team1, g.winner === 1], [g.team2, g.winner === 2]].forEach(([team, won]) => {
          const [x, y] = team.map(Number).sort((m, n) => m - n);
          const key = `${x}-${y}`;
          duos[key] ??= { p1: x, p2: y, gamesPlayed: 0, wins: 0, winPct: 0 };
          duos[key].gamesPlayed++;
          if (won) duos[key].wins++;
        });
      });

    // Tournament wins: only completed tournaments; most wins, tiebreak point diff
    if (String(t.status).toLowerCase() === "complete") {
      const ids = Object.keys(perT.wins).map(Number);
      if (ids.length) {
        const maxWins = Math.max(...ids.map(p => perT.wins[p]));
        const tied = ids.filter(p => perT.wins[p] === maxWins);
        const pd = p => (perT.pf[p] || 0) - (perT.pa[p] || 0);
        const bestPd = Math.max(...tied.map(pd));
        tied.filter(p => pd(p) === bestPd).forEach(p => { A[p].tournamentWins++; });
      }
    }
  });

  Object.values(duos).forEach(d => { d.winPct = d.gamesPlayed ? d.wins / d.gamesPlayed : 0; });

  return { rows: Object.values(A), duos: Object.values(duos) };
}

/***********************
 * RENDER PAGE
 ***********************/

async function renderAchievements() {
  const token = ++RENDER_TOKEN;
  let rows, duos, minDuoGames;

  if (CURRENT_SEASON === "all") {
    container.innerHTML = `<p class="loading">Loading achievements…</p>`;

    if (!ALLTIME_ROWS) {
      [ALLTIME_ROWS, ALLTIME_DUOS] = await Promise.all([
        apiGet("getAchievements"),
        apiGet("getDuos")
      ]);
    }
    if (token !== RENDER_TOKEN) return;

    rows = ALLTIME_ROWS;
    duos = ALLTIME_DUOS;
    minDuoGames = 4;
  } else {
    const season = SEASONS.find(s => Number(s.seasonId) === Number(CURRENT_SEASON));
    const computed = computeSeasonAchievements(ALL_TOURNAMENTS, season || {});
    rows = computed.rows;
    duos = computed.duos;
    minDuoGames = 2; // seasons are shorter than all-time
  }

  container.innerHTML = "";

  renderTop3({
    title: "Tournament Champion",
    subtitle: "Most tournament wins",
    icon: "🏆",
    rows,
    valueKey: "tournamentWins",
    unit: "titles"
  });

  renderTop3({
    title: "Streak Master",
    subtitle: "Longest win streak",
    icon: "🔥",
    rows,
    valueKey: "longestWinStreak",
    unit: "game streak"
  });

  renderTop3({
    title: "Clutch Factor",
    subtitle: "Most sudden-death wins",
    icon: "🧊",
    rows,
    valueKey: "clutchWins",
    unit: "clutch wins"
  });

  renderTopDuos({
    title: "Top Duos",
    subtitle: "Highest win %",
    icon: "🤝",
    duos,
    minGames: minDuoGames
  });

  renderTop3({
    title: "Ever-Present",
    subtitle: "Most games played",
    icon: "🧱",
    rows,
    valueKey: "gamesPlayed",
    unit: "games played"
  });
}


/***********************
 * RENDER HELPERS
 ***********************/

function renderTop3({ title, subtitle, icon, rows, valueKey, unit }) {
  const card = document.createElement("div");
  card.className = "trophy-card";

  const top = rows
    .filter(r => Number(r[valueKey]) > 0)
    .sort((a, b) => b[valueKey] - a[valueKey])
    .slice(0, 5);

  let html = `
    <div class="trophy-header">
      <span class="trophy-icon">${icon}</span>
      <div>
        <h3>${title}</h3>
        <p class="trophy-sub">${subtitle}</p>
      </div>
    </div>
  `;

  if (top.length === 0) {
    html += `<p class="muted">No data yet.</p>`;
  } else {
    html += `<div class="trophy-list">`;
    top.forEach((r, i) => {
      const medal = i === 0 ? "gold" : i === 1 ? "silver" : i === 2 ? "bronze" : "";
      html += `
        <div class="trophy-row">
          <div class="mini-badge ${medal}">${i + 1}</div>
          <span class="trophy-name">${r.name}</span>
          <span class="trophy-value">${r[valueKey]}${unit ? ` <span class="trophy-unit">${unit}</span>` : ""}</span>
        </div>
      `;
    });
    html += `</div>`;
  }

  card.innerHTML = html;
  container.appendChild(card);
}


function renderTopDuos({ title, subtitle, icon, duos, minGames }) {
  const card = document.createElement("div");
  card.className = "trophy-card";

  const top = duos
    .filter(d => d.gamesPlayed >= minGames)
    .sort((a, b) =>
      (b.winPct - a.winPct) ||
      (b.wins - a.wins) ||
      (b.gamesPlayed - a.gamesPlayed)
    )
    .slice(0, 5);

  let html = `
    <div class="trophy-header">
      <span class="trophy-icon">${icon}</span>
      <div>
        <h3>${title}</h3>
        <p class="trophy-sub">${subtitle}</p>
      </div>
    </div>
  `;

  if (top.length === 0) {
    html += `<p class="muted">No duo data yet.</p>`;
  } else {
    html += `<div class="trophy-list">`;
    top.forEach((d, i) => {
      const name1 = PLAYERS[d.p1] || `Player ${d.p1}`;
      const name2 = PLAYERS[d.p2] || `Player ${d.p2}`;
      const pct = Math.round(d.winPct * 100);
      const losses = d.gamesPlayed - d.wins;
      const medal = i === 0 ? "gold" : i === 1 ? "silver" : i === 2 ? "bronze" : "";

      html += `
        <div class="trophy-row">
          <div class="mini-badge ${medal}">${i + 1}</div>
          <span class="trophy-name">${name1} & ${name2}</span>
          <span class="trophy-value">${d.wins}–${losses} <span class="trophy-unit">${pct}%</span></span>
        </div>
      `;
    });
    html += `</div>`;
  }

  card.innerHTML = html;
  container.appendChild(card);
}
