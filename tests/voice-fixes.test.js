// Voice, clerk and language bugs the 2.5 review found: each test fails on 2.4 and passes now.
import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import * as C from "../public/js/clerk.js";
import * as L from "../public/js/language.js";
import { createMonitor } from "../public/js/monitor.js";

const tick = (ms = 15) => new Promise(resolve => setTimeout(resolve, ms));
const monitorFor = (getState, deps = {}) => createMonitor({
  getState, aiReady: () => true, model: () => "cheap/monitor", onProposal: () => {}, onClerk: () => {}, onCommand: () => {},
  chatJson: async () => ({ data: { events: [] }, model: "cheap/monitor" }), quietMs: 60_000, minGapMs: 0, ...deps
});

test("a model's action that lacks what it needs is dropped, and describing any action never throws", () => {
  for (const raw of [{ type: "transfer", from: "P1", to: "P2" }, { type: "pay_rent", player: "P1" }, { type: "bid", player: "P1", amount: 50 }, { type: "file_contract", title: "x" }, { type: "move_to", player: "P1" }, { type: "card" }])
    assert.equal(C.normalizeAction(raw), null, JSON.stringify(raw));
  assert.deepEqual(C.normalizeAction({ type: "move_to", player: "P1", square: 0 }), { type: "move_to", player: "P1", square: 0 }, "square 0 (GO) counts");
  assert.ok(C.normalizeAction({ type: "bid", player: "P1", amount: 50, property: "boardwalk" }));
  assert.ok(C.normalizeAction({ type: "roll" }) && C.normalizeAction({ type: "end_turn" }));
  const s = E.createGame(["Sam", "Alex"]);
  for (const a of [{ type: "buy_shares" }, { type: "sell_shares", company: "nope" }, { type: "transfer" }, { type: "vote" }, { type: "file_trade" }, { type: "pay_due" }])
    assert.equal(typeof C.describeAction(s, a), "string", a.type);
});

test("the monitor proposes an event whole or not at all, and never rolls the app's dice on a word", async () => {
  const s = E.createGame(["Sam", "Alex"], { regulator: "off" });
  const proposals = [];
  const pay = { type: "transfer", from: "P1", to: "P2", amount: 50 };
  const m = monitorFor(() => s, {
    onProposal: p => proposals.push(p),
    chatJson: async () => ({ model: "m", data: { events: [
      { confidence: 0.9, actions: [pay, { type: "add_player", name: "Bob" }] },
      { confidence: 0.9, actions: [{ type: "roll" }] },
      { confidence: 0.9, actions: [{ type: "transfer", from: "P1", to: "P2" }, { type: "pass_go", player: "P1" }] },
      { confidence: 0.9, actions: [{ type: "roll", d1: 3, d2: 4 }] }
    ] } })
  });
  assert.equal(m.hear({ text: "Sam owes Alex the rent on Baltic I think" }), "queued");
  await m.flush();
  assert.deepEqual(proposals.map(p => p.actions), [[{ type: "roll", d1: 3, d2: 4 }]]);
  m.stop();
});

test("a monitor call that times out is tried once more; a call that fails for good is not retried forever", async () => {
  const s = E.createGame(["Sam", "Alex"], { regulator: "off" });
  let calls = 0, fail = 1;
  const proposals = [], errors = [];
  const m = monitorFor(() => s, {
    quietMs: 0, onProposal: p => proposals.push(p), onError: e => errors.push(e.message),
    chatJson: async () => {
      calls += 1;
      if (calls <= fail) throw Object.assign(new Error("The model took too long to answer."), { status: 0 });
      return { model: "m", data: { events: [{ confidence: 0.9, actions: [{ type: "transfer", from: "P1", to: "P2", amount: 60 }] }] } };
    }
  });
  m.hear({ text: "Sam owes Alex the rent on Baltic I think" });
  await m.flush();
  await tick(40);
  assert.equal(calls, 2);
  assert.equal(proposals.length, 1, "the second try proposes it");
  fail = 99; calls = 0;
  m.hear({ text: "Alex owes Sam the rent on Oriental now" });
  await m.flush();
  await tick(60);
  assert.equal(calls, 2, "one retry, then the line is let go");
  m.stop();
});

