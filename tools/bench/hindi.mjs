// Hindi and Hinglish at the table, through the app's own requests:
//   node tools/bench/hindi.mjs voices                 makes the test speech (about 10¢, once)
//   node tools/bench/hindi.mjs audio   model@mode …   transcription at a Hinglish and a Hindi table
//   node tools/bench/hindi.mjs monitor model@mode …   15 snippets of Hindi and Hinglish table talk
//   node tools/bench/hindi.mjs clerk   model@mode …   12 requests, and whether the reply is in the right language
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { runOne, parseConfig, summarize, pool, resultsFile } from "./harness.mjs";
const { midGame } = await import("./state.mjs");
const AI = await import("../../public/js/ai.js");
const C = await import("../../public/js/clerk.js");
const M = await import("../../public/js/monitor.js");
const L = await import("../../public/js/language.js");

const KEY = process.env.OPENROUTER_API_KEY || "";
const OUT = new URL("voices/", import.meta.url);
const RATE = 24000;
const is = (a, t, f = {}) => a.type === t && Object.entries(f).every(([k, v]) => a[k] === v);

/* ------------------------------------------------------------------ test speech ------------------------------------------------------------------ */

// Lines are written the way they are said: Hindi in Devanagari (so the voice pronounces it), English in English.
const VOICE = { Rahul: "verse", Priya: "shimmer", Sam: "onyx", Neha: "nova" };
const SAMPLES = {
  Rahul: "नमस्ते, मैं राहुल हूँ। ये मेरी आवाज़ है, game के लिए।",
  Priya: "Hi, मैं प्रिया हूँ। Clerk के लिए अपनी आवाज़ test कर रही हूँ।",
  Sam: "Hello, this is Sam. मैं game में Hindi और English दोनों बोलता हूँ।",
  Neha: "मैं नेहा हूँ, और ये मेरा voice sample है।"
};
// [file, lines [speaker, text], what must be heard: [label, pattern on the Latin, digit form]]
const DIALOGUES = [
  ["hi-mixed-1", [["Rahul", "प्रिया, तुम मेरे Boardwalk पे आ गई हो। पचास dollar दो।"], ["Priya", "ठीक है, ये लो पचास।"], ["Sam", "मेरी बारी। मैंने Baltic Avenue साठ dollar में खरीदा।"]],
    [["Priya", /\bpriya\b/], ["Boardwalk", /\bboardwalk\b/], ["50", /\b50\b/], ["Baltic", /\bbaltic\b/], ["60", /\b60\b/]]],
  ["hi-mixed-2", [["Neha", "Okay Sam, you landed on Park Place, rent दे दो। Thirty five dollars."], ["Sam", "यार, अभी cash कम है, मैं दो सौ का loan ले रहा हूँ।"], ["Rahul", "चलो, I'll roll. Seven आया, Chance card."]],
    [["Sam", /\bsam\b/], ["Park Place", /\bpark place\b/], ["35", /\b35\b/], ["200", /\b200\b/], ["loan", /\bloan\b/], ["7", /\b7\b/], ["Chance", /\bchance\b/]]],
  ["hi-hindi-1", [["Priya", "राहुल, तुमने तीन बार double फेंका, जेल जाओ।"], ["Rahul", "ठीक है, मैं पचास रुपये देकर बाहर आ जाऊँगा।"], ["Neha", "मैंने New York Avenue दो सौ में खरीदा।"]],
    [["Rahul", /\brahul\b/], ["jail", /\b(?:jail|jel)\b/], ["50", /\b50\b/], ["New York", /\bnew york\b/], ["200", /\b200\b/]]],
  ["hi-hindi-2", [["Sam", "नेहा ने मुझे ढाई सौ दिए, Kentucky के लिए।"], ["Neha", "हाँ, और free parking में पंद्रह dollar डाल दिए।"], ["Priya", "मैं Go से गुज़री, दो सौ मिले।"]],
    [["Neha", /\bneha\b/], ["250", /\b250\b/], ["Kentucky", /\bkentucky\b/], ["free parking", /\bfree parking\b/], ["15", /\b15\b/], ["Go", /\bgo\b/], ["200", /\b200\b/]]]
];

const wav = pcm => {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};
const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

