/**
 * The clerk: turns table talk ("Sam pays Alex 200, then Priya buys Boardwalk") into a list of
 * engine actions the table confirms before anything happens. Common phrases are parsed locally,
 * for free and offline; anything else — and every rules question — goes to the OpenRouter model.
 */
import * as E from "./engine.js";
import { SQUARES, DEED, findSquare } from "./board.js";
import { RULES_TEXT } from "./rules.js";
import { chatJson, WRITER_MODEL } from "./ai.js";
import * as L from "./language.js";

export const ACTION_TYPES = Object.freeze([
  "end_turn", "roll", "pass_go", "transfer", "buy", "move_to", "pay_rent", "mortgage", "unmortgage", "build", "sell_building",
  "go_to_jail", "collect_pot", "take_loan", "repay_loan", "buy_shares", "sell_shares", "file_trade", "file_contract", "sign", "vote", "withdraw",
  "pay_tax", "pay_bail", "use_jail_card", "draw_card", "card", "waive", "pay_due", "start_auction", "bid", "close_auction", "cancel_auction",
  "note", "add_player"
]);
/** Effects a physical Chance or Community Chest card can have (the card action's kind). */
export const CARD_KINDS = Object.freeze(["collect", "pay", "collect_each", "pay_each", "repairs", "jail_card", "go_to_jail", "move_to", "back_three"]);

/* ------------------------------------------------------------------ local parser ------------------------------------------------------------------ */

