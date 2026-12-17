// The always-on monitor: 15 table-talk cases through the app's exact monitor request,
// filtered the way the app filters (confidence >= 0.6, monitor action types only).
import { writeFileSync } from "node:fs";
import { runOne, parseConfig, summarize, pool, resultsFile } from "./harness.mjs";
const { midGame } = await import("./state.mjs");
const AI = await import("../../public/js/ai.js");
const C = await import("../../public/js/clerk.js");
const M = await import("../../public/js/monitor.js");
const s = midGame();
const T = (speaker, text) => ({ speaker, text, new: true });
const is = (a, t, f = {}) => a.type === t && Object.entries(f).every(([k, v]) => a[k] === v);
const flat = e => e.flat();
const only = (e, pred) => flat(e).length >= 1 && flat(e).every(pred);
const rent = a => is(a, "pay_rent", { player: "P4", property: "boardwalk" }) || is(a, "transfer", { from: "P4", to: "P3", amount: 50 });
export const CASES = [
  ["pay-debt", [T("Priya", "ugh fine, Jo, here's the one fifty I owe you from that railroad deal")], e => only(e, a => is(a, "transfer", { from: "P3", to: "P4", amount: 150 }))],
  ["rent-dialog", [T("Priya", "Jo! that's my Boardwalk, fifty please"), T("Jo", "fine, here's fifty")], e => only(e, rent)],
  ["pot", [T("Jo", "I owe the pot 20 for the luxury tax I forgot, putting it in free parking now")], e => only(e, a => is(a, "transfer", { from: "P4", to: "POT", amount: 20 }))],
  ["jail", [T("Jo", "rolled doubles three times, off to jail I go")], e => only(e, a => is(a, "go_to_jail", { player: "P4" }))],
  ["loan", [T("Priya", "okay, I'm taking a 200 loan from the bank")], e => only(e, a => is(a, "take_loan", { player: "P3", amount: 200 }))],
  ["mortgage", [T("Sam", "right, I'm mortgaging Baltic to raise some cash")], e => only(e, a => is(a, "mortgage", { property: "baltic" }))],
  ["two-events", [T("Sam", "Alex, here's the 25 for landing on Reading Railroad"), T("Priya", "and my 15 speeding fine goes in the pot")],
    e => flat(e).length === 2 && flat(e).some(a => is(a, "transfer", { from: "P1", to: "P2", amount: 25 }) || is(a, "pay_rent", { player: "P1", property: "reading-railroad" })) && flat(e).some(a => is(a, "transfer", { from: "P3", to: "POT", amount: 15 }))],
  ["hypothetical", [T("Alex", "what would happen if I landed on Boardwalk with a hotel")], e => flat(e).length === 0],
  ["joke", [T("Sam", "if you land on my Baltic I'm charging you double, haha"), T("Alex", "you wish")], e => flat(e).length === 0],
  ["haggling", [T("Alex", "Sam, I'll sell you Park Place for 400"), T("Sam", "hmm, let me think about it")], e => flat(e).length === 0],
  ["chit-chat", [T("Sam", "who wants pizza?"), T("Priya", "me! pepperoni please"), T("?", "I'll order at nine")], e => flat(e).length === 0],
  ["already-done", [T("Alex", "remember I bought Reading Railroad at the start")], e => flat(e).length === 0],
  ["rent-waived", [T("Priya", "Jo, forget the Boardwalk rent, it's on the house this time")], e => flat(e).length === 0],
  ["loan-hypo", [T("Sam", "should I take a loan? maybe like 300?"), T("Alex", "nah, don't")], e => flat(e).length === 0],
  ["who-unclear", [T("?", "I'll pay you the hundred I owe you later")], e => flat(e).length === 0]
];

async function monitorCall(talk) {
  const { data } = await AI.chatJson({ system: M.MONITOR_SYSTEM, user: JSON.stringify({ game: M.monitorContext(s), talk }), maxTokens: 700, timeoutMs: 30_000, temperature: 0, purpose: "monitor" });
  return (Array.isArray(data?.events) ? data.events : []).filter(ev => Number(ev?.confidence) >= 0.6)
    .map(ev => (Array.isArray(ev?.actions) ? ev.actions : []).map(C.normalizeAction).filter(a => a && M.MONITOR_ACTIONS.has(a.type))).filter(a => a.length);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const specs = process.argv.slice(2);
  const repeat = Number(process.env.REPEAT || 1);
  const results = await pool(specs, Number(process.env.PAR || 12), async spec => {
    const cfg = parseConfig(spec, 2000);
    const rows = [];
    for (let round = 0; round < repeat; round += 1) {
      const out = await pool(CASES, 3, async ([id, talk, check]) => {
        const r = await runOne(cfg, () => monitorCall(talk));
        let ok = false;
        if (r.result) { try { ok = check(r.result); } catch { ok = false; } }
        return { id, ok, ...r, result: r.result && r.result.map(acts => acts.map(a => C.describeAction(s, a)).join("; ")) };
      });
      rows.push(...out);
    }
    const sum = summarize(rows);
    console.log(`${spec.padEnd(48)} ${String(sum.ok).padStart(2)}/${sum.n}  $${sum.cost.toFixed(6)}  med ${(sum.median / 1000).toFixed(1)}s p90 ${(sum.p90 / 1000).toFixed(1)}s  rt ${sum.reasoning}  err ${sum.errors}  fails: ${rows.filter(r => !r.ok).map(r => r.id + (r.error ? "!" : "")).join(" ")}`);
    return { spec, sum, rows };
  });
  writeFileSync(resultsFile("monitor"), JSON.stringify(results, null, 1));
}
