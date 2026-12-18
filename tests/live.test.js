import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../relay/room.mjs";
import { newRoomCode, isRoomCode, normalizeServer, liveUrls, liveSnapshot, stateMessage } from "../public/js/live.js";
import { narration, spoken } from "../public/js/narrate.js";
import * as E from "../public/js/engine.js";

const KEY = "ab".repeat(16);

function room() {
  const r = R.emptyRoom();
  const peers = [];
  let next = 0;
  const join = () => { const p = R.newPeer(`p${(next += 1)}`); peers.push(p); return p; };
  const send = (peer, msg, now = 0) => R.handle(r, peers, peer, typeof msg === "string" ? msg : JSON.stringify(msg), now);
  const leave = peer => { peers.splice(peers.indexOf(peer), 1); return R.leave(r, peers, peer); };
  return { r, peers, join, send, leave };
}
const msgs = result => result.out.map(o => ({ to: o.to, ...(o.text === "pong" ? { t: "pong" } : JSON.parse(o.text)) }));
const hostHello = { t: "hello", v: R.PROTOCOL, role: "host", key: KEY, name: "Host" };
const viewerHello = (name = "Viewer", seat = null) => ({ t: "hello", v: R.PROTOCOL, role: "viewer", name, seat });

test("a late viewer gets the host's latest state and recent events; viewers never see the host key", () => {
  const { r, join, send } = room();
  const host = join();
  const hello = msgs(send(host, hostHello));
  assert.equal(hello[0].t, "welcome");
  assert.equal(hello[0].role, "host");
  send(host, { t: "state", game: { round: 1 } });
  send(host, { t: "state", game: { round: 2 } });
  send(host, { t: "event", kind: "say", text: "hi" });
  const viewer = join();
  const out = msgs(send(viewer, viewerHello("Ann", "P2")));
  assert.deepEqual(out.map(m => [m.to, m.t]), [["self", "welcome"], ["self", "state"], ["self", "events"], ["all", "peers"]]);
  assert.equal(out[0].host, true);
  assert.equal(out[1].game.round, 2, "only the latest snapshot is replayed");
  assert.equal(out[2].list[0].text, "hi");
  assert.ok(!JSON.stringify(out).includes(KEY));
  assert.deepEqual(out[3].list.find(p => p.id === viewer.id), { id: viewer.id, role: "viewer", name: "Ann", seat: "P2" });
  assert.equal(r.hostKey, KEY);
});

test("another device cannot take over a room; the same host reconnecting replaces its old connection", () => {
  const { join, send } = room();
  const first = join();
  send(first, hostHello);
  const thief = join();
  const refused = send(thief, { ...hostHello, key: "cd".repeat(16) });
  assert.equal(msgs(refused)[0].code, "taken");
  assert.equal(refused.close.code, 4001);
  const again = join();
  const replaced = send(again, hostHello);
  assert.deepEqual(replaced.kick, [{ id: first.id, code: 4002, reason: "Replaced by a newer connection" }]);
  assert.equal(again.role, "host");
});

test("hello rules: protocol version, role, key format and a full room", () => {
  const { join, send } = room();
  assert.equal(send(join(), { t: "state" }).close.code, 4400, "hello comes first");
  assert.equal(send(join(), { ...hostHello, v: 99 }).close.code, 4426);
  assert.equal(send(join(), { ...hostHello, key: "short" }).close.code, 4401);
  assert.equal(send(join(), { ...hostHello, role: "admin" }).close.code, 4400);
  assert.equal(send(join(), "not json").out[0].text.includes("bad_json"), true);
  for (let i = 0; i < R.LIMITS.maxViewers; i += 1) send(join(), viewerHello());
  assert.equal(send(join(), viewerHello()).close.code, 4004);
  assert.equal(send(join(), "x".repeat(R.LIMITS.maxMessageBytes + 1)).close.code, 1009);
});

test("viewer messages are cleaned, rate-limited and go to the host only", () => {
  const { join, send } = room();
  const host = join();
  send(host, hostHello);
  const viewer = join();
  send(viewer, viewerHello("  Bo\u0007b  ", "P1"));
  assert.equal(viewer.name, "Bo b");
  const said = msgs(send(viewer, { t: "say", text: "  clerk,\n  who owns   Boardwalk?  ", clerk: true }, 0));
  assert.deepEqual(said, [{ to: "host", t: "say", from: viewer.id, name: "Bo b", seat: "P1", text: "clerk, who owns Boardwalk?", live: false, clerk: true }]);
  assert.equal(msgs(send(viewer, { t: "say", text: "x".repeat(900) }, 0))[0].text.length, R.LIMITS.sayChars);
  assert.equal(msgs(send(viewer, { t: "roll" }, 0))[0].t, "roll");
  // A burst beyond the bucket is refused until it refills.
  let refused = 0;
  for (let i = 0; i < 10; i += 1) if (msgs(send(viewer, { t: "say", text: "spam" }, 0))[0].code === "slow_down") refused += 1;
  assert.ok(refused >= 5);
  assert.equal(msgs(send(viewer, { t: "say", text: "later" }, R.LIMITS.viewerRefillMs * 3))[0].t, "say");
  // Seats must look like player ids.
  assert.equal(msgs(send(viewer, { t: "seat", seat: "<script>" }, 99_999))[0].code, "bad_seat");
});

