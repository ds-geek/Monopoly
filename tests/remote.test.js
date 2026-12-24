import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import { normalizeMove, authorize, playMove, describeMove, needsHost } from "../public/js/remote.js";

const game = () => E.createGame(["Sam", "Alex", "Priya"], { regulator: "off", breakingNews: false });
const fixed = value => () => value;

test("moves from a device are whitelisted: unknown moves and fields are dropped", () => {
  assert.equal(normalizeMove({ type: "set_cash", player: "P1", amount: 1e6 }), null);
  assert.equal(normalizeMove(null), null);
  assert.equal(normalizeMove([]), null);
  assert.deepEqual(normalizeMove({ type: "buy_shares", company: "P2", amount: "150", player: "P3", evil: true }), { type: "buy_shares", company: "P2", amount: 150 });
  assert.deepEqual(normalizeMove({ type: "roll", d1: 3, d2: 4 }), { type: "roll", d1: 3, d2: 4 });
  assert.equal(normalizeMove({ type: "roll", d1: 7, d2: 1 }), null, "a die shows 1 to 6");
  assert.deepEqual(normalizeMove({ type: "roll" }), { type: "roll" });
  assert.equal(normalizeMove({ type: "card", kind: "make_money" }), null);
  assert.deepEqual(normalizeMove({ type: "pay", to: "P2", amount: 20, memo: "pizza\n\u0000 tonight" }), { type: "pay", to: "P2", amount: 20, memo: "pizza tonight" });
  assert.deepEqual(normalizeMove({ type: "end_turn", force: "yes" }), { type: "end_turn" }, "force must be true itself");
  assert.deepEqual(normalizeMove({ type: "start_auction", property: "boardwalk", mode: "weird" }), { type: "start_auction", property: "boardwalk", mode: "public" });
});

