/**
 * The live-table viewer: what a remote player sees after opening a ?join=CODE link. It follows the
 * host's game (the board, the turn, the players, the market, the deals, and a feed of what happens
 * and what is said), and lets the viewer chat, ask the clerk, claim a seat, roll on their own turn,
 * talk through a live microphone and hear events read aloud.
 * Nothing here changes the game: the host's device checks and applies everything. Every update
 * from the relay is validated (engine.importGame) and all text is escaped before it is shown.
 */
import * as E from "./engine.js";
import { SQUARES, DEED } from "./board.js";
import { LiveLink, PROTOCOL, DEFAULT_LIVE_SERVER, isRoomCode, liveUrls } from "./live.js";
import { renderBoard, tokenLabels, inkOn, turnStatus } from "./boardview.js";
import { narration } from "./narrate.js";
import { listen, speak, canSpeak, stopSpeaking, onSpeaking, BrowserRecognition, nativeSpeech } from "./speech.js";
import { startListening } from "./listener.js";
import { rentTable, sheetFrame } from "./sheets.js";
import { breakingView } from "./views.js";
import { isNative } from "./native.js";
import { loadPrefs } from "./store.js";
import { esc, usd, usd2, icon, btn, field, safeColor, groupColor, changeChip, sparkline, statusChip, plural, ownersLine, buildingsBadge, assetText, die } from "./ui.js";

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

const cleanLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const $ = id => document.getElementById(id);

/* ------------------------------------------------------------------ state ------------------------------------------------------------------ */

const code = cleanLine(new URLSearchParams(location.search).get("join"), 12).toUpperCase();
const stored = (() => {
  try { const x = JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); return x && typeof x === "object" ? x : {}; } catch { return {}; }
})();
const store = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(stored)); } catch { /* private mode */ } };

const v = {
  status: "connecting", error: "", hostOnline: null, me: null, peers: [],
  game: null, view: null, settings: { roll: true, talk: true },
  feed: [], pending: [],
  name: cleanLine(stored.name, 24), seat: null, chose: false,
  readAloud: false, panel: "feed", sheet: null, toClerk: stored.toClerk !== false,
  mic: "idle", micSession: null, liveMic: null, liveMicState: "idle", rollWaitUntil: 0, toast: null, toastTimer: null
};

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
      break;
    case "peers": v.peers = cleanPeers(msg.list); v.hostOnline = v.peers.some(p => p.role === "host"); break;
    case "host": v.hostOnline = Boolean(msg.online); break;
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
      showToast(text);
      break;
    }
    case "ended":
      v.status = "ended";
      stopLiveMic();
      link?.close();
      break;
    case "error":
      if (["slow_down", "host_offline"].includes(msg.code)) showToast(cleanLine(msg.message, 160));
      return;
    default: return;
  }
  render();
}

function cleanPeers(list) {
  return (Array.isArray(list) ? list : []).filter(p => p && typeof p.id === "string" && ["host", "viewer"].includes(p.role)).slice(0, 60)
    .map(p => ({ id: p.id.slice(0, 64), role: p.role, name: cleanLine(p.name, 24) || "Guest", seat: typeof p.seat === "string" && /^P\d{1,2}$/.test(p.seat) ? p.seat : null }));
}

function cleanView(view) {
  const tab = TABS.has(view?.tab) ? view.tab : "play";
  const sheet = view?.sheet && ["property", "player", "stock"].includes(view.sheet.type) && typeof view.sheet.id === "string" ? { type: view.sheet.type, id: view.sheet.id.slice(0, 40) } : null;
  return { tab, sheet, listening: Boolean(view?.listening), thinking: Boolean(view?.thinking) };
}

function cleanEvent(e) {
  if (!e || typeof e !== "object") return null;
  const at = Number.isFinite(Number(e.at)) ? Number(e.at) : Date.now();
  if (e.kind === "say") {
    const text = cleanLine(e.text, 400);
    return text ? { kind: "say", at, name: cleanLine(e.name, 24) || "Someone", text, heard: Boolean(e.heard) } : null;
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
    try { game = E.importGame(msg.game); }
    catch (error) { console.warn("Live table: ignored an update that is not a valid game.", error.message); return; }
  }
  const before = v.game;
  const hostTab = v.view?.tab;
  v.game = game;
  v.view = cleanView(msg.view);
  // Follow the host's screen: when they switch to the market or the deals, so does this panel.
  if (hostTab && hostTab !== v.view.tab) v.panel = { market: "market", deals: "deals" }[v.view.tab] || "feed";
  v.settings = { roll: msg.settings?.roll !== false, talk: msg.settings?.talk !== false };
  v.hostOnline = true;
  if (game) {
    // Pick the seat back up after a reload; drop it if that player left the game.
    const saved = stored.seats?.[code];
    if (!v.chose && saved?.game === game.id) { v.chose = true; v.seat = game.players.some(p => p.id === saved.seat && !p.out) ? saved.seat : null; if (v.seat) link?.send({ t: "seat", seat: v.seat }); }
    if (v.seat && !game.players.some(p => p.id === v.seat && !p.out)) setSeat(null, { quiet: true });
    if (!v.chose && !v.sheet) v.sheet = { type: "who" };
  }
  if (v.readAloud && before && game) {
    const lines = narration(before, game);
    if (lines.length) say(lines.join(" "));
  }
  render();
}

