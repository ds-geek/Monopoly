import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import { parseLocal, wordsToNumbers, normalizeAction, applyActions, describeAction, localHeadlines } from "../public/js/clerk.js";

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
