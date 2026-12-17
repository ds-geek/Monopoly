// Table listening: transcription and speaker recognition through the app's own transcribeTable,
// on four synthetic dialogues between four voices (make them with voices.mjs), resampled to the
// app's 16 kHz mono. Each clip runs with the players' voice samples (scored on the exact speaker
// sequence) and without (scored on key words: names, amounts, properties).
import { readFileSync, writeFileSync } from "node:fs";
import { runOne, parseConfig, summarize, pool, resultsFile } from "./harness.mjs";
const AI = await import("../../public/js/ai.js");
const { wordsToNumbers } = await import("../../public/js/clerk.js");

function to16k(file) {
  const buf = readFileSync(new URL(`voices/${file}`, import.meta.url));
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
const players = ["Sam", "Alex", "Priya", "Jo"].map(name => ({ name }));
const VOICES = ["Sam", "Alex", "Priya", "Jo"];
const samples = VOICES.map(name => ({ name, wav: to16k(`sample-${name}.wav`).b64 }));
const sampleSeconds = VOICES.reduce((a, name) => a + to16k(`sample-${name}.wav`).seconds, 0);
const norm = t => wordsToNumbers(t.toLowerCase().replace(/[-–]/g, " ").replace(/[$,]/g, " "));
// [file, expected speakers in order, key words]
const CLIPS = [
  ["dialogue.wav", ["Sam", "Alex", "Priya"], [/baltic/, /\b4\b/, /connecticut/, /\b(120|1 20|one twenty)\b/]],
  ["dialogue2.wav", ["Priya", "Sam", "Alex", "Priya"], [/pennsylvania/, /\b28\b/, /\b50\b/, /\bb\.?\s*(&|and|n)\s*o\b|\bb ?& ?o\b/]],
  ["dialogue3.wav", ["Jo", "Alex", "Jo", "Sam"], [/\b7\b/, /chance/, /illinois/, /unowned/]],
  ["dialogue4.wav", ["Alex", "Jo", "Alex", "Priya", "Sam"], [/boardwalk/, /\b50\b/, /\bpay\b/, /\broll\b/]]
].map(([file, speakers, words]) => ({ file, speakers, words, ...to16k(file) }));

function score(lines, clip, withSamples) {
  // Merge consecutive lines by the same label, then compare the label sequence.
  const merged = [];
  for (const l of lines) { const sp = l.speaker || "?"; if (merged.length && merged.at(-1).sp === sp) merged.at(-1).text += " " + l.text; else merged.push({ sp, text: l.text }); }
  const all = norm(lines.map(l => l.text).join(" "));
  const words = clip.words.filter(w => w.test(all)).length / clip.words.length;
  if (!withSamples) return { speakersOk: null, words, labels: merged.map(m => m.sp).join(",") };
  const want = clip.speakers;
  const ok = merged.length === want.length && want.every((w, i) => merged[i].sp === w);
  return { speakersOk: ok, words, labels: merged.map(m => m.sp).join(",") };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const specs = process.argv.slice(2);
  const repeat = Number(process.env.REPEAT || 2);
  const results = await pool(specs, Number(process.env.PAR || 8), async spec => {
    const cfg = parseConfig(spec, 2000);
    const jobs = [];
    for (let round = 0; round < repeat; round += 1) for (const clip of CLIPS) jobs.push([clip, true]);
    for (const clip of CLIPS) jobs.push([clip, false]);
    const rows = await pool(jobs, 3, async ([clip, withSamples]) => {
      const r = await runOne(cfg, () => AI.transcribeTable(clip.b64, { players, samples: withSamples ? samples : [], model: cfg.model }));
      const sc = r.result ? score(r.result, clip, withSamples) : { speakersOk: false, words: 0, labels: "ERR" };
      return { clip: clip.file, withSamples, seconds: clip.seconds + (withSamples ? sampleSeconds : 0), ok: withSamples ? sc.speakersOk : sc.words === 1, ...sc, ...r, result: r.result };
    });
    const sampled = rows.filter(r => r.withSamples), plain = rows.filter(r => !r.withSamples);
    const s1 = summarize(sampled), s2 = summarize(plain);
    const perSec = list => list.reduce((a, r) => a + r.cost, 0) / list.reduce((a, r) => a + r.seconds, 0);
    const words = list => (list.reduce((a, r) => a + r.words, 0) / list.length * 100).toFixed(0);
    console.log(`${spec.padEnd(44)} voices ${s1.ok}/${s1.n} words ${words(sampled)}% $${s1.cost.toFixed(5)}/clip ${(perSec(sampled) * 3600).toFixed(3)}$/h med ${(s1.median / 1000).toFixed(1)}s p90 ${(s1.p90 / 1000).toFixed(1)}s err ${s1.errors} | plain words ${words(plain)}% $${s2.cost.toFixed(5)} ${(perSec(plain) * 3600).toFixed(3)}$/h med ${(s2.median / 1000).toFixed(1)}s | ${sampled.map(r => r.labels).join(" / ")}`);
    return { spec, s1, s2, rows };
  });
  writeFileSync(resultsFile("audio"), JSON.stringify(results, null, 1));
}
