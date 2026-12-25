/**
 * The board, drawn from the live game state: a schematic of the 40-square loop on an 11 × 11
 * grid with colour bands, owners, buildings, mortgages and every player's token. The Board tab
 * and the live-table screen both use it. All text is escaped, and colours pass through safeColor.
 */
import * as E from "./engine.js";
import { SQUARES, JAIL_INDEX, OWNABLE_KINDS } from "./board.js";
import { esc, usd, icon, die, safeColor, groupColor, who } from "./ui.js";

const SHORT = {
  go: "GO", mediterranean: "Mediterr.", baltic: "Baltic", "income-tax": "Income tax", "reading-railroad": "Reading RR",
  oriental: "Oriental", vermont: "Vermont", connecticut: "Connect.", jail: "Jail", "st-charles": "St Charles",
  "electric-company": "Electric", states: "States", virginia: "Virginia", "pennsylvania-railroad": "Penn RR",
  "st-james": "St James", tennessee: "Tennessee", "new-york": "New York", "free-parking": "Free Parking",
  kentucky: "Kentucky", indiana: "Indiana", illinois: "Illinois", "bo-railroad": "B&O RR", atlantic: "Atlantic",
  ventnor: "Ventnor", "water-works": "Water", "marvin-gardens": "Marvin G.", "go-to-jail": "Go to Jail",
  pacific: "Pacific", "north-carolina": "N Carolina", "pennsylvania-avenue": "Penn Ave", "short-line": "Short Line",
  "park-place": "Park Place", "luxury-tax": "Luxury tax", boardwalk: "Boardwalk",
  "chest-1": "Chest", "chest-2": "Chest", "chest-3": "Chest", "chance-1": "Chance", "chance-2": "Chance", "chance-3": "Chance"
};
const KIND_ICON = { chance: "question", chest: "card", tax: "coins", railroad: "rail", parking: "coins", gotojail: "gavel", jail: "jail" };

/** Grid row and column (1-based) of a square: GO bottom right, then clockwise around the board. */
export function gridSpot(index) {
  if (index === 0) return [11, 11];
  if (index < 10) return [11, 11 - index];
  if (index === 10) return [11, 1];
  if (index < 20) return [21 - index, 1];
  if (index === 20) return [1, 1];
  if (index < 30) return [1, index - 19];
  if (index === 30) return [1, 11];
  return [index - 29, 11];
}
/** Which edge a square sits on: b(ottom), l(eft), t(op), r(ight) or c(orner). */
export const sideOf = index => (index % 10 === 0 ? "c" : index < 10 ? "b" : index < 20 ? "l" : index < 30 ? "t" : "r");

/** Dark or light text, whichever reads better on a player's colour. */
export function inkOn(color) {
  const hex = safeColor(color).slice(1);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.6 ? "#0b1020" : "#ffffff";
}

/** One or two letters per player, two only where first letters collide. */
export function tokenLabels(s) {
  const names = s.players.map(p => [...p.name.trim().toLowerCase()]);
  const used = new Set();
  return Object.fromEntries(s.players.map((p, i) => {
    const me = names[i];
    const first = (me[0] || "?").toUpperCase();
    const rivals = names.filter((n, j) => j !== i && n[0] === me[0]);
    const options = rivals.length ? [] : [first];
    // Sam and Sara become "Sm" and "Sr": a letter where this name differs from every rival. Each label is
    // used once (Sam and Smo would both make "Sm"), so a later one takes its next letter, or its seat number.
    for (let k = 1; k < me.length; k += 1) if (rivals.every(r => r[k] !== me[k])) options.push(first + me[k]);
    options.push(first + (i + 1), String(i + 1));
    const label = options.find(x => !used.has(x)) ?? `${first}${i + 1}`;
    used.add(label);
    return [p.id, label];
  }));
}

