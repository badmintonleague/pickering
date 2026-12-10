const API_URL = "https://script.google.com/macros/s/AKfycbxThMsJyVLa8dU-1OEbOHt1elMDDiZpwtPBIIU-8VwSHYu6IfrawuaGs5sVWGsdccKv9g/exec";

let PLAYER_MAP = null;

async function loadPlayers() {
  if (PLAYER_MAP) return PLAYER_MAP;

  const res = await fetch(`${API_URL}?action=getPlayers`);
  const players = await res.json();

  PLAYER_MAP = {};
  players.forEach(p => {
    PLAYER_MAP[p.id] = p.name;
  });

  return PLAYER_MAP;
}

async function apiGet(action, params = {}) {
  const query = new URLSearchParams({ action, ...params }).toString();
  const res = await fetch(`${API_URL}?${query}`);
  return res.json();
}

async function apiPost(payload) {
  const res = await fetch(API_URL, {
    method: "POST",
    body: JSON.stringify(payload)
  });
  return res.json();
}


/* Shared: does this tournament belong to the given season? */
function tournamentInSeason(t, season) {
  // Prefer the explicit seasonId on the tournament when the API provides it
  if (t.seasonId !== undefined && t.seasonId !== null && t.seasonId !== "") {
    return Number(t.seasonId) === Number(season.seasonId);
  }

  // Fallback: season date range
  const ts = new Date(t.date).getTime();
  const start = new Date(season.startDate).getTime();
  const end = new Date(season.endDate).getTime();
  if (isNaN(ts)) return false;
  if (!isNaN(start) && ts < start) return false;
  if (!isNaN(end) && ts > end + 24 * 60 * 60 * 1000 - 1) return false;
  return true;
}