test("viewers cannot act as the host", () => {
  const { r, join, send } = room();
  send(join(), hostHello);
  const viewer = join();
  send(viewer, viewerHello());
  for (const t of ["state", "event", "kick", "end", "direct"]) assert.equal(msgs(send(viewer, { t, kind: "say", id: "p1" }, 1e6))[0].code, "bad_message", t);
  assert.equal(r.state, null);
  assert.equal(r.hostKey, KEY);
});

test("host tools: direct messages, kicks, ending, and viewers told when the host goes away", () => {
  const { r, join, send, leave } = room();
  const host = join();
  send(host, hostHello);
  const a = join(), b = join();
  send(a, viewerHello("A"));
  send(b, viewerHello("B"));
  assert.deepEqual(msgs(send(host, { t: "direct", to: a.id, body: { t: "notice", text: "hi" } })), [{ to: a.id, t: "notice", text: "hi" }]);
  assert.deepEqual(send(host, { t: "kick", id: b.id }).kick, [{ id: b.id, code: 4003, reason: "Removed by the host" }]);
  const gone = msgs(leave(host));
  assert.deepEqual(gone.map(m => [m.to, m.t]), [["all", "peers"], ["viewers", "host"]]);
  assert.equal(gone[1].online, false);
  const back = join();
  send(back, hostHello);
  const ended = send(back, { t: "end" });
  assert.equal(msgs(ended)[0].t, "ended");
  assert.equal(ended.close.code, 1000);
  assert.deepEqual(r, R.emptyRoom(), "ending forgets the state and the key");
});

test("room codes avoid look-alike characters; server addresses normalize", () => {
  for (let i = 0; i < 200; i += 1) {
    const code = newRoomCode();
    assert.ok(isRoomCode(code) && R.isRoomCode(code), code);
    assert.doesNotMatch(code, /[01ILO]/);
  }
  assert.equal(isRoomCode("abc123"), false);
  assert.equal(normalizeServer("boardroom.example.workers.dev"), "https://boardroom.example.workers.dev");
  assert.equal(normalizeServer("wss://relay.example.com/live/ABCDEF"), "https://relay.example.com");
  assert.equal(normalizeServer("http://192.168.1.5:8080/"), "http://192.168.1.5:8080");
  assert.throws(() => normalizeServer(""), /server address/);
  assert.throws(() => normalizeServer("ftp://x.example"), /http/);
  assert.deepEqual(liveUrls("https://relay.example.com", "ABCDEF"), { socket: "wss://relay.example.com/live/ABCDEF", link: "https://relay.example.com/?join=ABCDEF" });
  assert.equal(liveUrls("http://localhost:8080", "ABCDEF").socket, "ws://localhost:8080/live/ABCDEF");
});

test("live snapshots keep recent history and always fit under the relay's limit", () => {
  let g = E.createGame(["Sam", "Alex", "Priya"], { regulator: "off" });
  for (let i = 0; i < 120; i += 1) g = E.addNote(g, `note ${i}`);
  const snap = liveSnapshot(g);
  assert.equal(snap.ledger.length, 80);
  assert.equal(snap.ledger.at(-1).text, g.ledger.at(-1).text);
  assert.equal(g.ledger.length > 80, true, "the game itself is untouched");
  assert.doesNotThrow(() => E.importGame(snap), "a snapshot is a valid game for viewers");
  assert.equal(liveSnapshot(null), null);
  // A huge game is trimmed harder rather than dropped.
  const big = { ...g, ledger: Array.from({ length: 400 }, (_, i) => ({ ...g.ledger[0], seq: i + 1, text: "x".repeat(2000) })) };
  const text = stateMessage(big, { v: "2.2.0" }, 50_000);
  assert.ok(text && text.length <= 50_000);
  assert.equal(JSON.parse(text).game.ledger.length, 12);
});

test("narration reads new ledger entries, shortened for speech, and nothing across different games", () => {
  let g = E.createGame(["Sam", "Alex"], { regulator: "off" });
  const before = g;
  g = E.rollDice(g, 1, 2);
  g = E.buyProperty(g, "P1", "baltic");
  const lines = narration(before, g);
  assert.deepEqual(lines, ["Sam rolled 3.", "Sam landed on Baltic Avenue.", "Sam bought Baltic Avenue for $60."]);
  assert.deepEqual(narration(before, g, { max: 1 }), ["Sam bought Baltic Avenue for $60."]);
  assert.deepEqual(narration(g, E.createGame(["Sam", "Alex"])), []);
  assert.equal(spoken({ type: "roll", text: "Sam rolled 4 + 4 = 8 (doubles).", meta: { dice: [4, 4] } }), "Sam rolled 8, doubles.");
  assert.equal(spoken({ type: "turn", text: "Sam ended the turn. Alex is up — round 2 begins." }), "Alex is up. Round 2 begins.");
  assert.equal(spoken({ type: "turn", text: "Jo is up." }), "Jo is up.");
  assert.equal(spoken({ type: "rent", text: "Alex paid $4 rent on Baltic Avenue (base rent)." }), "Alex paid $4 rent on Baltic Avenue.");
});
