import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../public/js/engine.js";
import { SQUARES, JAIL_INDEX } from "../public/js/board.js";

const seeded = (seed = 7) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const fixed = value => () => value; // regulator draws: 0.05 approves in every mode, 0.3 is conditional in Classic
const game = (options = {}) => E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off", ...options });
const totalMoney = s => s.players.reduce((sum, p) => sum + p.cash, 0) + s.pot + s.bank.cash - s.bank.emergency;
const cash = (s, id) => E.getPlayer(s, id).cash;
const endRound = (s, rng = seeded()) => { const round = s.round; while (s.round === round) s = E.endTurn(s, rng); return s; };
const give = (s, id, ...props) => props.reduce((acc, p) => E.buyProperty(acc, id, p, 1), s);

test("createGame validates the table", () => {
  assert.throws(() => E.createGame(["A"]), /2 to 8/);
  assert.throws(() => E.createGame(["A", "B", "C", "D", "E", "F", "G", "H", "I"]), /2 to 8/);
  assert.throws(() => E.createGame(["A", "a", "B"]), /different/);
  const s = game({ startingCash: 2000 });
  assert.equal(s.players.length, 4);
  assert.equal(s.players[0].cash, 2000);
  assert.equal(s.turn.playerId, "P1");
  assert.equal(s.stocks.P1.price, 20);
  assert.ok(E.validate(s));
});

test("actions are pure: the input state is never mutated", () => {
  const s = game();
  const before = JSON.stringify(s);
  E.transfer(s, "P1", "P2", 100);
  E.rollDice(s, 3, 4);
  assert.equal(JSON.stringify(s), before);
});

test("rolling moves the token, pays GO salary, and opens the landing", () => {
  let s = game();
  s = E.rollDice(s, 1, 2);
  assert.equal(E.getPlayer(s, "P1").position, 3);
  assert.deepEqual({ kind: s.turn.landing.kind, propertyId: s.turn.landing.propertyId, done: s.turn.landing.done }, { kind: "buy", propertyId: "baltic", done: false });
  assert.throws(() => E.rollDice(s, 1, 1), /already rolled/);
  s = E.moveTo(s, "P1", 38);
  s = E.endTurn(s);
  s = E.moveTo(s, "P2", 39);
  s = E.endTurn(E.endTurn(E.endTurn(s)));
  s = E.rollDice(s, 2, 3); // P1 from 38 → 3, passing GO
  assert.equal(cash(s, "P1"), 1700);
});

test("three doubles send the player to Jail; three failed jail rolls cost bail", () => {
  let s = game();
  s = E.rollDice(s, 1, 1); // Community Chest
  assert.throws(() => E.rollDice(s, 2, 2), error => error.code === "LANDING_OPEN" && /Settle Community Chest first/.test(error.message), "a doubles re-roll cannot skip the open square");
  s = E.waiveLanding(s, "card read");
  s = E.rollDice(s, 2, 2); // Oriental Avenue, unowned
  s = E.waiveLanding(s, "passed");
  s = E.rollDice(s, 3, 3);
  const p = E.getPlayer(s, "P1");
  assert.equal(p.inJail, true);
  assert.equal(p.position, JAIL_INDEX);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    s = endRound(s);
    s = E.rollDice(s, 1, 2);
  }
  assert.equal(E.getPlayer(s, "P1").inJail, false);
  assert.equal(s.pot, 25, "half the $50 bail goes into Free Parking, half to the bank");
});

test("rent: colour set doubles, houses follow the deed, own share is excluded", () => {
  let s = give(game(), "P1", "mediterranean");
  assert.equal(E.rentQuote(s, "P2", "mediterranean").total, 2);
  s = give(s, "P1", "baltic");
  assert.equal(E.rentQuote(s, "P2", "mediterranean").total, 4);
  s = E.changeBuildings(s, "mediterranean", 1);
  assert.throws(() => E.changeBuildings(s, "mediterranean", 1), /evenly/);
  s = E.changeBuildings(s, "baltic", 1);
  s = E.changeBuildings(s, "mediterranean", 1);
  assert.equal(E.rentQuote(s, "P2", "mediterranean").total, 30);
  assert.equal(E.rentQuote(s, "P1", "mediterranean").total, 0);
  assert.throws(() => E.rentFor(give(s, "P2", "electric-company"), "electric-company", 0), /dice/);
  const [p1, p2] = [cash(s, "P1"), cash(s, "P2")];
  s = E.payRent(s, "P2", "mediterranean");
  assert.equal(cash(s, "P2"), p2 - 30);
  assert.equal(cash(s, "P1"), p1 + 30, "80% revenue plus the 20% dividend on Sam's own shares");
});

test("money is conserved across a long random game", () => {
  const rng = seeded(11);
  let s = game({ regulator: "relaxed" });
  const start = totalMoney(s);
  for (let turn = 0; turn < 160 && !s.ended; turn += 1) {
    const p = E.currentPlayer(s);
    while (s.turn.canRoll) {
      const [a, b] = E.rollTwoDice(rng);
      s = E.rollDice(s, a, b);
      const l = s.turn.landing;
      if (!l || l.done) continue;
      try {
        if (l.kind === "buy") s = E.buyProperty(s, p.id, l.propertyId);
        else if (l.kind === "rent") s = E.payLandingRent(s);
        else if (l.kind === "tax") s = E.payLandingTax(s);
        else if (l.kind === "parking") s = E.collectPot(s, p.id);
        else if (l.kind === "card") s = E.applyCard(s, { type: rng() < 0.5 ? "collect" : "pay_each", amount: 20 });
      } catch (error) {
        if (error.code !== "INSUFFICIENT") throw error;
        s = E.waiveLanding(s, "could not pay");
      }
    }
    for (const due of E.openDues(s, p.id)) { try { s = E.payDue(s, due.id); } catch { /* short of cash */ } }
    s = E.endTurn(s, rng);
  }
  assert.equal(totalMoney(s), start);
  assert.ok(s.round > 30);
  for (const stock of Object.values(s.stocks)) {
    assert.ok(stock.price >= 1 && stock.price <= 200);
    assert.equal(Math.round(stock.price * 100) / 100, stock.price);
  }
});

