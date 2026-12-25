/**
 * Moves players make from their own devices: the live table's "act" messages. A move arrives as a small
 * JSON object from a device the host let into a seat; the host's device checks it here before applying
 * it: that the move is one a player may make, on their own turn when it is a turn move, and only with
 * their own money, deeds and shares. Everything else (closing the bank's auctions, edits, rulings) stays with
 * the host. The app's AI players (bot.js) play through these same moves, so a bot can do no more than a seat.
 *
 * Pure functions over the engine, so the rules are tested in Node.
 */
import * as E from "./engine.js";
import { DEED, SQUARES } from "./board.js";
import { CARD_KINDS } from "./clerk.js";

/** Each move a device may send, and whether it needs the sender's turn. */
export const REMOTE_MOVES = Object.freeze({
  roll: "turn", buy_landing: "turn", pass: "turn", auction_landing: "turn", pay_rent: "turn", pay_tax: "turn", collect_pot: "turn",
  draw_card: "turn", card: "turn", card_read: "turn", pay_bail: "turn", use_jail_card: "turn", end_turn: "turn",
  buy_shares: "any", sell_shares: "any", take_loan: "any", repay_loan: "any", mortgage: "any", unmortgage: "any",
  build: "any", sell_building: "any", start_auction: "any", bid: "any", close_auction: "any", cancel_auction: "any",
  sign: "any", vote: "any", withdraw: "any", pay_due: "any", pay: "any"
});

const id = (value, max = 40) => (typeof value === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value.slice(0, max) : null);
const int = (value, min = 0, max = 1_000_000) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Whitelist one move from a device: unknown moves are dropped (null), unknown fields are dropped. */
export function normalizeMove(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.hasOwn(REMOTE_MOVES, raw.type)) return null;
  const m = { type: raw.type };
  const put = (key, value) => { if (value !== null && value !== undefined && value !== "") m[key] = value; };
  switch (raw.type) {
    case "roll": if (raw.d1 !== undefined || raw.d2 !== undefined) { put("d1", int(raw.d1, 1, 6)); put("d2", int(raw.d2, 1, 6)); if (!m.d1 || !m.d2) return null; } break;
    case "pay_rent": put("pass", id(raw.pass)); break;
    case "card":
      if (!CARD_KINDS.includes(raw.kind)) return null;
      m.kind = raw.kind;
      put("amount", int(raw.amount, 0, 100_000)); put("perHouse", int(raw.perHouse, 0, 10_000)); put("perHotel", int(raw.perHotel, 0, 10_000)); put("square", int(raw.square, 0, 39));
      break;
    case "end_turn": if (raw.force === true) m.force = true; break;
    case "buy_shares": put("company", id(raw.company)); put("amount", int(raw.amount, 1)); break;
    case "sell_shares": put("company", id(raw.company)); put("shares", int(raw.shares, 1, 10_000)); break;
    case "take_loan": put("amount", int(raw.amount, 1)); break;
    case "repay_loan": put("loan", id(raw.loan)); break;
    case "mortgage": case "unmortgage": case "build": case "sell_building": put("property", id(raw.property)); break;
    case "start_auction": put("property", id(raw.property)); m.mode = raw.mode === "silent" ? "silent" : "public"; put("reserve", int(raw.reserve, 0, 100_000)); break;
    case "bid": put("auction", id(raw.auction)); put("amount", int(raw.amount, 1)); break;
    case "close_auction": case "cancel_auction": put("auction", id(raw.auction)); break;
    case "sign": case "withdraw": put("filing", id(raw.filing)); break;
    case "vote": put("filing", id(raw.filing)); put("company", id(raw.company)); m.choice = raw.choice === "no" ? "no" : "yes"; break;
    case "pay_due": put("due", id(raw.due)); break;
    case "pay": put("to", id(raw.to)); put("amount", int(raw.amount, 1)); put("memo", text(raw.memo, 80)); break;
    default: break;
  }
  return m;
}

const no = message => { throw new E.GameError(message); };
const owns = (s, seat, propertyId) => Boolean(DEED[propertyId]) && E.prop(s, propertyId).owners.some(o => o.id === seat);
/**
 * The largest amounts a printed card asks for: $200 from the bank, $50 from each player. A device reading
 * out a bigger one still plays, but the host approves it first.
 */
export const CARD_LIMITS = Object.freeze({ collect: 200, collect_each: 50 });
const deedName = propertyId => DEED[propertyId]?.name || "that deed";
const openAuction = (s, auctionId) => E.openAuctions(s).find(a => a.id === auctionId) || no("That auction has closed.");

