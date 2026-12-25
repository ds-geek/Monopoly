/**
 * AI players (R-31): the next move for a seat the app plays.
 *
 * The move is worked out from the game state alone, with no memory between moves, so it survives undo, a
 * reload and a hand-over, and a test can replay it. Every move is one a player's own device may send
 * (remote.js) and is checked by R.authorize like any other, so a bot can do no more than a seat. Two moves
 * are the host's, because no device may make them: going bankrupt when nothing is left to sell, and
 * offering a deal (that only files the offer: the other side still signs).
 *
 * Levels: easy buys what it likes and rarely builds; normal keeps a cash cushion and builds on its sets;
 * hard values each deed by what it does for its own sets and its rivals', builds fast, trades on the
 * market and offers cash for the deed that completes a set.
 */
import * as E from "./engine.js";
import * as R from "./remote.js";
import { DEEDS, DEED, SQUARES, BOARD_SIZE } from "./board.js";

/** How each level plays. Amounts are dollars; factors scale a deed's list price. */
export const STYLE = Object.freeze({
  easy: Object.freeze({ cushion: 60, danger: 0, maxCushion: 200, buildCushion: 300, maxHouses: 3, bidOver: 0.85, setPull: 0.4, block: 0.15, accept: -0.08, shares: false, deals: false, raiseToBuy: false, unmortgageCushion: 400, step: 10, bailOut: 250 }),
  normal: Object.freeze({ cushion: 150, danger: 0.45, maxCushion: 450, buildCushion: 120, maxHouses: 5, bidOver: 1.1, setPull: 1.2, block: 0.45, accept: 0.05, shares: true, deals: true, raiseToBuy: false, unmortgageCushion: 250, step: 10, bailOut: 0 }),
  hard: Object.freeze({ cushion: 100, danger: 0.6, maxCushion: 400, buildCushion: 60, maxHouses: 5, bidOver: 1.3, setPull: 1.6, block: 0.8, accept: 0.12, shares: true, deals: true, raiseToBuy: true, unmortgageCushion: 200, step: 5, bailOut: 0 })
});

/** Host moves: what the app does for a bot that no device may do. */
export const HOST_MOVES = new Set(["bankrupt", "offer_trade", "stuck"]);

/** How fast the host plays the AI's moves: the pause after each one is scaled by the factor. */
export const SPEEDS = Object.freeze({
  relaxed: Object.freeze({ label: "Relaxed", factor: 1.7 }),
  normal: Object.freeze({ label: "Normal", factor: 1 }),
  fast: Object.freeze({ label: "Fast", factor: 0.35 })
});

/** Names the app gives AI players nobody named: the first one free at the table, by seat. */
export const BOT_NAMES = Object.freeze(["Robo Rockefeller", "Byte Buffett", "Chip Carnegie", "Ada Assets", "Turing Tycoon", "Penny Processor", "Data Dividend", "Mega Mogul"]);
export function botName(index = 0, taken = []) {
  const used = new Set(taken.map(x => String(x ?? "").trim().toLowerCase()));
  for (let k = 0; k < BOT_NAMES.length; k += 1) {
    const name = BOT_NAMES[(index + k) % BOT_NAMES.length];
    if (!used.has(name.toLowerCase())) return name;
  }
  return `AI ${index + 1}`;
}

/** The names a setup's rows play under: typed names as typed, a free AI name for an AI row left blank, else "Player N". */
export function seatNames(names, levels = []) {
  const out = names.map(x => String(x ?? "").trim());
  for (let i = 0; i < out.length; i += 1) if (!out[i]) out[i] = levels[i] ? botName(i, out) : `Player ${i + 1}`;
  return out;
}

export const levelOf = p => (E.isBot(p) ? p.bot.level : null);
export const botsOf = s => E.activePlayers(s).filter(E.isBot);
const styleOf = p => STYLE[levelOf(p)] || STYLE.normal;

/** A steady number in [0, 1) for a choice: the same state gives the same move. */
/**
 * What makes each AI player's choices its own: the game, and a secret the game keeps on the host. Devices
 * get the game without the secret (live.js), so nobody can work out an AI player's sealed bid from it.
 */
const salt = s => `${s.id}:${s.secret ?? ""}`;

export function noise(...parts) {
  let h = 2166136261;
  for (const ch of parts.join("|")) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}
const round5 = n => Math.max(5, Math.round(n / 5) * 5);
const round10 = n => Math.max(10, Math.round(n / 10) * 10);
const ceil50 = n => Math.ceil(n / 50) * 50;
const keyOf = m => JSON.stringify(m, Object.keys(m).filter(k => k !== "why" && k !== "say").sort());
const owners = (s, id) => s.props[id]?.owners || [];
const alone = (s, id, pid) => { const o = owners(s, id); return o.length === 1 && o[0].id === pid && o[0].pct > 99.99; };
const groupDeeds = group => DEEDS.filter(d => d.group === group);
const hasBuildings = (s, group) => groupDeeds(group).some(d => (s.props[d.id].buildings || 0) > 0);
const promised = (s, id) => s.filings.some(f => E.isOpenFiling(f) && Object.values(f.gives || {}).flat().some(a => a?.type === "property" && a.propertyId === id));
const wholeSet = (s, id, pid) => DEED[id].kind === "street" && alone(s, id, pid) && E.ownsWholeGroup(s, id);