test("a trade settles after the lag, atomically, and stalls when an asset is gone", () => {
  let s = give(game(), "P1", "boardwalk");
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "property", propertyId: "boardwalk" }], P2: [{ type: "cash", amount: 300 }] } });
  let f = s.filings[0];
  assert.equal(f.status, "awaiting_signatures");
  assert.equal(cash(s, "P1"), 1500 - 1 - 25);
  assert.ok(f.signatures.P1, "the proposer signs by filing");
  s = E.signFiling(s, f.id, "P2");
  f = s.filings[0];
  assert.equal(f.status, "scheduled");
  assert.equal(f.settleRound, 3);
  s = endRound(s);
  assert.equal(s.filings[0].status, "scheduled");
  s = E.transfer(s, "P2", "P3", 1400); // P2 can no longer pay
  s = endRound(s);
  assert.equal(s.filings[0].status, "stalled");
  assert.deepEqual(s.props.boardwalk.owners, [{ id: "P1", pct: 100 }]);
  s = E.transfer(s, "P3", "P2", 1400);
  s = E.endTurn(s);
  assert.equal(s.filings[0].status, "settled");
  assert.deepEqual(s.props.boardwalk.owners, [{ id: "P2", pct: 100 }]);
});

test("a conditional approval waits for its condition, which clears signatures", () => {
  let s = game({ regulator: "classic" });
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 10 }], P2: [] }, terms: "Sam may park on Alex's lawn." }, fixed(0.3));
  const id = s.filings[0].id;
  assert.equal(s.filings[0].status, "awaiting_condition");
  assert.throws(() => E.signFiling(s, id, "P2"), /not open/);
  s = E.setCondition(s, id, { text: "Waits two rounds.", mechanic: "extra_round" });
  assert.deepEqual(s.filings[0].signatures, {});
  assert.equal(E.conditionEffect(s, s.filings[0]), "Settlement waits two extra rounds.");
  s = E.signFiling(E.signFiling(s, id, "P1"), id, "P2");
  assert.equal(s.filings[0].settleRound, s.round + 4, "two rounds on top of the usual two");
  s = E.fileTrade(s, { proposerId: "P3", counterpartyId: "P4", gives: { P3: [{ type: "cash", amount: 10 }], P4: [] } }, fixed(0.9));
  assert.equal(s.filings[0].status, "rejected");
});

test("issuing shares needs a shareholder vote, counted by signature", () => {
  let s = game();
  s = E.fileTrade(s, { proposerId: "P2", counterpartyId: "P1", gives: { P2: [{ type: "shares", companyId: "P2", shares: 20, issue: true }], P1: [{ type: "cash", amount: 200 }] } });
  const id = s.filings[0].id;
  assert.equal(E.voteTally(s.filings[0].votes.P2).yes, 100, "the issuer's own shares vote yes when it signs");
  s = E.signFiling(s, id, "P1");
  assert.equal(s.filings[0].status, "scheduled");
  s = endRound(endRound(s));
  assert.equal(s.stocks.P2.outstanding, 120);
  assert.equal(s.stocks.P2.holdings.P1, 20);
});

test("a policy fails automatically once the vote cannot pass", () => {
  let s = game();
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "shares", companyId: "P1", shares: 60 }], P2: [] } });
  s = E.signFiling(s, s.filings[0].id, "P2");
  s = endRound(endRound(s));
  assert.equal(s.stocks.P1.holdings.P2, 60);
  s = E.filePolicy(s, { companyId: "P1", title: "Free rent for Sam's friends", terms: "No rent for shareholders." });
  const id = s.filings[0].id;
  assert.equal(s.filings[0].status, "awaiting_signatures");
  s = E.castVote(s, id, "P1", "P2", "no");
  assert.equal(s.filings[0].status, "rejected");
});

test("a merger folds the target into the acquirer", () => {
  let s = give(game(), "P2", "park-place");
  s = E.fileMerger(s, { acquirerId: "P1", targetId: "P2" });
  const id = s.filings[0].id;
  s = E.signFiling(s, id, "P2");
  assert.equal(s.filings[0].status, "scheduled");
  s = endRound(endRound(s));
  assert.equal(s.filings.find(f => f.id === id).status, "settled");
  assert.equal(E.getPlayer(s, "P2").out, "merged");
  assert.deepEqual(s.props["park-place"].owners, [{ id: "P1", pct: 100 }]);
  assert.equal(s.stocks.P2.status, "delisted");
  assert.ok(s.stocks.P1.holdings.P2 > 0, "the target's owner keeps converted shares");
  assert.notEqual(s.turn.playerId, "P2");
  assert.ok(E.standingsOf(s).some(r => r.id === "P2" && r.out === "merged"));
});

test("Tax Day bills are issued after every fifth round", () => {
  let s = give(game(), "P1", "boardwalk", "park-place");
  for (let i = 0; i < 4; i += 1) s = endRound(s);
  assert.equal(s.round, 5);
  assert.equal(s.dues.filter(d => d.kind === "tax").length, 0);
  s = endRound(s);
  const bill = s.dues.find(d => d.kind === "tax" && d.playerId === "P1");
  assert.ok(bill, "round 5 completed → Tax Day");
  assert.equal(bill.amount, E.taxBill(s, "P1").total);
  s = E.payDue(s, bill.id);
  assert.equal(s.dues.find(d => d.id === bill.id).status, "paid");
});

