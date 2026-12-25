/**
 * The live-table player screen: what a remote player sees after opening a ?join=CODE link. It follows the
 * host's game (the board, the turn, the players, the market, the deals, and a feed of what happens and what
 * is said). Before the game a player adds their own name to the host's setup; during it they take their seat,
 * which the host lets their device into once (R-30). From then on they make their own moves here: their turn
 * (roll, buy, pay, cards, jail, end the turn) and, any time, their own money, deeds and shares (buy and sell at
 * market, borrow, mortgage, build, auctions and sealed bids, deals, bills). They can also chat, ask the clerk,
 * talk through a live microphone, send a voice sample for the clerk and hear events read aloud.
 * Nothing here changes the game by itself: every move goes to the host's device, which checks and applies it.
 * Every update from the relay is validated (engine.importGame) and all text is escaped before it is shown.
 */
import * as E from "./engine.js";
import { SQUARES, DEED } from "./board.js";
import { LiveLink, PROTOCOL, DEFAULT_LIVE_SERVER, isRoomCode, liveUrls } from "./live.js";
import { renderBoard, tokenLabels, inkOn, turnStatus } from "./boardview.js";
import { narration } from "./narrate.js";
import { listen, speak, canSpeak, stopSpeaking, onSpeaking, BrowserRecognition, nativeSpeech } from "./speech.js";
import { startListening, recordClip } from "./listener.js";
import { rentTable, sheetFrame, sharePreview, sellPreview, whyPrice } from "./sheets.js";
import { breakingView, diceBlock, landingCard, drawnCard, auctionCard } from "./views.js";
import { isNative } from "./native.js";
import { loadPrefs } from "./store.js";
import * as L from "./language.js";
import { esc, usd, usd2, icon, btn, field, safeColor, groupColor, changeChip, sparkline, statusChip, plural, ownersLine, buildingsBadge, assetText, die, sel, chk, pct } from "./ui.js";

const STORE_KEY = "boardroom-chaos-viewer-v1";
const TABS = new Set(["setup", "play", "deals", "market", "board", "log"]);
const STATUS_TEXT = { connecting: "Connecting…", retrying: "Reconnecting…", open: "Live", failed: "Disconnected", closed: "Disconnected", ended: "Ended" };
const FAILURES = {
  full: "This table is full.",
  version: "This table runs a different version of Boardroom Chaos. Reload the page; if that does not help, the host needs to update.",
  removed: "The host removed you from this table.",
  rejected: "The live server rejected this connection.",
  bad_url: "The live server address is not valid."
};
const MOVE_WAIT_MS = 15_000;

const cleanLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const $ = id => document.getElementById(id);
const num = value => { const n = Number(String(value ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
const isSeatId = seat => typeof seat === "string" && /^P\d{1,2}$/.test(seat);
const isToken = token => typeof token === "string" && /^[a-f0-9]{32}$/.test(token);

/* ------------------------------------------------------------------ state ------------------------------------------------------------------ */

const code = cleanLine(new URLSearchParams(location.search).get("join"), 12).toUpperCase();
const stored = (() => {
  try { const x = JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); return x && typeof x === "object" ? x : {}; } catch { return {}; }
})();
const store = () => {
  // Keep the newest few of each: one entry per table or game visited.
  for (const key of ["seats", "tokens", "joined", "onboarded"]) {
    const map = stored[key];
    if (!map || typeof map !== "object") continue;
    const keys = Object.keys(map);
    for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete map[k];
  }
  try { localStorage.setItem(STORE_KEY, JSON.stringify(stored)); } catch { /* private mode */ }
};

const v = {
  status: "connecting", error: "", hostOnline: null, me: null, peers: [], opened: 0,
  game: null, view: null, settings: { roll: true, talk: true, devices: false, seats: "ask", moves: "apply", language: "en" },
  feed: [], pending: [],
  name: cleanLine(stored.name, 24), seat: null, chose: false,
  // The seat the host let this device into ({ seat, token, game }), a seat asked for, the name added to the setup.
  grant: null, claim: null, claimedFor: "", joined: cleanLine(stored.joined?.[code], 20) || null, joinDraft: null,
  moves: [], local: { realDice: null, cardMode: "app", cardAmount: "", cardSquare: 0, bids: {} },
  readAloud: false, panel: "feed", sheet: null, toClerk: stored.toClerk !== false,
  mic: "idle", micSession: null, liveMic: null, liveMicState: "idle", rollWaitUntil: 0, toast: null, toastTimer: null,
  sample: "idle", micTest: null, turnKey: "", rejoined: 0
};
/** This host lets players' devices make moves (2.4 on); an older host only takes rolls from a seat picked here. */
const devices = () => v.settings.devices === true;

/* ------------------------------------------------------------------ connection ------------------------------------------------------------------ */

function serverAddress() {
  if (!isNative()) return location.origin;
  const prefs = loadPrefs();
  return prefs.liveServer || DEFAULT_LIVE_SERVER || "";
}

let link = null;

function connect() {
  let urls;
  try { urls = liveUrls(serverAddress(), code); }
  catch { v.status = "failed"; v.error = "Set the live server in Settings first (Settings → Live table)."; render(); return; }
  link = new LiveLink({
    url: urls.socket,
    hello: () => ({ t: "hello", v: PROTOCOL, role: "viewer", name: v.name || "Guest", seat: v.seat }),
    onMessage: message,
    onStatus: (status, info = {}) => {
      if (v.status === "ended") return;
      v.status = status;
      // Each connection is a new device to the host: the seat is asked for again, with its token.
      if (status === "open") { v.opened += 1; v.claimedFor = ""; v.grant = null; v.moves = []; }
      if (status === "failed") { v.error = FAILURES[info.code] || info.message || "The connection to the table was lost."; stopLiveMic(); }
      render();
    }
  });
  link.open();
}

function message(msg) {
  switch (msg.t) {
    case "welcome":
      v.me = typeof msg.id === "string" ? msg.id : null;
      v.hostOnline = Boolean(msg.host);
      v.peers = cleanPeers(msg.peers);
      reclaim();
      break;
    case "peers": v.peers = cleanPeers(msg.list); v.hostOnline = v.peers.some(p => p.role === "host"); break;
    case "host":
      v.hostOnline = Boolean(msg.online);
      // A host that went away may have restarted and forgotten this device: ask for the seat again, and
      // for a place on the setup list. Moves it was holding for approval went with it.
      if (v.hostOnline) {
        v.claimedFor = ""; v.grant = null; reclaim();
        if (v.moves.some(m => m.waiting)) showToast("The host came back: send any move still waiting again.");
        v.moves = [];
        if (!v.game && v.joined && devices()) link?.send({ t: "join", name: v.joined });
      }
      break;
    case "state": receiveState(msg); return;
    case "events": v.feed = (Array.isArray(msg.list) ? msg.list : []).map(cleanEvent).filter(Boolean).slice(-60); break;
    case "event": {
      const e = cleanEvent(msg);
      if (!e) return;
      v.feed.push(e);
      if (v.feed.length > 80) v.feed.shift();
      if (e.kind === "clerk") v.pending = v.pending.filter(p => p.text !== e.ask);
      if (v.readAloud && e.kind === "clerk" && !e.error) say(["The clerk says:", e.text, e.question, e.ruling && `Ruling: ${e.ruling}.`].filter(Boolean).join(" "));
      break;
    }
    case "notice": {
      const text = cleanLine(msg.text, 200);
      if (!text) return;
      v.feed.push({ kind: "notice", at: Date.now(), text });
      // The host turned a clerk question away: it is no longer waiting.
      if (msg.clerk === true) v.pending.pop();
      showToast(text);
      break;
    }
    case "granted": granted(msg); break;
    case "pending": if (isSeatId(msg.seat) && v.seat === msg.seat) v.claim = msg.seat; break;
    case "denied": {
      const seat = isSeatId(msg.seat) ? msg.seat : null;
      if (seat && v.game) delete stored.tokens?.[v.game.id];
      if (seat && v.claim === seat) v.claim = null;
      if (seat && v.grant?.seat === seat) v.grant = null;
      if (seat && v.seat === seat) { v.seat = null; link?.send({ t: "seat", seat: null }); }
      store();
      showToast(cleanLine(msg.text, 160) || "The host didn't let this device into that seat.");
      break;
    }
    case "joined": {
      if (!msg.ok) { showToast(cleanLine(msg.text, 160) || "The host couldn't add you."); break; }
      const was = v.joined;
      v.joined = cleanLine(msg.name, 20) || v.name;
      stored.joined = { ...(stored.joined || {}), [code]: v.joined };
      store();
      if (was !== v.joined) showToast(`You're on the list as ${v.joined}.`);
      break;
    }
    case "done": moveDone(msg); return;
    case "ended":
      v.status = "ended";
      stopLiveMic();
      link?.close();
      break;
    case "error":
      if (["slow_down", "slow_moves", "host_offline", "bad_move", "bad_sample", "bad_token", "bad_seat", "bad_name"].includes(msg.code)) showToast(cleanLine(msg.message, 160));
      // A move the relay refused never reaches the host: stop waiting for its answer.
      if (["bad_move", "slow_moves", "host_offline"].includes(msg.code)) { v.moves = v.moves.filter(m => m.waiting); render(); }
      return;
    default: return;
  }
  render();
}

/** The host let this device into a seat: keep its token, so a reload or a new connection brings it straight back. */
function granted(msg) {
  if (!isSeatId(msg.seat) || !isToken(msg.token) || typeof msg.game !== "string") return;
  const game = msg.game.slice(0, 40);
  v.grant = { seat: msg.seat, token: msg.token, game };
  v.seat = msg.seat; v.chose = true; v.claim = null; v.joined = null;
  if (stored.joined) delete stored.joined[code];
  stored.tokens = { ...(stored.tokens || {}), [game]: { seat: msg.seat, token: msg.token } };
  stored.seats = { ...(stored.seats || {}), [code]: { game, seat: msg.seat } };
  store();
  link?.send({ t: "seat", seat: msg.seat });
  if (v.sheet?.type === "who") v.sheet = null;
  showToast(v.game?.players.some(p => p.id === msg.seat) ? `You're in: you play ${E.nameOf(v.game, msg.seat)}.` : "You're in.");
}

/** On a new connection, a new game or the host's return: ask for this device's seat again. A known token gets straight in. */
function reclaim() {
  const g = v.game;
  if (!g || g.ended || !devices() || !link?.connected || v.hostOnline === false) return;
  const key = `${v.opened}:${g.id}`;
  if (v.claimedFor === key) return;
  v.claimedFor = key;
  if (v.grant && v.grant.game !== g.id) v.grant = null;
  if (v.grant) return;
  const saved = stored.tokens?.[g.id];
  const known = saved && isToken(saved.token) && g.players.some(p => p.id === saved.seat && E.isActive(p)) ? saved.seat : null;
  const seat = known || (v.seat && g.players.some(p => p.id === v.seat && E.isActive(p)) ? v.seat : null);
  if (!seat) return;
  v.seat = seat; v.chose = true; v.claim = seat;
  link.send({ t: "seat", seat });
  link.send({ t: "claim", seat, token: known === seat ? saved.token : null });
}

function cleanPeers(list) {
  return (Array.isArray(list) ? list : []).filter(p => p && typeof p.id === "string" && ["host", "viewer"].includes(p.role)).slice(0, 60)
    .map(p => ({ id: p.id.slice(0, 64), role: p.role, name: cleanLine(p.name, 24) || "Guest", seat: isSeatId(p.seat) ? p.seat : null }));
}

function cleanView(view) {
  const tab = TABS.has(view?.tab) ? view.tab : "play";
  const sheet = view?.sheet && ["property", "player", "stock"].includes(view.sheet.type) && typeof view.sheet.id === "string" ? { type: view.sheet.type, id: view.sheet.id.slice(0, 40) } : null;
  return { tab, sheet, listening: Boolean(view?.listening), thinking: Boolean(view?.thinking) };
}

function cleanSettings(raw) {
  return {
    roll: raw?.roll !== false, talk: raw?.talk !== false, devices: raw?.devices === true,
    seats: raw?.seats === "open" ? "open" : "ask", moves: raw?.moves === "ask" ? "ask" : "apply",
    language: L.languageId(raw?.language)
  };
}

/** The language this player speaks: their own pick on this device, or the table's (the host's Settings → Voice). */
const myLanguage = () => (L.LANGUAGES.some(l => l.id === stored.language) ? stored.language : v.settings.language);
const languageLabel = id => L.LANGUAGES.find(l => l.id === id)?.label || "English";
/** Pick a language for this device ("" follows the table); the live mic starts again in it. */
function setMyLanguage(id) {
  if (L.LANGUAGES.some(l => l.id === id)) stored.language = id; else delete stored.language;
  store();
  if (v.liveMic) { stopLiveMic(); toggleLiveMic(); }
}
function languagePicker() {
  const mine = L.LANGUAGES.some(l => l.id === stored.language) ? stored.language : "";
  return `<select name="my-language" class="lang" aria-label="The language you speak" title="The language you speak">
    <option value=""${sel("", mine)}>Like the table: ${esc(languageLabel(v.settings.language))}</option>
    ${L.LANGUAGES.map(l => `<option value="${l.id}"${sel(l.id, mine)}>${esc(l.label)}</option>`).join("")}</select>`;
}

function cleanEvent(e) {
  if (!e || typeof e !== "object") return null;
  const at = Number.isFinite(Number(e.at)) ? Number(e.at) : Date.now();
  if (e.kind === "say") {
    const text = cleanLine(e.text, 400);
    return text ? { kind: "say", at, name: cleanLine(e.name, 24) || "Someone", text, heard: Boolean(e.heard), bot: Boolean(e.bot) } : null;
  }
  if (e.kind === "clerk") {
    return {
      kind: "clerk", at, ask: cleanLine(e.ask, 1000), by: cleanLine(e.by, 24), text: cleanLine(e.text, 1500), question: cleanLine(e.question, 500),
      actions: (Array.isArray(e.actions) ? e.actions : []).slice(0, 8).map(a => cleanLine(a, 200)).filter(Boolean), ruling: cleanLine(e.ruling, 300), error: Boolean(e.error)
    };
  }
  if (e.kind === "heard") {
    const text = cleanLine(e.text, 400);
    return text ? { kind: "heard", at, text, quote: cleanLine(e.quote, 200) } : null;
  }
  return null;
}

function receiveState(msg) {
  let game = null;
  if (msg.game) {
    try { game = E.importGame(msg.game); v.badStates = 0; }
    catch (error) {
      console.warn("Live table: ignored an update that is not a valid game.", error.message);
      // Every update failing is a version mismatch, not a glitch: say so instead of freezing.
      v.badStates = (v.badStates || 0) + 1;
      if (v.badStates === 2) showToast("The host's game won't load on this page: reload it to get the latest version.", { ms: 15000 });
      return;
    }
  }
  const before = v.game;
  const hostTab = v.view?.tab;
  v.game = game;
  v.view = cleanView(msg.view);
  // Follow the host's screen: when they switch to the market or the deals, so does this panel (never away from Me).
  if (hostTab && hostTab !== v.view.tab && v.panel !== "me") v.panel = { market: "market", deals: "deals" }[v.view.tab] || "feed";
  const spoke = myLanguage();
  v.settings = cleanSettings(msg.settings);
  // The host changed the table's language: a live mic that follows it starts again in the new one.
  if (v.liveMic && myLanguage() !== spoke) { stopLiveMic(); toggleLiveMic(); }
  // A different game (or the host back in setup): seats are chosen afresh. (A state can come from the relay's
  // copy while the host is away, so it says nothing about whether the host is online.)
  if (!game || (before && before.id !== game.id)) { v.grant = null; v.claim = null; v.seat = null; v.chose = false; v.moves = []; }
  if (game) {
    if (v.grant && !game.players.some(p => p.id === v.grant.seat && E.isActive(p))) {
      showToast(`${E.nameOf(game, v.grant.seat)} is out of the game. You can keep watching.`);
      v.grant = null; delete stored.tokens?.[game.id]; store();
    }
    reclaim();
    // Added to the setup from here, but not let in when the game started (this device was away): ask for that seat.
    const listed = !v.chose && v.joined && devices() && game.players.find(p => E.isActive(p) && p.name.toLowerCase() === v.joined.toLowerCase());
    if (listed) setSeat(listed.id, { quiet: true });
    // Pick a seat chosen here back up after a reload; drop it if that player left the game.
    const saved = stored.seats?.[code];
    if (!v.chose && saved?.game === game.id) {
      v.chose = true;
      if (saved.seat && game.players.some(p => p.id === saved.seat && E.isActive(p))) setSeat(saved.seat, { quiet: true });
    }
    if (v.seat && !game.players.some(p => p.id === v.seat && E.isActive(p))) { v.seat = null; v.grant = null; v.claim = null; }
    if (!v.chose && !v.sheet && !game.ended) v.sheet = stored.onboarded?.[code] ? { type: "who", draft: {} } : { type: "welcome", step: "seat", draft: {} };
  } else {
    // Back on the list after a reconnect: the host knows devices by their connection.
    if (v.joined && devices() && link?.connected && v.rejoined !== v.opened) { v.rejoined = v.opened; link.send({ t: "join", name: v.joined }); }
    if (!v.sheet && !v.joined && !stored.onboarded?.[code]) v.sheet = { type: "welcome", step: "seat", draft: {} };
  }
  if (v.readAloud && before && game) {
    const lines = narration(before, game);
    if (lines.length) say(lines.join(" "));
  }
  render();
}

/* ------------------------------------------------------------------ moves ------------------------------------------------------------------ */

/** Send a move to the host. It answers "done": applied, refused (and why), or held for the host to approve. */
function sendMove(move, label = "") {
  if (!v.grant) {
    showToast(v.claim ? "Waiting for the host to let this device into your seat." : "Take your seat first.");
    if (!v.claim) { v.sheet = { type: "who", draft: {} }; render(); }
    return false;
  }
  if (!link?.connected || v.hostOnline === false) { showToast("Not connected to the host right now."); return false; }
  const same = JSON.stringify(move);
  if (v.moves.some(m => !m.waiting && Date.now() - m.at < 1500 && m.key === same)) return false; // a double tap
  const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  link.send({ t: "act", id, token: v.grant.token, move });
  v.moves.push({ id, key: same, label, at: Date.now(), waiting: false });
  if (v.moves.length > 8) v.moves.shift();
  setTimeout(() => {
    const m = v.moves.find(x => x.id === id);
    if (m && !m.waiting) { v.moves = v.moves.filter(x => x.id !== id); showToast("The host didn't answer: check the board, then try again."); render(); }
  }, MOVE_WAIT_MS);
  render();
  return true;
}

function moveDone(msg) {
  const id = typeof msg.id === "string" ? msg.id : "";
  const m = v.moves.find(x => x.id === id);
  const text = cleanLine(msg.text, 220);
  if (msg.ok === null) { if (m) m.waiting = true; if (text) showToast(text); render(); return; }
  v.moves = v.moves.filter(x => x.id !== id);
  // The host doesn't know this device's seat (it restarted, or let someone else in): ask for it again.
  if (msg.code === "unseated") { v.grant = null; v.claimedFor = ""; reclaim(); }
  if (msg.ok === false) showToast(text || "The host's device refused that move.");
  else if (text && m?.label !== "quiet") showToast(text);
  render();
}

/* ------------------------------------------------------------------ actions ------------------------------------------------------------------ */

/** Choose who this device plays. The host lets it in (once per game); an older host just takes the word. */
function setSeat(seat, { quiet = false } = {}) {
  v.chose = true;
  const g = v.game;
  if (g) { stored.seats = { ...(stored.seats || {}), [code]: { game: g.id, seat: seat || null } }; store(); }
  const had = v.grant || v.claim;
  if (!seat) {
    if (had && devices()) link?.send({ t: "claim", seat: null });
    if (g) { delete stored.tokens?.[g.id]; store(); }
    v.seat = null; v.grant = null; v.claim = null;
    link?.send({ t: "seat", seat: null });
    return;
  }
  v.seat = seat;
  link?.send({ t: "seat", seat });
  if (!devices()) { if (!quiet) showToast(`You play ${E.nameOf(g, seat)}.`); return; }
  if (v.grant?.seat === seat) { if (!quiet) showToast(`You play ${E.nameOf(g, seat)}.`); return; }
  v.grant = null;
  const saved = g && stored.tokens?.[g.id];
  const token = saved?.seat === seat && isToken(saved.token) ? saved.token : null;
  if (!token && g) { delete stored.tokens?.[g.id]; store(); }
  link?.send({ t: "claim", seat, token });
  v.claim = seat;
  if (!quiet && !token) showToast(`Asking the host to let you play ${E.nameOf(g, seat)}…`);
}

function sendSay(raw, { live = false } = {}) {
  const text = cleanLine(raw, 400);
  if (!text) return false;
  if (!link?.connected) { showToast("Not connected right now."); return false; }
  if (v.hostOnline === false) { showToast("The host is offline right now."); return false; }
  const clerk = v.toClerk && !live;
  link.send({ t: "say", text, ...(live ? { live: true } : {}), ...(clerk ? { clerk: true } : {}) });
  if (clerk) {
    v.pending.push({ text, at: Date.now() });
    if (v.pending.length > 3) v.pending.shift();
    setTimeout(() => { const cut = Date.now() - 90_000; const before = v.pending.length; v.pending = v.pending.filter(p => p.at > cut); if (v.pending.length !== before) render(); }, 91_000);
  }
  return true;
}

/** Read aloud in a Hindi voice when the text is in Devanagari, otherwise in English. */
function say(text) { if (text && canSpeak()) speak(text, { lang: L.voiceLocale(text, myLanguage()), interrupt: true }); }

async function pushToTalk() {
  if (v.micSession) { v.micSession.stop(); return; }
  try {
    v.micSession = listen({ mode: "device", language: myLanguage(), onState: state => { v.mic = state; renderComposer(); } });
    const text = await v.micSession.result;
    if (text) { if (sendSay(text)) render(); } else showToast("I didn't catch that.");
  } catch (error) {
    showToast(error.message);
  } finally {
    v.micSession = null; v.mic = "idle"; renderComposer();
  }
}

/** The live microphone: everything this player says becomes part of the table talk the host's clerk follows. */
function toggleLiveMic() {
  if (v.liveMic) { stopLiveMic(); renderComposer(); return; }
  if (!v.grant) { showToast("Take your seat first: the live mic is for the players at the table."); return; }
  try {
    v.liveMic = startListening({
      engine: "device",
      language: myLanguage(),
      onLine: line => { if (sendSay(line.text, { live: true })) { v.lastLine = line.text; renderComposer(); } },
      onState: (state, detail) => {
        if (state === "error") showToast(detail || "The microphone stopped.");
        if (state === "idle") v.liveMic = null;
        v.liveMicState = state;
        renderComposer();
      }
    });
  } catch (error) { showToast(error.message); }
  renderComposer();
}
function stopLiveMic() { v.liveMic?.stop(); v.liveMic = null; v.liveMicState = "idle"; }
onSpeaking(on => v.liveMic?.pause(on));

const canHear = () => Boolean(nativeSpeech() || BrowserRecognition());

/** Onboarding: say something and see what this device heard. */
async function micTest() {
  if (v.micSession) { v.micSession.stop(); return; }
  if (!canHear()) { v.micTest = { state: "error", text: "This browser can't turn speech into text. Chrome, Edge and Safari can; you can still type." }; render(); return; }
  v.micTest = { state: "listening", text: "" };
  render();
  try {
    v.micSession = listen({ mode: "device", language: myLanguage(), onState: () => {} });
    const text = await v.micSession.result;
    v.micTest = text ? { state: "done", text } : { state: "error", text: "Nothing came through. Check that the browser lets this page use the microphone." };
  } catch (error) {
    v.micTest = { state: "error", text: error.message };
  } finally {
    v.micSession = null;
    render();
  }
}

/** A short sample of this player's voice for the host's clerk, which uses it to tell voices apart. */
async function recordSample() {
  if (!v.grant) { showToast("Take your seat first: the sample goes with your name."); return; }
  if (v.sample === "recording") return;
  v.sample = "recording";
  v.liveMic?.pause(true);
  render();
  try {
    showToast("Say a sentence now…");
    const wav = await recordClip(3500);
    if (!link?.connected || !v.grant) throw new Error("Not connected to the host right now.");
    link.send({ t: "sample", token: v.grant.token, wav });
    v.sample = "sent";
  } catch (error) {
    v.sample = "idle";
    showToast(error.message);
  } finally {
    v.liveMic?.pause(false);
    render();
  }
}

const openSheet = (type, extra = {}) => { v.sheet = { type, draft: {}, ...extra }; render(); };
const sheetValue = name => document.querySelector(`#sheet [name="${name}"]`)?.value ?? v.sheet?.draft?.[name] ?? "";
function finishWelcome() {
  stored.onboarded = { ...(stored.onboarded || {}), [code]: true };
  store();
  v.sheet = null;
  if (v.game) v.chose = true;
  render();
}
function keepName(raw) {
  const name = cleanLine(raw, 24);
  if (name && name !== v.name) { v.name = name; stored.name = name; store(); link?.send({ t: "name", name }); }
}

const actions = {
  "close-sheet": () => {
    if (v.sheet?.type === "welcome") { finishWelcome(); return; }
    v.sheet = null; if (v.game) v.chose = true; render();
  },
  deed: d => openSheet("deed", { id: d.id }),
  player: d => openSheet("player", { id: d.id }),
  stock: d => openSheet("stock", { id: d.id }),
  who: () => openSheet("who"),
  seat: d => {
    keepName(document.querySelector('[name="viewer-name"]')?.value);
    setSeat(d.id || null);
    if (v.sheet?.type !== "welcome") v.sheet = null;
    render();
  },
  join: () => {
    const name = cleanLine(document.querySelector('[name="join-name"]')?.value || v.joinDraft || v.name, 20);
    if (!name) { showToast("Enter your name."); return; }
    if (!link?.connected || v.hostOnline === false) { showToast("The host is offline right now."); return; }
    keepName(name);
    v.rejoined = v.opened;
    link.send({ t: "join", name });
  },
  "welcome-step": d => { if (v.sheet?.type === "welcome") { keepName(document.querySelector('[name="viewer-name"]')?.value); v.sheet.step = d.step; render(); } },
  "welcome-done": () => finishWelcome(),
  "mic-test": () => micTest(),
  "my-language": d => { setMyLanguage(d.id); v.micTest = null; render(); },
  "voice-sample": () => recordSample(),
  panel: d => { v.panel = d.id; render(); },
  "to-clerk": d => { v.toClerk = d.on === "1"; stored.toClerk = v.toClerk; store(); renderComposer(); $("vw-text")?.focus(); },
  send: () => { const box = $("vw-text"); if (box && sendSay(box.value)) { box.value = ""; autosize(box); render(); } },
  mic: () => pushToTalk(),
  "live-mic": () => toggleLiveMic(),
  "read-aloud": () => {
    v.readAloud = !v.readAloud;
    if (v.readAloud) say("Read aloud is on."); else stopSpeaking();
    renderTop();
  },
  reconnect: () => { location.reload(); },

  // Your turn: the same controls as the host's screen, sent as moves.
  roll: () => {
    if (Date.now() < v.rollWaitUntil) return;
    if (!devices()) { legacyRoll(); return; }
    if (sendMove({ type: "roll" }, "quiet")) { v.rollWaitUntil = Date.now() + 4000; setTimeout(render, 4100); }
  },
  "toggle-real-dice": () => { v.local.realDice = v.local.realDice ? null : [0, 0]; render(); },
  "pick-die": d => { v.local.realDice ||= [0, 0]; v.local.realDice[Number(d.die)] = Number(d.n); render(); },
  "roll-real": () => {
    const [a, b] = v.local.realDice || [];
    if (a && b && sendMove({ type: "roll", d1: a, d2: b }, "quiet")) { v.local.realDice = null; render(); }
  },
  "pay-bail": () => sendMove({ type: "pay_bail" }),
  "use-jail-card": () => sendMove({ type: "use_jail_card" }),
  "buy-landing": () => sendMove({ type: "buy_landing" }),
  "auction-landing": () => sendMove({ type: "auction_landing" }),
  waive: d => sendMove({ type: d.reason === "card read" ? "card_read" : "pass" }),
  "pay-rent": d => sendMove({ type: "pay_rent", ...(d.pass ? { pass: d.pass } : {}) }),
  "pay-tax": () => sendMove({ type: "pay_tax" }),
  "collect-pot": () => sendMove({ type: "collect_pot" }),
  "draw-card": () => sendMove({ type: "draw_card" }),
  "card-mode": () => { v.local.cardMode = v.local.cardMode === "physical" ? "app" : "physical"; },
  "card-amount": d => { v.local.cardAmount = d.n; render(); },
  card: d => {
    const amount = num(document.querySelector('[name="card-amount"]')?.value ?? v.local.cardAmount);
    if (["collect", "pay", "collect_each", "pay_each"].includes(d.type) && !amount) { showToast("Enter the amount on the card first."); return; }
    const square = Number(document.querySelector('[name="card-square"]')?.value ?? v.local.cardSquare) || 0;
    const move = { type: "card", kind: d.type, ...(amount ? { amount } : {}), ...(d.house ? { perHouse: Number(d.house), perHotel: Number(d.hotel) } : {}), ...(d.type === "move_to" ? { square } : {}) };
    if (sendMove(move)) v.local.cardAmount = "";
  },
  "end-turn": () => {
    const g = v.game, t = g?.turn, p = g && E.currentPlayer(g);
    if (!g) return;
    const l = t.landing;
    // What's owed can't be skipped from a device: the host would refuse it anyway.
    const owed = l && !l.done ? { rent: "Pay the rent first. Short of cash? Mortgage, sell or borrow from the Me tab, or ask the host to waive it.", tax: "Pay the tax first. Short of cash? Mortgage, sell or borrow from the Me tab.", card: "Draw your card, or record the one you drew, first." }[l.kind] : null;
    if (owed) { showToast(owed); return; }
    const why = l && !l.done ? "Nothing is recorded yet for this square." : t.canRoll && !t.rolled ? "You haven't rolled yet." : t.canRoll && t.rolled && !p.inJail ? "You rolled doubles and may roll again." : "";
    if (why) { openSheet("confirm", { title: "End your turn?", text: why, act: "end-turn-force", confirm: "End turn" }); return; }
    sendMove({ type: "end_turn" });
  },
  "end-turn-force": () => { v.sheet = null; sendMove({ type: "end_turn", force: true }); render(); },

  // Any time: your own money, deeds, shares, auctions and deals.
  "share-budget": d => { if (v.sheet) { v.sheet.draft.budget = d.amount; render(); } },
  "sell-step": d => { if (v.sheet) { v.sheet.draft["sell-qty"] = d.amount; render(); } },
  "v-buy": d => {
    const amount = num(sheetValue("budget"));
    if (!amount) { showToast("Enter how much to spend."); return; }
    if (sendMove({ type: "buy_shares", company: d.id, amount })) { v.sheet.draft.budget = ""; render(); }
  },
  "v-sell": d => {
    const shares = num(sheetValue("sell-qty"));
    if (!shares) { showToast("Enter how many shares to sell."); return; }
    if (sendMove({ type: "sell_shares", company: d.id, shares })) { v.sheet.draft["sell-qty"] = ""; render(); }
  },
  "v-mortgage": d => sendMove({ type: d.on === "1" ? "mortgage" : "unmortgage", property: d.id }),
  "v-build": d => sendMove({ type: Number(d.delta) > 0 ? "build" : "sell_building", property: d.id }),
  "v-auction": d => {
    const mode = v.sheet?.draft?.mode === "silent" ? "silent" : "public";
    if (sendMove({ type: "start_auction", property: d.id, mode, reserve: num(sheetValue("reserve")) })) { v.sheet = null; v.panel = "deals"; render(); }
  },
  "open-sheet": d => {
    if (d.sheet === "property") openSheet("deed", { id: d.id });
    else if (["stock", "bid", "sell"].includes(d.sheet)) openSheet(d.sheet, { id: d.id });
  },
  "bid-step": d => { v.local.bids[d.id] = { ...v.local.bids[d.id], amount: d.amount }; render(); },
  bid: d => {
    // The bank's auction shows in the turn panel and under Deals: the draft follows whichever box was typed in.
    const typed = [...document.querySelectorAll(`[name="bid-amount-${CSS.escape(d.id)}"]`)].map(el => el.value).find(x => x);
    const amount = num(v.local.bids[d.id]?.amount || typed);
    if (!amount) { showToast("Enter a bid first."); return; }
    if (sendMove({ type: "bid", auction: d.id, amount })) { v.local.bids[d.id] = {}; render(); }
  },
  "sealed-bid": d => {
    const amount = num(sheetValue("sealed"));
    if (!amount) { showToast("Enter your sealed bid."); return; }
    if (sendMove({ type: "bid", auction: d.id, amount }, "quiet")) { v.sheet = null; showToast("Your sealed bid is on its way to the host."); render(); }
  },
  "close-auction": d => openSheet("confirm", { title: "Close the auction?", text: "The best bid its bidder can pay wins, and the bank keeps its fee from the price.", act: "close-auction-force", confirm: "Sold!", id: d.id }),
  "close-auction-force": d => { const id = d.id || v.sheet?.id; v.sheet = null; sendMove({ type: "close_auction", auction: id }); render(); },
  "cancel-auction": d => sendMove({ type: "cancel_auction", auction: d.id }),
  "v-sign": d => sendMove({ type: "sign", filing: d.id }),
  "v-vote": d => sendMove({ type: "vote", filing: d.id, company: d.company, choice: d.choice === "no" ? "no" : "yes" }),
  "v-withdraw": d => sendMove({ type: "withdraw", filing: d.id }),
  "v-loan": () => {
    const amount = num(sheetValue("loan-amount"));
    if (!amount) { showToast("Enter an amount."); return; }
    if (sendMove({ type: "take_loan", amount })) { v.sheet = null; render(); }
  },
  "v-repay": d => sendMove({ type: "repay_loan", loan: d.id }),
  "v-pay-due": d => sendMove({ type: "pay_due", due: d.id }),
  "v-pay": () => {
    const to = sheetValue("pay-to"), amount = num(sheetValue("pay-amount"));
    if (!to || !amount) { showToast("Choose who to pay and how much."); return; }
    if (sendMove({ type: "pay", to, amount, memo: cleanLine(sheetValue("pay-memo"), 80) })) { v.sheet = null; render(); }
  },
  "v-sheet": d => openSheet(d.sheet)
};

/** An older host takes a roll from whoever says they hold that seat. */
function legacyRoll() {
  if (!link?.connected) return;
  link.send({ t: "roll" });
  v.rollWaitUntil = Date.now() + 5000;
  setTimeout(render, 5100);
  render();
}

/* ------------------------------------------------------------------ rendering ------------------------------------------------------------------ */

function shell() {
  document.title = `Live ${code} · Boardroom Chaos`;
  document.body.className = "viewer";
  document.body.innerHTML = `
    <header class="vw-top" id="vw-top"></header>
    <div class="vw-body">
      <main class="vw-stage" id="vw-stage"></main>
      <aside class="vw-side">
        <section id="vw-turn"></section>
        <section id="vw-players"></section>
        <nav class="seg vw-tabs" id="vw-tabs" aria-label="Panels"></nav>
        <section class="vw-panel" id="vw-panel"></section>
        <form class="vw-composer" id="vw-composer" autocomplete="off">
          <div class="vw-modes" id="vw-modes"></div>
          <div class="vw-input">
            <textarea id="vw-text" name="vw-text" rows="1" maxlength="400" enterkeyhint="send" aria-label="Message"></textarea>
            <span id="vw-mic"></span>
            <button type="submit" class="btn icon primary" aria-label="Send">${icon("send")}</button>
          </div>
          <div class="vw-live" id="vw-live"></div>
        </form>
      </aside>
    </div>
    <div id="sheet"></div>
    <div id="toast" aria-live="polite"></div>`;
}

/**
 * Replace a region only when its markup changed, keeping the field being typed in focused (caret included):
 * updates arrive whenever anyone at the table moves.
 */
function paint(id, html) {
  const box = $(id);
  if (!box || box._html === html) return false;
  const active = document.activeElement;
  const name = active && box.contains(active) && active.name ? active.name : null;
  const caret = name && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  box.innerHTML = html;
  box._html = html;
  if (name) {
    const again = box.querySelector(`[name="${CSS.escape(name)}"]`);
    if (again) {
      again.focus({ preventScroll: true });
      if (caret) try { again.setSelectionRange(...caret); } catch { /* not a text field */ }
    }
  }
  return true;
}

function render() {
  if (!isRoomCode(code)) return;
  renderTop();
  renderStage();
  renderTurn();
  renderPlayers();
  renderPanel();
  renderComposer();
  renderSheetLayer();
}

function renderTop() {
  const g = v.game;
  const status = v.status === "open" && v.hostOnline === false ? "host-away" : v.status;
  const text = status === "host-away" ? "Host offline" : STATUS_TEXT[v.status] || v.status;
  const watching = v.peers.filter(p => p.role === "viewer").length;
  const me = v.seat && g ? E.nameOf(g, v.seat) : v.name || "Guest";
  $("vw-top").innerHTML = `
    <div class="brand">${icon("coins")}<div><b>${g ? esc(g.name) : "Boardroom Chaos"}</b><small>Live table ${esc(code)}${g ? ` · round ${g.round}` : ""}</small></div></div>
    <span class="vw-status ${esc(status)}" role="status"><i></i>${esc(text)}</span>
    <div class="top-actions">
      <span class="vw-count" title="${plural(watching, "viewer")}">${icon("users", "xs")} ${watching}</span>
      ${btn(`${icon(v.grant ? "check" : "users", "xs")} <span>${esc(me)}</span>`, "who", {}, `sm ghost vw-me${v.grant ? " in" : ""}`, ' aria-label="Choose your seat"')}
      ${canSpeak() ? btn(icon("speaker"), "read-aloud", {}, `icon ghost${v.readAloud ? " on" : ""}`, ` aria-pressed="${v.readAloud}" aria-label="Read events aloud" title="Read events aloud"`) : ""}
    </div>`;
}

function focusSquare() {
  const sh = v.view?.sheet;
  if (sh?.type === "property") return SQUARES.find(sq => sq.id === sh.id)?.index ?? null;
  if (sh?.type === "player" && v.game) return v.game.players.find(p => p.id === sh.id)?.position ?? null;
  return null;
}

/** Before the game: add your name to the host's setup. */
function joinForm() {
  if (!devices()) return "";
  if (v.joined) return `<p class="note good">${icon("check", "xs")} You're on the list as <b>${esc(v.joined)}</b>. When the host starts the game, this screen lets you straight into your seat.</p>`;
  return `<div class="vw-join"><p>Add yourself to the game: the host sees your name in the setup.</p>
    <div class="row"><input name="join-name" maxlength="20" autocomplete="nickname" placeholder="Your name" value="${esc(v.joinDraft ?? v.name)}" class="grow" aria-label="Your name">${btn("Join", "join", {}, "primary")}</div></div>`;
}

function renderStage() {
  const g = v.game;
  let html;
  if (!isRoomCode(code)) html = "";
  else if (v.status === "ended") html = `<div class="vw-wait">${icon("live")}<h2>The live table has ended</h2><p class="muted">Thanks for playing. Ask the host for a new link to join again.</p><a class="btn ghost" href="./">Open Boardroom Chaos</a></div>`;
  else if (v.status === "failed") html = `<div class="vw-wait">${icon("info")}<h2>Can't reach the table</h2><p class="muted">${esc(v.error)}</p>${btn("Try again", "reconnect", {}, "primary")}</div>`;
  else if (!g) html = `<div class="vw-wait"><span class="spinner"></span><h2>${v.status === "open" ? "Waiting for the host to start the game…" : "Joining the table…"}</h2>
    <p class="muted">Code ${esc(code)}. This page follows the host's screen as soon as a game is running.</p>${v.status === "open" && v.hostOnline !== false && v.sheet?.type !== "welcome" ? joinForm() : ""}</div>`;
  else html = renderBoard(g, { act: "deed", focus: focusSquare() });
  paint("vw-stage", html);
}

function hostLooking(g) {
  const sh = v.view?.sheet;
  if (!sh) return "";
  if (sh.type === "property" && DEED[sh.id]) return `at ${esc(DEED[sh.id].name)}`;
  if (sh.type === "player") { const p = g.players.find(x => x.id === sh.id); return p ? `at ${esc(p.name)}'s account` : ""; }
  if (sh.type === "stock") { const st = g.stocks[sh.id]; return st ? `at ${esc(st.ticker)} shares` : ""; }
  return "";
}

function movesLine() {
  const waiting = v.moves.filter(m => m.waiting).length, sending = v.moves.length - waiting;
  return `${sending ? '<p class="vw-sending"><span class="spinner"></span> Sending to the host…</p>' : ""}${waiting ? `<p class="note">${icon("info", "xs")} Waiting for the host to approve ${plural(waiting, "move")}.</p>` : ""}`;
}

function renderTurn() {
  const g = v.game;
  if (!g) { paint("vw-turn", ""); return; }
  const p = E.currentPlayer(g), t = g.turn;
  const labels = tokenLabels(g);
  const mine = v.seat === p.id && !g.ended;
  const playing = mine && v.grant;
  const looking = hostLooking(g);
  let body;
  if (playing) {
    // Your own turn, played from here with the same controls as the host's screen.
    const settled = !t.landing || t.landing.done;
    body = `${diceBlock(g, v.local, { remote: true, roll: v.settings.roll })}
      ${drawnCard(g)}
      ${landingCard(g, v.local, { remote: true })}
      ${t.rolled || !t.canRoll ? btn(`End turn ${icon("arrow")}`, "end-turn", {}, `wide ${settled && !t.canRoll ? "primary xl" : "ghost"}`) : ""}`;
  } else {
    const legacy = mine && !devices() && v.settings.roll && t.canRoll && !(t.landing && !t.landing.done) && v.hostOnline !== false;
    const waiting = Date.now() < v.rollWaitUntil;
    body = `<p class="vw-status-line">${esc(turnStatus(g))}</p>
      ${mine && v.claim ? `<p class="note">${icon("info", "xs")} Waiting for the host to let this device into your seat.</p>` : ""}
      ${legacy ? btn(waiting ? '<span class="spinner"></span> Rolling…' : `${icon("dice")} Roll the dice`, "roll", {}, "primary xl wide", waiting ? " disabled" : "") : ""}
      ${mine && !devices() && t.canRoll && !v.settings.roll ? '<p class="muted small">The host rolls the dice at this table.</p>' : ""}`;
  }
  // A new turn of yours: on a phone, bring the controls into view (the board sits above them).
  const turnKey = playing ? `${g.id}:${g.round}:${p.id}` : "";
  if (turnKey && turnKey !== v.turnKey) setTimeout(() => {
    navigator.vibrate?.(40);
    if (matchMedia("(max-width: 979px)").matches) $("vw-turn")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 0);
  v.turnKey = turnKey;
  paint("vw-turn", `${g.ended ? "" : breakingView(g)}<div class="card vw-turn${playing ? " mine" : ""}" style="--c:${safeColor(p.color)}">
    <div class="vw-turn-head">
      ${g.ended ? icon("trophy") : `<i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i>`}
      <div class="grow"><b>${g.ended ? `${esc(E.nameOf(g, g.ended.winnerId))} wins` : mine ? "Your turn" : `${E.isBot(p) ? `${icon("bot", "xs")} ` : ""}${esc(p.name)}'s turn`}</b><small>Round ${g.round}${E.isBot(p) && !g.ended ? " · played by the app's AI" : ""}</small></div>
      ${t.dice && !playing ? `<div class="vw-dice">${die(t.dice[0], "sm")}${die(t.dice[1], "sm")}</div>` : ""}
    </div>
    ${body}
    ${g.ended ? "" : E.openAuctions(g).filter(a => a.sellerId === E.BANK).map(a => auctionCard(g, a, v.local, v.grant?.seat ? { me: v.grant.seat } : { watch: true })).join("")}
    ${movesLine()}
    <div class="vw-chips">
      ${looking ? `<span class="chip">${icon("info", "xs")} Host is looking ${looking}</span>` : ""}
      ${v.view?.thinking ? '<span class="chip"><span class="spinner"></span> The clerk is thinking</span>' : ""}
      ${v.view?.listening ? `<span class="chip listening">${icon("wave", "xs")} The table is listening</span>` : ""}
    </div>
  </div>`);
}

function renderPlayers() {
  const g = v.game;
  if (!g) { paint("vw-players", ""); return; }
  const labels = tokenLabels(g);
  const rows = E.standingsOf(g);
  paint("vw-players", `<div class="vw-players">${rows.map(r => {
    const p = g.players.find(x => x.id === r.id);
    const current = !g.ended && g.turn.playerId === p.id;
    return `<button type="button" class="vw-player${current ? " current" : ""}${p.out ? " out" : ""}" data-act="player" data-id="${esc(p.id)}" style="--c:${safeColor(p.color)}">
      <i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i>
      <span class="grow"><b>${E.isBot(p) ? `${icon("bot", "xs")} ` : ""}${esc(p.name)}${v.seat === p.id ? ' <small class="you">you</small>' : ""}${p.inJail ? ` ${icon("jail", "xs")}` : ""}</b><small>${p.out ? (p.out === "merged" ? "merged" : "bankrupt") : `${esc(SQUARES[p.position].name)}`}</small></span>
      <span class="vw-money"><b>${p.out ? "—" : usd(p.cash)}</b><small>worth ${usd(r.total)}</small></span>
    </button>`;
  }).join("")}</div>`);
}

function feedItems() {
  const g = v.game;
  const ledger = (g?.ledger || []).filter(e => e.type !== "undo").slice(-40).map(e => ({ kind: "ledger", at: Date.parse(e.at) || 0, type: e.type, text: e.text }));
  return [...ledger, ...v.feed].sort((a, b) => a.at - b.at).slice(-90);
}

function feedItem(e) {
  switch (e.kind) {
    case "ledger": return `<li class="f-ledger t-${esc(e.type)}">${esc(e.text)}</li>`;
    case "say": return `<li class="f-say${e.bot ? " f-bot" : ""}">${e.bot ? icon("bot", "xs") : e.heard ? icon("wave", "xs") : icon("live", "xs")}<b>${esc(e.name)}</b> ${esc(e.bot ? `“${e.text}”` : e.text)}</li>`;
    case "heard": return `<li class="f-heard">${icon("wave", "xs")} <span>Heard: ${esc(e.text)}</span><small class="muted"> · waiting for the host</small></li>`;
    case "notice": return `<li class="f-notice">${icon("info", "xs")} ${esc(e.text)}</li>`;
    case "clerk": return `<li class="f-clerk">
      ${e.ask ? `<div class="f-ask"><b>${esc(e.by || "Someone")}</b> asked the clerk: ${esc(e.ask)}</div>` : ""}
      <div class="f-reply${e.error ? " err" : ""}">${icon("spark", "xs")} ${esc(e.text || (e.actions.length ? "Here's the plan:" : ""))}${e.question ? ` <span class="q">${esc(e.question)}</span>` : ""}
        ${e.actions.length ? `<ul>${e.actions.map(a => `<li>${esc(a)}</li>`).join("")}</ul><small class="muted">The host applies it.</small>` : ""}
        ${e.ruling ? `<p class="f-ruling">${icon("gavel", "xs")} ${esc(e.ruling)}</p>` : ""}</div></li>`;
    default: return "";
  }
}

const tickColor = (g, id) => safeColor(g.players.find(p => p.id === id)?.color);
const shareOf = (st, n) => pct(Math.round(n / Math.max(1, st.outstanding) * 1000) / 10);

function marketPanel(g) {
  const q = E.bankQuote(g);
  const seat = v.grant?.seat;
  const stocks = Object.entries(g.stocks).filter(([, st]) => st.status === "listed");
  return `<div class="vw-stocks">${stocks.map(([id, st]) => {
    const owner = g.players.find(p => p.id === id);
    const held = seat && seat !== id ? st.holdings[seat] || 0 : 0;
    return `<button type="button" class="vw-stock" data-act="stock" data-id="${esc(id)}"><span class="tick" style="--c:${tickColor(g, id)}">${esc(st.ticker)}</span><span class="grow muted small">${esc(owner?.name || "")}${held ? ` · you hold ${held}` : ""}</span>${sparkline(st.history, { w: 60, h: 20 })}<b>${usd2(st.price)}</b>${changeChip(st.change)}</button>`;
  }).join("") || '<p class="muted">No listed companies.</p>'}</div>
  <p class="muted small">${seat ? "Tap a stock to buy or sell at market." : "Tap a stock to see why it trades where it does."}</p>
  <div class="stats vw-bank"><div><small>Loan rate</small><b>${q.rate}%</b></div><div><small>Bank</small><b>${usd(g.bank.cash)}</b></div>${g.settings.freeParking ? `<div><small>Free Parking</small><b>${usd(g.pot)}</b></div>` : ""}<div><small>Houses / hotels</small><b>${g.supply.houses} / ${g.supply.hotels}</b></div></div>
  ${g.news[0] ? `<h3 class="sec">Boardroom Bulletin · round ${g.news[0].round}</h3>${g.news[0].items.map(i => `<p class="small">${esc(i.text)}</p>`).join("")}` : ""}`;
}

/** What this player can do on a filing from here: sign, vote their shares, withdraw. */
function filingMoves(g, f, seat) {
  if (!seat) return "";
  const open = f.status === "awaiting_signatures";
  const out = [];
  if (open && f.parties.includes(seat) && !f.signatures[seat]) out.push(btn("Sign", "v-sign", { id: f.id }, "sm primary"));
  for (const [company, box] of Object.entries(f.votes || {})) {
    if (open && (box.snapshot?.[seat] || 0) > 0 && !box.ballots?.[seat]) {
      out.push(`<span class="muted small">Vote your ${esc(g.stocks[company]?.ticker || "")} shares:</span>${btn("Yes", "v-vote", { id: f.id, company, choice: "yes" }, "sm")}${btn("No", "v-vote", { id: f.id, company, choice: "no" }, "sm ghost")}`);
    }
  }
  if (E.isOpenFiling(f) && f.parties.includes(seat)) out.push(btn("Withdraw", "v-withdraw", { id: f.id }, "sm ghost danger"));
  return out.length ? `<div class="row">${out.join("")}</div>` : "";
}

function dealsPanel(g) {
  const seat = v.grant?.seat || null;
  const auctions = E.openAuctions(g).map(a => auctionCard(g, a, v.local, seat ? { me: seat } : { watch: true })).join("");
  const filings = g.filings.filter(f => E.isOpenFiling(f) || f.status === "active").map(f => `<article class="vw-deal">
    <header><b>${esc(f.title)}</b>${statusChip(f.status)}</header>
    <p class="muted small">${esc(f.kind)} · ${f.parties.map(id => esc(E.nameOf(g, id))).join(", ")}</p>
    ${Object.entries(f.gives || {}).filter(([, list]) => list.length).map(([id, list]) => `<p class="small"><b>${esc(E.nameOf(g, id))}</b> gives ${list.map(a => assetText(g, a)).join(", ")}</p>`).join("")}
    ${f.terms ? `<p class="small">${esc(f.terms)}</p>` : ""}
    ${f.regulator?.condition?.text ? `<p class="small">${icon("gavel", "xs")} <b>Condition:</b> ${esc(f.regulator.condition.text)}</p>` : ""}
    ${filingMoves(g, f, seat)}
  </article>`).join("");
  if (!auctions && !filings) return `<p class="muted center">No open deals or auctions right now.${seat ? " To sell a deed to the highest bidder, open it from Me." : ""}</p>`;
  return `${auctions ? `<h3 class="sec">${icon("gavel", "xs")} Auctions</h3>${auctions}` : ""}${filings ? `<h3 class="sec">Deals</h3>${filings}` : ""}
    ${seat ? '<p class="muted small">To propose a trade or a contract, ask the clerk: the host files it.</p>' : ""}`;
}

/** The player's own account: cash, bills, loans, deeds and shares, and the moves to make with them. */
function mePanel(g) {
  const seat = v.grant?.seat;
  if (!devices()) return `<div class="vw-empty">${icon("user")}<p>This table's host runs an older version of Boardroom Chaos: moves are made on the host's device. Ask the clerk below, or the host.</p></div>`;
  if (!seat) {
    return `<div class="vw-empty">${icon("user")}<p>${v.claim ? "Waiting for the host to let this device into your seat." : "Take your seat to play from here: your turn, your money, your deeds and shares."}</p>${v.claim ? "" : btn("Take my seat", "who", {}, "primary")}</div>`;
  }
  const p = g.players.find(x => x.id === seat);
  const b = E.netWorthBreakdown(g, seat);
  const deeds = Object.keys(DEED).map(k => E.prop(g, k)).filter(d => d.owners.some(o => o.id === seat));
  const held = Object.entries(g.stocks).filter(([id, st]) => id !== seat && st.status === "listed" && (st.holdings[seat] || 0) > 0);
  const own = g.stocks[seat];
  const loans = E.openLoans(g, seat);
  const dues = (g.dues || []).filter(d => d.playerId === seat && d.status === "due");
  const busy = g.ended;
  return `
    <div class="pcard" style="--c:${safeColor(p.color)}"><div><small>Cash</small><b>${usd(p.cash)}</b></div><div><small>Net worth</small><b>${usd(b.total)}</b></div>
      <div class="muted small">deeds ${usd(b.property)} · shares ${usd(b.stocks)}${b.debts ? ` · debts −${usd(b.debts)}` : ""}${p.jailCards ? ` · ${plural(p.jailCards, "Get Out of Jail Free card")}` : ""}</div></div>
    ${busy ? "" : `<div class="grid2">${btn(`${icon("bank", "xs")} Borrow`, "v-sheet", { sheet: "loan" })}${btn(`${icon("coins", "xs")} Pay someone`, "v-sheet", { sheet: "pay" })}</div>`}
    ${dues.length ? `<h3 class="sec">Bills</h3>${dues.map(d => `<div class="kv"><span>${esc(d.label)}</span><b>${usd(d.amount)}</b>${btn("Pay", "v-pay-due", { id: d.id }, "sm primary")}</div>`).join("")}` : ""}
    ${loans.length ? `<h3 class="sec">Bank loans</h3>${loans.map(l => `<div class="kv"><span>${usd(l.principal)} at ${l.rate}% · due round ${l.dueRound}${l.status === "delinquent" ? ' <span class="chip st-rejected">late</span>' : ""}</span><b>${usd(l.balance)}</b>${btn("Repay", "v-repay", { id: l.id }, "sm")}</div>`).join("")}` : ""}
    <h3 class="sec">Your deeds (${deeds.length})</h3>
    ${deeds.map(d => {
      const mine = d.owners.find(o => o.id === seat);
      return `<button type="button" class="deed-row" data-act="deed" data-id="${esc(d.id)}" style="--g:${groupColor(d.group)}"><span class="band"></span><span class="grow"><b>${esc(d.name)}</b><small>${mine.pct < 100 ? `${pct(mine.pct)} · ` : ""}${d.mortgaged ? "mortgaged" : `mortgage value ${usd(d.mortgage)}`}${E.auctionFor(g, d.id) ? " · on auction" : ""}</small></span>${buildingsBadge(d.buildings)}</button>`;
    }).join("") || '<p class="muted small">No deeds yet: buy the squares you land on.</p>'}
    <h3 class="sec">Shares</h3>
    ${own?.status === "listed" ? `<button type="button" class="vw-stock" data-act="stock" data-id="${esc(seat)}"><span class="tick" style="--c:${safeColor(p.color)}">${esc(own.ticker)}</span><span class="grow small">Your company · you hold ${shareOf(own, own.holdings[seat] || 0)}</span><b>${usd2(own.price)}</b>${changeChip(own.change)}</button>` : ""}
    ${held.map(([id, st]) => `<button type="button" class="vw-stock" data-act="stock" data-id="${esc(id)}"><span class="tick" style="--c:${tickColor(g, id)}">${esc(st.ticker)}</span><span class="grow small">${st.holdings[seat]} shares · ${shareOf(st, st.holdings[seat])} · ${usd(st.holdings[seat] * st.price)}</span><b>${usd2(st.price)}</b>${changeChip(st.change)}</button>`).join("") || '<p class="muted small">Buy into other companies from the Market tab.</p>'}
    <h3 class="sec">Your voice</h3>
    <p class="muted small">A short sample helps the host's clerk tell who is speaking.</p>
    ${btn(v.sample === "recording" ? '<span class="spinner"></span> Listening…' : v.sample === "sent" ? `${icon("check", "xs")} Sample sent: record again` : `${icon("mic", "xs")} Record a voice sample`, "voice-sample", {}, "wide", v.sample === "recording" ? " disabled" : "")}`;
}

function renderPanel() {
  const g = v.game;
  const open = g ? g.filings.filter(E.isOpenFiling).length + E.openAuctions(g).length : 0;
  if (v.panel === "me" && !v.seat) v.panel = "feed";
  const tabs = [["feed", "Feed"], ...(v.seat ? [["me", "Me"]] : []), ["market", "Market"], ["deals", `Deals${g ? ` (${open})` : ""}`]];
  paint("vw-tabs", g ? tabs.map(([id, label]) => `<button type="button" class="${v.panel === id ? "on" : ""}" data-act="panel" data-id="${id}">${label}</button>`).join("") : "");
  const box = $("vw-panel");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  if (!g) { paint("vw-panel", v.feed.length ? `<ol class="vw-feed">${v.feed.map(feedItem).join("")}</ol>` : ""); return; }
  const panel = v.panel;
  const changed = paint("vw-panel", panel === "market" ? marketPanel(g) : panel === "deals" ? dealsPanel(g) : panel === "me" ? mePanel(g)
    : `<ol class="vw-feed">${feedItems().map(feedItem).join("")}${v.pending.map(p => `<li class="f-pending"><span class="spinner"></span> Asking the clerk: ${esc(p.text)}</li>`).join("")}</ol>`);
  if (box.dataset.panel !== panel) { box.dataset.panel = panel; box.scrollTop = panel === "feed" ? box.scrollHeight : 0; }
  else if (panel === "feed" && changed && atBottom) box.scrollTop = box.scrollHeight;
}

function renderComposer() {
  const box = $("vw-text");
  if (!box) return;
  const connected = v.status === "open" && v.hostOnline !== false && v.status !== "ended";
  box.disabled = !connected;
  box.placeholder = !connected ? "Not connected" : v.toClerk ? "Ask the clerk…" : "Message the table";
  $("vw-modes").innerHTML = `<button type="button" class="chip-btn${v.toClerk ? "" : " on"}" data-act="to-clerk" data-on="0">${icon("live", "xs")} Table chat</button><button type="button" class="chip-btn${v.toClerk ? " on" : ""}" data-act="to-clerk" data-on="1">${icon("spark", "xs")} Ask the clerk</button>`;
  const mic = v.mic;
  $("vw-mic").innerHTML = canHear() ? `<button type="button" class="btn icon mic ${esc(mic)}" data-act="mic" aria-label="Speak"${connected ? "" : " disabled"}>${icon("mic")}${mic === "listening" ? "<small>Stop</small>" : ""}</button>` : "";
  const listening = v.view?.listening;
  // Painted only when it changes, so an open language menu is not closed by the next update.
  paint("vw-live", canHear() ? `<button type="button" class="chip-btn live-mic${v.liveMic ? " on" : ""}" data-act="live-mic" data-listen="${v.liveMic ? esc(v.liveMicState) : "idle"}"${connected || v.liveMic ? "" : " disabled"}>${icon("wave", "xs")} ${v.liveMic ? "Live mic on" : "Live mic"}</button>
    <span class="muted small">${v.liveMic ? (listening ? "The clerk hears you like everyone at the table. Say “clerk, …” to ask." : "The table isn't listening right now.") : listening ? "Turn on to join the table talk the clerk follows." : ""}</span>${languagePicker()}` : "");
}

/* ------------------------------------------------------------------ sheets ------------------------------------------------------------------ */

function deedSheet(g, id) {
  const d = E.prop(g, id);
  const seat = v.grant?.seat;
  const mine = seat && d.owners.some(o => o.id === seat);
  // Mortgages and buildings charge or pay every owner, so on a shared deed they go through the host.
  const alone = mine && E.soleOwner(d, seat);
  const auction = E.auctionFor(g, d.id);
  const moves = mine && !g.ended ? `
    <h3 class="sec">Your deed</h3>
    <div class="grid2">
      ${alone ? btn(d.mortgaged ? `Lift the mortgage (${usd(Math.round(d.mortgage * 1.1))})` : `Mortgage for ${usd(d.mortgage)}`, "v-mortgage", { id: d.id, on: d.mortgaged ? "0" : "1" }) : ""}
      ${alone && d.kind === "street" && !d.mortgaged && d.buildings < 5 && E.ownsWholeGroup(g, d.id) ? btn(`${icon("plus", "xs")} ${d.buildings === 4 ? "Build a hotel" : "Build a house"} (${usd(d.buildCost)})`, "v-build", { id: d.id, delta: 1 }) : ""}
      ${alone && d.kind === "street" && d.buildings ? btn(`${icon("minus", "xs")} Sell a building`, "v-build", { id: d.id, delta: -1 }) : ""}
      ${auction ? "" : btn(`${icon("gavel", "xs")} Sell ${alone ? "at auction" : "your share at auction"}`, "open-sheet", { sheet: "sell", id: d.id })}
    </div>
    ${!alone ? `<p class="muted small">You share this deed. Mortgaging and building change every owner's money, so ask the host for those.</p>`
      : d.kind === "street" && !E.ownsWholeGroup(g, d.id) ? `<p class="muted small">Own the whole ${esc(d.group)} group to build on it.</p>` : ""}` : "";
  return sheetFrame(esc(d.name), `
    <div class="deed" style="--g:${groupColor(d.group)}"><div class="deed-band"><small>${esc(d.kind === "street" ? `${d.group} group` : d.group)}</small><b>${esc(d.name)}</b></div>${rentTable(d)}</div>
    <p>${ownersLine(g, d)} ${d.mortgaged ? '<span class="chip st-stalled">mortgaged</span>' : ""} ${buildingsBadge(d.buildings)}</p>
    ${moves}
    ${auction ? auctionCard(g, auction, v.local, seat ? { me: seat } : { watch: true }) : ""}
    ${mine ? "" : `<p class="muted small">Price ${usd(d.price)}.${seat ? " Buy it by landing on it, or ask the clerk to file a trade with its owner." : " Buying, building and trading happen on the players' own screens."}</p>`}`);
}

function stockSheet(g, id) {
  const st = g.stocks[id];
  const owner = g.players.find(p => p.id === id);
  if (!st || !owner) return "";
  if (st.status !== "listed") return sheetFrame(esc(st.ticker), `<p>${esc(st.ticker)} is no longer listed.</p>`);
  const seat = v.grant?.seat;
  const dr = v.sheet.draft;
  const held = seat ? st.holdings[seat] || 0 : 0;
  const holders = Object.entries(st.holdings).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const view = E.marketView(g, id);
  // A company buys back its own shares only from the exchange; anyone else buys from the exchange first, then new shares.
  const canBuy = seat && !g.ended && (seat !== id || (st.holdings[E.BANK] || 0) > 0);
  const buy = canBuy ? `
    <h3 class="sec">${seat === id ? "Buy back from the exchange" : "Buy at market"}</h3>
    ${field("Spend up to", `<input name="budget" inputmode="numeric" value="${esc(dr.budget ?? "")}" placeholder="$150">`)}
    <div class="chips">${[50, 100, 150, 250, 500].map(n => `<button type="button" class="chip-btn${num(dr.budget) === n ? " on" : ""}" data-act="share-budget" data-amount="${n}">${usd(n)}</button>`).join("")}</div>
    <p class="muted" id="share-preview">${sharePreview(g, id, dr.budget, seat)}</p>
    ${btn("Buy at market", "v-buy", { id }, "primary wide")}` : "";
  const sell = seat && seat !== id && held > 0 && !g.ended ? `
    <h3 class="sec">Sell at market</h3>
    ${field(`Shares (you hold ${held})`, `<input name="sell-qty" inputmode="numeric" value="${esc(dr["sell-qty"] ?? "")}" placeholder="${held}">`)}
    <div class="chips">${[...new Set([held, Math.ceil(held / 2), 10, 5].filter(n => n > 0 && n <= held))].map(n => `<button type="button" class="chip-btn${num(dr["sell-qty"]) === n ? " on" : ""}" data-act="sell-step" data-amount="${n}">${n === held ? `All ${n}` : n}</button>`).join("")}</div>
    <p class="muted" id="sell-preview">${sellPreview(g, id, seat, dr["sell-qty"])}</p>
    ${btn("Sell to the exchange", "v-sell", { id }, "wide")}` : "";
  return sheetFrame(`<span class="tick" style="--c:${safeColor(owner.color)}">${esc(st.ticker)}</span> <span class="muted">${esc(owner.name)}</span>`, `
    <div class="stock-hero"><b>${usd2(st.price)}</b>${changeChip(st.change)}<span class="muted">fair ${usd2(view?.fair ?? st.price)} · book ${usd2(E.bookValue(g, id))}/sh</span></div>
    <div class="bigspark">${sparkline(st.history, { w: 320, h: 70 })}</div>
    ${buy}${sell}
    ${whyPrice(g, id)}
    <h3 class="sec">Who owns ${esc(st.ticker)}</h3>
    ${holders.map(([h, n]) => `<div class="kv"><span>${h === E.BANK ? `${icon("bank", "xs")} The exchange <small class="muted">for sale</small>` : esc(E.nameOf(g, h))}${h === seat ? ' <small class="you">you</small>' : ""}</span><span class="muted">${n} sh · ${shareOf(st, n)}</span></div>`).join("")}
    <p class="muted small">Ownership is a share count: shares held ÷ the ${st.outstanding} outstanding. A price move never changes it; new shares dilute every holder; shares on the exchange don't vote.</p>`, { tall: true });
}

function sellSheet(g, id) {
  const d = E.prop(g, id), dr = v.sheet.draft;
  const mode = dr.mode === "silent" ? "silent" : "public";
  const card = (key, title, text) => `<label class="radio-card${mode === key ? " on" : ""}"><input type="radio" name="auction-mode" value="${key}"${chk(mode === key)}><b>${title}</b><span>${text}</span></label>`;
  return sheetFrame("Sell at auction", `
    <p>Everyone else may bid on <b>${esc(d.name)}</b>. The winner pays you, and the bank keeps its fee from the price.</p>
    <div class="radio-cards">
      ${card("public", "Public auction", "Open bidding: each bid must beat the last. The bank keeps 5%.")}
      ${card("silent", "Silent auction", "One sealed bid each, read out at the close. The bank keeps 20%.")}
    </div>
    ${field("Reserve", `<input name="reserve" inputmode="numeric" placeholder="$0" value="${esc(dr.reserve ?? "")}">`, `The lowest price you'll accept. List price ${usd(d.price)}.`)}
    ${btn(`${icon("gavel")} Open the ${mode} auction`, "v-auction", { id: d.id }, "primary xl wide")}
    <p class="muted small">While it runs, ${esc(d.name)} can't be traded, mortgaged or built on. You can call it off until the first bid.</p>`);
}

function bidSheet(g, id) {
  const a = E.openAuctions(g).find(x => x.id === id);
  if (!a) return sheetFrame("Sealed bid", "<p>That auction has closed.</p>");
  const seat = v.grant?.seat;
  const me = seat && g.players.find(p => p.id === seat);
  const had = a.bids.some(b => b.playerId === seat);
  return sheetFrame("Sealed bid", `
    <p class="note">${icon("lock", "xs")} Only you see this. Your bid goes straight to the host's device and stays sealed until ${esc(E.nameOf(g, a.sellerId))} closes the auction.</p>
    ${field(`${had ? "New sealed bid" : "Sealed bid"} for ${esc(DEED[a.propertyId].name)}`, `<input name="sealed" type="password" inputmode="numeric" autocomplete="off" placeholder="$" value="${esc(v.sheet.draft.sealed ?? "")}">`, `${a.reserve ? `Reserve ${usd(a.reserve)}. ` : ""}At most your cash, ${usd(me?.cash || 0)}.${had ? " This replaces your earlier bid." : ""}`)}
    ${btn(`${icon("lock")} Seal the bid`, "sealed-bid", { id: a.id }, "primary xl wide")}`);
}

function loanSheet(g) {
  const q = E.bankQuote(g);
  return sheetFrame("Borrow from the bank", `
    <p>The bank lends at <b>${q.rate}%</b> for ${plural(q.term, "round")}${q.max >= q.min ? `, ${usd(q.min)} to ${usd(q.max)} today` : ""}.</p>
    ${q.max >= q.min ? `${field("Amount", `<input name="loan-amount" inputmode="numeric" placeholder="${usd(q.min)}" value="${esc(v.sheet.draft["loan-amount"] ?? "")}">`)}
    ${btn(`${icon("bank")} Borrow`, "v-loan", {}, "primary xl wide")}` : '<p class="note warn">The bank has nothing to lend right now.</p>'}
    <p class="muted small">Interest is added up front; repay any time from Me. A loan that runs late hurts your share price.</p>`);
}

function paySheet(g) {
  const seat = v.grant?.seat, dr = v.sheet.draft;
  const others = E.activePlayers(g).filter(p => p.id !== seat);
  const to = dr["pay-to"] ?? others[0]?.id ?? E.BANK;
  return sheetFrame("Pay someone", `
    ${field("To", `<select name="pay-to">${others.map(p => `<option value="${esc(p.id)}"${sel(p.id, to)}>${esc(p.name)}</option>`).join("")}<option value="${E.BANK}"${sel(E.BANK, to)}>The bank</option>${g.settings.freeParking ? `<option value="${E.POT}"${sel(E.POT, to)}>Free Parking</option>` : ""}</select>`)}
    ${field("Amount", `<input name="pay-amount" inputmode="numeric" placeholder="$" value="${esc(dr["pay-amount"] ?? "")}">`)}
    ${field("For", `<input name="pay-memo" maxlength="80" placeholder="What it's for (optional)" value="${esc(dr["pay-memo"] ?? "")}">`)}
    ${btn(`${icon("coins")} Pay`, "v-pay", {}, "primary xl wide")}
    <p class="muted small">For house rules and side bets. Rent, tax and fees are paid from your turn; trades go through a filing.</p>`);
}

function confirmSheet(sh) {
  return sheetFrame(esc(sh.title), `<p>${esc(sh.text)}</p><div class="row">${btn(esc(sh.confirm), sh.act, { id: sh.id || "" }, "primary grow")}${btn("Cancel", "close-sheet", {}, "ghost")}</div>`);
}

function playerSheet(g, id) {
  const p = g.players.find(x => x.id === id);
  if (!p) return "";
  const b = E.netWorthBreakdown(g, p.id);
  const deeds = Object.keys(DEED).map(k => E.prop(g, k)).filter(d => d.owners.some(o => o.id === p.id));
  return sheetFrame(esc(p.name), `
    <div class="pcard" style="--c:${safeColor(p.color)}"><div><small>Cash</small><b>${usd(p.cash)}</b></div><div><small>Net worth</small><b>${usd(b.total)}</b></div>
      <div class="muted small">deeds ${usd(b.property)} · shares ${usd(b.stocks)}${b.debts ? ` · debts −${usd(b.debts)}` : ""} · on ${esc(SQUARES[p.position].name)}${p.inJail ? " (in Jail)" : ""}</div></div>
    <h3 class="sec">Deeds (${deeds.length})</h3>
    ${deeds.map(d => `<button type="button" class="deed-row" data-act="deed" data-id="${esc(d.id)}" style="--g:${groupColor(d.group)}"><span class="band"></span><span class="grow"><b>${esc(d.name)}</b><small>${d.mortgaged ? "mortgaged" : ""}</small></span>${buildingsBadge(d.buildings)}</button>`).join("") || '<p class="muted">No property yet.</p>'}
    ${E.isBot(p) ? `<p class="muted small">${icon("bot", "xs")} The app's AI plays ${esc(p.name)} (${esc(E.BOT_LEVELS[p.bot.level].label.toLowerCase())}).</p>` : v.seat !== p.id && !p.out && !g.ended ? btn(`This is me: play as ${esc(p.name)}`, "seat", { id: p.id }, "wide") : ""}`);
}

function seatPicker(g) {
  const labels = g ? tokenLabels(g) : {};
  const players = g ? g.players.filter(p => !p.out) : [];
  const status = v.grant ? `<p class="note good">${icon("check", "xs")} You play <b>${esc(E.nameOf(g, v.grant.seat))}</b> from this device.</p>`
    : v.claim ? `<p class="note"><span class="spinner"></span> Asked to play <b>${esc(E.nameOf(g, v.claim))}</b>: the host taps <b>Let in</b> on their screen.</p>` : "";
  return `
    ${field("Your name", `<input name="viewer-name" maxlength="24" value="${esc(v.sheet?.draft?.["viewer-name"] ?? v.name)}" placeholder="Guest" autocomplete="nickname">`)}
    <div class="vw-seats">${players.map(p => {
      const taken = v.peers.find(x => x.role === "viewer" && x.seat === p.id && x.id !== v.me);
      const bot = E.isBot(p);
      return `<button type="button" class="vw-seat${v.seat === p.id ? " on" : ""}${bot ? " bot" : ""}" data-act="seat" data-id="${esc(p.id)}" style="--c:${safeColor(p.color)}"${bot ? " disabled" : ""}><i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i><span>${esc(p.name)}${bot ? `<small class="muted">${icon("bot", "xs")} played by the app's AI</small>` : taken ? `<small class="muted">${esc(taken.name)} is here</small>` : ""}</span></button>`;
    }).join("")}</div>
    ${devices() ? status : ""}
    ${btn("Just watching", "seat", { id: "" }, `wide${v.chose && !v.seat ? " on" : ""}`)}`;
}

function whoSheet(g) {
  const intro = devices() ? "Pick your seat: once the host lets this device in, you make your own moves from here, and the clerk knows who is asking."
    : "Pick your seat: you can then roll on your turn, and the clerk knows who is asking.";
  return sheetFrame("Who are you?", `<p>${intro}</p>${seatPicker(g)}`);
}

/** First visit: who you are, a microphone check and a voice sample, then what you can do from here. */
function welcomeSheet(g) {
  const step = v.sheet.step;
  const steps = [["seat", "You"], ["voice", "Voice"], ["tour", "Play"]];
  const nav = `<ol class="steps">${steps.map(([id, label], i) => `<li class="${id === step ? "on" : ""}"><b>${i + 1}</b> ${label}</li>`).join("")}</ol>`;
  let body;
  if (step === "seat") {
    body = g ? `<p>Welcome to <b>${esc(g.name)}</b>. Which player are you?</p>${seatPicker(g)}
        ${btn(`Next ${icon("arrow")}`, "welcome-step", { step: "voice" }, "primary wide", v.chose ? "" : " disabled")}`
      : `<p>Welcome! The host hasn't started the game yet.${devices() ? " Add your name and your seat is ready when it starts." : ""}</p>
        ${devices() ? (v.joined ? `<p class="note good">${icon("check", "xs")} You're on the list as <b>${esc(v.joined)}</b>.</p>`
          : `<div class="row"><input name="join-name" maxlength="20" autocomplete="nickname" placeholder="Your name" value="${esc(v.joinDraft ?? v.name)}" class="grow" aria-label="Your name">${btn("Join", "join", {}, "primary")}</div>`) : ""}
        ${btn(`Next ${icon("arrow")}`, "welcome-step", { step: "voice" }, "primary wide")}`;
  } else if (step === "voice") {
    const test = v.micTest;
    const mine = L.LANGUAGES.some(l => l.id === stored.language) ? stored.language : "";
    const choices = [["", `Like the table (${languageLabel(v.settings.language)})`], ...L.LANGUAGES.map(l => [l.id, l.label])];
    body = `<p>Talk to the table from here: chat, ask the clerk, or turn on the live mic so the host's clerk follows what you say.</p>
      <p class="muted small">You speak:</p>
      <div class="chips">${choices.map(([id, label]) => `<button type="button" class="chip-btn${id === mine ? " on" : ""}" data-act="my-language" data-id="${id}">${esc(label)}</button>`).join("")}</div>
      <p class="muted small">Hindi and Hinglish listen in Hindi (India), which also catches the English in a sentence. The clerk understands all three.</p>
      ${canHear() ? `${btn(test?.state === "listening" ? '<span class="spinner"></span> Listening: say something…' : `${icon("mic")} Test my microphone`, "mic-test", {}, "wide")}
        ${test?.state === "done" ? `<p class="note good">${icon("check", "xs")} Heard: “${esc(test.text)}”</p>` : test?.state === "error" ? `<p class="note warn">${esc(test.text)}</p>` : ""}`
        : '<p class="note warn">This browser can\'t turn speech into text. Chrome, Edge and Safari can; you can still type everything.</p>'}
      ${v.grant ? `<p class="muted small">Then record a short sample so the clerk can tell your voice from the others.</p>
        ${btn(v.sample === "recording" ? '<span class="spinner"></span> Recording: say a sentence…' : v.sample === "sent" ? `${icon("check", "xs")} Sample sent` : `${icon("wave")} Record my voice sample`, "voice-sample", {}, "wide", v.sample === "recording" ? " disabled" : "")}`
        : devices() ? '<p class="muted small">Once you have your seat, you can also record a voice sample from Me.</p>' : ""}
      <div class="row">${btn("Back", "welcome-step", { step: "seat" }, "ghost")}${btn(`Next ${icon("arrow")}`, "welcome-step", { step: "tour" }, "primary grow")}</div>`;
  } else {
    body = devices() ? `<ul class="tour">
        <li>${icon("dice")}<span><b>Your turn</b> shows up at the top: roll (or enter your real dice), then buy, pay rent or tax, draw a card, and end the turn.</span></li>
        <li>${icon("user")}<span><b>Me</b> is your account: cash, bills, loans, and deeds to mortgage, build on or auction.</span></li>
        <li>${icon("market")}<span><b>Market</b>: buy and sell shares at market any time. Every trade moves the price.</span></li>
        <li>${icon("gavel")}<span><b>Deals</b>: bid at auctions (sealed bids stay private), sign deals and vote your shares.</span></li>
        <li>${icon("spark")}<span><b>Ask the clerk</b> below for anything else: rules, rulings, trades.</span></li>
      </ul>
      <p class="muted small">The host's device keeps the books and checks every move: you can only play your own turn, with your own money.</p>`
      : `<ul class="tour">
        <li>${icon("dice")}<span><b>Your turn</b> shows up at the top, with a button to roll.</span></li>
        <li>${icon("spark")}<span><b>Ask the clerk</b> below for anything else: the host applies it.</span></li>
      </ul>`;
    body += `<div class="row">${btn("Back", "welcome-step", { step: "voice" }, "ghost")}${btn("Start playing", "welcome-done", {}, "primary grow")}</div>`;
  }
  return sheetFrame("Join the table", `${nav}${body}`);
}

function renderSheetLayer() {
  const g = v.game;
  const sh = v.sheet;
  let html = "";
  if (sh?.type === "welcome") html = welcomeSheet(g);
  else if (sh?.type === "who") html = whoSheet(g);
  else if (sh?.type === "confirm") html = confirmSheet(sh);
  else if (g && sh) {
    if (sh.type === "deed" && DEED[sh.id]) html = deedSheet(g, sh.id);
    else if (sh.type === "player") html = playerSheet(g, sh.id);
    else if (sh.type === "stock" && g.stocks[sh.id]) html = stockSheet(g, sh.id);
    else if (sh.type === "sell" && DEED[sh.id]) html = sellSheet(g, sh.id);
    else if (sh.type === "bid") html = bidSheet(g, sh.id);
    else if (sh.type === "loan") html = loanSheet(g);
    else if (sh.type === "pay") html = paySheet(g);
  }
  // The same sheet drawn again (an update arrived) stays put: no slide-up, same scroll.
  const layer = $("sheet");
  const key = html ? `${sh.type}:${sh.id || ""}` : "";
  const same = key && layer.dataset.key === key;
  const scroll = same ? layer.querySelector(".sheet-body")?.scrollTop || 0 : 0;
  if (paint("sheet", html) && same) {
    for (const el of layer.querySelectorAll(".sheet, .backdrop")) el.classList.add("still");
    const body = layer.querySelector(".sheet-body");
    if (body) body.scrollTop = scroll;
  }
  layer.dataset.key = key;
  document.body.classList.toggle("sheet-open", Boolean(html));
}

function showToast(text, { ms = 4500 } = {}) {
  if (!text) return;
  v.toast = text;
  clearTimeout(v.toastTimer);
  v.toastTimer = setTimeout(() => { v.toast = null; $("toast").innerHTML = ""; }, ms);
  $("toast").innerHTML = `<div class="toast" role="status">${esc(text)}</div>`;
}

function autosize(el) { el.style.height = "auto"; el.style.height = `${Math.min(120, el.scrollHeight)}px`; }

/* ------------------------------------------------------------------ boot ------------------------------------------------------------------ */

shell();
if (!isRoomCode(code)) {
  $("vw-top").innerHTML = `<div class="brand">${icon("coins")}<div><b>Boardroom Chaos</b><small>Live table</small></div></div>`;
  $("vw-stage").innerHTML = `<div class="vw-wait">${icon("info")}<h2>That link has no valid table code</h2><p class="muted">Ask the host to share the live table link again.</p><a class="btn ghost" href="./">Open Boardroom Chaos</a></div>`;
} else {
  document.addEventListener("click", event => {
    const el = event.target.closest("[data-act]");
    if (!el || el.disabled) return;
    const handler = actions[el.dataset.act];
    if (!handler) return;
    // A <summary> opens its <details> itself: the handler only remembers the choice.
    if (el.tagName !== "SUMMARY") event.preventDefault();
    const { act, ...data } = el.dataset;
    Promise.resolve(handler(data)).catch(error => showToast(error.message));
  });
  document.addEventListener("submit", event => { event.preventDefault(); actions.send(); });
  document.addEventListener("keydown", event => {
    const name = event.target.name;
    if (event.key === "Enter" && !event.shiftKey && event.target.id === "vw-text") { event.preventDefault(); actions.send(); }
    if (event.key === "Enter" && name === "viewer-name") { event.preventDefault(); keepName(event.target.value); render(); }
    if (event.key === "Enter" && name === "join-name") { event.preventDefault(); actions.join(); }
    if (event.key === "Enter" && name === "sealed" && v.sheet?.type === "bid") { event.preventDefault(); actions["sealed-bid"]({ id: v.sheet.id }); }
    if (event.key === "Escape" && v.sheet) actions["close-sheet"]();
  });
  // Typing keeps drafts (so updates from the table don't wipe them) and refreshes the live previews.
  document.addEventListener("input", event => {
    const el = event.target;
    if (el.id === "vw-text") { autosize(el); return; }
    if (el.name === "join-name") { v.joinDraft = el.value; return; }
    if (el.name === "card-amount") { v.local.cardAmount = el.value; return; }
    if (el.name?.startsWith("bid-amount-")) { const id = el.name.slice(11); v.local.bids[id] = { ...v.local.bids[id], amount: el.value }; return; }
    if (!v.sheet || !el.closest("#sheet") || !el.name) return;
    v.sheet.draft[el.name] = el.value;
    const g = v.game, seat = v.grant?.seat;
    if (v.sheet.type === "stock" && g && el.name === "budget") { const box = $("share-preview"); if (box) box.innerHTML = sharePreview(g, v.sheet.id, el.value, seat); }
    if (v.sheet.type === "stock" && g && el.name === "sell-qty") { const box = $("sell-preview"); if (box) box.innerHTML = sellPreview(g, v.sheet.id, seat, el.value); }
  });
  document.addEventListener("change", event => {
    const el = event.target;
    if (el.name === "card-square") { v.local.cardSquare = Number(el.value); return; }
    if (el.name === "my-language") { setMyLanguage(el.value); renderComposer(); return; }
    if (el.name === "auction-mode" && v.sheet) { v.sheet.draft.mode = el.value; render(); return; }
    if (el.name === "pay-to" && v.sheet) v.sheet.draft["pay-to"] = el.value;
  });
  render();
  connect();
}
// For tests and debugging: the viewer's state, and a way to feed it a message as if from the relay.
Object.defineProperty(v, "receive", { value: message });
globalThis.__boardroomViewer = v;