/** Entries since the current turn began, newest first: what this bot already did this turn. */
function thisTurn(s) {
  const out = [];
  for (let i = s.ledger.length - 1; i >= 0; i -= 1) {
    const e = s.ledger[i];
    if (e.type === "turn" || e.type === "game_created") break;
    out.push(e);
  }
  return out;
}

/* ------------------------------------------------------------------ valuation ------------------------------------------------------------------ */

/**
 * What a whole deed is worth to `me`: list price, more if it completes or builds towards a set, or blocks
 * a rival's. `along`: other deeds `me` gets in the same deal, counted as already mine.
 */
export function worth(s, me, id, style = styleOf(me), along = []) {
  const d = DEED[id];
  const rest = groupDeeds(d.group).filter(x => x.id !== id);
  const mine = rest.filter(x => alone(s, x.id, me.id) || along.includes(x.id)).length;
  const theirs = rest.filter(x => !along.includes(x.id) && owners(s, x.id).some(o => o.id !== me.id)).length;
  const rivals = {};
  for (const x of rest) { const o = owners(s, x.id); if (!along.includes(x.id) && o.length === 1 && o[0].id !== me.id) rivals[o[0].id] = (rivals[o[0].id] || 0) + 1; }
  const blocks = Object.values(rivals).some(n => n === rest.length);
  let factor = 1;
  if (d.kind === "street") {
    if (mine === rest.length) factor += style.setPull + 0.3;
    else if (!theirs) factor += style.setPull * 0.6 * (mine / rest.length);
    if (blocks) factor += style.block;
  } else if (d.kind === "railroad") factor += (style.setPull > 0.5 ? 0.2 : 0.1) * mine + (blocks ? style.block * 0.5 : 0);
  else factor += mine ? 0.25 : -0.1;
  if (DEEDS.filter(x => !owners(s, x.id).length).length < 8) factor += 0.1;
  // A little taste of its own, on the list price only: bots don't all value a deed alike.
  return Math.round(d.price * (factor + (noise(salt(s), me.id, id) - 0.5) * 0.16));
}

/**
 * What giving away one of my deeds to `toId` costs me: more for a set of mine, or one that completes theirs.
 * `along`: other deeds of mine that go to them in the same deal.
 */
function keepWorth(s, me, id, toId, style, along = []) {
  const d = DEED[id];
  let factor = 1;
  if (wholeSet(s, id, me.id)) factor += style.setPull + 0.6;
  const rest = groupDeeds(d.group).filter(x => x.id !== id);
  if (toId && rest.length && rest.every(x => alone(s, x.id, toId) || along.includes(x.id))) factor += 0.5 + style.block;
  if (d.kind === "railroad") factor += 0.15 * rest.filter(x => alone(s, x.id, me.id) && !along.includes(x.id)).length;
  return Math.round(d.price * factor * (s.props[id].mortgaged ? 0.55 : 1));
}

/** The cash to keep back: the worst rent one roll could cost, scaled by level. */
export function cushion(s, me, style = styleOf(me)) {
  if (!style.danger) return style.cushion;
  let near = 0, far = 0;
  for (const d of DEEDS) {
    const live = s.props[d.id];
    if (!live.owners.length || live.mortgaged || live.owners.every(o => o.id === me.id)) continue;
    let rent = 0;
    try { rent = E.rentQuote(s, me.id, d.id, 7).total; } catch { rent = 0; }
    far = Math.max(far, rent);
    const steps = (d.index - me.position + BOARD_SIZE) % BOARD_SIZE;
    if (steps >= 2 && steps <= 12) near = Math.max(near, rent);
  }
  return Math.round(Math.min(style.maxCushion, Math.max(style.cushion, near * style.danger * 1.5, far * style.danger * 0.6)));
}

/**
 * Cash a soft raise could find (raiseMoves with soft): shares it may sell now, and mortgages on deeds outside
 * its sets and built-up groups. Nothing it would not actually sell for a purchase.
 */
function liquid(s, me) {
  let total = me.cash;
  for (const d of DEEDS) if (alone(s, d.id, me.id) && !s.props[d.id].mortgaged && !hasBuildings(s, d.group) && !wholeSet(s, d.id, me.id) && !E.auctionFor(s, d.id)) total += d.mortgage;
  for (const [id, st] of Object.entries(s.stocks)) {
    if (id === me.id || st.status !== "listed") continue;
    const free = Math.min((st.holdings[me.id] || 0) - E.promisedShares(s, me.id, id), E.exchangeRoom(st));
    if (free > 0) total += Math.floor(free * st.price * 0.9);
  }
  return total;
}