test("bankruptcy hands assets to the creditor and the last company wins", () => {
  let s = give(game(), "P2", "boardwalk");
  s = E.declareBankruptcy(s, "P2", "P1");
  assert.deepEqual(s.props.boardwalk.owners, [{ id: "P1", pct: 100 }]);
  assert.equal(E.getPlayer(s, "P2").out, "bankrupt");
  s = E.declareBankruptcy(s, "P3");
  s = E.declareBankruptcy(s, "P4");
  assert.equal(s.ended.winnerId, "P1");
  assert.equal(s.ended.standings.length, 4);
  assert.throws(() => E.endTurn(s), /over/);
});

test("undo restores the state but keeps an append-only ledger", () => {
  let s = game();
  const snap = E.snapshot(s);
  s = E.endTurn(E.transfer(s, "P1", "P2", 100));
  s = E.restore(s, snap, "two steps");
  assert.equal(cash(s, "P1"), 1500);
  assert.equal(s.turn.playerId, "P1");
  assert.match(s.ledger.at(-1).text, /Undid: two steps/);
  assert.equal(new Set(s.ledger.map(e => e.seq)).size, s.ledger.length);
});

test("export and import round-trip; junk is rejected", () => {
  const s = E.transfer(game(), "P1", "P2", 75);
  const back = E.importGame(E.exportGame(s));
  assert.deepEqual(back, s);
  assert.throws(() => E.importGame("not json"), /not valid JSON/);
  assert.throws(() => E.importGame("{}"), /not a Boardroom Chaos/);
});

test("card helper handles repairs, movement and jail", () => {
  let s = give(game(), "P1", "mediterranean", "baltic");
  s = E.changeBuildings(E.changeBuildings(s, "mediterranean", 1), "baltic", 1);
  s = E.moveTo(s, "P1", 7);
  const before = cash(s, "P1");
  s = E.applyCard(s, { type: "repairs", perHouse: 25, perHotel: 100 });
  assert.equal(cash(s, "P1"), before - 50);
  s = E.moveTo(s, "P1", 7);
  s = E.applyCard(s, { type: "move_to", square: 0 });
  assert.equal(E.getPlayer(s, "P1").position, 0);
  s = E.moveTo(s, "P1", 22);
  s = E.applyCard(s, { type: "back_three" });
  assert.equal(SQUARES[E.getPlayer(s, "P1").position].id, "new-york");
});

/* ------------------------------------------------------------------ 2.1: table size ------------------------------------------------------------------ */

test("two to eight players: colours, tickers and turn order work at both ends", () => {
  let two = E.createGame(["Ann", "Ben"], { regulator: "off" });
  two = E.endTurn(two);
  assert.equal(two.turn.playerId, "P2");
  two = E.endTurn(two);
  assert.deepEqual([two.round, two.turn.playerId], [2, "P1"]);
  const eight = E.createGame(["Ann", "Ben", "Cat", "Dan", "Eve", "Fay", "Gus", "Hal"]);
  assert.equal(new Set(eight.players.map(p => p.color)).size, 8);
  assert.equal(new Set(eight.players.map(p => p.ticker)).size, 8);
  assert.throws(() => E.addPlayer(eight, "Ivy"), /at most 8 seats/);
  assert.ok(E.validate(E.importGame(E.exportGame(eight))));
});

test("a late arrival joins at the end of the turn order with bank money and a new listing", () => {
  let s = E.endTurn(game()); // Alex is up
  const before = totalMoney(s);
  s = E.addPlayer(s, "  Dana  ");
  const dana = E.getPlayer(s, "P5");
  assert.deepEqual([dana.name, dana.cash, dana.position, dana.out], ["Dana", 1500, 0, null]);
  assert.equal(dana.color, E.PLAYER_COLORS[4]);
  assert.deepEqual([s.stocks.P5.status, s.stocks.P5.holdings.P5, s.stocks.P5.price], ["listed", 100, 15]);
  assert.equal(totalMoney(s), before, "the bank pays the newcomer");
  assert.equal(s.turn.playerId, "P2", "joining does not disturb the turn");
  assert.throws(() => E.addPlayer(s, "dana"), /different/);
  assert.throws(() => E.addPlayer(s, "   "), /name/);
  s = E.endTurn(E.endTurn(s));
  assert.equal(s.turn.playerId, "P4");
  s = E.endTurn(s);
  assert.deepEqual([s.round, s.turn.playerId], [1, "P5"], "the newcomer plays this round");
  s = E.endTurn(s);
  assert.deepEqual([s.round, s.turn.playerId], [2, "P1"]);
  assert.ok(E.validate(E.importGame(E.exportGame(s))));
});

/* ------------------------------------------------------------------ 2.1: review fixes ------------------------------------------------------------------ */

test("filings add up repeated assets, so the same deed, shares or card cannot be promised twice", () => {
  let s = give(game(), "P1", "boardwalk");
  s = E.applyCard(s, { type: "jail_card" });
  const file = gives => E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: gives, P2: [] } });
  assert.throws(() => file([{ type: "property", propertyId: "boardwalk", pct: 60 }, { type: "property", propertyId: "boardwalk", pct: 60 }]), /does not own 120%/);
  assert.throws(() => file([{ type: "shares", companyId: "P1", shares: 60 }, { type: "shares", companyId: "P1", shares: 60 }]), /fewer than 120/);
  assert.throws(() => file([{ type: "jail_card" }, { type: "jail_card" }]), /has 1 Get Out of Jail Free card/);
  assert.throws(() => file([{ type: "property", propertyId: "toString" }]), /Unknown property/);
  assert.equal(file([{ type: "property", propertyId: "boardwalk", pct: 50 }, { type: "jail_card" }]).filings.length, 1);
});

