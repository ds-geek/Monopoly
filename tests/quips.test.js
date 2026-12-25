import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import * as Q from "../public/js/quips.js";

const edit = (s, fn) => { const c = structuredClone(s); fn(c); return c; };

test("every moment has a line in English, Hinglish and Hindi, steady for the same seed", () => {
  for (const moment of Q.MOMENTS) {
    for (const language of ["en", "mixed", "hi"]) {
      const line = Q.quip(moment, { language, seed: "g:1", to: "Priya" });
      assert.ok(typeof line === "string" && line.length > 1, `${moment}/${language}`);
      assert.ok(!line.includes("{to}"), "the name is filled in");
      assert.equal(Q.quip(moment, { language, seed: "g:1", to: "Priya" }), line, "the same moment says the same line");
    }
  }
  assert.match(Q.quip("offer", { language: "en", seed: "x", to: "Priya" }), /Priya/);
  assert.match(Q.quip("buy", { language: "hi", seed: "x" }), /[\u0900-\u097f]/, "Hindi lines are in Devanagari");
  assert.equal(Q.quip("nonsense"), null);
  // An unknown language falls back to English.
  assert.equal(Q.quip("signed", { language: "fr", seed: "s" }), Q.quip("signed", { language: "en", seed: "s" }));
});

test("the moment a move made: a set, a plain buy, a hotel, a big rent, Jail, a deal, bankruptcy", () => {
  let s = E.createGame(["Robo", "Sam"], { bots: ["hard", null] });
  const at = (x, id, pos) => edit(x, g => { g.players.find(p => p.id === id).position = pos; });
  // Buying the second brown completes the set.
  s = edit(s, g => { g.props.mediterranean.owners = [{ id: "P1", pct: 100 }]; });
  const before = edit(at(s, "P1", 3), g => { g.turn.canRoll = false; g.turn.rolled = true; g.turn.landing = { square: 3, kind: "buy", propertyId: "baltic", done: false }; });
  const after = E.buyProperty(before, "P1", "baltic");
  assert.equal(Q.momentOf(before, after, "P1", { type: "buy_landing" }), "set");
  const plain = edit(before, g => { g.props.mediterranean.owners = []; });
  assert.equal(Q.momentOf(plain, E.buyProperty(plain, "P1", "baltic"), "P1", { type: "buy_landing" }), "buy");
  // A hotel, a big rent, Jail.
  const built = edit(after, g => { g.props.baltic.buildings = 5; });
  assert.equal(Q.momentOf(after, built, "P1", { type: "build", property: "baltic" }), "hotel");
  const poorer = edit(after, g => { g.players[0].cash -= 400; });
  assert.equal(Q.momentOf(after, poorer, "P1", { type: "pay_rent" }), "rent_big");
  const jailed = edit(after, g => { g.players[0].inJail = true; });
  assert.equal(Q.momentOf(after, jailed, "P1", { type: "roll" }), "jail");
  assert.equal(Q.momentOf(after, after, "P1", { type: "end_turn" }), null);
  // Deals and the end.
  assert.equal(Q.momentOf(after, after, "P1", { type: "offer_trade" }), "offer");
  assert.equal(Q.momentOf(after, after, "P1", { type: "withdraw", say: "declined" }), "declined");
  assert.equal(Q.momentOf(after, after, "P1", { type: "withdraw", say: "stale" }), null);
  assert.equal(Q.momentOf(after, after, "P1", { type: "bankrupt" }), "bankrupt");
  // Offers, declines and bankruptcies are always said; a purchase only some of the time.
  for (const m of Q.MUST_SAY) assert.ok(Q.speaks(m, "any"), m);
  const said = Array.from({ length: 200 }, (_, i) => Q.speaks("buy", `seed${i}`)).filter(Boolean).length;
  assert.ok(said > 30 && said < 100, `about a third of purchases get a line (${said} of 200)`);
});