/* ------------------------------------------------------------------ raising and paying ------------------------------------------------------------------ */

/**
 * Ways to raise `need` dollars, best first: shares in other companies, mortgages outside complete sets,
 * a bank loan, buildings, then the deeds of complete sets. `soft` stops before anything that hurts the
 * bot's sets (used to raise cash for a purchase rather than a debt).
 */
function* raiseMoves(s, me, need, { soft = false, keepGroup = null } = {}) {
  if (need <= 0) return;
  const stocks = Object.entries(s.stocks).filter(([id, st]) => id !== me.id && st.status === "listed" && (st.holdings[me.id] || 0) > 0)
    .map(([id, st]) => ({ id, st, free: Math.min((st.holdings[me.id] || 0) - E.promisedShares(s, me.id, id), E.exchangeRoom(st)) }))
    .filter(x => x.free > 0).sort((a, b) => b.free * b.st.price - a.free * a.st.price);
  for (const { id, st, free } of stocks) yield { type: "sell_shares", company: id, shares: Math.min(free, Math.max(1, Math.ceil(need / Math.max(1, st.price * 0.95)))) };
  const mortgageable = DEEDS.filter(d => alone(s, d.id, me.id) && !s.props[d.id].mortgaged && !hasBuildings(s, d.group) && !E.auctionFor(s, d.id));
  // Cheapest first, and never first the group a purchase is meant to complete.
  const loose = mortgageable.filter(d => !wholeSet(s, d.id, me.id)).sort((a, b) => Number(a.group === keepGroup) - Number(b.group === keepGroup) || a.price - b.price);
  for (const d of loose) yield { type: "mortgage", property: d.id };
  if (soft) return;
  const q = E.bankQuote(s);
  if (!E.openLoans(s, me.id).length && q.max >= q.min) yield { type: "take_loan", amount: Math.min(q.max, Math.max(q.min, ceil50(need))) };
  const built = DEEDS.filter(d => d.kind === "street" && alone(s, d.id, me.id) && s.props[d.id].buildings > 0);
  const groups = [...new Set(built.map(d => d.group))].sort((a, b) => groupDeeds(a)[0].buildCost - groupDeeds(b)[0].buildCost);
  for (const group of groups) {
    const streets = groupDeeds(group);
    const top = Math.max(...streets.map(d => s.props[d.id].buildings));
    for (const d of streets.filter(x => s.props[x.id].buildings === top).sort((a, b) => a.price - b.price)) yield { type: "sell_building", property: d.id };
  }
  for (const d of mortgageable.filter(x => wholeSet(s, x.id, me.id)).sort((a, b) => a.price - b.price)) yield { type: "mortgage", property: d.id };
}

/** Pay `amount` with `pay`, raising the cash first; with nothing left to raise, go bankrupt to the creditor. */
function* settle(s, me, amount, pay, creditor, why) {
  if (me.cash >= amount) { yield pay; return; }
  yield* raiseMoves(s, me, amount - me.cash);
  yield { type: "bankrupt", to: creditor, why };
}

/** Who a bot goes bankrupt to over rent: the owner with the biggest share, if still in the game. */
function rentCreditor(s, me, id) {
  const o = owners(s, id).filter(x => x.id !== me.id).sort((a, b) => b.pct - a.pct)[0];
  return o && E.isActive(s.players.find(p => p.id === o.id)) ? o.id : E.BANK;
}

/* ------------------------------------------------------------------ the turn ------------------------------------------------------------------ */

function* landingMoves(s, me, style) {
  const t = s.turn, l = t.landing;
  switch (l.kind) {
    case "rent": {
      // A rent-free pass frees the share of the owner who granted it: the other owners' rent is still due.
      const pass = E.usablePasses(s, me.id, l.propertyId)[0];
      let q;
      try { q = E.rentQuote(s, me.id, l.propertyId, t.dice ? t.dice[0] + t.dice[1] : 0, pass ? [pass.grantorId] : []); }
      catch (error) { yield { type: "stuck", why: error.message }; return; }
      yield* settle(s, me, q.total, { type: "pay_rent", ...(pass ? { pass: pass.id } : {}) }, rentCreditor(s, me, l.propertyId), `${E.money(q.total)} rent on ${DEED[l.propertyId].name}`);
      return;
    }
    case "tax": yield* settle(s, me, l.amount, { type: "pay_tax" }, E.BANK, `${E.money(l.amount)} ${SQUARES[l.square].name}`); return;
    case "card": yield { type: "draw_card" }; return;
    case "parking": yield { type: "collect_pot" }; break;
    case "buy": yield* buyMoves(s, me, style, l); break;
    default: break;
  }
  // A deed or the jackpot may be left: nothing else is owed on these squares.
  yield { type: "end_turn", force: true };
}

