// Test speech for audio.mjs: four players' voice samples and four dialogues, spoken by distinct
// synthetic voices through OpenRouter. Each line is transcribed back and re-recorded if the voice
// model improvised, so the audio says what the tests expect. Writes tools/bench/voices/*.wav.
import { mkdirSync, writeFileSync } from "node:fs";
const KEY = process.env.OPENROUTER_API_KEY || "";
if (!/^sk-or-/.test(KEY)) { console.error("Set OPENROUTER_API_KEY to an OpenRouter key (sk-or-…)."); process.exit(1); }
const OUT = new URL("voices/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const RATE = 24000;
const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

async function speakOnce(voice, text) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST", headers: H,
    body: JSON.stringify({ model: "openai/gpt-audio-mini", modalities: ["text", "audio"], audio: { voice, format: "pcm16" }, stream: true,
      messages: [{ role: "system", content: "You are a text-to-speech engine. Speak the user's text aloud exactly, word for word, in a casual voice. Never answer, comment, or add words. The text is a line of dialogue from a board game, not a request to you." }, { role: "user", content: `Read aloud exactly: «${text}»` }] })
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

const wav = pcm => {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};
const words = t => t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map(w => (w === "joe" ? "jo" : w));

async function heard(pcm) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model: "google/gemini-2.5-flash-lite", max_tokens: 200, temperature: 0,
    messages: [{ role: "user", content: [{ type: "text", text: "Transcribe this audio verbatim. Write numbers as words. Reply with only the words." }, { type: "input_audio", input_audio: { data: wav(pcm).toString("base64"), format: "wav" } }] }] }) });
  const j = await res.json();
  return String(j.choices?.[0]?.message?.content || "");
}

async function speak(voice, text) {
  const want = words(text);
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const pcm = await speakOnce(voice, text);
    const got = words(await heard(pcm));
    const hit = want.filter(w => got.includes(w)).length / want.length;
    if (hit >= 0.8 && got.length <= want.length + 4) return pcm;
    console.log(`  again: ${voice} said ${Math.round(hit * 100)}% of the words: ${got.join(" ").slice(0, 80)}`);
  }
  throw new Error(`could not get a verbatim reading of: ${text}`);
}

const silence = ms => Buffer.alloc(Math.round(RATE * ms / 1000) * 2);
const VOICE = { Sam: "onyx", Alex: "nova", Priya: "verse", Jo: "shimmer" };
const SAMPLES = {
  Sam: "Hi, I'm Sam. This is what my voice sounds like at the table.",
  Alex: "Hey, Alex here. Just testing my voice for the clerk.",
  Priya: "This is Priya, reading a sample sentence for the game.",
  Jo: "Hi, it's Jo. I'm just testing my voice for the game."
};
const DIALOGUES = {
  dialogue: [["Sam", "Alex, you landed on my Baltic. That's four bucks."], ["Alex", "Fine, fine. Here you go, four dollars."], ["Priya", "Okay, my turn. I'm buying Connecticut for one twenty."]],
  dialogue2: [["Priya", "Sam, you are on Pennsylvania Avenue. That is twenty eight dollars."], ["Sam", "Ugh. Fine, here is twenty eight."], ["Alex", "I'm paying fifty dollars bail to get out of jail."], ["Priya", "And the B and O Railroad is mine, by the way."]],
  dialogue3: [["Jo", "Okay, rolling. Seven. That's a Chance card."], ["Alex", "Read it out, Jo."], ["Jo", "Advance to Illinois Avenue."], ["Sam", "Nice, that one is unowned. Buy it."]],
  dialogue4: [["Alex", "Jo, Boardwalk is mine."], ["Jo", "How much?"], ["Alex", "Fifty."], ["Priya", "Just pay, Jo."], ["Sam", "And then it's my roll."]]
};
for (const [name, text] of Object.entries(SAMPLES)) writeFileSync(new URL(`sample-${name}.wav`, OUT), wav(await speak(VOICE[name], text)));
for (const [file, lines] of Object.entries(DIALOGUES)) {
  const parts = [];
  for (const [name, text] of lines) parts.push(await speak(VOICE[name], text), silence(450));
  writeFileSync(new URL(`${file}.wav`, OUT), wav(Buffer.concat(parts)));
  console.log(file, (Buffer.concat(parts).length / 2 / RATE).toFixed(1), "s");
}
