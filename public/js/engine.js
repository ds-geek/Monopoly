/**
 * Boardroom Chaos game engine. Pure functions: every exported action takes a game state and
 * returns a new one (the input is never mutated). Each action is one transaction, so ending a
 * turn — with its settlements, market moves, taxes, and reviews — is a single undo step.
 */
import { SQUARES, DEEDS, GROUP_SIZES, BOARD_SIZE, JAIL_INDEX, OWNABLE_KINDS, deed } from "./board.js";
import { RULEBOOK_VERSION } from "./rules.js";

export const BANK = "BANK";
export const POT = "POT";
export const SCHEMA_VERSION = 6;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;
export const PLAYER_COLORS = Object.freeze(["#ef4444", "#3b82f6", "#22c55e", "#eab308", "#a855f7", "#f97316", "#06b6d4", "#f472b6"]);
export const REGULATOR_MODES = Object.freeze({
  classic: { label: "Classic", approve: 0.10, conditional: 0.40, odds: "10% approved · 40% conditional · 50% rejected" },
  relaxed: { label: "Relaxed", approve: 0.30, conditional: 0.50, odds: "30% approved · 50% conditional · 20% rejected" },
  off: { label: "Off", approve: 1, conditional: 0, odds: "Every filing is approved as written" }
});
export const CONDITION_MECHANICS = Object.freeze(["extra_round", "supermajority", "rent_relief", "disclosure", "asset_lock"]);
export const LOCAL_CONDITIONS = Object.freeze([
  { text: "Settlement waits one extra round.", mechanic: "extra_round", value: 1 },
  { text: "Any required shareholder vote must exceed 60% of record-date shares.", mechanic: "supermajority", value: 60 },
  { text: "The counterparty grants the proposer one rent-free landing on its properties within three rounds of settlement.", mechanic: "rent_relief", value: null },
  { text: "The final terms are read aloud to the whole table before anyone signs.", mechanic: "disclosure", value: null },
  { text: "No property or stock named in this filing may be used in another filing until it settles.", mechanic: "asset_lock", value: null }
]);
const PASS_ROUNDS = 3;

const DEFAULT_SETTINGS = Object.freeze({
  startingCash: 1500,
  goSalary: 200,
  bail: 50,
  freeParking: true,
  regulator: "classic",
  lagRounds: 2,
  legalFee: 25,
  mergerFee: 200,
  dividendRate: 0.2,
  taxInterval: 5
});
const STOCK = Object.freeze({ initialShares: 100, authorizedShares: 150, minPrice: 1, maxPrice: 200 });
const BANK_RULES = Object.freeze({ totalCash: 20580, reserve: 1000, minLoan: 50, maxLoan: 500, term: 3, baseRate: 8, sensitivity: 18, minRate: 5, maxRate: 30, maxSpread: 3 });
const LEDGER_LIMIT = 1500;
const OPEN_FILING = new Set(["awaiting_condition", "awaiting_signatures", "scheduled", "stalled"]);

/* ------------------------------------------------------------------ utilities ------------------------------------------------------------------ */

export const clone = value => globalThis.structuredClone ? structuredClone(value) : JSON.parse(JSON.stringify(value));
export const whole = value => Math.round(Number(value) || 0);
const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const nowIso = () => new Date().toISOString();

/** A user-facing error. `code` lets the UI offer a remedy (e.g. bankruptcy when cash runs out). */
export class GameError extends Error {
  constructor(message, code = "RULE", detail = {}) {
    super(message);
    this.code = code;
    Object.assign(this, detail);
  }
}
const fail = (message, code, detail) => { throw new GameError(message, code, detail); };

function nextId(s, prefix) {
  s.seq = (s.seq || 0) + 1;
  return `${prefix}${s.seq}`;
}

function log(s, type, text, meta = {}) {
  s.ledgerSeq = (s.ledgerSeq || 0) + 1;
  s.ledger.push({ seq: s.ledgerSeq, round: s.round, at: nowIso(), type, text, meta });
  if (s.ledger.length > LEDGER_LIMIT) s.ledger.splice(0, s.ledger.length - LEDGER_LIMIT);
}

/**
 * Run one transaction on a copy of the state and validate the result. Once the game is over only
 * record-keeping (notes, rulings, headlines) is allowed; undo is the way back into play.
 */
export function act(state, mutator, { afterEnd = false } = {}) {
  if (state.ended && !afterEnd) fail("The game is over. Undo the last step to keep playing.");
  const s = clone(state);
  mutator(s);
  s.updatedAt = nowIso();
  validate(s);
  return s;
}

/** Undo support: the snapshot omits the ledger, which is append-only and trimmed on restore. */
export function snapshot(state) {
  const { ledger, ...rest } = state;
  return clone(rest);
}

export function restore(current, snap, label = "last action") {
  const s = upgrade(clone(snap));
  s.ledger = current.ledger.filter(entry => entry.seq <= snap.ledgerSeq);
  s.ledgerSeq = current.ledgerSeq;
  s.seq = Math.max(current.seq || 0, snap.seq || 0);
  log(s, "undo", `Undid: ${label}.`);
  validate(s);
  return s;
}

/* ------------------------------------------------------------------ lookups ------------------------------------------------------------------ */

export function getPlayer(s, id) {
  const found = s.players.find(p => p.id === id);
  if (!found) fail("Player not found.");
  return found;
}
export const isActive = p => Boolean(p) && !p.out;
export const activePlayers = s => s.players.filter(isActive);
export const currentPlayer = s => getPlayer(s, s.turn.playerId);

export function nameOf(s, id) {
  if (id === BANK) return "the bank";
  if (id === POT) return "Free Parking";
  return s.players.find(p => p.id === id)?.name || "someone";
}

/** Deed data merged with its live ownership, mortgage, and building state. */
export function prop(s, id) {
  if (!Object.hasOwn(s.props, String(id))) fail("Property not found.");
  return { ...deed(id), ...s.props[id] };
}
export const props = s => DEEDS.map(d => prop(s, d.id));
const ownersOf = p => p.owners || [];
const ownedPct = (p, id) => ownersOf(p).find(o => o.id === id)?.pct || 0;
const ownedTotal = p => round2(ownersOf(p).reduce((sum, o) => sum + o.pct, 0));
const signature = p => ownersOf(p).map(o => `${o.id}:${o.pct}`).join("|");
const soleOwner = (p, id) => ownersOf(p).length === 1 && ownersOf(p)[0].id === id && Math.abs(ownersOf(p)[0].pct - 100) < 0.001;