function* buyMoves(s, me, style, l) {
  const d = DEED[l.propertyId];
  const price = d.price;
  const reserve = cushion(s, me, style);
  const value = worth(s, me, d.id, style);
  const keen = value >= price * 1.45;
  const level = levelOf(me);
  const fancy = level === "easy" ? d.kind !== "utility" || noise(salt(s), me.id, d.id, "utility") < 0.5 : true;
  // What must be left after paying: the cushion, or less of it for a deed it really wants.
  const keep = keen ? reserve * 0.3 : reserve;
  if (fancy && me.cash - price >= keep) yield { type: "buy_landing", say: keen ? "set" : "buy" };
  // Hard bots raise the cash for a deed they really want, enough to buy it and keep that much back.
  else if (style.raiseToBuy && keen && fancy && liquid(s, me) - price >= reserve * 0.5) yield* raiseMoves(s, me, Math.ceil(price + keep - me.cash), { soft: true, keepGroup: d.group });
  // Declined: the bank auctions it, and everyone, this bot included, may bid.
  yield { type: "auction_landing" };
  yield { type: "pass" };
}

function* jailMoves(s, me, style) {
  const bail = s.settings.bail;
  const unowned = DEEDS.filter(d => !owners(s, d.id).length).length;
  // Out early while there are deeds to buy (easy bots always want out); late in the game Jail is a safe place.
  const wantOut = Boolean(style.bailOut) || unowned >= 10;
  // A Get Out of Jail Free card costs nothing: use it to get out, and on the third try rather than pay the bail.
  if (me.jailCards > 0 && (wantOut || me.jailTries >= 2)) yield { type: "use_jail_card" };
  const out = style.bailOut ? me.cash >= bail + style.bailOut : wantOut && me.cash - bail >= cushion(s, me, style);
  if (out && me.cash >= bail) yield { type: "pay_bail" };
}

/** The business of a turn once the dice are done: bills, loans, mortgages, building, the market, deals. */
function* manageMoves(s, me, style) {
  const reserve = cushion(s, me, style);
  const dues = E.openDues(s, me.id);
  for (const due of dues) if (me.cash >= due.amount) yield { type: "pay_due", due: due.id };
  // A bill is a debt: raise the cash for it and spend nothing until it's paid. One owed to a player, who is
  // waiting for the money, is raised in full (a loan, buildings); the bank's, short of selling buildings.
  if (dues.length) {
    const first = [...dues].sort((a, b) => Number(Boolean(b.to && b.to !== E.BANK)) - Number(Boolean(a.to && a.to !== E.BANK)) || a.amount - b.amount)[0];
    yield* raiseMoves(s, me, first.amount - me.cash, { soft: !(first.to && first.to !== E.BANK) });
    return;
  }
  for (const loan of E.openLoans(s, me.id)) {
    const due = loan.status === "delinquent" || loan.dueRound <= s.round;
    if (me.cash >= loan.balance && (due || me.cash - loan.balance >= reserve + 300)) yield { type: "repay_loan", loan: loan.id };
    // An overdue loan is raised in full: the bank's penalties cost more than a building.
    if (due) { yield* raiseMoves(s, me, loan.balance - me.cash); return; }
  }
  const mortgaged = DEEDS.filter(d => alone(s, d.id, me.id) && s.props[d.id].mortgaged && !E.auctionFor(s, d.id))
    .sort((a, b) => Number(groupComplete(s, b.id, me.id)) - Number(groupComplete(s, a.id, me.id)) || b.price - a.price);
  for (const d of mortgaged) if (me.cash - Math.round(d.mortgage * 1.1) >= reserve + style.unmortgageCushion) { yield { type: "unmortgage", property: d.id }; break; }
  yield* buildMoves(s, me, style, reserve);
  // A set first, then the market.
  if (style.deals) { const offer = dealMove(s, me, style, reserve); if (offer) yield offer; }
  if (style.shares) yield* marketMoves(s, me, style, reserve);
}

/** Every deed of the group is mine alone (some may be mortgaged). */
function groupComplete(s, id, pid) {
  const d = DEED[id];
  return d.kind === "street" && groupDeeds(d.group).every(x => alone(s, x.id, pid));
}

/** Houses it can afford on its sets, the best rent gain per dollar first (the planner tries the next if one fails). */
function* buildMoves(s, me, style, reserve) {
  if (me.freezeUntil >= s.round) return;
  const groups = new Set(DEEDS.filter(d => wholeSet(s, d.id, me.id)).map(d => d.group));
  const options = [];
  for (const group of groups) {
    const streets = groupDeeds(group).map(d => ({ d, b: s.props[d.id].buildings, mortgaged: s.props[d.id].mortgaged }));
    if (streets.some(x => x.mortgaged) || E.openAuctions(s).some(a => DEED[a.propertyId].group === group)) continue;
    const low = Math.min(...streets.map(x => x.b));
    if (low >= style.maxHouses) continue;
    if (low < 4 ? s.supply.houses < 1 : s.supply.hotels < 1) continue;
    const target = streets.filter(x => x.b === low).sort((a, b) => b.d.price - a.d.price)[0].d;
    // What the engine charges now: a lumber tariff or a subsidy in the news changes the price.
    const cost = Math.round(target.buildCost * E.buildFactor(s));
    if (me.cash - cost < reserve + style.buildCushion) continue;
    const now = low === 0 ? target.rents[0] * 2 : target.rents[low];
    options.push({ gain: (target.rents[low + 1] - now) / Math.max(1, cost), id: target.id });
  }
  for (const o of options.sort((a, b) => b.gain - a.gain)) yield { type: "build", property: o.id };
}