/** A one-line description of where the turn stands, for the board centre and the live screen. */
export function turnStatus(s) {
  if (s.ended) return `Game over: ${who(s, s.ended.winnerId)} wins.`;
  const t = s.turn, p = E.currentPlayer(s), l = t.landing;
  if (!l) {
    if (p.inJail && t.canRoll) return `${p.name} is in Jail: roll doubles or pay ${usd(s.settings.bail)}.`;
    return t.canRoll ? `${p.name} to roll.` : `${p.name} is on ${SQUARES[p.position].name}.`;
  }
  const sq = SQUARES[l.square];
  if (l.done) return l.outcome ? `${p.name}: ${l.reason || l.outcome}` : t.canRoll ? `${p.name} rolls again.` : `${p.name} is on ${sq.name}.`;
  switch (l.kind) {
    case "buy": return `${p.name} is on ${sq.name}: for sale at ${usd(sq.price)}.`;
    case "rent": {
      let amount = "";
      try { amount = ` ${usd(E.rentQuote(s, p.id, l.propertyId, t.dice ? t.dice[0] + t.dice[1] : 0).total)}`; } catch { /* quote needs more context */ }
      // A co-owner who lands on the deed pays only the other owners.
      const owners = E.prop(s, l.propertyId).owners.filter(o => o.id !== p.id).map(o => who(s, o.id)).join(" & ");
      return `${p.name} owes${amount} rent to ${owners} on ${sq.name}.`;
    }
    case "tax": return `${p.name} owes ${usd(l.amount)} ${sq.name}.`;
    case "card": return `${p.name} draws a ${l.deck === "chance" ? "Chance" : "Community Chest"} card.`;
    case "parking": return s.settings.jackpotTax && s.pot > 0 ? `${p.name} hits the Free Parking jackpot: ${usd(s.pot)}, ${usd(E.jackpotTax(s.pot).net)} after the jackpot tax.` : `${p.name} hits the Free Parking jackpot: ${usd(s.pot)}.`;
    default: return `${p.name} is on ${sq.name}.`;
  }
}

const lastSeen = new Map();
/** True the first time a player is drawn on a new square, so only fresh moves animate. */
function movedSince(gameId, p) {
  const key = `${gameId}:${p.id}`;
  const before = lastSeen.get(key);
  lastSeen.set(key, p.position);
  return before !== undefined && before !== p.position;
}

function ownerMark(s, live, side) {
  if (!live.owners.length) return "";
  const color = id => safeColor(s.players.find(p => p.id === id)?.color);
  if (live.owners.length === 1) return `<i class="own" style="--o:${color(live.owners[0].id)}"></i>`;
  let at = 0;
  const stops = live.owners.map(o => { const from = at; at += o.pct; return `${color(o.id)} ${from}% ${at}%`; }).join(", ");
  return `<i class="own" style="--o:linear-gradient(${side === "l" || side === "r" ? "180deg" : "90deg"}, ${stops})"></i>`;
}

function buildings(n) {
  if (!n) return "";
  return n === 5 ? '<span class="pips"><i class="hotel"></i></span>' : `<span class="pips">${"<i></i>".repeat(n)}</span>`;
}

function squareLabel(s, sq, live) {
  if (sq.kind === "parking" && s.settings.freeParking) return `${esc(SHORT[sq.id])}<b class="amt">${usd(s.pot)}</b>`;
  if (sq.kind === "go") return `Collect<b class="amt">${usd(E.goSalary(s))}</b>`;
  if (sq.kind === "tax") return `${esc(SHORT[sq.id])}<b class="amt">${usd(sq.amount)}</b>`;
  if (live && !live.owners.length) return `${esc(SHORT[sq.id] || sq.name)}<b class="amt">${usd(sq.price)}</b>`;
  return esc(SHORT[sq.id] || sq.name);
}

function describe(s, sq, live, here) {
  const parts = [sq.name];
  if (live) {
    parts.push(live.owners.length ? `owned by ${live.owners.map(o => who(s, o.id)).join(" and ")}` : `unowned, ${usd(sq.price)}`);
    if (live.mortgaged) parts.push("mortgaged");
    if (live.buildings) parts.push(live.buildings === 5 ? "hotel" : `${live.buildings} house${live.buildings > 1 ? "s" : ""}`);
  }
  if (here.length) parts.push(`${here.map(p => p.name).join(", ")} here`);
  return parts.join(", ");
}

/**
 * The board as an HTML string.
 *   act:     data-act for tapping a square (deeds only), or "" for none
 *   focus:   a square index to ring (what the host is looking at)
 *   center:  extra HTML for the middle of the board (defaults to the turn summary)
 */
