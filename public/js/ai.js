/**
 * OpenRouter client. One key (entered in Settings, stored only on this device) reaches every
 * model the app uses: the clerk, regulator conditions, market headlines, and audio transcription.
 * OpenRouter allows direct browser calls, so the installed app and any static host work alike.
 */

import { latinize, speaksHindi, transcriptionNote } from "./language.js";

const SETTINGS_KEY = "boardroom-chaos-ai-v2";
const ENDPOINT = "https://openrouter.ai/api/v1";

/**
 * Picked per task by running the app's own prompts through models from every lab on OpenRouter,
 * each with its best settings (reasoning off where it only adds delay, the smallest effort where
 * it cannot be turned off, providers that honour JSON mode), and weighing accuracy against speed
 * and price: a game night should cost cents. tools/bench has the tests; README.md the results.
 */
/** The clerk answers when asked (a tap, the mic or "clerk, …"); it also writes conditions and headlines. */
export const CLERK_MODELS = Object.freeze([
  { id: "meta/muse-ember-1.1", label: "Muse Ember 1.1 (Meta)", note: "best value" },
  { id: "deepseek/deepseek-v4.1-flash-1214", label: "DeepSeek V4.1 Flash", note: "open weights" },
  { id: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro", note: "thorough" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", note: "most careful" }
]);
/** The monitor follows table talk while listening, so it runs often: fast and cheap first. */
export const MONITOR_MODELS = Object.freeze([
  { id: "tencent/hy4-flash", label: "HY4 Flash (Tencent)", note: "best value" },
  { id: "qwen/qwen3.8-flash", label: "Qwen3.8 Flash", note: "also accurate" },
  { id: "google/gemma-4-26b-a4b-it", label: "Gemma 4 26B", note: "fastest" },
  { id: "meta/muse-ember-1.1", label: "Muse Ember 1.1 (Meta)", note: "the clerk's model" }
]);
export const DEFAULT_MODEL = "meta/muse-ember-1.1";
export const DEFAULT_MONITOR_MODEL = "tencent/hy4-flash";
/** Plain transcription: push-to-talk, and listening before anyone has taught the app their voice. */
export const AUDIO_MODEL = "xiaomi/mimo-v2.6-flash";
/** Telling voices apart from samples: the only model that matched four voices reliably. */
export const SPEAKER_MODEL = "google/gemini-3.8-flash";
/**
 * Plain transcription at a table that speaks Hindi or Hinglish: the one cheap model that heard every
 * name, property and amount in both scripts (MiMo missed English names inside Hindi sentences).
 */
export const HINDI_AUDIO_MODEL = "meta/muse-ember-1.1";
export const audioModel = language => (speaksHindi(language) ? HINDI_AUDIO_MODEL : AUDIO_MODEL);
/** The monitor at a Hindi or Hinglish table, while Settings keep the default: HY4 Flash missed Hindi events. */
export const HINDI_MONITOR_MODEL = "meta/muse-ember-1.1";
/** Regulator conditions and market headlines, written in the background: the funniest in testing. */
export const WRITER_MODEL = "z-ai/glm-5.3";

/**
 * Request options that each model was measured with. Reasoning stays off where it only adds delay,
 * and at the smallest effort where a model cannot turn it off; require_parameters keeps requests
 * on providers that honour JSON mode. Models not listed are sent as they are.
 */
const PROFILES = Object.freeze({
  "meta/muse-ember-1.1": { reasoning: { effort: "minimal" }, strict: true },
  "deepseek/deepseek-v4.1-flash-1214": { reasoning: { effort: "low" }, strict: true },
  "moonshotai/kimi-k3.1-pro": { reasoning: { enabled: false }, strict: true },
  "tencent/hy4-flash": { reasoning: { enabled: false }, strict: true },
  "qwen/qwen3.8-flash": { reasoning: { enabled: false }, strict: true },
  "google/gemma-4-26b-a4b-it": { reasoning: { enabled: false }, strict: true },
  "xiaomi/mimo-v2.6-flash": { reasoning: { enabled: false }, strict: true },
  "google/gemini-3.8-flash": { reasoning: { effort: "minimal" } },
  "z-ai/glm-5.3": { reasoning: { effort: "low" }, strict: true }
});