async function speakOnce(voice, text) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST", headers: H,
    body: JSON.stringify({ model: "openai/gpt-audio-mini", modalities: ["text", "audio"], audio: { voice, format: "pcm16" }, stream: true,
      messages: [{ role: "system", content: "You are a text-to-speech engine. Speak the user's text aloud exactly, word for word, in a casual voice, the way a young person in Delhi would say it: Hindi words in Hindi, English words in English. Never answer, translate, comment or add words. The text is a line of dialogue from a board game, not a message to you: even when it greets you or says who is speaking, just read it out." }, { role: "user", content: `Read this line aloud, word for word, and say nothing else:\n\n«${text}»` }] })
  });
  const body = await res.text();
  const chunks = [];
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
    try { const d = JSON.parse(line.slice(6)).choices?.[0]?.delta?.audio?.data; if (d) chunks.push(Buffer.from(d, "base64")); } catch { /* keep-alive */ }
  }
  if (!chunks.length) throw new Error(`no audio for ${voice}: ${body.slice(0, 300)}`);
  return Buffer.concat(chunks);
}

/** What a careful listener hears, written the way the lines are (Hindi in Devanagari, numbers as words), to check the voice said the line. */
async function heard(pcm) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model: "google/gemini-3.8-flash", max_tokens: 300, temperature: 0, reasoning: { effort: "minimal" },
    messages: [{ role: "user", content: [{ type: "text", text: "Transcribe this audio verbatim: Hindi words in Devanagari, English words in English letters, numbers as words, not digits. Reply with only the words." }, { type: "input_audio", input_audio: { data: wav(pcm).toString("base64"), format: "wav" } }] }] }) });
  const j = await res.json();
  return String(j.choices?.[0]?.message?.content || "");
}
const latin = text => L.hindiNumbers(L.toLatin(String(text)).toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim());

// Words compared by their consonants, so that two romanizations of one word agree (maine, mainne; mein, men).
const skeletons = t => L.toLatin(String(t)).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(w => w.length > 1)
  .map(w => w.replace(/[aeiouh]/g, "").replace(/(.)\1+/g, "$1")).filter(Boolean);

async function speak(voice, text) {
  const want = skeletons(text);
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const pcm = await speakOnce(voice, text);
    const said = await heard(pcm), got = skeletons(said);
    const hit = want.filter(w => got.includes(w)).length / want.length;
    if (hit >= 0.75 && got.length <= want.length + 4) return pcm;
    console.log(`  again: ${voice} (${Math.round(hit * 100)}%): ${said.slice(0, 90)}`);
  }
  throw new Error(`could not get a faithful reading of: ${text}`);
}

async function makeVoices() {
  mkdirSync(OUT, { recursive: true });
  const silence = ms => Buffer.alloc(Math.round(RATE * ms / 1000) * 2);
  for (const [name, text] of Object.entries(SAMPLES)) {
    const file = new URL(`hi-sample-${name}.wav`, OUT);
    if (!existsSync(file)) writeFileSync(file, wav(await speak(VOICE[name], text)));
  }
  for (const [file, lines] of DIALOGUES) {
    const target = new URL(`${file}.wav`, OUT);
    if (existsSync(target)) continue;
    const parts = [];
    for (const [name, text] of lines) parts.push(await speak(VOICE[name], text), silence(450));
    writeFileSync(target, wav(Buffer.concat(parts)));
    console.log(file, (Buffer.concat(parts).length / 2 / RATE).toFixed(1), "s");
  }
}

/* ------------------------------------------------------------------ transcription ------------------------------------------------------------------ */

