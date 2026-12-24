import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import { parseLocal, wordsToNumbers, normalizeAction, applyActions, describeAction, localHeadlines } from "../public/js/clerk.js";
import * as C from "../public/js/clerk.js";

const game = () => E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off" });

test("number words become digits without merging separate numbers", () => {
  assert.equal(wordsToNumbers("two hundred and fifty"), "250");
  assert.equal(wordsToNumbers("one thousand five hundred"), "1500");
  assert.equal(wordsToNumbers("rolled three and four"), "rolled 3 and 4");
  assert.equal(wordsToNumbers("twenty-five"), "25");
  assert.equal(wordsToNumbers("a hundred bucks"), "100 bucks");
  assert.equal(wordsToNumbers("gets a card"), "gets a card");
});

test("table talk is parsed offline into actions", () => {
  const s = game();
  const cases = {
    "Sam pays Alex two hundred dollars, then Priya buys Boardwalk.": [
      { type: "transfer", from: "P1", to: "P2", amount: 200, memo: "" },
      { type: "buy", player: "P3", property: "boardwalk", price: null }
    ],
    "I rolled 3 and 4": [{ type: "roll", d1: 3, d2: 4 }],
    "Jo pays free parking 100": [{ type: "transfer", from: "P4", to: E.POT, amount: 100, memo: "" }],
    "bank pays Jo 50 for beauty contest": [{ type: "transfer", from: E.BANK, to: "P4", amount: 50, memo: "beauty contest" }],
    "Sam paid $1,500 to Jo": [{ type: "transfer", from: "P1", to: "P4", amount: 1500, memo: "" }],
    "Priya landed on Illinois": [{ type: "move_to", player: "P3", square: 24 }],
    "Alex goes to jail": [{ type: "go_to_jail", player: "P2" }],
    "mortgage boardwalk": [{ type: "mortgage", property: "boardwalk" }],
    "next": [{ type: "end_turn" }]
  };
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(parseLocal(text, s), expected, text);
});

test("questions and unknown phrases go to the AI", () => {
  const s = game();
  assert.equal(parseLocal("Can I build on a mortgaged group?", s), null);
  assert.equal(parseLocal("Sam pays Alex 200 then something weird happens", s), null);
  assert.equal(parseLocal("Zed pays Alex 20", s), null);
});

test("model output is whitelisted", () => {
  assert.equal(normalizeAction({ type: "delete_everything" }), null);
  assert.deepEqual(normalizeAction({ type: "transfer", from: "P1", to: "BANK", amount: "120.4", memo: "x", evil: true }), { type: "transfer", from: "P1", to: "BANK", amount: 120, memo: "x" });
  const trade = normalizeAction({ type: "file_trade", proposer: "P1", counterparty: "P2", proposerGives: [{ type: "cash", amount: 5 }, { type: "rocket" }], counterpartyGives: [{ type: "property", property: "boardwalk" }] });
  assert.deepEqual(trade.proposerGives, [{ type: "cash", amount: 5 }]);
  assert.deepEqual(trade.counterpartyGives, [{ type: "property", propertyId: "boardwalk", pct: 100 }]);
});

test("a plan applies all-or-nothing", () => {
  const s = game();
  const ok = applyActions(s, parseLocal("Sam pays Alex 200 then Priya buys Boardwalk", s));
  assert.equal(E.getPlayer(ok, "P1").cash, 1300);
  assert.deepEqual(ok.props.boardwalk.owners, [{ id: "P3", pct: 100 }]);
  assert.throws(() => applyActions(ok, parseLocal("Sam pays Alex 50 then Jo buys Boardwalk", ok)), /Step 2 .*already owned/);
  assert.equal(E.getPlayer(ok, "P1").cash, 1300, "the input state is untouched");
});

test("descriptions and offline headlines read well", () => {
  const s = game();
  assert.equal(describeAction(s, { type: "transfer", from: "BANK", to: "P1", amount: 50 }), "The bank pays Sam $50");
  assert.equal(describeAction(s, { type: "buy", player: "P2", property: "boardwalk", price: 300 }), "Alex buys Boardwalk for $300");
  const lines = localHeadlines([{ companyId: "P1", ticker: "SAM", change: 4.2 }, { companyId: "P2", ticker: "ALE", change: -12, shock: true }], () => 0);
  assert.match(lines[0].text, /SAM.*4%/);
  assert.match(lines[1].text, /ALE.*12%/);
});

