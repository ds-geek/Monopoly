import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import * as R from "../public/js/remote.js";
import * as B from "../public/js/bot.js";
import { DEEDS, SQUARES } from "../public/js/board.js";

/*
 * AI players (R-31): seats the app plays, the bank's auctions of passed deeds, and the strategy in bot.js.
 */
const seeded = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const total = s => s.players.reduce((sum, p) => sum + p.cash, 0) + s.pot + s.bank.cash - s.bank.emergency;
const edit = (s, fn) => { const j = JSON.parse(E.exportGame(s)); fn(j); return E.importGame(JSON.stringify(j)); };
// A fixed game id: a bot's small personal taste for each deed comes from it, so tests see the same bot every run.
const game = (bots = [null, "normal", null, null], options = {}) => edit(E.createGame(["Sam", "Robo", "Priya", "Jo"], { regulator: "off", bots, ...options }), j => { j.id = "game-test"; j.seed = 1; j.secret = 1; });
const give = (s, id, ...props) => props.reduce((acc, p) => E.buyProperty(acc, id, p, 1), s);
const at = id => SQUARES.findIndex(sq => sq.id === id);
/** Put the current player (a bot or not) on a square with that landing open, as if just moved there. */
const landOn = (s, id) => E.moveTo(s, s.turn.playerId, at(id), { collectGo: false });
/** Make Robo (P2) the player whose turn it is, before rolling. */
const robosTurn = s => edit(s, j => { j.turn = { playerId: "P2", canRoll: true, rolled: false, doubles: 0, dice: null, landing: null }; });
const afterRoll = (s, dice = [2, 3]) => edit(s, j => { j.turn.canRoll = false; j.turn.rolled = true; j.turn.dice = dice; });

/* ------------------------------------------------------------------ seats ------------------------------------------------------------------ */

