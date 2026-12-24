import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import { CARD_DECKS, CARD_BY_ID } from "../public/js/cards.js";
import { SQUARES } from "../public/js/board.js";

const fixed = value => () => value;
const game = (options = {}) => E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off", ...options });
const cash = (s, id) => E.getPlayer(s, id).cash;
const give = (s, id, ...props) => props.reduce((acc, p) => E.buyProperty(acc, id, p, 1), s);
const edit = (s, fn) => { const j = JSON.parse(E.exportGame(s)); fn(j); return E.importGame(JSON.stringify(j)); };
const at = id => SQUARES.findIndex(sq => sq.id === id);
/** Put a deck in a known order, starting with these cards. */
const stack = (s, deck, ...first) => edit(s, j => {
  const rest = CARD_DECKS[deck].map(c => c.id).filter(id => !first.includes(id));
  j.decks[deck] = { ...j.decks[deck], order: [...first, ...rest], next: 0 };
});

/* ------------------------------------------------------------------ cards ------------------------------------------------------------------ */

test("each deck has 16 original cards with a known effect, shuffled per game", () => {
  for (const deck of ["chance", "chest"]) {
    assert.equal(CARD_DECKS[deck].length, 16);
    assert.ok(CARD_DECKS[deck].every(c => c.text.length > 10 && E.validate && ["collect", "pay", "collect_each", "pay_each", "repairs", "jail_card", "go_to_jail", "move_to", "move_nearest", "back_three"].includes(c.effect.type)));
    assert.equal(CARD_DECKS[deck].filter(c => c.effect.type === "jail_card").length, 1);
  }
  const s = game();
  assert.deepEqual([...s.decks.chance.order].sort(), CARD_DECKS.chance.map(c => c.id).sort());
  assert.notDeepEqual(s.decks.chance.order, CARD_DECKS.chance.map(c => c.id), "shuffled");
});

test("drawing a card plays it; the Jail card leaves the deck while someone holds it and goes back when used", () => {
  let s = stack(game(), "chance", "chance-jail-card", "chance-go");
  assert.throws(() => E.drawCard(s), /lands on Chance or Community Chest/);
  s = E.rollDice(s, 3, 4); // Chance
  s = E.drawCard(s);
  assert.equal(E.getPlayer(s, "P1").jailCards, 1);
  assert.equal(s.decks.chance.holder, "P1");
  assert.equal(s.turn.lastCard.id, "chance-jail-card");
  assert.equal(s.turn.landing.done, true);
  assert.match(s.ledger.at(-2).text, /Sam drew Chance: Your lawyer is very, very good/);
  assert.throws(() => E.drawCard(s), /lands on Chance/, "one draw per landing");
  // While Sam holds it, a draw that reaches it skips to the next card.
  s = edit(s, j => { j.decks.chance.next = 0; });
  s = E.moveTo(E.endTurn(s, fixed(0.5)), "P2", at("chance-2"));
  const alex = cash(s, "P2");
  s = E.drawCard(s);
  assert.equal(s.turn.lastCard.id, "chance-go", "the held Jail card was skipped");
  assert.equal(E.getPlayer(s, "P2").position, 0);
  assert.equal(cash(s, "P2"), alex + 200, "advance to GO pays the salary");
  // Sam goes to Jail and uses the card: it returns to the deck.
  s = E.goToJail(s, "P1");
  s = E.useJailCard(s, "P1");
  assert.equal(s.decks.chance.holder, null);
});

test("a Jail card passed in a deal or a bankruptcy takes its deck tag along", () => {
  let s = stack(game(), "chest", "chest-jail-card");
  s = E.rollDice(s, 1, 1); // Community Chest
  s = E.drawCard(s);
  assert.equal(s.decks.chest.holder, "P1");
  s = E.fileTrade(s, { proposerId: "P1", counterpartyId: "P3", gives: { P1: [{ type: "jail_card", qty: 1 }], P3: [{ type: "cash", amount: 40 }] } }, fixed(0.05));
  s = E.signFiling(E.signFiling(s, s.filings[0].id, "P1"), s.filings[0].id, "P3");
  while (s.filings[0].status === "scheduled") s = E.endTurn(s, fixed(0.5));
  assert.equal(s.decks.chest.holder, "P3");
  s = E.declareBankruptcy(s, "P3", E.BANK);
  assert.equal(s.decks.chest.holder, null, "a bankrupt's card goes back into the deck");
});