export function renderBoard(s, { act = "open-sheet", focus = null, center = null } = {}) {
  const labels = tokenLabels(s);
  const current = s.ended ? null : s.turn.playerId;
  const active = s.players.filter(E.isActive);
  const pending = s.turn.landing && !s.turn.landing.done ? s.turn.landing.square : null;
  const cells = SQUARES.map(sq => {
    const [row, col] = gridSpot(sq.index);
    const side = sideOf(sq.index);
    const live = OWNABLE_KINDS.has(sq.kind) ? s.props[sq.id] : null;
    const here = active.filter(p => p.position === sq.index);
    const token = p => `<i class="${["tok", p.id === current ? "cur" : "", movedSince(s.id, p) ? "moved" : ""].filter(Boolean).join(" ")}" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}" title="${esc(p.name)}">${esc(labels[p.id])}</i>`;
    const group = (list, cls = "") => (list.length ? `<span class="toks${cls}">${list.map(token).join("")}</span>` : "");
    const tokens = sq.index === JAIL_INDEX
      ? `${group(here.filter(p => !p.inJail))}<span class="cell-box" aria-hidden="true">${group(here.filter(p => p.inJail), " jailed")}</span>`
      : group(here);
    const classes = ["sq", side, `k-${sq.kind}`, live?.mortgaged ? "mort" : "", current && E.currentPlayer(s).position === sq.index ? "here" : "", pending === sq.index ? "pending" : "", focus === sq.index ? "focus" : "", here.length > 3 ? "crowd" : ""].filter(Boolean).join(" ");
    const band = sq.kind === "street" ? `<i class="band" style="--g:${groupColor(sq.group)}">${buildings(live?.buildings)}</i>` : "";
    const glyph = sq.kind === "go" ? '<b class="glyph go-mark">GO</b>'
      : sq.kind !== "street" ? icon(sq.kind === "utility" ? (sq.id === "water-works" ? "drop" : "bulb") : KIND_ICON[sq.kind] || "info", "glyph") : "";
    const tag = live && act ? "button" : "div";
    const attrs = live && act ? ` type="button" data-act="${esc(act)}" data-sheet="property" data-id="${esc(sq.id)}"` : "";
    return `<${tag} class="${classes}" style="grid-area:${row} / ${col}"${attrs} data-i="${sq.index}" aria-label="${esc(describe(s, sq, live, here))}">
      ${band}${ownerMark(s, live || { owners: [] }, side)}${glyph}<span class="sq-name">${squareLabel(s, sq, live)}</span>${tokens}
    </${tag}>`;
  }).join("");
  const turnColor = current ? safeColor(E.currentPlayer(s).color) : "#fbbf24";
  return `<div class="board-wrap"><div class="board" role="group" aria-label="Game board" style="--cur:${turnColor}">${cells}
    <div class="board-center">${center ?? boardCenter(s)}</div></div></div>`;
}

/** The default middle of the board: whose turn, the dice, what is pending, the pot and the latest entries. */
export function boardCenter(s) {
  const p = E.currentPlayer(s);
  const t = s.turn;
  const recent = s.ledger.filter(e => !["turn", "undo"].includes(e.type)).slice(-3).reverse();
  return `
    <div class="bc-turn" style="--c:${safeColor(p.color)}">${s.ended ? `${icon("trophy", "xs")} <b>${esc(who(s, s.ended.winnerId))}</b> wins` : `<span><b>${esc(p.name)}</b>'s turn</span>`}<small>Round ${s.round}</small></div>
    ${t.dice ? `<div class="bc-dice">${die(t.dice[0], "sm")}${die(t.dice[1], "sm")}<b>${t.dice[0] + t.dice[1]}</b></div>` : ""}
    <p class="bc-status">${esc(turnStatus(s))}</p>
    ${s.settings.freeParking ? `<p class="bc-pot">${icon("coins", "xs")} Pot ${usd(s.pot)}</p>` : ""}
    ${recent.length ? `<ol class="bc-feed">${recent.map(e => `<li>${esc(e.text)}</li>`).join("")}</ol>` : ""}`;
}
