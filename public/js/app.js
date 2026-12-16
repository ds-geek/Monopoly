/**
 * Boardroom Chaos app controller: holds the game, turns taps into engine actions (one undo step
 * each), runs the AI side-jobs (regulator conditions, headlines, the clerk) and renders.
 */
import * as E from "./engine.js";
import * as C from "./clerk.js";
import * as AI from "./ai.js";
import { loadGame, loadNativeBackup, loadUndo, saveGame, loadPrefs, savePrefs, UNDO_LIMIT } from "./store.js";
import { haptic, sound, keepAwake, initNative, isNative, shareFile, configureFeedback } from "./native.js";
import { listen, canListen } from "./speech.js";
import { setupView, playView, dealsView, marketView, boardView, logView, endView } from "./views.js";
import { renderSheet, loanPreview } from "./sheets.js";
import { icon, esc } from "./ui.js";

export const VERSION = "2.1.0";

let game = loadGame();
let undo = game ? loadUndo() : [];
let prefs = loadPrefs();
configureFeedback(prefs);

const freshSetup = () => {
  const last = Array.isArray(prefs.lastNames) ? prefs.lastNames.map(x => String(x ?? "").slice(0, 20)) : [];
  const names = last.length >= E.MIN_PLAYERS && last.length <= E.MAX_PLAYERS ? last : ["", "", "", ""];
  return { names, startingCash: 1500, regulator: "classic", freeParking: true };
};

const ui = {
  tab: "play", sheet: null, setup: freshSetup(), realDice: null, rollFx: false, cardAmount: "", cardSquare: 0,
  clerk: { messages: [], draft: "", thinking: false, voice: "idle" }, toast: null, focus: null,
  boardFilter: "all", logTab: "ledger", logQuery: "", keyStatus: null, reviewEnded: false, dealsHistory: false, pendingImport: null
};

const $ = id => document.getElementById(id);
const pendingConditions = new Set();
const pendingHeadlines = new Set();
let voiceSession = null;

/* ------------------------------------------------------------------ state changes ------------------------------------------------------------------ */

function persist() { saveGame(game, undo); }

/** A fresh table: drop messages and toasts that belong to the previous game. */
function resetTable() {
  ui.clerk.messages = []; ui.realDice = null; ui.cardAmount = ""; ui.focus = null; ui.reviewEnded = false; ui.dealsHistory = false;
  ui.toast = null; clearTimeout(toastTimer);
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
  game = next;
  persist();
  afterCommit();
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
  toast(`Undid: ${step.label}`);
  render();
}

/* ------------------------------------------------------------------ AI side jobs ------------------------------------------------------------------ */

function afterCommit() {
  if (!game) return;
  for (const f of game.filings.filter(x => x.status === "awaiting_condition")) {
    if (pendingConditions.has(f.id)) continue;
    pendingConditions.add(f.id);
    const id = f.id;
    const apply = condition => quietly(g => (g.filings.find(x => x.id === id)?.status === "awaiting_condition" ? E.setCondition(g, id, condition) : g));
    const house = () => E.localCondition(Math.random, f);
    const job = AI.aiReady() ? C.writeCondition(game, f).catch(house) : Promise.resolve(house());
    job.then(condition => { apply(condition); sound("stamp"); }).finally(() => pendingConditions.delete(id));
  }
  keepAwake(prefs.keepAwake && !game.ended);
}

function upgradeHeadlines(round) {
  if (!AI.aiReady() || !AI.aiSettings().headlines || pendingHeadlines.has(round)) return;
  pendingHeadlines.add(round);
  setTimeout(() => {
    const moves = game?.lastMoves?.round === round ? game.lastMoves.moves : null;
    if (!moves) return;
    C.writeHeadlines(game, moves).then(items => {
      const fixed = items.map(item => ({ ...item, companyId: game.stocks[item.companyId] ? item.companyId : Object.keys(game.stocks).find(id => game.stocks[id].ticker === item.companyId) || item.companyId }));
      quietly(g => (g.news.some(n => n.round === round) ? E.addNews(g, round, fixed) : g));
    }).catch(error => console.warn("Headlines", error.message));
  }, 0);
}