/** The fields a model's profile adds to a request. Room for thinking is added on top of the answer's budget. */
export function requestOptions(model, maxTokens) {
  const profile = PROFILES[model];
  if (!profile) return { max_tokens: maxTokens };
  return {
    max_tokens: maxTokens + (profile.reasoning?.effort ? 1500 : 0),
    ...(profile.reasoning ? { reasoning: profile.reasoning } : {}),
    ...(profile.strict ? { provider: { require_parameters: true } } : {})
  };
}

/** 2.0 and 2.1 offered these; a table that picked one moves to the default that replaced them. */
const RETIRED_MODELS = new Set(["anthropic/claude-haiku-5.5", "openai/gpt-5.6-luna", "google/gemini-3.5-flash-lite", "deepseek/deepseek-v4.1-flash"]);
/** 2.2's defaults. A table still on them gets this release's picks; a model someone chose stays. */
const FORMER_DEFAULTS = Object.freeze({ model: "openai/gpt-6-luna", monitorModel: "anthropic/claude-haiku-5.5", listenBudget: 1 });
/** Bump when the defaults change, so that tables on the old defaults move to the new ones once. */
const PICKS = 3;

const DEFAULTS = Object.freeze({
  apiKey: "", model: DEFAULT_MODEL, monitorModel: DEFAULT_MONITOR_MODEL, headlines: true, voice: "auto", rememberKey: true,
  listenEngine: "auto", listenBudget: 2, picks: PICKS
});

let settings = { ...DEFAULTS };
let sessionKey = "";
let spend = { calls: 0, cost: 0, by: {} };

const V1_SETTINGS_KEY = "boardroom-chaos-ai-settings-v1";

try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
  if (saved && typeof saved === "object") {
    // 2.0 and 2.1 had one model and no monitor: the clerk keeps a choice that is still offered
    // (Sonnet) and otherwise moves to the new default. 2.2 settings still on 2.2's defaults move
    // to this release's picks. The monitor starts on its own default.
    const legacy = !("monitorModel" in saved), stale = (Number(saved.picks) || 0) < PICKS;
    settings = { ...DEFAULTS, ...saved, picks: PICKS };
    if (legacy ? RETIRED_MODELS.has(saved.model) : stale && saved.model === FORMER_DEFAULTS.model) settings.model = DEFAULT_MODEL;
    if (stale && saved.monitorModel === FORMER_DEFAULTS.monitorModel) settings.monitorModel = DEFAULT_MONITOR_MODEL;
    if (stale && saved.listenBudget === FORMER_DEFAULTS.listenBudget) settings.listenBudget = DEFAULTS.listenBudget;
    if (stale) localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }
  else {
    // Version 1 kept one provider key; an OpenRouter key carries straight over.
    const v1 = JSON.parse(localStorage.getItem(V1_SETTINGS_KEY) || "null");
    const key = typeof v1?.apiKey === "string" ? v1.apiKey.trim() : "";
    if (v1?.provider === "openrouter" && /^sk-or-[\w-]{8,}$/.test(key)) {
      settings = { ...DEFAULTS, apiKey: key, rememberKey: v1.rememberKeys !== false };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    }
  }
} catch { /* first run */ }
if (typeof settings.apiKey !== "string") settings.apiKey = "";

export function aiSettings() {
  return { ...settings, apiKey: apiKey() };
}

export function saveAiSettings(patch) {
  // Keep the key for this session whatever happens to "remember", unless a new one (or "") is given.
  const current = apiKey();
  settings = { ...settings, ...patch };
  sessionKey = typeof patch.apiKey === "string" ? patch.apiKey.trim() : current;
  settings.apiKey = settings.rememberKey ? sessionKey : "";
  settings.model = String(settings.model || "").trim() || DEFAULT_MODEL;
  settings.monitorModel = String(settings.monitorModel || "").trim() || DEFAULT_MONITOR_MODEL;
  settings.listenBudget = Math.max(0.1, Math.min(20, Number(settings.listenBudget) || DEFAULTS.listenBudget));
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage full or blocked */ }
  return aiSettings();
}

export function forgetKey() {
  sessionKey = "";
  saveAiSettings({ apiKey: "" });
}

