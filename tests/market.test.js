import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";

const seeded = (seed = 7) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const fixed = value => () => value;
const game = (options = {}) => E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off", ...options });
const cash = (s, id) => E.getPlayer(s, id).cash;
const endRound = (s, rng = seeded()) => { const round = s.round; while (s.round === round) s = E.endTurn(s, rng); return s; };
const give = (s, id, ...props) => props.reduce((acc, p) => E.buyProperty(acc, id, p, 1), s);
/** Edit a save the way a file would: through export and import, so the result is a valid game. */
const edit = (s, fn) => { const j = JSON.parse(E.exportGame(s)); fn(j); return E.importGame(JSON.stringify(j)); };
const worth = (s, id, companyId, price) => cash(s, id) + E.holding(s, companyId, id) * price;

test("selling on the exchange: the average price less a 1% fee; the next buyer gets those shares first", () => {
  let s = E.buyShares(game(), "P1", "P2", 150);
  assert.deepEqual([E.holding(s, "P2", "P1"), s.stocks.P2.price, cash(s, "P1")], [9, 15.68, 1362], "9 shares for $138 lift the price 4.5%");
  assert.deepEqual(E.sellQuote(s, "P2", 9), { shares: 9, price: 15.68, avg: 15.34, after: 15, gross: 138, fee: 1, proceeds: 137, room: 32 });
  const bank = s.bank.cash;
  s = E.sellShares(s, "P1", "P2", 9);
  assert.equal(cash(s, "P1"), 1499, "the round trip cost the $1 fee");
  assert.equal(s.bank.cash, bank - 137);
  assert.equal(s.stocks.P2.price, 15, "selling undoes the buying impact exactly");
  assert.equal(E.exchangeShares(s.stocks.P2), 9);
  assert.equal(s.stocks.P2.outstanding, 109, "selling doesn't cancel shares: the exchange holds them");
  assert.ok(E.validate(s));
  const alex = cash(s, "P2"), bank2 = s.bank.cash;
  const q = E.shareQuote(s, "P2", 300, "P3");
  assert.deepEqual([q.shares, q.exchange, q.issued, q.toExchange, q.toCompany, q.cost], [19, 9, 10, 138, 161, 299]);
  s = E.buyShares(s, "P3", "P2", 300);
  assert.equal(cash(s, "P2"), alex + 161, "new shares are paid to the company");
  assert.equal(s.bank.cash, bank2 + 138, "the exchange's shares are paid to the bank");
  assert.equal(E.exchangeShares(s.stocks.P2), 0);
  assert.match(s.ledger.at(-1).text, /19 ALE shares \(9 from the exchange and 10 new\) at \$15\.71 average: \$299/);
});

test("a round trip on the exchange never makes money, in either direction, at any price", () => {
  for (const price of [1, 1.37, 2.5, 7.5, 14.37, 15.45, 33.33, 99.99, 150, 199.99]) {
    for (const qty of [1, 2, 3, 7, 10, 19, 25, 40]) {
      // Buy then sell back.
      const rich = j => { j.stocks.P2.price = price; j.stocks.P2.history = [price]; j.players[0].cash = 50_000; };
      let s = edit(game(), rich);
      const before = worth(s, "P1", "P2", price);
      s = E.buyShares(s, "P1", "P2", Math.ceil(price * qty * 1.5) + 5);
      const n = E.holding(s, "P2", "P1");
      s = E.sellShares(s, "P1", "P2", Math.min(n, E.exchangeRoom(s.stocks.P2)));
      assert.ok(cash(s, "P1") + E.holding(s, "P2", "P1") * price <= before + 1e-9, `buy-sell at ${price} × ${qty}`);
      // Sell then buy back with exactly the proceeds.
      let t = edit(game(), j => { rich(j); j.stocks.P2.holdings = { P2: 100 - qty, P1: qty }; });
      const held = E.holding(t, "P2", "P1"), start = cash(t, "P1");
      t = E.sellShares(t, "P1", "P2", Math.min(held, E.exchangeRoom(t.stocks.P2)));
      const proceeds = cash(t, "P1") - start;
      t = E.transfer(t, "P1", "P4", start); // keep only the proceeds to buy back with
      let back = 0;
      try { const u = E.buyShares(t, "P1", "P2", proceeds); back = E.holding(u, "P2", "P1") - E.holding(t, "P2", "P1"); } catch { back = 0; }
      assert.ok(back <= held, `sell-buy at ${price} × ${qty}: got ${back} of ${held} back`);
    }
  }
});

