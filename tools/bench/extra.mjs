// The side jobs that ride on the clerk model today: regulator conditions and market headlines.
// Checks are structural (valid mechanic, length, ticker named); the text is kept for reading.
import { writeFileSync } from "node:fs";
import { runOne, parseConfig, summarize, pool, resultsFile } from "./harness.mjs";
const { midGame } = await import("./state.mjs");
const E = await import("../../public/js/engine.js");
const C = await import("../../public/js/clerk.js");
let s = midGame();
s = C.applyActions(s, [{ type: "file_trade", proposer: "P1", counterparty: "P2", proposerGives: [{ type: "cash", amount: 300 }], counterpartyGives: [{ type: "property", propertyId: "reading-railroad", pct: 100 }], title: "Railroad sale", terms: "Sam buys Reading Railroad from Alex for $300." }], () => 0.5);
const filing = s.filings[0];
const allowed = E.conditionMechanics(filing);
const tick = id => s.stocks[id].ticker;
const moves = [
  { companyId: "P1", ticker: tick("P1"), from: 15, to: 16.2, change: 8, shock: false },
  { companyId: "P2", ticker: tick("P2"), from: 15, to: 14.1, change: -6, shock: false },
  { companyId: "P3", ticker: tick("P3"), from: 15, to: 15.05, change: 0.3, shock: false },
  { companyId: "P4", ticker: tick("P4"), from: 15, to: 9.9, change: -34, shock: true }
];
export const JOBS = [
  ["condition", () => C.writeCondition(s, filing), r => allowed.includes(r.mechanic) && r.text.length >= 20 && r.text.length <= 220, r => `[${r.mechanic}] ${r.text}`],
  ["headlines", () => C.writeHeadlines(s, moves), r => r.length === 4 && moves.every(m => r.some(h => h.companyId === m.companyId && h.text.includes(m.ticker) && h.text.length <= 100)), r => r.map(h => h.text).join(" | ")]
];

if (import.meta.url === `file://${process.argv[1]}`) {
  const specs = process.argv.slice(2);
  const repeat = Number(process.env.REPEAT || 3);
  const results = await pool(specs, Number(process.env.PAR || 12), async spec => {
    const cfg = parseConfig(spec, 2000);
    const rows = [];
    for (let round = 0; round < repeat; round += 1) for (const [id, fn, check, show] of JOBS) {
      const r = await runOne(cfg, fn);
      let ok = false, shown = null;
      if (r.result) { try { ok = check(r.result); shown = show(r.result); } catch { ok = false; } }
      rows.push({ id, ok, ...r, result: shown });
    }
    const sum = summarize(rows);
    console.log(`${spec.padEnd(48)} ${String(sum.ok).padStart(2)}/${sum.n}  $${sum.cost.toFixed(6)}  med ${(sum.median / 1000).toFixed(1)}s p90 ${(sum.p90 / 1000).toFixed(1)}s  rt ${sum.reasoning}  err ${sum.errors}  fails: ${rows.filter(r => !r.ok).map(r => r.id + (r.error ? "!" : "")).join(" ")}`);
    return { spec, sum, rows };
  });
  writeFileSync(resultsFile("extra"), JSON.stringify(results, null, 1));
}