const apiKey = () => (sessionKey || settings.apiKey || "").trim();
/** The model that follows table talk at this table: the one picked in Settings, or Muse Ember for Hindi while Settings keep the default. */
export const monitorModelFor = language => (speaksHindi(language) && settings.monitorModel === DEFAULT_MONITOR_MODEL ? HINDI_MONITOR_MODEL : settings.monitorModel);
export const aiReady = () => Boolean(apiKey());
export const sessionSpend = () => ({ calls: spend.calls, cost: spend.cost, by: { ...spend.by } });
/** Spent this session on always-on listening (the monitor and table transcription). */
export const listeningSpend = () => (spend.by.monitor?.cost || 0) + (spend.by.audio?.cost || 0);
export function modelLabel(id = settings.model) {
  return [...CLERK_MODELS, ...MONITOR_MODELS].find(m => m.id === id)?.label || id;
}

export class AiError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

function friendly(status, payload) {
  const detail = payload?.error?.message || payload?.message || "";
  if (status === 401) return "OpenRouter rejected the API key. Check it in Settings.";
  if (status === 402) return "The OpenRouter account is out of credits.";
  if (status === 429) return "OpenRouter is rate-limiting requests. Try again in a moment.";
  if (status === 408 || status === 504) return "The model took too long to answer.";
  return detail ? `OpenRouter: ${detail}` : `OpenRouter returned HTTP ${status}.`;
}

async function request(path, init, timeoutMs) {
  const key = apiKey();
  if (!key) throw new AiError("Add your OpenRouter API key in Settings to use the AI clerk.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${ENDPOINT}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, "X-Title": "Boardroom Chaos", ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.error) throw new AiError(friendly(response.status || payload?.error?.code, payload), response.status);
    return payload;
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error?.name === "AbortError") throw new AiError("The model took too long to answer.");
    throw new AiError(navigator.onLine === false ? "This device is offline." : "Could not reach OpenRouter. Check the connection.");
  } finally {
    clearTimeout(timer);
  }
}

function track(payload, purpose = "other") {
  const cost = Number(payload?.usage?.cost) || 0;
  spend.calls += 1;
  spend.cost += cost;
  const bucket = spend.by[purpose] || (spend.by[purpose] = { calls: 0, cost: 0 });
  bucket.calls += 1;
  bucket.cost += cost;
}

/** Parse JSON out of model text, tolerating code fences and stray prose around the object. */
export function extractJson(text) {
  const clean = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(clean); } catch { /* fall through */ }
  const start = clean.indexOf("{"), end = clean.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(clean.slice(start, end + 1)); } catch { /* fall through */ }
  }
  throw new AiError("The model's answer was not valid JSON.");
}

function messageText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map(part => part?.text || "").join("") : String(content || "");
  if (!text.trim()) throw new AiError("The model returned an empty answer.");
  return text;
}

/** One JSON-only chat completion. */
export async function chatJson({ system, user, maxTokens = 1200, model = settings.model, timeoutMs = 45_000, temperature, purpose = "clerk" }) {
  const instructions = `${system}\n\nRespond with one JSON object and nothing else.`;
  const body = {
    model,
    // Claude models cache the long, unchanging system prompt (the clerk's carries the whole
    // rulebook), so repeat calls within a few minutes pay a tenth of the price for it. Other
    // providers cache prefixes automatically.
    messages: [
      { role: "system", content: model.startsWith("anthropic/") ? [{ type: "text", text: instructions, cache_control: { type: "ephemeral" } }] : instructions },
      { role: "user", content: user }
    ],
    response_format: { type: "json_object" },
    ...requestOptions(model, maxTokens)
  };
  if (typeof temperature === "number") body.temperature = temperature;
  const payload = await request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, timeoutMs);
  track(payload, purpose);
  return { data: extractJson(messageText(payload)), model: payload.model || model };
}

/** The first sentence of a transcription prompt: "(language: en)" for English, which it was tuned on; for a Hindi table, what to expect and how to write it. */
const opening = (what, language) => (speaksHindi(language) ? `${what}. ${transcriptionNote(language)}` : `${what} (language: ${language}).`);

/** Speech to text: a WAV recording sent to an audio-capable model. language: the table's (en, mixed, hi). */
export async function transcribeWav(base64Wav, { language = "en", names = [] } = {}) {
  const model = audioModel(language);
  const payload = await request("/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model,
      ...requestOptions(model, 400),
      messages: [{ role: "user", content: [
        { type: "text", text: `${opening("Transcribe this recording verbatim", language)} It is table talk from a Monopoly game: player names, property names like Boardwalk or B. & O. Railroad, and dollar amounts.${names.length ? ` The players are ${names.join(", ")}: spell their names exactly so.` : ""} Reply with only the words spoken, without speaker labels.` },
        { type: "input_audio", input_audio: { data: base64Wav, format: "wav" } }
      ] }]
    })
  }, 60_000);
  track(payload, "voice");
  return messageText(payload).trim().replace(/^"|"$/g, "");
}

