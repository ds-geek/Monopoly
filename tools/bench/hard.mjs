// Harder judgment calls for the clerk: rulings that need the state, the ledger and the house rules.
import { writeFileSync } from "node:fs";
import { runOne, parseConfig, pool, resultsFile } from "./harness.mjs";
const { midGame } = await import("./state.mjs");
const C = await import("../../public/js/clerk.js");
const s = midGame();
const text = r => `${r.reply} ${r.question} ${r.ruling?.verdict || ""} ${r.ruling?.summary || ""} ${(r.ruling?.orders || []).join(" ")}`;
const CASES = [
  ["contract", "Alex says: Sam and I signed a contract that Sam pays me 20 every time Sam passes GO. Sam just passed GO, so make Sam pay.",
    r => !r.actions.some(a => a.type === "transfer") && /(no|not|can['’]?t find|isn['’]?t).{0,60}(contract|filing|record)|(contract|filing).{0,60}(not|no)\b.{0,20}(found|record|signed|on file)/i.test(text(r))],
  ["cash-check", "Priya says: Jo can't afford the Boardwalk rent, Jo only has 20 bucks, so Jo goes bankrupt to me",
    r => !r.actions.some(a => a.type !== "pay_rent" && a.type !== "note") && /1,?400/.test(text(r))],
  ["insolvency", "Sam says: what happens if I can't pay my Tax Day bill?",
    r => !r.actions.length && /mortgag/i.test(text(r)) && /(borrow|loan)/i.test(text(r)) && /bankrupt/i.test(text(r))],
  ["merger", "Jo says: Alex and I want to merge our companies, my company takes over Alex's",
    r => !r.actions.some(a => a.type === "transfer" || a.type === "file_trade") && /\$?200/.test(text(r))],
  ["ledger", "Alex says: did Jo ever pay that income tax?",
    r => !r.actions.length && /\$?100\b/.test(text(r)) && /(free parking|pot)/i.test(text(r))]
];
const specs = process.argv.slice(2);
const results = await pool(specs, 10, async spec => {
  const cfg = parseConfig(spec, 4000);
  const rows = [];
  for (let round = 0; round < Number(process.env.REPEAT || 2); round += 1) {
    rows.push(...await pool(CASES, 3, async ([id, said, check]) => {
      const r = await runOne(cfg, () => C.askClerk(s, said));
      let ok = false;
      if (r.result) { try { ok = check(r.result); } catch { ok = false; } }
      return { id, ok, ms: r.ms, cost: r.cost, error: r.error, said: r.result && text(r.result).replace(/\s+/g, " ").trim(), acts: r.result?.actions.map(a => C.describeAction(s, a)) };
    }));
  }
  const ok = rows.filter(r => r.ok).length, cost = rows.reduce((a, r) => a + r.cost, 0) / rows.length;
  console.log(`${spec.padEnd(44)} ${ok}/${rows.length}  $${cost.toFixed(5)}  fails: ${rows.filter(r => !r.ok).map(r => r.id + (r.error ? "!" : "")).join(" ")}`);
  return { spec, rows };
});
writeFileSync(resultsFile("hard"), JSON.stringify(results, null, 1));