test("an asset lock from a 2.2 save still keeps the traded deed out of other filings until settlement", () => {
  let s = give(game(), "P2", "boardwalk");
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 100 }], P2: [{ type: "property", propertyId: "boardwalk" }] } }, fixed(0.05));
  const id = s.filings[0].id;
  s = JSON.parse(JSON.stringify(s));
  s.filings[0].regulator = { outcome: "conditional", draw: 30, condition: { text: "Boardwalk is frozen until this closes.", mechanic: "asset_lock", source: "house" } };
  s = E.importGame(JSON.stringify(s));
  assert.equal(E.conditionEffect(s, s.filings[0]), "The assets in this filing can't be used in another filing until it settles.");
  const rival = st => E.fileTrade(st, { proposerId: "P2", counterpartyId: "P3", gives: { P2: [{ type: "property", propertyId: "boardwalk" }], P3: [] } }, fixed(0.05));
  assert.throws(() => rival(s), /locked by/);
  s = E.withdrawFiling(s, id);
  assert.equal(rival(s).filings[0].status, "awaiting_signatures", "withdrawing releases the lock");
});

test("conditions match the filing, and every one of them costs something", () => {
  let s = game({ regulator: "classic" });
  s = E.filePolicy(s, { companyId: "P1", title: "Loyalty", terms: "Shareholders pay half rent." }, fixed(0.3));
  const id = s.filings[0].id;
  assert.deepEqual(E.conditionMechanics(s.filings[0], s), ["levy", "extra_round", "supermajority", "sunset"]);
  assert.ok(E.conditionMechanics(s.filings[0], s).includes(s.filings[0].regulator.mechanic), "the regulator drew the condition at review");
  s = E.setCondition(s, id, { text: "Free landing for the counterparty.", mechanic: "rent_relief" });
  assert.equal(s.filings[0].regulator.condition.mechanic, s.filings[0].regulator.mechanic, "an impossible mechanic gives way to the regulator's draw");
  assert.equal(s.filings[0].regulator.condition.source, "house");
  assert.match(s.filings[0].regulator.condition.text, /^Approved on one condition: /);
  assert.ok(!E.CONDITION_MECHANICS.includes("disclosure"), "reading the terms aloud costs nothing, so it is gone");
  // A cash-only trade with a counterparty who owns nothing: no free landing, no building freeze.
  let t = game({ regulator: "classic" });
  t = E.fileTrade(t, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 10 }], P2: [] } }, fixed(0.3));
  assert.deepEqual(E.conditionMechanics(t.filings[0], t), ["levy", "extra_round"]);
  for (let i = 1; i <= 30; i += 1) {
    const u = E.fileTrade(give(game({ regulator: "classic" }), "P2", "boardwalk"), { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 500 }], P2: [{ type: "property", propertyId: "boardwalk" }] } }, seeded(i));
    const f = u.filings[0];
    if (f.status === "awaiting_condition") assert.ok(["levy", "extra_round", "rent_relief", "no_build"].includes(f.regulator.mechanic));
  }
});

test("a levy scales with the deal, is paid at settlement, and stalls the deal if a side can't pay", () => {
  let s = give(game({ regulator: "classic" }), "P2", "boardwalk");
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 500 }], P2: [{ type: "property", propertyId: "boardwalk" }] } }, fixed(0.3));
  const id = s.filings[0].id;
  s = E.setCondition(s, id, { text: "Pay up.", mechanic: "levy" });
  assert.equal(s.filings[0].regulator.condition.value, 45, "5% of $900 changing hands, each side");
  assert.equal(E.conditionEffect(s, s.filings[0]), "Each side pays a $45 levy to the bank and the Free Parking pot, half each, when it settles.");
  s = E.signFiling(E.signFiling(s, id, "P1"), id, "P2");
  const pot = s.pot, p1 = cash(s, "P1"), p2 = cash(s, "P2");
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "settled");
  assert.equal(s.pot - pot, 44, "half of each $45 levy (rounded down) went into the pot");
  assert.equal(cash(s, "P1") <= p1 - 500 - 45 + 200 * 2, true);
  assert.ok(cash(s, "P2") >= p2 + 500 - 45 - 1, "the seller got the price, less its levy");
  // A side that can't pay stalls the deal instead of settling it for free.
  let t = give(game({ regulator: "classic" }), "P2", "boardwalk");
  t = E.fileTrade(t, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 500 }], P2: [{ type: "property", propertyId: "boardwalk" }] } }, fixed(0.3));
  t = E.setCondition(t, t.filings[0].id, { text: "Pay up.", mechanic: "levy" });
  t = E.signFiling(E.signFiling(t, t.filings[0].id, "P1"), t.filings[0].id, "P2");
  t = E.transfer(t, "P1", "P3", cash(t, "P1") - 520);
  t = endRound(endRound(t, fixed(0.99)), fixed(0.99));
  assert.equal(t.filings[0].status, "stalled");
  assert.match(t.filings[0].note, /can't pay the \$45 regulator levy/);
});

