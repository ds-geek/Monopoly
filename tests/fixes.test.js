// Rules the 2.5 review found broken: each test fails on 2.4's engine and passes now.
import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import { stateMessage } from "../public/js/live.js";

const seeded = (seed = 7) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const game = (options = {}) => E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off", ...options });
const cash = (s, id) => E.getPlayer(s, id).cash;
const give = (s, id, ...props) => props.reduce((acc, p) => E.buyProperty(acc, id, p, 1), s);
const edit = (s, fn) => { const j = JSON.parse(E.exportGame(s)); fn(j); return E.importGame(JSON.stringify(j)); };
const endRound = (s, rng = seeded()) => { const round = s.round; while (s.round === round) s = E.endTurn(s, rng); return s; };
const money = s => s.players.reduce((sum, p) => sum + p.cash, 0) + s.pot + s.bank.cash - s.bank.emergency;

test("a skip with any reason survives a save and reload, and a 2.4 save holding one loads", () => {
  let s = E.rollDice(game(), 1, 2); // Sam on Baltic, unowned
  s = E.waiveLanding(s, `owner didn't ask "really" & <fine>`);
  assert.equal(s.turn.landing.outcome, "waived");
  assert.match(s.turn.landing.reason, /owner didn't ask/);
  assert.equal(E.importGame(E.exportGame(s)).turn.landing.reason, s.turn.landing.reason);
  const old = JSON.parse(E.exportGame(s));
  old.turn.landing.outcome = "owner didn't ask"; delete old.turn.landing.reason;
  const back = E.importGame(JSON.stringify(old));
  assert.deepEqual([back.turn.landing.outcome, back.turn.landing.reason], ["waived", "owner didn't ask"]);
});

test("rent recorded by hand settles the landing, so it can't be charged twice", () => {
  let s = E.rollDice(give(game(), "P2", "baltic"), 1, 2);
  assert.equal(s.turn.landing.kind, "rent");
  const before = cash(s, "P1");
  s = E.payRent(s, "P1", "baltic", 3);
  assert.equal(s.turn.landing.done, true);
  assert.throws(() => E.payLandingRent(s), /No rent is waiting/);
  assert.equal(before - cash(s, "P1"), 4);
});

test("a rent-free pass is kept when there is no rent to pay", () => {
  let s = give(game(), "P2", "baltic");
  s = edit(s, j => {
    j.passes.push({ id: "pass-1", holderId: "P1", grantorId: "P2", untilRound: 9, filingId: "F9", used: false, usedRound: null });
    j.events.push({ id: "ev-1", kind: "rent_freeze", group: "Brown", round: 1, until: 3, text: "Rent holiday" });
  });
  s = E.payLandingRent(E.rollDice(s, 1, 2), { passId: "pass-1" });
  assert.equal(s.passes[0].used, false, "nothing was owed, so the pass stays");
  assert.equal(s.turn.landing.outcome, "paid");
});

test("Free Parking pays out only as the jackpot, to the player who landed there", () => {
  let s = E.transfer(game(), "P2", E.POT, 100);
  assert.throws(() => E.transfer(s, E.POT, "P1", 100), /only as the jackpot/);
  assert.throws(() => E.collectPot(s, "P1"), /isn't on it/);
  s = E.moveTo(s, "P1", 20, { collectGo: false }); // Sam lands on Free Parking
  assert.equal(s.turn.landing.kind, "parking");
  assert.throws(() => E.collectPot(E.moveTo(s, "P2", 20, { collectGo: false }), "P2"), /just landed on Free Parking/);
  s = E.collectPot(s, "P1");
  assert.equal(s.pot, 0);
  assert.equal(s.turn.landing.done, true);
});

test("a move with no square is refused, never read as GO", () => {
  const s = game();
  for (const bad of [undefined, null, "", "boardwalk", 40, -1, 2.5]) assert.throws(() => E.moveTo(s, "P1", bad), /Choose a square/, String(bad));
  assert.equal(E.getPlayer(E.moveTo(s, "P1", "39"), "P1").position, 39);
  const c = E.rollDice(game(), 3, 4); // Chance
  assert.equal(c.turn.landing.kind, "card");
  assert.throws(() => E.applyCard(c, { type: "move_to" }), /Choose a square/);
});

test("a bidder who goes bankrupt takes their bids with them", () => {
  let s = E.openAuction(game(), { sellerId: E.BANK, propertyId: "boardwalk", mode: "public" });
  const id = s.auctions[0].id;
  s = E.placeBid(s, id, "P2", 1400);
  s = E.declareBankruptcy(s, "P2");
  s = E.placeBid(s, id, "P3", 300);
  assert.equal(E.highBid(s.auctions.find(a => a.id === id)).playerId, "P3");
});

test("an antitrust forced sale never takes a street out of a group with buildings", () => {
  let s = give(game(), "P1", "mediterranean", "baltic", "reading-railroad");
  s = E.changeBuildings(s, "baltic", 1);
  assert.deepEqual(E.divestOptions(s, { companyId: "P1", eligible: ["mediterranean", "baltic", "reading-railroad"] }), ["reading-railroad"]);
});

test("going bankrupt to the bank passes a co-owned deed's share to the other owners", () => {
  let s = edit(game(), j => {
    for (const id of ["mediterranean", "baltic"]) j.props[id].owners = [{ id: "P1", pct: 50 }, { id: "P2", pct: 50 }];
    j.props.baltic.buildings = 1; j.supply.houses = 31;
    j.props["reading-railroad"].owners = [{ id: "P1", pct: 33.33 }, { id: "P2", pct: 33.33 }, { id: "P3", pct: 33.34 }];
  });
  const total = money(s);
  s = E.declareBankruptcy(s, "P2");
  assert.deepEqual(s.props.baltic.owners, [{ id: "P1", pct: 100 }]);
  assert.equal(s.props.baltic.buildings, 1, "the co-owner's house stays");
  s = E.changeBuildings(s, "baltic", -1); // and can be sold
  assert.equal(s.props["reading-railroad"].owners.reduce((sum, o) => sum + o.pct, 0), 100);
  assert.equal(money(s), total);
});

test("a merger carries rent-free passes over to the acquirer", () => {
  let s = give(game(), "P2", "boardwalk");
  s = edit(s, j => { j.passes.push({ id: "pass-1", holderId: "P3", grantorId: "P2", untilRound: 9, filingId: "F9", used: false, usedRound: null }); });
  s = E.fileMerger(s, { acquirerId: "P1", targetId: "P2" });
  s = E.signFiling(s, s.filings[0].id, "P2");
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "settled");
  assert.equal(E.usablePasses(s, "P3", "boardwalk").length, 1);
});

test("mortgaged railroads and utilities still count towards the number owned", () => {
  let s = give(game(), "P2", "reading-railroad", "pennsylvania-railroad", "electric-company", "water-works");
  s = E.setMortgage(E.setMortgage(s, "reading-railroad", true), "electric-company", true);
  assert.equal(E.rentFor(s, "pennsylvania-railroad").total, 50);
  assert.equal(E.rentFor(s, "water-works", 7).total, 70);
});

test("a mortgaged deed changing hands at an auction or in a bankruptcy costs the 10% mortgage interest", () => {
  let s = E.setMortgage(give(game(), "P2", "boardwalk"), "boardwalk", true);
  let a = E.openAuction(s, { sellerId: "P2", propertyId: "boardwalk", mode: "public" });
  const id = a.auctions[0].id;
  a = E.placeBid(a, id, "P3", 10);
  const before = cash(a, "P3");
  a = E.closeAuction(a, id);
  assert.equal(before - cash(a, "P3"), 30, "the bid and $20 interest");
  assert.match(a.ledger.at(-1).text, /\$20 mortgage interest/);
  const total = cash(s, "P3") + cash(s, "P2");
  const b = E.declareBankruptcy(s, "P2", "P3");
  assert.equal(cash(b, "P3"), total - 20);
});

test("a save missing what the engine reads later is repaired or refused on load, not mid-game", () => {
  const good = game();
  const j = JSON.parse(E.exportGame(good));
  delete j.stocks.P1.history; j.bank.rateHistory = null; delete j.settings.taxInterval;
  const back = E.importGame(JSON.stringify(j));
  assert.deepEqual(back.stocks.P1.history, [back.stocks.P1.price]);
  assert.equal(back.settings.taxInterval, 5);
  endRound(back); // and plays on
  for (const breakIt of [x => { x.settings.goSalary = 1e9; }, x => { x.turn.dice = [7, 1]; }, x => { x.settings.dividendRate = 3; }, x => { x.seed = -4; }]) {
    const bad = JSON.parse(E.exportGame(good));
    breakIt(bad);
    assert.throws(() => E.importGame(JSON.stringify(bad)), /Invalid/);
  }
});

test("no rerolls: undo and do it again draws the same, and devices never see the draws (R-06)", () => {
  const s = E.createGame(["Sam", "Alex"], { regulator: "classic" });
  assert.deepEqual(E.rollTableDice(s).turn.dice, E.rollTableDice(s).turn.dice);
  assert.notEqual(E.rollTableDice(s).seed, s.seed, "a roll moves the table's draws on");
  const trade = g => E.fileTrade(g, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 10 }], P2: [] } }).filings[0].regulator;
  assert.deepEqual(trade(s), trade(s));
  assert.deepEqual(E.endTurn(E.endTurn(s)).stocks, E.endTurn(E.endTurn(s)).stocks, "the market close too");
  const live = JSON.parse(stateMessage(s, {})).game;
  assert.equal(live.seed, undefined);
  assert.equal(live.secret, undefined);
  assert.ok(E.importGame(JSON.stringify(live)), "a device still reads the game");
});