const NUMBER_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** "two hundred fifty" → "250"; leaves digits alone. */
export function wordsToNumbers(text) {
  return text.replace(/\b(?:a (?=hundred|thousand))?(?:(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\b(?:[\s-]+and(?=[\s-]+(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b))?[\s-]*)+/g, match => {
    // "and" only joins after hundred/thousand ("two hundred and fifty"); otherwise it separates ("three and four").
    const numbers = [];
    let total = 0, current = 0, last = "";
    const flush = () => { numbers.push(total + current); total = 0; current = 0; };
    for (const word of match.trim().split(/[\s-]+/)) {
      if (word === "and") { if (last !== "hundred" && last !== "thousand") flush(); }
      else if (word === "a") current = 1;
      else if (word === "hundred") current = Math.max(current, 1) * 100;
      else if (word === "thousand") { total += Math.max(current, 1) * 1000; current = 0; }
      else if (current % 100 === 0 || (current % 10 === 0 && current % 100 >= 20 && NUMBER_WORDS[word] < 10)) current += NUMBER_WORDS[word];
      else { flush(); current = NUMBER_WORDS[word]; }
      last = word;
    }
    flush();
    return `${numbers.join(" and ")}${/\s$/.test(match) ? " " : ""}`;
  });
}

/** Lower case, amounts in digits (English and Hindi number words, rupees as dollars), Devanagari in Latin letters. */
function normalize(text, names = []) {
  const latin = L.latinize(String(text || ""), names).toLowerCase().replace(/[’']/g, "'").replace(/\$|dollars?|bucks/g, " ").replace(L.RUPEES, " ").replace(/(\d),(\d{3})/g, "$1$2");
  return L.hindiNumbers(wordsToNumbers(latin).replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim(), names.map(n => L.toLatin(n)));
}

function playerMatcher(state) {
  const active = state.players.filter(E.isActive);
  const entries = active.flatMap(p => [[p.name.toLowerCase(), p.id], [p.ticker.toLowerCase(), p.id]]);
  // A name typed in Devanagari also answers to its Latin spelling (राहुल, rahul).
  for (const p of active) {
    const latin = L.hasDevanagari(p.name) ? L.toLatin(p.name).toLowerCase() : "";
    if (latin && !entries.some(([name]) => name === latin)) entries.push([latin, p.id]);
  }
  entries.sort((a, b) => b[0].length - a[0].length);
  const pattern = entries.map(([name]) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return { pattern: `(${pattern})`, id: text => entries.find(([name]) => name === text)?.[1] || null, names: active.map(p => p.name) };
}

const PARTY_WORDS = { "the bank": E.BANK, bank: E.BANK, "free parking": E.POT, "the pot": E.POT, pot: E.POT, "the jackpot": E.POT };

/** Parse one clause into an action, or null when it does not match a known phrase. */
function parseClause(clause, state, players) {
  const P = players.pattern, N = "(\\d+)";
  const party = text => players.id(text) || PARTY_WORDS[text] || null;
  // A token moving to a square that appears more than once (Chance) goes to the next one ahead of it.
  const square = (text, who = null) => findSquare(text.replace(/^(the|on|to)\s+/, ""), { from: state.players.find(p => p.id === who)?.position ?? null });
  let m;
  if (/^(end|finish)( (the|my|his|her|their))? turn$|^next( player)?$|^done$|^pass the dice$/.test(clause)) return { type: "end_turn" };
  if (/^roll( the)?( dice)?$/.test(clause)) return { type: "roll" };
  if ((m = clause.match(/^(?:i |we )?(?:rolled|roll) (?:a )?([1-6]) and (?:a )?([1-6])$/))) return { type: "roll", d1: Number(m[1]), d2: Number(m[2]) };
  if ((m = clause.match(new RegExp(`^${P} (?:passed|passes|pass|went past) go$`)))) return { type: "pass_go", player: players.id(m[1]) };
  if ((m = clause.match(new RegExp(`^${P} (?:pays?|paid|gives?|gave|owes) (${P.slice(1, -1)}|the bank|bank|free parking|the pot|pot) ${N}(?: (?:for|as) (.+))?$`)))) return { type: "transfer", from: players.id(m[1]), to: party(m[2]), amount: Number(m[3]), memo: m[4] || "" };
  if ((m = clause.match(new RegExp(`^${P} (?:pays?|paid|gives?|gave) ${N} to (${P.slice(1, -1)}|the bank|bank|free parking|the pot)(?: (?:for|as) (.+))?$`)))) return { type: "transfer", from: players.id(m[1]), to: party(m[3]), amount: Number(m[2]), memo: m[4] || "" };
  if ((m = clause.match(new RegExp(`^(?:the )?bank pays ${P} ${N}(?: (?:for|as) (.+))?$`)))) return { type: "transfer", from: E.BANK, to: players.id(m[1]), amount: Number(m[2]), memo: m[3] || "" };
  if ((m = clause.match(new RegExp(`^${P} (?:collects?|gets?|receives?|got) ${N}(?: from (?:the )?bank)?(?: (?:for|as) (.+))?$`)))) return { type: "transfer", from: E.BANK, to: players.id(m[1]), amount: Number(m[2]), memo: m[3] || "" };
  if ((m = clause.match(new RegExp(`^${P} (?:collects?|takes?|wins?|gets?) (?:the )?(?:free parking|jackpot|pot)(?: jackpot)?$`)))) return { type: "collect_pot", player: players.id(m[1]) };
  if ((m = clause.match(new RegExp(`^${P} (?:goes|go|went|is sent|was sent) to jail$`)))) return { type: "go_to_jail", player: players.id(m[1]) };
  if ((m = clause.match(new RegExp(`^${P} (?:pays?|paid) (?:the )?rent (?:on|for|at) (.+)$`)))) { const sq = square(m[2]); return sq && DEED[sq.id] ? { type: "pay_rent", player: players.id(m[1]), property: sq.id } : null; }
  if ((m = clause.match(new RegExp(`^${P} (?:buys?|bought|purchases?|purchased) ${N} (?:worth )?(?:of )?${P}(?:'s)? (?:stock|shares?)$`)))) return { type: "buy_shares", player: players.id(m[1]), company: players.id(m[3]), amount: Number(m[2]) };
  if ((m = clause.match(new RegExp(`^${P} (?:sells?|sold|dumps?|dumped) ${N} (?:of )?${P}(?:'s)? (?:stock|shares?)$`)))) return { type: "sell_shares", player: players.id(m[1]), company: players.id(m[3]), shares: Number(m[2]) };
  if (/^draw(?: (?:a|the))?(?: (?:chance|community chest|chest))?(?: card)?$/.test(clause)) return { type: "draw_card" };
  if (/auction/.test(clause) && (m = clause.match(new RegExp(`^${P} (?:auctions?(?: off)?|puts?|sells?) (.+?)(?: up)?(?: (?:for|at|in|on|by) (?:a |an |the )?(?:(public|open|silent|sealed|secret) )?(?:bid )?auction)?(?: (silently|publicly))?(?:,? (?:with )?(?:a )?reserve(?: of)? ${N})?$`)))) {
    const sq = square(m[2]);
    const silent = /silent|sealed|secret/.test(m[3] || "") || m[4] === "silently";
    return sq && DEED[sq.id] ? { type: "start_auction", player: players.id(m[1]), property: sq.id, mode: silent ? "silent" : "public", reserve: m[5] ? Number(m[5]) : 0 } : null;
  }
  if ((m = clause.match(new RegExp(`^${P} (?:bids?|bid) ${N} (?:on|for) (.+)$`)))) { const sq = square(m[3]); return sq && DEED[sq.id] ? { type: "bid", player: players.id(m[1]), property: sq.id, amount: Number(m[2]) } : null; }
  if ((m = clause.match(/^(?:close|end|finish) (?:the )?(?:auction (?:on|for) (.+)|(.+?) auction)$/))) { const sq = square(m[1] || m[2]); return sq && DEED[sq.id] ? { type: "close_auction", property: sq.id } : null; }
  if ((m = clause.match(/^(?:cancel|call off|stop) (?:the )?(?:auction (?:on|for) (.+)|(.+?) auction)$/))) { const sq = square(m[1] || m[2]); return sq && DEED[sq.id] ? { type: "cancel_auction", property: sq.id } : null; }
  if ((m = clause.match(new RegExp(`^${P} (?:buys?|bought|purchases?|purchased) (.+?)(?: for ${N})?$`)))) { const sq = square(m[2]); return sq && DEED[sq.id] ? { type: "buy", player: players.id(m[1]), property: sq.id, price: m[3] ? Number(m[3]) : null } : null; }
  if ((m = clause.match(new RegExp(`^${P} (?:landed|lands|is|moves?|moved|goes|went) (?:on|to) (.+)$`)))) { const sq = square(m[2], players.id(m[1])); return sq ? { type: "move_to", player: players.id(m[1]), square: sq.index } : null; }
  if ((m = clause.match(/^(un)?mortgage (.+)$/))) { const sq = square(m[2]); return sq && DEED[sq.id] ? { type: m[1] ? "unmortgage" : "mortgage", property: sq.id } : null; }
  if ((m = clause.match(/^(?:build|add|buy) (?:a |one )?(?:house|hotel)? ?(?:on|to|for) (.+)$/))) { const sq = square(m[1]); return sq && DEED[sq.id] ? { type: "build", property: sq.id } : null; }
  if ((m = clause.match(/^sell (?:a |one )?(?:house|hotel) (?:on|from) (.+)$/))) { const sq = square(m[1]); return sq && DEED[sq.id] ? { type: "sell_building", property: sq.id } : null; }
  if ((m = clause.match(/^add (?:a )?(?:new )?player(?: called| named)? ([a-z][a-z0-9' -]{0,19})$/))) return { type: "add_player", name: titleCase(m[1]) };
  if ((m = clause.match(/^([a-z][a-z0-9' -]{0,19}?) (?:joins|is joining|joined|wants to join)(?: the game| us| in)?$/))) return { type: "add_player", name: titleCase(m[1]) };
  return null;
}

const titleCase = text => text.replace(/(^|[\s'-])([a-z])/g, (_, gap, c) => gap + c.toUpperCase());

const complete = action => Boolean(action) && !Object.entries(action).some(([key, value]) => value === null && key !== "price");

/**
 * Returns a list of actions when every clause is understood, otherwise null (ask the AI). Clauses
 * may be English, Hinglish ("sam ne alex ko do sau diye") or Hindi in Devanagari.
 */
export function parseLocal(text, state) {
  const players = playerMatcher(state);
  const clean = normalize(text, players.names);
  if (!clean || /\?\s*$/.test(String(text)) || /^(what|why|how|can|is|are|does|do|should|who|when|rule|ruling|judge)\b/.test(clean) || L.HINDI_QUESTION.test(clean)) return null;
  const clauses = clean.replace(L.HINDI_THEN, " then ").split(/\s*(?:,|;|\band then\b|\bthen\b|\band also\b|\. )\s*/).map(c => c.replace(/^(?:and|aur) /, "").trim()).filter(Boolean);
  const actions = [];
  for (const clause of clauses) {
    let action = parseClause(clause, state, players);
    if (!complete(action)) action = L.hinglishCommands(clause, players.pattern).map(english => parseClause(english, state, players)).find(complete) || null;
    if (!action) return null;
    actions.push(action);
  }
  return actions.length ? actions : null;
}

/* ------------------------------------------------------------------ action plans ------------------------------------------------------------------ */

const str = (value, max = 200) => String(value ?? "").trim().slice(0, max);
const num = value => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : null);

function normalizeAssets(list) {
  return (Array.isArray(list) ? list : []).slice(0, 8).map(a => {
    if (a?.type === "cash") return { type: "cash", amount: num(a.amount) };
    if (a?.type === "property") return { type: "property", propertyId: str(a.propertyId ?? a.property, 60), pct: num(a.pct ?? 100) };
    if (a?.type === "shares") return { type: "shares", companyId: str(a.companyId ?? a.company, 10), shares: num(a.shares), issue: Boolean(a.issue) };
    if (a?.type === "jail_card") return { type: "jail_card", qty: num(a.qty ?? 1) };
    return null;
  }).filter(Boolean);
}

/** Whitelist one model-proposed action; unknown types and fields are dropped. */
export function normalizeAction(raw) {
  // Some models write {"pay_rent": {...}} or {"action": "pay_rent", ...} for {"type": "pay_rent", ...}.
  if (raw && typeof raw === "object" && !Array.isArray(raw) && !raw.type) {
    const keys = Object.keys(raw), inner = raw[keys[0]];
    if (typeof raw.action === "string") raw = { ...raw, type: raw.action };
    else if (keys.length === 1 && ACTION_TYPES.includes(keys[0]) && (inner === null || (typeof inner === "object" && !Array.isArray(inner)))) raw = { ...inner, type: keys[0] };
  }
  const type = str(raw?.type, 30);
  if (!ACTION_TYPES.includes(type)) return null;
  const a = { type };
  const copy = (key, fn) => { if (raw[key] !== undefined && raw[key] !== null && raw[key] !== "") a[key] = fn(raw[key]); };
  ["player", "from", "to", "property", "filing", "proposer", "counterparty", "company", "due", "auction"].forEach(key => copy(key, v => str(v, 60)));
  copy("mode", v => (/silent|sealed|secret/i.test(str(v, 10)) ? "silent" : "public"));
  copy("choice", v => (str(v, 5).toLowerCase() === "no" ? "no" : "yes"));
  copy("kind", v => str(v, 20));
  copy("reason", v => str(v, 60));
  ["shares", "perHouse", "perHotel"].forEach(key => copy(key, num));
  copy("name", v => str(v, 20));
  ["amount", "price", "square", "d1", "d2", "dice", "reserve"].forEach(key => copy(key, num));
  copy("memo", v => str(v, 120));
  copy("title", v => str(v, 100));
  copy("terms", v => str(v, 2000));
  copy("text", v => str(v, 500));
  if (Array.isArray(raw.parties)) a.parties = raw.parties.map(v => str(v, 10)).slice(0, E.MAX_PLAYERS);
  if (type === "file_trade") { a.proposerGives = normalizeAssets(raw.proposerGives); a.counterpartyGives = normalizeAssets(raw.counterpartyGives); }
  // An action without what it needs is dropped (the card that shows it can't say "pays ? $?").
  const need = REQUIRED[type] || [];
  if (need.some(key => (Array.isArray(key) ? key.every(k => a[k] === undefined || a[k] === null) : a[key] === undefined || a[key] === null))) return null;
  if (type === "file_contract" && !a.parties?.length) return null;
  return a;
}

/** The fields each action needs (an inner list: any one of them). */
const REQUIRED = Object.freeze({
  transfer: ["from", "to", "amount"], buy: ["player", "property"], move_to: ["player", "square"], pay_rent: ["player", "property"],
  pass_go: ["player"], mortgage: ["property"], unmortgage: ["property"], build: ["property"], sell_building: ["property"],
  go_to_jail: ["player"], collect_pot: ["player"], take_loan: ["player", "amount"], repay_loan: ["player"],
  buy_shares: ["player", "company", "amount"], sell_shares: ["player", "company", "shares"], vote: ["filing", "player"], withdraw: ["filing", "player"],
  pay_bail: ["player"], use_jail_card: ["player"], card: ["kind"], pay_due: ["due"], start_auction: ["player", "property"],
  bid: ["player", "amount", ["auction", "property"]], close_auction: [["auction", "property"]], cancel_auction: [["auction", "property"]],
  file_trade: ["proposer", "counterparty"], sign: ["filing", "player"], note: ["text"], add_player: ["name"]
});

const cardText = a => ({
  collect: `collect ${usd(a.amount)} from the bank`, pay: `pay the bank ${usd(a.amount)}`, collect_each: `collect ${usd(a.amount)} from each player`,
  pay_each: `pay each player ${usd(a.amount)}`, repairs: `repairs at ${usd(a.perHouse)} a house and ${usd(a.perHotel)} a hotel`, jail_card: "keep a Get Out of Jail Free card",
  go_to_jail: "go to Jail", move_to: `advance to ${SQUARES[a.square]?.name || "a square"}`, back_three: "go back three spaces"
})[a.kind] || "a card";

const who = (state, id) => (id === E.BANK ? "the bank" : id === E.POT ? "Free Parking" : state.players.find(p => p.id === id)?.name || id);
const deedName = id => DEED[id]?.name || id;
const usd = value => E.money(value);

function assetText(state, a) {
  if (a.type === "cash") return usd(a.amount);
  if (a.type === "property") return `${a.pct < 100 ? `${a.pct}% of ` : ""}${deedName(a.propertyId)}`;
  if (a.type === "shares") {
    const price = state.stocks[a.companyId]?.price;
    return `${a.shares} ${a.issue ? "new " : ""}${state.stocks[a.companyId]?.ticker || a.companyId} shares${price ? ` (${usd(a.shares * price)} at market)` : ""}`;
  }
  return `${a.qty} Jail card${a.qty > 1 ? "s" : ""}`;
}

export function describeAction(state, a) {
  try { return describeOne(state, a); }
  catch { return String(a?.type || "action").replace(/_/g, " "); }
}

function describeOne(state, a) {
  switch (a.type) {
    case "end_turn": return "End the current turn";
    case "roll": return a.d1 ? `Roll ${a.d1} + ${a.d2} for ${who(state, state.turn.playerId)}` : `Roll the dice for ${who(state, state.turn.playerId)}`;
    case "pass_go": return `${who(state, a.player)} collects ${usd(E.goSalary(state))} for passing GO`;
    case "transfer": return `${capital(who(state, a.from))} pays ${who(state, a.to)} ${usd(a.amount)}${a.memo ? ` (${a.memo})` : ""}`;
    case "buy": return `${who(state, a.player)} buys ${deedName(a.property)}${a.price ? ` for ${usd(a.price)}` : ""}`;
    case "move_to": return `Move ${who(state, a.player)} to ${SQUARES[a.square]?.name || "?"}`;
    case "pay_rent": return `${who(state, a.player)} pays rent on ${deedName(a.property)}`;
    case "mortgage": return `Mortgage ${deedName(a.property)}`;
    case "unmortgage": return `Unmortgage ${deedName(a.property)}`;
    case "build": return `Build a house on ${deedName(a.property)}`;
    case "sell_building": return `Sell a building on ${deedName(a.property)}`;
    case "go_to_jail": return `Send ${who(state, a.player)} to Jail`;
    case "collect_pot": return `${who(state, a.player)} collects the Free Parking jackpot`;
    case "take_loan": return `${who(state, a.player)} borrows ${usd(a.amount)} from the bank`;
    case "repay_loan": return `${who(state, a.player)} repays their bank loan`;
    case "buy_shares": {
      const stock = state.stocks[a.company], q = E.shareQuote(state, a.company, a.amount, a.player);
      const ticker = stock?.ticker || a.company;
      const paid = [q.toCompany && `${usd(q.toCompany)} to ${who(state, a.company)}`, q.toExchange && `${usd(q.toExchange)} to the exchange`].filter(Boolean).join(" and ");
      return q.shares ? `${who(state, a.player)} buys ${q.shares} ${ticker} share${q.shares === 1 ? "" : "s"} at market, ${E.sharePrice(q.avg)} average: ${paid}` : `${who(state, a.player)} buys ${usd(a.amount)} of ${ticker} stock at market`;
    }
    case "sell_shares": {
      const stock = state.stocks[a.company], q = E.sellQuote(state, a.company, a.shares);
      const ticker = stock?.ticker || a.company;
      return q.shares ? `${who(state, a.player)} sells ${q.shares} ${ticker} share${q.shares === 1 ? "" : "s"} at market, about ${E.sharePrice(q.avg)} each: ${usd(q.proceeds)} from the exchange` : `${who(state, a.player)} sells ${ticker} shares at market`;
    }
    case "vote": return `${who(state, a.player)} votes ${a.choice === "no" ? "no" : "yes"} on ${state.filings.find(f => f.id === a.filing)?.title || "the filing"}`;
    case "withdraw": return `${who(state, a.player)} withdraws ${state.filings.find(f => f.id === a.filing)?.title || "the filing"}`;
    case "pay_tax": return `${who(state, state.turn.playerId)} pays the tax on this square`;
    case "pay_bail": return `${who(state, a.player)} pays ${usd(state.settings.bail)} bail`;
    case "use_jail_card": return `${who(state, a.player)} uses a Get Out of Jail Free card`;
    case "draw_card": return `${who(state, state.turn.playerId)} draws ${state.turn.landing?.deck === "chest" ? "a Community Chest" : "a Chance"} card`;
    case "card": return `${who(state, state.turn.playerId)}'s card: ${cardText(a)}`;
    case "waive": return `Nothing to do on this square${a.reason ? ` (${a.reason})` : ""}`;
    case "pay_due": { const due = state.dues.find(d => d.id === a.due); return due ? `${who(state, due.playerId)} pays ${usd(due.amount)}: ${due.label}` : "Pay a bill"; }
    case "start_auction": return `${who(state, a.player)} puts ${DEED[a.property]?.name || "a deed"} up for a ${a.mode === "silent" ? "silent auction (the bank keeps 20%)" : "public auction (the bank keeps 5%)"}${a.reserve ? `, reserve ${usd(a.reserve)}` : ""}`;
    case "bid": return `${who(state, a.player)} bids ${usd(a.amount)} on ${auctionName(state, a)}`;
    case "close_auction": return `Close the auction on ${auctionName(state, a)}: sell to the best bid`;
    case "cancel_auction": return `Call off the auction on ${auctionName(state, a)}`;
    case "file_trade": return `File trade: ${who(state, a.proposer)} gives ${(a.proposerGives || []).map(x => assetText(state, x)).join(" + ") || "nothing"} ⇄ ${who(state, a.counterparty)} gives ${(a.counterpartyGives || []).map(x => assetText(state, x)).join(" + ") || "nothing"}${a.terms ? `; terms: “${a.terms}”` : ""}`;
    case "file_contract": return `File contract “${a.title || "Contract"}” between ${(a.parties || []).map(id => who(state, id)).join(", ")}`;
    case "sign": return `${who(state, a.player)} signs ${state.filings.find(f => f.id === a.filing)?.title || "the filing"}`;
    case "note": return `Log a note: “${a.text}”`;
    case "add_player": return `Add ${a.name || "a new player"} to the game with ${usd(state.settings.startingCash)}`;
    default: return a.type;
  }
}
const capital = text => { const t = String(text ?? ""); return t.charAt(0).toUpperCase() + t.slice(1); };
/** The open auction an action names, by id or by its property (a property has at most one open auction). */
const auctionOf = (state, a) => E.openAuctions(state).find(x => x.id === a.auction || (!a.auction && x.propertyId === a.property));
const auctionName = (state, a) => DEED[auctionOf(state, a)?.propertyId || a.property]?.name || "the deed";
function openAuctionFor(s, a) {
  const auction = auctionOf(s, a);
  if (!auction) throw new E.GameError(`There is no open auction on ${DEED[a.property]?.name || "that deed"}.`);
  return auction;
}

/** Apply a confirmed plan. All or nothing: the first failing step aborts the whole batch. */
export function applyActions(state, actions, rng = null) {
  let s = state;
  actions.forEach((a, index) => {
    try { s = applyOne(s, a, rng); }
    catch (error) { error.message = `Step ${index + 1} (${describeAction(state, a)}): ${error.message}`; throw error; }
  });
  return s;
}

function applyOne(s, a, rng) {
  switch (a.type) {
    case "end_turn": return E.endTurn(s, rng);
    case "roll": return a.d1 && a.d2 ? E.rollDice(s, a.d1, a.d2) : E.rollTableDice(s, rng);
    case "pass_go": return E.passGo(s, a.player);
    case "transfer": return E.transfer(s, a.from, a.to, a.amount, a.memo || "");
    case "buy": return E.buyProperty(s, a.player, a.property, a.price || null);
    // A token put on a square by word of mouth: a correction or a move the app didn't see, so no GO salary
    // (pass_go says so when it was earned; a card read out is a card action).
    case "move_to": return E.moveTo(s, a.player, a.square, { collectGo: false });
    case "pay_rent": return E.payRent(s, a.player, a.property, a.dice || (s.turn.dice ? s.turn.dice[0] + s.turn.dice[1] : 0));
    case "mortgage": return E.setMortgage(s, a.property, true);
    case "unmortgage": return E.setMortgage(s, a.property, false);
    case "build": return E.changeBuildings(s, a.property, 1);
    case "sell_building": return E.changeBuildings(s, a.property, -1);
    case "go_to_jail": return E.goToJail(s, a.player);
    case "collect_pot": return E.collectPot(s, a.player);
    case "take_loan": return E.takeLoan(s, a.player, a.amount);
    case "repay_loan": { const loan = E.openLoans(s, a.player)[0]; if (!loan) throw new E.GameError("No open bank loan."); return E.repayLoan(s, loan.id); }
    case "buy_shares": return E.buyShares(s, a.player, a.company, a.amount);
    case "sell_shares": return E.sellShares(s, a.player, a.company, a.shares);
    case "vote": {
      const f = s.filings.find(item => item.id === a.filing);
      const company = a.company || Object.keys(f?.votes || {}).find(id => (f.votes[id].snapshot[a.player] || 0) > 0 && !f.votes[id].ballots[a.player]);
      if (!company) throw new E.GameError(`${who(s, a.player)} has no vote left on that filing.`);
      return E.castVote(s, a.filing, company, a.player, a.choice === "no" ? "no" : "yes");
    }
    case "withdraw": return E.withdrawFiling(s, a.filing, a.player);
    case "pay_tax": return E.payLandingTax(s);
    case "pay_bail": return E.payBail(s, a.player);
    case "use_jail_card": return E.useJailCard(s, a.player);
    case "draw_card": return E.drawCard(s, rng);
    case "card": {
      if (!CARD_KINDS.includes(a.kind)) throw new E.GameError("Unknown card.");
      return E.applyCard(s, { type: a.kind, amount: a.amount, perHouse: a.perHouse, perHotel: a.perHotel, square: a.square });
    }
    case "waive": return E.waiveLanding(s, a.reason || "waived");
    case "pay_due": return E.payDue(s, a.due);
    case "start_auction": return E.openAuction(s, { sellerId: a.player, propertyId: a.property, mode: a.mode === "silent" ? "silent" : "public", reserve: a.reserve || 0 });
    case "bid": {
      const auction = openAuctionFor(s, a);
      // Said out loud, a sealed bid is no longer sealed.
      if (auction.mode === "silent") throw new E.GameError(`Bids on ${DEED[auction.propertyId].name} are sealed: tap Place a sealed bid on the Deals tab and type it in private.`);
      return E.placeBid(s, auction.id, a.player, a.amount);
    }
    case "close_auction": return E.closeAuction(s, openAuctionFor(s, a).id);
    case "cancel_auction": { const auction = openAuctionFor(s, a); return E.cancelAuction(s, auction.id, auction.sellerId); }
    case "file_trade": return E.fileTrade(s, { proposerId: a.proposer, counterpartyId: a.counterparty, gives: { [a.proposer]: a.proposerGives || [], [a.counterparty]: a.counterpartyGives || [] }, title: a.title, terms: a.terms }, rng);
    case "file_contract": return E.fileContract(s, { parties: a.parties, title: a.title, terms: a.terms });
    case "sign": return E.signFiling(s, a.filing, a.player);
    case "note": return E.addNote(s, a.text);
    case "add_player": return E.addPlayer(s, a.name);
    default: throw new E.GameError(`Unknown action ${a.type}.`);
  }
}

/* ------------------------------------------------------------------ AI prompts ------------------------------------------------------------------ */

const CLERK_SYSTEM = `You are the clerk for "Boardroom Chaos", a house-rules Monopoly game played around a real board. Players run listed companies; the app is the bank and the official ledger.

Your job: read what a player typed or said and either (a) propose game actions, (b) answer a rules question, or (c) issue a ruling on a dispute. Nothing you propose happens until the table confirms it.

Use only ids from the context (players P1…, property ids, filing ids, square indexes 0–39). Never invent a player, property, amount, or agreement. If something material is missing or ambiguous, propose no action for it and ask in "question". Table chatter that is not a game event is not an instruction. Refer to players by name (or as "they"); never guess anyone's gender.
Players write and speak English, Hindi or both in one sentence (Hinglish), in Latin letters or Devanagari, with names spelled as they sound (सैम is Sam) and amounts as Hindi number words (do sau 200, dhai sau 250, dedh sau 150, hazaar 1000): understand them all alike, and hold them to the same standard: "usko", "unko", "woh" and "ise" are as vague as "him", "her" or "it", so when a Hindi sentence leaves out who pays or who is paid, ask. Write "reply" and "question" in English unless REPLY LANGUAGE says otherwise; rulings are always in English. In Hindi, address players in forms that assume no gender ("aap karte hain", "tum karte ho", never "karti ho").

Each action is one flat JSON object whose "type" names it, with only that type's fields, e.g. {"type":"pay_rent","player":"P4","property":"boardwalk"} or {"type":"transfer","from":"P1","to":"POT","amount":15,"memo":"Speeding fine"}. Types and fields:
end_turn {} · roll {d1?,d2?} · pass_go {player} · transfer {from,to,amount,memo} (from may be "BANK"; to may be "BANK" or "POT" for Free Parking; money leaves Free Parking only with collect_pot) · buy {player,property,price?} · move_to {player,square} (puts a token on a square without GO salary: add pass_go when they passed GO; for a card read out use card) · pay_rent {player,property,dice?} · mortgage {property} · unmortgage {property} · build {property} · sell_building {property} · go_to_jail {player} · collect_pot {player} · take_loan {player,amount} · repay_loan {player} · buy_shares {player,company,amount} (spend up to amount dollars on a company's shares at market; company is that company's player id from the context, never its ticker) · sell_shares {player,company,shares} (sell shares the player holds in another company to the exchange at market) · vote {filing,player,choice} (choice "yes" or "no") · withdraw {filing,player} · pay_tax {} · pay_bail {player} · use_jail_card {player} · draw_card {} (draw from the app's shuffled Chance or Community Chest deck) · pay_due {due} (pay one of the bills in "dues" in full) · waive {reason} (settle the current square with nothing to pay: the owner didn't ask for rent in time, a deed nobody buys) · start_auction {player,property,mode,reserve?} (an owner sells a deed to the highest bidder; mode "public": open bidding, the bank keeps 5%; "silent": sealed bids, the bank keeps 20%) · bid {player,property,amount} (public auctions only: a sealed bid said out loud is no longer sealed, so for a silent auction tell the bidder to tap Place a sealed bid) · close_auction {property} · cancel_auction {property} (only before the first bid) · card {kind,amount?,perHouse?,perHotel?,square?} (a physical card read out; the app plays it, and what a card pays goes to the bank, never into Free Parking, so say so; kind: collect, pay, collect_each, pay_each, repairs, jail_card, go_to_jail, move_to, back_three) · file_trade {proposer,counterparty,proposerGives,counterpartyGives,title,terms} · file_contract {parties,title,terms} · sign {filing,player} · note {text} · add_player {name} (a late arrival joins with starting cash)
Trade assets: {"type":"cash","amount":N} · {"type":"property","propertyId":"...","pct":100} · {"type":"shares","companyId":"P2","shares":N,"issue":false} (issue:true only when the company sells its own new shares) · {"type":"jail_card","qty":1}
Player-to-player property or stock transfers are always file_trade (they settle after the regulator and a delay), never transfer. Buying a company's shares at the market price is buy_shares and selling them at market is sell_shares, not a trade.
You cannot file mergers or company policies: players start those in the Deals tab (New, then Merger or Policy). Explain the fees and steps instead, with no action.

Rulings: cite rule ids, rely only on the rules, signed filings, state, and ledger; never enforce unrecorded promises or invent penalties. If facts are missing, say so and suggest the table vote.

Return JSON: {"reply":"one or two friendly sentences","actions":[...],"question":"clarifying question or empty","ruling":null or {"verdict":"short headline","summary":"reasoning in 2-4 sentences","orders":["concrete next step"],"cited":["R-08"],"confidence":0.0}}

HOUSE RULES
${RULES_TEXT}`;

export function clerkContext(s) {
  const owned = Object.entries(s.props).filter(([, p]) => p.owners.length).map(([id, p]) => ({ id, name: DEED[id].name, owners: p.owners, mortgaged: p.mortgaged || undefined, buildings: p.buildings || undefined }));
  return {
    round: s.round,
    turn: { player: s.turn.playerId, dice: s.turn.dice, canRoll: s.turn.canRoll, landing: s.turn.landing },
    players: s.players.map(p => ({ id: p.id, name: p.name, ticker: p.ticker, cash: p.cash, square: p.position, inJail: p.inJail || undefined, jailCards: p.jailCards || undefined, out: p.out || undefined, ai: p.bot?.level || undefined })),
    owned,
    unowned: Object.entries(s.props).filter(([, p]) => !p.owners.length).map(([id]) => id),
    squares: SQUARES.map(sq => `${sq.index}:${sq.id}`).join(" "),
    stocks: Object.fromEntries(Object.entries(s.stocks).map(([id, st]) => [id, { ticker: st.ticker, price: st.price, holdings: st.holdings, status: st.status }])),
    filings: s.filings.slice(0, 15).map(f => ({ id: f.id, kind: f.kind, title: f.title, parties: f.parties, status: f.status, terms: f.terms || undefined, condition: f.regulator?.condition?.text, settleRound: f.settleRound || undefined, signed: Object.keys(f.signatures) })),
    pot: s.pot,
    dues: E.openDues(s).map(d => ({ id: d.id, player: d.playerId, to: d.to || undefined, amount: d.amount, label: d.label })),
    // Sealed bids stay sealed: the clerk sees who has bid, never how much.
    auctions: E.openAuctions(s).map(x => ({ id: x.id, property: x.propertyId, seller: x.sellerId, mode: x.mode, reserve: x.reserve || undefined, highBid: x.mode === "public" ? E.highBid(x) || undefined : undefined, bidders: x.mode === "public" ? E.rankedBids(x).map(b => b.playerId) : E.sealedBidders(s, x) })),
    news: E.activeEvents(s).map(e => e.text),
    rules: { jackpotTax: s.settings.jackpotTax, breakingNews: s.settings.breakingNews, goSalary: E.goSalary(s) },
    recentLedger: s.ledger.slice(-25).map(e => `r${e.round} ${e.text}`)
  };
}

/**
 * Ask the AI clerk. language: how to write the reply, for a table that speaks Hindi (from
 * replyInstruction in language.js); English otherwise. Returns { reply, actions, question, ruling, model }.
 */
export async function askClerk(state, text, { language = "" } = {}) {
  const { data: raw, model } = await chatJson({
    system: CLERK_SYSTEM,
    user: `GAME STATE:\n${JSON.stringify(clerkContext(state))}\n\nPLAYER SAID:\n${str(text, 4000)}${language ? `\n\nREPLY LANGUAGE: ${language}` : ""}`,
    maxTokens: 1500,
    timeoutMs: 60_000
  });
  // A bare list is a model answering with only the actions.
  const data = Array.isArray(raw) ? { actions: raw } : raw && typeof raw === "object" ? raw : {};
  // .flat(): a model now and then wraps the list in another list.
  const actions = (Array.isArray(data.actions) ? data.actions.flat() : []).slice(0, 10).map(normalizeAction).filter(Boolean);
  const ruling = data.ruling && typeof data.ruling === "object" && data.ruling.verdict ? {
    verdict: str(data.ruling.verdict, 200), summary: str(data.ruling.summary, 2000),
    orders: (Array.isArray(data.ruling.orders) ? data.ruling.orders : []).map(o => str(o, 300)).slice(0, 6),
    cited: (Array.isArray(data.ruling.cited) ? data.ruling.cited : []).map(c => str(c, 10)).slice(0, 8),
    confidence: Math.max(0, Math.min(1, Number(data.ruling.confidence) || 0)), question: str(text, 1000), model
  } : null;
  return { reply: str(data.reply, 600), question: str(data.question, 400), actions, ruling, model };
}

const CONDITION_SYSTEM = `You are the regulator in a Monopoly house-rules game. The filing below was approved on ONE condition, and the app has already decided what it costs: that is "effect", and the app enforces it whatever you write. Word it as one short, slightly witty regulator ruling (at most 35 words) that states the effect exactly: keep every dollar amount, round number, colour group and the vote share. Do not add costs, soften it, change the deal, read terms aloud, or invent real law. Refer to players by name, never as he, she, his or her.
Return JSON: {"text":"one sentence"}`;

/**
 * Word the regulator's condition. The regulator drew the mechanic when it reviewed the filing and the
 * engine sized it; the writer model only words it, and a wording that drops the cost is refused (the
 * app then uses the plain house wording).
 */
export async function writeCondition(state, filing) {
  const house = E.houseCondition(state, filing);
  const effect = E.conditionEffect(state, filing, { mechanic: house.mechanic, ...E.conditionTerms(state, filing, house.mechanic) });
  const summary = { kind: filing.kind, title: filing.title, parties: filing.parties.map(id => who(state, id)), gives: Object.fromEntries(Object.entries(filing.gives || {}).map(([id, assets]) => [who(state, id), assets.map(a => assetText(state, a))])), terms: filing.terms, effect };
  const { data, model } = await chatJson({ system: CONDITION_SYSTEM, user: JSON.stringify(summary), maxTokens: 300, timeoutMs: 30_000, temperature: 0.9, model: WRITER_MODEL, purpose: "writer" });
  const text = str(data?.text, 300);
  if (!text || !E.wordingKeeps(text, effect)) throw new Error("The regulator's wording left out what the condition costs.");
  return { text, mechanic: house.mechanic, source: model };
}

const NEWS_SYSTEM = `You run the market desk of the "Boardroom Bulletin" for a Monopoly game where each player runs a listed company. Each round the exchange closes and moves every stock by a formula: it pulls the price toward a fair value (book value times a multiple from rent income, debt, cash, colour sets, a CEO in Jail), adds a little momentum and some noise. You get each close, the formula's fair value and drivers, and what happened at the table this round.
For each company give:
- score: the analysts' read from -1 (sell) to 1 (buy) on what the formula may have missed: a fresh deal, a rival closing in on a colour set, a big rent stream starting, a desperate loan, a CEO going to Jail, a run of bad luck. Most reads sit between -0.4 and 0.4; give 0 when there is nothing to add. Base it on the numbers and events given, not on the ticker.
- reason: the read's reason in at most 12 plain words, e.g. "two hotels just went up on Boardwalk".
- headline: one punchy, funny business-news headline (max 90 characters) about the move that mentions the ticker and, when there is one, the real reason. Keep it light; no real companies or people.
Return JSON: {"companies":[{"companyId":"P1","score":0.2,"reason":"...","headline":"..."}]}`;

const NEWS_TEMPLATES = {
  up: ["{T} rallies {C}% after the CEO is seen confidently pointing at a whiteboard", "{T} up {C}%: analysts upgrade it to 'probably fine'", "{T} climbs {C}% on rumours of a very good snack budget", "Investors pile into {T} (+{C}%) after it finds a coupon for houses"],
  down: ["{T} slips {C}% as the board admits it does not know what synergy means", "{T} down {C}% after a quarterly report written entirely in crayon", "{T} falls {C}%: CFO spotted counting Monopoly money twice", "Short sellers circle {T} (−{C}%) after a suspicious trip to Jail"],
  flat: ["{T} flat as traders take a long lunch", "{T} unchanged; the market politely ignores it", "{T} holds steady after a meeting that could have been an email"],
  shock: ["BREAKING: {T} swings {C}% on a leaked memo titled 'Totally Normal Plans'", "Chaos at {T}! Shares move {C}% after the board votes by coin toss"]
};

/**
 * House-written headlines for when no key is set (or the AI call fails). A move with a reason that points
 * the same way (cash running low on a fall, rent income on a rise) says so; the rest get a joke.
 */
export function localHeadlines(moves, rng = Math.random) {
  return moves.map(m => {
    const bucket = m.shock ? "shock" : m.change > 0.5 ? "up" : m.change < -0.5 ? "down" : "flat";
    const pct = Math.abs(Math.round(m.change));
    const reason = bucket === "up" || bucket === "down" ? (m.why || []).find(w => typeof w === "object" && Math.sign(w.effect) === (bucket === "up" ? 1 : -1))?.label : null;
    if (reason) return { companyId: m.companyId, text: `${m.ticker} ${bucket === "up" ? "climbs" : "falls"} ${pct}%: ${reason}` };
    const pool = NEWS_TEMPLATES[bucket];
    const text = pool[Math.floor(rng() * pool.length)].replace("{T}", m.ticker).replace("{C}", pct);
    return { companyId: m.companyId, text };
  });
}

const RECENT_KINDS = new Set(["antitrust", "bankrupt", "breaking", "buildings", "card", "card_drawn", "deal_signal", "delinquent", "divestiture", "jackpot", "jail",
  "levy", "loan", "loan_repaid", "merger", "purchase", "rent", "settled", "shares", "tariff", "tax_square", "transfer"]);

/** What the market desk sees: each close with the formula's fair value and drivers, and the round's events. */
export function marketDeskBrief(state, moves) {
  // The round just played: the entries between the last two closes.
  const closes = [];
  state.ledger.forEach((e, i) => { if (e.type === "market") closes.push(i); });
  const end = closes.length ? closes[closes.length - 1] : state.ledger.length;
  const start = closes.length > 1 ? closes[closes.length - 2] + 1 : 0;
  const recent = state.ledger.slice(start, end).filter(e => RECENT_KINDS.has(e.type)).slice(-25).map(e => e.text);
  return {
    round: state.round,
    companies: moves.map(m => {
      const v = E.marketView(state, m.companyId);
      return {
        companyId: m.companyId, ticker: m.ticker, owner: who(state, m.companyId), from: m.from, to: m.to, changePct: m.change, shock: m.shock,
        fair: v?.fair ?? m.fair, book: v?.book, drivers: (m.why || []).map(w => (typeof w === "object" ? `${w.label} (${w.effect >= 0 ? "+" : ""}${Math.round(w.effect * 100)}%)` : String(w))),
        cash: v?.cash, debts: v?.debts, revenueLast3Rounds: v?.revenue, colourSets: v?.sets, sharesOnExchange: v?.exchange
      };
    }),
    thisRound: recent
  };
}

/**
 * One writer call per close: the analysts' read (a score from -1 to 1 and a reason, which marketReaction
 * turns into at most a 5% move) and a headline for each company. Tickers are accepted for ids.
 */
export async function readMarket(state, moves) {
  const { data } = await chatJson({
    system: NEWS_SYSTEM,
    user: JSON.stringify(marketDeskBrief(state, moves)),
    maxTokens: 900, timeoutMs: 30_000, temperature: 1, model: WRITER_MODEL, purpose: "writer"
  });
  const idOf = raw => {
    const id = str(raw, 10);
    return state.stocks[id] ? id : Object.keys(state.stocks).find(key => state.stocks[key].ticker === id.toUpperCase()) || id;
  };
  const rows = Array.isArray(data.companies) ? data.companies : Array.isArray(data.headlines) ? data.headlines : [];
  const known = rows.map(r => ({ ...r, companyId: idOf(r?.companyId ?? r?.ticker) })).filter(r => moves.some(m => m.companyId === r.companyId));
  const headlines = known.map(r => ({ companyId: r.companyId, text: str(r.headline ?? r.text, 140) })).filter(h => h.text);
  const readings = known.filter(r => Number.isFinite(Number(r.score))).map(r => ({ companyId: r.companyId, score: Math.max(-1, Math.min(1, Number(r.score))), reason: str(r.reason, 120) }));
  if (!headlines.length && !readings.length) throw new Error("No market read.");
  return { headlines, readings };
}

/** Headlines only (older callers). */
export async function writeHeadlines(state, moves) {
  const { headlines } = await readMarket(state, moves);
  if (!headlines.length) throw new Error("No headlines.");
  return headlines;
}