/**
 * May `seat` make move `m` now? Throws a GameError that reads well on the player's screen if not.
 * `roll`: whether this table lets players roll the app's dice from their own device.
 */
export function authorize(s, seat, m, { roll = true } = {}) {
  if (!m) no("The app doesn't know that move.");
  const p = s.players.find(x => x.id === seat);
  if (!p || !E.isActive(p)) no("You're not in the game.");
  if (s.ended) no("The game is over.");
  const t = s.turn, l = t.landing;
  if (REMOTE_MOVES[m.type] === "turn" && t.playerId !== seat) no(`It's ${E.currentPlayer(s).name}'s turn.`);
  const square = kind => { if (!l || l.done || l.kind !== kind) no("There's nothing to settle on this square right now."); };
  switch (m.type) {
    case "roll":
      if (!m.d1 && !roll) no("At this table the host rolls the app's dice. Roll your own and enter them.");
      if (!t.canRoll) no(t.rolled ? "You've rolled this turn: end the turn when you're done." : "You can't roll right now.");
      if (l && !l.done) no("Settle this square first, then roll.");
      return;
    case "buy_landing": case "pass": case "auction_landing": square("buy"); return;
    case "pay_rent":
      square("rent");
      if (m.pass && !E.usablePasses(s, seat, l.propertyId).some(x => x.id === m.pass)) no("That rent-free pass doesn't cover this square.");
      return;
    case "pay_tax": square("tax"); return;
    case "collect_pot": square("parking"); return;
    case "draw_card": case "card_read": square("card"); return;
    case "card":
      square("card");
      // A card read out needs what it says: an amount, the repair rates, or the square it sends the token to.
      if (["collect", "pay", "collect_each", "pay_each"].includes(m.kind) && !m.amount) no("Enter the amount on the card.");
      if (m.kind === "repairs" && !m.perHouse && !m.perHotel) no("Enter what the card charges for each house and hotel.");
      if (m.kind === "move_to" && m.square === undefined) no("Choose the square the card sends you to.");
      return;
    case "pay_bail": case "use_jail_card": if (!p.inJail) no("You're not in Jail."); return;
    case "end_turn":
      // A device may leave a deed unbought or the jackpot uncollected, but not walk away from what it owes.
      if (l && !l.done && ["rent", "tax", "card"].includes(l.kind)) no(l.kind === "rent" ? "Pay the rent first: raise the cash if you need to, or ask the host to waive it."
        : l.kind === "tax" ? "Pay the tax first: raise the cash if you need to, or ask the host." : "Draw your card, or record the one you drew, first.");
      // Ending the turn anyway skips a deed or a doubles roll, never the roll itself.
      if (t.canRoll && !t.rolled) no("You haven't rolled yet.");
      if (m.force) return;
      if (l && !l.done) no("Settle this square first, or end the turn anyway.");
      if (t.canRoll && t.rolled && !p.inJail) no("You rolled doubles: roll again.");
      return;
    case "buy_shares": case "sell_shares":
      if (!s.stocks[m.company]) no("That stock isn't listed.");
      if (m.type === "buy_shares" && !m.amount) no("Enter how much to spend.");
      if (m.type === "sell_shares" && !m.shares) no("Enter how many shares to sell.");
      return;
    case "take_loan": if (!m.amount) no("Enter an amount."); return;
    case "repay_loan": {
      const loan = E.openLoans(s, seat).find(x => x.id === m.loan);
      if (!loan) no("That isn't one of your loans.");
      return;
    }
    case "mortgage": case "unmortgage": case "build": case "sell_building": case "start_auction":
      if (!owns(s, seat, m.property)) no(`You don't own ${deedName(m.property)}.`);
      // Mortgaging and building charge or pay every owner, so a shared deed goes through the host.
      if (m.type !== "start_auction" && !E.soleOwner(E.prop(s, m.property), seat)) {
        const others = E.prop(s, m.property).owners.filter(o => o.id !== seat).map(o => E.nameOf(s, o.id));
        no(`You share ${deedName(m.property)} with ${others.join(" and ")}, and this changes their money too: ask the host, so every owner agrees.`);
      }
      return;
    case "bid": if (!m.amount) no("Enter a bid."); openAuction(s, m.auction); return;
    case "close_auction": case "cancel_auction": {
      const seller = openAuction(s, m.auction).sellerId;
      if (seller === E.BANK) no("The host closes the bank's auctions.");
      if (seller !== seat) no("Only the seller can do that.");
      return;
    }
    case "sign": case "withdraw": case "vote":
      if (!s.filings.some(f => f.id === m.filing)) no("That deal is gone.");
      return;
    case "pay_due": {
      const due = s.dues.find(d => d.id === m.due);
      if (!due || due.playerId !== seat) no("That isn't one of your bills.");
      return;
    }
    case "pay":
      if (!m.amount) no("Enter an amount.");
      if (m.to === seat) no("Choose who to pay.");
      if (![E.BANK, E.POT].includes(m.to) && !s.players.some(x => x.id === m.to && E.isActive(x))) no("Choose who to pay.");
      return;
    default: no("The app doesn't know that move.");
  }
}

