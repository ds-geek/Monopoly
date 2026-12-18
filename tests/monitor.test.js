import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import { createMonitor, worthAsking, monitorContext, MONITOR_ACTIONS } from "../public/js/monitor.js";

/** A monitor on a fake clock, with every callback recorded and the model mocked. */
function harness({ ai = true, budget = true, reply = () => ({ events: [] }), game = E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off" }) } = {}) {
  let t = 1_000_000;
  const seen = { proposals: [], clerk: [], commands: [], calls: [] };
  const state = { game, budget };
  const monitor = createMonitor({
    getState: () => state.game,
    chatJson: async opts => { seen.calls.push(opts); return { data: reply(opts), model: opts.model }; },
    aiReady: () => ai,
    model: () => "cheap/monitor",
    canSpend: () => state.budget,
    onProposal: p => seen.proposals.push(p),
    onClerk: (text, line) => seen.clerk.push([text, line.speaker]),
    onCommand: kind => seen.commands.push(kind),
    now: () => t,
    quietMs: 60_000, minGapMs: 0 // flushes happen only when the test calls flush()
  });
  return { monitor, seen, state, advance: ms => { t += ms; } };
}

test("“clerk, …” goes to the clerk with the speaker; misheard wake words still work", () => {
  const { monitor, seen } = harness();
  assert.equal(monitor.hear({ text: "Clerk, can I build on a mortgaged group?", speaker: "Sam" }), "clerk");
  assert.equal(monitor.hear({ text: "hey clark who owns boardwalk" }), "clerk");
  assert.deepEqual(seen.clerk, [["can I build on a mortgaged group?", "Sam"], ["who owns boardwalk", null]]);
  monitor.stop();
});

test("the wake word alone arms the clerk for the next line, once", () => {
  const { monitor, seen, advance } = harness();
  assert.equal(monitor.hear({ text: "Clerk." }), "armed");
  assert.deepEqual(seen.commands, ["armed"]);
  assert.equal(monitor.armed, true);
  assert.equal(monitor.hear({ text: "what's the rent on Park Place with a hotel" }), "clerk");
  assert.equal(monitor.armed, false);
  assert.equal(monitor.hear({ text: "nice weather today" }), "ignored");
  monitor.arm(5000);
  advance(6000);
  assert.equal(monitor.hear({ text: "lovely" }), "ignored", "the window expires");
  monitor.stop();
});

test("spoken commands: apply, cancel and undo", () => {
  const { monitor, seen } = harness();
  assert.equal(monitor.hear({ text: "clerk apply that" }), "apply");
  assert.equal(monitor.hear({ text: "Clerk, cancel" }), "dismiss");
  assert.equal(monitor.hear({ text: "okay clerk undo" }), "undo");
  assert.equal(monitor.hear({ text: "yes" }), "ignored", "a bare yes means nothing unless the clerk just asked");
  monitor.expectAnswer(10_000);
  assert.equal(monitor.hear({ text: "yes please" }), "apply");
  assert.equal(monitor.hear({ text: "yes" }), "ignored", "one answer per question");
  monitor.expectAnswer(10_000);
  assert.equal(monitor.hear({ text: "no, never mind" }), "dismiss");
  assert.deepEqual(seen.commands, ["apply", "dismiss", "undo", "apply", "dismiss"]);
  monitor.stop();
});

test("clear commands are understood on the device, for free, and not proposed twice", () => {
  const { monitor, seen, advance } = harness();
  assert.equal(monitor.hear({ text: "Sam pays Alex 200", speaker: "Alex" }), "local");
  assert.equal(seen.proposals.length, 1);
  assert.deepEqual(seen.proposals[0].actions, [{ type: "transfer", from: "P1", to: "P2", amount: 200, memo: "" }]);
  assert.equal(seen.proposals[0].source, "understood offline");
  assert.equal(seen.proposals[0].speaker, "Alex");
  monitor.hear({ text: "Sam pays Alex 200" }); // the same words heard twice (an echo, two microphones)
  assert.equal(seen.proposals.length, 1);
  advance(120_000);
  monitor.hear({ text: "Sam pays Alex 200" });
  assert.equal(seen.proposals.length, 2, "the same payment later is a new payment");
  assert.equal(seen.calls.length, 0, "no model call for any of it");
  monitor.stop();
});

test("small talk never reaches the model", () => {
  const { monitor, seen } = harness();
  for (const text of ["pass the crisps", "ha, nice one", "who wants a drink"]) assert.equal(monitor.hear({ text }), "ignored");
  assert.equal(seen.calls.length, 0);
  const game = E.createGame(["Sam", "Alex"], { regulator: "off" });
  assert.equal(worthAsking("I'll buy it", game), true);
  assert.equal(worthAsking("you landed on Boardwalk", game), true);
  assert.equal(worthAsking("Alex owes me 40", game), true);
  assert.equal(worthAsking("Alex is so lucky", game), false);
  monitor.stop();
});

test("likely game talk is batched to the cheap model; only confident, allowed actions come back", async () => {
  const reply = () => ({
    events: [
      { summary: "Sam buys Baltic", confidence: 0.92, quote: "I'll take Baltic", actions: [{ type: "buy", player: "P1", property: "baltic" }] },
      { summary: "maybe rent", confidence: 0.3, actions: [{ type: "transfer", from: "P2", to: "P1", amount: 4 }] },
      { summary: "a trade", confidence: 0.95, actions: [{ type: "propose_trade", proposer: "P1", counterparty: "P2" }] },
      { summary: "nonsense", confidence: 0.99, actions: [{ type: "launch_rocket" }] }
    ]
  });
  const { monitor, seen } = harness({ reply });
  assert.equal(monitor.hear({ text: "okay I'll take Baltic then", speaker: "Sam" }), "queued");
  assert.equal(monitor.hear({ text: "that's sixty dollars" }), "queued");
  await monitor.flush();
  assert.equal(seen.calls.length, 1, "two lines, one call");
  const call = seen.calls[0];
  assert.equal(call.model, "cheap/monitor");
  assert.equal(call.purpose, "monitor");
  const sent = JSON.parse(call.user);
  assert.deepEqual(sent.talk.map(l => [l.speaker, l.new]), [["Sam", true], ["?", true]]);
  assert.equal(sent.game.players.length, 4);
  assert.deepEqual(seen.proposals.map(p => p.summary), ["Sam buys Baltic"]);
  assert.deepEqual(seen.proposals[0].actions, [{ type: "buy", player: "P1", property: "baltic" }]);
  await monitor.flush();
  assert.equal(seen.calls.length, 1, "nothing new, no call");
  monitor.stop();
});

test("the listening budget stops model calls; an ended game is ignored", async () => {
  const { monitor, seen, state } = harness();
  state.budget = false;
  monitor.hear({ text: "you owe me rent for the railroad" });
  await monitor.flush();
  assert.equal(seen.calls.length, 0);
  assert.deepEqual(seen.commands, ["budget"]);
  state.game = E.endGame(state.game);
  assert.equal(monitor.hear({ text: "Sam pays Alex 200" }), "ignored");
  monitor.stop();
});

test("without a key only the wake word and on-device commands work", () => {
  const { monitor, seen } = harness({ ai: false });
  assert.equal(monitor.hear({ text: "I'll buy Boardwalk for 400" }), "ignored");
  assert.equal(monitor.hear({ text: "Priya buys Boardwalk" }), "local");
  assert.equal(seen.proposals.length, 1);
  monitor.stop();
});

test("the monitor's context is compact and its action list excludes deals", () => {
  const game = E.createGame(["Sam", "Alex"], { regulator: "off" });
  const ctx = monitorContext(E.buyProperty(game, "P1", "baltic"));
  assert.deepEqual(ctx.owned, { baltic: "P1" });
  assert.ok(JSON.stringify(ctx).length < 2500);
  for (const type of ["propose_trade", "add_player", "record_ruling"]) assert.equal(MONITOR_ACTIONS.has(type), false);
});
