/**
 * Boardroom Chaos app controller: holds the game, turns taps into engine actions (one undo step
 * each), runs the AI side-jobs (regulator conditions, headlines, the clerk), listens to the table,
 * hosts the live table and renders.
 */
import * as E from "./engine.js";
import * as C from "./clerk.js";
import * as AI from "./ai.js";
import * as R from "./remote.js";
import * as L from "./language.js";
import * as B from "./bot.js";
import * as Q from "./quips.js";
import { loadGame, loadNativeBackup, loadUndo, saveGame, loadPrefs, savePrefs, UNDO_LIMIT } from "./store.js";
import { haptic, sound, keepAwake, initNative, isNative, shareFile, shareLink, copyText, configureFeedback } from "./native.js";
import { listen, canListen, speak, canSpeak, stopSpeaking, onSpeaking } from "./speech.js";
import { startListening, pickEngine, listenEngines, recordClip } from "./listener.js";
import { createMonitor } from "./monitor.js";
import { narration } from "./narrate.js";
import { LiveLink, PROTOCOL as LIVE_PROTOCOL, DEFAULT_LIVE_SERVER, isRoomCode, newRoomCode, newHostKey, normalizeServer, liveUrls, stateMessage } from "./live.js";
import { setupView, playView, dealsView, marketView, boardView, logView, endView, heardTray, remoteCards } from "./views.js";
import { renderSheet, loanPreview, sharePreview, sellPreview } from "./sheets.js";
import { icon, esc } from "./ui.js";

export const VERSION = "2.5.0";

let game = loadGame();
let undo = game ? loadUndo() : [];
let prefs = loadPrefs();
// What the table speaks (Settings → Voice): a device set to Hindi starts on Hinglish.
if (!L.LANGUAGES.some(l => l.id === prefs.language)) prefs.language = L.defaultLanguage();
configureFeedback(prefs);

const freshSetup = () => {
  const last = Array.isArray(prefs.lastNames) ? prefs.lastNames.map(x => String(x ?? "").slice(0, 20)) : [];
  const names = last.length >= E.MIN_PLAYERS && last.length <= E.MAX_PLAYERS ? last : ["", "", "", ""];
  const lastBots = Array.isArray(prefs.lastBots) ? prefs.lastBots : [];
  const bots = names.map((_, i) => (Object.hasOwn(E.BOT_LEVELS, String(lastBots[i])) ? lastBots[i] : ""));
  return { names, bots, startingCash: 1500, regulator: "classic", freeParking: true, potShare: 0.5, jackpotTax: true, breakingNews: true, joined: [] };
};

const ui = {
  tab: "play", sheet: null, setup: freshSetup(), realDice: null, rollFx: false, cardAmount: "", cardSquare: 0, cardMode: "app", bids: {},
  remote: { claims: [], asks: [] },
  clerk: { messages: [], draft: "", thinking: false, voice: "idle" }, toast: null, focus: null,
  boardFilter: "all", boardMode: "board", logTab: "ledger", logQuery: "", keyStatus: null, reviewEnded: false, dealsHistory: false, pendingImport: null,
  heard: [], voicesOpen: false
};

const $ = id => document.getElementById(id);
const pendingConditions = new Set();
const pendingHeadlines = new Set();
let voiceSession = null;

/* ------------------------------------------------------------------ state changes ------------------------------------------------------------------ */

let saveWarned = "";
function persist() {
  const status = saveGame(game, undo);
  // Said once a session: a game that can't be saved is lost when the app closes.
  if (status === "failed" && saveWarned !== "failed") { saveWarned = "failed"; setTimeout(() => toast(isNative() ? "This phone's browser storage is full: the game is kept in the app's backup only. Export it from the menu to be safe." : "This browser's storage is full, so the game isn't being saved. Export it from the menu to keep it.", { kind: "warn", ms: 9000 }), 0); }
  else if (status === "short" && !saveWarned) { saveWarned = "short"; setTimeout(() => toast("Storage is nearly full: only the last few moves can be undone after the app restarts.", { kind: "warn" }), 0); }
}

/** A fresh table: drop messages and toasts that belong to the previous game. */
function resetTable() {
  ui.clerk.messages = []; ui.realDice = null; ui.cardAmount = ""; ui.focus = null; ui.reviewEnded = false; ui.dealsHistory = false;
  ui.toast = null; clearTimeout(toastTimer);
  ui.heard = []; table.samples = []; table.lines = []; table.caption = null;
  ui.remote = { claims: [], asks: [] }; live.grants.clear();
  // Questions waiting for the clerk were about the old game.
  clerkQueue.length = 0;
}

/** Keep a new game state as one undo step. Starting a round also writes its (local) headlines. */
function commit(next, label, { undoable = true } = {}) {
  if (undoable && game) {
    undo.push({ label, snap: E.snapshot(game) });
    if (undo.length > UNDO_LIMIT) undo.shift();
  }
  if (next.lastMoves?.round === next.round && !next.news.some(n => n.round === next.round)) {
    next = E.addNews(next, next.round, C.localHeadlines(next.lastMoves.moves));
    upgradeHeadlines(next.round);
  }
  const before = game;
  game = next;
  persist();
  afterCommit();
  announce(before, next);
}

/** Update the game without an undo step (background AI results attach to the step that caused them). */
function quietly(fn) {
  try { game = fn(game); persist(); render(); } catch (error) { console.warn(error); }
}

const FX = { dice: ["dice", "medium"], cash: ["cash", "light"], turn: ["turn", "medium"], stamp: ["stamp", "heavy"], jackpot: ["jackpot", "success"], tap: ["tap", "light"] };

function run(label, fn, { fx = "tap", close = true } = {}) {
  if (!game) return false;
  try {
    const next = fn(game);
    commit(next, label);
    if (close) ui.sheet = null;
    const [snd, hap] = FX[fx] || FX.tap;
    sound(snd); haptic(hap);
    render();
    return true;
  } catch (error) {
    failed(error);
    return false;
  }
}

function failed(error) {
  if (!(error instanceof E.GameError)) console.error(error);
  sound("error"); haptic("error");
  const action = error.code === "INSUFFICIENT" && error.playerId ? { label: "Raise cash", act: "open-sheet", data: { sheet: "player", id: error.playerId } } : null;
  toast(error instanceof E.GameError || error instanceof AI.AiError ? error.message : `Something went wrong: ${error.message}`, { kind: "warn", action });
}

let toastTimer = null;
function toast(text, { kind = "info", action = null, ms = 4500 } = {}) {
  ui.toast = { text, kind, action };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast = null; renderToast(); }, action ? ms + 2500 : ms);
  renderToast();
}

function doUndo() {
  const step = undo.pop();
  if (!step || !game) return;
  game = E.restore(game, step.snap, step.label);
  persist();
  afterCommit();
  ui.sheet = null;
  sound("tap"); haptic("medium");
  // The AI would only play the undone move again: it waits until the host is ready.
  if (B.botsOf(game).length && !bots.paused) { bots.paused = true; bots.why = "after an undo"; }
  toast(`Undid: ${step.label}${bots.paused && B.botsOf(game).length ? ". The AI players wait until you tap Resume." : ""}`, bots.paused && B.botsOf(game).length ? { action: { label: "Resume", act: "bots-resume" } } : {});
  render();
}

/* ------------------------------------------------------------------ AI side jobs ------------------------------------------------------------------ */

function afterCommit() {
  if (!game) return;
  for (const f of game.filings.filter(x => x.status === "awaiting_condition")) {
    // Keyed by game: a new game numbers its filings from 1 again, and a late answer is for the old one.
    const id = f.id, gid = game.id, jobKey = `${gid}:${id}`;
    if (pendingConditions.has(jobKey)) continue;
    pendingConditions.add(jobKey);
    const apply = condition => quietly(g => (g?.id === gid && g.filings.find(x => x.id === id)?.status === "awaiting_condition" ? E.setCondition(g, id, condition) : g));
    // Without a key, or when the wording leaves out the cost, the regulator's plain house wording is used.
    const house = () => (game?.id === gid ? E.houseCondition(game, game.filings.find(x => x.id === id) || f) : null);
    const job = AI.aiReady() ? C.writeCondition(game, f).catch(house) : Promise.resolve(house());
    job.then(condition => { if (condition && game?.id === gid) { apply(condition); sound("stamp"); } })
      .catch(error => console.warn("Regulator's condition", error?.message || error))
      .finally(() => pendingConditions.delete(jobKey));
  }
  keepAwake(prefs.keepAwake && !game.ended);
}

function upgradeHeadlines(round) {
  const gid = game?.id, key = `${gid}:${round}`;
  if (!gid || !AI.aiReady() || !AI.aiSettings().headlines || pendingHeadlines.has(key)) return;
  pendingHeadlines.add(key);
  setTimeout(() => {
    const moves = game?.id === gid && game.lastMoves?.round === round ? game.lastMoves.moves : null;
    if (!moves) return;
    // One call: the analysts' read nudges each close (at most 5%) and the headlines replace the house ones.
    C.readMarket(game, moves).then(({ headlines, readings }) => {
      quietly(g => {
        if (g?.id !== gid) return g;
        let next = g;
        if (readings.length && next.lastMoves?.round === round && !next.lastMoves.reacted) next = E.marketReaction(next, round, readings);
        if (headlines.length && next.news.some(n => n.round === round)) next = E.addNews(next, round, headlines);
        return next;
      });
    }).catch(error => console.warn("Market desk", error.message));
  }, 0);
}

/* ------------------------------------------------------------------ clerk ------------------------------------------------------------------ */

function clerkSay(message) { ui.clerk.messages.push(message); if (ui.clerk.messages.length > 40) ui.clerk.messages.shift(); }

const clerkQueue = [];

/**
 * Ask the clerk. by: who asked (a remote player's seat name, or a voice the listener recognised);
 * voice: it was spoken (the reply is read aloud); remote: it came from the live table; typed: from the composer.
 */
async function clerkSend(raw, { by = null, voice = false, remote = false, typed = false } = {}) {
  const text = String(raw || "").trim().slice(0, 1000);
  if (!text || !game) return;
  const how = { ask: text, by, voice, remote };
  if (ui.clerk.thinking) { if (clerkQueue.length < 4) clerkQueue.push([text, { by, voice, remote }]); return; }
  if (typed) ui.clerk.draft = "";
  clerkSay({ role: "user", text, by });
  const local = C.parseLocal(text, game);
  if (local) {
    const hindi = L.speaksHindi(prefs.language) && (L.hasDevanagari(text) || L.looksHindi(text) || prefs.language === "hi");
    clerkReplied({ role: "clerk", text: L.phrase(hindi ? "hi" : "en", local.length > 1 ? "plan" : "gotIt"), actions: local, selected: local.map(() => true), source: "understood offline" }, how);
    return;
  }
  if (!AI.aiReady()) {
    clerkReplied({ role: "clerk", text: "I can only follow simple commands offline, like “Sam pays Alex 200” or “Priya buys Boardwalk”. Add an OpenRouter key in Settings for anything else.", error: true, source: "offline" }, how);
    return;
  }
  ui.clerk.thinking = true;
  render(); scrollChat();
  try {
    // "I", "me" and "my" mean the speaker, so the clerk is told who is talking. At a Hindi table it
    // answers in the language it was asked in (Devanagari when the answer will be read aloud).
    const spoken = voice || prefs.speakClerk === "always";
    const language = L.speaksHindi(prefs.language) ? L.replyInstruction(prefs.language, text, { spoken }) : "";
    const gid = game.id;
    const r = await C.askClerk(game, by ? `${by} says: ${text}` : text, { language });
    // A new game started while the clerk was thinking: the answer was about the old one.
    if (game?.id !== gid) return;
    const nothing = !r.reply && !r.question && !r.actions.length && !r.ruling;
    clerkReplied(nothing
      ? { role: "clerk", text: "I couldn't turn that into anything. Try rephrasing.", error: true }
      : { role: "clerk", text: r.reply, question: r.question, actions: r.actions, selected: r.actions.map(() => true), ruling: r.ruling, source: AI.modelLabel(r.model) }, how);
  } catch (error) {
    clerkReplied({ role: "clerk", text: error.message, error: true, source: "error" }, how);
  } finally {
    ui.clerk.thinking = false;
    render(); scrollChat();
    haptic("light");
    if (clerkQueue.length) { const [next, opts] = clerkQueue.shift(); clerkSend(next, opts); }
  }
}

/** A clerk answer: shown, shared with the live table, read aloud when it was asked by voice, and brought into view. */
function clerkReplied(message, { ask, by, voice, remote }) {
  if (!game) return;
  clerkSay(message);
  liveEvent("clerk", {
    ask, by: by || (remote ? "A viewer" : "The table"), text: message.text || "", question: message.question || "",
    actions: (message.actions || []).map(a => C.describeAction(game, a)), ruling: message.ruling?.verdict || "", error: Boolean(message.error)
  });
  if (prefs.speakClerk === "always" || (prefs.speakClerk !== "off" && voice)) say(spokenReply(message));
  // A bare "yes" in the next few seconds answers this question: the clerk's plan, not a card heard before it.
  if (message.actions?.length && voice && table.listener) { monitor.expectAnswer(15_000); table.clerkAskedAt = Date.now(); }
  if ((voice || remote) && ui.sheet?.type !== "clerk") {
    if (!ui.sheet) openSheet("clerk");
    else toast(`The clerk answered${by ? ` ${by}` : ""}.`, { action: { label: "Open", act: "open-sheet", data: { sheet: "clerk" } } });
  }
  render(); scrollChat();
}