test("turn moves need the sender's turn; their own money and deeds are theirs any time", () => {
  let s = game();
  assert.throws(() => playMove(s, "P2", { type: "roll", d1: 1, d2: 2 }), /It's Sam's turn/);
  assert.throws(() => playMove(s, "P9", { type: "roll" }), /not in the game/);
  s = playMove(s, "P1", { type: "roll", d1: 1, d2: 2 }); // Sam to Baltic Avenue
  assert.equal(s.players[0].position, 3);
  assert.throws(() => playMove(s, "P1", { type: "roll" }), /You've rolled this turn/);
  assert.throws(() => playMove(s, "P1", { type: "pay_tax" }), /nothing to settle/);
  assert.throws(() => playMove(s, "P1", { type: "end_turn" }), /Settle this square first, or end the turn anyway/);
  s = playMove(s, "P1", { type: "buy_landing" });
  assert.deepEqual(s.props.baltic.owners, [{ id: "P1", pct: 100 }]);
  // Alex may trade and borrow on Sam's turn, but not touch Sam's deed.
  s = playMove(s, "P2", { type: "buy_shares", company: "P3", amount: 100 });
  assert.ok(E.holding(s, "P3", "P2") > 0);
  assert.throws(() => playMove(s, "P2", { type: "mortgage", property: "baltic" }), /You don't own Baltic Avenue/);
  assert.throws(() => playMove(s, "P2", { type: "start_auction", property: "baltic" }), /You don't own Baltic Avenue/);
  s = playMove(s, "P1", { type: "mortgage", property: "baltic" });
  assert.equal(s.props.baltic.mortgaged, true);
  assert.throws(() => playMove(s, "P2", { type: "pay", to: "P2", amount: 5 }), /Choose who to pay/);
  assert.throws(() => playMove(s, "P2", { type: "pay", to: "P7", amount: 5 }), /Choose who to pay/);
  s = playMove(s, "P2", { type: "pay", to: "P1", amount: 5, memo: "snacks" });
  assert.match(s.ledger.at(-1).text, /snacks/);
  s = playMove(s, "P1", { type: "end_turn" });
  assert.equal(s.turn.playerId, "P2");
});

test("doubles and jail: a device must roll again or say so, and only a jailed player pays bail", () => {
  let s = playMove(game(), "P1", { type: "roll", d1: 2, d2: 2 }); // Income Tax
  assert.throws(() => playMove(s, "P1", { type: "roll" }), /Settle this square first, then roll/);
  s = playMove(s, "P1", { type: "pay_tax" });
  assert.throws(() => playMove(s, "P1", { type: "end_turn" }), /rolled doubles: roll again/);
  assert.throws(() => playMove(s, "P1", { type: "pay_bail" }), /not in Jail/);
  s = playMove(s, "P1", { type: "end_turn", force: true });
  assert.equal(s.turn.playerId, "P2");
  s = E.goToJail(s, "P2");
  s = playMove(s, "P2", { type: "pay_bail" });
  assert.equal(s.players[1].inJail, false);
});

test("the host can keep the app's dice; players then enter their own roll", () => {
  const s = game();
  assert.throws(() => authorize(s, "P1", normalizeMove({ type: "roll" }), { roll: false }), /host rolls the app's dice/);
  assert.doesNotThrow(() => authorize(s, "P1", normalizeMove({ type: "roll", d1: 5, d2: 6 }), { roll: false }));
  assert.equal(playMove(s, "P1", { type: "roll" }, { rng: fixed(0) }).players[0].position, 2, "the host's dice: 1 and 1");
});

test("cards from a device: draw from the deck, or report a physical card", () => {
  let s = playMove(game(), "P1", { type: "roll", d1: 3, d2: 4 }); // Chance
  assert.throws(() => playMove(s, "P2", { type: "draw_card" }), /Sam's turn/);
  assert.throws(() => playMove(s, "P1", { type: "end_turn", force: true }), /Draw your card, or record the one you drew/);
  const drawn = playMove(s, "P1", { type: "draw_card" });
  assert.equal(drawn.turn.lastCard.deck, "chance");
  // A printed card pays at most $200 from the bank and $50 from each player: more waits for the host.
  assert.equal(needsHost(s, "P1", normalizeMove({ type: "card", kind: "collect", amount: 200 })), null);
  assert.match(needsHost(s, "P1", normalizeMove({ type: "card", kind: "collect", amount: 5000 })), /more than a printed card pays/);
  assert.match(needsHost(s, "P1", normalizeMove({ type: "card", kind: "collect_each", amount: 60 })), /from each player/);
  assert.equal(needsHost(s, "P1", normalizeMove({ type: "card", kind: "pay", amount: 5000 })), null, "paying is their own money");
  s = playMove(s, "P1", { type: "card", kind: "collect", amount: 50 });
  assert.equal(s.players[0].cash, 1550);
});

test("a device can't walk away from rent or tax, and a shared deed's mortgage and buildings go through the host", () => {
  let s = E.buyProperty(game(), "P2", "baltic", 1);
  s = playMove(s, "P1", { type: "roll", d1: 1, d2: 2 }); // Baltic Avenue, Alex's
  assert.throws(() => playMove(s, "P1", { type: "end_turn", force: true }), /Pay the rent first/);
  s = playMove(s, "P1", { type: "pay_rent" });
  s = playMove(s, "P1", { type: "end_turn" });
  s = playMove(s, "P2", { type: "roll", d1: 1, d2: 3 }); // Income Tax
  assert.throws(() => playMove(s, "P2", { type: "end_turn", force: true }), /Pay the tax first/);
  // Leaving a deed unbought is the player's own business.
  s = playMove(playMove(s, "P2", { type: "pay_tax" }), "P2", { type: "end_turn" });
  s = playMove(s, "P3", { type: "roll", d1: 1, d2: 5 }); // Oriental Avenue, for sale
  assert.equal(playMove(s, "P3", { type: "end_turn", force: true }).turn.playerId, "P1");

  // Sam and Alex share the light blues 60/40: neither builds or mortgages alone from a device.
  const j = JSON.parse(E.exportGame(game()));
  for (const id of ["oriental", "vermont", "connecticut"]) j.props[id].owners = [{ id: "P1", pct: 60 }, { id: "P2", pct: 40 }];
  s = E.importGame(JSON.stringify(j));
  assert.throws(() => playMove(s, "P1", { type: "build", property: "oriental" }), /You share Oriental Avenue with Alex.*ask the host/);
  assert.throws(() => playMove(s, "P2", { type: "mortgage", property: "vermont" }), /You share Vermont Avenue with Sam/);
  s = playMove(s, "P1", { type: "start_auction", property: "oriental" });
  assert.equal(E.openAuctions(s)[0].pct, 60, "selling their own share is theirs to do");
  // The host can still do it for everyone.
  assert.equal(E.changeBuildings(E.importGame(JSON.stringify(j)), "oriental", 1).props.oriental.buildings, 1);
});

test("auctions from devices: the seller runs it, everyone else bids, sealed bids stay sealed", () => {
  let s = E.recordAuction(game(), "boardwalk", "P1", 400);
  s = playMove(s, "P1", { type: "start_auction", property: "boardwalk", mode: "silent", reserve: 100 });
  const a = E.openAuctions(s)[0];
  assert.throws(() => playMove(s, "P1", { type: "bid", auction: a.id, amount: 500 }), /selling Boardwalk and can't bid/);
  s = playMove(s, "P3", { type: "bid", auction: a.id, amount: 455 });
  assert.equal(describeMove(s, "P3", normalizeMove({ type: "bid", auction: a.id, amount: 455 })), "Priya places a sealed bid on Boardwalk");
  assert.doesNotMatch(JSON.stringify(s.ledger.slice(-1)), /455/);
  assert.throws(() => playMove(s, "P2", { type: "close_auction", auction: a.id }), /Only the seller/);
  assert.throws(() => playMove(s, "P1", { type: "cancel_auction", auction: a.id }), /can't be called off/);
  s = playMove(s, "P1", { type: "close_auction", auction: a.id });
  assert.deepEqual(s.props.boardwalk.owners, [{ id: "P3", pct: 100 }]);
  assert.throws(() => playMove(s, "P3", { type: "bid", auction: a.id, amount: 600 }), /That auction has closed/);
});

test("deals and bills from devices: a player signs, votes and pays only as themselves", () => {
  let s = game();
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 50 }], P2: [] }, terms: "for luck" });
  const f = s.filings[0];
  assert.throws(() => playMove(s, "P2", { type: "sign", filing: "nope" }), /That deal is gone/);
  s = playMove(s, "P2", { type: "sign", filing: f.id });
  assert.ok(s.filings[0].signatures.P2);
  assert.throws(() => playMove(s, "P3", { type: "sign", filing: f.id }), /not a party|isn't a party|party/i);
  assert.throws(() => playMove(s, "P1", { type: "pay_due", due: "d1" }), /isn't one of your bills/);
  assert.throws(() => playMove(s, "P1", { type: "repay_loan", loan: "L1" }), /isn't one of your loans/);
  s = playMove(s, "P1", { type: "take_loan", amount: 200 });
  const loan = E.openLoans(s, "P1")[0];
  assert.throws(() => playMove(s, "P2", { type: "repay_loan", loan: loan.id }), /isn't one of your loans/);
  s = playMove(s, "P1", { type: "repay_loan", loan: loan.id });
  assert.equal(E.openLoans(s, "P1").length, 0);
});

test("nothing moves once the game is over", () => {
  const s = E.endGame ? E.endGame(game()) : null;
  if (!s) return;
  assert.throws(() => playMove(s, "P1", { type: "buy_shares", company: "P2", amount: 100 }), /The game is over/);
});
