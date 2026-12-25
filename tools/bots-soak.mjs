/**
 * AI players (R-31) playing each other: whole games, as fast as the engine goes, to check that they finish,
 * keep every rule and every dollar, and that the levels rank as they should.
 *
 *   node tools/bots-soak.mjs            45 three-player games, one AI at each level, seats rotating
 *   GAMES=100 PLAYERS=4 node tools/bots-soak.mjs
 *
 * The host's part is played the way app.js plays it: regulator conditions get the house wording at once
 * (as with no AI key), and an auction closes as soon as no AI player will bid on it.
 */
import * as E from "../public/js/engine.js";
import * as B from "../public/js/bot.js";

const LEVELS = ["easy", "normal", "hard"];
const seeded = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** All the money in the game: it only moves, it is never made or lost. */
const total = s => s.players.reduce((sum, p) => sum + p.cash, 0) + s.pot + s.bank.cash - s.bank.emergency;

export function playGame(seed, { players = 3, rounds = 250, maxMoves = 25_000 } = {}) {
  const rng = seeded(seed * 7919 + 17);
  const names = Array.from({ length: players }, (_, i) => `Bot ${i + 1}`);
  const bots = names.map((_, i) => LEVELS[(i + seed) % LEVELS.length]);
  // The game id and secret seed the AI's tie-breaks, and the seed the table's draws: fixed ones make a run repeat exactly.
  let s = E.createGame(names, { bots, rng, seed, secret: seed });
  s = { ...structuredClone(s), id: `soak-${seed}` };
  const start = total(s);
  let avoid = [], seq = -1, perTurn = 0, turnKey = "", moves = 0;
  for (; moves < maxMoves && !s.ended && s.round <= rounds; moves += 1) {
    if (s.ledgerSeq !== seq) { avoid = []; seq = s.ledgerSeq; }
    const waiting = s.filings.find(f => f.status === "awaiting_condition");
    if (waiting) { s = E.setCondition(s, waiting.id, E.houseCondition(s, waiting)); continue; }
    const closable = B.closableAuctions(s)[0];
    if (closable) { s = E.closeAuction(s, closable.id); continue; }
    const pick = B.pickMove(s, { avoid });
    if (!pick) return { s, moves, problem: `no move in round ${s.round}` };
    if (pick.move.type === "stuck") return { s, moves, problem: `stuck in round ${s.round}: ${pick.move.why}` };
    const key = `${s.round}:${s.turn.playerId}`;
    if (key !== turnKey) { turnKey = key; perTurn = 0; }
    if ((perTurn += 1) > 200) return { s, moves, problem: `a turn of more than 200 moves (${key})` };
    try { s = B.applyBotMove(s, pick.botId, pick.move, rng); }
    catch (error) {
      if (!(error instanceof E.GameError)) return { s, moves, problem: `${pick.move.type} threw: ${error.stack}` };
      avoid.push(B.moveKey(pick.botId, pick.move));
      continue;
    }
    if (total(s) !== start) return { s, moves, problem: `${pick.move.type} changed the money in the game by ${total(s) - start}` };
  }
  try { E.importGame(E.exportGame(s)); } catch (error) { return { s, moves, problem: `the save doesn't reload: ${error.message}` }; }
  return { s, moves, problem: null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const games = Number(process.env.GAMES || 45), players = Number(process.env.PLAYERS || 3);
  const wins = Object.fromEntries(LEVELS.map(l => [l, 0]));
  const problems = [];
  let ended = 0, rounds = 0, moves = 0;
  const t0 = Date.now();
  for (let seed = 101; seed < 101 + games; seed += 1) {
    const { s, moves: m, problem } = playGame(seed, { players });
    if (problem) problems.push(`game ${seed}: ${problem}`);
    if (s.ended) { ended += 1; rounds += s.round; }
    moves += m;
    wins[s.players.find(p => p.id === E.standingsOf(s)[0].id).bot.level] += 1;
  }
  console.log(`${games} games of ${players} AI players in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${moves} moves`);
  console.log(`finished: ${ended}${ended ? `, in ${Math.round(rounds / ended)} rounds on average` : ""}`);
  console.log(`first place: ${LEVELS.map(l => `${l} ${wins[l]}`).join(", ")}`);
  console.log(problems.length ? `problems:\n  ${problems.join("\n  ")}` : "no problems");
  process.exitCode = problems.length ? 1 : 0;
}