/* ------------------------------------------------------------------ clerk ------------------------------------------------------------------ */

function clerkSay(message) { ui.clerk.messages.push(message); if (ui.clerk.messages.length > 40) ui.clerk.messages.shift(); }

async function clerkSend(raw) {
  const text = String(raw || "").trim();
  if (!text || ui.clerk.thinking || !game) return;
  ui.clerk.draft = "";
  clerkSay({ role: "user", text });
  const local = C.parseLocal(text, game);
  if (local) {
    clerkSay({ role: "clerk", text: local.length > 1 ? "Here's the plan:" : "Got it:", actions: local, selected: local.map(() => true), source: "understood offline" });
    render(); scrollChat();
    return;
  }
  if (!AI.aiReady()) {
    clerkSay({ role: "clerk", text: "I can only follow simple commands offline, like “Sam pays Alex 200” or “Priya buys Boardwalk”. Add an OpenRouter key in Settings for anything else.", error: true, source: "offline" });
    render(); scrollChat();
    return;
  }
  ui.clerk.thinking = true;
  render(); scrollChat();
  try {
    const r = await C.askClerk(game, text);
    clerkSay({ role: "clerk", text: r.reply, question: r.question, actions: r.actions, selected: r.actions.map(() => true), ruling: r.ruling, source: AI.modelLabel(r.model) });
    if (!r.reply && !r.actions.length && !r.ruling) clerkSay({ role: "clerk", text: "I couldn't turn that into anything. Try rephrasing.", error: true });
  } catch (error) {
    clerkSay({ role: "clerk", text: error.message, error: true, source: "error" });
  } finally {
    ui.clerk.thinking = false;
    render(); scrollChat();
    haptic("light");
  }
}

function scrollChat() { requestAnimationFrame(() => { const chat = $("chat"); if (chat) chat.scrollTop = chat.scrollHeight; }); }