test("late arrivals can be added by voice or text", () => {
  const s = game();
  assert.deepEqual(parseLocal("Dana joins the game", s), [{ type: "add_player", name: "Dana" }]);
  assert.deepEqual(parseLocal("add a new player called mary jane", s), [{ type: "add_player", name: "Mary Jane" }]);
  assert.deepEqual(parseLocal("Sam pays Alex 20, then Kim wants to join", s), [{ type: "transfer", from: "P1", to: "P2", amount: 20, memo: "" }, { type: "add_player", name: "Kim" }]);
  const joined = applyActions(s, parseLocal("Dana joins", s));
  assert.equal(joined.players.at(-1).name, "Dana");
  assert.equal(describeAction(s, { type: "add_player", name: "Dana" }), "Add Dana to the game with $1,500");
  assert.throws(() => applyActions(joined, [{ type: "add_player", name: "dana" }]), /Step 1 .*different/);
  assert.deepEqual(normalizeAction({ type: "add_player", name: "  Zoë the Magnificent Banker  " }), { type: "add_player", name: "Zoë the Magnificent " });
  assert.equal(normalizeAction({ type: "file_contract", parties: ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9"] }).parties.length, 8);
});

test("buying a company's new shares at the market price, by dollar amount", () => {
  let s = game();
  assert.deepEqual(parseLocal("Sam buys $150 of Alex's stock", s), [{ type: "buy_shares", player: "P1", company: "P2", amount: 150 }]);
  assert.deepEqual(parseLocal("jo bought 100 worth of pri shares", s), [{ type: "buy_shares", player: "P4", company: "P3", amount: 100 }]);
  assert.deepEqual(normalizeAction({ buy_shares: { player: "P1", company: "P2", amount: "150" } }), { type: "buy_shares", player: "P1", company: "P2", amount: 150 });
  // At $14.37 a share, $150 buys 10 shares: they lift the price 5% as they fill, so they cost $14.73 on
  // average, $147.29 rounded to $147, and the company gets the money.
  s = JSON.parse(E.exportGame(s));
  s.stocks.P2.price = 14.37;
  s = E.importGame(JSON.stringify(s));
  const [action] = parseLocal("Sam buys $150 of Alex's stock", s);
  assert.equal(describeAction(s, action), "Sam buys 10 ALE shares at market, $14.73 average: $147 to Alex");
  const t = applyActions(s, [action]);
  assert.deepEqual([t.players[0].cash, t.players[1].cash, t.stocks.P2.holdings.P1, t.stocks.P2.outstanding], [1353, 1647, 10, 110]);
  assert.throws(() => applyActions(s, [{ ...action, amount: 10 }]), /doesn't buy one ALE share at \$14\.37/);
  assert.throws(() => applyActions(s, [{ ...action, company: "P1" }]), /can buy back only shares the exchange holds/);
});

test("a save with an impossible story or condition is refused", () => {
  const j = JSON.parse(E.exportGame(game()));
  j.events = [{ id: "news-1", kind: "rent_boom", round: 1, until: 2, group: "Brown", factor: 2, title: "Brown rents double", text: "Tourist season." }];
  assert.equal(E.importGame(JSON.stringify(j)).events.length, 1);
  for (const bad of [{ factor: 1e9 }, { until: -1 }, { amount: 1.5 }, { kind: "alien_invasion" }]) {
    assert.throws(() => E.importGame(JSON.stringify({ ...j, events: [{ ...j.events[0], ...bad }] })), /Invalid breaking news/);
  }
});

test("auctions by voice: start, bid, close and call off; sealed bids are never said out loud", () => {
  let s = game();
  for (const [id, pid] of [["boardwalk", "P1"], ["baltic", "P2"]]) s = E.recordAuction(s, id, pid, 100);
  const cases = {
    "Sam auctions Boardwalk": [{ type: "start_auction", player: "P1", property: "boardwalk", mode: "public", reserve: 0 }],
    "Sam puts Boardwalk up for a silent auction": [{ type: "start_auction", player: "P1", property: "boardwalk", mode: "silent", reserve: 0 }],
    "Sam sells Boardwalk at auction with a reserve of 250": [{ type: "start_auction", player: "P1", property: "boardwalk", mode: "public", reserve: 250 }],
    "Alex auctions off Baltic silently": [{ type: "start_auction", player: "P2", property: "baltic", mode: "silent", reserve: 0 }],
    "Priya bids 300 on Boardwalk": [{ type: "bid", player: "P3", property: "boardwalk", amount: 300 }],
    "close the auction on Boardwalk": [{ type: "close_auction", property: "boardwalk" }],
    "call off the Boardwalk auction": [{ type: "cancel_auction", property: "boardwalk" }]
  };
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(parseLocal(text, s), expected, text);
  assert.equal(parseLocal("Sam puts Boardwalk on the table", s), null, "no auction without the word");
  assert.deepEqual(normalizeAction({ type: "start_auction", player: "P1", property: "boardwalk", mode: "SEALED", reserve: "200" }), { type: "start_auction", player: "P1", property: "boardwalk", mode: "silent", reserve: 200 });

  const [start] = parseLocal("Sam auctions Boardwalk", s);
  assert.equal(describeAction(s, start), "Sam puts Boardwalk up for a public auction (the bank keeps 5%)");
  s = applyActions(s, [start, ...parseLocal("Priya bids 300 on Boardwalk", s)]);
  assert.equal(describeAction(s, parseLocal("close the auction on Boardwalk", s)[0]), "Close the auction on Boardwalk: sell to the best bid");
  assert.throws(() => applyActions(s, parseLocal("call off the Boardwalk auction", s)), /can't be called off/);
  s = applyActions(s, parseLocal("close the auction on Boardwalk", s));
  assert.deepEqual([s.props.boardwalk.owners, s.players[0].cash, s.players[2].cash], [[{ id: "P3", pct: 100 }], 1400 + 300 - 15, 1200]);

  s = applyActions(s, parseLocal("Alex auctions off Baltic silently", s));
  assert.throws(() => applyActions(s, parseLocal("Jo bids 90 on Baltic", s)), /sealed: tap Place a sealed bid/);
  const auction = E.openAuctions(s)[0];
  s = E.placeBid(s, auction.id, "P4", 90);
  const context = JSON.stringify(C.clerkContext(s));
  assert.match(context, /"bidders":\["P4"\]/);
  assert.doesNotMatch(context, /"amount":90/, "the clerk never sees a sealed amount");
  assert.throws(() => applyActions(s, [{ type: "close_auction", property: "boardwalk" }]), /no open auction on Boardwalk/);
});