test("a building freeze blocks the traded group for three rounds after settlement", () => {
  let s = give(game({ regulator: "classic" }), "P2", "park-place", "boardwalk");
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 600 }], P2: [{ type: "property", propertyId: "park-place" }, { type: "property", propertyId: "boardwalk" }] } }, fixed(0.3));
  const id = s.filings[0].id;
  s = E.setCondition(s, id, { text: "No hotels yet.", mechanic: "no_build" });
  assert.equal(E.conditionEffect(s, s.filings[0]), "No houses or hotels in the Dark Blue group for three rounds after it settles.");
  s = E.signFiling(E.signFiling(s, id, "P1"), id, "P2");
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "settled");
  const until = s.filings[0].regulator.condition.until;
  assert.equal(until, s.round + 3);
  assert.throws(() => E.changeBuildings(s, "boardwalk", 1), /No building in the Dark Blue group until round/);
  while (s.round < until) s = endRound(s);
  assert.equal(E.changeBuildings(s, "boardwalk", 1).props.boardwalk.buildings, 1);
});

test("a sunset condition ends a policy after six rounds, and a two-thirds vote is harder to pass", () => {
  let s = game({ regulator: "classic" });
  s = E.filePolicy(s, { companyId: "P1", title: "Dividend", terms: "10% of revenue to shareholders." }, fixed(0.3));
  s = E.setCondition(s, s.filings[0].id, { text: "Six rounds only.", mechanic: "sunset" });
  s = E.signFiling(s, s.filings[0].id, "P1");
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "active");
  assert.equal(E.conditionEffect(s, s.filings[0]), `The policy lapses at the start of round ${s.filings[0].expiresRound}.`);
  while (s.round < s.filings[0].expiresRound) s = endRound(s);
  assert.equal(s.filings[0].status, "lapsed");
  let t = game({ regulator: "classic" });
  t = E.fileTrade(t, { proposerId: "P2", counterpartyId: "P1", gives: { P2: [{ type: "shares", companyId: "P2", shares: 10, issue: true }], P1: [{ type: "cash", amount: 150 }] } }, fixed(0.3));
  t = E.setCondition(t, t.filings[0].id, { text: "Two thirds.", mechanic: "supermajority" });
  assert.equal(E.conditionEffect(t, t.filings[0]), "Every shareholder vote needs at least two-thirds.");
  assert.equal(E.voteTally({ snapshot: { a: 2, b: 1 }, total: 3, ballots: { a: "yes" } }, t.filings[0].threshold).passed, true, "exactly two-thirds passes");
  assert.equal(E.voteTally({ snapshot: { a: 64, b: 36 }, total: 100, ballots: { a: "yes" } }, t.filings[0].threshold).passed, false);
});

test("tickers keep a player's number, so Player 3 lists as PL3", () => {
  assert.deepEqual(E.createGame(["Player 1", "Player 2", "Player 3", "Player 4"]).players.map(p => p.ticker), ["PL1", "PL2", "PL3", "PL4"]);
  assert.deepEqual(E.createGame(["Sam", "Samir", "Alex", "Alexa"]).players.map(p => p.ticker), ["SAM", "SIR", "ALE", "AXA"]);
  assert.equal(new Set(E.createGame(["Ann", "Anne", "Annie", "Annabel", "Anna", "Annika"]).players.map(p => p.ticker)).size, 6);
});

test("the jackpot tax runs from 10% to 110%, and its brackets contradict each other", () => {
  const net = n => E.jackpotTax(n).net;
  assert.deepEqual([100, 200, 400, 500, 800, 1200, 1500].map(net), [90, 180, 320, 310, 550, 710, 680]);
  assert.ok(net(500) < net(400), "a bigger pot can pay out less");
  assert.ok(net(800) > net(500), "the grandfathered bracket is a sweet spot");
  assert.deepEqual(E.jackpotTax(450).lines.map(l => l.rate), [0.1, 0.3, 1.1]);
  assert.equal(E.jackpotTax(100000).net, 0, "never below nothing");
  let s = game({ jackpotTax: true });
  s = E.transfer(s, "P2", "POT", 500);
  s = E.moveTo(s, "P1", 20, { collectGo: false }); // Sam lands on Free Parking
  const before = cash(s, "P1"), bank = s.bank.cash;
  s = E.collectPot(s, "P1");
  assert.equal(cash(s, "P1") - before, 310);
  assert.equal(s.pot, 0);
  assert.equal(s.bank.cash - bank, 190, "the tax goes to the bank");
  assert.match(s.ledger.at(-1).text, /\$500, less \$190 jackpot tax, so \$310 collected/);
  let off = E.moveTo(E.transfer(game(), "P2", "POT", 500), "P1", 20, { collectGo: false });
  assert.equal(cash(E.collectPot(off, "P1"), "P1") - cash(off, "P1"), 500, "games without the rule pay the whole pot");
});

