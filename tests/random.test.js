import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../public/js/engine.js";
import * as R from "../public/js/remote.js";
import * as B from "../public/js/bot.js";
import { DEEDS } from "../public/js/board.js";

/*
 * Random games, played hard: every action the table or a device can take, often at the wrong time, from
 * 2 to 8 players, with colour sets and shared deeds already out in some games. After every step the money
 * must still add up, nothing may throw anything but a rule error, saves must reload, and a device move may
 * never take anything from another player. Seats go to the app's AI and back, and the AI plays its moves
 * in the middle of all this: they must always be moves its seat may make.
 */
const seeded = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const total = s => s.players.reduce((sum, p) => sum + p.cash, 0) + s.pot + s.bank.cash - s.bank.emergency;
const holdings = (s, id) => ({
  cash: E.getPlayer(s, id).cash, jail: E.getPlayer(s, id).jailCards,
  deeds: DEEDS.map(d => s.props[d.id].owners.find(o => o.id === id)?.pct || 0),
  shares: Object.values(s.stocks).map(st => st.holdings[id] || 0)
});
const lost = (a, b) => b.cash < a.cash || b.jail < a.jail || b.deeds.some((v, i) => v < a.deeds[i] - 1e-9) || b.shares.some((v, i) => v < a.shares[i]);
// Device moves that may change only the sender's own things: anyone else can only gain.
const OWN_ONLY = new Set(["roll", "buy_landing", "pass", "auction_landing", "pay_rent", "pay_tax", "collect_pot", "pay_bail", "use_jail_card", "buy_shares", "sell_shares",
  "take_loan", "repay_loan", "mortgage", "unmortgage", "build", "sell_building", "start_auction", "bid", "cancel_auction", "withdraw", "vote", "pay_due", "pay", "card_read"]);

