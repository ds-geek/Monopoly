import test from "node:test";
import assert from "node:assert/strict";

/** Each case gets its own copy of ai.js, loaded over its own storage. */
async function loadAi(saved) {
  const store = new Map(saved ? [["boardroom-chaos-ai-v2", JSON.stringify(saved)]] : []);
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const AI = await import(`../public/js/ai.js?case=${Math.random()}`);
  return { AI, stored: () => JSON.parse(store.get("boardroom-chaos-ai-v2") || "null") };
}

test("new installs: the clerk gets the general model, the monitor a cheap one, audio a multimodal one", async () => {
  const { AI } = await loadAi(null);
  const s = AI.aiSettings();
  assert.equal(s.model, AI.DEFAULT_MODEL);
  assert.equal(s.monitorModel, AI.DEFAULT_MONITOR_MODEL);
  assert.notEqual(s.model, s.monitorModel);
  assert.equal(s.listenEngine, "auto");
  assert.equal(s.listenBudget, 2);
  assert.ok(AI.CLERK_MODELS.some(m => m.id === AI.DEFAULT_MODEL) && AI.MONITOR_MODELS.some(m => m.id === AI.DEFAULT_MONITOR_MODEL));
});

test("2.1 settings: retired models move to the new defaults, a choice still offered is kept", async () => {
  const old = await loadAi({ apiKey: "", model: "anthropic/claude-haiku-5.5", headlines: true, voice: "auto", rememberKey: true });
  assert.equal(old.AI.aiSettings().model, old.AI.DEFAULT_MODEL);
  assert.equal(old.AI.aiSettings().monitorModel, old.AI.DEFAULT_MONITOR_MODEL);
  const retired = await loadAi({ apiKey: "", model: "deepseek/deepseek-v4.1-flash", rememberKey: true });
  assert.equal(retired.AI.aiSettings().model, retired.AI.DEFAULT_MODEL);
  assert.equal(retired.AI.aiSettings().monitorModel, retired.AI.DEFAULT_MONITOR_MODEL, "a cheap monitor, whatever the clerk was");
  const sonnet = await loadAi({ apiKey: "", model: "anthropic/claude-sonnet-5.5", rememberKey: true });
  assert.equal(sonnet.AI.aiSettings().model, "anthropic/claude-sonnet-5.5", "a deliberate choice that is still offered");
  assert.equal(sonnet.AI.aiSettings().monitorModel, sonnet.AI.DEFAULT_MONITOR_MODEL);
  const chosen = await loadAi({ apiKey: "", model: "openai/gpt-5.6-luna", monitorModel: "google/gemma-4-26b-a4b-it", listenBudget: 5, rememberKey: true });
  assert.equal(chosen.AI.aiSettings().model, "openai/gpt-5.6-luna", "2.2 choices are kept");
  assert.equal(chosen.AI.aiSettings().monitorModel, "google/gemma-4-26b-a4b-it");
  assert.equal(chosen.AI.aiSettings().listenBudget, 5);
  chosen.AI.saveAiSettings({ listenBudget: 9999 });
  assert.equal(chosen.stored().listenBudget, 20, "the budget is clamped");
});

test("2.2 settings still on 2.2's defaults move to this release's picks, once", async () => {
  const old = await loadAi({ apiKey: "sk-or-v1-kept", model: "openai/gpt-6-luna", monitorModel: "anthropic/claude-haiku-5.5", listenBudget: 1, rememberKey: true });
  assert.equal(old.AI.aiSettings().model, old.AI.DEFAULT_MODEL);
  assert.equal(old.AI.aiSettings().monitorModel, old.AI.DEFAULT_MONITOR_MODEL);
  assert.equal(old.AI.aiSettings().listenBudget, 2);
  assert.equal(old.stored().picks, 3, "stored, so this happens once");
  assert.equal(old.stored().apiKey, "sk-or-v1-kept");
  const again = await loadAi({ ...old.stored(), model: "openai/gpt-6-luna", monitorModel: "anthropic/claude-haiku-5.5" });
  assert.equal(again.AI.aiSettings().model, "openai/gpt-6-luna", "picked again after the move: kept");
  assert.equal(again.AI.aiSettings().monitorModel, "anthropic/claude-haiku-5.5");
});

test("table transcription without voice samples: the cheap model, and guessed speakers are dropped", async () => {
  const { AI } = await loadAi(null);
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    const lines = [{ speaker: "Alex", text: "Alex, you landed on my Baltic" }, { speaker: "Sam", text: "it's Sam, I'll pay" }, { speaker: "Sam", text: "it's Sam's turn" }, { speaker: "Alex", text: "Alex here, rolling" }];
    return { ok: true, status: 200, json: async () => ({ model: sent.model, choices: [{ message: { content: JSON.stringify({ lines }) } }] }) };
  };
  const lines = await AI.transcribeTable("UklGRg==", { players: [{ name: "Sam" }, { name: "Alex" }] });
  assert.equal(sent.model, AI.AUDIO_MODEL);
  assert.deepEqual(sent.reasoning, { enabled: false }, "plain transcription needs no thinking");
  assert.equal(sent.max_tokens, 800);
  assert.deepEqual(lines.map(l => l.speaker), [null, "Sam", null, "Alex"], "only people who say who they are");
  assert.equal(AI.namesSelf("I’m Sam", "Sam"), true);
  assert.equal(AI.namesSelf("I'm Samantha", "Sam"), false);
});