/** Normal and hard bots buy shares the market undervalues with spare cash, at most once a turn; hard ones sell the overvalued. */
function* marketMoves(s, me, style, reserve) {
  const done = thisTurn(s).some(e => e.type === "shares" && (e.meta?.buyerId === me.id || e.meta?.sellerId === me.id));
  if (done) return;
  const hard = levelOf(me) === "hard";
  const spare = me.cash - reserve - (hard ? 400 : 600);
  const worthNow = Math.max(1, E.netWorth(s, me.id));
  const held = Object.entries(s.stocks).reduce((sum, [id, st]) => sum + (id !== me.id && st.status === "listed" ? (st.holdings[me.id] || 0) * st.price : 0), 0);
  if (hard) {
    for (const [id, st] of Object.entries(s.stocks)) {
      const mine = (st.holdings[me.id] || 0) - E.promisedShares(s, me.id, id);
      if (id === me.id || st.status !== "listed" || mine < 2) continue;
      const view = E.marketView(s, id);
      if (view && st.price >= view.fair * 1.3 && E.exchangeRoom(st) > 0) yield { type: "sell_shares", company: id, shares: Math.min(E.exchangeRoom(st), Math.ceil(mine / 2)) };
    }
  }
  if (spare < 150 || held > worthNow * 0.25) return;
  let best = null;
  for (const [id, st] of Object.entries(s.stocks)) {
    if (id === me.id || st.status !== "listed" || !E.isActive(s.players.find(p => p.id === id))) continue;
    const view = E.marketView(s, id);
    const edge = view ? view.fair / Math.max(0.01, st.price) : 0;
    if (edge < (hard ? 1.08 : 1.12)) continue;
    if (!best || edge > best.edge) best = { id, edge };
  }
  if (!best) return;
  const amount = round10(Math.min(spare * 0.3, 500));
  if (E.shareQuote(s, best.id, amount, me.id).shares >= 1) yield { type: "buy_shares", company: best.id, amount };
}

/**
 * Deals a bot offers (normal and hard): the deeds that complete one of its sets, from the one rival who holds
 * them, for cash, or for a deed of its own the rival wants more than the bot does, plus cash. The price comes
 * from the rival's side, with the valuation every bot uses, and rises with each refusal. One open offer at a
 * time, none two rounds running, three tries for the same deeds, and only when the bot still gains.
 */
function dealMove(s, me, style, reserve) {
  const mine = s.filings.filter(f => f.kind === "trade" && f.parties[0] === me.id);
  if (mine.some(E.isOpenFiling) || mine.some(f => f.filedRound >= s.round - 1)) return null;
  const fee = s.settings.legalFee || 0;
  let best = null;
  for (const group of new Set(DEEDS.filter(d => d.kind === "street").map(d => d.group))) {
    const streets = groupDeeds(group);
    const missing = streets.filter(d => !alone(s, d.id, me.id));
    if (!missing.length || missing.length > 2 || missing.length === streets.length || hasBuildings(s, group)) continue;
    const holder = owners(s, missing[0].id);
    const rival = holder.length === 1 && holder[0].pct > 99.99 ? s.players.find(p => p.id === holder[0].id) : null;
    if (!rival || !E.isActive(rival) || missing.some(d => !alone(s, d.id, rival.id) || E.auctionFor(s, d.id) || promised(s, d.id))) continue;
    const ids = missing.map(d => d.id);
    const tries = mine.filter(f => f.parties[1] === rival.id && (f.gives[rival.id] || []).some(a => a.type === "property" && ids.includes(a.propertyId))).length;
    if (tries >= 3) continue;
    const theirStyle = E.isBot(rival) ? styleOf(rival) : STYLE.normal;
    const ask = ids.reduce((sum, id) => sum + keepWorth(s, rival, id, me.id, theirStyle, ids.filter(x => x !== id)), 0);
    const gain = ids.reduce((sum, id) => sum + worth(s, me, id, style, ids.filter(x => x !== id)), 0);
    // A deed of mine (outside my sets and this group) the rival values above what it costs me: a swap.
    let swap = null;
    for (const x of DEEDS) {
      if (x.group === group || !alone(s, x.id, me.id) || s.props[x.id].mortgaged || hasBuildings(s, x.group) || groupComplete(s, x.id, me.id) || E.auctionFor(s, x.id) || promised(s, x.id)) continue;
      const theirs = worth(s, rival, x.id, theirStyle), ours = keepWorth(s, me, x.id, rival.id, style);
      if (theirs > ours && (!swap || theirs - ours > swap.theirs - swap.ours)) swap = { id: x.id, theirs, ours };
    }
    // Cash that makes the rival's verdict a yes (judge: gain ≥ accept × size), with more each try.
    const a = Math.max(0, theirStyle.accept);
    const need = ask * (1 + a) / (1 - a) * [1.03, 1.15, 1.3][tries] - (swap ? swap.theirs : 0);
    const cash = need > 0 ? round10(need) : 0;
    const cost = cash + (swap ? swap.ours : 0) + fee;
    if (gain - cost < 20 || me.cash - cash - fee < reserve) continue;
    if (!cash && !swap) continue;
    const offer = { type: "offer_trade", to: rival.id, properties: ids, cash, ...(swap ? { swap: swap.id } : {}) };
    if (!best || gain - cost > best.edge) best = { edge: gain - cost, offer };
  }
  return best?.offer || null;
}