test("a yes that starts a sentence is talk, not an answer; a player called Clark isn't the clerk", () => {
  const s = E.createGame(["Clark", "Sam"], { regulator: "off" });
  const commands = [], asked = [];
  const m = monitorFor(() => s, { onCommand: kind => commands.push(kind), onClerk: text => asked.push(text) });
  m.expectAnswer(15_000);
  assert.notEqual(m.hear({ text: "yeah but Sam still owes me two hundred from before" }), "apply");
  assert.equal(m.hear({ text: "yes, do it" }), "apply");
  assert.equal(m.hear({ text: "Clark pays Sam 50" }), "local", "Clark the player pays");
  assert.equal(m.hear({ text: "clerk, what's the rent on Boardwalk" }), "clerk");
  assert.equal(m.hear({ text: "hey clerk undo that" }), "undo");
  assert.deepEqual(asked, ["what's the rent on Boardwalk"]);
  m.stop();
});

test("the same command said again is proposed again once the ledger has moved on", () => {
  let s = E.createGame(["Sam", "Alex"], { regulator: "off" });
  const proposals = [];
  const m = monitorFor(() => s, { onProposal: p => proposals.push(p) });
  m.hear({ text: "Sam pays Alex 50" });
  m.hear({ text: "Sam pays Alex 50" });
  assert.equal(proposals.length, 1, "said twice: one card");
  s = E.transfer(s, "P1", "P2", 50, "");
  m.hear({ text: "Sam pays Alex 50" });
  assert.equal(proposals.length, 2, "paid, then said again: a second payment");
  m.stop();
});

test("Hindi pronouns and verbs aren't player names; a name typed at the table is", () => {
  assert.equal(L.latinize("तुम को सौ दो", ["Tom", "Sam"]), "tum ko sau do");
  assert.equal(L.latinize("करना है", ["Karan"]), "karna hai");
  assert.equal(L.latinize("कौन देगा", ["Khan", "Ken"]), "kaun dega");
  assert.equal(L.latinize("जीता", ["Gita"]), "jita");
  assert.equal(L.latinize("बिना रेंट के", ["Ben"]), "bina rent ke");
  assert.equal(L.latinize("करण को सौ दो", ["Karan"]), "Karan ko sau do");
  assert.equal(L.latinize("बीना को सौ दो", ["Bina", "Ben"]), "Bina ko sau do");
  assert.equal(L.latinize("जो देगा", ["Jo"]), "jo dega", "जो is who, even with a Jo at the table");
  assert.equal(L.latinize("सैम मिस्टर स्मिथ को सौ दो", ["Sam", "Mister Smith"]), "Sam Mister Smith ko sau do", "a two-word name after another name");
});

test("Hindi amounts: the 'do' that ends a sentence is give, not two; a player called Das is not ten", () => {
  assert.equal(L.hindiNumbers("sam ko do sau do"), "sam ko 200 do");
  assert.equal(L.hindiNumbers("sam ko sau do"), "sam ko 100 do");
  assert.equal(L.hindiNumbers("ek hazaar do"), "1000 do");
  assert.equal(L.hindiNumbers("do sau do do"), "202 do", "two hundred and two, then give");
  assert.equal(L.hindiNumbers("teen sau pachas do"), "350 do");
  assert.equal(L.hindiNumbers("das ko do sau", ["Das"]), "das ko 200");
  assert.equal(L.hindiNumbers("das hazaar", ["Das"]), "10000", "a number before hazaar is still a number");
  assert.equal(L.hindiNumbers("das ko"), "10 ko", "without a Das at the table it is ten");
  const s = E.createGame(["Sam", "Alex", "Das"], { regulator: "off" });
  assert.deepEqual(C.parseLocal("Alex Das ko pachas dega", s), [{ type: "transfer", from: "P2", to: "P3", amount: 50, memo: "" }]);
  assert.deepEqual(C.parseLocal("एलेक्स ने सैम को दो सौ दिए", s), [{ type: "transfer", from: "P2", to: "P1", amount: 200, memo: "" }]);
});