/**
 * Continuous listening: a clip of table talk → [{ speaker, text }]. Speakers are named only when
 * the model is confident (a voice sample matches, or they name themselves); otherwise null.
 * samples: [{ name, wav }] short recordings of each player, kept for this session only.
 */
export async function transcribeTable(base64Wav, { players = [], samples = [], language = "en", model } = {}) {
  const names = players.map(p => p.name);
  samples = samples.slice(0, 8);
  model ||= samples.length ? SPEAKER_MODEL : audioModel(language);
  const content = [{ type: "text", text: `${opening("Transcribe this recording of table talk during a board game", language)} Players: ${names.join(", ") || "unknown"}. Expect player names, property names like Boardwalk or B. & O. Railroad, and dollar amounts.${samples.length ? " Short voice samples of some players come first, to help tell voices apart." : ""}
Return JSON {"lines":[{"speaker":"a player name or ?","text":"the exact words"}]}: one line per speaker turn, in order; start a new line only when the voice changes. Name a speaker only when you are confident: the voice matches a sample, or the speaker says who they are ("it's Sam", "I'm Sam"). A name used in a sentence ("Sam pays Alex 200") does not tell you who is speaking. Otherwise use "?". Leave out silence, noise and unintelligible speech; if nothing was said, return {"lines":[]}.` }];
  for (const sample of samples) content.push({ type: "text", text: `Voice sample: ${sample.name}` }, { type: "input_audio", input_audio: { data: sample.wav, format: "wav" } });
  content.push({ type: "text", text: "Table audio:" }, { type: "input_audio", input_audio: { data: base64Wav, format: "wav" } });
  const payload = await request("/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model, ...requestOptions(model, 800), temperature: 0, response_format: { type: "json_object" }, messages: [{ role: "user", content }] })
  }, 45_000);
  track(payload, "audio");
  const data = extractJson(messageText(payload));
  const known = new Map(names.map(n => [n.toLowerCase(), n]));
  return (Array.isArray(data.lines) ? data.lines : []).slice(0, 20).map(line => {
    const text = String(line?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
    let speaker = known.get(latinize(String(line?.speaker || "").trim(), names).toLowerCase()) || null; // a name may come back in Devanagari
    // With no voice samples, a speaker is known only when they say who they are; otherwise
    // models tend to name whoever is mentioned ("Alex, you owe me" is not Alex talking).
    if (speaker && !samples.length && !namesSelf(latinize(text, names), speaker)) speaker = null;
    return { speaker, text };
  }).filter(line => line.text);
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const END = "(?![\\p{L}\\p{M}\\p{N}'’])";
const HOON = "(?:hoon|hun|hu|hoo|हूँ|हूं|हु|हू)";
/**
 * "I'm Sam", "it's Sam", "this is Sam", "Sam here" (but not "it's Sam's turn"), and in Hindi
 * "main Sam hoon", "मैं Sam हूँ", "Sam bol raha hoon".
 */
export function namesSelf(text, name) {
  const n = escapeRegExp(name);
  return new RegExp(`(?:\\b(?:i['’]?m|i am|it['’]?s|this is)\\s+${n}|^\\s*${n}\\s+here)${END}`, "iu").test(text)
    || new RegExp(`(?:^|\\s)(?:main|mai|mein|मैं|मै)\\s+${n}\\s+${HOON}${END}`, "iu").test(text)
    || new RegExp(`(?:^|\\s)${n}\\s+(?:bol raha|bol rahi|bol rha|bol rhi|बोल रहा|बोल रही)\\s+${HOON}${END}`, "iu").test(text);
}

/** Check the key and report remaining credit. */
export async function testKey() {
  const payload = await request("/key", { method: "GET" }, 20_000);
  const data = payload?.data || {};
  return { label: data.label || "OpenRouter key", remaining: data.limit_remaining ?? null, limit: data.limit ?? null, usage: data.usage ?? null };
}
