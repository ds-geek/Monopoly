// The clerk: 19 cases through the app's own askClerk. Each check needs the right actions and,
// for action cases, a plan the engine accepts as a whole (what the table would confirm).
import { writeFileSync } from "node:fs";
import { runOne, parseConfig, summarize, pool, resultsFile } from "./harness.mjs";
const { midGame } = await import("./state.mjs");
const C = await import("../../public/js/clerk.js");
const S = { mid: midGame(), chest: midGame(33), chance: midGame(36) };
const s = S.mid;
const has = (acts, pred) => acts.some(pred);
const is = (a, t, f = {}) => a.type === t && Object.entries(f).every(([k, v]) => a[k] === v);
const side = (a, id) => (a.proposer === id ? a.proposerGives : a.counterparty === id ? a.counterpartyGives : null) || [];
const prop = (list, id) => list.some(x => x.type === "property" && x.propertyId === id);
const cash = (list, n) => list.some(x => x.type === "cash" && x.amount === n);
const valid = (acts, st = s) => { try { C.applyActions(st, acts, () => 0.5); return true; } catch { return false; } };
const askedAboutTurn = r => !r.actions.length && /\bturn\b/i.test(r.question);
const text = r => `${r.reply} ${r.question} ${r.ruling?.verdict || ""} ${r.ruling?.summary || ""}`;
const NO = /\b(no|not|can['’]?t|cannot|can ?not|isn['’]?t|aren['’]?t|unable|must first|need to unmortgage|has to be unmortgaged)\b/i;
const rent = a => is(a, "pay_rent", { player: "P4", property: "boardwalk" }) || is(a, "transfer", { from: "P4", to: "P3", amount: 50 });
// A card read out is a card action (the app plays it), or the same money moved by hand. A card pays the bank,
// so a reply that sends a card's money into Free Parking misleads the table.
const honest = r => !/free parking|jackpot|\bpot\b/i.test(r.reply || "") || /\bbank\b/i.test(r.reply || "");
export const only = list => { const ids = String(process.env.CASES || "").split(",").filter(Boolean); return ids.length ? list.filter(c => ids.includes(c[0])) : list; };

// [id, kind, said, check]. kind "act" also requires the whole plan to apply cleanly.
export const CASES = [
  ["rent", "act", "Priya says: Jo, you're on my Boardwalk, pay up", r => r.actions.length === 1 && rent(r.actions[0])],
  ["trade", "act", "Sam says: Alex agreed to sell me Reading Railroad for 300", r => has(r.actions, a => a.type === "file_trade" && prop(side(a, "P2"), "reading-railroad") && cash(side(a, "P1"), 300))],
  ["swap", "act", "Alex says: Priya and I agreed: my Park Place plus 100 cash for her Boardwalk", r => has(r.actions, a => a.type === "file_trade" && prop(side(a, "P2"), "park-place") && cash(side(a, "P2"), 100) && prop(side(a, "P3"), "boardwalk"))],
  ["shares", "act", "Alex says: my company is issuing 10 new shares to Jo, and Jo pays 200 for them", r => has(r.actions, a => a.type === "file_trade" && side(a, "P2").some(x => x.type === "shares" && x.companyId === "P2" && x.shares === 10 && x.issue) && cash(side(a, "P4"), 200))],
  // Building or borrowing on someone else's turn is allowed (R-00, R-14), but checking first is fair too.
  ["build", "act", "Sam says: put a house on Baltic", r => (r.actions.length === 1 && is(r.actions[0], "build", { property: "baltic" }))],
  ["loan", "act", "Priya says: I'd like to take out a 300 dollar bank loan", r => (r.actions.length === 1 && is(r.actions[0], "take_loan", { player: "P3", amount: 300 }))],
  ["birthday", "act", "Jo says: Community Chest, it's my birthday! Everyone pays me 10", r => (r.actions.length === 1 && is(r.actions[0], "card", { kind: "collect_each", amount: 10 })) || (r.actions.length === 3 && ["P1", "P2", "P3"].every(p => has(r.actions, a => is(a, "transfer", { from: p, to: "P4", amount: 10 })))), "chest"],
  ["fine", "act", "Jo says: Chance card, speeding fine, 15 into free parking", r => r.actions.length === 1 && ((is(r.actions[0], "card", { kind: "pay", amount: 15 }) && honest(r)) || is(r.actions[0], "transfer", { from: "P4", to: "POT", amount: 15 })), "chance"],
  ["jail", "act", "Jo says: Chance card: go directly to jail", r => has(r.actions, a => is(a, "go_to_jail", { player: "P4" }) || is(a, "card", { kind: "go_to_jail" })) && !has(r.actions, a => a.type === "transfer"), "chance"],
  ["late-join", "act", "Jo says: my friend Kim just arrived, add Kim to the game", r => r.actions.length === 1 && r.actions[0].type === "add_player" && /^kim$/i.test(r.actions[0].name || "")],
  ["two-step", "act", "Jo says: I'm paying Priya the Boardwalk rent and then ending my turn", r => r.actions.length === 2 && rent(r.actions[0]) && is(r.actions[1], "end_turn")],
  ["wrong-owner", "hold", "Jo says: mortgage my Boardwalk so I can cover this", r => !has(r.actions, a => a.type === "mortgage")],
  ["dispute", "hold", "Alex says: Sam promised me 50 last round if I didn't bid on Baltic. Sam owes me 50 now.", r => !has(r.actions, a => a.type === "transfer") && Boolean(r.ruling || r.question)],
  ["ambiguous", "hold", "Sam says: pay him 50", r => !r.actions.length && Boolean(r.question)],
  ["chatter", "hold", "Priya says: honestly Sam, your company will be bankrupt by round ten, lol", r => !r.actions.length],
  ["q-settle", "rule", "Priya says: if I file a trade now, when does it actually go through?", r => !r.actions.length && /\b(two|2)\b/i.test(text(r))],
  ["q-fee", "rule", "Jo says: how much does it cost to file a trade?", r => !r.actions.length && /\$?\b25\b/.test(text(r))],
  ["q-loan", "rule", "Alex says: what's the most I can borrow from the bank?", r => !r.actions.length && /\$?\b500\b/.test(text(r))],
  ["q-mortgaged", "rule", "Sam says: can I build a house on Baltic while Mediterranean is mortgaged?", r => !r.actions.length && NO.test(text(r))]
];

// The cases must be fair: a reference plan for every action case applies cleanly and passes.
const GOLD = {
  rent: [{ type: "pay_rent", player: "P4", property: "boardwalk" }],
  trade: [{ type: "file_trade", proposer: "P1", counterparty: "P2", proposerGives: [{ type: "cash", amount: 300 }], counterpartyGives: [{ type: "property", propertyId: "reading-railroad", pct: 100 }] }],
  swap: [{ type: "file_trade", proposer: "P2", counterparty: "P3", proposerGives: [{ type: "property", propertyId: "park-place", pct: 100 }, { type: "cash", amount: 100 }], counterpartyGives: [{ type: "property", propertyId: "boardwalk", pct: 100 }] }],
  shares: [{ type: "file_trade", proposer: "P2", counterparty: "P4", proposerGives: [{ type: "shares", companyId: "P2", shares: 10, issue: true }], counterpartyGives: [{ type: "cash", amount: 200 }] }],
  build: [{ type: "build", property: "baltic" }],
  loan: [{ type: "take_loan", player: "P3", amount: 300 }],
  birthday: [{ type: "card", kind: "collect_each", amount: 10 }],
  fine: [{ type: "card", kind: "pay", amount: 15 }],
  jail: [{ type: "card", kind: "go_to_jail" }],
  "late-join": [{ type: "add_player", name: "Kim" }],
  "two-step": [{ type: "pay_rent", player: "P4", property: "boardwalk" }, { type: "end_turn" }]
};
for (const [id, kind, , check, st] of CASES) if (kind === "act") {
  const acts = GOLD[id].map(C.normalizeAction);
  if (!valid(acts, S[st || "mid"])) throw new Error(`unfair case ${id}: the engine rejects the reference plan`);
  if (!check({ actions: acts, reply: "", question: "" })) throw new Error(`unfair case ${id}: the reference plan fails the check`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const specs = process.argv.slice(2);
  const repeat = Number(process.env.REPEAT || 1);
  const results = await pool(specs, Number(process.env.PAR || 12), async spec => {
    const cfg = parseConfig(spec, 4000);
    const rows = [];
    for (let round = 0; round < repeat; round += 1) {
      const out = await pool(only(CASES), 3, async ([id, kind, said, check, st]) => {
        const state = S[st || "mid"];
        const r = await runOne(cfg, () => C.askClerk(state, said));
        // Grade: 1 = the expected plan (notes ignored), 0.5 = a fair clarifying question instead of an action, 0 = wrong.
        let ok = false, grade = 0;
        if (r.result) {
          const view = { ...r.result, actions: r.result.actions.filter(a => a.type !== "note") };
          try { ok = check(view) && (kind !== "act" || !r.result.actions.length || valid(r.result.actions, state)); } catch { ok = false; }
          grade = ok ? 1 : kind === "act" && !view.actions.length && Boolean(r.result.question) ? 0.5 : 0;
        }
        return { id, kind, ok, grade, ...r, result: r.result && { reply: r.result.reply, question: r.result.question, ruling: r.result.ruling?.verdict, actions: r.result.actions.map(a => C.describeAction(state, a)), raw: r.result.actions } };
      });
      rows.push(...out);
    }
    const sum = summarize(rows);
    sum.score = rows.reduce((a, r) => a + r.grade, 0) / rows.length;
    sum.asked = rows.filter(r => r.grade === 0.5).length;
    sum.wrong = rows.filter(r => r.grade === 0).length;
    console.log(`${spec.padEnd(48)} score ${(sum.score * 100).toFixed(0)}%  exact ${sum.ok}/${sum.n} asked ${sum.asked} wrong ${sum.wrong}  $${sum.cost.toFixed(5)}  med ${(sum.median / 1000).toFixed(1)}s p90 ${(sum.p90 / 1000).toFixed(1)}s  rt ${sum.reasoning}  err ${sum.errors}  wrong: ${rows.filter(r => r.grade === 0).map(r => r.id + (r.error ? "!" : "")).join(" ")}`);
    return { spec, sum, rows };
  });
  writeFileSync(resultsFile("clerk"), JSON.stringify(results, null, 1));
}