test("buying shares at the market price: whole shares, the total rounded to the dollar, paid to the company", () => {
  let s = game();
  s = JSON.parse(JSON.stringify(s));
  s.stocks.P2.price = 14.37;
  s = E.importGame(JSON.stringify(s));
  // Ten shares lift the price 5% as they fill: the order pays the average, $14.73, and $147.29 rounds to $147.
  assert.deepEqual(E.shareQuote(s, "P2", 150), { shares: 10, price: 14.37, avg: 14.73, after: 15.09, cost: 147, available: 50, exchange: 0, issued: 10, toExchange: 0, toCompany: 147 });
  const sam = cash(s, "P1"), alex = cash(s, "P2");
  s = E.buyShares(s, "P1", "P2", 150);
  assert.equal(E.holding(s, "P2", "P1"), 10);
  assert.equal(s.stocks.P2.outstanding, 110);
  assert.equal(cash(s, "P1"), sam - 147);
  assert.equal(cash(s, "P2"), alex + 147);
  assert.equal(s.stocks.P2.price, 15.09, "buying lifts the price");
  assert.equal(s.stocks.P2.change, 0.6, "measured from the last close, $15");
  assert.throws(() => E.buyShares(s, "P2", "P2", 100), /can buy back only shares the exchange holds/);
  assert.throws(() => E.buyShares(s, "P1", "P2", 10), /doesn't buy one/);
  s = E.buyShares(s, "P3", "P2", 10000);
  assert.equal(s.stocks.P2.outstanding, 150, "only the authorized shares are for sale");
  assert.throws(() => E.buyShares(s, "P4", "P2", 100), /has no shares for sale/);
  assert.throws(() => E.buyShares(E.transfer(game(), "P1", "P3", 1450), "P1", "P2", 150), /cannot pay/);
});

test("a rent-relief condition grants one rent-free landing after settlement", () => {
  let s = give(game({ regulator: "classic" }), "P2", "boardwalk");
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: 10 }], P2: [] } }, fixed(0.3));
  const id = s.filings[0].id;
  s = E.setCondition(s, id, { text: "Alex owes Sam one free night on the boardwalk.", mechanic: "rent_relief" });
  s = E.signFiling(E.signFiling(s, id, "P1"), id, "P2");
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "settled");
  assert.equal(s.passes.length, 1);
  assert.deepEqual([s.passes[0].holderId, s.passes[0].grantorId, s.passes[0].untilRound], ["P1", "P2", s.round + 3]);
  assert.equal(s.turn.playerId, "P1");
  s = E.moveTo(s, "P1", 39);
  assert.equal(s.turn.landing.kind, "rent");
  const [pass] = E.usablePasses(s, "P1", "boardwalk");
  assert.ok(pass);
  assert.equal(E.usablePasses(s, "P3", "boardwalk").length, 0, "only the holder can use it");
  const before = cash(s, "P1");
  s = E.payLandingRent(s, { passId: pass.id });
  assert.equal(cash(s, "P1"), before);
  assert.equal(s.turn.landing.outcome, "paid with a rent-free pass");
  assert.equal(E.usablePasses(s, "P1", "boardwalk").length, 0, "a pass works once");
  assert.throws(() => E.payRent(s, "P1", "boardwalk", 0, { passId: pass.id }), /cannot be used/);
});

test("a merger that leaves one company ends the game", () => {
  let s = E.createGame(["Ann", "Ben"], { regulator: "off" });
  s = E.fileMerger(s, { acquirerId: "P1", targetId: "P2" });
  s = E.signFiling(s, s.filings[0].id, "P2");
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "settled");
  assert.equal(s.ended?.reason, "one company owns the board");
  assert.equal(s.ended.winnerId, "P1");
  assert.throws(() => E.endTurn(s), /game is over/);
  assert.equal(E.addNote(s, "Good game.").ledger.at(-1).text, "Note: Good game.", "notes are still allowed");
});

test("a bankruptcy on the last seat starts the next round properly", () => {
  let s = E.endTurn(E.endTurn(E.endTurn(game()))); // Jo is up
  s = E.declareBankruptcy(s, "P4");
  assert.deepEqual([s.round, s.turn.playerId], [2, "P1"]);
  assert.equal(s.lastMoves?.round, 2, "the market moved for the new round");
  assert.equal(s.bank.rateHistory.length, 2);
  assert.match(s.ledger.at(-1).text, /Sam is up — round 2 begins/);
});

test("rolls, jackpots and jail only touch the player whose turn it is", () => {
  let s = E.rollDice(game(), 1, 2); // Sam lands on Baltic
  s = E.goToJail(s, "P3");
  assert.equal(s.turn.landing.done, false, "jailing someone else leaves Sam's square open");
  assert.throws(() => E.goToJail(s, "P3"), /already in Jail/);
  s = E.transfer(s, "P2", E.POT, 50);
  s = E.moveTo(s, "P2", 20, { collectGo: false }); // Alex stands on Free Parking (moved by hand)
  s = E.collectPot(s, "P2");
  assert.equal(s.turn.landing.done, false);
  assert.equal(s.pot, 0);
});

test("antitrust: penalties last a full round, forced sales fall back to a fine, and reviews close when a company leaves", () => {
  const railroads = ["reading-railroad", "pennsylvania-railroad", "bo-railroad", "short-line"];
  // Mid-round review (after Sam's turn): half rent through the next round.
  let s = E.endTurn(give(game(), "P2", ...railroads), fixed(0.5));
  assert.equal(s.reviews[0].outcome, "half_rent");
  assert.equal(s.reviews[0].status, "closed");
  assert.equal(E.getPlayer(s, "P2").halfRentUntil, 2);
  assert.ok(s.ledger.some(e => /collects half rent through round 2/.test(e.text)));
  // Review as a round begins: the current round is a full round.
  let r = E.endTurn(E.endTurn(E.endTurn(game())));
  r = E.endTurn(give(r, "P3", ...railroads), fixed(0.7));
  assert.equal(r.round, 2);
  assert.equal(E.getPlayer(r, "P3").freezeUntil, 2);
  // Forced sale with nothing left to sell: a $150 fine instead of a stuck review.
  let d = E.endTurn(give(game(), "P2", ...railroads), fixed(0.9));
  assert.equal(d.reviews[0].status, "auction_due");
  for (const id of railroads) d = E.setMortgage(d, id, true);
  assert.deepEqual(E.divestOptions(d, d.reviews[0]), []);
  assert.throws(() => E.completeDivestiture(d, d.reviews[0].id, "short-line", "P1", 100), /no longer qualifies/);
  d = E.endTurn(d, fixed(0.9));
  assert.equal(d.reviews[0].status, "fined");
  assert.ok(d.dues.some(due => due.playerId === "P2" && due.amount === 150 && due.status === "due"));
  // The company goes bankrupt before the auction: the review closes.
  let b = E.endTurn(give(game(), "P2", ...railroads), fixed(0.9));
  b = E.declareBankruptcy(b, "P2");
  assert.equal(b.reviews[0].status, "void");
  assert.equal(b.turn.playerId, "P3");
});