test("card effects: nearest railroad, back three onto another deck, repairs, collect from each", () => {
  let s = stack(game(), "chance", "chance-railroad-1", "chance-back-three");
  s = E.moveTo(s, "P1", at("chance-3"));
  const sam = cash(s, "P1");
  s = E.drawCard(s);
  assert.equal(E.getPlayer(s, "P1").position, at("reading-railroad"));
  assert.equal(cash(s, "P1"), sam + 200, "passing GO on the way");
  assert.equal(s.turn.landing.kind, "buy");
  let t = stack(game(), "chance", "chance-back-three");
  t = E.moveTo(t, "P1", at("chance-3"));
  t = E.drawCard(t);
  assert.equal(E.getPlayer(t, "P1").position, at("chest-3"));
  assert.deepEqual([t.turn.landing.kind, t.turn.landing.deck, t.turn.landing.done], ["card", "chest", false], "a second card to draw");
  let r = stack(give(game(), "P1", "mediterranean", "baltic"), "chance", "chance-repairs");
  r = E.changeBuildings(E.changeBuildings(r, "mediterranean", 1), "baltic", 1);
  r = E.moveTo(r, "P1", at("chance-1"));
  const before = cash(r, "P1");
  r = E.drawCard(r);
  assert.equal(cash(r, "P1"), before - 50, "two houses at $25");
  let c = stack(game(), "chest", "chest-birthday");
  c = E.rollDice(c, 1, 1);
  c = E.drawCard(c);
  assert.equal(cash(c, "P1"), 1530);
});