test("a game can seat AI players, add one late, and hand a seat to the AI and back", () => {
  let s = game([null, "hard", null, "easy"]);
  assert.equal(E.getPlayer(s, "P2").bot.level, "hard");
  assert.equal(E.getPlayer(s, "P1").bot, undefined);
  assert.ok(E.isBot(E.getPlayer(s, "P4")) && !E.isBot(E.getPlayer(s, "P3")));
  assert.match(s.ledger.at(-1).text, /The app plays Robo and Jo\./);
  assert.throws(() => game([null, "godlike"]), /easy, normal or hard/);
  // Setup rows left blank: an AI row takes a free AI name, never one already typed or given; a person's row "Player N".
  assert.deepEqual(B.seatNames(["Sam", "", "", "Byte Buffett", ""], ["", "normal", "hard", "", ""]), ["Sam", "Chip Carnegie", "Ada Assets", "Byte Buffett", "Player 5"]);
  assert.deepEqual(B.seatNames(["", ""], ["easy", "easy"]), ["Robo Rockefeller", "Byte Buffett"]);

  s = E.addPlayer(s, "Hal", { bot: "normal" });
  assert.equal(s.players.at(-1).bot.level, "normal");
  assert.match(s.ledger.at(-1).text, /Hal joined the game as an AI player \(normal\)/);

  s = E.setBot(s, "P1", "easy");
  assert.ok(E.isBot(E.getPlayer(s, "P1")));
  assert.match(s.ledger.at(-1).text, /The app's AI takes over Sam \(easy\)/);
  s = E.setBot(s, "P1", "hard");
  assert.match(s.ledger.at(-1).text, /The AI now plays Sam at hard/);
  s = E.setBot(s, "P1", null);
  assert.ok(!E.isBot(E.getPlayer(s, "P1")));
  assert.match(s.ledger.at(-1).text, /Sam is played by a person again/);
  const quiet = E.setBot(s, "P1", null);
  assert.equal(quiet.ledgerSeq, s.ledgerSeq, "no change, no entry");

  // Saves keep the seat, and a save with a made-up level is refused.
  assert.equal(E.importGame(E.exportGame(s)).players[1].bot.level, "hard");
  assert.throws(() => edit(s, j => { j.players[1].bot = { level: "god" }; }), /Invalid AI setting for Robo/);
  assert.throws(() => edit(s, j => { j.players[1].bot = { level: "hard", script: "x" }; }), /Invalid AI setting/);
  // A save from before AI players has none.
  assert.ok(edit(s, j => { for (const p of j.players) delete p.bot; }).players.every(p => !E.isBot(p)));
});

/* ------------------------------------------------------------------ the bank's auctions ------------------------------------------------------------------ */

test("a passed deed goes to the bank's auction: everyone bids, the winner pays the bank, no fee", () => {
  let s = E.rollDice(game([null, null, null, null]), 1, 2); // Sam on Baltic Avenue
  assert.equal(s.turn.landing.kind, "buy");
  const before = total(s), bank = s.bank.cash;
  s = R.playMove(s, "P1", { type: "auction_landing" });
  const a = E.openAuctions(s)[0];
  assert.equal(a.sellerId, E.BANK);
  assert.equal(E.auctionFee(a), 0);
  assert.equal(s.turn.landing.done, true);
  assert.equal(s.turn.landing.outcome, "up for auction");
  assert.match(s.ledger.at(-1).text, /Sam passed on Baltic Avenue: the bank puts it up for a public auction/);
  assert.throws(() => E.buyProperty(s, "P2", "baltic"), /up for auction/);
  assert.throws(() => E.recordAuction(s, "baltic", "P2", 30), /up for auction/);
  assert.throws(() => E.openAuction(s, { sellerId: E.BANK, propertyId: "baltic" }), /already up for auction/);
  // The lander may bid too; devices can't close the bank's auction, the host can.
  s = E.placeBid(s, a.id, "P1", 20);
  s = E.placeBid(s, a.id, "P3", 45);
  assert.throws(() => R.playMove(s, "P3", { type: "close_auction", auction: a.id }), /The host closes the bank's auctions/);
  assert.throws(() => E.cancelAuction(s, a.id), /can't be called off/);
  s = E.endTurn(s);
  s = E.closeAuction(s, a.id);
  assert.deepEqual(s.props.baltic.owners, [{ id: "P3", pct: 100 }]);
  assert.equal(s.bank.cash, bank + 45);
  assert.equal(total(s), before);
  assert.match(s.ledger.at(-1).text, /Priya won Baltic Avenue for \$45 at the bank's public auction \(list price \$60\)/);
  assert.equal(s.auctions[0].fee, 0);
});

test("a bank auction nobody bids on leaves the deed with the bank; landing on it meanwhile settles nothing", () => {
  let s = E.rollDice(game([null, null, null, null]), 1, 2);
  s = E.openAuction(s, { sellerId: E.BANK, propertyId: "baltic", mode: "silent" });
  const a = E.openAuctions(s)[0];
  s = E.endTurn(s);
  s = E.rollDice(s, 1, 2); // Robo lands on Baltic while it's up for auction
  assert.equal(s.turn.landing.kind, "auction");
  assert.equal(s.turn.landing.done, true);
  s = E.closeAuction(s, a.id);
  assert.deepEqual(s.props.baltic.owners, []);
  assert.match(s.ledger.at(-1).text, /didn't sell \(no bids\): it stays with the bank/);
  // Owned deeds go only through their owner's auction.
  assert.throws(() => E.openAuction(give(s, "P1", "boardwalk"), { sellerId: E.BANK, propertyId: "boardwalk" }), /only its owner/);
  // The host may call off a bank auction before any bid.
  let t = E.openAuction(s, { sellerId: E.BANK, propertyId: "baltic" });
  t = E.cancelAuction(t, E.openAuctions(t)[0].id);
  assert.match(t.ledger.at(-1).text, /The bank called off the auction for Baltic Avenue/);
});

/* ------------------------------------------------------------------ the turn ------------------------------------------------------------------ */

test("a bot rolls, buys what it can afford with a cushion, and auctions what it can't", () => {
  let s = robosTurn(game());
  assert.deepEqual(B.nextMove(s, "P2"), { type: "roll" });
  assert.equal(B.nextMove(s, "P1"), null, "a person's seat gets no moves");
  s = landOn(afterRoll(s), "baltic");
  assert.equal(B.nextMove(s, "P2").type, "buy_landing");
  // Short of cash: the bank auctions it, and the bot may still bid low.
  const poor = edit(s, j => { j.players[1].cash = 100; });
  assert.deepEqual(B.nextMove(poor, "P2"), { type: "auction_landing" });
  let p = B.applyBotMove(poor, "P2", B.nextMove(poor, "P2"));
  assert.equal(E.openAuctions(p)[0].sellerId, E.BANK);
  // After the square: end the turn.
  s = B.applyBotMove(s, "P2", B.nextMove(s, "P2"));
  assert.deepEqual(s.props.baltic.owners, [{ id: "P2", pct: 100 }]);
  assert.deepEqual(B.nextMove(s, "P2"), { type: "end_turn" });
});

test("a bot pays rent, raises cash when short (shares, mortgages, a loan, buildings), and goes bankrupt only when nothing is left", () => {
  // Sam owns Boardwalk with a hotel ($2000); Robo lands there.
  let s = give(game(), "P1", "park-place", "boardwalk");
  s = edit(s, j => { j.props["park-place"].buildings = 4; j.props.boardwalk.buildings = 5; j.supply.houses = 28; j.supply.hotels = 11; });
  s = landOn(afterRoll(robosTurn(s)), "boardwalk");
  assert.equal(s.turn.landing.kind, "rent");
  assert.deepEqual(B.nextMove(s, "P2"), { type: "take_loan", amount: 500 }, "nothing to sell: borrow the $500 it's short");
  // With deeds and shares to sell, the shares go first, then loose deeds.
  let t = give(s, "P2", "baltic", "reading-railroad");
  t = E.buyShares(t, "P2", "P3", 300);
  assert.equal(B.nextMove(t, "P2").type, "sell_shares");
  t = E.sellShares(t, "P2", "P3", E.holding(t, "P3", "P2"));
  assert.deepEqual(B.nextMove(t, "P2"), { type: "mortgage", property: "baltic" }, "then the cheapest loose deed");
  // Rich enough: pay.
  const rich = edit(s, j => { j.players[1].cash = 2500; j.bank.cash -= 1000; });
  assert.deepEqual(B.nextMove(rich, "P2"), { type: "pay_rent" });
  // Nothing to raise and the bank won't lend: bankrupt, to the owner.
  const broke = edit(s, j => { j.bank.emergency = 1; });
  const m = B.nextMove(broke, "P2");
  assert.equal(m.type, "bankrupt");
  assert.equal(m.to, "P1");
  const out = B.applyBotMove(broke, "P2", m);
  assert.equal(E.getPlayer(out, "P2").out, "bankrupt");
  assert.equal(total(out), total(broke));
  assert.match(B.describe(broke, "P2", m), /Robo can't raise the \$2,000 rent on Boardwalk and goes bankrupt to Sam/);
});

test("in Jail a bot pays early in the game and sits tight late; it draws cards from the app's deck", () => {
  let s = edit(robosTurn(game()), j => { j.players[1].inJail = true; j.players[1].position = 10; });
  assert.deepEqual(B.nextMove(s, "P2"), { type: "pay_bail" });
  const late = edit(s, j => { for (const d of DEEDS) j.props[d.id].owners = [{ id: "P3", pct: 100 }]; });
  assert.deepEqual(B.nextMove(late, "P2"), { type: "roll" });
  const carded = edit(s, j => { j.players[1].jailCards = 1; });
  assert.deepEqual(B.nextMove(carded, "P2"), { type: "use_jail_card" });
  const easy = edit(s, j => { j.players[1].bot = { level: "easy" }; j.players[1].cash = 200; });
  assert.deepEqual(B.nextMove(easy, "P2"), { type: "roll" }, "an easy bot keeps its cash");
  const card = landOn(afterRoll(robosTurn(game())), "chance-1");
  assert.deepEqual(B.nextMove(card, "P2"), { type: "draw_card" });
});

test("a bot builds evenly on a full set it owns, keeping its cushion, and not on a mortgaged group", () => {
  let s = afterRoll(robosTurn(give(game(), "P2", "mediterranean", "baltic")));
  const m = B.nextMove(s, "P2");
  assert.equal(m.type, "build");
  s = B.applyBotMove(s, "P2", m);
  const next = B.nextMove(s, "P2");
  assert.equal(next.type, "build");
  assert.notEqual(next.property, m.property, "even building: the other street next");
  const thin = edit(s, j => { j.players[1].cash = 150; });
  assert.deepEqual(B.nextMove(thin, "P2"), { type: "end_turn" });
  const mortgaged = E.setMortgage(afterRoll(robosTurn(give(game(), "P2", "mediterranean", "baltic"))), "baltic", true);
  assert.notEqual(B.nextMove(mortgaged, "P2").type, "build");
});

/* ------------------------------------------------------------------ any time ------------------------------------------------------------------ */

test("a bot bids up to what a deed is worth to it, never against itself, and seals one bid in silence", () => {
  let s = E.rollDice(game(), 1, 2); // Sam on Baltic
  s = R.playMove(s, "P1", { type: "auction_landing" });
  const a = E.openAuctions(s)[0];
  const first = B.nextMove(s, "P2");
  assert.equal(first.type, "bid");
  assert.equal(first.auction, a.id);
  s = B.applyBotMove(s, "P2", first);
  assert.equal(B.nextMove(s, "P2"), null, "already the high bidder");
  s = E.placeBid(s, a.id, "P3", 500);
  assert.equal(B.nextMove(s, "P2"), null, "$500 is more than Baltic is worth to it");
  let silent = E.rollDice(game(), 1, 2);
  silent = E.openAuction(silent, { sellerId: E.BANK, propertyId: "baltic", mode: "silent" });
  const sealed = B.nextMove(silent, "P2");
  assert.equal(sealed.type, "bid");
  silent = B.applyBotMove(silent, "P2", sealed);
  assert.equal(B.nextMove(silent, "P2"), null, "one sealed bid");
});

test("a bot signs a good trade, declines a poor one with what it wants, and won't sign written terms", () => {
  let s = give(game(), "P2", "boardwalk");
  const offer = (amount, terms = "") => E.fileTrade(s, { proposerId: "P1", counterpartyId: "P2", terms, gives: { P1: [{ type: "cash", amount }], P2: [{ type: "property", propertyId: "boardwalk", pct: 100 }] } }, () => 0.01);
  const good = offer(700);
  assert.deepEqual(B.nextMove(good, "P2"), { type: "sign", filing: good.filings[0].id, say: "signed" });
  const poor = offer(300);
  const no = B.nextMove(poor, "P2");
  assert.equal(no.type, "withdraw");
  assert.match(no.why, /it wants about \$\d+ more/);
  assert.match(B.describe(poor, "P2", no), /Robo declines Sam ⇄ Robo: it wants about/);
  const after = B.applyBotMove(poor, "P2", no);
  assert.equal(after.filings[0].status, "withdrawn");
  // Written terms are the host's to sign or withdraw: the AI leaves them alone rather than kill the deal.
  const worded = offer(900, "Robo also never charges Sam rent");
  assert.equal(B.nextMove(worded, "P2"), null);
  assert.equal(B.botCanJudge(worded.filings[0]), false);
});

test("a bot one deed short of a set offers a price the holder's own valuation accepts", () => {
  // Robo holds two oranges; Priya, another bot, holds the third.
  let s = give(game([null, "normal", "normal", null]), "P2", "st-james", "tennessee");
  s = give(s, "P3", "new-york");
  s = afterRoll(robosTurn(s));
  const m = B.nextMove(s, "P2");
  assert.equal(m.type, "offer_trade");
  assert.equal(m.to, "P3");
  assert.deepEqual(m.properties, ["new-york"]);
  s = B.applyBotMove(s, "P2", m, () => 0.01);
  const f = s.filings[0];
  assert.equal(f.status, "awaiting_signatures");
  assert.match(f.title, /^Robo: .* for New York Avenue$/);
  assert.equal(B.nextMove(s, "P3").type, "sign", "Priya's own valuation says yes");
  assert.ok(f.signatures.P2, "filing it is Robo's signature");
  assert.notEqual(B.nextMove(s, "P2").type, "offer_trade", "one open offer at a time");
});

test("a bot signs its own offer again once the regulator adds a condition it can live with", () => {
  let s = give(game([null, "hard", "normal", null], { regulator: "classic" }), "P2", "st-james", "tennessee");
  s = give(s, "P3", "new-york");
  s = afterRoll(robosTurn(s));
  const m = B.nextMove(s, "P2");
  assert.equal(m.type, "offer_trade");
  s = B.applyBotMove(s, "P2", m, () => 0.3); // conditional in Classic
  let f = s.filings[0];
  assert.equal(f.status, "awaiting_condition");
  s = E.setCondition(s, f.id, E.houseCondition(s, f));
  f = s.filings[0];
  assert.deepEqual(f.signatures, {}, "a condition clears the signatures");
  assert.deepEqual(B.nextMove(s, "P2"), { type: "sign", filing: f.id, say: "signed" }, "its own offer, still a gain after the condition");
});

test("a hard bot raises enough to buy the deed that completes its set, without mortgaging that set", () => {
  let s = give(game([null, "hard", null, null]), "P2", "st-james", "tennessee", "boardwalk");
  s = afterRoll(robosTurn(s));
  s = E.moveTo(s, "P2", 19, { collectGo: false }); // New York Avenue, for sale
  s = edit(s, j => { j.players[1].cash = 210; });
  assert.equal(s.turn.landing.kind, "buy");
  const raise = B.nextMove(s, "P2");
  assert.deepEqual(raise, { type: "mortgage", property: "boardwalk" }, "cash in hand covers the price, not the cushion: raise first");
  s = B.applyBotMove(s, "P2", raise);
  assert.equal(B.nextMove(s, "P2").type, "buy_landing");
});

test("a bot uses its Get Out of Jail Free card rather than pay bail on the third try", () => {
  let s = edit(robosTurn(game()), j => {
    Object.assign(j.players[1], { inJail: true, jailTries: 2, jailCards: 1, position: 10 });
    for (const d of DEEDS.slice(0, 22)) j.props[d.id].owners = [{ id: "P3", pct: 100 }]; // late: few deeds left to buy
  });
  assert.equal(B.nextMove(s, "P2").type, "use_jail_card");
  s = edit(s, j => { j.players[1].jailTries = 0; });
  assert.equal(B.nextMove(s, "P2").type, "roll", "earlier, Jail is a safe place to wait");
});

test("a rent-free pass on a shared deed still leaves the other owner's rent, raised if need be", () => {
  let s = edit(give(game(), "P2", "baltic"), j => {
    j.props.boardwalk.owners = [{ id: "P3", pct: 50 }, { id: "P4", pct: 50 }];
    j.passes.push({ id: "pass-1", holderId: "P2", grantorId: "P3", untilRound: 9, filingId: "F9", used: false, usedRound: null });
  });
  s = afterRoll(robosTurn(s));
  s = E.moveTo(s, "P2", 39, { collectGo: false });
  s = edit(s, j => { j.players[1].cash = 5; });
  assert.equal(s.turn.landing.kind, "rent");
  assert.deepEqual(B.nextMove(s, "P2"), { type: "mortgage", property: "baltic" }, "$25 to Jo is still due");
  s = B.applyBotMove(s, "P2", B.nextMove(s, "P2"));
  assert.deepEqual(B.nextMove(s, "P2"), { type: "pay_rent", pass: "pass-1" });
  s = B.applyBotMove(s, "P2", B.nextMove(s, "P2"));
  assert.equal(E.getPlayer(s, "P4").cash, 1525);
  assert.equal(E.getPlayer(s, "P3").cash, 1500);
});

/* ------------------------------------------------------------------ whole games ------------------------------------------------------------------ */

/** Play a table of bots (and a few random people's moves) the way the host's autopilot does. */
function playTable(seed, { players, people = 0, maxMoves, dealt = false }) {
  const rng = seeded(seed * 7919 + 17);
  const levels = ["easy", "normal", "hard"];
  const names = Array.from({ length: players }, (_, i) => `Seat ${i + 1}`);
  let s = E.createGame(names, { bots: names.map((_, i) => (i < people ? null : levels[(seed + i) % 3])), regulator: ["classic", "relaxed", "off"][seed % 3], startingCash: dealt ? 1000 : 1500, rng });
  if (dealt) {
    // Mid-game: every colour group dealt out whole, round the table, so rents bite from the start.
    s = edit(s, j => {
      [...new Set(DEEDS.map(d => d.group))].forEach((group, i) => {
        for (const d of DEEDS.filter(x => x.group === group)) j.props[d.id].owners = [{ id: j.players[i % j.players.length].id, pct: 100 }];
      });
    });
  }
  const start = total(s);
  const problems = [];
  let avoid = [], seq = -1, perTurn = 0, turnKey = "", closed = 0;
  for (let n = 0; n < maxMoves && !s.ended && !problems.length; n += 1) {
    if (s.ledgerSeq !== seq) { avoid = []; seq = s.ledgerSeq; }
    const cur = E.currentPlayer(s);
    if (!E.isBot(cur)) {
      // A person's turn: roll, settle the square plainly, and end it.
      const l = s.turn.landing;
      const move = l && !l.done ? { buy: { type: rng() < 0.5 ? "buy_landing" : "auction_landing" }, rent: { type: "pay_rent" }, tax: { type: "pay_tax" }, card: { type: "draw_card" }, parking: { type: "collect_pot" } }[l.kind]
        : s.turn.canRoll ? { type: "roll" } : { type: "end_turn", force: true };
      try { s = R.playMove(s, cur.id, move, { rng }); } catch (error) {
        if (!(error instanceof E.GameError)) { problems.push(`a person's ${move.type} threw ${error.message}`); break; }
        s = E.declareBankruptcy(s, cur.id, E.BANK, rng);
      }
      continue;
    }
    const key = `${s.round}:${cur.id}`;
    if (key !== turnKey) { turnKey = key; perTurn = 0; }
    if ((perTurn += 1) > 150) { problems.push(`over 150 moves in one turn (seed ${seed}, ${key})`); break; }
    // The host words a regulator's condition at once (the house wording, with no AI key), and closes an
    // auction no bot will bid on (in the app, after a pause for people to bid).
    const waiting = s.filings.find(f => f.status === "awaiting_condition");
    if (waiting) { s = E.setCondition(s, waiting.id, E.houseCondition(s, waiting)); continue; }
    const closable = B.closableAuctions(s)[0];
    if (closable) { s = E.closeAuction(s, closable.id); closed += 1; continue; }
    const pick = B.pickMove(s, { avoid });
    if (!pick) { problems.push(`no move on a bot's turn (seed ${seed})`); break; }
    if (pick.move.type === "stuck") { problems.push(`stuck: ${pick.move.why} (seed ${seed})`); break; }
    if (!B.HOST_MOVES.has(pick.move.type)) {
      try { R.authorize(s, pick.botId, R.normalizeMove(pick.move), { roll: true }); } catch (error) { problems.push(`an unauthorized ${pick.move.type}: ${error.message}`); }
    }
    try { s = B.applyBotMove(s, pick.botId, pick.move, rng); } catch (error) {
      if (!(error instanceof E.GameError)) { problems.push(`${pick.move.type} threw ${error.stack}`); break; }
      avoid.push(B.moveKey(pick.botId, pick.move));
    }
    if (total(s) !== start) problems.push(`money changed by ${total(s) - start} after ${pick.move.type} (seed ${seed})`);
  }
  try { E.importGame(E.exportGame(s)); } catch (error) { problems.push(`the save doesn't reload: ${error.message}`); }
  return { s, problems, closed };
}

test("tables of AI players, alone or with people, play on without breaking a rule or losing a dollar", () => {
  const problems = [];
  let ended = 0, rounds = 0, auctions = 0;
  for (const [seed, players, people, dealt] of [[1, 2, 0, false], [2, 3, 0, true], [3, 4, 1, true], [4, 5, 0, false], [5, 8, 2, true], [6, 3, 1, true]]) {
    const { s, problems: found, closed } = playTable(seed, { players, people, dealt, maxMoves: 600 });
    problems.push(...found);
    if (s.ended) ended += 1;
    rounds += s.round;
    auctions += closed;
    for (const a of E.openAuctions(s)) if (a.sellerId === E.BANK && a.round < s.round - 1) problems.push(`a bank auction left open since round ${a.round} (seed ${seed})`);
  }
  assert.deepEqual(problems.slice(0, 5), []);
  assert.ok(rounds > 6 * 12, `the games move along (${rounds} rounds in all)`);
  assert.ok(ended >= 1, "and some of them end");
  assert.ok(auctions >= 1, "passed deeds are auctioned and the auctions close");
});