async function toggleVoice() {
  if (voiceSession) { voiceSession.stop(); return; }
  try {
    voiceSession = listen({ mode: AI.aiSettings().voice, onState: state => { ui.clerk.voice = state; render(); } });
    haptic("medium");
    const text = await voiceSession.result;
    if (text) await clerkSend(text); else toast("I didn't catch that.");
  } catch (error) {
    toast(error.message, { kind: "warn" });
  } finally {
    voiceSession = null;
    ui.clerk.voice = "idle";
    render();
  }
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
  goto: d => { ui.tab = d.tab; ui.focus = d.focus || null; ui.sheet = null; render(); if (d.focus) requestAnimationFrame(() => $(`filing-${d.focus}`)?.scrollIntoView({ behavior: "smooth", block: "center" })); },
  "open-sheet": d => { const { sheet, ...rest } = d; openSheet(sheet, rest); },
  "close-sheet": () => { ui.sheet = null; if (voiceSession) voiceSession.stop(); render(); },
  "set-draft": d => { ui.sheet.draft[d.name] = d.value; render(); },
  undo: doUndo,

  // setup
  "setup-add": () => { if (ui.setup.names.length < E.MAX_PLAYERS) ui.setup.names.push(""); render(); document.querySelector(`[name="setup-name-${ui.setup.names.length - 1}"]`)?.focus(); },
  "setup-remove": d => { if (ui.setup.names.length > E.MIN_PLAYERS) ui.setup.names.splice(Number(d.index), 1); render(); },
  "setup-count": d => {
    const names = ui.setup.names;
    if (Number(d.delta) > 0 && names.length < E.MAX_PLAYERS) names.push("");
    if (Number(d.delta) < 0 && names.length > E.MIN_PLAYERS) names.pop();
    haptic("light"); render();
  },
  "start-game": () => {
    try {
      // A blank row plays under its placeholder name, so the count on screen is the count in the game.
      const names = ui.setup.names.map((x, i) => x.trim() || `Player ${i + 1}`);
      const next = E.createGame(names, { startingCash: ui.setup.startingCash, regulator: ui.setup.regulator, freeParking: ui.setup.freeParking });
      prefs.lastNames = ui.setup.names.map(x => x.trim()); savePrefs(prefs);
      undo = []; game = null;
      resetTable();
      commit(next, "start", { undoable: false });
      ui.tab = "play";
      sound("turn"); haptic("success");
      render();
    } catch (error) { failed(error); }
  },
  import: () => $("import-file").click(),
  "import-confirm": () => { const next = ui.pendingImport; ui.pendingImport = null; if (!next) return; undo = []; game = null; resetTable(); commit(next, "import", { undoable: false }); ui.sheet = null; ui.tab = "play"; toast(`Loaded “${next.name}”, round ${next.round}.`); render(); },
  export: async () => {
    if (!game) return;
    try {
      const how = await shareFile(`boardroom-chaos-round-${game.round}.json`, E.exportGame(game));
      if (how === "downloaded") toast("Saved game downloaded.");
    } catch (error) { toast(`Could not export the game: ${error.message || error}`, { kind: "warn" }); }
  },
  "add-player": () => {
    const name = String(val("new-name") || "").trim();
    if (run("add player", g => E.addPlayer(g, name), { fx: "turn" })) {
      const p = game.players[game.players.length - 1];
      toast(`${p.name} joined with ${E.money(game.settings.startingCash)} and lists ${p.ticker}.`);
    }
  },
  "confirm-new": () => confirmSheet("Start a new game?", "The current game will be closed. Export it first if you want to keep the record.", "new-game", { confirm: "New game", danger: true }),
  "new-game": () => { game = null; undo = []; persist(); resetTable(); ui.setup = freshSetup(); ui.sheet = null; ui.tab = "play"; keepAwake(false); render(); },
  "confirm-end": () => confirmSheet("End the game now?", "The highest net worth wins. You can still review the board afterwards.", "end-game", { confirm: "End game" }),
  "end-game": () => run("end game", g => E.endGame(g), { fx: "jackpot" }),
  "review-ended": () => { ui.reviewEnded = true; render(); },

  // turn
  roll: () => { const [a, b] = E.rollTwoDice(); ui.rollFx = true; ui.realDice = null; run("roll", g => E.rollDice(g, a, b), { fx: "dice" }); ui.rollFx = false; },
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
  card: d => {
    const amount = n(val("card-amount") ?? ui.cardAmount);
    if (["collect", "pay", "collect_each", "pay_each"].includes(d.type) && !(amount > 0)) { toast("Enter the amount on the card first.", { kind: "warn" }); document.querySelector('[name="card-amount"]')?.focus(); return; }
    const card = { type: d.type, amount, perHouse: n(d.house), perHotel: n(d.hotel), square: n(val("card-square")) };
    if (run("card", g => E.applyCard(g, card), { fx: ["collect", "collect_each"].includes(d.type) ? "cash" : "tap" })) ui.cardAmount = "";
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
  "local-condition": d => run("condition", g => E.setCondition(g, d.id, E.localCondition(Math.random, g.filings.find(f => f.id === d.id))), { fx: "stamp" }),
  "contract-status": d => run(`mark ${d.status}`, g => E.setContractStatus(g, d.id, d.status)),
  "toggle-history": () => { ui.dealsHistory = !ui.dealsHistory; },

  // board and log
  "board-filter": d => { ui.boardFilter = d.id; render(); },
  "log-tab": d => { ui.logTab = d.id; render(); },
  "add-note": () => { const text = val("note-text"); if (run("note", g => E.addNote(g, text))) toast("Note added."); },
  appeal: d => run(`appeal ${d.outcome}`, g => E.appealRuling(g, d.id, d.outcome)),

  // clerk
  "clerk-example": d => { ui.clerk.draft = d.text; render(); document.querySelector('[name="clerk-text"]')?.focus(); },
  "toggle-action": d => { const m = ui.clerk.messages[Number(d.msg)]; m.selected[Number(d.k)] = !m.selected[Number(d.k)]; render(); },
  "clerk-dismiss": d => { const m = ui.clerk.messages[Number(d.msg)]; m.actions = []; m.text = m.text || "Dismissed."; render(); },
  "clerk-apply": d => {
    const m = ui.clerk.messages[Number(d.msg)];
    const chosen = m.actions.filter((_, k) => m.selected[k]);
    if (!chosen.length) return;
    try {
      const next = C.applyActions(game, chosen);
      commit(next, `clerk: ${C.describeAction(game, chosen[0])}${chosen.length > 1 ? ` (+${chosen.length - 1} more)` : ""}`);
      m.applied = true; m.error = "";
      sound("cash"); haptic("success");
    } catch (error) {
      m.error = error.message;
      sound("error"); haptic("error");
    }
    render();
  },
  "clerk-record": d => { const m = ui.clerk.messages[Number(d.msg)]; if (run("ruling", g => E.recordRuling(g, m.ruling), { close: false, fx: "stamp" })) { m.recorded = true; render(); } },
  "clerk-mic": () => toggleVoice(),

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
  "ai-voice": el => AI.saveAiSettings({ voice: el.value }),
  "ai-headlines": el => AI.saveAiSettings({ headlines: el.checked }),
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
const REFILTER = new Set(["a", "b", "acquirer", "target", "add-company", "from", "to", "player", "buyer", "kind"]);
document.addEventListener("input", event => {
  const el = event.target;
  const name = el.name;
  if (!name) return;
  if (name === "clerk-text") { ui.clerk.draft = el.value; autosize(el); return; }
  if (name === "card-amount") { ui.cardAmount = el.value; return; }
  if (name === "log-query") { ui.logQuery = el.value; render(); return; }
  if (name.startsWith("setup-name-")) { ui.setup.names[Number(name.slice(11))] = el.value; return; }
  if (ui.sheet && el.closest("#sheet")) {
    ui.sheet.draft[name] = el.type === "checkbox" ? el.checked : el.value;
    if (ui.sheet.type === "loan" && name === "amount") { const preview = $("loan-preview"); if (preview) preview.innerHTML = loanPreview(game, el.value); }
  }
});

document.addEventListener("change", event => {
  const el = event.target;
  if (el.dataset.change) { changes[el.dataset.change]?.(el); savePrefs(prefs); configureFeedback(prefs); render(); return; }
  const name = el.name;
  if (!name) return;
  if (name === "setup-cash") { ui.setup.startingCash = Number(el.value); return; }
  if (name === "setup-regulator") { ui.setup.regulator = el.value; render(); return; }
  if (name === "setup-parking") { ui.setup.freeParking = el.checked; return; }
  if (name === "card-square") { ui.cardSquare = Number(el.value); return; }
  if (!ui.sheet || !el.closest("#sheet")) return;
  const d = ui.sheet.draft;
  d[name] = el.type === "checkbox" ? el.checked : el.value;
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
  clerkSend(form.querySelector("textarea").value);
});

document.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && event.target.name === "clerk-text") { event.preventDefault(); clerkSend(event.target.value); }
  if (event.key === "Enter" && event.target.name === "new-name") { event.preventDefault(); actions["add-player"](); }
  if (event.key === "Escape" && ui.sheet) { ui.sheet = null; render(); }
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
      ${game && !game.ended ? `<button type="button" class="btn icon ghost clerk-btn" data-act="open-sheet" data-sheet="clerk" aria-label="Ask the clerk">${icon("spark")}</button>` : ""}
      <button type="button" class="btn icon ghost" data-act="open-sheet" data-sheet="settings" aria-label="Settings">${icon("gear")}</button>
    </div>`;
}

function tabBar() {
  if (!game || (game.ended && !ui.reviewEnded)) return "";
  const open = game.filings.filter(f => f.status === "awaiting_signatures" || f.status === "stalled").length;
  const alerts = E.openDues(game).length + game.reviews.filter(r => r.status === "auction_due").length;
  const tabs = [["play", "dice", "Play", alerts], ["deals", "deals", "Deals", open], ["market", "market", "Market", 0], ["board", "board", "Deeds", 0], ["log", "log", "Record", 0]];
  return tabs.map(([id, ic, label, badge]) => `<button type="button" class="${ui.tab === id ? "on" : ""}" data-act="tab" data-id="${id}" aria-label="${label}">${icon(ic)}<span>${label}</span>${badge ? `<b class="badge">${badge}</b>` : ""}</button>`).join("");
}

function mainView() {
  if (!game) return setupView(ui, { hasKey: AI.aiReady() });
  if (game.ended && !ui.reviewEnded) return endView(game);
  switch (ui.tab) {
    case "deals": return dealsView(game, ui);
    case "market": return marketView(game);
    case "board": return boardView(game, ui);
    case "log": return logView(game, ui);
    default: return game.ended ? `<div class="card ended-banner">${icon("trophy")} The game is over. ${`<button type="button" class="btn sm" data-act="tab" data-id="market">Standings</button>`}</div>` : playView(game, ui);
  }
}

function renderToast() {
  const t = ui.toast;
  $("toast").innerHTML = t ? `<div class="toast ${t.kind}" role="status">${esc(t.text)}${t.action ? `<button type="button" class="btn sm" data-act="${t.action.act}"${Object.entries(t.action.data || {}).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>${esc(t.action.label)}</button>` : ""}</div>` : "";
}

/** With many players the strip scrolls sideways: keep its position across renders and the player up in view. */
function keepStripInView(previous) {
  const strip = document.querySelector(".strip");
  if (!strip) return;
  strip.scrollLeft = previous;
  const current = strip.querySelector(".pchip.current");
  if (!current) return;
  const box = strip.getBoundingClientRect(), chip = current.getBoundingClientRect();
  if (chip.left < box.left || chip.right > box.right) strip.scrollLeft = Math.max(0, strip.scrollLeft + chip.left - box.left - 12);
}

let lastSheetKey = null;
function render() {
  const active = document.activeElement;
  const focusName = active?.name && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") ? active.name : null;
  const selection = focusName && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  const sheetKey = ui.sheet ? `${ui.sheet.type}:${ui.sheet.id || ""}` : null;
  const sheetScroll = sheetKey === lastSheetKey ? document.querySelector("#sheet .sheet-body")?.scrollTop : 0;
  const stripScroll = document.querySelector(".strip")?.scrollLeft || 0;

  $("top").innerHTML = topBar();
  $("view").innerHTML = mainView();
  $("view").className = `view tab-${game ? ui.tab : "setup"}`;
  $("tabs").innerHTML = tabBar();
  $("sheet").innerHTML = ui.sheet ? renderSheet(game, ui, { hasKey: AI.aiReady(), canVoice: canListen(AI.aiSettings().voice), prefs, version: VERSION }) : "";
  document.body.classList.toggle("sheet-open", Boolean(ui.sheet));
  document.body.classList.toggle("no-tabs", !tabBar());
  renderToast();

  const body = document.querySelector("#sheet .sheet-body");
  if (body && sheetScroll) body.scrollTop = sheetScroll;
  keepStripInView(stripScroll);
  lastSheetKey = sheetKey;
  if (focusName) {
    const el = document.querySelector(`[name="${focusName}"]`);
    if (el) { el.focus({ preventScroll: true }); if (selection && el.setSelectionRange) try { el.setSelectionRange(...selection); } catch { /* not a text input */ } }
  }
  const composer = document.querySelector('[name="clerk-text"]');
  if (composer) autosize(composer);
}

/* ------------------------------------------------------------------ boot ------------------------------------------------------------------ */

initNative({
  onBack: () => {
    if (ui.sheet) { ui.sheet = null; render(); return true; }
    if (game && ui.tab !== "play") { ui.tab = "play"; render(); return true; }
    return false;
  },
  onResume: () => game && keepAwake(prefs.keepAwake && !game.ended)
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && game) keepAwake(prefs.keepAwake && !game.ended); });

if (isNative()) $("import-file")?.removeAttribute("accept"); // Android's picker greys out .json files saved by other apps.
if (!game && isNative()) loadNativeBackup().then(saved => { if (saved && !game) { game = saved; undo = []; persist(); afterCommit(); render(); } });
if (!isNative() && "serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}

if (game) afterCommit();
render();
globalThis.__boardroom = { get game() { return game; }, ui, VERSION };