test("push-to-talk: plain transcription that knows the players' names", async () => {
  const { AI } = await loadAi(null);
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ usage: { cost: 0.00005 }, choices: [{ message: { content: "\"Jo, Boardwalk is mine.\"" } }] }) };
  };
  assert.equal(await AI.transcribeWav("UklGRg==", { language: "en", names: ["Sam", "Jo"] }), "Jo, Boardwalk is mine.");
  assert.equal(sent.model, AI.AUDIO_MODEL);
  assert.deepEqual(sent.reasoning, { enabled: false });
  assert.equal(sent.response_format, undefined, "plain text, not JSON");
  assert.match(sent.messages[0].content[0].text, /The players are Sam, Jo: spell their names exactly so\./);
  assert.equal(AI.sessionSpend().by.voice.calls, 1);
  delete globalThis.fetch;
});

test("table transcription: speakers are matched to players or left unknown, and spend is tracked per purpose", async () => {
  const { AI } = await loadAi(null);
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  const requests = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, auth: init.headers.Authorization });
    const content = body.response_format
      ? JSON.stringify({ lines: [{ speaker: "sam", text: " I'll buy  it " }, { speaker: "Bob", text: "nice" }, { speaker: "?", text: "" }, { speaker: "Alex", text: "that's 60" }] })
      : JSON.stringify({ events: [] });
    return { ok: true, status: 200, json: async () => ({ model: body.model, usage: { cost: 0.0004 }, choices: [{ message: { content } }] }) };
  };
  const lines = await AI.transcribeTable("UklGRg==", { players: [{ name: "Sam" }, { name: "Alex" }], samples: [{ name: "Sam", wav: "AAAA" }], language: "en" });
  assert.deepEqual(lines, [{ speaker: "Sam", text: "I'll buy it" }, { speaker: null, text: "nice" }, { speaker: "Alex", text: "that's 60" }]);
  const sent = requests[0].body;
  assert.equal(sent.model, AI.SPEAKER_MODEL, "voice samples go to the model that can tell voices apart");
  assert.deepEqual(sent.reasoning, { effort: "minimal" });
  assert.equal(sent.max_tokens, 2300);
  assert.equal(requests[0].auth, "Bearer sk-or-v1-dummy-for-tests");
  assert.deepEqual(sent.messages[0].content.filter(p => p.type === "input_audio").map(p => p.input_audio.data), ["AAAA", "UklGRg=="], "the voice sample goes before the table audio");
  await AI.chatJson({ system: "s", user: "u", model: AI.DEFAULT_MONITOR_MODEL, purpose: "monitor" });
  await AI.chatJson({ system: "s", user: "u" });
  assert.equal(requests[2].body.model, AI.DEFAULT_MODEL, "the clerk's calls use the general model");
  const spend = AI.sessionSpend();
  assert.equal(spend.calls, 3);
  assert.deepEqual(Object.keys(spend.by).sort(), ["audio", "clerk", "monitor"]);
  assert.ok(Math.abs(AI.listeningSpend() - 0.0008) < 1e-9, "listening = monitor + audio, not the clerk");
  delete globalThis.fetch;
});

test("voice activity: steady noise is ignored, speech becomes one utterance, clicks and blips are dropped", async () => {
  const { createSegmenter } = await import("../public/js/listener.js");
  const rate = 16000, chunk = 1600; // 100 ms
  const tone = (amp, ms) => { const out = []; for (let k = 0; k < ms / 100; k += 1) { const c = new Float32Array(chunk); for (let i = 0; i < chunk; i += 1) c[i] = amp * Math.sin(((k * chunk + i) / rate) * 2 * Math.PI * 220); out.push(c); } return out; };
  const segments = [], speech = [];
  const seg = createSegmenter({ rate, onSegment: s => segments.push(s.length / rate), onSpeech: on => speech.push(on) });
  const feed = list => list.forEach(c => seg.push(c));
  feed(tone(0.02, 3000)); // a fan or a fridge
  assert.equal(segments.length, 0);
  feed(tone(0.3, 1200)); // someone talks for 1.2 s
  feed(tone(0.02, 1200)); // then pauses
  assert.equal(segments.length, 1);
  assert.ok(segments[0] > 1.4 && segments[0] < 2.8, `utterance of ${segments[0]} s`);
  assert.deepEqual(speech, [true, false]);
  feed(tone(0.4, 100)); feed(tone(0.02, 1500)); // a click: one loud chunk
  feed(tone(0.4, 200)); feed(tone(0.02, 1500)); // a blip: too short to be speech
  assert.equal(segments.length, 1);
  feed(tone(0.3, 16_000)); // a monologue is cut at 15 s
  assert.equal(segments.length, 2);
  assert.ok(segments[1] <= 15.5);
});