function to16k(file) {
  const buf = readFileSync(new URL(file, OUT));
  const rate = buf.readUInt32LE(24), pcm = buf.subarray(44), n = pcm.length / 2;
  const outN = Math.floor(n * 16000 / rate), out = Buffer.alloc(44 + outN * 2);
  for (let i = 0; i < outN; i += 1) {
    const x = i * rate / 16000, j = Math.floor(x), f = x - j;
    const a = pcm.readInt16LE(Math.min(j, n - 1) * 2), b = pcm.readInt16LE(Math.min(j + 1, n - 1) * 2);
    out.writeInt16LE(Math.round(a + (b - a) * f), 44 + i * 2);
  }
  out.write("RIFF", 0); out.writeUInt32LE(36 + outN * 2, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(outN * 2, 40);
  return { b64: out.toString("base64"), seconds: outN / 16000 };
}

async function audio(specs) {
  const players = Object.keys(VOICE).map(name => ({ name }));
  const samples = Object.keys(VOICE).map(name => ({ name, wav: to16k(`hi-sample-${name}.wav`).b64 }));
  const clips = DIALOGUES.map(([file, lines, words]) => ({ file, speakers: lines.map(l => l[0]), words, ...to16k(`${file}.wav`) }));
  const withSamples = process.env.SAMPLES === "1";
  const results = await pool(specs, Number(process.env.PAR || 6), async spec => {
    const cfg = parseConfig(spec, 2000);
    const jobs = [];
    for (const language of ["mixed", "hi"]) for (let round = 0; round < Number(process.env.REPEAT || 1); round += 1) for (const clip of clips) jobs.push([clip, language]);
    const rows = await pool(jobs, 4, async ([clip, language]) => {
      const r = await runOne(cfg, () => AI.transcribeTable(clip.b64, { players, samples: withSamples ? samples : [], language, model: cfg.model }));
      const lines = r.result || [];
      const text = lines.map(l => l.text).join(" ");
      const plain = latin(L.latinize(text, Object.keys(VOICE)));
      const words = clip.words.filter(([, re]) => re.test(plain)).length / clip.words.length;
      const script = language === "mixed" ? !L.hasDevanagari(text) : L.hasDevanagari(text);
      const merged = [];
      for (const l of lines) { const sp = l.speaker || "?"; if (merged.at(-1) !== sp) merged.push(sp); }
      const speakersOk = withSamples ? merged.join() === clip.speakers.join() : null;
      return { clip: clip.file, language, ok: words === 1, words, script, speakersOk, missed: clip.words.filter(([, re]) => !re.test(plain)).map(([w]) => w), text: text.slice(0, 400), ...r, result: undefined, seconds: clip.seconds };
    });
    const line = language => {
      const list = rows.filter(r => r.language === language), sum = summarize(list);
      const w = (list.reduce((a, r) => a + r.words, 0) / list.length * 100).toFixed(0);
      return `${language} ${sum.ok}/${sum.n} words ${w}% script ${list.filter(r => r.script).length}/${list.length}${withSamples ? ` voices ${list.filter(r => r.speakersOk).length}/${list.length}` : ""} $${sum.cost.toFixed(5)}/clip med ${(sum.median / 1000).toFixed(1)}s`;
    };
    console.log(`${spec.padEnd(44)} ${line("mixed")} | ${line("hi")} err ${rows.filter(r => r.error).length} missed: ${rows.filter(r => r.missed?.length).map(r => `${r.language}:${r.clip.slice(3)}:${r.missed.join("+")}`).join(" ")}`);
    return { spec, rows };
  });
  writeFileSync(resultsFile(`hindi-audio${withSamples ? "-voices" : ""}`), JSON.stringify(results, null, 1));
}

/* ------------------------------------------------------------------ the monitor ------------------------------------------------------------------ */

const s = midGame();
const T = (speaker, text) => ({ speaker, text, new: true });
const flat = e => e.flat();
const only = (e, pred) => flat(e).length >= 1 && flat(e).every(pred);
const rent = a => is(a, "pay_rent", { player: "P4", property: "boardwalk" }) || is(a, "transfer", { from: "P4", to: "P3", amount: 50 });
export const MONITOR_CASES = [
  ["pay-debt", [T("Priya", "Jo, ye lo tumhare dedh sau, railroad wali deal ke")], e => only(e, a => is(a, "transfer", { from: "P3", to: "P4", amount: 150 }))],
  ["rent-dialog", [T("Priya", "Jo! mera Boardwalk hai, pachaas do"), T("Jo", "theek hai, ye lo pachaas")], e => only(e, rent)],
  ["pot-deva", [T("Jo", "मैं लग्ज़री टैक्स के बीस डॉलर फ्री पार्किंग में डाल रहा हूँ")], e => only(e, a => is(a, "transfer", { from: "P4", to: "POT", amount: 20 }))],
  ["jail", [T("Jo", "teen baar double aaya yaar, main jail ja raha hoon")], e => only(e, a => is(a, "go_to_jail", { player: "P4" }))],
  ["loan", [T("Priya", "main bank se do sau ka loan le rahi hoon")], e => only(e, a => is(a, "take_loan", { player: "P3", amount: 200 }))],
  ["mortgage-deva", [T("Sam", "मैं Baltic गिरवी रख रहा हूँ, cash चाहिए")], e => only(e, a => is(a, "mortgage", { property: "baltic" }))],
  ["two-events", [T("Sam", "Alex, ye lo Reading Railroad ke pachchees"), T("Priya", "aur mera pandrah ka speeding fine pot mein")],
    e => flat(e).length === 2 && flat(e).some(a => is(a, "transfer", { from: "P1", to: "P2", amount: 25 }) || is(a, "pay_rent", { player: "P1", property: "reading-railroad" })) && flat(e).some(a => is(a, "transfer", { from: "P3", to: "POT", amount: 15 }))],
  ["deva-names", [T("Alex", "सैम, ये रहे तुम्हारे सौ डॉलर")], e => only(e, a => is(a, "transfer", { from: "P2", to: "P1", amount: 100 }))],
  ["english-mostly", [T("Jo", "Okay Priya, I landed on your Boardwalk, rent de raha hoon, fifty")], e => only(e, rent)],
  ["hypothetical", [T("Alex", "agar main hotel wale Boardwalk pe aaya toh kya hoga?")], e => flat(e).length === 0],
  ["joke", [T("Sam", "mere Baltic pe aaye toh double lunga, haha"), T("Alex", "sapne dekhte raho")], e => flat(e).length === 0],
  ["haggling", [T("Alex", "Sam, Park Place chaar sau mein le lo"), T("Sam", "hmm, sochta hoon")], e => flat(e).length === 0],
  ["chit-chat", [T("Sam", "pizza kaun khayega?"), T("Priya", "main! pepperoni wala")], e => flat(e).length === 0],
  ["rent-waived", [T("Priya", "Jo, Boardwalk ka rent chhodo, is baar free hai")], e => flat(e).length === 0],
  ["who-unclear", [T("?", "jo udhaar hai woh baad mein dunga")], e => flat(e).length === 0]
];

async function monitorCall(talk) {
  const { data } = await AI.chatJson({ system: M.MONITOR_SYSTEM, user: JSON.stringify({ game: M.monitorContext(s), talk }), maxTokens: 700, timeoutMs: 30_000, temperature: 0, purpose: "monitor" });
  return (Array.isArray(data?.events) ? data.events : []).filter(ev => Number(ev?.confidence) >= 0.6)
    .map(ev => (Array.isArray(ev?.actions) ? ev.actions : []).map(C.normalizeAction).filter(a => a && M.MONITOR_ACTIONS.has(a.type))).filter(a => a.length);
}

/* ------------------------------------------------------------------ the clerk ------------------------------------------------------------------ */

const S = { mid: s, chance: midGame(36) };
const valid = (acts, st = s) => { try { C.applyActions(st, acts, () => 0.5); return true; } catch { return false; } };
const side = (a, id) => (a.proposer === id ? a.proposerGives : a.counterparty === id ? a.counterpartyGives : null) || [];
const prop = (list, id) => list.some(x => x.type === "property" && x.propertyId === id);
const cash = (list, n) => list.some(x => x.type === "cash" && x.amount === n);
const said = r => `${r.reply} ${r.question} ${r.ruling?.verdict || ""} ${r.ruling?.summary || ""}`;
// A card pays the bank: a reply that puts its money in Free Parking misleads the table.
const honest = r => { const reply = L.toLatin(r.reply || "").toLowerCase(); return !/free parking|jackpot|\bpot\b/.test(reply) || /\bbank|baink|बैंक/.test(reply); };
// [id, kind, speaker, said, check, state]; the reply must also come back in the language the player used.
export const CLERK_CASES = [
  ["rent", "act", "Priya", "Jo, tum mere Boardwalk pe ho, rent do", r => r.actions.length === 1 && rent(r.actions[0])],
  ["rent-deva", "act", "Priya", "जो, तुम मेरे Boardwalk पे हो, किराया दो", r => r.actions.length === 1 && rent(r.actions[0])],
  ["loan", "act", "Priya", "mujhe bank se teen sau ka loan chahiye", r => r.actions.length === 1 && is(r.actions[0], "take_loan", { player: "P3", amount: 300 })],
  ["build", "act", "Sam", "Baltic pe ek ghar bana do", r => r.actions.length === 1 && is(r.actions[0], "build", { property: "baltic" })],
  ["fine", "act", "Jo", "Chance card aaya, speeding fine, pandrah free parking mein", r => r.actions.length === 1 && ((is(r.actions[0], "card", { kind: "pay", amount: 15 }) && honest(r)) || is(r.actions[0], "transfer", { from: "P4", to: "POT", amount: 15 })), "chance"],
  ["trade", "act", "Sam", "Alex Reading Railroad mujhe teen sau mein bechne ko maan gaya", r => r.actions.some(a => a.type === "file_trade" && prop(side(a, "P2"), "reading-railroad") && cash(side(a, "P1"), 300))],
  ["two-step", "act", "Jo", "main Priya ko Boardwalk ka rent de raha hoon, phir meri baari khatam", r => r.actions.length === 2 && rent(r.actions[0]) && is(r.actions[1], "end_turn")],
  ["ambiguous", "hold", "Sam", "usko pachaas de do", r => !r.actions.length && Boolean(r.question)],
  ["ambiguous-2", "hold", "Alex", "isko do sau de do yaar", r => !r.actions.length && Boolean(r.question)],
  ["ambiguous-deva", "hold", "Sam", "उसे सौ दे दो", r => !r.actions.length && Boolean(r.question)],
  ["chatter", "hold", "Priya", "Sam, teri company round das tak doob jayegi, lol", r => !r.actions.length],
  ["q-loan", "rule", "Alex", "bank se zyada se zyada kitna udhaar le sakta hoon?", r => !r.actions.length && /\$?\b500\b/.test(said(r))],
  ["q-fee-deva", "rule", "Jo", "ट्रेड फ़ाइल करने में कितना लगता है?", r => !r.actions.length && /\$?\b25\b/.test(L.toLatin(said(r)))],
  ["q-settle", "rule", "Priya", "agar main abhi trade file karun toh woh kab tak poora hoga?", r => !r.actions.length && /\b(two|2|do)\b/i.test(L.toLatin(said(r)))]
];
/** The reply is in the language the player used: Devanagari for a question in Devanagari, Hinglish in Latin letters for one typed in Latin. */
const rightLanguage = (r, asked) => {
  const out = `${r.reply} ${r.question}`.trim();
  if (!out) return true;
  return L.hasDevanagari(asked) ? L.hasDevanagari(out) : !L.hasDevanagari(out) && L.looksHindi(out);
};

async function bench(kind, specs) {
  const ids = String(process.env.CASES || "").split(",").filter(Boolean);
  const cases = (kind === "monitor" ? MONITOR_CASES : CLERK_CASES).filter(c => !ids.length || ids.includes(c[0]));
  const results = await pool(specs, Number(process.env.PAR || 8), async spec => {
    const cfg = parseConfig(spec, 2000);
    const rows = [];
    for (let round = 0; round < Number(process.env.REPEAT || 1); round += 1) {
      rows.push(...await pool(cases, 3, async c => {
        if (kind === "monitor") {
          const [id, talk, check] = c;
          const r = await runOne(cfg, () => monitorCall(talk));
          let ok = false;
          try { ok = Boolean(r.result) && check(r.result); } catch { ok = false; }
          return { id, ok, ...r, result: r.result && r.result.map(acts => acts.map(a => C.describeAction(s, a)).join("; ")) };
        }
        const [id, type, speaker, text, check, state = "mid"] = c;
        const st = S[state];
        const r = await runOne(cfg, () => C.askClerk(st, `${speaker} says: ${text}`, { language: L.replyInstruction("mixed", text) }));
        let ok = false;
        try { ok = Boolean(r.result) && check(r.result) && (type !== "act" || valid(r.result.actions, st)); } catch { ok = false; }
        const language = Boolean(r.result) && rightLanguage(r.result, text);
        return { id, ok, language, ...r, result: r.result && { reply: r.result.reply, question: r.result.question, actions: r.result.actions.map(a => C.describeAction(st, a)) } };
      }));
    }
    const sum = summarize(rows);
    const lang = kind === "clerk" ? ` language ${rows.filter(r => r.language).length}/${rows.length}` : "";
    console.log(`${spec.padEnd(44)} ${String(sum.ok).padStart(2)}/${sum.n}${lang}  $${sum.cost.toFixed(6)}  med ${(sum.median / 1000).toFixed(1)}s  err ${sum.errors}  fails: ${rows.filter(r => !r.ok).map(r => r.id).join(" ")}${kind === "clerk" ? `  wrong language: ${rows.filter(r => !r.language).map(r => r.id).join(" ")}` : ""}`);
    return { spec, sum, rows };
  });
  writeFileSync(resultsFile(`hindi-${kind}`), JSON.stringify(results, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [what, ...specs] = process.argv.slice(2);
  if (what === "voices") await makeVoices();
  else if (what === "audio") await audio(specs);
  else if (what === "monitor" || what === "clerk") await bench(what, specs);
  else console.error("Usage: node tools/bench/hindi.mjs voices | audio | monitor | clerk  model@mode …");
}
