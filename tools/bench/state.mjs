// A realistic mid-game: Jo has just landed on Priya's Boardwalk.
const E = await import("../../public/js/engine.js");
const { applyActions } = await import("../../public/js/clerk.js");
export function midGame(joSquare = 39) {
  let s = E.createGame(["Sam", "Alex", "Priya", "Jo"], {});
  const steps = [
    [{ type: "buy", player: "P3", property: "boardwalk" }],
    [{ type: "buy", player: "P2", property: "park-place" }],
    [{ type: "buy", player: "P2", property: "reading-railroad" }],
    [{ type: "buy", player: "P1", property: "mediterranean" }],
    [{ type: "buy", player: "P1", property: "baltic" }],
    [{ type: "transfer", from: "P4", to: "POT", amount: 100, memo: "Income tax" }]
  ];
  for (const a of steps) { try { s = applyActions(s, a); } catch (e) { console.error("setup", JSON.stringify(a), e.message); } }
  // Jo's turn, rolled 4+5 from Short Line… set up position and turn directly.
  for (const [d1, d2] of [[1, 2], [2, 3], [4, 5]]) { try { s = applyActions(s, [{ type: "roll", d1, d2 }]); s = applyActions(s, [{ type: "end_turn" }]); } catch (e) { console.error("turn", e.message); break; } }
  try { s = applyActions(s, [{ type: "move_to", player: "P4", square: joSquare }]); } catch (e) { console.error("move", e.message); }
  return s;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const s = midGame();
  console.log("turn", s.turn.playerId, s.turn.landing, "round", s.round);
  console.log(s.players.map(p => `${p.id} ${p.name} $${p.cash} @${p.position}`).join(" | "));
  console.log(Object.entries(s.props).filter(([, p]) => p.owners.length).map(([id, p]) => `${id}:${p.owners.map(o => o.id)}`).join(" "), "pot", s.pot);
  console.log(s.ledger.slice(-6).map(e => e.text).join("\n"));
}