test("an owner can't build on a group while a rival's rent there is waiting", () => {
  let s = E.rollDice(give(game(), "P2", "mediterranean", "baltic"), 1, 2); // Sam on Baltic
  assert.throws(() => E.changeBuildings(s, "mediterranean", 1), /owes rent on Baltic/);
  s = E.payLandingRent(s);
  assert.equal(E.changeBuildings(s, "mediterranean", 1).props.mediterranean.buildings, 1);
});

import * as R from "../public/js/remote.js";
import { tokenLabels } from "../public/js/boardview.js";
import { findSquare } from "../public/js/board.js";
import { parseLocal } from "../public/js/clerk.js";

test("a device can't end its turn without rolling, or read out a card with nothing on it", () => {
  const s = game();
  assert.throws(() => R.authorize(s, "P1", { type: "end_turn", force: true }), /haven't rolled/);
  const c = E.rollDice(game(), 3, 4); // Chance
  assert.throws(() => R.authorize(c, "P1", { type: "card", kind: "pay" }), /amount on the card/);
  assert.throws(() => R.authorize(c, "P1", { type: "card", kind: "repairs" }), /each house and hotel/);
  assert.throws(() => R.authorize(c, "P1", R.normalizeMove({ type: "card", kind: "move_to" })), /square the card sends you/);
  R.authorize(c, "P1", { type: "card", kind: "pay", amount: 15 });
});

test("what a device could pick for itself waits for the host: typed dice, an odd card square, cards at an app-deck table", () => {
  const s = game();
  const roll = { type: "roll", d1: 6, d2: 6 };
  assert.match(R.needsHost(s, "P1", roll, { roll: true }), /dice typed in/);
  assert.equal(R.needsHost(s, "P1", roll, { roll: false }), null, "a table that plays with real dice");
  assert.match(R.needsHost(s, "P1", { type: "card", kind: "move_to", square: 37 }, {}), /Park Place/);
  assert.equal(R.needsHost(s, "P1", { type: "card", kind: "move_to", square: 24 }, {}), null, "Illinois is on a card");
  assert.match(R.needsHost(s, "P1", { type: "card_read" }, { cards: "app" }), /app's decks/);
  assert.equal(R.needsHost(s, "P1", { type: "card_read" }, { cards: "physical" }), null);
});

test("token labels never repeat, and square names mean what players mean", () => {
  const s = E.createGame(["Sam", "Sara", "Smo", "Bob", "Bobby"], { regulator: "off" });
  const labels = Object.values(tokenLabels(s));
  assert.equal(new Set(labels).size, labels.length, labels.join(" "));
  assert.equal(findSquare("pennsylvania").id, "pennsylvania-avenue");
  assert.equal(findSquare("pennsylvania railroad").id, "pennsylvania-railroad");
  assert.equal(findSquare("chance", { from: 10 }).index, 22, "the next Chance ahead");
  assert.equal(findSquare("chance", { from: 36 }).index, 7, "round past GO");
  const moved = E.moveTo(game(), "P1", 10, { collectGo: false });
  assert.deepEqual(parseLocal("sam moved to chance", moved), [{ type: "move_to", player: "P1", square: 22 }]);
});
