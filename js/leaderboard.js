let PLAYERS = {};
let STATS = [];
let ALL_TOURNAMENTS = null;
let TOURNAMENTS_LOADED_AT = 0;
let SEASONS = [];
let CURRENT_SEASON = "all";
let PAST_CHAMPIONS = {};

// 🔹 Leaderboard view: "standings" (default) or "weekly" (season views only)
let VIEW = "standings";
let RENDER_TOKEN = 0;

// 🔹 Rank movement baseline: standings as they were before the most recent league night
let PREV_RANKS_CACHE = { key: null, ranks: {} };

const leaderboardEl = document.getElementById("leaderboard");
const menuBtn = document.getElementById("menuBtn");
const menu = document.getElementById("menu");

menuBtn.onclick = () => menu.classList.toggle("hidden");

/********************
 * INITIAL LOAD
 ********************/

(async function initLeaderboard() {
  const [players, seasons, pastChampions] = await Promise.all([
    loadPlayers(),
    apiGet("getSeasons"),
    apiGet("getPastChampions")
  ]);

  PLAYERS = players;
  SEASONS = seasons;

  PAST_CHAMPIONS = {};
  pastChampions.forEach(p => {
    PAST_CHAMPIONS[p.playerId] = p;
  });

  const activeSeason = SEASONS.find(s => s.isActive);
  CURRENT_SEASON = activeSeason ? activeSeason.seasonId : "all";

  STATS = await apiGet("getRankings", CURRENT_SEASON === "all" ? {} : { seasonId: CURRENT_SEASON });

  renderSeasonDropdown();
  renderLeaderboard();

  // 🔥 Background tasks (non-blocking)
  prefetchTournaments();
})();

