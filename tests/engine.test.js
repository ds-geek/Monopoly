import test from "node:test";
import assert from "node:assert/strict";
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
  assert.throws(() => E.createGame(["A", "B"]), /three to six/);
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
  s = E.rollDice(s, 1, 1);
  s = E.rollDice(s, 2, 2);
  s = E.rollDice(s, 3, 3);
  const p = E.getPlayer(s, "P1");
  assert.equal(p.inJail, true);
  assert.equal(p.position, JAIL_INDEX);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    s = endRound(s);
    s = E.rollDice(s, 1, 2);
  }
  assert.equal(E.getPlayer(s, "P1").inJail, false);
  assert.equal(s.pot, 50); // bail goes to Free Parking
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
  s = E.setCondition(s, id, { text: "Waits a round.", mechanic: "extra_round" });
  assert.deepEqual(s.filings[0].signatures, {});
  s = E.signFiling(E.signFiling(s, id, "P1"), id, "P2");
  assert.equal(s.filings[0].settleRound, s.round + 3);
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