test("a company policy in force can be repealed; trade terms and contracts are marked", () => {
  let s = game();
  s = E.filePolicy(s, { companyId: "P1", title: "Loyalty", terms: "Shareholders pay half rent." });
  const id = s.filings[0].id;
  s = endRound(endRound(s));
  assert.equal(s.filings[0].status, "active");
  assert.throws(() => E.setContractStatus(s, id, "breached"), /repealed/);
  s = E.setContractStatus(s, id, "void");
  assert.equal(s.filings[0].status, "void");
  assert.match(s.ledger.at(-1).text, /“Loyalty” repealed/);
  s = E.fileContract(s, { parties: ["P1", "P2"], title: "Truce", terms: "No trades against each other." });
  const contract = s.filings[0].id;
  assert.ok(s.filings[0].signatures.P1, "the filer signs by filing");
  s = E.signFiling(s, contract, "P2");
  assert.equal(s.filings[0].status, "active");
  s = E.setContractStatus(s, contract, "breached");
  assert.equal(s.filings[0].status, "breached");
});

test("after the end only notes and rulings are recorded; undo reopens the game", () => {
  const start = game();
  let s = E.endGame(start);
  assert.throws(() => E.transfer(s, "P1", "P2", 10), /game is over/);
  assert.throws(() => E.addPlayer(s, "Late"), /game is over/);
  s = E.recordRuling(s, { verdict: "Sam wins fair and square", summary: "Highest net worth." });
  assert.equal(s.rulings.length, 1);
  const reopened = E.restore(s, E.snapshot(start), "end game");
  assert.equal(reopened.ended, null);
  assert.equal(E.transfer(reopened, "P1", "P2", 10).players[1].cash, 1510);
});

test("headlines only attach to real companies", () => {
  let s = E.addNews(game(), 1, [{ companyId: "P1", text: "SAM up" }, { companyId: "NOPE'<b>", text: "fake" }, { companyId: "P2", text: "" }]);
  assert.deepEqual(s.news[0].items, [{ companyId: "P1", text: "SAM up" }]);
  assert.deepEqual(E.addNews(s, 1, [{ companyId: "zzz", text: "x" }]).news, s.news, "nothing valid: nothing changes");
  assert.ok(E.importGame(E.exportGame(s)));
});

/* ------------------------------------------------------------------ 2.1: saves ------------------------------------------------------------------ */

test("imported saves are untrusted: markup outside free text and prototype keys are rejected", () => {
  const s = E.transfer(game(), "P1", "P2", 5);
  const tamper = fn => { const raw = JSON.parse(E.exportGame(s)); fn(raw); return JSON.stringify(raw); };
  assert.throws(() => E.importGame(tamper(raw => { raw.players[0].color = 'red;"><img src=x onerror=alert(1)>'; })), /never has/);
  assert.throws(() => E.importGame(tamper(raw => { raw.players[1].color = "red"; })), /colour/);
  assert.throws(() => E.importGame(tamper(raw => { raw.filings.push({ id: '"><svg onload=alert(1)>', kind: "trade", status: "settled", parties: ["P1"] }); })), /never has/);
  assert.throws(() => E.importGame(tamper(raw => { raw.players[0].cash = "1500"; })), /cash/);
  assert.throws(() => E.importGame(tamper(raw => { raw.players[0].id = "P1x"; })), /player id/);
  assert.throws(() => E.importGame(E.exportGame(s).replace('"players":', '"__proto__":{"polluted":1},"players":')), /field name/);
  assert.equal({}.polluted, undefined);
  const named = E.importGame(tamper(raw => { raw.players[0].name = "<b>Sam & Co</b>"; }));
  assert.equal(named.players[0].name, "<b>Sam & Co</b>", "free text is kept as text (the UI escapes it)");
});

test("saves from 2.0 (schema 5) and 1.x carry over", () => {
  const v5 = JSON.parse(E.exportGame(game()));
  v5.schemaVersion = 5;
  delete v5.passes;
  const upgraded = E.importGame(JSON.stringify(v5));
  assert.deepEqual(upgraded.passes, []);
  assert.equal(upgraded.schemaVersion, E.SCHEMA_VERSION);
  const v1 = E.importGame(readFileSync(new URL("./fixtures/v1-save.json", import.meta.url), "utf8"));
  assert.deepEqual(v1.players.map(p => [p.name, p.cash]), [["Alex", 750], ["Sam", 800], ["Priya", 1230], ["Jo", 2020]]);
  assert.deepEqual(v1.props.boardwalk, { owners: [{ id: "P1", pct: 100 }], mortgaged: false, buildings: 2 });
  assert.deepEqual(v1.props["reading-railroad"], { owners: [{ id: "P2", pct: 100 }], mortgaged: true, buildings: 0 });
  assert.deepEqual(v1.loans.map(l => [l.borrowerId, l.balance]), [["P4", 212]]);
  assert.deepEqual([v1.round, v1.turn.playerId], [2, "P2"]);
  const played = E.addPlayer(E.rollDice(v1, 3, 4), "Dana");
  assert.ok(E.validate(E.importGame(E.exportGame(played))));
});

const withNews = (s, event) => {
  const raw = JSON.parse(JSON.stringify(s));
  raw.events.unshift({ id: `news-t${raw.events.length}`, round: raw.round, until: raw.round + 1, title: "Test", text: "Test story.", ...event });
  return E.importGame(JSON.stringify(raw));
};