/********************
 * SEASON DROPDOWN (header)
 ********************/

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
  leaderboardEl.classList.add("is-loading");

  CURRENT_SEASON = seasonId;

  try {
    STATS = await apiGet("getRankings", seasonId === "all" ? {} : { seasonId });
    renderLeaderboard();
  } finally {
    SEASON_LOADING = false;
    if (pillBtn) pillBtn.disabled = false;
    if (pillIcon) {
      pillIcon.textContent = "⌄";
      pillIcon.classList.remove("spinning");
    }
    leaderboardEl.classList.remove("is-loading");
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

/********************
 * RANK MOVEMENT (vs. before the most recent league night)
 ********************/

// Ranks as they stood before the latest league night that has completed games,
// for the selected season (or all-time). Computed from the games themselves,
// using the same ordering as the standings: win %, point diff, wins.
function computePrevRanks(tournaments, season) {
  const weeks = new Map(); // weekKey -> completed games

  tournaments
    .filter(t => !season || tournamentInSeason(t, season))
    .forEach(t => {
      const done = t.games.filter(g => g.winner);
      if (!done.length) return;
      const k = weekStartKey(t.date);
      if (!weeks.has(k)) weeks.set(k, []);
      weeks.get(k).push(...done);
    });

  const keys = [...weeks.keys()].sort((a, b) => a - b);
  if (keys.length < 2) return {}; // no earlier league night to compare against

  const latest = keys[keys.length - 1];
  const stats = {};
  const ensure = p => (stats[p] ??= { w: 0, gp: 0, pf: 0, pa: 0 });

  keys.filter(k => k < latest).forEach(k => {
    weeks.get(k).forEach(g => {
      const s1 = Number(g.scoreTeam1);
      const s2 = Number(g.scoreTeam2);
      g.team1.forEach(p => { const r = ensure(p); r.gp++; r.pf += s1; r.pa += s2; if (g.winner === 1) r.w++; });
      g.team2.forEach(p => { const r = ensure(p); r.gp++; r.pf += s2; r.pa += s1; if (g.winner === 2) r.w++; });
    });
  });

  const ranked = Object.keys(stats).map(id => {
    const r = stats[id];
    return {
      id,
      winPct: Math.round((r.gp ? r.w / r.gp : 0) * 1000) / 1000, // same rounding as the stats sheet
      pd: r.pf - r.pa,
      wins: r.w
    };
  }).sort((a, b) => (b.winPct - a.winPct) || (b.pd - a.pd) || (b.wins - a.wins));

  const ranks = {};
  ranked.forEach((r, i) => { ranks[r.id] = i + 1; });
  return ranks;
}

function getPrevRanks() {
  if (!ALL_TOURNAMENTS) return null; // still loading

  const key = `${CURRENT_SEASON}|${TOURNAMENTS_LOADED_AT}`;
  if (PREV_RANKS_CACHE.key !== key) {
    const season = CURRENT_SEASON === "all"
      ? null
      : SEASONS.find(s => Number(s.seasonId) === Number(CURRENT_SEASON)) || { seasonId: CURRENT_SEASON };
    PREV_RANKS_CACHE = { key, ranks: computePrevRanks(ALL_TOURNAMENTS, season) };
  }
  return PREV_RANKS_CACHE.ranks;
}

function getRankChange(playerId, currentRank) {
  const prev = getPrevRanks();
  const prevRank = prev ? prev[playerId] : undefined;

  // No earlier league night, or player is new since then
  if (prevRank === undefined) {
    return { text: "—", cls: "rank-same" };
  }

  const diff = prevRank - currentRank;

  if (diff > 0) return { text: `▲ ${diff}`, cls: "rank-up" };
  if (diff < 0) return { text: `▼ ${Math.abs(diff)}`, cls: "rank-down" };

  return { text: "—", cls: "rank-same" };
}


function getChampionBadges(playerId) {
  const m = PAST_CHAMPIONS[playerId];
  if (!m) return "";

  // Newer API: one entry per medal, oldest season first -> show them in that order
  if (Array.isArray(m.medals) && m.medals.length) {
    const icon = { 1: "🥇", 2: "🥈", 3: "🥉" };
    return m.medals
      .slice()
      .sort((a, b) => a.seasonId - b.seasonId)
      .map(x => icon[x.rank] || "")
      .join("");
  }

  // Older API: counts only (grouped gold, silver, bronze)
  return "🥇".repeat(m.gold) + "🥈".repeat(m.silver) + "🥉".repeat(m.bronze);
}

/********************
 * RENDER LEADERBOARD
 ********************/

function renderLeaderboard() {
  const isSeason = CURRENT_SEASON !== "all";
  const toggle = document.getElementById("viewToggle");

  // Weekly view only makes sense inside a season
  if (!isSeason) VIEW = "standings";
  if (toggle) toggle.classList.toggle("hidden", !isSeason);

  document.getElementById("viewStandings")?.classList.toggle("active", VIEW === "standings");
  document.getElementById("viewWeekly")?.classList.toggle("active", VIEW === "weekly");

  if (VIEW === "weekly") renderWeekly();
  else renderStandings();
}

function setView(view) {
  if (VIEW === view) return;
  VIEW = view;
  renderLeaderboard();
}

function renderStandings() {
  RENDER_TOKEN++; // cancels any in-flight weekly render
  leaderboardEl.innerHTML = "";

  STATS
    .sort((a, b) =>
      (b.winPct - a.winPct) ||
      ((b.pf - b.pa) - (a.pf - a.pa)) ||
      (b.wins - a.wins)
    )
    .forEach((p, i) => {
      const name = PLAYERS[p.playerId] || `Player ${p.playerId}`;
      const pd = p.pf - p.pa;
      const rankChange = getRankChange(p.playerId, i + 1);

      const medal = i === 0 ? "gold" : i === 1 ? "silver" : i === 2 ? "bronze" : "";
      const champBadges = getChampionBadges(p.playerId);

      const row = document.createElement("div");
      row.className = "row";

      row.innerHTML = `
        <div class="badge ${medal}">${i + 1}</div>
        <div class="row-main">
          <div class="row-top">
            <div class="name-wrap">
              <span class="name">${name}</span>
              ${champBadges ? `<span class="champion-badges">${champBadges}</span>` : ""}
            </div>
            <span class="rank-change ${rankChange.cls}">${rankChange.text}</span>
          </div>
          <div class="stat-chips">
            <div class="chip"><span class="chip-val">${(p.winPct * 100).toFixed(1)}%</span><span class="chip-label">WIN</span></div>
            <div class="chip"><span class="chip-val">${p.gamesPlayed}</span><span class="chip-label">GP</span></div>
            <div class="chip"><span class="chip-val ${pd > 0 ? "pos" : pd < 0 ? "neg" : ""}">${pd > 0 ? "+" : ""}${pd}</span><span class="chip-label">PD</span></div>
          </div>
        </div>
      `;

      row.onclick = () => openPlayerModal(p);
      leaderboardEl.appendChild(row);
    });
}

/********************
 * WEEKLY WIN % (season views)
 ********************/

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function weekStartKey(date) {
  // Monday (local time) of the week containing `date`
  const d = new Date(date);
  const offset = (d.getDay() + 6) % 7;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime();
}

// Returns { weeks: [{ label, date }], players: { [playerId]: [cell|null, ...] } }
// cell = { played, w, l, cumW, cumGP, pct }  (pct = cumulative win % through that week)
function buildWeeklyTrend(tournaments, season) {
  const byWeek = new Map(); // weekKey -> { date, games: [] }

  tournaments
    .filter(t => tournamentInSeason(t, season))
    .forEach(t => {
      const key = weekStartKey(t.date);
      if (!byWeek.has(key)) byWeek.set(key, { date: new Date(t.date), games: [] });
      const wk = byWeek.get(key);
      if (new Date(t.date) < wk.date) wk.date = new Date(t.date);

      t.games.forEach(g => {
        if (!g.winner) return; // completed games only (same rule as the backend stats)
        wk.games.push(g);
      });
    });

  const keys = [...byWeek.keys()].sort((a, b) => a - b);
  const weeks = keys.map((k, i) => ({
    label: `Wk ${i + 1}`,
    date: byWeek.get(k).date
  }));

  const totals = {}; // running cumulative per player
  const players = {};

  keys.forEach((k, wi) => {
    const weekRec = {}; // this week's W/L per player

    byWeek.get(k).games.forEach(g => {
      const winners = g.winner === 1 ? g.team1 : g.team2;
      const losers = g.winner === 1 ? g.team2 : g.team1;
      winners.forEach(p => { (weekRec[p] ??= { w: 0, l: 0 }).w++; });
      losers.forEach(p => { (weekRec[p] ??= { w: 0, l: 0 }).l++; });
    });

    // Players seen so far (carry forward when they sit out a week)
    Object.keys(weekRec).forEach(p => { totals[p] ??= { w: 0, gp: 0 }; });

    Object.keys(totals).forEach(p => {
      const rec = weekRec[p];
      if (rec) {
        totals[p].w += rec.w;
        totals[p].gp += rec.w + rec.l;
      }

      players[p] ??= new Array(keys.length).fill(null);
      players[p][wi] = {
        played: !!rec,
        w: rec ? rec.w : 0,
        l: rec ? rec.l : 0,
        cumW: totals[p].w,
        cumGP: totals[p].gp,
        pct: totals[p].gp ? totals[p].w / totals[p].gp : 0
      };
    });
  });

  return { weeks, players };
}

let WEEKLY_MODE = "week"; // "week" (default) | "cumulative"

function setWeeklyMode(mode) {
  WEEKLY_MODE = mode;
  renderWeekly();
}

function heatStyle(pct) {
  // green above 50%, red below; stronger colour the further from 50%
  const strength = Math.min(1, Math.abs(pct - 0.5) * 2);
  const alpha = (0.14 + strength * 0.5).toFixed(2);
  const rgb = pct >= 0.5 ? "53,201,141" : "239,106,95";
  return `background:rgba(${rgb},${alpha})`;
}

async function renderWeekly() {
  const token = ++RENDER_TOKEN;
  const season = SEASONS.find(s => Number(s.seasonId) === Number(CURRENT_SEASON));

  leaderboardEl.innerHTML = `<p class="loading">Loading weekly trend…</p>`;

  try {
    await loadTournamentsIfNeeded();
  } catch (e) {
    if (token !== RENDER_TOKEN) return;
    leaderboardEl.innerHTML = `<p class="muted">Couldn't load weekly data.</p>`;
    return;
  }

  // A newer render (season switch / view switch) superseded this one
  if (token !== RENDER_TOKEN) return;

  if (!season) {
    leaderboardEl.innerHTML = `<p class="muted">Season not found.</p>`;
    return;
  }

  const { weeks, players } = buildWeeklyTrend(ALL_TOURNAMENTS, season);

  if (!weeks.length) {
    leaderboardEl.innerHTML = `<p class="muted">No games played this season yet.</p>`;
    return;
  }

  // Same ordering as Standings
  const ordered = STATS.slice().sort((a, b) =>
    (b.winPct - a.winPct) ||
    ((b.pf - b.pa) - (a.pf - a.pa)) ||
    (b.wins - a.wins)
  );

  const fmtDate = d => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const isCum = WEEKLY_MODE === "cumulative";

  const head = weeks.map(w =>
    `<th><span class="wk-h">${w.label}</span><span class="wk-d">${fmtDate(w.date)}</span></th>`
  ).join("");

  const body = ordered.map((p, i) => {
    const cells = players[p.playerId];
    if (!cells) return "";

    const name = PLAYERS[p.playerId] || `Player ${p.playerId}`;
    const medal = i === 0 ? "gold" : i === 1 ? "silver" : i === 2 ? "bronze" : "";
    const current = [...cells].reverse().find(Boolean);

    const tds = cells.map(c => {
      if (!c) return `<td class="empty">·</td>`;

      if (isCum) {
        return `<td style="${heatStyle(c.pct)}" class="${c.played ? "" : "carry"}">${(c.pct * 100).toFixed(0)}</td>`;
      }

      if (!c.played) return `<td class="empty">–</td>`;
      const wp = c.w / (c.w + c.l);
      return `<td style="${heatStyle(wp)}">${(wp * 100).toFixed(0)}<span class="wk-rec">${c.w}–${c.l}</span></td>`;
    }).join("");

    return `
      <tr>
        <td class="sticky-name"><span class="mini-rank ${medal}">${i + 1}</span><span class="tn">${name}</span></td>
        ${tds}
        <td class="season-col" style="${heatStyle(current.pct)}">${(current.pct * 100).toFixed(0)}</td>
      </tr>`;
  }).join("");

  leaderboardEl.innerHTML = `
    <div class="weekly-mode">
      <button class="pill ${!isCum ? "active" : ""}" onclick="setWeeklyMode('week')">THAT WEEK</button>
      <button class="pill ${isCum ? "active" : ""}" onclick="setWeeklyMode('cumulative')">SEASON TO DATE</button>
    </div>
    <div class="weekly-scroll">
      <table class="weekly-table">
        <thead><tr><th class="sticky-name">PLAYER</th>${head}<th class="season-col"><span class="wk-h">SEASON</span></th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    <p class="weekly-note">${isCum
      ? "Win % through each week. Faded = didn't play that week."
      : "Win % in that week's games only, with W–L underneath."}</p>
  `;

  // Open scrolled to the latest weeks
  const scroller = leaderboardEl.querySelector(".weekly-scroll");
  if (scroller) scroller.scrollLeft = scroller.scrollWidth;
}

/********************
 * PLAYER MODAL
 ********************/

function openPlayerModal(playerStat) {
  const playerName = PLAYERS[playerStat.playerId];
  if (!playerName) return;

  document.getElementById("playerName").innerText = playerName;
  document.getElementById("playerEmoji").innerText = "";

  const tabStats = document.getElementById("tabStats");
  const tabMatchups = document.getElementById("tabPartners");
  const statsEl = document.getElementById("playerStats");
  const matchupsEl = document.getElementById("playerPartners");

  // Reset tabs
  tabStats.classList.add("active");
  tabMatchups.classList.remove("active");
  statsEl.classList.remove("hidden");
  matchupsEl.classList.add("hidden");

  statsEl.innerHTML = `
    <div class="player-stat"><span>Games Played</span><span>${playerStat.gamesPlayed}</span></div>
    <div class="player-stat"><span>Wins</span><span>${playerStat.wins}</span></div>
    <div class="player-stat"><span>Losses</span><span>${playerStat.losses}</span></div>
    <div class="player-stat"><span>Win %</span><span>${(playerStat.winPct * 100).toFixed(1)}%</span></div>
    <div class="player-stat"><span>Points For</span><span>${playerStat.pf}</span></div>
    <div class="player-stat"><span>Points Against</span><span>${playerStat.pa}</span></div>
  `;

  tabStats.onclick = () => {
    tabStats.classList.add("active");
    tabMatchups.classList.remove("active");
    statsEl.classList.remove("hidden");
    matchupsEl.classList.add("hidden");
  };

  tabMatchups.onclick = async () => {
    tabMatchups.classList.add("active");
    tabStats.classList.remove("active");
    matchupsEl.classList.remove("hidden");
    statsEl.classList.add("hidden");

    await loadTournamentsIfNeeded();
    matchupsEl.innerHTML = renderMatchupStats(playerStat.playerId);
  };

  document.getElementById("playerBackdrop").classList.remove("hidden");
  document.getElementById("playerModal").classList.remove("hidden");
}

function closePlayerModal() {
  document.getElementById("playerBackdrop").classList.add("hidden");
  document.getElementById("playerModal").classList.add("hidden");
}

/********************
 * TOURNAMENT CACHE
 ********************/

async function loadTournamentsIfNeeded() {
  const FIVE_MIN = 5 * 60 * 1000;
  const now = Date.now();

  if (!ALL_TOURNAMENTS || now - TOURNAMENTS_LOADED_AT > FIVE_MIN) {
    ALL_TOURNAMENTS = await apiGet("getTournaments");
    TOURNAMENTS_LOADED_AT = now;
  }
}

function prefetchTournaments() {
  if (ALL_TOURNAMENTS) return;

  apiGet("getTournaments")
    .then(data => {
      ALL_TOURNAMENTS = data;
      TOURNAMENTS_LOADED_AT = Date.now();
      if (VIEW === "standings") renderLeaderboard(); // fill in rank arrows
    })
    .catch(err => {
      console.warn("Background tournament prefetch failed", err);
    });
}

/********************
 * MATCHUP STATS
 ********************/

function renderMatchupStats(playerId) {
  const partners = {};
  const opponents = {};

  // Follow the selected season (or all-time), same as the rest of the page
  const season = CURRENT_SEASON === "all"
    ? null
    : SEASONS.find(s => Number(s.seasonId) === Number(CURRENT_SEASON)) || { seasonId: CURRENT_SEASON };
  const scopeLabel = season ? (season.name || "This season") : "All-time";

  ALL_TOURNAMENTS
    .filter(t => !season || tournamentInSeason(t, season))
    .forEach(t => {
    t.games.forEach(g => {
      if (
        !Number.isFinite(g.scoreTeam1) ||
        !Number.isFinite(g.scoreTeam2) ||
        g.scoreTeam1 === g.scoreTeam2
      ) return;

      const { team1, team2, scoreTeam1, scoreTeam2 } = g;

      // Partners
      if (team1.includes(playerId)) {
        const p = team1.find(x => x !== playerId);
        if (p) {
          partners[p] ??= { gp: 0, w: 0, l: 0 };
          partners[p].gp++;
          scoreTeam1 > scoreTeam2 ? partners[p].w++ : partners[p].l++;
        }
      }

      if (team2.includes(playerId)) {
        const p = team2.find(x => x !== playerId);
        if (p) {
          partners[p] ??= { gp: 0, w: 0, l: 0 };
          partners[p].gp++;
          scoreTeam2 > scoreTeam1 ? partners[p].w++ : partners[p].l++;
        }
      }

      // Opponents
      if (team1.includes(playerId)) {
        team2.forEach(o => {
          opponents[o] ??= { gp: 0, l: 0 };
          opponents[o].gp++;
          if (scoreTeam1 < scoreTeam2) opponents[o].l++;
        });
      }

      if (team2.includes(playerId)) {
        team1.forEach(o => {
          opponents[o] ??= { gp: 0, l: 0 };
          opponents[o].gp++;
          if (scoreTeam2 < scoreTeam1) opponents[o].l++;
        });
      }
    });
  });

  const topPartners = Object.entries(partners)
    .filter(([_, s]) => s.gp >= 2)
    .map(([id, s]) => ({
      name: PLAYERS[id],
      w: s.w,
      l: s.l,
      pct: s.w / s.gp
    }))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 3);

  const toughestOpponents = Object.entries(opponents)
    .filter(([_, s]) => s.gp >= 2 && s.l > 0)
    .map(([id, s]) => ({
      name: PLAYERS[id],
      l: s.l,
      gp: s.gp,
      pct: s.l / s.gp
    }))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 3);

  let html = `<p class="muted">Showing: ${scopeLabel}</p>`;
  html += `<h3 class="partners-title">Favourite Partners</h3>`;

  html += topPartners.length
    ? topPartners.map(p => `
        <div class="player-stat">
          <span><strong>${p.name}</strong></span>
          <span>${p.w}–${p.l} (${(p.pct * 100).toFixed(0)}%)</span>
        </div>
      `).join("")
    : `<p class="muted">No partner data yet.</p>`;

  html += `<h3 class="partners-title">Toughest Opponents</h3>`;

  html += toughestOpponents.length
    ? toughestOpponents.map(o => `
        <div class="player-stat">
          <span><strong>${o.name}</strong></span>
          <span>${o.l} losses (${(o.pct * 100).toFixed(0)}%)</span>
        </div>
      `).join("")
    : `<p class="muted">No opponent data yet.</p>`;

  return html;
}