function setOwners(s, id, owners) {
  s.props[id].owners = owners
    .filter(o => o.pct > 0.0001)
    .map(o => ({ id: o.id, pct: round2(o.pct) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function ownsWholeGroup(s, id) {
  const p = prop(s, id);
  if (p.kind !== "street" || ownedTotal(p) < 99.999) return false;
  const sig = signature(p);
  const group = DEEDS.filter(d => d.kind === "street" && d.group === p.group);
  return group.length === GROUP_SIZES[p.group] && group.every(d => signature(prop(s, d.id)) === sig && ownedTotal(prop(s, d.id)) >= 99.999);
}
const groupHasBuildings = (s, group) => DEEDS.some(d => d.kind === "street" && d.group === group && s.props[d.id].buildings > 0);

/* ------------------------------------------------------------------ money ------------------------------------------------------------------ */

const feeTarget = s => (s.settings.freeParking ? POT : BANK);
const cashHolder = (s, id) => getPlayer(s, id);

function debit(s, id, amount) {
  if (id === BANK) {
    const fromCash = Math.min(amount, s.bank.cash);
    s.bank.cash -= fromCash;
    s.bank.emergency += amount - fromCash;
    return;
  }
  if (id === POT) {
    if (s.pot < amount) fail("The Free Parking pot does not hold that much.");
    s.pot -= amount;
    return;
  }
  const p = cashHolder(s, id);
  if (p.cash < amount) fail(`${p.name} has ${money(p.cash)} and cannot pay ${money(amount)}.`, "INSUFFICIENT", { playerId: p.id, shortfall: amount - p.cash });
  p.cash -= amount;
}

function credit(s, id, amount) {
  if (id === BANK) {
    const repay = Math.min(amount, s.bank.emergency);
    s.bank.emergency -= repay;
    s.bank.cash += amount - repay;
    return;
  }
  if (id === POT) { s.pot += amount; return; }
  cashHolder(s, id).cash += amount;
}

function pay(s, from, to, amount) {
  const value = whole(amount);
  if (value < 0) fail("Amounts must be positive.");
  if (!value || from === to) return 0;
  debit(s, from, value);
  credit(s, to, value);
  return value;
}

export const money = value => `$${whole(value).toLocaleString("en-US")}`;
export const sharePrice = value => `$${(Number(value) || 0).toFixed(2)}`;

/** Split a whole-dollar total by weight; leftover dollars go to the largest remainders. */
export function allocate(total, weights) {
  const amount = Math.max(0, whole(total));
  const items = weights.map((w, index) => ({ ...w, index, weight: Math.max(0, Number(w.weight) || 0) })).filter(w => w.weight > 0);
  const sum = items.reduce((acc, w) => acc + w.weight, 0);
  if (!amount || !sum) return items.map(({ index, ...w }) => ({ ...w, amount: 0 }));
  const parts = items.map(w => { const exact = amount * w.weight / sum; return { ...w, amount: Math.floor(exact), rest: exact - Math.floor(exact) }; });
  let left = amount - parts.reduce((acc, w) => acc + w.amount, 0);
  [...parts].sort((a, b) => b.rest - a.rest || a.index - b.index).forEach(w => { if (left > 0) { w.amount += 1; left -= 1; } });
  return parts.map(({ index, rest, ...w }) => w);
}

/* ------------------------------------------------------------------ game creation ------------------------------------------------------------------ */

function makeTicker(name, index, taken) {
  const base = String(name || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3).padEnd(3, "X");
  let ticker = base;
  for (let n = 1; taken.has(ticker); n += 1) ticker = `${base.slice(0, 2)}${n}`;
  taken.add(ticker);
  return ticker || `CO${index + 1}`;
}

const cleanName = name => String(name || "").replace(/\s+/g, " ").trim().slice(0, 20);
const listingPrice = startingCash => clamp(Math.round(startingCash / STOCK.initialShares), STOCK.minPrice, STOCK.maxPrice);

function makePlayer(id, name, color, ticker, cash) {
  return { id, name, color, ticker, cash, position: 0, inJail: false, jailTries: 0, jailCards: 0, out: null, mergedInto: null, halfRentUntil: 0, freezeUntil: 0 };
}

function listStock(ticker, companyId, price) {
  return {
    ticker, status: "listed", price, prev: price, change: 0,
    authorized: STOCK.authorizedShares, outstanding: STOCK.initialShares,
    holdings: { [companyId]: STOCK.initialShares }, history: [price]
  };
}

export function createGame(names, options = {}) {
  const clean = names.map(cleanName).filter(Boolean);
  if (clean.length < MIN_PLAYERS || clean.length > MAX_PLAYERS) fail(`Boardroom Chaos needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
  if (new Set(clean.map(n => n.toLowerCase())).size !== clean.length) fail("Player names must be different.");
  const settings = { ...DEFAULT_SETTINGS };
  if (Number.isFinite(Number(options.startingCash)) && Number(options.startingCash) >= 500) settings.startingCash = Math.min(10000, whole(options.startingCash));
  if (REGULATOR_MODES[options.regulator]) settings.regulator = options.regulator;
  if (typeof options.freeParking === "boolean") settings.freeParking = options.freeParking;

  const tickers = new Set();
  const players = clean.map((name, index) => makePlayer(`P${index + 1}`, name, PLAYER_COLORS[index], makeTicker(name, index, tickers), settings.startingCash));
  const startPrice = listingPrice(settings.startingCash);
  const bankCash = Math.max(5000, BANK_RULES.totalCash - players.length * settings.startingCash);
  const s = {
    schemaVersion: SCHEMA_VERSION,
    rulebookVersion: RULEBOOK_VERSION,
    id: `game-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: String(options.name || "Boardroom Chaos").trim().slice(0, 60) || "Boardroom Chaos",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    seq: 0,
    ledgerSeq: 0,
    round: 1,
    settings,
    players,
    turn: freshTurn(players[0].id),
    props: Object.fromEntries(DEEDS.map(d => [d.id, { owners: [], mortgaged: false, buildings: 0 }])),
    supply: { houses: 32, hotels: 12 },
    pot: 0,
    bank: { cash: bankCash, initialCash: bankCash, emergency: 0, spread: 0, rateHistory: [] },
    stocks: Object.fromEntries(players.map(p => [p.id, listStock(p.ticker, p.id, startPrice)])),
    loans: [],
    filings: [],
    dues: [],
    reviews: [],
    passes: [],
    rulings: [],
    news: [],
    ended: null,
    ledger: []
  };
  s.bank.rateHistory.push(bankQuote(s).rate);
  log(s, "game_created", `New game for ${clean.join(", ")}. Everyone starts with ${money(settings.startingCash)}; regulator: ${REGULATOR_MODES[settings.regulator].label}.`);
  validate(s);
  return s;
}

/** A late arrival joins at the end of the turn order with starting cash from the bank and a fresh listing. */
export function addPlayer(state, name) {
  return act(state, s => {
    const clean = cleanName(name);
    if (!clean) fail("Enter the new player's name.");
    if (s.players.length >= MAX_PLAYERS) fail(`A game has at most ${MAX_PLAYERS} seats, counting players who are out.`);
    if (s.players.some(p => p.name.toLowerCase() === clean.toLowerCase())) fail("Player names must be different.");
    let seat = s.players.length + 1;
    while (s.players.some(p => p.id === `P${seat}`) || s.stocks[`P${seat}`]) seat += 1;
    const id = `P${seat}`;
    const color = PLAYER_COLORS.find(c => !s.players.some(p => p.color === c)) || PLAYER_COLORS[s.players.length % PLAYER_COLORS.length];
    const ticker = makeTicker(clean, s.players.length, new Set(Object.values(s.stocks).map(st => st.ticker)));
    s.players.push(makePlayer(id, clean, color, ticker, 0));
    pay(s, BANK, id, s.settings.startingCash);
    const price = listingPrice(s.settings.startingCash);
    s.stocks[id] = listStock(ticker, id, price);
    log(s, "player_joined", `${clean} joined the game with ${money(s.settings.startingCash)} from the bank and lists ${ticker} at ${sharePrice(price)}.`, { playerId: id });
  });
}

function freshTurn(playerId) {
  return { playerId, canRoll: true, rolled: false, doubles: 0, dice: null, landing: null };
}

/* ------------------------------------------------------------------ rent ------------------------------------------------------------------ */

/** Gross rent owed on a property, before splitting among owners. */
export function rentFor(s, id, diceTotal = 0) {
  const p = prop(s, id);
  if (!ownersOf(p).length || p.mortgaged) return { total: 0, note: p.mortgaged ? "Mortgaged — no rent." : "Unowned." };
  const sig = signature(p);
  if (p.kind === "street") {
    if (p.buildings > 0) return { total: p.rents[p.buildings], note: p.buildings === 5 ? "Hotel" : `${p.buildings} house${p.buildings > 1 ? "s" : ""}` };
    return ownsWholeGroup(s, id) ? { total: p.rents[0] * 2, note: "Full colour group (double rent)" } : { total: p.rents[0], note: "Base rent" };
  }
  if (p.kind === "railroad") {
    const count = DEEDS.filter(d => d.kind === "railroad" && !s.props[d.id].mortgaged && signature(prop(s, d.id)) === sig).length;
    return { total: [0, 25, 50, 100, 200][count], note: `${count} railroad${count > 1 ? "s" : ""}` };
  }
  const dice = whole(diceTotal);
  if (dice < 2 || dice > 12) fail("Utility rent needs the dice total (2–12).", "NEEDS_DICE");
  const count = DEEDS.filter(d => d.kind === "utility" && !s.props[d.id].mortgaged && signature(prop(s, d.id)) === sig).length;
  const multiplier = count >= 2 ? 10 : 4;
  return { total: multiplier * dice, note: `${multiplier}× dice (${dice})` };
}

/** What a specific visitor pays: their own share and any exempt owners' shares are excluded, antitrust halves an owner's cut. */
export function rentQuote(s, visitorId, id, diceTotal = 0, exempt = []) {
  const p = prop(s, id);
  const gross = rentFor(s, id, diceTotal);
  const shares = ownersOf(p).filter(o => o.id !== visitorId && !exempt.includes(o.id)).map(o => {
    const owner = s.players.find(pl => pl.id === o.id);
    const factor = owner && owner.halfRentUntil >= s.round ? 0.5 : 1;
    return { id: o.id, weight: o.pct * factor, factor };
  });
  const total = whole(gross.total * shares.reduce((sum, o) => sum + o.weight, 0) / 100);
  return { ...gross, gross: gross.total, total, splits: allocate(total, shares), halved: shares.some(o => o.factor < 1) };
}

/** Rent revenue: 80% stays with the company, 20% goes to its shareholders by holdings. */
function collectRevenue(s, companyId, amount) {
  const stock = s.stocks[companyId];
  if (!stock || stock.status !== "listed") { credit(s, companyId, amount); return; }
  const pool = whole(amount * s.settings.dividendRate);
  credit(s, companyId, amount - pool);
  for (const part of allocate(pool, Object.entries(stock.holdings).map(([id, shares]) => ({ id, weight: shares })))) {
    if (part.amount) credit(s, part.id, part.amount);
  }
}

function applyRent(s, visitorId, id, diceTotal, pass = null) {
  const visitor = getPlayer(s, visitorId);
  if (!isActive(visitor)) fail(`${visitor.name} is not in the game.`);
  const quote = rentQuote(s, visitorId, id, diceTotal, pass ? [pass.grantorId] : []);
  const passNote = pass ? `, rent-free pass from ${nameOf(s, pass.grantorId)}` : "";
  if (pass) { pass.used = true; pass.usedRound = s.round; }
  if (!quote.total) { log(s, "rent", `${visitor.name} owes no rent on ${deed(id).name} (${quote.note}${passNote}).`, { visitorId, propertyId: id, total: 0 }); return quote; }
  debit(s, visitorId, quote.total);
  for (const split of quote.splits) if (split.amount) collectRevenue(s, split.id, split.amount);
  log(s, "rent", `${visitor.name} paid ${money(quote.total)} rent on ${deed(id).name} (${quote.note}${quote.halved ? ", antitrust half rent" : ""}${passNote}).`, { visitorId, propertyId: id, total: quote.total, splits: quote.splits });
  return quote;
}

/** Unused rent-free passes (from a rent-relief condition) the visitor could spend on this property. */
export function usablePasses(s, visitorId, id) {
  const owners = ownersOf(prop(s, id)).map(o => o.id);
  return (s.passes || []).filter(pass => !pass.used && pass.holderId === visitorId && pass.untilRound >= s.round && owners.includes(pass.grantorId) && isActive(s.players.find(p => p.id === pass.grantorId)));
}

function takePass(s, visitorId, id, passId) {
  if (!passId) return null;
  const pass = usablePasses(s, visitorId, id).find(item => item.id === passId);
  if (!pass) fail("That rent-free pass cannot be used here.");
  return pass;
}

export function payRent(state, visitorId, id, diceTotal = 0, { passId = null } = {}) {
  return act(state, s => applyRent(s, visitorId, id, diceTotal, takePass(s, visitorId, id, passId)));
}

/* ------------------------------------------------------------------ simple money actions ------------------------------------------------------------------ */

export function transfer(state, fromId, toId, amount, memo = "") {
  const value = whole(amount);
  if (value <= 0) fail("Enter a positive amount.");
  if (fromId === toId) fail("Choose two different parties.");
  return act(state, s => {
    pay(s, fromId, toId, value);
    log(s, "transfer", `${capital(nameOf(s, fromId))} paid ${nameOf(s, toId)} ${money(value)}${memo ? ` — ${memo}` : ""}.`, { fromId, toId, amount: value, memo });
  });
}
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

export function passGo(state, playerId) {
  return act(state, s => {
    const p = getPlayer(s, playerId);
    if (!isActive(p)) fail("Only an active company collects GO salary.");
    pay(s, BANK, p.id, s.settings.goSalary);
    log(s, "go", `${p.name} collected ${money(s.settings.goSalary)} for passing GO.`, { playerId });
  });
}

export function collectPot(state, playerId) {
  return act(state, s => {
    const p = getPlayer(s, playerId);
    if (!isActive(p)) fail(`${p.name} is not in the game.`);
    if (!s.settings.freeParking) fail("The Free Parking jackpot is off in this game.");
    if (s.pot <= 0) fail("The Free Parking pot is empty.");
    const amount = s.pot;
    pay(s, POT, p.id, amount);
    if (s.turn.playerId === p.id) resolveLanding(s, "collected", ["parking"]);
    log(s, "jackpot", `${p.name} hit the Free Parking jackpot: ${money(amount)}!`, { playerId, amount });
  });
}

/* ------------------------------------------------------------------ property actions ------------------------------------------------------------------ */

function buyFromBank(s, playerId, id, price) {
  const p = prop(s, id);
  const buyer = getPlayer(s, playerId);
  if (!isActive(buyer)) fail("Only an active company can buy property.");
  if (ownersOf(p).length) fail(`${p.name} is already owned.`);
  const amount = whole(price ?? p.price);
  if (amount <= 0) fail("The price must be positive.");
  pay(s, playerId, BANK, amount);
  setOwners(s, id, [{ id: playerId, pct: 100 }]);
  return amount;
}

export function buyProperty(state, playerId, id, price = null) {
  return act(state, s => {
    const amount = buyFromBank(s, playerId, id, price);
    if (s.turn.landing?.propertyId === id) resolveLanding(s, "bought", ["buy"]);
    log(s, "purchase", `${getPlayer(s, playerId).name} bought ${deed(id).name} for ${money(amount)}.`, { playerId, propertyId: id, price: amount });
  });
}

export function recordAuction(state, id, winnerId, price) {
  return act(state, s => {
    const amount = buyFromBank(s, winnerId, id, price);
    if (s.turn.landing?.propertyId === id) resolveLanding(s, "auctioned", ["buy"]);
    log(s, "auction", `${getPlayer(s, winnerId).name} won the auction for ${deed(id).name} at ${money(amount)}.`, { winnerId, propertyId: id, price: amount });
  });
}

export function setMortgage(state, id, mortgaged) {
  return act(state, s => {
    const p = prop(s, id);
    if (!ownersOf(p).length) fail("Only an owned property can be mortgaged.");
    if (p.mortgaged === mortgaged) return;
    if (mortgaged && p.kind === "street" && groupHasBuildings(s, p.group)) fail("Sell every building in the colour group first.");
    const total = mortgaged ? p.mortgage : whole(p.mortgage * 1.1);
    const parts = allocate(total, ownersOf(p).map(o => ({ id: o.id, weight: o.pct })));
    if (mortgaged) { debit(s, BANK, total); parts.forEach(part => credit(s, part.id, part.amount)); }
    else { parts.forEach(part => debit(s, part.id, part.amount)); credit(s, BANK, total); }
    s.props[id].mortgaged = mortgaged;
    log(s, mortgaged ? "mortgage" : "unmortgage", `${p.name} was ${mortgaged ? `mortgaged for ${money(total)}` : `unmortgaged for ${money(total)}`}.`, { propertyId: id, amount: total });
  });
}

/** Add (+1) or sell (−1) one building, enforcing monopolies, even building, supply, and freezes. */
export function changeBuildings(state, id, delta) {
  return act(state, s => {
    const p = prop(s, id);
    if (p.kind !== "street") fail("Only streets can have houses.");
    if (![1, -1].includes(delta)) fail("Build or sell one building at a time.");
    if (!ownsWholeGroup(s, id)) fail(`You need the whole ${p.group} group, with identical ownership, to build.`);
    const group = DEEDS.filter(d => d.kind === "street" && d.group === p.group).map(d => prop(s, d.id));
    if (group.some(g => g.mortgaged)) fail("Unmortgage every property in the group before building.");
    const target = p.buildings + delta;
    if (target < 0 || target > 5) fail(delta > 0 ? "This street already has a hotel." : "There is nothing to sell.");
    const levels = group.map(g => g.buildings);
    if (delta > 0 && p.buildings !== Math.min(...levels)) fail("Build evenly: improve the least-developed street first.");
    if (delta < 0 && p.buildings !== Math.max(...levels)) fail("Sell evenly: start with the most-developed street.");
    if (delta > 0) {
      const frozen = ownersOf(p).map(o => s.players.find(pl => pl.id === o.id)).filter(pl => pl && pl.freezeUntil >= s.round);
      if (frozen.length) fail(`${frozen.map(pl => pl.name).join(" and ")} cannot build until round ${Math.max(...frozen.map(pl => pl.freezeUntil)) + 1} (antitrust).`);
      if (p.buildings < 4) { if (s.supply.houses < 1) fail("The bank is out of houses."); s.supply.houses -= 1; }
      else { if (s.supply.hotels < 1) fail("The bank is out of hotels."); s.supply.hotels -= 1; s.supply.houses += 4; }
    } else if (p.buildings === 5) {
      if (s.supply.houses < 4) fail("The bank needs four houses to break up this hotel.");
      s.supply.hotels += 1; s.supply.houses -= 4;
    } else s.supply.houses += 1;
    const total = delta > 0 ? p.buildCost : whole(p.buildCost / 2);
    const parts = allocate(total, ownersOf(p).map(o => ({ id: o.id, weight: o.pct })));
    if (delta > 0) { parts.forEach(part => debit(s, part.id, part.amount)); credit(s, BANK, total); }
    else { debit(s, BANK, total); parts.forEach(part => credit(s, part.id, part.amount)); }
    s.props[id].buildings = target;
    const label = target === 5 ? "a hotel" : `${target} house${target === 1 ? "" : "s"}`;
    log(s, "buildings", `${p.name} now has ${label} (${delta > 0 ? "paid" : "received"} ${money(total)}).`, { propertyId: id, buildings: target });
  });
}

/* ------------------------------------------------------------------ dice, movement, landing ------------------------------------------------------------------ */

function salary(s, p, reason) {
  pay(s, BANK, p.id, s.settings.goSalary);
  log(s, "go", `${p.name} ${reason} and collected ${money(s.settings.goSalary)}.`, { playerId: p.id });
}

function sendToJail(s, p, reason) {
  p.position = JAIL_INDEX;
  p.inJail = true;
  p.jailTries = 0;
  if (s.turn.playerId === p.id) { s.turn.canRoll = false; s.turn.landing = { square: JAIL_INDEX, kind: "jailed", done: true }; }
  log(s, "jail", `${p.name} went to Jail — ${reason}.`, { playerId: p.id });
}

function landOn(s, p, index) {
  const square = SQUARES[index];
  p.position = index;
  const landing = { square: index, kind: "nothing", done: true };
  if (square.kind === "gotojail") { sendToJail(s, p, "landed on Go to Jail"); return; }
  if (OWNABLE_KINDS.has(square.kind)) {
    const live = prop(s, square.id);
    if (!ownersOf(live).length) Object.assign(landing, { kind: "buy", propertyId: square.id, done: false });
    else if (soleOwner(live, p.id)) Object.assign(landing, { kind: "own", propertyId: square.id });
    else if (live.mortgaged) Object.assign(landing, { kind: "mortgaged", propertyId: square.id });
    else Object.assign(landing, { kind: "rent", propertyId: square.id, done: false });
  } else if (square.kind === "tax") Object.assign(landing, { kind: "tax", amount: square.amount, done: false });
  else if (square.kind === "parking") Object.assign(landing, { kind: "parking", done: !(s.settings.freeParking && s.pot > 0) });
  else if (square.kind === "chance" || square.kind === "chest") Object.assign(landing, { kind: "card", deck: square.kind, done: false });
  else if (square.kind === "jail") landing.kind = "visiting";
  else if (square.kind === "go") landing.kind = "go";
  if (s.turn.playerId === p.id) s.turn.landing = landing;
  log(s, "move", `${p.name} landed on ${square.name}.`, { playerId: p.id, square: index });
}

function advanceBy(s, p, steps) {
  const from = p.position;
  const to = (from + steps) % BOARD_SIZE;
  if (from + steps >= BOARD_SIZE) salary(s, p, to === 0 ? "landed on GO" : "passed GO");
  landOn(s, p, to);
}

/** Mark the open landing as handled, but only when it is of the expected kind. */
function resolveLanding(s, outcome, kinds = null) {
  const landing = s.turn.landing;
  if (!landing || landing.done) return;
  if (kinds && !kinds.includes(landing.kind)) return;
  landing.done = true;
  landing.outcome = outcome;
}

export const rollTwoDice = (rng = Math.random) => [1 + Math.floor(rng() * 6), 1 + Math.floor(rng() * 6)];

/** Apply a dice roll (virtual or typed in from real dice) for the active player. */
export function rollDice(state, a, b) {
  return act(state, s => {
    if (s.ended) fail("The game is over.");
    const d1 = whole(a), d2 = whole(b);
    if (![d1, d2].every(d => d >= 1 && d <= 6)) fail("Each die shows 1 to 6.");
    const p = currentPlayer(s);
    if (!s.turn.canRoll) fail(`${p.name} has already rolled. End the turn first.`);
    const open = s.turn.landing;
    if (open && !open.done) fail(`Settle ${SQUARES[open.square].name} first (or skip it), then roll again.`, "LANDING_OPEN");
    const doubles = d1 === d2;
    s.turn.rolled = true;
    s.turn.dice = [d1, d2];
    s.turn.landing = null;
    log(s, "roll", `${p.name} rolled ${d1} + ${d2} = ${d1 + d2}${doubles ? " (doubles)" : ""}.`, { playerId: p.id, dice: [d1, d2] });
    if (p.inJail) {
      s.turn.canRoll = false;
      if (doubles) {
        p.inJail = false; p.jailTries = 0;
        log(s, "jail", `${p.name} rolled doubles and walked out of Jail.`, { playerId: p.id });
        advanceBy(s, p, d1 + d2);
        return;
      }
      p.jailTries += 1;
      if (p.jailTries < 3) { s.turn.landing = { square: JAIL_INDEX, kind: "jailed", done: true }; log(s, "jail", `${p.name} stays in Jail (attempt ${p.jailTries} of 3).`); return; }
      p.inJail = false; p.jailTries = 0;
      settleBail(s, p, "after three failed attempts");
      advanceBy(s, p, d1 + d2);
      return;
    }
    if (doubles) {
      s.turn.doubles += 1;
      if (s.turn.doubles >= 3) { sendToJail(s, p, "three doubles in a row"); return; }
    }
    s.turn.canRoll = doubles;
    advanceBy(s, p, d1 + d2);
  });
}

function settleBail(s, p, reason) {
  const amount = s.settings.bail;
  if (p.cash >= amount) { pay(s, p.id, feeTarget(s), amount); log(s, "bail", `${p.name} paid ${money(amount)} bail ${reason}.`, { playerId: p.id }); return; }
  s.dues.push({ id: nextId(s, "due"), kind: "bail", playerId: p.id, amount, round: s.round, status: "due", label: "Jail bail" });
  log(s, "bail", `${p.name} owes ${money(amount)} bail ${reason} and must raise it.`, { playerId: p.id });
}

export function goToJail(state, playerId) {
  return act(state, s => {
    const p = getPlayer(s, playerId);
    if (!isActive(p)) fail(`${p.name} is not in the game.`);
    if (p.inJail) fail(`${p.name} is already in Jail.`);
    sendToJail(s, p, "sent by the table");
  });
}

export function addNote(state, text) {
  const note = String(text || "").trim().slice(0, 500);
  if (!note) fail("The note is empty.");
  return act(state, s => log(s, "note", `Note: ${note}`), { afterEnd: true });
}

export function payBail(state, playerId) {
  return act(state, s => {
    const p = getPlayer(s, playerId);
    if (!p.inJail) fail(`${p.name} is not in Jail.`);
    pay(s, p.id, feeTarget(s), s.settings.bail);
    p.inJail = false; p.jailTries = 0;
    log(s, "bail", `${p.name} paid ${money(s.settings.bail)} bail and is free to roll.`, { playerId });
  });
}

export function useJailCard(state, playerId) {
  return act(state, s => {
    const p = getPlayer(s, playerId);
    if (!p.inJail) fail(`${p.name} is not in Jail.`);
    if (p.jailCards < 1) fail(`${p.name} has no Get Out of Jail Free card.`);
    p.jailCards -= 1; p.inJail = false; p.jailTries = 0;
    log(s, "jail", `${p.name} used a Get Out of Jail Free card.`, { playerId });
  });
}

/** Manual correction or card movement: put a token on a square. */
export function moveTo(state, playerId, index, { collectGo = true } = {}) {
  return act(state, s => {
    const p = getPlayer(s, playerId);
    const target = whole(index);
    if (target < 0 || target >= BOARD_SIZE) fail("Choose a square on the board.");
    if (collectGo && target < p.position) salary(s, p, target === 0 ? "advanced to GO" : "passed GO");
    if (p.inJail && target !== JAIL_INDEX) { p.inJail = false; p.jailTries = 0; }
    landOn(s, p, target);
  });
}

export function payLandingTax(state) {
  return act(state, s => {
    const landing = s.turn.landing;
    if (landing?.kind !== "tax" || landing.done) fail("There is no tax square to pay.");
    const p = currentPlayer(s);
    pay(s, p.id, feeTarget(s), landing.amount);
    resolveLanding(s, "paid", ["tax"]);
    log(s, "tax_square", `${p.name} paid ${money(landing.amount)} ${SQUARES[landing.square].name}.`, { playerId: p.id, amount: landing.amount });
  });
}

export function payLandingRent(state, { passId = null } = {}) {
  return act(state, s => {
    const landing = s.turn.landing;
    if (landing?.kind !== "rent" || landing.done) fail("No rent is waiting.");
    const p = currentPlayer(s);
    const pass = takePass(s, p.id, landing.propertyId, passId);
    applyRent(s, p.id, landing.propertyId, s.turn.dice ? s.turn.dice[0] + s.turn.dice[1] : 0, pass);
    resolveLanding(s, pass ? "paid with a rent-free pass" : "paid", ["rent"]);
  });
}

export function waiveLanding(state, reason = "waived") {
  return act(state, s => {
    const landing = s.turn.landing;
    if (!landing || landing.done) fail("Nothing is waiting on this square.");
    resolveLanding(s, reason);
    const square = SQUARES[landing.square];
    log(s, "waived", `${currentPlayer(s).name}: ${square.name} — ${reason}.`);
  });
}

/** Chance / Community Chest: the table reads the physical card, the app does the arithmetic. */
export function applyCard(state, card) {
  return act(state, s => {
    const p = currentPlayer(s);
    const amount = whole(card.amount);
    const others = activePlayers(s).filter(o => o.id !== p.id);
    switch (card.type) {
      case "collect": pay(s, BANK, p.id, amount); log(s, "card", `${p.name} collected ${money(amount)} from the bank (card).`); break;
      case "pay": pay(s, p.id, BANK, amount); log(s, "card", `${p.name} paid the bank ${money(amount)} (card).`); break;
      case "collect_each": others.forEach(o => pay(s, o.id, p.id, amount)); log(s, "card", `${p.name} collected ${money(amount)} from each player (card).`); break;
      case "pay_each": others.forEach(o => pay(s, p.id, o.id, amount)); log(s, "card", `${p.name} paid each player ${money(amount)} (card).`); break;
      case "repairs": {
        const perHouse = whole(card.perHouse), perHotel = whole(card.perHotel);
        let houses = 0, hotels = 0;
        for (const d of DEEDS) {
          const share = ownedPct(prop(s, d.id), p.id) / 100;
          const b = s.props[d.id].buildings;
          if (b === 5) hotels += share; else houses += b * share;
        }
        const total = whole(houses * perHouse + hotels * perHotel);
        pay(s, p.id, BANK, total);
        log(s, "card", `${p.name} paid ${money(total)} for repairs (${round2(houses)} houses, ${round2(hotels)} hotels).`);
        break;
      }
      case "jail_card": p.jailCards += 1; log(s, "card", `${p.name} kept a Get Out of Jail Free card.`); break;
      case "go_to_jail": resolveLanding(s, "card", ["card"]); sendToJail(s, p, "drew a card"); return;
      case "move_to": {
        resolveLanding(s, "card", ["card"]);
        const target = whole(card.square);
        if (target < 0 || target >= BOARD_SIZE) fail("Choose a square on the board.");
        if (target < p.position || target === 0) salary(s, p, target === 0 ? "advanced to GO" : "passed GO");
        landOn(s, p, target);
        return;
      }
      case "back_three": resolveLanding(s, "card", ["card"]); landOn(s, p, (p.position + BOARD_SIZE - 3) % BOARD_SIZE); return;
      default: fail("Unknown card.");
    }
    resolveLanding(s, "card", ["card"]);
  });
}

/* ------------------------------------------------------------------ bank loans ------------------------------------------------------------------ */

export function bankQuote(s) {
  const cash = s.bank.cash;
  const base = s.bank.emergency > 0 ? BANK_RULES.maxRate
    : clamp(BANK_RULES.baseRate + (1 - cash / Math.max(1, s.bank.initialCash)) * BANK_RULES.sensitivity, BANK_RULES.minRate, BANK_RULES.maxRate);
  const rate = clamp(Math.round(base + (s.bank.emergency > 0 ? 0 : s.bank.spread)), BANK_RULES.minRate, BANK_RULES.maxRate);
  const available = s.bank.emergency > 0 ? 0 : Math.max(0, cash - BANK_RULES.reserve);
  return { rate, base: Math.round(base), spread: s.bank.spread, cash, emergency: s.bank.emergency, available, min: BANK_RULES.minLoan, max: Math.min(BANK_RULES.maxLoan, available), term: BANK_RULES.term };
}

export const openLoans = (s, borrowerId) => s.loans.filter(l => ["active", "delinquent"].includes(l.status) && (!borrowerId || l.borrowerId === borrowerId));

export function takeLoan(state, borrowerId, principal) {
  return act(state, s => {
    const p = getPlayer(s, borrowerId);
    if (!isActive(p)) fail("Only an active company can borrow.");
    if (openLoans(s, borrowerId).length) fail(`${p.name} already has an unpaid bank loan.`);
    const q = bankQuote(s);
    const amount = whole(principal);
    if (amount < q.min) fail(`Bank loans start at ${money(q.min)}.`);
    if (amount > q.max) fail(q.max < q.min ? "The bank is not lending right now." : `The bank can lend at most ${money(q.max)} today.`);
    const interest = whole(amount * q.rate / 100);
    const loan = { id: nextId(s, "loan"), borrowerId, principal: amount, rate: q.rate, interest, balance: amount + interest, createdRound: s.round, dueRound: s.round + q.term, status: "active" };
    pay(s, BANK, borrowerId, amount);
    s.loans.push(loan);
    log(s, "loan", `${p.name} borrowed ${money(amount)} at ${q.rate}%: ${money(loan.balance)} due by round ${loan.dueRound}.`, { loanId: loan.id });
  });
}

export function repayLoan(state, loanId) {
  return act(state, s => {
    const loan = s.loans.find(l => l.id === loanId);
    if (!loan || !["active", "delinquent"].includes(loan.status)) fail("That loan is not open.");
    pay(s, loan.borrowerId, BANK, loan.balance);
    loan.status = "repaid";
    loan.repaidRound = s.round;
    log(s, "loan_repaid", `${nameOf(s, loan.borrowerId)} repaid the bank ${money(loan.balance)}.`, { loanId });
  });
}

/* ------------------------------------------------------------------ stocks ------------------------------------------------------------------ */

export const holding = (s, companyId, holderId) => s.stocks[companyId]?.holdings[holderId] || 0;

function moveShares(s, companyId, fromId, toId, shares, issue) {
  const stock = s.stocks[companyId];
  if (!stock || stock.status !== "listed") fail("That stock is not listed.");
  const qty = whole(shares);
  if (qty <= 0) fail("Share counts must be positive whole numbers.");
  if (issue) {
    if (fromId !== companyId) fail("Only the company itself can issue its new shares.");
    if (stock.outstanding + qty > stock.authorized) fail(`${stock.ticker} can issue only ${stock.authorized - stock.outstanding} more shares.`);
    stock.outstanding += qty;
  } else {
    if ((stock.holdings[fromId] || 0) < qty) fail(`${nameOf(s, fromId)} holds fewer than ${qty} ${stock.ticker} shares.`);
    stock.holdings[fromId] -= qty;
    if (!stock.holdings[fromId]) delete stock.holdings[fromId];
  }
  stock.holdings[toId] = (stock.holdings[toId] || 0) + qty;
}

/** Book value per share: the company's net worth spread over its outstanding shares. */
export function bookValue(s, companyId) {
  const stock = s.stocks[companyId];
  return stock?.outstanding ? Math.max(1, netWorth(s, companyId) / stock.outstanding) : 0;
}

function moveMarket(s, rng) {
  const moves = [];
  for (const [companyId, stock] of Object.entries(s.stocks)) {
    if (stock.status !== "listed") continue;
    const book = bookValue(s, companyId);
    const noise = (rng() - 0.5) * 0.14;
    const pull = clamp(0.15 * (book / stock.price - 1), -0.08, 0.08);
    const shock = rng() < 0.07 ? (rng() - 0.5) * 0.4 : 0;
    const change = clamp(noise + pull + shock, -0.3, 0.3);
    stock.prev = stock.price;
    stock.price = clamp(round2(stock.price * (1 + change)), STOCK.minPrice, STOCK.maxPrice);
    stock.change = stock.prev ? round2((stock.price / stock.prev - 1) * 100) : 0;
    stock.history.push(stock.price);
    if (stock.history.length > 30) stock.history.shift();
    moves.push({ companyId, ticker: stock.ticker, from: stock.prev, to: stock.price, change: stock.change, shock: Boolean(shock) });
  }
  s.lastMoves = { round: s.round, moves };
  log(s, "market", `Market close: ${moves.map(m => `${m.ticker} ${sharePrice(m.to)} (${m.change >= 0 ? "+" : ""}${m.change}%)`).join(" · ")}.`, { moves });
}

/* ------------------------------------------------------------------ filings ------------------------------------------------------------------ */

export const ASSET_TYPES = Object.freeze(["cash", "property", "shares", "jail_card"]);

function normalizeAsset(raw) {
  const type = raw?.type;
  if (type === "cash") return { type, amount: whole(raw.amount) };
  if (type === "property") {
    const propertyId = String(raw.propertyId);
    if (!DEEDS.some(d => d.id === propertyId)) fail("Unknown property in this filing.");
    return { type, propertyId, pct: round2(raw.pct ?? 100) };
  }
  if (type === "shares") return { type, companyId: String(raw.companyId), shares: whole(raw.shares), issue: Boolean(raw.issue) };
  if (type === "jail_card") return { type, qty: Math.max(1, whole(raw.qty ?? 1)) };
  fail("Unknown asset in this filing.");
}

/** The open filing (with an asset-lock condition) that already names this asset, if any. */
function lockingFiling(s, asset) {
  return s.filings.find(f => ["awaiting_signatures", "scheduled", "stalled"].includes(f.status) && f.regulator?.condition?.mechanic === "asset_lock"
    && Object.values(f.gives || {}).flat().some(a => (asset.type === "property" && a.type === "property" && a.propertyId === asset.propertyId)
      || (asset.type === "shares" && a.type === "shares" && a.companyId === asset.companyId)));
}

/** Check what one side promises, adding up repeats: listing the same deed or card twice cannot overcommit. */
function checkAssets(s, giverId, assets) {
  const deeds = {}, held = {}, issued = {};
  let cards = 0;
  for (const a of assets) {
    if (a.type === "cash" && a.amount <= 0) fail("Cash in a filing must be positive.");
    if (a.type === "property") {
      const p = prop(s, a.propertyId);
      if (!(a.pct > 0 && a.pct <= 100)) fail("A property share must be more than 0% and at most 100%.");
      if (p.kind === "street" && groupHasBuildings(s, p.group)) fail(`Sell the buildings on the ${p.group} group before trading ${p.name}.`);
      deeds[a.propertyId] = (deeds[a.propertyId] || 0) + a.pct;
    }
    if (a.type === "shares") {
      const stock = s.stocks[a.companyId];
      if (!stock || stock.status !== "listed") fail("That stock is not listed.");
      if (a.shares <= 0) fail("Share counts must be positive.");
      if (a.issue && a.companyId !== giverId) fail("Only the company itself can issue its new shares.");
      const bucket = a.issue ? issued : held;
      bucket[a.companyId] = (bucket[a.companyId] || 0) + a.shares;
    }
    if (a.type === "jail_card") cards += a.qty;
    const lock = (a.type === "property" || a.type === "shares") && lockingFiling(s, a);
    if (lock) fail(`${a.type === "property" ? prop(s, a.propertyId).name : `${s.stocks[a.companyId].ticker} stock`} is locked by “${lock.title}” until it settles.`);
  }
  for (const [id, pct] of Object.entries(deeds)) {
    if (ownedPct(prop(s, id), giverId) + 0.001 < pct) fail(`${nameOf(s, giverId)} does not own ${round2(pct)}% of ${prop(s, id).name}.`);
  }
  for (const [id, shares] of Object.entries(held)) {
    if (holding(s, id, giverId) < shares) fail(`${nameOf(s, giverId)} holds fewer than ${shares} ${s.stocks[id].ticker} shares.`);
  }
  for (const [id, shares] of Object.entries(issued)) {
    const stock = s.stocks[id];
    if (stock.outstanding + shares > stock.authorized) fail(`${stock.ticker} can issue only ${stock.authorized - stock.outstanding} more shares.`);
  }
  if (cards > getPlayer(s, giverId).jailCards) fail(`${nameOf(s, giverId)} has ${getPlayer(s, giverId).jailCards || "no"} Get Out of Jail Free card${getPlayer(s, giverId).jailCards === 1 ? "" : "s"} to give.`);
}

function voteBox(s, companyId) {
  const stock = s.stocks[companyId];
  return { snapshot: { ...stock.holdings }, total: stock.outstanding, ballots: {} };
}

export function voteTally(box, threshold = 50) {
  let yes = 0, no = 0;
  for (const [holder, shares] of Object.entries(box.snapshot)) {
    if (box.ballots[holder] === "yes") yes += shares;
    if (box.ballots[holder] === "no") no += shares;
  }
  const undecided = box.total - yes - no;
  const pct = n => (box.total ? (n / box.total) * 100 : 0);
  return { yes, no, undecided, yesPct: round2(pct(yes)), passed: pct(yes) > threshold, impossible: pct(yes + undecided) <= threshold };
}

export const isOpenFiling = f => OPEN_FILING.has(f.status);

function openFiling(s, filing, rng) {
  const sponsor = filing.parties[0];
  const fees = [[s.settings.legalFee, "legal fee"]];
  if (filing.kind === "merger") fees.push([s.settings.mergerFee, "merger fee"]);
  for (const [amount] of fees) pay(s, sponsor, feeTarget(s), amount);
  filing.fee = fees.reduce((sum, [amount]) => sum + amount, 0);
  s.filings.unshift(filing);
  log(s, "filing", `${nameOf(s, sponsor)} filed “${filing.title}” (${money(filing.fee)} in fees).`, { filingId: filing.id, kind: filing.kind });
  const mode = REGULATOR_MODES[s.settings.regulator] || REGULATOR_MODES.classic;
  if (filing.kind !== "contract") {
    const draw = clamp(Number(rng()), 0, 0.999999);
    const outcome = draw < mode.approve ? "approved" : draw < mode.approve + mode.conditional ? "conditional" : "rejected";
    filing.regulator = { outcome, draw: Math.floor(draw * 100) + 1, condition: null };
    log(s, "regulator", `Regulator: “${filing.title}” ${outcome === "conditional" ? "approved with a condition" : outcome}.`, { filingId: filing.id, outcome });
    if (outcome === "rejected") { filing.status = "rejected"; filing.note = "Rejected by the regulator."; return; }
    if (outcome === "conditional") { filing.status = "awaiting_condition"; return; }
  }
  filing.status = "awaiting_signatures";
  signInto(s, filing, sponsor);
}

function newFiling(s, kind, parties, title, terms) {
  return {
    id: nextId(s, "F"), kind, title: String(title || "").trim().slice(0, 100), terms: String(terms || "").trim().slice(0, 3000),
    parties, gives: {}, status: "draft", regulator: null, signatures: {}, votes: {}, threshold: 50, extraRounds: 0,
    fee: 0, filedRound: s.round, readyRound: null, settleRound: null, settledRound: null, note: ""
  };
}

function assertActiveParties(s, ids) {
  for (const id of ids) if (!isActive(getPlayer(s, id))) fail(`${nameOf(s, id)} is no longer an active company.`);
}

export function fileTrade(state, input, rng = Math.random) {
  return act(state, s => {
    const a = input.proposerId, b = input.counterpartyId;
    if (!a || !b || a === b) fail("Choose two different companies.");
    assertActiveParties(s, [a, b]);
    const gives = { [a]: (input.gives?.[a] || []).map(normalizeAsset), [b]: (input.gives?.[b] || []).map(normalizeAsset) };
    if (!gives[a].length && !gives[b].length && !String(input.terms || "").trim()) fail("Add something to the trade: cash, property, shares, a card, or terms.");
    checkAssets(s, a, gives[a]);
    checkAssets(s, b, gives[b]);
    const f = newFiling(s, "trade", [a, b], input.title || `${nameOf(s, a)} ⇄ ${nameOf(s, b)}`, input.terms);
    f.gives = gives;
    for (const asset of [...gives[a], ...gives[b]]) if (asset.type === "shares" && asset.issue) f.votes[asset.companyId] = voteBox(s, asset.companyId);
    openFiling(s, f, rng);
  });
}

export function fileContract(state, input) {
  return act(state, s => {
    const parties = [...new Set(input.parties || [])];
    if (!parties.length) fail("A contract needs at least one party.");
    assertActiveParties(s, parties);
    if (!String(input.terms || "").trim()) fail("Write the contract terms.");
    const f = newFiling(s, "contract", parties, input.title || "Contract", input.terms);
    openFiling(s, f, Math.random);
    refreshFiling(s, f);
  });
}

export function filePolicy(state, input, rng = Math.random) {
  return act(state, s => {
    const companyId = input.companyId;
    assertActiveParties(s, [companyId]);
    if (!String(input.terms || "").trim()) fail("Write the policy.");
    const f = newFiling(s, "policy", [companyId], input.title || `${nameOf(s, companyId)} policy`, input.terms);
    f.votes[companyId] = voteBox(s, companyId);
    openFiling(s, f, rng);
    refreshFiling(s, f);
  });
}

export function fileMerger(state, input, rng = Math.random) {
  return act(state, s => {
    const { acquirerId, targetId } = input;
    if (!acquirerId || !targetId || acquirerId === targetId) fail("Choose two different companies.");
    assertActiveParties(s, [acquirerId, targetId]);
    if (s.filings.some(f => f.kind === "merger" && isOpenFiling(f) && f.parties.some(id => [acquirerId, targetId].includes(id)))) fail("One of these companies already has a merger in progress.");
    const a = s.stocks[acquirerId], t = s.stocks[targetId];
    const f = newFiling(s, "merger", [acquirerId, targetId], input.title || `${a.ticker} acquires ${t.ticker}`, input.terms);
    f.ratio = round2(t.price / Math.max(1, a.price));
    f.votes[acquirerId] = voteBox(s, acquirerId);
    f.votes[targetId] = voteBox(s, targetId);
    openFiling(s, f, rng);
    refreshFiling(s, f);
  });
}

function findFiling(s, id) {
  const f = s.filings.find(item => item.id === id);
  if (!f) fail("Filing not found.");
  return f;
}

/**
 * The condition mechanics that change something for this filing: a higher vote threshold needs a
 * vote, and rent relief and asset locks need two trading parties with named assets.
 */
export function conditionMechanics(f) {
  const list = ["extra_round", "disclosure"];
  if (Object.keys(f?.votes || {}).length) list.push("supermajority");
  if (f?.kind === "trade") list.push("rent_relief", "asset_lock");
  return list;
}

/** Regulator condition (written by the AI clerk, or a local fallback). Clears earlier signatures. */
export function setCondition(state, filingId, condition) {
  return act(state, s => {
    const f = findFiling(s, filingId);
    if (f.status !== "awaiting_condition") fail("This filing is not waiting for a condition.");
    const allowed = conditionMechanics(f);
    // A mechanic that cannot apply to this filing is replaced by a house condition, so text and effect always match.
    const usable = allowed.includes(condition?.mechanic) ? condition : { ...LOCAL_CONDITIONS.find(c => c.mechanic === allowed[0]), source: "house" };
    const mechanic = usable.mechanic;
    const text = String(usable.text || "").trim().slice(0, 400) || LOCAL_CONDITIONS.find(c => c.mechanic === mechanic).text;
    f.regulator.condition = { text, mechanic, source: String(usable.source || "house").slice(0, 60) };
    if (mechanic === "extra_round") f.extraRounds = 1;
    if (mechanic === "supermajority") f.threshold = 60;
    f.signatures = {};
    for (const box of Object.values(f.votes)) box.ballots = {};
    f.status = "awaiting_signatures";
    log(s, "condition", `Condition on “${f.title}”: ${text}`, { filingId, mechanic });
  }, { afterEnd: true });
}

export function localCondition(rng = Math.random, filing = null) {
  const allowed = filing ? conditionMechanics(filing) : CONDITION_MECHANICS;
  const pool = LOCAL_CONDITIONS.filter(c => allowed.includes(c.mechanic));
  return { ...pool[Math.floor(clamp(Number(rng()), 0, 0.999999) * pool.length)], source: "house" };
}

function signInto(s, f, partyId) {
  f.signatures[partyId] = s.round;
  for (const box of Object.values(f.votes)) {
    if (box.snapshot[partyId] && !box.ballots[partyId]) box.ballots[partyId] = "yes";
  }
}

export function signFiling(state, filingId, partyId) {
  return act(state, s => {
    const f = findFiling(s, filingId);
    if (!f.parties.includes(partyId)) fail("Only a party to the filing can sign it.");
    if (f.status !== "awaiting_signatures") fail("This filing is not open for signatures.");
    signInto(s, f, partyId);
    log(s, "signed", `${nameOf(s, partyId)} signed “${f.title}”.`, { filingId, partyId });
    refreshFiling(s, f);
  });
}

export function castVote(state, filingId, companyId, holderId, choice) {
  return act(state, s => {
    const f = findFiling(s, filingId);
    if (f.status !== "awaiting_signatures") fail("Voting is not open on this filing.");
    const box = f.votes[companyId];
    if (!box) fail("This company does not vote on the filing.");
    if (!box.snapshot[holderId]) fail("Only shareholders on the filing date may vote.");
    if (!["yes", "no"].includes(choice)) fail("Vote yes or no.");
    box.ballots[holderId] = choice;
    log(s, "vote", `${nameOf(s, holderId)} voted ${choice.toUpperCase()} with ${box.snapshot[holderId]} ${s.stocks[companyId].ticker} shares on “${f.title}”.`, { filingId, companyId, holderId, choice });
    refreshFiling(s, f);
  });
}

function refreshFiling(s, f) {
  if (f.status !== "awaiting_signatures") return;
  for (const [companyId, box] of Object.entries(f.votes)) {
    if (voteTally(box, f.threshold).impossible) {
      f.status = "rejected";
      f.note = `The ${s.stocks[companyId].ticker} shareholder vote failed.`;
      log(s, "vote_failed", `“${f.title}” failed: ${f.note}`, { filingId: f.id });
      return;
    }
  }
  const signed = f.parties.every(id => f.signatures[id]);
  const voted = Object.values(f.votes).every(box => voteTally(box, f.threshold).passed);
  if (!signed || !voted) return;
  f.readyRound = s.round;
  if (f.kind === "contract") {
    f.status = "active"; f.settledRound = s.round;
    log(s, "contract", `Contract “${f.title}” is now binding.`, { filingId: f.id });
    return;
  }
  f.settleRound = s.round + s.settings.lagRounds + f.extraRounds;
  f.status = "scheduled";
  log(s, "scheduled", `“${f.title}” is fully signed and settles in round ${f.settleRound}.`, { filingId: f.id });
}

export function withdrawFiling(state, filingId, partyId) {
  return act(state, s => {
    const f = findFiling(s, filingId);
    if (!isOpenFiling(f)) fail("Only an open filing can be withdrawn.");
    if (partyId && !f.parties.includes(partyId)) fail("Only a party can withdraw a filing.");
    f.status = "withdrawn";
    f.note = partyId ? `Withdrawn by ${nameOf(s, partyId)}.` : "Withdrawn.";
    log(s, "withdrawn", `“${f.title}” was withdrawn${partyId ? ` by ${nameOf(s, partyId)}` : ""}. Fees are not refunded.`, { filingId });
  });
}

/** Mark binding terms: a contract (fulfilled, breached, void), a trade's written terms, or repeal (void) a policy in force. */
export function setContractStatus(state, filingId, status) {
  return act(state, s => {
    const f = findFiling(s, filingId);
    if (!["active", "fulfilled", "breached", "void"].includes(status)) fail("Unknown contract status.");
    const markable = f.kind === "contract" ? ["active", "fulfilled", "breached", "void"].includes(f.status)
      : f.kind === "policy" ? f.status === "active" && status === "void"
      : f.kind === "trade" && f.status === "settled" && Boolean(f.terms);
    if (!markable) fail(f.kind === "policy" ? "Only a policy in force can be repealed." : "Only binding terms can be marked.");
    f.termsStatus = status;
    if (f.kind !== "trade") f.status = status;
    const verb = f.kind === "policy" ? "repealed" : `marked ${status}`;
    log(s, "contract_status", `“${f.title}” ${verb}.`, { filingId, status });
  });
}

/** Try to settle a scheduled filing on a trial copy; only a complete success is kept. */
function trySettle(s, f) {
  const trial = clone(s);
  const tf = trial.filings.find(item => item.id === f.id);
  try {
    if (tf.kind === "trade") executeTrade(trial, tf);
    else if (tf.kind === "policy") { tf.status = "active"; log(trial, "policy", `Policy “${tf.title}” is now in force.`, { filingId: tf.id }); }
    else if (tf.kind === "merger") executeMerger(trial, tf);
    if (tf.kind !== "policy") tf.status = "settled";
    tf.settledRound = trial.round;
    tf.note = "";
    if (tf.terms && tf.kind === "trade") tf.termsStatus = "active";
    if (tf.kind === "trade" && tf.regulator?.condition?.mechanic === "rent_relief") grantPass(trial, tf);
    for (const key of Object.keys(s)) delete s[key];
    Object.assign(s, trial);
  } catch (error) {
    if (!(error instanceof GameError)) throw error;
    if (f.status !== "stalled" || f.note !== error.message) log(s, "stalled", `“${f.title}” could not settle: ${error.message}`, { filingId: f.id });
    f.status = "stalled";
    f.note = error.message;
  }
}

function executeTrade(s, f) {
  const [a, b] = f.parties;
  for (const [from, to] of [[a, b], [b, a]]) {
    for (const asset of f.gives[from] || []) {
      if (asset.type === "cash") pay(s, from, to, asset.amount);
      if (asset.type === "property") {
        const p = prop(s, asset.propertyId);
        if (p.kind === "street" && groupHasBuildings(s, p.group)) fail(`The ${p.group} group still has buildings.`);
        if (ownedPct(p, from) + 0.001 < asset.pct) fail(`${nameOf(s, from)} no longer owns ${asset.pct}% of ${p.name}.`);
        if (p.mortgaged) pay(s, to, BANK, whole(p.mortgage * 0.1 * asset.pct / 100));
        const owners = ownersOf(p).map(o => ({ ...o }));
        owners.find(o => o.id === from).pct -= asset.pct;
        const existing = owners.find(o => o.id === to);
        if (existing) existing.pct += asset.pct; else owners.push({ id: to, pct: asset.pct });
        setOwners(s, asset.propertyId, owners);
      }
      if (asset.type === "shares") moveShares(s, asset.companyId, from, to, asset.shares, asset.issue);
      if (asset.type === "jail_card") {
        const giver = getPlayer(s, from);
        if (giver.jailCards < asset.qty) fail(`${giver.name} no longer has the promised Jail card.`);
        giver.jailCards -= asset.qty;
        getPlayer(s, to).jailCards += asset.qty;
      }
    }
  }
  log(s, "settled", `“${f.title}” settled.`, { filingId: f.id });
}

/** Rent relief: the counterparty owes the proposer one rent-free landing for the next few rounds. */
function grantPass(s, f) {
  const [holderId, grantorId] = f.parties;
  const pass = { id: nextId(s, "pass"), holderId, grantorId, untilRound: s.round + PASS_ROUNDS, filingId: f.id, used: false, usedRound: null };
  s.passes.push(pass);
  log(s, "pass", `${nameOf(s, holderId)} holds a rent-free landing on ${nameOf(s, grantorId)}'s properties until round ${pass.untilRound}.`, { passId: pass.id });
}

function executeMerger(s, f) {
  const [acquirerId, targetId] = f.parties;
  const acquirer = getPlayer(s, acquirerId), target = getPlayer(s, targetId);
  if (!isActive(acquirer) || !isActive(target)) fail("Both companies must still be active.");
  acquirer.cash += target.cash; target.cash = 0;
  acquirer.jailCards += target.jailCards; target.jailCards = 0;
  for (const d of DEEDS) {
    const p = prop(s, d.id);
    const share = ownedPct(p, targetId);
    if (!share) continue;
    const owners = ownersOf(p).filter(o => o.id !== targetId).map(o => ({ ...o }));
    const existing = owners.find(o => o.id === acquirerId);
    if (existing) existing.pct += share; else owners.push({ id: acquirerId, pct: share });
    setOwners(s, d.id, owners);
  }
  for (const [companyId, stock] of Object.entries(s.stocks)) {
    if (companyId === targetId || !stock.holdings[targetId]) continue;
    stock.holdings[acquirerId] = (stock.holdings[acquirerId] || 0) + stock.holdings[targetId];
    delete stock.holdings[targetId];
  }
  const aStock = s.stocks[acquirerId], tStock = s.stocks[targetId];
  let issued = 0;
  for (const [holder, shares] of Object.entries(tStock.holdings)) {
    const converted = Math.round(shares * f.ratio);
    if (converted <= 0) continue;
    aStock.holdings[holder] = (aStock.holdings[holder] || 0) + converted;
    issued += converted;
  }
  aStock.outstanding += issued;
  aStock.authorized = Math.max(aStock.authorized, aStock.outstanding + 25);
  tStock.status = "delisted"; tStock.holdings = {}; tStock.outstanding = 0;
  for (const loan of openLoans(s, targetId)) loan.borrowerId = acquirerId;
  for (const due of s.dues) if (due.playerId === targetId && due.status === "due") due.playerId = acquirerId;
  for (const other of s.filings) {
    if (other.id !== f.id && isOpenFiling(other) && other.parties.includes(targetId)) { other.status = "void"; other.note = "Void: a party merged away."; }
  }
  closeReviews(s, targetId, `${target.name} merged into ${acquirer.name}`);
  target.out = "merged"; target.mergedInto = acquirerId; target.inJail = false;
  log(s, "merger", `${acquirer.name} absorbed ${target.name}. ${tStock.ticker} shares converted at ${f.ratio} ${aStock.ticker} each; ${target.name} no longer takes turns.`, { filingId: f.id });
  if (activePlayers(s).length <= 1) finish(s, "one company owns the board");
}

/* ------------------------------------------------------------------ taxes, dues, antitrust ------------------------------------------------------------------ */

export function taxBill(s, playerId) {
  let taxable = 0;
  for (const d of DEEDS) {
    const p = prop(s, d.id);
    const share = ownedPct(p, playerId);
    if (!share) continue;
    taxable += ((p.mortgaged ? p.price / 2 : p.price) + p.buildings * (p.buildCost || 0)) * share / 100;
  }
  const propertyTax = taxable > 0 ? Math.max(10, Math.round(taxable * 0.03 / 10) * 10) : 0;
  const worth = netWorth(s, playerId);
  const incomeTax = worth >= 5000 ? 250 : worth >= 4000 ? 175 : worth >= 3000 ? 100 : worth >= 2000 ? 50 : 0;
  return { taxable: whole(taxable), propertyTax, worth, incomeTax, total: propertyTax + incomeTax };
}

function taxDay(s, completedRound) {
  const interval = s.settings.taxInterval;
  if (!interval || completedRound % interval !== 0) return;
  const lines = [];
  for (const p of activePlayers(s)) {
    const bill = taxBill(s, p.id);
    if (!bill.total) continue;
    s.dues.push({ id: nextId(s, "due"), kind: "tax", playerId: p.id, amount: bill.total, round: s.round, status: "due", label: `Tax Day (round ${completedRound})`, detail: bill });
    lines.push(`${p.name} ${money(bill.total)}`);
  }
  log(s, "tax_day", `Tax Day after round ${completedRound}: ${lines.join(", ") || "nobody owes anything"}.`);
}

export const openDues = (s, playerId) => s.dues.filter(d => d.status === "due" && (!playerId || d.playerId === playerId));

export function payDue(state, dueId) {
  return act(state, s => {
    const due = s.dues.find(d => d.id === dueId);
    if (!due || due.status !== "due") fail("Nothing is owed on that bill.");
    pay(s, due.playerId, feeTarget(s), due.amount);
    due.status = "paid";
    due.paidRound = s.round;
    log(s, "due_paid", `${nameOf(s, due.playerId)} paid ${money(due.amount)} — ${due.label}.`, { dueId });
  });
}

export function antitrustTriggers(s, companyId) {
  const p = getPlayer(s, companyId);
  if (!isActive(p)) return [];
  const railroads = DEEDS.filter(d => d.kind === "railroad" && soleOwner(prop(s, d.id), companyId)).length;
  const groups = Object.keys(GROUP_SIZES).filter(group => DEEDS.filter(d => d.kind === "street" && d.group === group).every(d => soleOwner(prop(s, d.id), companyId))).length;
  const merged = s.filings.some(f => f.kind === "merger" && f.status === "settled" && f.parties[0] === companyId);
  return [merged && "completed a merger", railroads === 4 && "owns all four railroads", groups >= 3 && "owns three colour groups"].filter(Boolean);
}

/** A deed the company could be forced to auction: wholly its own, unmortgaged, with no buildings. */
const divestible = (s, companyId, id) => soleOwner(prop(s, id), companyId) && !s.props[id].mortgaged && !s.props[id].buildings;

/** The deeds an open forced-sale review can still use. */
export function divestOptions(s, review) {
  return (review.eligible || []).filter(id => divestible(s, review.companyId, id));
}

function closeReviews(s, companyId, why) {
  for (const r of s.reviews) {
    if (r.companyId === companyId && r.status === "auction_due") { r.status = "void"; r.note = why; }
  }
}

/**
 * Reviews run after every turn. A penalty lasts at least one full round: a review at the start of a
 * round covers that round, one later in a round covers the rest of it and all of the next.
 */
function antitrustSweep(s, rng, roundStart) {
  const until = roundStart ? s.round : s.round + 1;
  for (const r of s.reviews.filter(item => item.status === "auction_due")) {
    if (!isActive(s.players.find(p => p.id === r.companyId))) { r.status = "void"; continue; }
    if (divestOptions(s, r).length) continue;
    r.status = "fined";
    s.dues.push({ id: nextId(s, "due"), kind: "fine", playerId: r.companyId, amount: 150, round: s.round, status: "due", label: "Antitrust fine (nothing left to divest)" });
    log(s, "antitrust", `${nameOf(s, r.companyId)} no longer has an unimproved property to auction and was fined $150 instead.`, { reviewId: r.id });
  }
  for (const p of activePlayers(s)) {
    if (s.reviews.some(r => r.companyId === p.id)) continue;
    const reasons = antitrustTriggers(s, p.id);
    if (!reasons.length) continue;
    const draw = clamp(Number(rng()), 0, 0.999999);
    const outcome = ["cleared", "fine", "half_rent", "freeze", "divest"][Math.floor(draw * 5)];
    const review = { id: nextId(s, "AT"), companyId: p.id, round: s.round, reasons, outcome, status: "closed" };
    let text = `${p.name} was cleared`;
    if (outcome === "fine") { s.dues.push({ id: nextId(s, "due"), kind: "fine", playerId: p.id, amount: 200, round: s.round, status: "due", label: "Antitrust fine" }); text = `${p.name} was fined $200`; }
    if (outcome === "half_rent") { p.halfRentUntil = until; text = `${p.name} collects half rent through round ${until}`; }
    if (outcome === "freeze") { p.freezeUntil = until; text = `${p.name} cannot build through round ${until}`; }
    if (outcome === "divest") {
      const eligible = DEEDS.filter(d => divestible(s, p.id, d.id)).map(d => d.id);
      if (eligible.length) { review.eligible = eligible; review.status = "auction_due"; text = `${p.name} must auction one unimproved property`; }
      else { s.dues.push({ id: nextId(s, "due"), kind: "fine", playerId: p.id, amount: 150, round: s.round, status: "due", label: "Antitrust fine (nothing to divest)" }); text = `${p.name} had nothing to divest and was fined $150`; }
    }
    s.reviews.push(review);
    log(s, "antitrust", `Antitrust review (${reasons.join(", ")}): ${text}.`, { reviewId: review.id, outcome });
  }
}

export function completeDivestiture(state, reviewId, propertyId, buyerId, price) {
  return act(state, s => {
    const review = s.reviews.find(r => r.id === reviewId);
    if (!review || review.status !== "auction_due") fail("No forced sale is waiting.");
    if (!review.eligible.includes(propertyId)) fail("That property is not eligible.");
    if (buyerId === review.companyId) fail("The company cannot buy its own forced sale.");
    if (!isActive(getPlayer(s, buyerId))) fail("The winner must be an active company.");
    const amount = whole(price);
    if (amount <= 0) fail("Enter the winning bid.");
    const p = prop(s, propertyId);
    if (!divestible(s, review.companyId, propertyId)) fail("That property no longer qualifies.");
    pay(s, buyerId, review.companyId, amount);
    setOwners(s, propertyId, [{ id: buyerId, pct: 100 }]);
    review.status = "done";
    log(s, "divestiture", `${nameOf(s, buyerId)} won the antitrust auction for ${p.name} at ${money(amount)}.`, { reviewId });
  });
}

/* ------------------------------------------------------------------ turns ------------------------------------------------------------------ */

function onNewRound(s, rng) {
  const completed = s.round - 1;
  moveMarket(s, rng);
  const spread = Math.round(clamp(s.bank.spread * 0.45 + (rng() - 0.5) * 5, -BANK_RULES.maxSpread, BANK_RULES.maxSpread));
  s.bank.spread = spread;
  s.bank.rateHistory.push(bankQuote(s).rate);
  if (s.bank.rateHistory.length > 30) s.bank.rateHistory.shift();
  taxDay(s, completed);
  for (const loan of s.loans) {
    if (loan.status === "active" && s.round > loan.dueRound) {
      loan.status = "delinquent";
      log(s, "delinquent", `${nameOf(s, loan.borrowerId)}'s bank loan is overdue (${money(loan.balance)}).`, { loanId: loan.id });
    }
  }
}

/** Hand the turn to the next active seat. Wrapping past the first seat starts a new round. */
function passTurn(s, rng) {
  const order = s.players;
  let index = order.findIndex(p => p.id === s.turn.playerId);
  for (let step = 0; step < order.length; step += 1) {
    index = (index + 1) % order.length;
    if (index === 0) { s.round += 1; onNewRound(s, rng); }
    if (isActive(order[index])) break;
  }
  s.turn = freshTurn(order[index].id);
}

function settleDue(s) {
  const due = s.filings.filter(item => ["scheduled", "stalled"].includes(item.status) && item.settleRound <= s.round).map(item => item.id);
  for (const id of due) {
    if (s.ended) return;
    const live = s.filings.find(item => item.id === id);
    if (["scheduled", "stalled"].includes(live?.status)) trySettle(s, live);
  }
}

/**
 * Everything between two turns: the next seat, the round-start work when a round begins, due
 * settlements, and antitrust reviews. A settlement can merge the next player away, so keep going
 * until an active company is up (or the game is over).
 */
function advanceTurn(s, rng) {
  const before = s.round;
  for (let guard = 0; guard <= s.players.length; guard += 1) {
    passTurn(s, rng);
    settleDue(s);
    if (s.ended || isActive(currentPlayer(s))) break;
  }
  if (!s.ended) antitrustSweep(s, rng, s.round > before);
}

/** End the current turn: next player, and at a new round the market, taxes, and settlements. */
export function endTurn(state, rng = Math.random) {
  return act(state, s => {
    const before = s.round;
    const finished = s.turn.playerId;
    advanceTurn(s, rng);
    if (!s.ended) log(s, "turn", `${nameOf(s, finished)} ended the turn. ${currentPlayer(s).name} is up${s.round > before ? ` — round ${s.round} begins` : ""}.`);
  });
}

/* ------------------------------------------------------------------ bankruptcy and the end ------------------------------------------------------------------ */

export function declareBankruptcy(state, debtorId, creditorId = BANK, rng = Math.random) {
  return act(state, s => {
    const debtor = getPlayer(s, debtorId);
    if (!isActive(debtor)) fail(`${debtor.name} is already out.`);
    if (creditorId !== BANK && (creditorId === debtorId || !isActive(getPlayer(s, creditorId)))) fail("Choose an active creditor, or the bank.");
    const toPlayer = creditorId !== BANK;
    if (debtor.cash) pay(s, debtorId, creditorId, debtor.cash);
    for (const d of DEEDS) {
      const p = prop(s, d.id);
      const share = ownedPct(p, debtorId);
      if (!share) continue;
      if (p.buildings && soleOwner(p, debtorId)) {
        const value = whole(p.buildings * p.buildCost / 2);
        if (p.buildings === 5) s.supply.hotels += 1; else s.supply.houses += p.buildings;
        s.props[d.id].buildings = 0;
        if (toPlayer) pay(s, BANK, creditorId, value);
      }
      const owners = ownersOf(p).filter(o => o.id !== debtorId).map(o => ({ ...o }));
      if (toPlayer) {
        const existing = owners.find(o => o.id === creditorId);
        if (existing) existing.pct += share; else owners.push({ id: creditorId, pct: share });
      } else if (!owners.length) s.props[d.id].mortgaged = false;
      setOwners(s, d.id, owners);
    }
    for (const [companyId, stock] of Object.entries(s.stocks)) {
      const shares = stock.holdings[debtorId];
      if (!shares || companyId === debtorId) continue;
      delete stock.holdings[debtorId];
      if (toPlayer) stock.holdings[creditorId] = (stock.holdings[creditorId] || 0) + shares;
      else stock.outstanding -= shares;
    }
    const own = s.stocks[debtorId];
    own.status = "delisted"; own.holdings = {}; own.outstanding = 0;
    if (toPlayer) getPlayer(s, creditorId).jailCards += debtor.jailCards;
    debtor.jailCards = 0; debtor.inJail = false; debtor.out = "bankrupt";
    for (const loan of openLoans(s, debtorId)) loan.status = "written_off";
    for (const due of openDues(s, debtorId)) due.status = "void";
    for (const f of s.filings) if (isOpenFiling(f) && f.parties.includes(debtorId)) { f.status = "void"; f.note = `Void: ${debtor.name} went bankrupt.`; }
    closeReviews(s, debtorId, `${debtor.name} went bankrupt`);
    log(s, "bankrupt", `${debtor.name} went bankrupt to ${nameOf(s, creditorId)}.`, { debtorId, creditorId });
    if (activePlayers(s).length <= 1) finish(s, "last company standing");
    else if (s.turn.playerId === debtorId) {
      // The bankrupt player's turn ends here, through the same path as any other turn.
      const before = s.round;
      advanceTurn(s, rng);
      if (!s.ended) log(s, "turn", `${currentPlayer(s).name} is up${s.round > before ? ` — round ${s.round} begins` : ""}.`);
    }
  });
}

function finish(s, reason) {
  const standings = standingsOf(s);
  s.ended = { round: s.round, reason, winnerId: standings[0]?.id || null, standings, at: nowIso() };
  log(s, "game_over", `Game over (${reason}). ${nameOf(s, s.ended.winnerId)} wins with ${money(standings[0]?.total || 0)}.`);
}

export function endGame(state, reason = "the table called it") {
  return act(state, s => {
    if (s.ended) fail("The game is already over.");
    finish(s, reason);
  });
}

/* ------------------------------------------------------------------ net worth ------------------------------------------------------------------ */

export function netWorthBreakdown(s, playerId) {
  const p = getPlayer(s, playerId);
  const b = { cash: p.cash, property: 0, stocks: 0, debts: 0, total: 0 };
  for (const d of DEEDS) {
    const live = prop(s, d.id);
    const share = ownedPct(live, playerId);
    if (share) b.property += ((live.mortgaged ? live.price / 2 : live.price) + live.buildings * (live.buildCost || 0)) * share / 100;
  }
  for (const [companyId, stock] of Object.entries(s.stocks)) {
    if (companyId !== playerId && stock.status === "listed") b.stocks += (stock.holdings[playerId] || 0) * stock.price;
  }
  for (const loan of openLoans(s, playerId)) b.debts += loan.balance;
  for (const due of openDues(s, playerId)) b.debts += due.amount;
  b.property = whole(b.property); b.stocks = whole(b.stocks); b.debts = whole(b.debts);
  b.total = b.cash + b.property + b.stocks - b.debts;
  return b;
}
export const netWorth = (s, id) => netWorthBreakdown(s, id).total;

const rankOf = row => (row.out === "bankrupt" ? 2 : row.out ? 1 : 0);
export function standingsOf(s) {
  return s.players
    .map(p => ({ id: p.id, name: p.name, out: p.out, mergedInto: p.mergedInto, ...netWorthBreakdown(s, p.id) }))
    .sort((a, b) => rankOf(a) - rankOf(b) || b.total - a.total);
}

/* ------------------------------------------------------------------ rulings, news ------------------------------------------------------------------ */

export function recordRuling(state, ruling) {
  return act(state, s => {
    const r = {
      id: nextId(s, "R"), round: s.round, question: String(ruling.question || "").slice(0, 1000),
      verdict: String(ruling.verdict || "No ruling").slice(0, 200), summary: String(ruling.summary || "").slice(0, 3000),
      orders: (ruling.orders || []).map(String).slice(0, 8), cited: (ruling.cited || []).map(String).slice(0, 10),
      confidence: clamp(Number(ruling.confidence) || 0, 0, 1), model: String(ruling.model || "").slice(0, 80), appeal: null
    };
    s.rulings.unshift(r);
    log(s, "ruling", `Ruling: ${r.verdict}`, { rulingId: r.id });
  }, { afterEnd: true });
}

export function appealRuling(state, rulingId, outcome, note = "") {
  return act(state, s => {
    const r = s.rulings.find(item => item.id === rulingId);
    if (!r) fail("Ruling not found.");
    if (r.appeal) fail("This ruling has already been appealed.");
    if (!["upheld", "overturned"].includes(outcome)) fail("An appeal is upheld or overturned.");
    r.appeal = { outcome, note: String(note).slice(0, 500), round: s.round };
    log(s, "appeal", `Appeal ${outcome}: ${r.verdict}${note ? ` — ${note}` : ""}.`, { rulingId });
  }, { afterEnd: true });
}

export function addNews(state, round, items) {
  return act(state, s => {
    // Headlines may come from a model: keep only ones about a real company, so the save always reloads.
    const clean = (Array.isArray(items) ? items : []).map(item => ({ companyId: String(item?.companyId || ""), text: String(item?.text || "").trim().slice(0, 200) }))
      .filter(item => item.text && Object.hasOwn(s.stocks, item.companyId)).slice(0, MAX_PLAYERS);
    if (!clean.length) return;
    const at = clamp(whole(round), 1, s.round);
    s.news = [{ round: at, items: clean }, ...s.news.filter(n => n.round !== at)].slice(0, 12);
  }, { afterEnd: true });
}

/* ------------------------------------------------------------------ validation and files ------------------------------------------------------------------ */

const FILING_KINDS = new Set(["trade", "contract", "policy", "merger"]);
const FILING_STATUSES = new Set(["draft", "awaiting_condition", "awaiting_signatures", "scheduled", "stalled", "settled", "active", "rejected", "withdrawn", "void", "fulfilled", "breached"]);
const OUT_STATES = new Set([null, "merged", "bankrupt"]);
const invalid = message => fail(message, "INVALID");
const int = (value, low = -Infinity, high = Infinity) => Number.isInteger(value) && value >= low && value <= high;

/** Structural checks run after every action and on every load: everything the app reads must be there and point somewhere real. */
export function validate(s) {
  if (!s || typeof s !== "object" || !Array.isArray(s.players)) invalid("This is not a Boardroom Chaos game.");
  if (s.players.length < MIN_PLAYERS || s.players.length > MAX_PLAYERS) invalid(`A game has ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
  for (const key of ["loans", "filings", "dues", "reviews", "passes", "rulings", "news", "ledger"]) if (!Array.isArray(s[key])) invalid(`The save is missing its ${key}.`);
  if (!int(s.round, 1)) invalid("Invalid round.");
  if (!s.settings || !Object.hasOwn(REGULATOR_MODES, String(s.settings.regulator))) invalid("Invalid game settings.");
  if (!s.stocks || typeof s.stocks !== "object" || !s.props || typeof s.props !== "object") invalid("This is not a Boardroom Chaos game.");
  const ids = new Set();
  for (const p of s.players) {
    if (typeof p?.id !== "string" || !/^P\d{1,2}$/.test(p.id) || ids.has(p.id)) invalid("Invalid player id.");
    ids.add(p.id);
    if (typeof p.name !== "string" || !p.name.trim()) invalid("Invalid player name.");
    if (typeof p.color !== "string" || !/^#[0-9a-f]{6}$/i.test(p.color)) invalid(`Invalid colour for ${p.name}.`);
    if (!int(p.cash, 0)) invalid(`Invalid cash for ${p.name}.`);
    if (!int(p.position, 0, BOARD_SIZE - 1)) invalid(`Invalid position for ${p.name}.`);
    if (!OUT_STATES.has(p.out ?? null)) invalid(`Invalid status for ${p.name}.`);
    if (!Object.hasOwn(s.stocks, p.id)) invalid(`${p.name} has no stock listing.`);
  }
  if (!int(s.pot, 0)) invalid("Invalid Free Parking pot.");
  if (!int(s.bank?.cash, 0) || !int(s.bank.emergency, 0)) invalid("Invalid bank balance.");
  if (!int(s.supply?.houses, 0, 32) || !int(s.supply.hotels, 0, 12)) invalid("Invalid building supply.");
  for (const d of DEEDS) {
    const live = s.props[d.id];
    if (!live || !Array.isArray(live.owners)) invalid(`Missing ${d.name}.`);
    const total = live.owners.reduce((sum, o) => sum + o.pct, 0);
    if (total > 100.001 || live.owners.some(o => !ids.has(o?.id) || !(o.pct > 0))) invalid(`Invalid ownership of ${d.name}.`);
    if (!int(live.buildings ?? 0, 0, 5) || (live.buildings && (d.kind !== "street" || live.mortgaged))) invalid(`Invalid buildings on ${d.name}.`);
  }
  for (const [companyId, stock] of Object.entries(s.stocks)) {
    if (!ids.has(companyId) || !stock?.holdings || typeof stock.holdings !== "object") invalid("Unknown listed company.");
    const held = Object.values(stock.holdings).reduce((sum, n) => sum + n, 0);
    if (held !== stock.outstanding) invalid(`${stock.ticker} holdings do not add up.`);
    if (stock.outstanding > stock.authorized) invalid(`${stock.ticker} exceeds its authorized shares.`);
    if (Object.keys(stock.holdings).some(id => !ids.has(id))) invalid(`Unknown ${stock.ticker} shareholder.`);
  }
  if (!ids.has(s.turn?.playerId)) invalid("Invalid turn.");
  if (s.turn.landing && !int(s.turn.landing.square, 0, BOARD_SIZE - 1)) invalid("Invalid landing square.");
  for (const f of s.filings) {
    if (typeof f?.id !== "string" || !FILING_KINDS.has(f.kind) || !FILING_STATUSES.has(f.status)) invalid("Invalid filing.");
    if (!Array.isArray(f.parties) || !f.parties.length || !f.parties.every(id => ids.has(id))) invalid(`Invalid parties on “${f.title}”.`);
    if (Object.keys(f.votes || {}).some(id => !Object.hasOwn(s.stocks, id))) invalid(`Invalid vote on “${f.title}”.`);
    for (const [giver, assets] of Object.entries(f.gives || {})) {
      if (!ids.has(giver) || !Array.isArray(assets)) invalid(`Invalid assets on “${f.title}”.`);
      for (const a of assets) {
        if (!ASSET_TYPES.includes(a?.type) || (a.type === "property" && !Object.hasOwn(s.props, String(a.propertyId)))) invalid(`Invalid asset on “${f.title}”.`);
      }
    }
  }
  if (!s.loans.every(l => ids.has(l?.borrowerId)) || !s.dues.every(d => ids.has(d?.playerId)) || !s.reviews.every(r => ids.has(r?.companyId))
    || !s.passes.every(p => ids.has(p?.holderId) && ids.has(p.grantorId))) invalid("A loan, bill, review or pass names an unknown company.");
  if (s.ended && (!Array.isArray(s.ended.standings) || !s.ended.standings.every(row => ids.has(row?.id)))) invalid("Invalid final standings.");
  return true;
}

/* Imported files are untrusted. Free-text fields are always escaped when shown; every other string must be a plain token. */
const FREE_TEXT = new Set(["name", "title", "terms", "text", "note", "label", "memo", "question", "verdict", "summary", "orders", "cited", "source", "model", "reason"]);
const UNSAFE = /[<>"'`&\u0000-\u001f\u007f]/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertSafeData(value, key = "", depth = 0, free = false) {
  if (depth > 14) invalid("That save file is nested too deeply.");
  if (typeof value === "string") {
    const text = free || FREE_TEXT.has(key);
    if (value.length > (text ? 6000 : 200)) invalid("That save file has an oversized field.");
    if (!text && UNSAFE.test(value)) invalid("That save file contains characters a saved game never has.");
    return;
  }
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return;
  if (typeof value !== "object") invalid("That save file has an unexpected value.");
  if (Array.isArray(value)) {
    if (value.length > 5000) invalid("That save file has an oversized list.");
    for (const item of value) assertSafeData(item, key, depth + 1, free);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k) || !/^[\w.-]{1,64}$/.test(k)) invalid("That save file has an invalid field name.");
    assertSafeData(v, k, depth + 1, free || k === "meta");
  }
}

/** Bring a save from an earlier v2 schema up to date (v2.0.0 saves are schema 5). */
function upgrade(s) {
  if (s && s.schemaVersion === 5) {
    s.passes = Array.isArray(s.passes) ? s.passes : [];
    s.schemaVersion = SCHEMA_VERSION;
  }
  return s;
}

export function exportGame(state) {
  return JSON.stringify(state);
}

export function importGame(text) {
  let raw;
  try { raw = typeof text === "string" ? JSON.parse(text) : clone(text); } catch { invalid("That file is not a saved game (it is not valid JSON)."); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid("That file is not a saved game.");
  const s = raw.schemaVersion === SCHEMA_VERSION || raw.schemaVersion === 5 ? upgrade(raw) : migrateV4(raw);
  assertSafeData(s);
  validate(s);
  return s;
}

/** Best-effort import of a v1.x save: balances, deeds, stocks, loans, and bills carry over; open filings do not. */
function migrateV4(old) {
  if (!Array.isArray(old.players) || !Array.isArray(old.properties)) fail("That file is not a Boardroom Chaos save.", "INVALID");
  const s = createGame(old.players.map(p => p.name), { name: old.name, freeParking: old.settings?.freeParkingJackpot !== false });
  s.round = Math.max(1, whole(old.round) || 1);
  const known = id => s.players.some(p => p.id === id);
  old.players.forEach((op, index) => {
    const p = s.players[index];
    p.cash = Math.max(0, whole(op.cash));
    p.jailCards = Math.max(0, whole(op.jailFreeCards));
    p.out = op.bankrupt ? "bankrupt" : op.mergedInto ? "merged" : null;
    p.mergedInto = known(op.mergedInto) ? op.mergedInto : null;
  });
  for (const op of old.properties) {
    if (!Object.hasOwn(s.props, String(op.id))) continue;
    s.props[op.id] = { owners: (op.ownerShares || []).filter(o => known(o.entityId) && Number(o.percent) > 0).map(o => ({ id: o.entityId, pct: round2(o.percent) })), mortgaged: Boolean(op.mortgaged), buildings: clamp(whole(op.buildings), 0, 5) };
  }
  for (const os of old.market?.stocks || []) {
    if (!Object.hasOwn(s.stocks, String(os.companyId))) continue;
    const stock = s.stocks[os.companyId];
    stock.price = clamp(whole(os.price), 1, 200);
    stock.status = os.status === "active" ? "listed" : "delisted";
    stock.holdings = {};
    for (const h of os.holdings || []) if (known(h.entityId) && whole(h.shares) > 0) stock.holdings[h.entityId] = (stock.holdings[h.entityId] || 0) + whole(h.shares);
    stock.outstanding = Object.values(stock.holdings).reduce((a, b) => a + b, 0);
    stock.authorized = Math.max(stock.outstanding, whole(os.authorizedShares) || 150);
  }
  if (old.supply || old.bankSupply) s.supply = { houses: clamp(whole((old.bankSupply || old.supply).houses), 0, 32), hotels: clamp(whole((old.bankSupply || old.supply).hotels), 0, 12) };
  s.pot = Math.max(0, whole(old.freeParkingPot));
  if (old.bank) { s.bank.cash = Math.max(0, whole(old.bank.cash)); s.bank.emergency = Math.max(0, whole(old.bank.emergencyCredit)); s.bank.spread = clamp(whole(old.bank.lending?.randomSpreadPercent), -BANK_RULES.maxSpread, BANK_RULES.maxSpread); }
  s.loans = (old.loans || []).filter(l => ["active", "delinquent"].includes(l.status) && known(l.borrowerId)).map(l => ({ id: nextId(s, "loan"), borrowerId: l.borrowerId, principal: whole(l.principal), rate: whole(l.ratePercent), interest: whole(l.interestAmount), balance: whole(l.balance), createdRound: whole(l.createdRound), dueRound: whole(l.dueRound), status: l.status }));
  for (const bill of old.taxBills || []) if (bill.status === "due" && known(bill.playerId)) s.dues.push({ id: nextId(s, "due"), kind: "tax", playerId: bill.playerId, amount: whole(bill.total), round: whole(bill.round), status: "due", label: `Tax Day (round ${whole(bill.round)})` });
  const activeIndex = Number(old.activePlayerIndex) || 0;
  const firstActive = s.players.find((p, index) => index >= activeIndex && isActive(p)) || activePlayers(s)[0];
  if (!firstActive) invalid("That save has no company still in the game.");
  s.turn = freshTurn(firstActive.id);
  log(s, "imported", "Imported from a v1 save. Balances, deeds, stocks, loans, and unpaid taxes carried over; open deals did not.");
  return s;
}