/* ------------------------------------------------------------------ any time ------------------------------------------------------------------ */

/** A bid at an open auction, up to what the deed is worth to this bot and its cash allows. */
export function bidMove(s, me, a, style = styleOf(me)) {
  if (a.status !== "open" || a.sellerId === me.id) return null;
  const d = DEED[a.propertyId];
  const live = s.props[d.id];
  let value = a.sellerId === E.BANK || a.pct >= 99.99 ? worth(s, me, d.id, style) : Math.round(d.price * a.pct / 100 * 0.8);
  if (live.mortgaged) value -= Math.round(d.mortgage * 1.1 * a.pct / 100);
  let limit = Math.min(Math.round(value * style.bidOver), me.cash - Math.round(cushion(s, me, style) * 0.6));
  // The deed it just declined at list price: never more than that at the bank's auction of it.
  const l = s.turn.landing;
  if (a.sellerId === E.BANK && s.turn.playerId === me.id && l?.propertyId === a.propertyId) limit = Math.min(limit, d.price);
  const floor = Math.max(1, a.reserve || 0);
  if (limit < floor) return null;
  if (a.mode === "silent") {
    if (a.bids.some(b => b.playerId === me.id)) return null;
    const bid = Math.min(limit, round5(limit * (0.8 + 0.15 * noise(salt(s), me.id, a.id))));
    return bid >= floor ? { type: "bid", auction: a.id, amount: bid } : null;
  }
  const top = E.highBid(a);
  if (top?.playerId === me.id) return null;
  // A share on sale is bid on by its size: half a deed opens at half the price and rises in half steps.
  const share = Math.min(1, (a.pct || 100) / 100);
  const next = top ? top.amount + Math.max(style.step, round5(d.price * 0.08 * share)) : Math.max(floor, round5(d.price * 0.4 * share));
  return next <= limit ? { type: "bid", auction: a.id, amount: next } : null;
}

/** What one side of a deal is worth to `me`: deeds by what they do for sets, shares at market, cash at face. */
function sideValue(s, me, assets, { giving, otherId, style }) {
  let total = 0;
  const deeds = (assets || []).filter(a => a.type === "property" && a.pct >= 99.99).map(a => a.propertyId);
  for (const a of assets || []) {
    if (a.type === "cash") total += a.amount;
    else if (a.type === "property") {
      const share = a.pct / 100;
      const along = deeds.filter(id => id !== a.propertyId);
      if (giving) total += keepWorth(s, me, a.propertyId, otherId, style, share >= 0.9999 ? along : []) * share;
      else total += (share >= 0.9999 ? worth(s, me, a.propertyId, style, along) : DEED[a.propertyId].price * share * 0.8) * (s.props[a.propertyId].mortgaged ? 0.55 : 1);
    } else if (a.type === "shares") total += a.shares * (s.stocks[a.companyId]?.price || 0) * (giving ? 1 : 0.95);
    else if (a.type === "jail_card") total += 40 * (a.qty || 1);
  }
  return total;
}