test("breaking news: a 700% tariff makes the owner pay the bank 7× the rent it collects", () => {
  let s = give(game(), "P2", "mediterranean", "baltic");
  s = withNews(s, { kind: "tariff", group: "Brown", factor: 7 });
  s = E.moveTo(s, "P1", 3);
  const owner = cash(s, "P2"), bank = s.bank.cash;
  s = E.payLandingRent(s);
  assert.equal(cash(s, "P2") - owner, 8 - 56, "collects $8 rent, pays the bank $56");
  assert.equal(s.bank.cash - bank, 56);
  assert.match(s.ledger.at(-1).text, /paid the bank \$56: the 700% tariff on Baltic Avenue rent/);
  // An owner who can't pay gets a bill, owed to the bank.
  let t = give(game(), "P2", "park-place", "boardwalk");
  t = E.transfer(t, "P2", "P3", cash(t, "P2"));
  t = withNews(t, { kind: "tariff", group: "Dark Blue", factor: 7 });
  t = E.moveTo(t, "P1", 39);
  t = E.payLandingRent(t);
  const [due] = E.openDues(t, "P2");
  assert.equal(due.amount, 700);
  assert.equal(due.to, "BANK");
});

test("breaking news: rent holidays, rent booms, building costs and GO salary while a story runs", () => {
  let s = give(game(), "P2", "mediterranean", "baltic");
  const rent = st => E.rentQuote(st, "P1", "baltic").total;
  assert.equal(rent(s), 8);
  assert.equal(rent(withNews(s, { kind: "rent_freeze", group: "Brown" })), 0);
  assert.equal(rent(withNews(s, { kind: "rent_boom", group: "Brown", factor: 2 })), 16);
  assert.equal(rent(withNews(s, { kind: "rent_boom", group: "Pink", factor: 2 })), 8, "other groups are untouched");
  const pricey = withNews(s, { kind: "build_cost", factor: 2 });
  assert.equal(cash(pricey, "P2") - cash(E.changeBuildings(pricey, "baltic", 1), "P2"), 100, "a $50 house costs $100");
  const wage = withNews(s, { kind: "go_salary", amount: 300 });
  assert.equal(E.goSalary(wage), 300);
  assert.equal(cash(E.passGo(wage, "P1"), "P1") - cash(wage, "P1"), 300);
  let later = withNews(s, { kind: "go_salary", amount: 300 });
  later = endRound(endRound(later));
  assert.equal(E.goSalary(later), 200, "stories end after their last round");
});

test("breaking news: every story applies cleanly, and one-off stories act at once", () => {
  let base = give(game({ breakingNews: true }), "P2", "mediterranean", "baltic");
  base = E.goToJail(base, "P3");
  const kinds = new Set();
  for (let seed = 1; seed <= 300; seed += 1) {
    const s = E.breakingNews(base, seeded(seed * 104729));
    const e = s.events[0];
    kinds.add(e.kind);
    assert.ok(Object.hasOwn(E.NEWS_KINDS, e.kind));
    assert.equal(s.turn.newsId, e.id);
    assert.match(s.ledger.at(-1).text, /^BREAKING: /);
    if (e.kind === "stimulus") for (const p of s.players) assert.equal(p.cash - cash(base, p.id), e.amount);
    if (e.kind === "audit") assert.equal(cash(base, e.playerId) - cash(s, e.playerId), e.amount);
    if (e.kind === "refund") assert.equal(cash(s, e.playerId) - cash(base, e.playerId), e.amount);
    if (e.kind === "market") assert.ok(Object.values(s.stocks).every(st => Math.abs(st.price - Math.round(15 * e.factor * 100) / 100) < 0.01));
    if (e.kind === "amnesty") assert.ok(s.players.every(p => !p.inJail));
    if (e.until) assert.equal(e.until, s.round + 1);
    if (["tariff", "rent_freeze", "rent_boom"].includes(e.kind)) assert.equal(e.group, "Brown", "rent stories hit groups someone owns");
  }
  assert.equal(kinds.size, Object.keys(E.NEWS_KINDS).length, "every kind of story turns up");
  assert.throws(() => E.breakingNews(game()), /Breaking news is off/);
});

test("breaking news arrives at random turn starts, at most two at a time, and only where the rule is on", () => {
  let s = give(game({ breakingNews: true }), "P2", "mediterranean", "baltic");
  const rng = seeded(11);
  let most = 0;
  for (let turn = 0; turn < 160; turn += 1) {
    s = E.endTurn(s, rng);
    most = Math.max(most, E.activeEvents(s).length);
  }
  assert.ok(s.events.length >= 5 && s.events.length <= 40, `${s.events.length} stories in 40 rounds`);
  assert.ok(most <= 2);
  let quiet = game();
  for (let turn = 0; turn < 160; turn += 1) quiet = E.endTurn(quiet, rng);
  assert.equal(quiet.events.length, 0);
  quiet = E.setGameRule(quiet, "breakingNews", true);
  assert.equal(quiet.settings.breakingNews, true);
  assert.throws(() => E.setGameRule(quiet, "startingCash", 5), /can't be changed/);
});

test("a 2.2 save loads with breaking news and the jackpot tax off until the table switches them on", () => {
  const raw = JSON.parse(JSON.stringify(game()));
  raw.schemaVersion = 6;
  delete raw.events;
  delete raw.settings.jackpotTax;
  delete raw.settings.breakingNews;
  const s = E.importGame(JSON.stringify(raw));
  assert.equal(s.schemaVersion, E.SCHEMA_VERSION);
  assert.deepEqual(s.events, []);
  assert.equal(s.settings.jackpotTax, false);
  assert.equal(s.settings.breakingNews, false);
  const fresh = E.createGame(["A", "B"], { jackpotTax: true, breakingNews: true });
  assert.deepEqual([fresh.settings.jackpotTax, fresh.settings.breakingNews], [true, true]);
});