function spokenReply(m) {
  const parts = [m.text, m.question, m.ruling && `Ruling: ${m.ruling.verdict}.`];
  if (m.actions?.length) {
    // Asked in the language the answer came in.
    const hindi = L.speaksHindi(prefs.language) && (prefs.language === "hi" || L.hasDevanagari(`${m.text || ""} ${m.question || ""}`));
    parts.push(`${m.actions.slice(0, 3).map(a => C.describeAction(game, a)).join(". ")}.`);
    parts.push(L.phrase(hindi ? "hi" : "en", table.listener ? "applyAsk" : "tapApply"));
  }
  return parts.filter(Boolean).join(" ");
}

/** The newest clerk proposal that has not been applied or dismissed, or -1. */
function pendingClerkMessage() {
  for (let k = ui.clerk.messages.length - 1; k >= 0; k -= 1) {
    const m = ui.clerk.messages[k];
    if (m.role === "clerk" && m.actions?.length && !m.applied) return k;
  }
  return -1;
}

function applyClerk(k) {
  const m = ui.clerk.messages[k];
  const chosen = m ? m.actions.filter((_, i) => m.selected[i]) : [];
  if (!chosen.length || m.applied || !game) return false;
  try {
    const next = C.applyActions(game, chosen);
    commit(next, `clerk: ${C.describeAction(game, chosen[0])}${chosen.length > 1 ? ` (+${chosen.length - 1} more)` : ""}`);
    m.applied = true; m.error = "";
    sound("cash"); haptic("success");
    return true;
  } catch (error) {
    m.error = error.message;
    sound("error"); haptic("error");
    return false;
  } finally {
    render();
  }
}

function scrollChat() { requestAnimationFrame(() => { const chat = $("chat"); if (chat) chat.scrollTop = chat.scrollHeight; }); }

/** The clerk mic. While the table listener runs it only primes the monitor: the next thing said goes to the clerk. */
async function toggleVoice() {
  if (table.listener) {
    monitor.arm(table.engine === "cloud" ? 20_000 : 10_000);
    haptic("medium");
    paintListenState();
    setTimeout(paintListenState, 20_100);
    return;
  }
  if (voiceSession) { voiceSession.stop(); return; }
  try {
    voiceSession = listen({ mode: AI.aiSettings().voice, language: prefs.language, names: (game?.players || []).filter(p => !p.out).map(p => p.name), onState: state => { ui.clerk.voice = state; render(); } });
    haptic("medium");
    const text = await voiceSession.result;
    if (text) await clerkSend(text, { voice: true }); else toast("I didn't catch that.");
  } catch (error) {
    toast(error.message, { kind: "warn" });
  } finally {
    voiceSession = null;
    ui.clerk.voice = "idle";
    render();
  }
}

/* ------------------------------------------------------------------ voice: speaking and listening to the table ------------------------------------------------------------------ */

/** Say something aloud, cutting off whatever was being said: in a Hindi voice when it is written in Devanagari. */
function say(text) { if (text && canSpeak()) speak(text, { lang: L.voiceLocale(text, prefs.language), interrupt: true }); }
/** One of the app's own short replies, in the table's language. */
const sayPhrase = key => say(L.phrase(prefs.language, key));

/** Read out what just happened (Settings → Announce table events). */
function announce(before, after) {
  const line = bots.pendingLine;
  bots.pendingLine = null;
  if (!prefs.announce || !canSpeak()) return;
  const lines = narration(before, after);
  if (line) lines.push(`${line.name} says: ${line.text}`);
  if (lines.length) say(lines.join(" "));
}

const HEARD_TTL_MS = 180_000;
const table = { listener: null, token: null, state: "idle", engine: null, samples: [], lines: [], caption: null, captionTimer: null, lastError: 0, recording: null };
let heardSeq = 0, heardTimer = null;
const listenBudgetLeft = () => AI.listeningSpend() < AI.aiSettings().listenBudget;

const monitor = createMonitor({
  getState: () => game,
  chatJson: AI.chatJson,
  aiReady: AI.aiReady,
  model: () => AI.monitorModelFor(prefs.language),
  canSpend: listenBudgetLeft,
  onProposal: addHeard,
  onClerk: (text, line) => clerkSend(text, { by: line?.speaker || null, voice: true, remote: line?.source === "remote" }),
  onCommand: voiceCommand,
  onError: error => {
    if (error?.status === 401 || error?.status === 402) { toast(error.message, { kind: "warn" }); stopTableListening(); }
    else console.warn("Table monitor:", error?.message || error);
  }
});
// Reasons the table listener is paused: the app talking, a voice sample being recorded. It listens
// again only when none is left (the app finishing a sentence mid-sample must not reopen the mic).
const listenerHolds = new Set();
function holdListener(reason, on) {
  if (on) listenerHolds.add(reason); else listenerHolds.delete(reason);
  table.listener?.pause(listenerHolds.size > 0);
}
// The app must not transcribe its own voice.
onSpeaking(on => holdListener("speaking", on));

function startTableListening() {
  if (table.token || !game) return;
  const settings = AI.aiSettings();
  const engine = pickEngine(settings.listenEngine);
  if (!engine) {
    toast(settings.listenEngine === "cloud" ? "Cloud listening needs an OpenRouter key and a microphone." : "This device has no continuous speech recognizer. Add an OpenRouter key to listen through the cloud.", { kind: "warn" });
    return;
  }
  if (!listenBudgetLeft()) { toast(`This session's listening budget ($${settings.listenBudget.toFixed(2)}) is used up. Raise it in Settings to keep listening.`, { kind: "warn" }); return; }
  voiceSession?.stop();
  const token = {};
  Object.assign(table, { token, engine, state: "starting" });
  table.listener = startListening({
    engine,
    language: prefs.language,
    onLine: line => { if (table.token === token) heardLine({ ...line, source: "table" }); },
    onState: (state, detail) => { if (table.token === token) listenerState(state, detail); },
    players: () => (game ? E.activePlayers(game) : []),
    samples: () => table.samples,
    canSpend: listenBudgetLeft
  });
  if (listenerHolds.size) table.listener.pause(true);
  sound("tap"); haptic("medium");
  render();
}

function stopTableListening() {
  if (table.listener) table.listener.stop();
  else if (table.token) listenerState("idle");
}

function listenerState(state, detail) {
  if (state === "idle") {
    Object.assign(table, { listener: null, token: null, state: "idle" });
    monitor.stop();
    render();
    return;
  }
  if (state === "budget") { toast(`Listening stopped: this session's listening budget ($${AI.aiSettings().listenBudget.toFixed(2)}) is used up. Raise it in Settings.`, { kind: "warn" }); return; }
  if (state === "error") {
    if (Date.now() - table.lastError > 20_000) toast(`Listening: ${detail || "something went wrong"}`, { kind: "warn" });
    table.lastError = Date.now();
    return;
  }
  table.state = state;
  paintListenState();
}

/** Listening state changes often: repaint the indicators without re-rendering the page. */
function listenState() { return !table.token ? "idle" : monitor.armed ? "armed" : table.state; }
function paintListenState() {
  const state = listenState();
  for (const el of document.querySelectorAll("[data-listen]")) el.dataset.listen = state;
}