function playRandomGame(seed, steps) {
  const rng = seeded(seed * 7919 + 13);
  const pick = list => list[Math.floor(rng() * list.length)];
  const problems = [];
  let s = E.createGame(Array.from({ length: 2 + Math.floor(rng() * 7) }, (_, i) => `Player ${i + 1}`), {
    regulator: pick(["classic", "relaxed", "off"]), freeParking: rng() < 0.85, potShare: pick([1, 0.5, 0.25]),
    jackpotTax: rng() < 0.7, breakingNews: rng() < 0.7, startingCash: pick([1000, 1500, 2500])
  });
  if (rng() < 0.6) {
    // Deeds already out: whole colour sets, some shared 60/40 with the same stakes across the group.
    const j = JSON.parse(E.exportGame(s));
    for (const group of new Set(DEEDS.map(d => d.group))) {
      const r = rng(), a = pick(j.players).id, b = pick(j.players.filter(x => x.id !== a)).id;
      const owners = r < 0.25 ? [] : r < 0.7 ? [{ id: a, pct: 100 }] : [{ id: a, pct: 60 }, { id: b, pct: 40 }];
      for (const d of DEEDS.filter(x => x.group === group)) j.props[d.id].owners = owners.map(o => ({ ...o }));
    }
    s = E.importGame(JSON.stringify(j));
  }
  const start = total(s);
  const run = (label, fn) => {
    try { s = fn(s); return true; } catch (error) {
      if (!(error instanceof E.GameError)) problems.push(`${label} threw ${error.message}`);
      return false;
    }
  };
  for (let step = 0; step < steps && !s.ended && problems.length === 0; step += 1) {
    const active = E.activePlayers(s), cur = E.currentPlayer(s), p = pick(active);
    const other = pick(active.filter(x => x.id !== p.id)) || p;
    const own = DEEDS.filter(d => s.props[d.id].owners.some(o => o.id === p.id)).map(d => d.id);
    const t = s.turn, l = t.landing, r = rng();
    if (r < 0.45) {
      // The turn: settle the square, get out of Jail, roll, or end the turn.
      if (l && !l.done) {
        if (l.kind === "buy") run("buy", x => (rng() < 0.6 ? E.buyProperty(x, cur.id, l.propertyId) : E.recordAuction(x, l.propertyId, pick(active).id, 1 + Math.floor(rng() * 300))));
        else if (l.kind === "rent") { if (!run("rent", x => E.payLandingRent(x))) run("waive", x => E.waiveLanding(x, "short")); }
        else if (l.kind === "tax") { if (!run("tax", x => E.payLandingTax(x))) run("waive", x => E.waiveLanding(x, "short")); }
        else if (l.kind === "parking") run("collect", x => E.collectPot(x, cur.id));
        else if (l.kind === "card" && !run("draw", x => E.drawCard(x, rng))) problems.push("a card square refused a draw");
      } else if (cur.inJail && t.canRoll && rng() < 0.4) run("jail", x => (cur.jailCards && rng() < 0.5 ? E.useJailCard(x, cur.id) : E.payBail(x, cur.id)));
      else if (t.canRoll) { const [a, b] = E.rollTwoDice(rng); run("roll", x => E.rollDice(x, a, b)); }
      else run("end turn", x => E.endTurn(x, rng));
    } else if (r < 0.75) {
      // Anyone, any time: the market, auctions, deeds, the bank, deals, bills.
      const r2 = rng(), auctions = E.openAuctions(s), held = Object.keys(s.stocks).filter(c => c !== p.id && (s.stocks[c].holdings[p.id] || 0) > 0);
      const f = pick(s.filings.filter(E.isOpenFiling));
      if (r2 < 0.08) run("buy shares", x => E.buyShares(x, p.id, pick(Object.keys(x.stocks)), 1 + Math.floor(rng() * 400)));
      else if (r2 < 0.14 && held.length) { const c = pick(held); run("sell shares", x => E.sellShares(x, p.id, c, 1 + Math.floor(rng() * x.stocks[c].holdings[p.id]))); }
      else if (r2 < 0.2 && own.length) run("auction", x => E.openAuction(x, { sellerId: p.id, propertyId: pick(own), mode: pick(["public", "silent"]), reserve: pick([0, 50, 200]) }));
      else if (r2 < 0.32 && auctions.length) { const a = pick(auctions); run("bid", x => E.placeBid(x, a.id, p.id, 1 + Math.floor(rng() * 400))); }
      else if (r2 < 0.38 && auctions.length) { const a = pick(auctions); run("close auction", x => (rng() < 0.85 ? E.closeAuction(x, a.id) : E.cancelAuction(x, a.id, a.sellerId))); }
      else if (r2 < 0.44 && own.length) { const id = pick(own); run("mortgage", x => E.setMortgage(x, id, !x.props[id].mortgaged)); }
      else if (r2 < 0.52 && own.length) run("build", x => E.changeBuildings(x, pick(own), rng() < 0.7 ? 1 : -1));
      else if (r2 < 0.56) run("loan", x => E.takeLoan(x, p.id, pick([50, 300, 500])));
      else if (r2 < 0.6 && E.openLoans(s, p.id).length) run("repay", x => E.repayLoan(x, E.openLoans(x, p.id)[0].id));
      else if (r2 < 0.64 && E.openDues(s, p.id).length) run("pay bill", x => E.payDue(x, E.openDues(x, p.id)[0].id));
      else if (r2 < 0.7) run("transfer", x => E.transfer(x, p.id, pick([other.id, E.BANK, E.POT]), 1 + Math.floor(rng() * 100)));
      else if (r2 < 0.8) {
        const gives = { [p.id]: [], [other.id]: [{ type: "cash", amount: 10 + Math.floor(rng() * 300) }] };
        if (own.length && rng() < 0.7) gives[p.id].push({ type: "property", propertyId: pick(own), pct: pick([100, 50, 33.33]) });
        if (rng() < 0.3) gives[p.id].push({ type: "shares", companyId: p.id, shares: 5, issue: true });
        if (!gives[p.id].length) gives[p.id].push({ type: "cash", amount: 5 });
        run("trade", x => E.fileTrade(x, { proposerId: p.id, counterpartyId: other.id, title: "A deal", gives }, rng));
      } else if (r2 < 0.88 && f) {
        const c = pick(Object.keys(f.votes || {}));
        if (rng() < 0.6) run("sign", x => E.signFiling(x, f.id, pick(f.parties)));
        else if (c && rng() < 0.6) run("vote", x => E.castVote(x, f.id, c, pick(Object.keys(f.votes[c].snapshot)), rng() < 0.7 ? "yes" : "no"));
        else run("withdraw", x => E.withdrawFiling(x, f.id, pick(f.parties)));
      } else if (r2 < 0.9) run("pot share", x => E.setPotShare(x, pick([1, 0.5, 0.25])));
      else if (r2 < 0.91 && s.players.length < E.MAX_PLAYERS) run("late arrival", x => E.addPlayer(x, `Late ${step}`));
      else if (r2 < 0.92 && p.cash < 100 && active.length > 2) run("bankrupt", x => E.declareBankruptcy(x, p.id, rng() < 0.5 ? E.BANK : other.id, rng));
      else if (r2 < 0.94 && s.lastMoves && !s.lastMoves.reacted) run("analysts", x => E.marketReaction(x, x.lastMoves.round, x.lastMoves.moves.map(m => ({ companyId: m.companyId, score: rng() * 2 - 1 }))));
      else if (r2 < 0.95) run("news", x => E.breakingNews(x, rng));
      else if (r2 < 0.96) run("ai seat", x => E.setBot(x, p.id, pick([null, "easy", "normal", "hard"])));
      else if (r2 < 0.965) { const free = DEEDS.filter(d => !s.props[d.id].owners.length); if (free.length) run("bank auction", x => E.openAuction(x, { sellerId: E.BANK, propertyId: pick(free).id, mode: pick(["public", "silent"]) })); }
      else if (r2 < 0.99) {
        // The AI's move, as the host's autopilot would play it.
        const next = B.pickMove(s), closable = B.closableAuctions(s)[0];
        if (closable && rng() < 0.5) run("close bank auction", x => E.closeAuction(x, closable.id));
        else if (next && next.move.type !== "stuck") {
          if (!B.HOST_MOVES.has(next.move.type)) { try { R.authorize(s, next.botId, R.normalizeMove(next.move), { roll: true }); } catch (error) { problems.push(`the AI chose a move its seat can't make: ${next.move.type} (${error.message}, seed ${seed})`); } }
          run(`ai ${next.move.type}`, x => B.applyBotMove(x, next.botId, next.move, rng));
        }
      }
      else run("undo", x => E.restore(x, E.snapshot(x), "a step"));
    } else {
      // A device move: often nonsense, often from the wrong seat.
      const seat = rng() < 0.6 ? cur.id : p.id;
      const raw = pick([
        { type: "roll" }, { type: "roll", d1: 1 + Math.floor(rng() * 6), d2: 1 + Math.floor(rng() * 6) }, { type: "buy_landing" }, { type: "pass" },
        { type: "pay_rent" }, { type: "pay_tax" }, { type: "collect_pot" }, { type: "draw_card" }, { type: "card_read" }, { type: "pay_bail" }, { type: "use_jail_card" },
        { type: "card", kind: pick(["collect", "pay", "collect_each", "pay_each", "move_to", "go_to_jail", "jail_card", "repairs", "back_three"]), amount: pick([10, 50, 200, 5000]), square: Math.floor(rng() * 40), perHouse: 25, perHotel: 100 },
        { type: "end_turn" }, { type: "end_turn", force: true }, { type: "auction_landing" },
        { type: "buy_shares", company: pick(Object.keys(s.stocks)), amount: 1 + Math.floor(rng() * 300) }, { type: "sell_shares", company: pick(Object.keys(s.stocks)), shares: 1 + Math.floor(rng() * 20) },
        { type: "take_loan", amount: pick([50, 500, 5000]) }, { type: "repay_loan", loan: pick(s.loans)?.id || "x" },
        { type: pick(["mortgage", "unmortgage", "build", "sell_building", "start_auction"]), property: own.length && rng() < 0.7 ? pick(own) : pick(DEEDS).id, mode: pick(["public", "silent"]) },
        { type: "bid", auction: pick(s.auctions)?.id || "x", amount: 1 + Math.floor(rng() * 300) }, { type: pick(["close_auction", "cancel_auction"]), auction: pick(s.auctions)?.id || "x" },
        { type: pick(["sign", "withdraw", "vote"]), filing: pick(s.filings)?.id || "x", choice: pick(["yes", "no"]) }, { type: "pay_due", due: pick(s.dues)?.id || "x" },
        { type: "pay", to: pick([other.id, E.BANK, E.POT, seat, "P99"]), amount: 1 + Math.floor(rng() * 200) }, { type: "set_cash", amount: 1e6 }, null
      ]);
      const before = E.activePlayers(s).filter(x => x.id !== seat).map(x => [x.id, holdings(s, x.id)]);
      const ok = run(`device ${raw?.type}`, x => R.playMove(x, seat, raw, { roll: rng() < 0.8, rng }));
      // Rent under a breaking-news tariff makes its owner pay the bank: that's the rule, not the device.
      if (ok && OWN_ONLY.has(raw.type) && !(raw.type === "pay_rent" && E.activeEvents(s).some(e => e.kind === "tariff"))) {
        for (const [id, a] of before) if (E.isActive(E.getPlayer(s, id)) && lost(a, holdings(s, id))) problems.push(`a device's ${raw.type} took from ${id} (seed ${seed}, step ${step})`);
      }
      if (raw?.type === "card" && raw.amount > R.CARD_LIMITS[raw.kind] && !R.needsHost(s, seat, R.normalizeMove(raw))) problems.push(`an oversized ${raw.kind} card skipped the host`);
    }
    if (total(s) !== start) problems.push(`money changed by ${total(s) - start} (seed ${seed}, step ${step})`);
    if (step % 60 === 0) { try { E.importGame(E.exportGame(s)); } catch (error) { problems.push(`the save doesn't reload: ${error.message}`); } }
    for (const a of E.openAuctions(s)) {
      const owners = s.props[a.propertyId].owners;
      if (a.sellerId === E.BANK ? owners.length : !owners.some(o => o.id === a.sellerId)) problems.push(`an open auction for a deed its seller no longer owns (seed ${seed})`);
    }
  }
  return problems;
}

test("random games keep the money, the deeds and the device rules intact", () => {
  const problems = [];
  for (let seed = 1; seed <= 16; seed += 1) problems.push(...playRandomGame(seed, 300));
  assert.deepEqual(problems.slice(0, 5), []);
});