/** Should `me` sign this deal? A verdict, with what more would change its mind. */
export function judge(s, me, f, style = styleOf(me)) {
  if (f.kind !== "trade") return { ok: false, why: "the app's AI players sign only trades it can settle" };
  if (String(f.terms || "").trim()) return { ok: false, why: "it signs only what the app can settle, not written terms" };
  const other = f.parties.find(id => id !== me.id);
  const gets = sideValue(s, me, f.gives?.[other], { giving: false, otherId: other, style });
  const gives = sideValue(s, me, f.gives?.[me.id], { giving: true, otherId: other, style });
  let gain = gets - gives;
  const cond = f.regulator?.condition;
  const levy = cond?.mechanic === "levy" ? cond.value || 0 : 0;
  gain -= levy;
  if (cond?.mechanic === "rent_relief" && f.parties[1] === me.id) gain -= 60;
  if (cond?.mechanic === "no_build") gain -= 40 * (f.gives?.[other] || []).filter(a => a.type === "property").length;
  // Cash it hands over, and the levy: a deal it can't pay for stalls at settlement.
  const cashOut = (f.gives?.[me.id] || []).reduce((sum, a) => sum + (a.type === "cash" ? a.amount : 0), 0) + levy;
  if (cashOut > me.cash) return { ok: false, why: `it can't pay ${E.money(cashOut)} now` };
  // Its own offer was priced when it made it: it signs unless a condition or a change since makes it a loss.
  const mine = f.parties[0] === me.id;
  if (!mine && me.cash - cashOut < cushion(s, me, style) * 0.5) return { ok: false, why: "it would leave too little cash" };
  const size = Math.max(100, gets + gives);
  const need = mine ? 0 : style.accept * size;
  if (gain >= need) return { ok: true, gain: Math.round(gain) };
  if (mine) return { ok: false, why: cond ? "the regulator's condition makes it a loss" : "it no longer pays" };
  return { ok: false, short: round10(need - gain), why: `it wants about ${E.money(round10(need - gain))} more` };
}

function voteChoice(s, me, f, companyId) {
  if (f.kind === "trade") {
    // A company issuing shares in a trade: yes if what it gets back is worth what it gives.
    const side = f.gives?.[companyId] || [], back = f.gives?.[f.parties.find(id => id !== companyId)] || [];
    const value = list => list.reduce((sum, a) => sum + (a.type === "cash" ? a.amount : a.type === "property" ? DEED[a.propertyId].price * a.pct / 100 : a.type === "shares" ? a.shares * (s.stocks[a.companyId]?.price || 0) : 40), 0);
    return value(back) >= value(side) * 0.95 ? "yes" : "no";
  }
  return noise(salt(s), me.id, f.id, "vote") > (f.kind === "merger" ? 0.35 : 0.4) ? "yes" : "no";
}

/** A deal the AI can weigh and the app can settle: a trade of cash, deeds, shares and cards, with no written terms. */
export const botCanJudge = f => f.kind === "trade" && !String(f.terms || "").trim();

function* filingMoves(s, me, style) {
  for (const f of s.filings) {
    // Its own offer that couldn't settle (the cash or a deed is gone): withdrawn, so it doesn't hang on.
    if (f.status === "stalled" && f.parties[0] === me.id && botCanJudge(f)) { yield { type: "withdraw", filing: f.id, why: "it could not settle", say: "stale" }; continue; }
    if (f.status !== "awaiting_signatures") continue;
    if (f.parties.includes(me.id)) {
      // Written terms, a contract, a policy or a merger: the host signs for it or withdraws (views.js says so).
      if (!botCanJudge(f)) continue;
      if (!f.signatures[me.id]) {
        const verdict = judge(s, me, f, style);
        yield verdict.ok ? { type: "sign", filing: f.id, say: "signed" } : { type: "withdraw", filing: f.id, why: verdict.why, say: "declined" };
      } else if (f.parties[0] === me.id && s.round - (f.filedRound || s.round) >= 2) yield { type: "withdraw", filing: f.id, why: "nobody signed it in two rounds", say: "stale" };
      continue;
    }
    for (const [companyId, box] of Object.entries(f.votes || {})) {
      if (box.snapshot?.[me.id] && !box.ballots?.[me.id]) yield { type: "vote", filing: f.id, company: companyId, choice: voteChoice(s, me, f, companyId) };
    }
  }
}

function* anyMoves(s, me, style) {
  for (const a of E.openAuctions(s)) { const bid = bidMove(s, me, a, style); if (bid) yield bid; }
  yield* filingMoves(s, me, style);
  if (s.turn.playerId !== me.id) for (const due of E.openDues(s, me.id)) if (me.cash >= due.amount + 50) yield { type: "pay_due", due: due.id };
}

function* turnMoves(s, me, style) {
  const t = s.turn, l = t.landing;
  if (l && !l.done) yield* landingMoves(s, me, style);
  else if (t.canRoll) {
    if (me.inJail && !t.rolled) yield* jailMoves(s, me, style);
    yield { type: "roll" };
  } else {
    yield* manageMoves(s, me, style);
    yield { type: "end_turn" };
    yield { type: "end_turn", force: true };
  }
  // Nothing on its turn worked: the host takes it from here.
  yield { type: "stuck", why: l && !l.done ? `it can't settle ${SQUARES[l.square].name}` : "it can't finish its turn" };
}

/* ------------------------------------------------------------------ the planner ------------------------------------------------------------------ */

/** A move a seat may make now: a host move, or a device move the remote rules allow. */
function allowed(s, seat, m) {
  if (HOST_MOVES.has(m.type)) return true;
  try { R.authorize(s, seat, R.normalizeMove(m), { roll: true }); return true; } catch { return false; }
}

/** A move's identity for one bot, to remember that it failed on a state. */
export const moveKey = (botId, m) => `${botId} ${keyOf(m)}`;