/* ------------------------------------------------------------------ actions ------------------------------------------------------------------ */

function setSeat(seat, { quiet = false } = {}) {
  v.seat = seat || null;
  v.chose = true;
  if (v.game) {
    stored.seats = { ...(stored.seats || {}), [code]: { game: v.game.id, seat: v.seat } };
    const keys = Object.keys(stored.seats);
    if (keys.length > 20) delete stored.seats[keys[0]];
    store();
  }
  link?.send({ t: "seat", seat: v.seat });
  if (!quiet && v.seat) showToast(`You play ${E.nameOf(v.game, v.seat)}.`);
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

function say(text) { if (text && canSpeak()) speak(text, { lang: navigator.language || "en-US", interrupt: true }); }

async function pushToTalk() {
  if (v.micSession) { v.micSession.stop(); return; }
  try {
    v.micSession = listen({ mode: "device", language: navigator.language || "en-US", onState: state => { v.mic = state; renderComposer(); } });
    const text = await v.micSession.result;
    if (text) { if (sendSay(text)) render(); } else showToast("I didn't catch that.");
  } catch (error) {
    showToast(error.message);
  } finally {
    v.micSession = null; v.mic = "idle"; renderComposer();
  }
}

/** The live microphone: everything this viewer says becomes part of the table talk the host's clerk follows. */
function toggleLiveMic() {
  if (v.liveMic) { stopLiveMic(); renderComposer(); return; }
  try {
    v.liveMic = startListening({
      engine: "device",
      language: navigator.language || "en-US",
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

const actions = {
  "close-sheet": () => { v.sheet = null; if (v.game && !v.chose) v.chose = true; render(); },
  deed: d => { v.sheet = { type: "deed", id: d.id }; render(); },
  player: d => { v.sheet = { type: "player", id: d.id }; render(); },
  who: () => { v.sheet = { type: "who" }; render(); },
  seat: d => {
    const name = cleanLine(document.querySelector('[name="viewer-name"]')?.value, 24);
    if (name && name !== v.name) { v.name = name; stored.name = name; store(); link?.send({ t: "name", name }); }
    setSeat(d.id || null);
    v.sheet = null;
    render();
  },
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
  roll: () => {
    if (!link?.connected || Date.now() < v.rollWaitUntil) return;
    link.send({ t: "roll" });
    v.rollWaitUntil = Date.now() + 5000;
    setTimeout(render, 5100);
    render();
  },
  reconnect: () => { location.reload(); }
};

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
      ${btn(`${icon("users", "xs")} <span>${esc(me)}</span>`, "who", {}, "sm ghost vw-me", ' aria-label="Choose your seat"')}
      ${canSpeak() ? btn(icon("speaker"), "read-aloud", {}, `icon ghost${v.readAloud ? " on" : ""}`, ` aria-pressed="${v.readAloud}" aria-label="Read events aloud" title="Read events aloud"`) : ""}
    </div>`;
}

function focusSquare() {
  const sh = v.view?.sheet;
  if (sh?.type === "property") return SQUARES.find(sq => sq.id === sh.id)?.index ?? null;
  if (sh?.type === "player" && v.game) return v.game.players.find(p => p.id === sh.id)?.position ?? null;
  return null;
}

function renderStage() {
  const g = v.game;
  let html;
  if (!isRoomCode(code)) html = "";
  else if (v.status === "ended") html = `<div class="vw-wait">${icon("live")}<h2>The live table has ended</h2><p class="muted">Thanks for watching. Ask the host for a new link to join again.</p><a class="btn ghost" href="./">Open Boardroom Chaos</a></div>`;
  else if (v.status === "failed") html = `<div class="vw-wait">${icon("info")}<h2>Can't reach the table</h2><p class="muted">${esc(v.error)}</p>${btn("Try again", "reconnect", {}, "primary")}</div>`;
  else if (!g) html = `<div class="vw-wait"><span class="spinner"></span><h2>${v.status === "open" ? "Waiting for the host to start a game…" : "Joining the table…"}</h2><p class="muted">Code ${esc(code)}. This page follows the host's screen as soon as a game is running.</p></div>`;
  else html = renderBoard(g, { act: "deed", focus: focusSquare() });
  $("vw-stage").innerHTML = html;
}

function hostLooking(g) {
  const sh = v.view?.sheet;
  if (!sh) return "";
  if (sh.type === "property" && DEED[sh.id]) return `at ${esc(DEED[sh.id].name)}`;
  if (sh.type === "player") { const p = g.players.find(x => x.id === sh.id); return p ? `at ${esc(p.name)}'s account` : ""; }
  if (sh.type === "stock") { const st = g.stocks[sh.id]; return st ? `at ${esc(st.ticker)} shares` : ""; }
  return "";
}

function renderTurn() {
  const g = v.game;
  if (!g) { $("vw-turn").innerHTML = ""; return; }
  const p = E.currentPlayer(g), t = g.turn;
  const labels = tokenLabels(g);
  const mine = v.seat === p.id && !g.ended;
  const canRoll = mine && v.settings.roll && t.canRoll && !(t.landing && !t.landing.done) && v.hostOnline !== false;
  const waiting = Date.now() < v.rollWaitUntil;
  const looking = hostLooking(g);
  $("vw-turn").innerHTML = `${g.ended ? "" : breakingView(g)}<div class="card vw-turn" style="--c:${safeColor(p.color)}">
    <div class="vw-turn-head">
      ${g.ended ? icon("trophy") : `<i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i>`}
      <div class="grow"><b>${g.ended ? `${esc(E.nameOf(g, g.ended.winnerId))} wins` : mine ? "Your turn" : `${esc(p.name)}'s turn`}</b><small>Round ${g.round}</small></div>
      ${t.dice ? `<div class="vw-dice">${die(t.dice[0], "sm")}${die(t.dice[1], "sm")}</div>` : ""}
    </div>
    <p class="vw-status-line">${esc(turnStatus(g))}</p>
    ${canRoll ? btn(waiting ? '<span class="spinner"></span> Rolling…' : `${icon("dice")} Roll the dice`, "roll", {}, "primary xl wide", waiting ? " disabled" : "") : ""}
    ${mine && !g.ended && !canRoll && t.canRoll && !v.settings.roll ? '<p class="muted small">The host rolls the dice at this table.</p>' : ""}
    <div class="vw-chips">
      ${looking ? `<span class="chip">${icon("info", "xs")} Host is looking ${looking}</span>` : ""}
      ${v.view?.thinking ? '<span class="chip"><span class="spinner"></span> The clerk is thinking</span>' : ""}
      ${v.view?.listening ? `<span class="chip listening">${icon("wave", "xs")} The table is listening</span>` : ""}
    </div>
  </div>`;
}

function renderPlayers() {
  const g = v.game;
  if (!g) { $("vw-players").innerHTML = ""; return; }
  const labels = tokenLabels(g);
  const rows = E.standingsOf(g);
  $("vw-players").innerHTML = `<div class="vw-players">${rows.map(r => {
    const p = g.players.find(x => x.id === r.id);
    const current = !g.ended && g.turn.playerId === p.id;
    return `<button type="button" class="vw-player${current ? " current" : ""}${p.out ? " out" : ""}" data-act="player" data-id="${esc(p.id)}" style="--c:${safeColor(p.color)}">
      <i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i>
      <span class="grow"><b>${esc(p.name)}${v.seat === p.id ? ' <small class="you">you</small>' : ""}${p.inJail ? ` ${icon("jail", "xs")}` : ""}</b><small>${p.out ? (p.out === "merged" ? "merged" : "bankrupt") : `${esc(SQUARES[p.position].name)}`}</small></span>
      <span class="vw-money"><b>${p.out ? "—" : usd(p.cash)}</b><small>worth ${usd(r.total)}</small></span>
    </button>`;
  }).join("")}</div>`;
}

function feedItems() {
  const g = v.game;
  const ledger = (g?.ledger || []).filter(e => e.type !== "undo").slice(-40).map(e => ({ kind: "ledger", at: Date.parse(e.at) || 0, type: e.type, text: e.text }));
  return [...ledger, ...v.feed].sort((a, b) => a.at - b.at).slice(-90);
}

function feedItem(e) {
  switch (e.kind) {
    case "ledger": return `<li class="f-ledger t-${esc(e.type)}">${esc(e.text)}</li>`;
    case "say": return `<li class="f-say">${e.heard ? icon("wave", "xs") : icon("live", "xs")}<b>${esc(e.name)}</b> ${esc(e.text)}</li>`;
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

function marketPanel(g) {
  const q = E.bankQuote(g);
  const stocks = Object.entries(g.stocks).filter(([, st]) => st.status === "listed");
  return `<div class="vw-stocks">${stocks.map(([id, st]) => {
    const owner = g.players.find(p => p.id === id);
    return `<div class="vw-stock" style="--c:${safeColor(owner?.color)}"><span class="tick" style="--c:${safeColor(owner?.color)}">${esc(st.ticker)}</span><span class="grow muted small">${esc(owner?.name || "")}</span>${sparkline(st.history, { w: 60, h: 20 })}<b>${usd2(st.price)}</b>${changeChip(st.change)}</div>`;
  }).join("") || '<p class="muted">No listed companies.</p>'}</div>
  <div class="stats vw-bank"><div><small>Loan rate</small><b>${q.rate}%</b></div><div><small>Bank</small><b>${usd(g.bank.cash)}</b></div>${g.settings.freeParking ? `<div><small>Free Parking</small><b>${usd(g.pot)}</b></div>` : ""}<div><small>Houses / hotels</small><b>${g.supply.houses} / ${g.supply.hotels}</b></div></div>
  ${g.news[0] ? `<h3 class="sec">Boardroom Bulletin · round ${g.news[0].round}</h3>${g.news[0].items.map(i => `<p class="small">${esc(i.text)}</p>`).join("")}` : ""}`;
}

function dealsPanel(g) {
  const open = g.filings.filter(f => E.isOpenFiling(f) || f.status === "active");
  if (!open.length) return '<p class="muted center">No open deals right now.</p>';
  return open.map(f => `<article class="vw-deal">
    <header><b>${esc(f.title)}</b>${statusChip(f.status)}</header>
    <p class="muted small">${esc(f.kind)} · ${f.parties.map(id => esc(E.nameOf(g, id))).join(", ")}</p>
    ${Object.entries(f.gives || {}).filter(([, list]) => list.length).map(([id, list]) => `<p class="small"><b>${esc(E.nameOf(g, id))}</b> gives ${list.map(a => assetText(g, a)).join(", ")}</p>`).join("")}
    ${f.terms ? `<p class="small">${esc(f.terms)}</p>` : ""}
  </article>`).join("");
}

function renderPanel() {
  const g = v.game;
  const tabs = [["feed", "Feed"], ["market", "Market"], ["deals", `Deals${g ? ` (${g.filings.filter(E.isOpenFiling).length})` : ""}`]];
  $("vw-tabs").innerHTML = g ? tabs.map(([id, label]) => `<button type="button" class="${v.panel === id ? "on" : ""}" data-act="panel" data-id="${id}">${label}</button>`).join("") : "";
  const box = $("vw-panel");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  if (!g) { box.innerHTML = v.feed.length ? `<ol class="vw-feed">${v.feed.map(feedItem).join("")}</ol>` : ""; return; }
  if (v.panel === "market") box.innerHTML = marketPanel(g);
  else if (v.panel === "deals") box.innerHTML = dealsPanel(g);
  else {
    box.innerHTML = `<ol class="vw-feed">${feedItems().map(feedItem).join("")}${v.pending.map(p => `<li class="f-pending"><span class="spinner"></span> Asking the clerk: ${esc(p.text)}</li>`).join("")}</ol>`;
    if (atBottom || !box.dataset.seen) { box.scrollTop = box.scrollHeight; box.dataset.seen = "1"; }
  }
}

function renderComposer() {
  const box = $("vw-text");
  if (!box) return;
  const connected = v.status === "open" && v.hostOnline !== false && v.status !== "ended";
  box.disabled = !connected;
  box.placeholder = !connected ? "Not connected" : v.toClerk ? "Ask the clerk…" : "Message the table";
  $("vw-modes").innerHTML = `<button type="button" class="chip-btn${v.toClerk ? "" : " on"}" data-act="to-clerk" data-on="0">${icon("live", "xs")} Table chat</button><button type="button" class="chip-btn${v.toClerk ? " on" : ""}" data-act="to-clerk" data-on="1">${icon("spark", "xs")} Ask the clerk</button>`;
  const canTalk = Boolean(nativeSpeech() || BrowserRecognition());
  const mic = v.mic;
  $("vw-mic").innerHTML = canTalk ? `<button type="button" class="btn icon mic ${esc(mic)}" data-act="mic" aria-label="Speak"${connected ? "" : " disabled"}>${icon("mic")}${mic === "listening" ? "<small>Stop</small>" : ""}</button>` : "";
  const listening = v.view?.listening;
  $("vw-live").innerHTML = canTalk ? `<button type="button" class="chip-btn live-mic${v.liveMic ? " on" : ""}" data-act="live-mic" data-listen="${v.liveMic ? esc(v.liveMicState) : "idle"}"${connected || v.liveMic ? "" : " disabled"}>${icon("wave", "xs")} ${v.liveMic ? "Live mic on" : "Live mic"}</button>
    <span class="muted small">${v.liveMic ? (listening ? "The clerk hears you like everyone at the table. Say “clerk, …” to ask." : "The table isn't listening right now.") : listening ? "Turn on to join the table talk the clerk follows." : ""}</span>` : "";
}

function deedSheet(g, id) {
  const d = E.prop(g, id);
  return sheetFrame(esc(d.name), `
    <div class="deed" style="--g:${groupColor(d.group)}"><div class="deed-band"><small>${esc(d.kind === "street" ? `${d.group} group` : d.group)}</small><b>${esc(d.name)}</b></div>${rentTable(d)}</div>
    <p>${ownersLine(g, d)} ${d.mortgaged ? '<span class="chip st-stalled">mortgaged</span>' : ""} ${buildingsBadge(d.buildings)}</p>
    <p class="muted small">Price ${usd(d.price)}. Buying, building and trading happen on the host's device: ask the clerk or the host.</p>`);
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
    ${v.seat !== p.id && !p.out && !g.ended ? btn(`This is me: play as ${esc(p.name)}`, "seat", { id: p.id }, "wide") : ""}`);
}

function whoSheet(g) {
  const labels = g ? tokenLabels(g) : {};
  const players = g ? g.players.filter(p => !p.out) : [];
  return sheetFrame("Who are you?", `
    <p>Pick your seat: you can then roll on your turn, and the clerk knows who is asking.</p>
    ${field("Your name", `<input name="viewer-name" maxlength="24" value="${esc(v.name)}" placeholder="Guest" autocomplete="nickname">`)}
    <div class="vw-seats">${players.map(p => {
      const taken = v.peers.find(x => x.role === "viewer" && x.seat === p.id && x.id !== v.me);
      return `<button type="button" class="vw-seat${v.seat === p.id ? " on" : ""}" data-act="seat" data-id="${esc(p.id)}" style="--c:${safeColor(p.color)}"><i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i><span>${esc(p.name)}${taken ? `<small class="muted">${esc(taken.name)} is here</small>` : ""}</span></button>`;
    }).join("")}</div>
    ${btn("Just watching", "seat", { id: "" }, `wide${v.chose && !v.seat ? " on" : ""}`)}`);
}

function renderSheetLayer() {
  const g = v.game;
  let html = "";
  if (v.sheet?.type === "who") html = whoSheet(g);
  else if (v.sheet?.type === "deed" && g && DEED[v.sheet.id]) html = deedSheet(g, v.sheet.id);
  else if (v.sheet?.type === "player" && g) html = playerSheet(g, v.sheet.id);
  const layer = $("sheet");
  if (layer.dataset.key === JSON.stringify(v.sheet) && v.sheet?.type === "who" && html) return; // keep the name being typed
  layer.dataset.key = JSON.stringify(v.sheet);
  layer.innerHTML = html;
  document.body.classList.toggle("sheet-open", Boolean(html));
}

function showToast(text) {
  if (!text) return;
  v.toast = text;
  clearTimeout(v.toastTimer);
  v.toastTimer = setTimeout(() => { v.toast = null; $("toast").innerHTML = ""; }, 4500);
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
    event.preventDefault();
    const { act, ...data } = el.dataset;
    Promise.resolve(handler(data)).catch(error => showToast(error.message));
  });
  document.addEventListener("submit", event => { event.preventDefault(); actions.send(); });
  document.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && event.target.id === "vw-text") { event.preventDefault(); actions.send(); }
    if (event.key === "Enter" && event.target.name === "viewer-name") { event.preventDefault(); actions.seat({ id: v.seat || "" }); }
    if (event.key === "Escape" && v.sheet) actions["close-sheet"]();
  });
  document.addEventListener("input", event => { if (event.target.id === "vw-text") autosize(event.target); });
  render();
  connect();
}
// For tests and debugging: the viewer's state, and a way to feed it a message as if from the relay.
Object.defineProperty(v, "receive", { value: message });
globalThis.__boardroomViewer = v;