/** One line of table talk, from this device's microphone or a remote player's. */
function heardLine(line) {
  const text = String(line?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
  if (!text) return;
  const entry = { speaker: line.speaker || null, text, source: line.source || "table", at: Date.now() };
  table.lines.push(entry);
  if (table.lines.length > 30) table.lines.shift();
  if (prefs.liveTalk !== false) liveEvent("say", { name: entry.speaker || (entry.source === "remote" ? "A viewer" : "The table"), text, heard: true });
  table.caption = entry;
  clearTimeout(table.captionTimer);
  table.captionTimer = setTimeout(() => { table.caption = null; renderHeard(); }, 7000);
  monitor.hear(entry);
  if (ui.sheet?.type === "clerk") render(); else renderHeard();
}

/** The monitor (or the offline parser) proposes ledger entries for something that was said. */
function addHeard(p) {
  if (!game || game.ended) return;
  const item = { id: (heardSeq += 1), actions: p.actions, quote: p.text, summary: p.summary, speaker: p.speaker, at: Date.now() };
  ui.heard = [item, ...ui.heard].slice(0, 5);
  sound("tap"); haptic("light");
  liveEvent("heard", { text: item.summary || item.actions.map(a => C.describeAction(game, a)).join(", then "), quote: item.quote || "" });
  refreshHeard();
  if (!heardTimer) heardTimer = setInterval(() => {
    const fresh = ui.heard.filter(h => Date.now() - h.at < HEARD_TTL_MS);
    if (fresh.length !== ui.heard.length) { ui.heard = fresh; refreshHeard(); }
    if (!ui.heard.length) { clearInterval(heardTimer); heardTimer = null; }
  }, 15_000);
}

function applyHeard(id, { spoken = false } = {}) {
  const item = ui.heard.find(h => h.id === Number(id));
  if (!item || !game) return;
  try {
    const next = C.applyActions(game, item.actions);
    commit(next, `heard: ${C.describeAction(game, item.actions[0])}${item.actions.length > 1 ? ` (+${item.actions.length - 1} more)` : ""}`);
    ui.heard = ui.heard.filter(h => h !== item);
    sound("cash"); haptic("success");
    if (spoken && !prefs.announce) sayPhrase("done");
    render();
  } catch (error) {
    failed(error);
    if (spoken) sayPhrase("failed");
  }
}

/** "Clerk, apply / cancel / undo", a bare yes or no after a proposal, or the wake word alone. */
function voiceCommand(kind, line) {
  if (kind === "budget") { toast(`Listening stopped: this session's listening budget ($${AI.aiSettings().listenBudget.toFixed(2)}) is used up. Raise it in Settings.`, { kind: "warn" }); stopTableListening(); return; }
  // Changing the ledger by voice is for the table itself; remote players tap or ask the clerk.
  if (line?.source === "remote" && kind !== "armed") return;
  if (kind === "armed") {
    if (line?.source !== "remote") sayPhrase("yes");
    paintListenState();
    setTimeout(paintListenState, 8100);
  } else if (kind === "apply") {
    // The newest question wins: the clerk's spoken plan when it asked after the last card was heard.
    const clerkFirst = pendingClerkMessage() >= 0 && (table.clerkAskedAt || 0) > (ui.heard[0]?.at || 0) && Date.now() - table.clerkAskedAt < 20_000;
    if (ui.heard.length && !clerkFirst) { applyHeard(ui.heard[0].id, { spoken: true }); return; }
    const k = pendingClerkMessage();
    if (k < 0) { sayPhrase("nothingToApply"); return; }
    const ok = applyClerk(k);
    if (!ok) sayPhrase("failed"); else if (!prefs.announce) sayPhrase("done");
  } else if (kind === "dismiss") {
    const clerkFirst = pendingClerkMessage() >= 0 && (table.clerkAskedAt || 0) > (ui.heard[0]?.at || 0) && Date.now() - table.clerkAskedAt < 20_000;
    if (ui.heard.length && !clerkFirst) { ui.heard.shift(); refreshHeard(); }
    else { const k = pendingClerkMessage(); if (k >= 0) actions["clerk-dismiss"]({ msg: k }); }
    sayPhrase("okay");
  } else if (kind === "undo") {
    if (undo.length) { doUndo(); sayPhrase("undone"); } else sayPhrase("nothingToUndo");
  }
}

/** A short voice sample of one player, to help the cloud transcriber tell voices apart (this session only). */
async function recordVoiceSample(playerId) {
  const p = game && E.getPlayer(game, playerId);
  if (!p || table.recording) return;
  table.recording = p.id;
  holdListener("sample", true);
  render();
  try {
    toast(`${p.name}: say a sentence now…`, { ms: 3500 });
    const wav = await recordClip(3500);
    table.samples = [...table.samples.filter(x => x.name !== p.name), { name: p.name, wav }].slice(-8);
    toast(`Got ${p.name}'s voice.`);
    haptic("success");
  } catch (error) {
    toast(error.message, { kind: "warn" });
  } finally {
    table.recording = null;
    holdListener("sample", false);
    render();
  }
}

/* ------------------------------------------------------------------ live table: this device hosts ------------------------------------------------------------------ */

const live = { conn: null, status: "off", error: "", room: null, link: "", peers: [], sent: null, timer: null, lastSent: 0, grants: new Map(), joins: new Map() };
const cleanLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The relay this device uses: Settings, else the build's default, else (on the web) the server this page came from. */
function liveServer() {
  return prefs.liveServer || DEFAULT_LIVE_SERVER || (isNative() ? "" : globalThis.location?.origin || "");
}

function goLive() {
  let server;
  try { server = normalizeServer(val("live-server") || liveServer()); }
  catch (error) { toast(error.message, { kind: "warn" }); return; }
  if (server !== liveServer()) { prefs.liveServer = server; savePrefs(prefs); }
  const saved = prefs.live;
  // Going live again from the same device keeps the code, so links already sent keep working.
  const reuse = saved && saved.server === server && isRoomCode(saved.code) && /^[a-f0-9]{32}$/.test(saved.key || "");
  connectLive(reuse ? saved : { server, code: newRoomCode(), key: newHostKey() });
}

function connectLive(room, { fresh = false } = {}) {
  const old = live.conn;
  live.conn = null;
  old?.close();
  prefs.live = { server: room.server, code: room.code, key: room.key };
  savePrefs(prefs);
  let urls;
  try { urls = liveUrls(room.server, room.code); }
  catch (error) { Object.assign(live, { status: "failed", error: error.message }); render(); return; }
  Object.assign(live, { room: { ...room, fresh }, link: urls.link, status: "connecting", error: "", peers: [], sent: null });
  const conn = new LiveLink({
    url: urls.socket,
    hello: () => ({ t: "hello", v: LIVE_PROTOCOL, role: "host", key: room.key, name: "Host" }),
    onMessage: msg => { if (live.conn === conn) liveMessage(msg); },
    onStatus: (status, info) => { if (live.conn === conn) liveStatus(status, info); }
  });
  live.conn = conn;
  conn.open();
  render();
}

function liveStatus(status, info = {}) {
  if (status === "open") {
    live.status = "live"; live.error = ""; live.sent = null;
    liveSync(true);
  } else if (status === "connecting" || status === "retrying") {
    live.status = status;
  } else if (status === "failed") {
    live.conn = null;
    // The code is held by another device (or a server that forgot us): open a new room once.
    if (info.code === "taken" && !live.room?.fresh) { connectLive({ server: live.room.server, code: newRoomCode(), key: newHostKey() }, { fresh: true }); return; }
    live.status = "failed";
    live.error = info.code === "replaced" ? "This table is now hosted from another window or device." : info.message || "The live table stopped.";
    toast(live.error, { kind: "warn" });
  } else if (status === "closed") {
    live.status = "off";
  }
  render();
}

function liveMessage(msg) {
  switch (msg.t) {
    case "welcome": live.peers = cleanPeers(msg.peers); forgetGone(); break;
    case "peers": live.peers = cleanPeers(msg.list); forgetGone(); break;
    case "say": remoteSay(msg); return;
    case "roll": remoteRoll(msg); return;
    case "claim": remoteClaim(msg); return;
    case "join": remoteJoin(msg); return;
    case "act": remoteAct(msg); return;
    case "sample": remoteSample(msg); return;
    case "error": console.warn("Live table:", cleanLine(msg.message, 200)); return;
    default: return;
  }
  render();
}

function cleanPeers(list) {
  return (Array.isArray(list) ? list : []).filter(p => p && p.role === "viewer" && typeof p.id === "string").slice(0, 60)
    .map(p => ({ id: p.id.slice(0, 64), name: cleanLine(p.name, 24) || "Guest", seat: typeof p.seat === "string" && /^P\d{1,2}$/.test(p.seat) ? p.seat : null }));
}

/** Who a remote message is from: the seat the host let that device into, else its display name. */
function remoteSpeaker(msg) {
  const seat = seatOf(msg.from);
  const named = cleanLine(msg.name, 24);
  return { seat, name: seat ? E.nameOf(game, seat) : named && named.toLowerCase() !== "guest" ? `Guest (${named})` : "Guest" };
}

// Clerk questions from players' devices, per device: a few seconds apart, and a cap every five minutes
// (lower for a device not in a seat). Each question is a paid model call on this device's key.
const remoteAsks = new Map();
function askRefusal(peer, seated) {
  const now = Date.now(), recent = (remoteAsks.get(peer) || []).filter(at => now - at < 300_000);
  remoteAsks.set(peer, recent);
  if (recent.length && now - recent[recent.length - 1] < 5000) return "Give the clerk a few seconds between questions.";
  if (recent.length >= (seated ? 15 : 4)) return seated ? "The clerk has had a lot of questions from this device: try again in a few minutes." : "Take your seat to ask the clerk more.";
  recent.push(now);
  return "";
}

function notify(peerId, text, { clerk = false } = {}) {
  if (typeof peerId === "string") live.conn?.send({ t: "direct", to: peerId, body: { t: "notice", text, ...(clerk ? { clerk: true } : {}) } });
}

function remoteSay(msg) {
  const text = cleanLine(msg.text, 400);
  if (!text) return;
  const { seat, name } = remoteSpeaker(msg);
  if (msg.clerk) {
    if (!game) { notify(msg.from, "The clerk is available once the game starts.", { clerk: true }); return; }
    const refusal = askRefusal(msg.from, Boolean(seat));
    if (refusal) { notify(msg.from, refusal, { clerk: true }); return; }
    clerkSend(text, { by: name, remote: true });
    return;
  }
  if (msg.live) {
    // A player's live microphone: part of the table talk while this device listens. A device not in
    // a seat is a spectator: its talk isn't the table's.
    if (table.token && seat) heardLine({ text, speaker: name, source: "remote" });
    return;
  }
  liveEvent("say", { name, text });
  table.caption = { speaker: name, text, source: "remote", at: Date.now() };
  clearTimeout(table.captionTimer);
  table.captionTimer = setTimeout(() => { table.caption = null; renderHeard(); }, 9000);
  renderHeard();
  sound("tap");
}

/** A remote player taps Roll: the dice are rolled here, on the host, for their own turn only. */
function remoteRoll(msg) {
  const { seat, name } = remoteSpeaker(msg);
  if (!game || game.ended) { notify(msg.from, "No game is running."); return; }
  if (prefs.liveRoll === false) { notify(msg.from, "At this table the host rolls the dice."); return; }
  const p = E.currentPlayer(game), t = game.turn;
  if (!seat) { notify(msg.from, "Pick your seat first: the host lets each device into its seat once."); return; }
  if (seat !== p.id) { notify(msg.from, `It's ${p.name}'s turn.`); return; }
  if (!t.canRoll || (t.landing && !t.landing.done)) { notify(msg.from, "Settle the current square first."); return; }
  ui.rollFx = true; ui.realDice = null;
  run(`roll (${name}, remote)`, g => E.rollTableDice(g), { fx: "dice", close: false });
  ui.rollFx = false;
}

/* ---- players' own devices (R-30): seats, moves, voice samples ---- */

/** Seat tokens for this game: the host gives one to each device it lets into a seat, and keeps them across reconnects. */
function seatTokens() {
  if (!game) return {};
  if (prefs.seatTokens?.game !== game.id || typeof prefs.seatTokens.tokens !== "object") { prefs.seatTokens = { game: game.id, tokens: {} }; savePrefs(prefs); }
  return prefs.seatTokens.tokens;
}
/** The seat a connected device may play: let in by the host, its token still valid, the player still in. */
function seatOf(peerId) {
  const seat = live.grants.get(peerId);
  const p = seat && game ? game.players.find(x => x.id === seat) : null;
  return p && seatTokens()[seat] && E.isActive(p) && !E.isBot(p) ? seat : null;
}

/** A seat handed to the AI: any device playing it is let go, and its token no longer works. */
function releaseSeat(seat) {
  for (const [peer, s] of [...live.grants]) {
    if (s !== seat) continue;
    live.grants.delete(peer);
    direct(peer, { t: "denied", seat, text: "The host handed this seat to the app's AI. Pick another seat, or ask the host for it back." });
  }
  const tokens = seatTokens();
  if (tokens[seat]) { delete tokens[seat]; savePrefs(prefs); }
}
const direct = (peerId, body) => { if (typeof peerId === "string") live.conn?.send({ t: "direct", to: peerId, body }); };

function forgetGone() {
  const here = new Set(live.peers.map(p => p.id));
  for (const id of live.grants.keys()) if (!here.has(id)) live.grants.delete(id);
  for (const id of live.joins.keys()) if (!here.has(id)) live.joins.delete(id);
  ui.setup.joined = [...live.joins.values()];
  const claims = ui.remote.claims.filter(c => here.has(c.id)), asks = ui.remote.asks.filter(a => here.has(a.peer));
  if (claims.length !== ui.remote.claims.length || asks.length !== ui.remote.asks.length) { ui.remote.claims = claims; ui.remote.asks = asks; renderHeard(); }
}

function grantSeat(peerId, seat) {
  const p = game?.players.find(x => x.id === seat);
  if (p && E.isBot(p)) {
    ui.remote.claims = ui.remote.claims.filter(c => c.id !== peerId);
    direct(peerId, { t: "denied", seat, text: `The app's AI plays ${p.name}. Ask the host to hand the seat to you.` });
    return;
  }
  const tokens = seatTokens();
  if (!tokens[seat]) { tokens[seat] = newHostKey(); savePrefs(prefs); }
  live.grants.set(peerId, seat);
  ui.remote.claims = ui.remote.claims.filter(c => c.id !== peerId);
  direct(peerId, { t: "granted", seat, token: tokens[seat], game: game.id });
}

/** A device asks to play a seat. Its token from an earlier visit lets it straight back in. */
function remoteClaim(msg) {
  if (msg.seat === null) {
    // The device gave its seat back.
    live.grants.delete(msg.from);
    ui.remote.claims = ui.remote.claims.filter(c => c.id !== msg.from);
    renderHeard();
    if (ui.sheet?.type === "live") render();
    return;
  }
  if (!game || game.ended) { direct(msg.from, { t: "denied", seat: msg.seat, text: game ? "The game is over." : "The game hasn't started: join the setup instead." }); return; }
  const p = game.players.find(x => x.id === msg.seat);
  if (!p || !E.isActive(p)) { direct(msg.from, { t: "denied", seat: msg.seat, text: "That seat isn't in the game." }); return; }
  if (E.isBot(p)) { direct(msg.from, { t: "denied", seat: msg.seat, text: `The app's AI plays ${p.name}. Ask the host to hand the seat to you.` }); return; }
  // A device asking for a seat gives up the one it had until the host lets it into the new one.
  live.grants.delete(msg.from);
  const tokens = seatTokens();
  if (msg.token && tokens[p.id] === msg.token) { grantSeat(msg.from, p.id); render(); return; }
  const name = cleanLine(msg.name, 24) || "Someone";
  const playing = [...live.grants].some(([peer, seat]) => seat === p.id && peer !== msg.from);
  if (prefs.liveSeats === "open" && !playing) { grantSeat(msg.from, p.id); toast(`${name} plays ${p.name} from their own device.`); render(); return; }
  ui.remote.claims = [...ui.remote.claims.filter(c => c.id !== msg.from), { id: msg.from, name, seat: p.id }].slice(-10);
  direct(msg.from, { t: "pending", seat: p.id });
  sound("tap"); haptic("light");
  if (ui.sheet) toast(`${name} asks to play ${p.name} from their device.`, { action: { label: "Review", act: "close-sheet" } });
  renderHeard();
}

/** Before the game starts, a player adds their own name to the setup. */
function remoteJoin(msg) {
  const name = cleanLine(msg.name, 20);
  if (!name) return;
  if (game && !game.ended) { notify(msg.from, "The game has started: pick your seat instead."); return; }
  const key = x => String(x || "").trim().toLowerCase();
  for (const [peer, other] of live.joins) if (peer !== msg.from && key(other) === key(name)) { direct(msg.from, { t: "joined", ok: false, text: `Someone already joined as ${name}.` }); return; }
  const names = ui.setup.names;
  // A device that joined under another name moves its own row rather than leaving the old name behind.
  const prev = live.joins.get(msg.from);
  const prevRow = prev && key(prev) !== key(name) ? names.findIndex(x => key(x) === key(prev)) : -1;
  let i = names.findIndex(x => key(x) === key(name));
  if (i < 0 && prevRow >= 0) i = prevRow;
  else if (prevRow >= 0) names[prevRow] = "";
  // An empty row the AI would play is not a free seat; a person who joins under an AI row's name takes it over.
  if (i < 0) i = names.findIndex((x, k) => !x.trim() && !ui.setup.bots[k]);
  if (i < 0 && names.length < E.MAX_PLAYERS) { names.push(""); ui.setup.bots.push(""); i = names.length - 1; }
  if (i < 0) { direct(msg.from, { t: "joined", ok: false, text: `The table is full: ${E.MAX_PLAYERS} players.` }); return; }
  names[i] = name;
  ui.setup.bots[i] = "";
  live.joins.set(msg.from, name);
  ui.setup.joined = [...live.joins.values()];
  direct(msg.from, { t: "joined", ok: true, name });
  toast(`${name} joined from their device.`);
  if (!game) render();
}

/** The game starts: everyone who joined the setup from a device is let into the seat with their name. */
function seatJoiners() {
  for (const [peer, name] of live.joins) {
    const p = game.players.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (p && E.isBot(p)) direct(peer, { t: "denied", seat: p.id, text: `The host gave ${p.name} to the app's AI. Pick another seat, or ask the host for it.` });
    else if (p) grantSeat(peer, p.id);
  }
  live.joins.clear();
  ui.setup.joined = [];
}

/** A move from a player's own device: checked here, then applied (or held for the host when it asks first). */
function remoteAct(msg) {
  const id = String(msg.id || "").slice(0, 24);
  const reply = (ok, text) => direct(msg.from, { t: "done", id, ok, text });
  if (!game) { reply(false, "No game is running."); return; }
  const seat = seatOf(msg.from);
  // The device asks for its seat again on this answer (the host may have restarted and forgotten it).
  if (!seat || seatTokens()[seat] !== msg.token) { direct(msg.from, { t: "done", id, ok: false, code: "unseated", text: "This device isn't in a seat: asking the host to let you back in." }); return; }
  const move = R.normalizeMove(msg.move);
  try { R.authorize(game, seat, move, { roll: prefs.liveRoll !== false }); }
  catch (error) { reply(false, error.message); return; }
  const why = R.needsHost(game, seat, move, { roll: prefs.liveRoll !== false, cards: ui.cardMode });
  if ((prefs.liveMoves === "ask" && move.type !== "roll") || why) {
    const key = `ask${(askSeq += 1)}`;
    ui.remote.asks = [...ui.remote.asks, { key, peer: msg.from, id, seat, move, text: `${R.describeMove(game, seat, move)}${why ? ` (${why})` : ""}` }].slice(-12);
    reply(null, why ? `Sent to the host to approve: ${why}.` : "Sent to the host to approve.");
    sound("tap"); haptic("light");
    renderHeard();
    return;
  }
  applyRemote(msg.from, id, seat, move);
}
let askSeq = 0;

function applyRemote(peer, id, seat, move) {
  const label = `${R.describeMove(game, seat, move)} (own device)`;
  try {
    const before = game;
    commit(R.playMove(game, seat, move, { roll: prefs.liveRoll !== false }), label);
    const fx = { roll: "dice", end_turn: "turn", collect_pot: "jackpot", start_auction: "stamp", close_auction: "stamp" }[move.type] || (["buy_landing", "pay_rent", "pay_tax", "buy_shares", "sell_shares", "pay"].includes(move.type) ? "cash" : "tap");
    const [snd, hap] = FX[fx];
    sound(snd); haptic(hap);
    if (move.type === "roll") { ui.rollFx = true; render(); ui.rollFx = false; } else render();
    const fresh = game.ledger.filter(e => e.seq > before.ledgerSeq).map(e => e.text).slice(-2).join(" ");
    direct(peer, { t: "done", id, ok: true, text: fresh || "Done." });
  } catch (error) {
    if (!(error instanceof E.GameError)) console.error(error);
    direct(peer, { t: "done", id, ok: false, text: error instanceof E.GameError ? error.message : "That didn't work on the host's device." });
  }
}

/* ---- AI players (R-31): the host plays their seats, one paced move at a time ---- */

/** How long the table gets to see each kind of move before the next, in ms at normal speed. */
const BOT_PACE = Object.freeze({ roll: 2000, draw_card: 1800, buy_landing: 1400, auction_landing: 1400, bid: 1300, build: 1100, offer_trade: 1600, pay_rent: 1100, pay_tax: 1000, collect_pot: 1300, end_turn: 900, think: 700 });
/** A bank auction closes this long after its last bid when people at the table could still bid. */
const AUCTION_QUIET_MS = 9000;
const BOT_TURN_LIMIT = 120;
const bots = { timer: null, closeTimer: null, paused: false, why: "", avoid: [], seq: -1, quiet: new Map(), speaking: false, waited: 0, turnKey: "", moves: 0, pendingLine: null, said: null, saidTimer: null, lastLine: 0, lastAi: 0 };
onSpeaking(on => { bots.speaking = on; });

const botFactor = () => (B.SPEEDS[prefs.botSpeed] || B.SPEEDS.normal).factor;
const botPace = kind => Math.round((BOT_PACE[kind] ?? BOT_PACE.think) * botFactor());
const botsHere = () => (game && !game.ended ? B.botsOf(game) : []);

/** Wake the AI after a change. A pending wake keeps its time unless a delay is given. */
function wakeBots(delay = null) {
  if (!botsHere().length || bots.paused) { clearTimeout(bots.timer); bots.timer = null; return; }
  if (bots.timer && delay === null) return;
  clearTimeout(bots.timer);
  bots.timer = setTimeout(botTick, delay ?? botPace("think"));
}

function pauseBots(why = "") {
  bots.paused = true; bots.why = why;
  clearTimeout(bots.timer); bots.timer = null;
}
function resumeBots() {
  bots.paused = false; bots.why = ""; bots.avoid = []; bots.moves = 0;
  render();
  wakeBots(400);
}
function resetBots() {
  clearTimeout(bots.timer); clearTimeout(bots.saidTimer); clearTimeout(bots.closeTimer);
  Object.assign(bots, { timer: null, paused: false, why: "", avoid: [], seq: -1, turnKey: "", moves: 0, pendingLine: null, said: null });
  bots.quiet.clear();
}

function botTick() {
  bots.timer = null;
  if (!game || game.ended || bots.paused) return;
  // The read-aloud finishes first, but the table never waits on it for long.
  if (bots.speaking && bots.waited < 12_000) { bots.waited += 300; wakeBots(300); return; }
  bots.waited = 0;
  if (game.ledgerSeq !== bots.seq) { bots.avoid = []; bots.seq = game.ledgerSeq; }
  if (closeQuietAuction()) return;
  const pick = B.pickMove(game, { avoid: bots.avoid });
  if (!pick) return; // people's moves now: the next change wakes the AI
  const bot = E.getPlayer(game, pick.botId);
  if (pick.move.type === "stuck") {
    pauseBots(`${bot.name} needs you`);
    toast(`${bot.name} (AI) needs you: ${pick.move.why}. Settle it by hand, then tap Resume.`, { kind: "warn", action: { label: "Resume", act: "bots-resume" }, ms: 9000 });
    render();
    return;
  }
  const key = `${game.round}:${game.turn.playerId}`;
  if (key !== bots.turnKey) { bots.turnKey = key; bots.moves = 0; }
  if ((bots.moves += 1) > BOT_TURN_LIMIT) {
    pauseBots("too many moves in one turn");
    toast(`The AI players made ${BOT_TURN_LIMIT} moves this turn without finishing it, so they've paused. Check the table, then tap Resume.`, { kind: "warn", action: { label: "Resume", act: "bots-resume" }, ms: 9000 });
    render();
    return;
  }
  playBot(bot, pick.move);
}

const BOT_FX = { roll: "dice", end_turn: "turn", collect_pot: "jackpot", auction_landing: "stamp", offer_trade: "stamp", bankrupt: "stamp", sign: "stamp" };
function playBot(bot, move) {
  const before = game;
  let next;
  try { next = B.applyBotMove(game, bot.id, move); }
  catch (error) {
    if (!(error instanceof E.GameError)) {
      console.error(error);
      pauseBots("a problem");
      toast(`${bot.name} (AI) hit a problem: ${error.message}. Tap Resume to let it try again.`, { kind: "warn", action: { label: "Resume", act: "bots-resume" }, ms: 9000 });
      render();
      return;
    }
    // A rule said no: the bot tries its next idea on this state.
    bots.avoid.push(B.moveKey(bot.id, move));
    wakeBots(150);
    return;
  }
  const text = B.describe(before, bot.id, move);
  const moment = Q.momentOf(before, next, bot.id, move);
  const line = moment ? botLine(bot, moment, move, before) : null;
  // A fresh line from the model, when asked for: the canned one stands in if it is slow or fails.
  const fresh = Boolean(line) && prefs.botTalk === "ai" && AI.aiReady() && Date.now() - bots.lastAi >= 15_000;
  bots.pendingLine = line && !fresh ? { name: bot.name, text: line } : null;
  commit(next, `${text} (AI)`);
  const fx = BOT_FX[move.type] || (["buy_landing", "pay_rent", "pay_tax", "buy_shares", "sell_shares", "pay_due", "repay_loan", "take_loan", "build"].includes(move.type) ? "cash" : "tap");
  const [snd] = FX[fx] || FX.tap;
  sound(snd);
  if (line && !fresh) showBotLine(bot, line);
  // What needs a person's attention gets a toast; the rest shows on the board, the turn card and the record.
  if (move.type === "offer_trade") toast(`${text}. See Deals to sign or decline.`, { action: { label: "Deals", act: "tab", data: { id: "deals" } }, ms: 7000 });
  else if (move.type === "withdraw" && move.say === "declined") toast(`${text}.`, { ms: 6500 });
  else if (move.type === "bankrupt") toast(`${text}.`, { kind: "warn", ms: 6500 });
  if (move.type === "roll") { ui.rollFx = true; render(); ui.rollFx = false; } else render();
  if (fresh) aiBotLine(bot, moment, text, line);
  wakeBots(botPace(move.type));
}

/** Close an auction no AI player will bid on any more, once the table has been quiet long enough. */
function closeQuietAuction() {
  const now = Date.now();
  const open = new Set(E.openAuctions(game).map(a => a.id));
  for (const id of bots.quiet.keys()) if (!open.has(id)) bots.quiet.delete(id);
  let soonest = Infinity;
  for (const a of B.closableAuctions(game)) {
    const mark = bots.quiet.get(a.id);
    // A device's bid waiting for the host's yes is a bid: the auction stays open, and the quiet starts over.
    const waiting = ui.remote.asks.some(x => x.move?.type === "bid" && x.move.auction === a.id);
    if (!mark || mark.seq !== a.seq || waiting) { bots.quiet.set(a.id, { seq: a.seq, since: now }); }
    const since = bots.quiet.get(a.id).since;
    const people = E.activePlayers(game).some(p => !E.isBot(p) && p.id !== a.sellerId);
    const wait = Math.round((people ? AUCTION_QUIET_MS : 1200) * botFactor());
    if (now - since < wait) { soonest = Math.min(soonest, since + wait - now); continue; }
    bots.quiet.delete(a.id);
    const before = game;
    try { commit(E.closeAuction(game, a.id), `close the auction for ${E.prop(game, a.propertyId).name}`); }
    catch (error) { console.warn(error); continue; }
    sound("stamp");
    const sold = (game.auctions || []).find(x => x.id === a.id);
    const winner = sold?.winnerId && game.players.find(p => p.id === sold.winnerId);
    toast(game.ledger.at(-1)?.text || "Auction closed.", { ms: 6000 });
    if (winner && E.isBot(winner)) {
      const line = botLine(winner, "auction_won", { type: "bid" }, before);
      if (line) showBotLine(winner, line, true);
    }
    render();
    wakeBots(botPace("think"));
    return true;
  }
  // Nothing else to do yet: come back when the next auction is ready to close.
  clearTimeout(bots.closeTimer);
  if (Number.isFinite(soonest)) bots.closeTimer = setTimeout(() => wakeBots(), soonest + 60);
  return false;
}

/** The bot's line for a moment, or null: talk off, not this time, or it spoke a moment ago. */
function botLine(bot, moment, move, before) {
  if (prefs.botTalk === "off") return null;
  const seed = `${game?.id}:${before?.ledgerSeq}:${bot.id}`;
  if (!Q.MUST_SAY.has(moment) && (!Q.speaks(moment, seed) || Date.now() - bots.lastLine < 7000)) return null;
  const to = move.type === "offer_trade" ? E.nameOf(before, move.to) : "";
  return Q.quip(moment, { language: prefs.language, seed, to });
}

function showBotLine(bot, text, speakNow = false) {
  bots.lastLine = Date.now();
  bots.said = { id: bot.id, name: bot.name, text, at: Date.now() };
  liveEvent("say", { name: bot.name, text, bot: true });
  // Spoken after whatever is being read out, not over it.
  if (speakNow && prefs.announce && canSpeak()) speak(`${bot.name} says: ${text}`, { lang: L.voiceLocale(text, prefs.language), interrupt: false });
  clearTimeout(bots.saidTimer);
  bots.saidTimer = setTimeout(() => { bots.said = null; if (game && ui.tab === "play" && !ui.sheet) render(); }, 8000);
}

/** With "fresh lines" on and a key, a model writes the line for the moment; the canned one is said if it is slow or fails. */
async function aiBotLine(bot, moment, what, fallback) {
  bots.lastAi = Date.now(); bots.lastLine = Date.now();
  const gid = game?.id;
  let line = "";
  const lang = prefs.language === "hi" ? "Write it in Hindi, in Devanagari, keeping names and property names in English letters and amounts as $ figures."
    : prefs.language === "mixed" ? "Write it in Hinglish, Hindi and English mixed as typed in chats: the Hindi words in English letters, amounts as $ figures." : "Write it in English.";
  try {
    const out = await AI.chatJson({
      system: `You write what an AI player at a family Monopoly table says out loud, in its own voice: one short line in the first person, at most 14 words, witty and friendly, never mean, no emojis or hashtags. ${lang} Reply with JSON: {"line": "..."}`,
      user: JSON.stringify({ player: bot.name, style: B.levelOf(bot), moment, what_happened: what }),
      maxTokens: 80, model: AI.monitorModelFor(prefs.language), timeoutMs: 6000, temperature: 0.9, purpose: "banter"
    });
    line = cleanLine(out?.data?.line, 140).replace(/^["“]|["”]$/g, "");
  } catch (error) { console.warn("AI player's line:", error?.message || error); }
  if (!game || game.id !== gid || !game.players.some(p => p.id === bot.id)) return;
  showBotLine(bot, line || fallback, true);
  if (ui.tab === "play" && !ui.sheet) render();
}

/** Hand a seat to the AI at a level, or back to a person (level ""). */
function setBotSeat(id, level) {
  const p = game?.players.find(x => x.id === id);
  if (!p) return;
  if (run(level ? "hand the seat to the AI" : "take the seat back from the AI", g => E.setBot(g, id, level || null), { close: false })) {
    if (level) releaseSeat(id);
    toast(level ? `The app's AI plays ${p.name} now (${E.BOT_LEVELS[level].label.toLowerCase()}).` : `${p.name} is played by a person again.`);
  }
}

/** A remote player's voice sample, for telling voices apart: kept like the host's own samples, this session only. */
function remoteSample(msg) {
  const seat = seatOf(msg.from);
  if (!seat || seatTokens()[seat] !== msg.token) { notify(msg.from, "Pick your seat first, then record your voice."); return; }
  const name = E.nameOf(game, seat);
  table.samples = [...table.samples.filter(x => x.name !== name), { name, wav: msg.wav }].slice(-8);
  notify(msg.from, "The host's clerk has your voice sample.");
  toast(`Got ${name}'s voice sample from their device.`);
  if (ui.sheet?.type === "settings") render();
}

function liveEvent(kind, data) {
  if (live.status === "live") live.conn?.send({ t: "event", kind, at: Date.now(), ...data });
}

function liveView() {
  const sh = ui.sheet;
  return {
    tab: game ? ui.tab : "setup",
    sheet: sh && ["property", "player", "stock"].includes(sh.type) && sh.id ? { type: sh.type, id: String(sh.id) } : null,
    listening: Boolean(table.token),
    thinking: Boolean(ui.clerk.thinking)
  };
}

/** What players' devices may do at this table. devices: this host lets them join, take seats and make moves (R-30). */
const liveSettings = () => ({
  roll: prefs.liveRoll !== false, talk: prefs.liveTalk !== false,
  devices: true, seats: prefs.liveSeats === "open" ? "open" : "ask", moves: prefs.liveMoves === "ask" ? "ask" : "apply",
  language: prefs.language
});

/** Send the game to the room when it (or what the host is looking at) changed: at most four times a second. */
function liveSync(force = false) {
  if (live.status !== "live" || !live.conn?.connected) return;
  const key = JSON.stringify([liveView(), liveSettings()]);
  if (!force && live.sent?.game === game && live.sent.key === key) return;
  if (live.timer) return; // a send is already scheduled and will read the latest state
  live.timer = setTimeout(() => {
    live.timer = null;
    if (live.status !== "live" || !live.conn?.connected) return;
    const view = liveView();
    const settings = liveSettings();
    live.sent = { game, key: JSON.stringify([view, settings]) };
    live.lastSent = Date.now();
    const text = stateMessage(game, { v: VERSION, at: live.lastSent, view, settings });
    if (text) live.conn.send(text); else console.warn("Live table: the game is too large to share.");
  }, force ? 0 : Math.max(0, 250 - (Date.now() - live.lastSent)));
}

function endLive() {
  const conn = live.conn;
  live.conn = null;
  if (conn?.connected) conn.send({ t: "end" });
  conn?.close();
  clearTimeout(live.timer); live.timer = null;
  prefs.live = null; savePrefs(prefs);
  Object.assign(live, { status: "off", error: "", room: null, link: "", peers: [], sent: null });
  render();
}

function liveInfo() {
  return { status: live.status, error: live.error, code: live.room?.code || "", link: live.link, peers: live.peers, server: liveServer(), native: isNative(), hasDefault: Boolean(DEFAULT_LIVE_SERVER),
    grants: Object.fromEntries([...live.grants.keys()].map(peer => [peer, seatOf(peer)]).filter(([, seat]) => seat)) };
}

function tableInfo() {
  const settings = AI.aiSettings();
  return {
    listening: Boolean(table.token), state: listenState(), engine: table.engine, lines: table.lines.slice(-4), samples: table.samples.map(x => x.name),
    recording: table.recording, spend: AI.listeningSpend(), budget: settings.listenBudget, available: Boolean(pickEngine(settings.listenEngine)), engines: listenEngines()
  };
}

/* ------------------------------------------------------------------ helpers ------------------------------------------------------------------ */

/** Read a control in the open sheet (or anywhere), falling back to the sheet draft. */
function val(name) {
  const el = document.querySelector(`#sheet [name="${name}"]`) || document.querySelector(`[name="${name}"]`);
  if (el) return el.type === "checkbox" ? el.checked : el.value;
  return ui.sheet?.draft?.[name];
}
const n = v => (v === "" || v === null || v === undefined ? null : Number(String(v).replace(/[^0-9.\-]/g, "")));

function otherThan(id) { return E.activePlayers(game).find(p => p.id !== id)?.id; }

function openSheet(type, params = {}) {
  const draft = {};
  if (type === "filing" && game) {
    const current = E.currentPlayer(game).id;
    draft.kind = params.kind || "trade";
    draft.a = params.a || (params.b && params.b === current ? otherThan(current) : current);
    draft.b = params.b && params.b !== draft.a ? params.b : otherThan(draft.a);
    draft.givesA = []; draft.givesB = [];
    if (params.bShares) { draft.adding = { side: "b", type: "shares" }; draft["add-company"] = params.bShares; }
    if (params.aIssue) { draft.adding = { side: "a", type: "shares" }; draft["add-company"] = params.aIssue; draft["add-issue"] = true; }
    draft.company = params.company || current;
    draft.target = params.target || otherThan(current);
    draft.acquirer = draft.target === current ? otherThan(current) : current;
    draft.parties = [current];
  }
  ui.sheet = { type, ...params, draft };
  if (type === "settings") ui.keyStatus = null;
  render();
  if (type === "clerk") scrollChat();
}

function confirmSheet(title, text, action, { confirm = "Confirm", danger = false, data = {} } = {}) {
  ui.sheet = { type: "confirm", title, text, action, confirm, danger, data, draft: {} };
  render();
}

function buildAsset(side) {
  const d = ui.sheet.draft;
  const giver = side === "a" ? d.a : d.b;
  const type = d.adding?.type;
  if (type === "cash") return { type, amount: n(val("add-amount")) };
  if (type === "property") {
    const id = val("add-property");
    if (!id) throw new E.GameError("There is no deed to add.");
    const held = E.prop(game, id).owners.find(o => o.id === giver)?.pct || 100;
    return { type, propertyId: id, pct: Math.min(held, n(val("add-pct")) || held) };
  }
  if (type === "shares") return { type, companyId: val("add-company"), shares: n(val("add-shares")), issue: Boolean(val("add-issue")) && val("add-company") === giver };
  return { type: "jail_card", qty: 1 };
}

function fileFromDraft(g) {
  const d = ui.sheet.draft;
  switch (d.kind) {
    case "trade": return E.fileTrade(g, { proposerId: d.a, counterpartyId: d.b, gives: { [d.a]: d.givesA, [d.b]: d.givesB }, terms: val("terms") });
    case "contract": return E.fileContract(g, { parties: d.parties, title: val("title"), terms: val("terms") });
    case "policy": return E.filePolicy(g, { companyId: d.company, title: val("title"), terms: val("terms") });
    case "merger": return E.fileMerger(g, { acquirerId: d.acquirer, targetId: d.target });
    default: throw new E.GameError("Choose what to file.");
  }
}

function endTurnNow() {
  const before = game.round;
  ui.realDice = null; ui.cardAmount = "";
  if (run("end turn", g => E.endTurn(g), { fx: "turn" })) {
    window.scrollTo({ top: 0, behavior: "smooth" });
    const news = [];
    if (game.round > before) {
      const settled = game.filings.filter(f => f.settledRound === game.round && ["settled", "active"].includes(f.status) && f.kind !== "contract");
      if (settled.length) news.push(`${settled.map(f => `“${f.title}”`).join(", ")} settled`);
      if (E.openDues(game).some(d => d.kind === "tax" && d.round === game.round)) news.push("Tax Day bills are due");
      if (game.loans.some(l => l.status === "delinquent" && l.dueRound === game.round - 1)) news.push("a bank loan is overdue");
    }
    const stalled = game.filings.filter(f => f.status === "stalled");
    if (stalled.length && game.round > before) news.push(`${stalled.length} filing${stalled.length > 1 ? "s" : ""} stalled`);
    if (news.length) toast(`Round ${game.round}: ${news.join(" · ")}.`, { ms: 6000 });
    if (game.ended) render();
  }
}

/* ------------------------------------------------------------------ actions ------------------------------------------------------------------ */

const actions = {
  tab: d => { ui.tab = d.id; ui.sheet = null; window.scrollTo(0, 0); render(); },
  goto: d => { ui.tab = d.tab; ui.focus = d.focus || null; ui.sheet = null; render(); if (d.focus) requestAnimationFrame(() => ($(`filing-${d.focus}`) || $(`auction-${d.focus}`))?.scrollIntoView({ behavior: "smooth", block: "center" })); },
  "open-sheet": d => { const { sheet, ...rest } = d; openSheet(sheet, rest); },
  "close-sheet": () => { ui.sheet = null; if (voiceSession) voiceSession.stop(); render(); },
  "set-draft": d => { ui.sheet.draft[d.name] = d.value; render(); },
  undo: doUndo,

  // setup
  "setup-add": () => { if (ui.setup.names.length < E.MAX_PLAYERS) { ui.setup.names.push(""); ui.setup.bots.push(""); } render(); document.querySelector(`[name="setup-name-${ui.setup.names.length - 1}"]`)?.focus(); },
  "setup-add-bot": () => { if (ui.setup.names.length < E.MAX_PLAYERS) { ui.setup.names.push(""); ui.setup.bots.push("normal"); } haptic("light"); render(); },
  "setup-remove": d => { if (ui.setup.names.length > E.MIN_PLAYERS) { ui.setup.names.splice(Number(d.index), 1); ui.setup.bots.splice(Number(d.index), 1); } render(); },
  "setup-bot": d => { const i = Number(d.index); ui.setup.bots[i] = ui.setup.bots[i] ? "" : "normal"; haptic("light"); render(); },
  "setup-count": d => {
    const names = ui.setup.names;
    if (Number(d.delta) > 0 && names.length < E.MAX_PLAYERS) { names.push(""); ui.setup.bots.push(""); }
    if (Number(d.delta) < 0 && names.length > E.MIN_PLAYERS) { names.pop(); ui.setup.bots.pop(); }
    haptic("light"); render();
  },
  "start-game": () => {
    try {
      // A blank row plays under its placeholder name, so the count on screen is the count in the game.
      const names = B.seatNames(ui.setup.names, ui.setup.bots);
      const next = E.createGame(names, { bots: ui.setup.names.map((_, i) => ui.setup.bots?.[i] || null), startingCash: ui.setup.startingCash, regulator: ui.setup.regulator, freeParking: ui.setup.freeParking, potShare: ui.setup.potShare ?? 0.5, jackpotTax: ui.setup.jackpotTax, breakingNews: ui.setup.breakingNews });
      prefs.lastNames = ui.setup.names.map(x => x.trim()); prefs.lastBots = ui.setup.names.map((_, i) => ui.setup.bots?.[i] || ""); savePrefs(prefs);
      undo = []; game = null;
      resetTable(); resetBots();
      commit(next, "start", { undoable: false });
      seatJoiners();
      ui.tab = "play";
      sound("turn"); haptic("success");
      render();
    } catch (error) { failed(error); }
  },
  import: () => $("import-file").click(),
  "import-confirm": () => { const next = ui.pendingImport; ui.pendingImport = null; if (!next) return; undo = []; game = null; resetTable(); resetBots(); commit(next, "import", { undoable: false }); seatJoiners(); ui.sheet = null; ui.tab = "play"; toast(`Loaded “${next.name}”, round ${next.round}.`); render(); },
  export: async () => {
    if (!game) return;
    try {
      const how = await shareFile(`boardroom-chaos-round-${game.round}.json`, E.exportGame(game));
      if (how === "downloaded") toast("Saved game downloaded.");
    } catch (error) { toast(`Could not export the game: ${error.message || error}`, { kind: "warn" }); }
  },
  "add-player": () => {
    const level = ui.sheet?.draft?.["new-bot"] || "";
    const name = String(val("new-name") || "").trim() || (level ? B.botName(game.players.length, game.players.map(p => p.name)) : "");
    if (run("add player", g => E.addPlayer(g, name, { bot: level || null }), { fx: "turn" })) {
      const p = game.players[game.players.length - 1];
      toast(`${p.name} joined${level ? " as an AI player" : ""} with ${E.money(game.settings.startingCash)} and lists ${p.ticker}.`);
    }
  },
  "bot-seat": d => setBotSeat(d.id, d.level || ""),
  "bots-pause": () => { pauseBots("paused by the host"); toast("The AI players are paused. Tap the robot to let them play on."); render(); },
  "bots-resume": () => { resumeBots(); toast("The AI players play on."); },
  "confirm-new": () => confirmSheet("Start a new game?", "The current game will be closed. Export it first if you want to keep the record.", "new-game", { confirm: "New game", danger: true }),
  "new-game": () => { stopTableListening(); game = null; undo = []; persist(); resetTable(); resetBots(); ui.setup = freshSetup(); ui.sheet = null; ui.tab = "play"; keepAwake(false); render(); },
  "confirm-end": () => confirmSheet("End the game now?", "The highest net worth wins. You can still review the board afterwards.", "end-game", { confirm: "End game" }),
  "end-game": () => run("end game", g => E.endGame(g), { fx: "jackpot" }),
  "review-ended": () => { ui.reviewEnded = true; render(); },

  // turn
  // The app's dice come from the table's own draws (R-06): undo and roll again gives the same dice.
  roll: () => { ui.rollFx = true; ui.realDice = null; run("roll", g => E.rollTableDice(g), { fx: "dice" }); ui.rollFx = false; },
  "toggle-real-dice": () => { ui.realDice = ui.realDice ? null : [0, 0]; render(); },
  "pick-die": d => { ui.realDice[Number(d.die)] = Number(d.n); haptic("light"); render(); },
  "roll-real": () => { const [a, b] = ui.realDice || []; if (!a || !b) return; ui.realDice = null; run("roll", g => E.rollDice(g, a, b), { fx: "dice" }); },
  "pay-bail": d => run("bail", g => E.payBail(g, d.id || g.turn.playerId), { fx: "cash", close: false }),
  "use-jail-card": () => run("jail card", g => E.useJailCard(g, g.turn.playerId)),
  "go-to-jail": d => run("go to jail", g => E.goToJail(g, d.id)),
  "buy-landing": () => run("buy", g => E.buyProperty(g, g.turn.playerId, g.turn.landing.propertyId), { fx: "cash" }),
  waive: d => run(d.reason || "skip", g => E.waiveLanding(g, d.reason)),
  "pay-rent": d => run(d.pass ? "rent-free pass" : "rent", g => E.payLandingRent(g, { passId: d.pass || null }), { fx: d.pass ? "stamp" : "cash" }),
  "pay-tax": () => run("tax", g => E.payLandingTax(g), { fx: "cash" }),
  "collect-pot": d => run("jackpot", g => E.collectPot(g, d.id || g.turn.playerId), { fx: "jackpot" }),
  "card-amount": d => { ui.cardAmount = d.n; render(); },
  "card-mode": () => { ui.cardMode = ui.cardMode === "physical" ? "app" : "physical"; },
  "draw-card": () => run("card", g => E.drawCard(g), { fx: "stamp" }),
  card: d => {
    const amount = n(val("card-amount") ?? ui.cardAmount);
    if (["collect", "pay", "collect_each", "pay_each"].includes(d.type) && !(amount > 0)) { toast("Enter the amount on the card first.", { kind: "warn" }); document.querySelector('[name="card-amount"]')?.focus(); return; }
    const card = { type: d.type, amount, perHouse: n(d.house), perHotel: n(d.hotel), square: n(val("card-square")) };
    if (run("card", g => E.applyCard(g, card), { fx: ["collect", "collect_each"].includes(d.type) ? "cash" : "tap" })) { ui.cardAmount = ""; ui.cardMode = "physical"; }
  },
  "end-turn": () => {
    const t = game.turn, p = E.currentPlayer(game);
    if (t.landing && !t.landing.done) return confirmSheet("Skip this square?", `Nothing is recorded yet for ${esc(p.name)} on this square. End the turn anyway?`, "end-turn-force", { confirm: "End turn" });
    if (t.canRoll && !t.rolled) return confirmSheet("End without rolling?", `${esc(p.name)} has not rolled yet.`, "end-turn-force", { confirm: "End turn" });
    if (t.canRoll && t.rolled && !p.inJail) return confirmSheet("Doubles!", `${esc(p.name)} rolled doubles and may roll again.`, "end-turn-force", { confirm: "End turn anyway" });
    endTurnNow();
  },
  "end-turn-force": () => { ui.sheet = null; endTurnNow(); },

  // money and property
  transfer: () => run("payment", g => E.transfer(g, val("from"), val("to"), n(val("amount")), val("memo")), { fx: "cash" }),
  move: () => run("move", g => E.moveTo(g, val("player"), n(val("square")), { collectGo: val("collectGo") !== false })),
  buy: d => run("buy", g => E.buyProperty(g, val("buyer"), d.id, n(val("price"))), { fx: "cash" }),
  auction: d => run("auction", g => E.recordAuction(g, d.id, val("winner"), n(val("price"))), { fx: "cash" }),
  "bank-auction": d => {
    if (run("bank auction", g => E.openAuction(g, { sellerId: E.BANK, propertyId: d.id, mode: "public" }), { fx: "stamp" })) {
      ui.tab = "play";
      toast(`The bank's auction for ${E.prop(game, d.id).name} is open: bid on its card. ${botsHere().length ? "It closes a few seconds after the last bid." : "Tap Close on it when the bidding stops."}`);
      render();
    }
  },
  "open-auction": d => run("auction", g => E.openAuction(g, { sellerId: val("seller") || ui.sheet.draft.seller, propertyId: d.id, mode: ui.sheet.draft.mode || "public", reserve: n(val("reserve")) || 0 }), { fx: "stamp" }),
  "bid-step": d => { ui.bids[d.id] = { ...ui.bids[d.id], amount: d.amount }; render(); },
  bid: d => {
    const a = game.auctions.find(x => x.id === d.id);
    const draft = ui.bids[d.id] || {};
    const bidder = val(`bidder-${d.id}`) || draft.bidder;
    const amount = n(val(`bid-amount-${d.id}`) ?? draft.amount);
    if (!(amount > 0)) { toast("Enter a bid first.", { kind: "warn" }); return; }
    if (run("bid", g => E.placeBid(g, d.id, bidder, amount), { fx: "tap", close: false })) { ui.bids[d.id] = { bidder }; if (a) render(); }
  },
  "sealed-bid": d => {
    const bidder = ui.sheet.bidder || val("bidder") || ui.sheet.draft.bidder;
    if (run("sealed bid", g => E.placeBid(g, d.id, bidder, n(val("sealed"))), { fx: "stamp" })) toast(`${E.nameOf(game, bidder)}'s sealed bid is in.`);
  },
  "close-auction": d => {
    const a = game.auctions.find(x => x.id === d.id);
    if (!a) return;
    const deed = E.prop(game, a.propertyId), name = deed.name, top = E.highBid(a);
    // The bank's own auction pays the bank the whole price; an owner's pays the bank its fee (5% or 20%).
    const bank = a.sellerId === E.BANK, fee = E.auctionFee(a);
    const cut = bank ? " The price goes to the bank." : "";
    const interest = !bank && deed.mortgaged ? ` The buyer also pays the bank 10% mortgage interest.` : "";
    const text = !a.bids.length ? `Nobody has bid on ${esc(name)}: it stays with ${bank ? "the bank" : esc(E.nameOf(game, a.sellerId))}.`
      : a.mode === "public" ? `Sell ${esc(name)} to ${esc(E.nameOf(game, top.playerId))} for ${E.money(top.amount)}?${cut || ` The bank keeps ${E.money(Math.round(top.amount * fee))}.`}${interest}`
        : `Open the ${E.rankedBids(a).length} sealed bids and sell ${esc(name)} to the best one its bidder can pay?${cut || ` The bank keeps ${Math.round(fee * 100)}%.`}${interest}`;
    confirmSheet("Close the auction?", text, "close-auction-force", { confirm: a.bids.length ? "Sold!" : "Close", data: { id: a.id } });
  },
  "close-auction-force": d => run("auction", g => E.closeAuction(g, d.id), { fx: "stamp" }),
  "cancel-auction": d => run("call off auction", g => E.cancelAuction(g, d.id)),
  divest: d => run("forced sale", g => E.completeDivestiture(g, d.id, val("property"), val("winner"), n(val("price"))), { fx: "cash" }),
  mortgage: d => run(d.on ? "mortgage" : "unmortgage", g => E.setMortgage(g, d.id, Boolean(d.on)), { fx: "cash", close: false }),
  build: d => run(Number(d.delta) > 0 ? "build" : "sell building", g => E.changeBuildings(g, d.id, Number(d.delta)), { close: false }),
  "charge-rent": d => run("rent", g => E.payRent(g, val("visitor"), d.id, n(val("dice")) || 0), { fx: "cash" }),
  "trade-for": d => {
    const p = E.prop(game, d.id), owner = p.owners[0];
    const current = E.currentPlayer(game).id;
    openSheet("filing", { kind: "trade", b: owner.id, a: owner.id === current ? otherThan(current) : current });
    ui.sheet.draft.givesB = [{ type: "property", propertyId: d.id, pct: owner.pct }];
    render();
  },
  "take-loan": () => run("loan", g => E.takeLoan(g, val("borrower"), n(val("amount"))), { fx: "cash" }),
  "share-budget": d => { ui.sheet.draft.budget = d.amount; render(); },
  "sell-step": d => { ui.sheet.draft["sell-qty"] = d.amount; render(); },
  "sell-shares": d => {
    const q = E.sellQuote(game, d.id, n(val("sell-qty")));
    if (run("sell shares", g => E.sellShares(g, val("seller"), d.id, n(val("sell-qty"))), { fx: "cash", close: false })) { ui.sheet.draft["sell-qty"] = ""; toast(`Sold ${q.shares} ${game.stocks[d.id].ticker} share${q.shares === 1 ? "" : "s"} for ${E.money(q.proceeds)}.`); }
  },
  "buy-shares": d => {
    const q = E.shareQuote(game, d.id, n(val("budget")), val("buyer"));
    if (run("buy shares", g => E.buyShares(g, val("buyer"), d.id, n(val("budget"))), { fx: "cash", close: false })) toast(`Bought ${q.shares} ${game.stocks[d.id].ticker} share${q.shares === 1 ? "" : "s"} for ${E.money(q.cost)}.`);
  },
  "repay-loan": d => run("repay loan", g => E.repayLoan(g, d.id), { fx: "cash", close: false }),
  "pay-due": d => run("pay bill", g => E.payDue(g, d.id), { fx: "cash", close: false }),
  bankrupt: d => run("bankruptcy", g => E.declareBankruptcy(g, d.id, val("creditor")), { fx: "stamp" }),

  // filings
  "asset-type": d => { ui.sheet.draft.adding = { side: d.side, type: d.type }; render(); },
  "asset-cancel": () => { ui.sheet.draft.adding = null; render(); },
  "asset-add": d => {
    try {
      const asset = buildAsset(d.side);
      if (asset.type === "cash" && !(asset.amount > 0)) throw new E.GameError("Enter a cash amount.");
      if (asset.type === "shares" && !(asset.shares > 0)) throw new E.GameError("Enter how many shares.");
      ui.sheet.draft[d.side === "a" ? "givesA" : "givesB"].push(asset);
      for (const k of ["adding", "add-amount", "add-property", "add-pct", "add-shares", "add-issue"]) delete ui.sheet.draft[k];
      haptic("light"); render();
    } catch (error) { failed(error); }
  },
  "asset-remove": d => { ui.sheet.draft[d.side === "a" ? "givesA" : "givesB"].splice(Number(d.i), 1); render(); },
  "toggle-party": d => { const list = ui.sheet.draft.parties; const i = list.indexOf(d.id); if (i >= 0) list.splice(i, 1); else list.push(d.id); render(); },
  file: () => {
    if (run(`file ${ui.sheet.draft.kind}`, fileFromDraft, { fx: "stamp" })) {
      const f = game.filings[0];
      ui.tab = "deals"; ui.focus = f.id;
      const verdict = f.kind === "contract" ? "Contract filed — every party must sign." : { approved: "Regulator: approved.", conditional: "Regulator: approved with a condition.", rejected: "Regulator: rejected. The fee is not refunded." }[f.regulator?.outcome];
      toast(verdict, { kind: f.status === "rejected" ? "warn" : "info" });
      render();
      requestAnimationFrame(() => $(`filing-${f.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
    }
  },
  sign: d => run("sign", g => E.signFiling(g, d.id, d.party), { fx: "stamp" }),
  vote: d => run("vote", g => E.castVote(g, d.id, d.company, d.holder, d.choice)),
  withdraw: d => run("withdraw", g => E.withdrawFiling(g, d.id)),
  "local-condition": d => run("condition", g => E.setCondition(g, d.id, E.houseCondition(g, g.filings.find(f => f.id === d.id))), { fx: "stamp" }),
  "run-news": () => run("breaking news", g => E.breakingNews(g), { fx: "stamp" }),
  "contract-status": d => run(`mark ${d.status}`, g => E.setContractStatus(g, d.id, d.status)),
  "toggle-history": () => { ui.dealsHistory = !ui.dealsHistory; },

  // board and log
  "board-filter": d => { ui.boardFilter = d.id; render(); },
  "board-mode": d => { ui.boardMode = d.id; render(); },
  "log-tab": d => { ui.logTab = d.id; render(); },
  "add-note": () => { const text = val("note-text"); if (run("note", g => E.addNote(g, text))) { ui.noteDraft = ""; drawn.delete("view"); render(); toast("Note added."); } },
  appeal: d => run(`appeal ${d.outcome}`, g => E.appealRuling(g, d.id, d.outcome)),

  // clerk
  "clerk-example": d => { ui.clerk.draft = d.text; render(); document.querySelector('[name="clerk-text"]')?.focus(); },
  "toggle-action": d => { const m = ui.clerk.messages[Number(d.msg)]; m.selected[Number(d.k)] = !m.selected[Number(d.k)]; render(); },
  "clerk-dismiss": d => { const m = ui.clerk.messages[Number(d.msg)]; m.actions = []; m.text = m.text || "Dismissed."; render(); },
  "clerk-apply": d => { applyClerk(Number(d.msg)); },
  "clerk-record": d => { const m = ui.clerk.messages[Number(d.msg)]; if (run("ruling", g => E.recordRuling(g, m.ruling), { close: false, fx: "stamp" })) { m.recorded = true; render(); } },
  "clerk-mic": () => toggleVoice(),

  // listening to the table
  "heard-apply": d => applyHeard(d.id),
  "heard-dismiss": d => { ui.heard = ui.heard.filter(h => h.id !== Number(d.id)); refreshHeard(); },
  "listen-toggle": () => (table.token ? stopTableListening() : startTableListening()),
  "toggle-voices": () => { ui.voicesOpen = !ui.voicesOpen; },
  "voice-sample": d => recordVoiceSample(d.id),
  "voice-clear": () => { table.samples = []; render(); },
  "stop-speaking": () => stopSpeaking(),

  // live table
  "live-start": () => goLive(),
  "live-end": () => confirmSheet("End the live table?", "Everyone watching is disconnected and the link stops working. You can go live again with a new link.", "live-end-confirm", { confirm: "End it", danger: true }),
  "live-end-confirm": () => { ui.sheet = null; endLive(); toast("The live table has ended."); },
  "live-retry": () => { if (prefs.live) connectLive(prefs.live); else goLive(); },
  "live-copy": async () => { toast((await copyText(live.link)) ? "Link copied." : "Could not copy: select the link and copy it.", { kind: "info" }); },
  "live-share": async () => {
    const how = await shareLink("Join our Boardroom Chaos table", `Watch the game live (code ${live.room?.code || ""}):`, live.link);
    if (how === "copied") toast("Link copied."); else if (how === "failed") toast("Could not share: select the link and copy it.", { kind: "warn" });
  },
  "live-kick": d => {
    const seat = live.grants.get(d.id);
    // The device's seat token stops working too, so it can't come back into the seat without the host.
    if (seat && game) { delete seatTokens()[seat]; savePrefs(prefs); for (const [peer, s] of live.grants) if (s === seat) live.grants.delete(peer); }
    // Whatever it asked for goes with it.
    ui.remote.claims = ui.remote.claims.filter(c => c.id !== d.id);
    ui.remote.asks = ui.remote.asks.filter(a => a.peer !== d.id && a.seat !== seat);
    live.conn?.send({ t: "kick", id: d.id });
    renderHeard();
    toast("Removed from the live table.");
  },
  "remote-allow": d => { const c = ui.remote.claims.find(x => x.id === d.id); if (c && game) { grantSeat(c.id, c.seat); toast(`${E.nameOf(game, c.seat)} plays from their own device now.`); render(); } },
  "remote-deny": d => { const c = ui.remote.claims.find(x => x.id === d.id); ui.remote.claims = ui.remote.claims.filter(x => x.id !== d.id); if (c) direct(c.id, { t: "denied", seat: c.seat, text: "The host didn't let this device into that seat." }); renderHeard(); },
  "remote-apply": d => {
    const a = ui.remote.asks.find(x => x.key === d.key);
    ui.remote.asks = ui.remote.asks.filter(x => x.key !== d.key);
    // The move is checked again against the game as it is now, from a device still in that seat.
    if (a && game && seatOf(a.peer) === a.seat) applyRemote(a.peer, a.id, a.seat, a.move);
    else { if (a) toast("That device isn't in the seat any more."); renderHeard(); }
  },
  "remote-refuse": d => { const a = ui.remote.asks.find(x => x.key === d.key); ui.remote.asks = ui.remote.asks.filter(x => x.key !== d.key); if (a) direct(a.peer, { t: "done", id: a.id, ok: false, text: "The host said no to that move." }); renderHeard(); },
  "live-server-save": () => {
    const text = String(val("live-server") || "").trim();
    try {
      prefs.liveServer = text ? normalizeServer(text) : "";
      savePrefs(prefs);
      if (ui.sheet?.draft) ui.sheet.draft["live-server"] = prefs.liveServer;
      toast(text ? `Live server set to ${prefs.liveServer}.` : "Live server reset to the default.");
      render();
    } catch (error) { toast(error.message, { kind: "warn" }); }
  },

  // settings
  "ai-save-key": async () => {
    const key = String(val("ai-key") || "").trim();
    if (!key) { toast("Paste a key first.", { kind: "warn" }); return; }
    if (!/^sk-or-/.test(key)) { toast("That does not look like an OpenRouter key (sk-or-…).", { kind: "warn" }); return; }
    AI.saveAiSettings({ apiKey: key });
    ui.sheet.draft["ai-key"] = "";
    await actions["ai-test"]();
  },
  "ai-test": async () => {
    ui.keyStatus = { ok: true, text: "Checking…" }; render();
    try {
      const info = await AI.testKey();
      const credit = info.remaining !== null ? ` · ${typeof info.remaining === "number" ? `$${info.remaining.toFixed(2)} left` : ""}` : info.usage !== null ? ` · $${Number(info.usage).toFixed(2)} used so far` : "";
      ui.keyStatus = { ok: true, text: `Key works (${info.label})${credit}.` };
    } catch (error) { ui.keyStatus = { ok: false, text: error.message }; }
    render();
  },
  "ai-forget": () => { AI.forgetKey(); ui.keyStatus = { ok: true, text: "Key removed from this device." }; render(); }
};

const changes = {
  "ai-remember": el => AI.saveAiSettings({ rememberKey: el.checked }),
  "ai-model": el => AI.saveAiSettings({ model: el.value }),
  "ai-monitor-model": el => AI.saveAiSettings({ monitorModel: el.value }),
  "ai-voice": el => AI.saveAiSettings({ voice: el.value }),
  "ai-listen-engine": el => AI.saveAiSettings({ listenEngine: el.value }),
  "ai-listen-budget": el => AI.saveAiSettings({ listenBudget: Number(el.value) }),
  "ai-headlines": el => AI.saveAiSettings({ headlines: el.checked }),
  "game-rule": el => { run(`${E.GAME_RULES[el.dataset.rule] || "rule"} ${el.checked ? "on" : "off"}`, g => E.setGameRule(g, el.dataset.rule, el.checked), { close: false }); },
  "pot-share": el => { run("Free Parking share", g => E.setPotShare(g, Number(el.value)), { close: false }); },
  "pref-speakClerk": el => { prefs.speakClerk = ["voice", "always", "off"].includes(el.value) ? el.value : "voice"; },
  // Listening starts again in the new language; players' devices follow with the next sync.
  "pref-language": el => {
    prefs.language = L.languageId(el.value);
    if (table.token) { stopTableListening(); startTableListening(); }
  },
  "pref-announce": el => { prefs.announce = el.checked; if (el.checked) say("I'll announce rolls, purchases and rent."); },
  "pref-botSpeed": el => { prefs.botSpeed = Object.hasOwn(B.SPEEDS, el.value) ? el.value : "normal"; },
  "pref-botTalk": el => { prefs.botTalk = ["off", "quips", "ai"].includes(el.value) ? el.value : "quips"; },
  "pref-liveRoll": el => { prefs.liveRoll = el.checked; },
  "pref-liveSeats": el => { prefs.liveSeats = el.value === "open" ? "open" : "ask"; },
  "pref-liveMoves": el => { prefs.liveMoves = el.value === "ask" ? "ask" : "apply"; },
  "pref-liveTalk": el => { prefs.liveTalk = el.checked; },
  "listen-switch": el => (el.checked ? startTableListening() : stopTableListening()),
  "pref-sound": el => { prefs.sound = el.checked; },
  "pref-haptics": el => { prefs.haptics = el.checked; },
  "pref-keepAwake": el => { prefs.keepAwake = el.checked; keepAwake(el.checked && game && !game.ended); }
};

/* ------------------------------------------------------------------ events ------------------------------------------------------------------ */

document.addEventListener("click", event => {
  const el = event.target.closest("[data-act]");
  if (!el || el.disabled) return;
  if (el.tagName === "SUMMARY") { actions[el.dataset.act]?.(el.dataset); return; }
  if (el.type === "checkbox" && el.dataset.act === "toggle-action") { event.preventDefault(); }
  const handler = actions[el.dataset.act];
  if (!handler) return;
  event.preventDefault();
  const { act, ...data } = el.dataset;
  Promise.resolve(handler(data)).catch(failed);
});

// Typing updates drafts without re-rendering; choosing (select, checkbox) re-renders dependent controls.
const REFILTER = new Set(["a", "b", "acquirer", "target", "add-company", "from", "to", "player", "buyer", "seller", "bidder", "kind"]);
document.addEventListener("input", event => {
  const el = event.target;
  const name = el.name;
  if (!name) return;
  if (name === "clerk-text") { ui.clerk.draft = el.value; autosize(el); return; }
  if (name === "card-amount") { ui.cardAmount = el.value; return; }
  if (name.startsWith("bid-amount-")) { const id = name.slice(11); ui.bids[id] = { ...ui.bids[id], amount: el.value }; return; }
  if (name === "log-query") { ui.logQuery = el.value; render(); return; }
  if (name === "note-text") { ui.noteDraft = el.value; return; }
  if (name.startsWith("setup-name-")) { ui.setup.names[Number(name.slice(11))] = el.value; return; }
  if (ui.sheet && el.closest("#sheet")) {
    ui.sheet.draft[name] = el.type === "checkbox" ? el.checked : el.value;
    if (ui.sheet.type === "loan" && name === "amount") { const preview = $("loan-preview"); if (preview) preview.innerHTML = loanPreview(game, el.value); }
    if (ui.sheet.type === "stock" && name === "budget") { const preview = $("share-preview"); if (preview) preview.innerHTML = sharePreview(game, ui.sheet.id, el.value, ui.sheet.draft.buyer); }
    if (ui.sheet.type === "stock" && name === "sell-qty") { const preview = $("sell-preview"); if (preview) preview.innerHTML = sellPreview(game, ui.sheet.id, ui.sheet.draft.seller, el.value); }
  }
});

document.addEventListener("change", event => {
  const el = event.target;
  if (el.dataset.change) { changes[el.dataset.change]?.(el); savePrefs(prefs); configureFeedback(prefs); render(); return; }
  const name = el.name;
  if (!name) return;
  if (name === "setup-cash") { ui.setup.startingCash = Number(el.value); return; }
  if (name === "setup-regulator") { ui.setup.regulator = el.value; render(); return; }
  if (name.startsWith("setup-bot-level-")) { ui.setup.bots[Number(name.slice(16))] = Object.hasOwn(E.BOT_LEVELS, el.value) ? el.value : "normal"; render(); return; }
  if (name === "player-bot-level") { const id = ui.sheet?.id; if (id && Object.hasOwn(E.BOT_LEVELS, el.value) && E.isBot(game?.players.find(p => p.id === id))) setBotSeat(id, el.value); return; }
  if (name === "setup-parking") { ui.setup.freeParking = el.checked; render(); return; }
  if (name === "setup-pot-share") { ui.setup.potShare = Number(el.value); return; }
  if (name === "setup-jackpot-tax") { ui.setup.jackpotTax = el.checked; return; }
  if (name === "setup-breaking-news") { ui.setup.breakingNews = el.checked; return; }
  if (name === "card-square") { ui.cardSquare = Number(el.value); return; }
  if (name.startsWith("bidder-") && !el.closest("#sheet")) { const id = name.slice(7); ui.bids[id] = { ...ui.bids[id], bidder: el.value }; render(); return; }
  // The bidder chosen on an auction card, in the page or a sheet: kept, so a redraw doesn't put the bid in someone else's name.
  if (name.startsWith("bidder-")) { const id = name.slice(7); ui.bids[id] = { ...ui.bids[id], bidder: el.value }; }
  if (!ui.sheet || !el.closest("#sheet")) return;
  const d = ui.sheet.draft;
  d[name] = el.type === "checkbox" ? el.checked : el.value;
  if (name === "auction-mode") { d.mode = el.value; render(); return; }
  if (name === "a") { d.givesA = []; if (d.b === d.a) { d.b = otherThan(d.a); d.givesB = []; } d.adding = null; }
  if (name === "b") { d.givesB = []; d.adding = null; }
  if (name === "acquirer" && d.target === d.acquirer) d.target = otherThan(d.acquirer);
  // Never re-render for text fields here: a blur-triggered render would swap out the button being tapped.
  if (REFILTER.has(name) || el.tagName === "SELECT" || el.type === "checkbox") render();
});

document.addEventListener("submit", event => {
  const form = event.target;
  if (form.dataset.form !== "clerk") return;
  event.preventDefault();
  clerkSend(form.querySelector("textarea").value, { typed: true });
});

document.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && event.target.name === "clerk-text") { event.preventDefault(); clerkSend(event.target.value, { typed: true }); }
  if (event.key === "Enter" && event.target.name === "live-server") { event.preventDefault(); actions[live.status === "off" || live.status === "failed" ? "live-start" : "live-server-save"](); }
  if (event.key === "Enter" && event.target.name === "new-name") { event.preventDefault(); actions["add-player"](); }
  if (event.key === "Escape" && ui.sheet) actions["close-sheet"]();
  if ((event.ctrlKey || event.metaKey) && event.key === "z" && !/INPUT|TEXTAREA/.test(event.target.tagName)) { event.preventDefault(); doUndo(); }
});

$("import-file")?.addEventListener("change", async event => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  try {
    const next = E.importGame(await file.text());
    ui.pendingImport = next;
    if (game) confirmSheet("Replace the current game?", `Load “${esc(next.name)}” (round ${next.round}, ${next.players.map(p => esc(p.name)).join(", ")})? The current game will be closed.`, "import-confirm", { confirm: "Load it", danger: true });
    else actions["import-confirm"]();
  } catch (error) { failed(error); }
});

function autosize(el) { el.style.height = "auto"; el.style.height = `${Math.min(140, el.scrollHeight)}px`; }

/* ------------------------------------------------------------------ rendering ------------------------------------------------------------------ */

function topBar() {
  const last = undo[undo.length - 1];
  return `<div class="brand">${icon("coins")}<div><b>${game ? esc(game.name) : "Boardroom Chaos"}</b>${game ? `<small>Round ${game.round}${game.ended ? " · final" : ""}</small>` : ""}</div></div>
    <div class="top-actions">
      ${game ? `<button type="button" class="btn icon ghost" data-act="undo" aria-label="Undo${last ? `: ${esc(last.label)}` : ""}" title="${last ? `Undo ${esc(last.label)}` : "Nothing to undo"}"${last ? "" : " disabled"}>${icon("undo")}</button>` : ""}
      ${game && !game.ended ? `<button type="button" class="btn icon ghost clerk-btn" data-listen="${listenState()}" data-act="open-sheet" data-sheet="clerk" aria-label="Ask the clerk${table.token ? " (listening to the table)" : ""}">${icon("spark")}</button>` : ""}
      ${botButton()}
      ${liveButton()}
      <button type="button" class="btn icon ghost" data-act="open-sheet" data-sheet="settings" aria-label="Settings">${icon("gear")}</button>
    </div>`;
}

/** With AI players at the table: pause them, or let them play on. */
function botButton() {
  if (!botsHere().length) return "";
  const label = bots.paused ? "Let the AI players play on" : "Pause the AI players";
  return `<button type="button" class="btn icon ghost bot-btn${bots.paused ? " paused" : ""}" data-act="${bots.paused ? "bots-resume" : "bots-pause"}" aria-label="${label}" title="${label}">${icon("bot")}${bots.paused ? `<b class="live-count">${icon("pause", "xs")}</b>` : ""}</button>`;
}

function liveButton() {
  const on = live.status !== "off";
  const label = on ? `Live table: ${live.status === "live" ? `${live.peers.length} watching` : live.status}` : "Go live";
  return `<button type="button" class="btn icon ghost live-btn${on ? ` live-on ${live.status}` : ""}" data-act="open-sheet" data-sheet="live" aria-label="${esc(label)}" title="${esc(label)}">${icon("live")}${on ? `<b class="live-count">${live.status === "live" ? live.peers.length : "!"}</b>` : ""}</button>`;
}

function tabBar() {
  if (!game || (game.ended && !ui.reviewEnded)) return "";
  const open = game.filings.filter(f => f.status === "awaiting_signatures" || f.status === "stalled").length;
  const alerts = E.openDues(game).length + game.reviews.filter(r => r.status === "auction_due").length;
  const tabs = [["play", "dice", "Play", alerts], ["deals", "deals", "Deals", open], ["market", "market", "Market", 0], ["board", "board", "Board", 0], ["log", "log", "Record", 0]];
  return tabs.map(([id, ic, label, badge]) => `<button type="button" class="${ui.tab === id ? "on" : ""}" data-act="tab" data-id="${id}" aria-label="${label}">${icon(ic)}<span>${label}</span>${badge ? `<b class="badge">${badge}</b>` : ""}</button>`).join("");
}

function mainView() {
  if (!game) return setupView(ui, { hasKey: AI.aiReady(), live: live.status === "live" });
  if (game.ended && !ui.reviewEnded) return endView(game);
  switch (ui.tab) {
    case "deals": return dealsView(game, ui);
    case "market": return marketView(game);
    case "board": return boardView(game, ui);
    case "log": return logView(game, ui);
    default: return game.ended ? `<div class="card ended-banner">${icon("trophy")} The game is over. ${`<button type="button" class="btn sm" data-act="tab" data-id="market">Standings</button>`}</div>` : playView(game, ui);
  }
}

function renderHeard() {
  paint("heard", remoteCards(game, ui.remote) + heardTray(game, ui.heard, table.caption), personsOwn());
}
/** Heard proposals changed: the clerk shows them while it is open, the floating tray otherwise. */
function refreshHeard() { if (ui.sheet?.type === "clerk") render(); else renderHeard(); }

function renderToast() {
  const t = ui.toast;
  paint("toast", t ? `<div class="toast ${t.kind}" role="status">${esc(t.text)}${t.action ? `<button type="button" class="btn sm" data-act="${t.action.act}"${Object.entries(t.action.data || {}).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>${esc(t.action.label)}</button>` : ""}</div>` : "", true);
}

/**
 * With many players the strip scrolls sideways: a redrawn strip keeps its position, and comes to the player
 * up only when the turn passes (someone looking along the strip isn't pulled back on every move).
 */
let stripTurn = "";
function keepStripInView(previous, redrawn) {
  const strip = document.querySelector(".strip");
  if (!strip) return;
  if (redrawn) strip.scrollLeft = previous;
  const turn = game ? `${game.id}:${game.round}:${game.turn.playerId}` : "";
  if (turn === stripTurn) return;
  stripTurn = turn;
  const current = strip.querySelector(".pchip.current");
  if (!current) return;
  const box = strip.getBoundingClientRect(), chip = current.getBoundingClientRect();
  if (chip.left < box.left || chip.right > box.right) strip.scrollLeft = Math.max(0, strip.scrollLeft + chip.left - box.left - 12);
}

/*
 * Drawing without getting in the way. AI players and devices change the game every second or so, and each
 * change draws the screen again: a part is redrawn only when its HTML changed (or a control in it was used
 * since), never while a finger or the mouse is down (the tap would land on a replaced button), and, for a
 * change the person didn't make, not while they are in a menu or typing in that part. It catches up as
 * soon as they let go.
 */
const drawn = new Map();
let pointerHeld = false, deferred = false, catchUpTimer = null;
/** A render inside a person's own input event (a tap, a key, a choice): theirs, so it may redraw what they're using. */
const personsOwn = () => { const type = globalThis.event?.type; return Boolean(type) && /^(click|input|change|submit|keydown|keyup|pointerup)$/.test(type); };
function catchUp(ms) {
  if (!deferred || catchUpTimer) return;
  catchUpTimer = setTimeout(() => { catchUpTimer = null; if (deferred && !pointerHeld) render(); }, ms);
}
document.addEventListener("pointerdown", () => { pointerHeld = true; }, true);
for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, () => { pointerHeld = false; catchUp(120); }, true);
// Moving off a field catches up a moment later, after the tap that moved focus has landed.
document.addEventListener("focusout", () => catchUp(180), true);
// A control used since its part was drawn: the next render draws that part again, even with the same HTML.
for (const type of ["input", "change"]) document.addEventListener(type, event => { const box = event.target?.closest?.("#top, #view, #tabs, #sheet, #heard"); if (box) drawn.delete(box.id); }, true);

const TYPING = new Set(["text", "search", "number", "tel", "email", "url", "password", ""]);
/** A control the person is using in `box` that a redraw would close or interrupt. */
function inUse(box) {
  const el = document.activeElement;
  if (!el || el === document.body || !box.contains(el)) return false;
  if (el.tagName === "SELECT") return true;
  // The clerk's composer stays live (its draft is kept): the reply has to show while it keeps focus.
  if (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && TYPING.has(el.type))) return el.name !== "clerk-text";
  return false;
}
/** Draw `html` in the part `id` when it changed; false when nothing was drawn. */
function paint(id, html, own) {
  const box = $(id);
  if (!box || drawn.get(id) === html) return false;
  if (!own && inUse(box)) { deferred = true; return false; }
  box.innerHTML = html;
  drawn.set(id, html);
  return true;
}

let lastSheetKey = null;
function render() {
  const own = personsOwn();
  if (pointerHeld && !own) { deferred = true; liveSync(); return; }
  deferred = false;
  const active = document.activeElement;
  const focusName = active?.name && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") ? active.name : null;
  const focusBox = focusName ? active.closest("#view, #sheet, #top")?.id : null;
  const selection = focusName && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  const sheetKey = ui.sheet ? `${ui.sheet.type}:${ui.sheet.id || ""}` : null;
  const sheetScroll = sheetKey === lastSheetKey ? document.querySelector("#sheet .sheet-body")?.scrollTop : 0;
  const chatBefore = $("chat");
  const chatAtEnd = !chatBefore || chatBefore.scrollHeight - chatBefore.scrollTop - chatBefore.clientHeight < 40;
  const chatTop = chatBefore?.scrollTop || 0;
  const stripScroll = document.querySelector(".strip")?.scrollLeft || 0;

  // A new line from an AI player animates in once, not on every render after.
  ui.bots = { paused: bots.paused, why: bots.why, said: bots.said, fresh: Boolean(bots.said && !bots.said.drawn), speed: prefs.botSpeed || "normal" };
  const top = paint("top", topBar(), own);
  const view = paint("view", mainView(), own);
  if (view && bots.said) bots.said.drawn = true;
  $("view").className = `view tab-${game ? ui.tab : "setup"}`;
  const tabs = tabBar();
  paint("tabs", tabs, own);
  const sheet = paint("sheet", ui.sheet ? renderSheet(game, ui, { hasKey: AI.aiReady(), canVoice: canListen(AI.aiSettings().voice) || Boolean(table.token), prefs, version: VERSION, live: liveInfo(), table: tableInfo(), canSpeak: canSpeak() }) : "", own);
  // What is drawn decides the page's state: a sheet still on screen (its redraw waits) keeps it open.
  document.body.classList.toggle("sheet-open", Boolean($("sheet").firstElementChild));
  document.body.classList.toggle("no-tabs", !tabs);
  renderToast();
  renderHeard();
  paintListenState();
  liveSync();

  if (sheet) {
    // The same sheet drawn again (an update arrived) stays put: no slide-up, same scroll, the chat where it was.
    if (sheetKey && sheetKey === lastSheetKey) for (const el of document.querySelectorAll("#sheet .sheet, #sheet .backdrop")) el.classList.add("still");
    const body = document.querySelector("#sheet .sheet-body");
    if (body && sheetScroll) body.scrollTop = sheetScroll;
    const chat = $("chat");
    if (chat) chat.scrollTop = chatAtEnd ? chat.scrollHeight : chatTop;
    lastSheetKey = sheetKey;
  }
  keepStripInView(stripScroll, view);
  // Focus goes back to the field it was in, in the same part of the screen (a sheet and the page can share a name).
  if (focusName && ((focusBox === "view" && view) || (focusBox === "sheet" && sheet) || (focusBox === "top" && top))) {
    const el = $(focusBox)?.querySelector(`[name="${focusName}"]`);
    if (el) { el.focus({ preventScroll: true }); if (selection && el.setSelectionRange) try { el.setSelectionRange(...selection); } catch { /* not a text input */ } }
  }
  const composer = document.querySelector('[name="clerk-text"]');
  if (composer) autosize(composer);
  wakeBots();
}

/* ------------------------------------------------------------------ boot ------------------------------------------------------------------ */

initNative({
  onBack: () => {
    if (ui.sheet) { actions["close-sheet"](); return true; }
    if (game && ui.tab !== "play") { ui.tab = "play"; render(); return true; }
    return false;
  },
  onResume: () => { if (game) keepAwake(prefs.keepAwake && !game.ended); live.conn?.wake(); }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (game) keepAwake(prefs.keepAwake && !game.ended);
  live.conn?.wake(); // a phone browser may have dropped the socket while the tab was hidden
});

if (isNative()) $("import-file")?.removeAttribute("accept"); // Android's picker greys out .json files saved by other apps.
if (!game && isNative()) loadNativeBackup().then(saved => { if (saved && !game) { game = saved; undo = []; persist(); afterCommit(); render(); } });
if (!isNative() && "serviceWorker" in navigator && location.protocol.startsWith("http")) {
  const registerWorker = () => navigator.serviceWorker.register("./sw.js").catch(() => {});
  if (document.readyState === "complete") registerWorker(); else window.addEventListener("load", registerWorker);
}

if (game) afterCommit();
// A live table survives restarts: reconnect with the same code so viewers' links keep working.
if (prefs.live && isRoomCode(prefs.live.code)) connectLive(prefs.live);
render();
globalThis.__boardroom = { get game() { return game; }, ui, VERSION, get live() { return { ...liveInfo(), room: live.room }; }, hear: line => heardLine({ source: "table", ...line }) };
