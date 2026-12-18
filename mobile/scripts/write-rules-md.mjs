/** Regenerates RULES.md from public/js/rules.js (the single source the app and the AI clerk use). */
import { writeFileSync } from "node:fs";
import { RULES, RULEBOOK_VERSION } from "../../public/js/rules.js";

const categories = [...new Set(RULES.map(r => r.category))];
const lines = [
  `# Boardroom Chaos house rules (v${RULEBOOK_VERSION})`,
  "",
  "The app enforces these rules and the AI clerk cites them by id in its rulings. This file is generated from `public/js/rules.js`: edit that file, then run `node mobile/scripts/write-rules-md.mjs`.",
  ""
];
for (const category of categories) {
  lines.push(`## ${category}`, "");
  for (const rule of RULES.filter(r => r.category === category)) lines.push(`**${rule.id} · ${rule.title}.** ${rule.text}`, "");
}
writeFileSync(new URL("../../RULES.md", import.meta.url), lines.join("\n"));
console.log(`RULES.md: ${RULES.length} rules`);