/**
 * The bot's next move, or null when it has nothing to do. `scope`: "any" for what it may do at any time
 * (bids, deals, votes, bills), "turn" for its turn, or both, those first. On its own turn there is always
 * a turn move (at worst "stuck", for the host). `avoid`: moveKeys that already failed on this state.
 */
export function nextMove(s, botId, { avoid = [], scope = "all" } = {}) {
  const me = s.players.find(p => p.id === botId);
  if (!me || !E.isActive(me) || !E.isBot(me) || s.ended) return null;
  const style = styleOf(me);
  const skip = new Set(avoid);
  const seen = new Set();
  const candidates = [];
  if (scope !== "turn") candidates.push(anyMoves(s, me, style));
  if (scope !== "any" && s.turn.playerId === me.id) candidates.push(turnMoves(s, me, style));
  for (const list of candidates) {
    for (const m of list) {
      const k = moveKey(botId, m);
      if (skip.has(k) || seen.has(k)) continue;
      seen.add(k);
      if (allowed(s, me.id, m)) return m;
    }
  }
  return null;
}

/** Bots in seat order, from the one whose turn it is. */
const seatOrder = s => {
  const start = Math.max(0, s.players.findIndex(p => p.id === s.turn.playerId));
  return [...s.players.slice(start), ...s.players.slice(0, start)].filter(p => E.isActive(p) && E.isBot(p));
};

/**
 * Who at the table moves next, and how: first any bot with a bid, a deal or a vote to answer, in seat order
 * from the current player, then the turn of the bot whose turn it is. Null when only people can move.
 */
export function pickMove(s, { avoid = [] } = {}) {
  if (s.ended) return null;
  const order = seatOrder(s);
  for (const p of order) {
    const move = nextMove(s, p.id, { avoid, scope: "any" });
    if (move) return { botId: p.id, move };
  }
  const cur = order.find(p => p.id === s.turn.playerId);
  const move = cur && nextMove(s, cur.id, { avoid, scope: "turn" });
  return move ? { botId: cur.id, move } : null;
}

/**
 * Open auctions the app runs at a table with bots (the bank's, and any a bot is selling) that no bot will bid
 * on any more: ready to close. The host waits a little first when people could still bid.
 */
export function closableAuctions(s) {
  const order = seatOrder(s);
  if (!order.length || s.ended) return [];
  return E.openAuctions(s).filter(a => (a.sellerId === E.BANK || order.some(p => p.id === a.sellerId)) && !order.some(p => bidMove(s, p, a)));
}

const listNames = ids => ids.map(id => DEED[id]?.name || "a deed").join(" and ");
/** An offer in words: "$450 and Oriental Avenue for Park Place". */
export const offerTitle = m => `${[m.cash > 0 && E.money(m.cash), m.swap && DEED[m.swap]?.name].filter(Boolean).join(" and ")} for ${listNames(m.properties || [])}`;

/** The move in words, for the log line, the toast and the read-aloud. */
export function describe(s, botId, m) {
  const name = E.nameOf(s, botId);
  if (m.type === "bankrupt") return `${name} can't raise ${m.why ? `the ${m.why}` : "the money"} and goes bankrupt to ${E.nameOf(s, m.to)}`;
  if (m.type === "offer_trade") return `${name} offers ${E.nameOf(s, m.to)} ${offerTitle(m)}`;
  if (m.type === "stuck") return `${name} needs the host: ${m.why}`;
  if (m.type === "withdraw" && m.say === "declined") return `${name} declines ${s.filings.find(f => f.id === m.filing)?.title || "the deal"}: ${m.why}`;
  return R.describeMove(s, botId, R.normalizeMove(m));
}

/**
 * Apply a bot's move to the game. Device moves go through R.playMove, the same check a player's own device
 * gets; host moves go to the engine. Throws a GameError if the move no longer fits the state.
 */
export function applyBotMove(s, botId, m, rng = null) {
  const me = s.players.find(p => p.id === botId);
  if (!me || !E.isBot(me)) throw new E.GameError("That seat isn't played by the AI.");
  switch (m.type) {
    case "bankrupt": return E.declareBankruptcy(s, botId, m.to || E.BANK, rng);
    case "offer_trade": {
      const ids = (m.properties || []).filter(id => DEED[id]);
      if (!ids.length) throw new E.GameError("The offer names no deed.");
      const mineOut = [...(m.cash > 0 ? [{ type: "cash", amount: m.cash }] : []), ...(m.swap && DEED[m.swap] ? [{ type: "property", propertyId: m.swap, pct: 100 }] : [])];
      return E.fileTrade(s, {
        proposerId: botId, counterpartyId: m.to, title: `${me.name}: ${offerTitle(m)}`.slice(0, 100),
        gives: { [botId]: mineOut, [m.to]: ids.map(id => ({ type: "property", propertyId: id, pct: 100 })) }
      }, rng);
    }
    case "stuck": throw new E.GameError(m.why || "The AI player is stuck.");
    default: return R.playMove(s, botId, m, { roll: true, rng });
  }
}
