// WebSocket transport for PvP: connection lifecycle and JSON framing only.
// What each server message *means* is game logic and lives in game.js; this
// module just delivers parsed messages and sends objects as JSON.
let ws = null;
let connected = false;
let keepAliveTimer = null;

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/ws`;
}

export function isConnected() {
  return connected;
}

// No-op until the socket is open (or after it closes).
export function sendMessage(obj) {
  if (connected) ws.send(JSON.stringify(obj));
}

// Free hosting puts an idle server to sleep. While this page is open, a cheap
// request every few minutes keeps it awake (it can't help once every tab is closed).
export function startKeepAlive(intervalMs = 4 * 60 * 1000) {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    fetch("/health", { cache: "no-store" }).catch(() => {});
  }, intervalMs);
}

/** Lifetime leaderboard rows ({name,kills,deaths,wins}) or [] if the server can't say. */
export async function fetchLeaderboard() {
  try {
    const res = await fetch("/stats", { cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.leaderboard) ? data.leaderboard : [];
  } catch (e) {
    return [];
  }
}

// Leaves the match on purpose: the server sees the socket close and tells the others "playerLeft".
export function disconnect() {
  if (!ws) return;
  ws.onclose = null; // an intentional close isn't a "Disconnected from server" error
  ws.onerror = null;
  ws.onmessage = null;
  ws.close();
  ws = null;
  connected = false;
}

/**
 * Opens the connection and joins under `playerName`.
 * `room` is { mode: "quick" | "create" | "code", code, map, gameMode } -- which lobby to end up in.
 * `gameMode` is "ffa" (default, if omitted) or "domination"; it's a separate axis from `mode`
 * (which just says how to find/create the room itself).
 * onMessage(msg) gets every parsed server message; onStatus(text) gets
 * connection problems ("Disconnected from server", "Connection error").
 */
export function connect(playerName, room, onMessage, onStatus) {
  ws = new WebSocket(wsUrl());
  ws.onopen = () => {
    connected = true;
    sendMessage({
      type: "join", name: playerName, mode: room.mode, code: room.code || "", map: room.map || "",
      gameMode: room.gameMode || "ffa"
    });
  };
  ws.onclose = () => {
    connected = false;
    onStatus("Disconnected from server");
  };
  ws.onerror = () => onStatus("Connection error");
  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (e) {
      return;
    }
    onMessage(msg);
  };
}