test("selling limits: no selling your own company, promised shares stay put, and the exchange takes at most 30%", () => {
  let s = edit(game(), j => { j.stocks.P2.holdings = { P2: 40, P1: 60 }; });
  assert.throws(() => E.sellShares(s, "P2", "P2", 5), /can't sell its own shares on the exchange/);
  assert.throws(() => E.sellShares(s, "P3", "P2", 1), /holds 0 ALE shares/);
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P3", gives: { P1: [{ type: "shares", companyId: "P2", shares: 50 }], P3: [{ type: "cash", amount: 600 }] } }, fixed(0.05));
  assert.throws(() => E.sellShares(s, "P1", "P2", 11), /can sell 10 ALE shares now: 50 more are promised in an open deal/);
  s = E.withdrawFiling(s, s.filings[0].id, "P1");
  assert.equal(E.exchangeRoom(s.stocks.P2), 30);
  assert.throws(() => E.sellShares(s, "P1", "P2", 31), /will take only 30 more ALE shares/);
  s = E.sellShares(s, "P1", "P2", 30);
  assert.throws(() => E.sellShares(s, "P1", "P2", 1), /already holds all the ALE shares it will take/);
  // A buyback from the exchange makes room again; a company can only buy back, never take its own new shares.
  s = E.buyShares(s, "P2", "P2", 100);
  assert.ok(E.exchangeShares(s.stocks.P2) < 30);
  assert.match(s.ledger.at(-1).text, /Alex bought back \d+ of its own shares from the exchange/);
});

test("shares on the exchange don't vote, and their dividends go to the bank", () => {
  let s = edit(give(game(), "P2", "boardwalk"), j => { j.stocks.P2.holdings = { P2: 70, BANK: 30 }; });
  s = E.filePolicy(s, { companyId: "P2", title: "Loyalty", terms: "Shareholders pay half rent." }, fixed(0.05));
  const box = s.filings[0].votes.P2;
  assert.equal(box.total, 70);
  assert.equal(box.snapshot.BANK, undefined);
  const bank = s.bank.cash, alex = cash(s, "P2");
  s = E.payRent(s, "P3", "boardwalk", 0); // $50: $40 to Alex, a $10 dividend split 70/30
  assert.equal(cash(s, "P2") - alex, 47);
  assert.equal(s.bank.cash - bank, 3);
  // Nobody but the exchange holds a company's shares: its filings need no shareholder vote.
  let t = edit(game(), j => { j.stocks.P2.holdings = { BANK: 100 }; });
  t = E.filePolicy(t, { companyId: "P2", title: "Ghost board", terms: "Nobody votes." }, fixed(0.05));
  assert.equal(t.filings[0].votes.P2, undefined);
});

test("ownership is a share count: prices never change it, new shares dilute it", () => {
  let s = edit(game(), j => { j.stocks.P2.holdings = { P2: 90, P1: 10 }; });
  const pct = t => E.holding(t, "P2", "P1") / t.stocks.P2.outstanding;
  assert.equal(pct(s), 0.1);
  const moved = edit(s, j => { j.stocks.P2.price = 40; });
  assert.equal(pct(moved), 0.1, "a higher price leaves the stake alone");
  s = E.buyShares(s, "P3", "P2", 400); // new shares
  assert.ok(pct(s) < 0.1, "new shares dilute every other holder");
});

test("fair value follows the fundamentals: debt, cash, rent and colour sets", () => {
  const view = s => E.marketView(s, "P2");
  const effect = (s, key) => view(s).drivers.find(d => d.key === key)?.effect ?? 0;
  assert.deepEqual([view(game()).fair, view(game()).multiple, view(game()).drivers], [15, 1, []]);
  assert.ok(effect(E.takeLoan(game(), "P2", 200), "debt") > 0, "a little debt helps");
  const heavy = E.takeLoan(E.transfer(game(), "P2", "P3", 1200), "P2", 500); // $800 of cash against $540 owed
  assert.ok(effect(heavy, "debt") < -0.1, `too much debt hurts (${view(heavy).drivers.map(d => d.label)})`);
  assert.equal(effect(E.transfer(game(), "P2", "P3", 1440), "cash"), -0.25, "almost out of cash");
  assert.equal(effect(give(game(), "P2", "mediterranean", "baltic"), "sets"), 0.06, "a colour set");
  let rent = give(game(), "P2", "boardwalk", "park-place");
  rent = E.payRent(E.payRent(rent, "P3", "boardwalk", 0), "P4", "park-place", 0);
  assert.ok(effect(rent, "rent") > 0, "rent coming in");
  assert.match(view(rent).drivers.find(d => d.key === "rent").label, /rent income of \$170 in the last 3 rounds/, "both dark blues: double rent");
  const drivers = view(rent).drivers.map(d => Math.abs(d.effect));
  assert.deepEqual(drivers, [...drivers].sort((a, b) => b - a), "largest reason first");
});

test("the close pulls the price toward fair value; the analysts add at most 5%, once", () => {
  let s = E.transfer(game(), "P2", "P3", 1440); // Alex gave away almost everything
  s = endRound(s, fixed(0.5)); // no noise, no shock
  const m = s.lastMoves.moves.find(x => x.companyId === "P2");
  assert.equal(m.from, 15);
  assert.equal(m.fair, 1);
  assert.equal(m.to, 11.06, "35% of the gap to fair value, the pull capped at 75% of the price");
  assert.deepEqual(m.why, [{ label: "almost out of cash", effect: -0.25 }]);
  assert.equal(s.stocks.P2.history.at(-1), 11.06);
  s = E.marketReaction(s, s.round, [{ companyId: "P2", score: -3, reason: "Cash is nearly gone" }, { companyId: "XX", score: 1 }]);
  assert.equal(s.stocks.P2.price, 10.51, "a score past -1 counts as -1: 5% down");
  assert.equal(s.stocks.P2.history.at(-1), 10.51, "folded into the close");
  assert.equal(s.lastMoves.moves.find(x => x.companyId === "P2").reason, "Cash is nearly gone");
  const again = E.marketReaction(s, s.round, [{ companyId: "P2", score: 1 }]);
  assert.equal(again.stocks.P2.price, 10.51, "one read per close");
  assert.equal(E.marketReaction(game(), 1, [{ companyId: "P2", score: 1 }]).stocks.P2.price, 15, "no close yet, nothing to read");
});

test("a deal's price moves the market, unless it's a gift or a price for control", () => {
  const settle = (price, shares) => {
    let s = E.fileTrade(game(), { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "cash", amount: price }], P2: [{ type: "shares", companyId: "P2", shares }] } }, fixed(0.05));
    s = E.signFiling(E.signFiling(s, s.filings[0].id, "P1"), s.filings[0].id, "P2");
    const before = s.stocks.P2.price;
    while (s.filings[0].status === "scheduled") s = E.endTurn(s, fixed(0.5));
    return { s, before };
  };
  let { s } = settle(400, 20); // $20 a share against $15: +33%, weighted 0.3, capped at +10%
  const signal = s.ledger.find(e => e.type === "deal_signal");
  assert.match(signal.text, /20 ALE shares changed hands at \$20\.00 each: ALE moves \$15\.00 → \$16\.50/);
  assert.equal(settle(20, 20).s.ledger.some(e => e.type === "deal_signal"), false, "$1 a share is a gift");
  assert.equal(settle(300, 20).s.ledger.some(e => e.type === "deal_signal"), false, "at the market price nothing moves");
});

test("breaking market news moves prices between closes, measured from the last close", () => {
  let s = E.buyShares(game(), "P1", "P2", 150);
  s = edit(s, j => { j.events = []; });
  const price = s.stocks.P2.price;
  s = E.buyShares(s, "P3", "P2", 100);
  assert.ok(s.stocks.P2.price > price);
  assert.equal(s.stocks.P2.prev, 15, "the change is measured from the last close");
});

test("a market shock is named in the close, and a zero read moves nothing", () => {
  let s = endRound(game(), fixed(0.01)); // every draw low: a shock for every stock
  const m = s.lastMoves.moves.find(x => x.companyId === "P1");
  assert.equal(m.shock, true);
  assert.equal(m.why[0].label, "a market scare");
  assert.ok(m.why[0].effect < -0.08 && m.to < m.from, "a scare pushes the price down");
  s = E.marketReaction(s, s.round, [{ companyId: "P1", score: 0, reason: "Nothing to add" }]);
  assert.equal(s.ledger.at(-1).type === "analysts", false, "nothing to report when the analysts add nothing");
  s = endRound(s, fixed(0.99)); // high draws: noise up, no shock
  assert.equal(s.lastMoves.moves.find(x => x.companyId === "P1").shock, false);
});