/** Apply an authorized move for `seat`. The engine checks the rest (cash, sets, the bank's limits). */
export function applyMove(s, seat, m, rng = null) {
  switch (m.type) {
    // The app's dice come from the table's own draws (or a test's rng); real dice are typed in.
    case "roll": return m.d1 ? E.rollDice(s, m.d1, m.d2) : E.rollTableDice(s, rng);
    case "buy_landing": return E.buyProperty(s, seat, s.turn.landing.propertyId);
    case "pass": return E.waiveLanding(s, "passed");
    case "auction_landing": return E.openAuction(s, { sellerId: E.BANK, propertyId: s.turn.landing.propertyId, mode: "public" });
    case "pay_rent": return E.payLandingRent(s, { passId: m.pass || null });
    case "pay_tax": return E.payLandingTax(s);
    case "collect_pot": return E.collectPot(s, seat);
    case "draw_card": return E.drawCard(s, rng);
    case "card": return E.applyCard(s, { type: m.kind, amount: m.amount, perHouse: m.perHouse, perHotel: m.perHotel, square: m.square });
    case "card_read": return E.waiveLanding(s, "card read");
    case "pay_bail": return E.payBail(s, seat);
    case "use_jail_card": return E.useJailCard(s, seat);
    case "end_turn": return E.endTurn(s, rng);
    case "buy_shares": return E.buyShares(s, seat, m.company, m.amount);
    case "sell_shares": return E.sellShares(s, seat, m.company, m.shares);
    case "take_loan": return E.takeLoan(s, seat, m.amount);
    case "repay_loan": return E.repayLoan(s, m.loan);
    case "mortgage": return E.setMortgage(s, m.property, true);
    case "unmortgage": return E.setMortgage(s, m.property, false);
    case "build": return E.changeBuildings(s, m.property, 1);
    case "sell_building": return E.changeBuildings(s, m.property, -1);
    case "start_auction": return E.openAuction(s, { sellerId: seat, propertyId: m.property, mode: m.mode, reserve: m.reserve || 0 });
    case "bid": return E.placeBid(s, m.auction, seat, m.amount);
    case "close_auction": return E.closeAuction(s, m.auction);
    case "cancel_auction": return E.cancelAuction(s, m.auction, seat);
    case "sign": return E.signFiling(s, m.filing, seat);
    case "withdraw": return E.withdrawFiling(s, m.filing, seat);
    case "vote": {
      const f = s.filings.find(x => x.id === m.filing);
      const company = m.company || Object.keys(f?.votes || {}).find(c => (f.votes[c].snapshot?.[seat] || 0) > 0 && !f.votes[c].ballots?.[seat]);
      if (!company) no("You have no vote left on that deal.");
      return E.castVote(s, m.filing, company, seat, m.choice);
    }
    case "pay_due": return E.payDue(s, m.due);
    case "pay": return E.transfer(s, seat, m.to, m.amount, m.memo || "");
    default: return no("The app doesn't know that move.");
  }
}

/** The squares a printed card sends a token to: GO, Illinois, St. Charles, Boardwalk, and the railroads and utilities ("the nearest"). */
export const CARD_SQUARES = Object.freeze([0, 5, 11, 12, 15, 24, 25, 28, 35, 39]);

/**
 * A move the host approves first even when moves apply at once: what a device could otherwise pick for
 * itself. A printed card for more than any real card pays, or to a square no card names; any card read
 * out at a table that draws from the app's decks (`cards: "app"`); and dice typed in at a table whose
 * players roll the app's dice (`roll`). Returns the reason, or null.
 */
