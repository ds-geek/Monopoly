/**
 * Spoken narration: the new ledger entries worth hearing, as short sentences. The host reads them
 * aloud when "Announce table events" is on; viewers work out the same lines from the snapshots
 * they receive, so narration costs nothing extra on the wire.
 */
const SPOKEN = new Set([
  "roll", "move", "purchase", "rent", "jail", "bail", "auction", "bankrupt", "game_over", "jackpot", "merger",
  "settled", "player_joined", "ruling", "turn", "tax_square", "tax_day", "divestiture", "delinquent", "card", "go",
  "breaking", "tariff", "levy", "condition", "shares", "card_drawn", "auction_open", "auction_closed", "bid"
]);

/** One ledger entry as speech: parentheses dropped, rolls and turn changes shortened. */
export function spoken(entry) {
  const text = String(entry?.text || "").replace(/\s*\([^)]*\)/g, "").replace(/\s*→\s*/g, " to ").replace(/\s+/g, " ").trim();
  if (entry?.type === "roll" && Array.isArray(entry.meta?.dice)) {
    const [a, b] = entry.meta.dice;
    const name = text.split(" rolled ")[0];
    return `${name} rolled ${a + b}${a === b ? ", doubles" : ""}.`;
  }
  if (entry?.type === "turn") {
    // "Sam ended the turn. Alex is up — round 2 begins." → "Alex is up. Round 2 begins."
    const up = /([^.]+? is up)(?: — round (\d+) begins)?\.?$/.exec(text);
    if (up) return `${up[1].trim()}.${up[2] ? ` Round ${up[2]} begins.` : ""}`;
  }
  return text;
}

/** What changed between two snapshots of the same game, newest last, at most `max` lines. */
export function narration(prev, next, { max = 3 } = {}) {
  if (!prev || !next || prev.id !== next.id || !Array.isArray(next.ledger)) return [];
  const since = Number(prev.ledgerSeq) || 0;
  const fresh = next.ledger.filter(e => Number(e?.seq) > since && SPOKEN.has(e.type));
  return fresh.slice(-max).map(spoken).filter(Boolean);
}
