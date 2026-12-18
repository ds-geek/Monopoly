/**
 * Persistence. The game and its undo history live in localStorage; in the Android app they are
 * mirrored to native Preferences too, so a WebView storage wipe does not lose a game in progress.
 */
import { importGame, exportGame } from "./engine.js";

const GAME_KEY = "boardroom-chaos-game-v2";
const UNDO_KEY = "boardroom-chaos-undo-v2";
const PREFS_KEY = "boardroom-chaos-prefs-v2";
const V1_GAME_KEY = "boardroom-chaos-state-v1";
const V1_BACKUP_KEY = "boardroom-chaos-state-v1-backup";
export const UNDO_LIMIT = 25;

const Preferences = () => globalThis.Capacitor?.Plugins?.Preferences;

export function loadGame() {
  let text = null;
  try {
    text = localStorage.getItem(GAME_KEY);
    if (text) return importGame(text);
  } catch (error) {
    // Keep the unreadable save aside before anything overwrites it, so it can still be recovered.
    console.warn("Saved game could not be loaded", error);
    try { if (text) localStorage.setItem(`${GAME_KEY}-unreadable`, text); } catch { /* storage full */ }
    return null;
  }
  return loadV1Game();
}

/**
 * A game saved by version 1.x carries over once. Its original text moves to a backup key either
 * way, so starting a new game later cannot bring the old one back.
 */
function loadV1Game() {
  let text = null;
  try { text = localStorage.getItem(V1_GAME_KEY); } catch { return null; }
  if (!text) return null;
  let game = null;
  try {
    game = importGame(text);
    localStorage.setItem(GAME_KEY, exportGame(game));
  } catch (error) { console.warn("The version 1 game could not be carried over", error); game = null; }
  try { localStorage.setItem(V1_BACKUP_KEY, text); localStorage.removeItem(V1_GAME_KEY); } catch { /* storage full: try again next launch */ }
  return game;
}

/** On native, fall back to the Preferences mirror when the WebView storage is empty. */
export async function loadNativeBackup() {
  const prefs = Preferences();
  if (!prefs) return null;
  try {
    const { value } = await prefs.get({ key: GAME_KEY });
    return value ? importGame(value) : null;
  } catch { return null; }
}

export function loadUndo() {
  try {
    const list = JSON.parse(localStorage.getItem(UNDO_KEY) || "[]");
    return Array.isArray(list) ? list.filter(item => item?.snap && item.label).slice(-UNDO_LIMIT) : [];
  } catch { return []; }
}

let mirrorTimer = null;
export function saveGame(game, undo) {
  try {
    if (!game) { localStorage.removeItem(GAME_KEY); localStorage.removeItem(UNDO_KEY); }
    else {
      const text = exportGame(game);
      localStorage.setItem(GAME_KEY, text);
      try { localStorage.setItem(UNDO_KEY, JSON.stringify(undo.slice(-UNDO_LIMIT))); }
      catch { localStorage.setItem(UNDO_KEY, JSON.stringify(undo.slice(-5))); }
    }
  } catch (error) { console.warn("Could not save", error); }
  const prefs = Preferences();
  if (prefs) {
    clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(() => {
      if (game) prefs.set({ key: GAME_KEY, value: exportGame(game) }).catch(() => {});
      else prefs.remove({ key: GAME_KEY }).catch(() => {});
    }, 400);
  }
}

const DEFAULT_PREFS = Object.freeze({
  sound: true, haptics: true, keepAwake: true, lastNames: [],
  speakClerk: true, announce: false,                      // voice output
  liveServer: "", liveRoll: true, liveTalk: true, live: null // live table: server, remote rolls, share table talk, the open room
});
export function loadPrefs() {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") }; }
  catch { return { ...DEFAULT_PREFS }; }
}
export function savePrefs(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}