export function needsHost(s, seat, m, { roll = true, cards = "physical" } = {}) {
  if (m?.type === "card" && Object.hasOwn(CARD_LIMITS, m.kind) && (m.amount || 0) > CARD_LIMITS[m.kind]) {
    return `${m.kind === "collect" ? "collecting" : "collecting from each player"} ${E.money(m.amount)} is more than a printed card pays`;
  }
  if (m?.type === "card" && m.kind === "move_to" && !CARD_SQUARES.includes(m.square)) return `no printed card sends a token to ${SQUARES[m.square]?.name || "that square"}`;
  if ((m?.type === "card" || m?.type === "card_read") && cards === "app") return "this table draws its cards from the app's decks";
  if (m?.type === "roll" && m.d1 && roll) return "dice typed in, at a table where players roll the app's dice";
  return null;
}

/** Check and apply in one step: what the host runs for a device's move. */
export function playMove(s, seat, raw, { roll = true, rng = null } = {}) {
  const m = normalizeMove(raw);
  authorize(s, seat, m, { roll });
  return applyMove(s, seat, m, rng);
}

/** The move in words, for the host's "ask first" card. Sealed bids never show their amount. */
export function describeMove(s, seat, m) {
  const name = E.nameOf(s, seat);
  const stock = m?.company && s.stocks[m.company];
  switch (m?.type) {
    case "roll": return m.d1 ? `${name} rolls ${m.d1} and ${m.d2}` : `${name} rolls the dice`;
    case "buy_landing": { const d = s.turn.landing?.propertyId; return `${name} buys ${deedName(d)} for ${E.money(DEED[d]?.price || 0)}`; }
    case "pass": return `${name} passes on ${deedName(s.turn.landing?.propertyId)}`;
    case "auction_landing": return `${name} passes on ${deedName(s.turn.landing?.propertyId)} and the bank auctions it`;
    case "pay_rent": return `${name} pays the rent on ${deedName(s.turn.landing?.propertyId)}${m.pass ? " with a rent-free pass" : ""}`;
    case "pay_tax": return `${name} pays the tax`;
    case "collect_pot": return `${name} collects Free Parking`;
    case "draw_card": return `${name} draws a card`;
    case "card": return `${name} read a ${m.kind.replace(/_/g, " ")} card${m.amount ? ` for ${E.money(m.amount)}` : ""}${m.kind === "move_to" ? ` (to ${SQUARES[m.square]?.name || "a square"})` : ""}`;
    case "card_read": return `${name}'s card needs nothing from the bank`;
    case "pay_bail": return `${name} pays bail`;
    case "use_jail_card": return `${name} uses a Get Out of Jail Free card`;
    case "end_turn": return `${name} ends the turn`;
    case "buy_shares": return `${name} buys ${E.money(m.amount)} of ${stock?.ticker || "stock"} at market`;
    case "sell_shares": return `${name} sells ${m.shares} ${stock?.ticker || ""} share${m.shares === 1 ? "" : "s"} at market`;
    case "take_loan": return `${name} borrows ${E.money(m.amount)} from the bank`;
    case "repay_loan": return `${name} repays a bank loan`;
    case "mortgage": return `${name} mortgages ${deedName(m.property)}`;
    case "unmortgage": return `${name} lifts the mortgage on ${deedName(m.property)}`;
    case "build": return `${name} builds on ${deedName(m.property)}`;
    case "sell_building": return `${name} sells a building on ${deedName(m.property)}`;
    case "start_auction": return `${name} puts ${deedName(m.property)} up for a ${m.mode} auction${m.reserve ? `, reserve ${E.money(m.reserve)}` : ""}`;
    case "bid": {
      const a = (s.auctions || []).find(x => x.id === m.auction);
      return a?.mode === "silent" ? `${name} places a sealed bid on ${deedName(a.propertyId)}` : `${name} bids ${E.money(m.amount)} on ${deedName(a?.propertyId)}`;
    }
    case "close_auction": return `${name} closes the auction on ${deedName((s.auctions || []).find(x => x.id === m.auction)?.propertyId)}`;
    case "cancel_auction": return `${name} calls off the auction on ${deedName((s.auctions || []).find(x => x.id === m.auction)?.propertyId)}`;
    case "sign": return `${name} signs ${s.filings.find(f => f.id === m.filing)?.title || "a deal"}`;
    case "withdraw": return `${name} withdraws ${s.filings.find(f => f.id === m.filing)?.title || "a deal"}`;
    case "vote": return `${name} votes ${m.choice} on ${s.filings.find(f => f.id === m.filing)?.title || "a deal"}`;
    case "pay_due": return `${name} pays a bill`;
    case "pay": return `${name} pays ${E.nameOf(s, m.to)} ${E.money(m.amount)}${m.memo ? ` for ${m.memo}` : ""}`;
    default: return `${name} makes a move`;
  }
}