test("a card nobody can afford still plays: what's owed becomes a bill, to the bank or to a player", () => {
  // Sam is down to $20 and draws "pay each player $50": three bills, nobody paid first, the square settled.
  let s = edit(game(), j => { j.players[0].cash = 20; });
  s = stack(E.rollDice(s, 3, 4), "chance", "chance-chair");
  s = E.drawCard(s);
  assert.equal(s.turn.landing.done, true, "the card is played, not stuck on top of the deck");
  assert.equal(s.decks.chance.next, 1);
  assert.equal(cash(s, "P1"), 20);
  assert.deepEqual(E.openDues(s).map(d => [d.playerId, d.to, d.amount]), [["P1", "P2", 50], ["P1", "P3", 50], ["P1", "P4", 50]]);
  assert.match(E.openDues(s)[0].label, /Chance: \$50 owed to Alex/);
  // Paid later, a bill goes to the player it's owed to.
  s = edit(s, j => { j.players[0].cash = 200; });
  s = E.payDue(s, E.openDues(s)[0].id);
  assert.deepEqual([cash(s, "P1"), cash(s, "P2")], [150, 1550]);

  // "Collect $10 from each player" when one of them is broke: the others pay, the broke one owes a bill.
  s = edit(game(), j => { j.players[2].cash = 5; });
  s = stack(E.rollDice(s, 1, 1), "chest", "chest-birthday"); // Community Chest at 2
  s = E.drawCard(s);
  assert.equal(cash(s, "P1"), 1520);
  assert.deepEqual(E.openDues(s).map(d => [d.playerId, d.to, d.amount]), [["P3", "P1", 10]]);
  assert.match(s.ledger.at(-1).text, /Priya couldn't pay and owes it as a bill/);

  // A bill owed to a company that goes bankrupt lapses; one owed to a merged company passes to its acquirer.
  const owedTo = E.declareBankruptcy(s, "P1", E.BANK);
  assert.equal(owedTo.dues.find(d => d.to === "P1").status, "void");

  // Repairs and plain payments to the bank: a bill when short.
  s = edit(give(game(), "P1", "mediterranean", "baltic"), j => { j.props.mediterranean.buildings = 1; j.props.baltic.buildings = 1; j.supply.houses = 30; j.players[0].cash = 30; });
  s = stack(E.rollDice(s, 3, 4), "chance", "chance-repairs");
  s = E.drawCard(s);
  assert.deepEqual(E.openDues(s).map(d => [d.to, d.amount, d.label]), [[E.BANK, 50, "Chance: repairs"]]);
  assert.equal(cash(s, "P1"), 30);
});

test("a physical card is still recorded by what it says", () => {
  let s = E.rollDice(game(), 3, 4);
  s = E.applyCard(s, { type: "collect", amount: 50 });
  assert.equal(cash(s, "P1"), 1550);
  assert.equal(s.turn.landing.done, true);
  assert.equal(s.decks.chance.next, 0, "the app deck is untouched");
});

test("a save with a tampered deck is refused", () => {
  const j = JSON.parse(E.exportGame(game()));
  j.decks.chance.order[1] = j.decks.chance.order[0];
  assert.throws(() => E.importGame(JSON.stringify(j)), /Invalid Chance deck/);
  const k = JSON.parse(E.exportGame(game()));
  k.decks.chest.holder = "P2";
  assert.throws(() => E.importGame(JSON.stringify(k)), /Get Out of Jail Free cards don't match/);
});

/* ------------------------------------------------------------------ Free Parking ------------------------------------------------------------------ */

test("Free Parking gets half of each tax, fine and fee by default; the table can change it", () => {
  let s = E.rollDice(game(), 1, 3); // Income Tax, $200
  const bank = s.bank.cash;
  s = E.payLandingTax(s);
  assert.equal(s.pot, 100);
  assert.equal(s.bank.cash, bank + 100);
  assert.match(s.ledger.at(-1).text, /paid \$200 Income Tax \(\$100 into Free Parking\)/);
  assert.equal(E.feeTo(s), "to the bank and the Free Parking pot, half each");
  const all = E.payLandingTax(E.setPotShare(E.rollDice(game(), 1, 3), 1));
  assert.equal(all.pot, 200);
  const quarter = E.payLandingTax(E.setPotShare(E.rollDice(game(), 1, 3), 0.25));
  assert.equal(quarter.pot, 50);
  assert.throws(() => E.setPotShare(game(), 0.7), /all, half or a quarter/);
  const off = E.payLandingTax(E.rollDice(game({ freeParking: false }), 1, 3));
  assert.equal(off.pot, 0);
  assert.equal(game({ potShare: 1 }).settings.potShare, 1);
});

/* ------------------------------------------------------------------ auctions ------------------------------------------------------------------ */

test("a public auction: rising bids, the winner pays the seller, the bank keeps 5%", () => {
  let s = give(game(), "P1", "boardwalk");
  assert.throws(() => E.openAuction(s, { sellerId: "P2", propertyId: "boardwalk" }), /doesn't own Boardwalk/);
  assert.throws(() => E.openAuction(s, { sellerId: "P1", propertyId: "boardwalk", mode: "dutch" }), /public or a silent/);
  s = E.openAuction(s, { sellerId: "P1", propertyId: "boardwalk", mode: "public", reserve: 200 });
  const id = s.auctions[0].id;
  assert.throws(() => E.openAuction(s, { sellerId: "P1", propertyId: "boardwalk" }), /already up for auction/);
  assert.throws(() => E.placeBid(s, id, "P1", 300), /can't bid on it/);
  assert.throws(() => E.placeBid(s, id, "P2", 150), /reserve on Boardwalk is \$200/);
  assert.throws(() => E.placeBid(s, id, "P2", 1600), /must be covered by cash/);
  s = E.placeBid(s, id, "P2", 250);
  assert.throws(() => E.placeBid(s, id, "P3", 250), /bid to beat on Boardwalk is \$250/);
  s = E.placeBid(s, id, "P3", 260);
  assert.throws(() => E.cancelAuction(s, id, "P1"), /Bids are in/);
  assert.throws(() => E.setMortgage(s, "boardwalk", true), /up for auction/);
  assert.throws(() => E.fileTrade(s, { proposerId: "P1", counterpartyId: "P4", gives: { P1: [{ type: "property", propertyId: "boardwalk" }], P4: [{ type: "cash", amount: 500 }] } }, fixed(0.05)), /up for auction/);
  const sam = cash(s, "P1"), bank = s.bank.cash;
  s = E.closeAuction(s, id);
  assert.deepEqual(s.props.boardwalk.owners, [{ id: "P3", pct: 100 }]);
  assert.equal(cash(s, "P3"), 1500 - 260);
  assert.equal(cash(s, "P1"), sam + 260 - 13, "5% of $260 is $13");
  assert.equal(s.bank.cash, bank + 13);
  assert.match(s.ledger.at(-1).text, /Priya won Boardwalk for \$260 at a public auction\. The bank kept \$13 \(5%\), so Sam nets \$247\./);
  assert.throws(() => E.closeAuction(s, id), /closed/);
});

test("a silent auction: one sealed bid each, read out at the close, the bank keeps 20%", () => {
  let s = give(game(), "P1", "park-place");
  s = E.openAuction(s, { sellerId: "P1", propertyId: "park-place", mode: "silent" });
  const id = s.auctions[0].id;
  s = E.placeBid(s, id, "P2", 300);
  s = E.placeBid(s, id, "P3", 310);
  s = E.placeBid(s, id, "P4", 310); // a tie goes to the earlier bid
  s = E.placeBid(s, id, "P2", 200); // a sealed bid can be changed, down as well as up
  assert.equal(s.auctions[0].bids.length, 3);
  assert.doesNotMatch(s.ledger.at(-1).text, /\$/, "the log never shows a sealed amount");
  s = E.closeAuction(s, id);
  assert.deepEqual(s.props["park-place"].owners, [{ id: "P3", pct: 100 }]);
  assert.equal(cash(s, "P1"), 1499 + 310 - 62, "20% of $310");
  assert.match(s.ledger.at(-1).text, /Sealed bids: Priya \$310, Jo \$310, Alex \$200\./);
});

test("at the close a bidder who can't pay is passed over; no valid bid leaves the deed with its owner", () => {
  let s = give(game(), "P1", "boardwalk");
  s = E.openAuction(s, { sellerId: "P1", propertyId: "boardwalk", mode: "public" });
  const id = s.auctions[0].id;
  s = E.placeBid(E.placeBid(s, id, "P2", 300), id, "P3", 900);
  s = E.transfer(s, "P3", "P4", 1000); // Priya can no longer cover $900
  s = E.closeAuction(s, id);
  assert.deepEqual(s.props.boardwalk.owners, [{ id: "P2", pct: 100 }]);
  assert.match(s.ledger.at(-1).text, /Priya couldn't pay and was passed over/);
  let t = give(game(), "P1", "boardwalk");
  t = E.openAuction(t, { sellerId: "P1", propertyId: "boardwalk", mode: "silent" });
  t = E.closeAuction(t, t.auctions[0].id);
  assert.equal(t.auctions[0].status, "unsold");
  assert.deepEqual(t.props.boardwalk.owners, [{ id: "P1", pct: 100 }]);
  assert.equal(cash(t, "P1"), 1499, "no sale, no fee");
  let u = E.openAuction(give(game(), "P1", "boardwalk"), { sellerId: "P1", propertyId: "boardwalk" });
  u = E.cancelAuction(u, u.auctions[0].id, "P1");
  assert.equal(u.auctions[0].status, "cancelled");
});

test("auctions respect buildings, deals, shared deeds and the seller leaving the game", () => {
  let s = give(game(), "P1", "mediterranean", "baltic");
  s = E.changeBuildings(E.changeBuildings(s, "mediterranean", 1), "baltic", 1);
  assert.throws(() => E.openAuction(s, { sellerId: "P1", propertyId: "baltic" }), /Sell the buildings on the Brown group/);
  let d = give(game(), "P1", "boardwalk");
  d = E.fileTrade(d, { proposerId: "P1", counterpartyId: "P2", gives: { P1: [{ type: "property", propertyId: "boardwalk" }], P2: [{ type: "cash", amount: 300 }] } }, fixed(0.05));
  assert.throws(() => E.openAuction(d, { sellerId: "P1", propertyId: "boardwalk" }), /named in the open deal/);
  // Half of a deed: the auction sells the seller's half.
  let h = edit(game(), j => { j.props.boardwalk.owners = [{ id: "P1", pct: 50 }, { id: "P2", pct: 50 }]; });
  h = E.openAuction(h, { sellerId: "P1", propertyId: "boardwalk" });
  h = E.closeAuction(E.placeBid(h, h.auctions[0].id, "P3", 100), h.auctions[0].id);
  assert.deepEqual(h.props.boardwalk.owners, [{ id: "P2", pct: 50 }, { id: "P3", pct: 50 }]);
  // The seller goes bankrupt: the auction is off.
  let b = E.openAuction(give(game(), "P2", "boardwalk"), { sellerId: "P2", propertyId: "boardwalk" });
  b = E.declareBankruptcy(b, "P2", E.BANK);
  assert.equal(b.auctions[0].status, "void");
  // Building elsewhere in a group with a deed on auction waits for the close.
  let g = give(game(), "P1", "mediterranean", "baltic");
  g = E.openAuction(g, { sellerId: "P1", propertyId: "baltic" });
  assert.throws(() => E.changeBuildings(g, "mediterranean", 1), /up for auction: no building in the group/);
});

/* ------------------------------------------------------------------ saves ------------------------------------------------------------------ */

test("a 2.3 save upgrades: decks, market data, auctions and the slower Free Parking", () => {
  const j = JSON.parse(E.exportGame(E.buyShares(game(), "P1", "P2", 150)));
  j.schemaVersion = 7;
  delete j.decks; delete j.auctions; delete j.settings.potShare;
  for (const st of Object.values(j.stocks)) { delete st.revenue; delete st.flow; delete st.fair; delete st.why; }
  const s = E.importGame(JSON.stringify(j));
  assert.equal(s.schemaVersion, E.SCHEMA_VERSION);
  assert.equal(s.settings.potShare, 0.5);
  assert.deepEqual([s.decks.chance.order.length, s.decks.chest.order.length, s.decks.chance.holder], [16, 16, null]);
  assert.deepEqual(s.auctions, []);
  assert.deepEqual([s.stocks.P2.revenue, s.stocks.P2.flow, s.stocks.P2.fair, s.stocks.P2.why], [[0], 0, s.stocks.P2.price, []]);
  assert.equal(E.holding(s, "P2", "P1"), 9);
  assert.ok(CARD_BY_ID["chance-go"]);
});
