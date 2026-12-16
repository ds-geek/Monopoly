/**
 * OpenRouter client. One key (entered in Settings, stored only on this device) reaches every
 * model the app uses: the clerk, regulator conditions, market headlines, and audio transcription.
 * OpenRouter allows direct browser calls, so the installed app and any static host work alike.
 */

const SETTINGS_KEY = "boardroom-chaos-ai-v2";
const ENDPOINT = "https://openrouter.ai/api/v1";

/**
 * Chosen by running the app's own prompts (rulings, trades, rent, table talk, three-voice
 * recordings) through each candidate and weighing accuracy against speed and price: a game
 * night should cost cents. The clerk gets a strong, inexpensive general model; the always-on
 * monitor the fastest accurate one; audio goes to Gemini (see SPEAKER_MODEL).
 */
export const MODELS = Object.freeze([
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna", note: "best value" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", note: "most capable" },
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", note: "fastest" }
]);
/** The clerk answers when asked (a tap or "clerk, …"); the monitor follows table talk continuously. */
export const DEFAULT_MODEL = "openai/gpt-6-luna";
export const DEFAULT_MONITOR_MODEL = "anthropic/claude-haiku-5.5";
/** Plain transcription: push-to-talk, and listening before anyone has taught the app their voice. */
export const AUDIO_MODEL = "google/gemini-3.5-flash-lite";
/** Telling voices apart from samples. The lighter model labels speakers by the names it hears; this one, with light reasoning, matches voices. */
export const SPEAKER_MODEL = "google/gemini-3.8-flash";
/** 2.0 and 2.1 offered these; a table that picked one moves to the default that replaced them. */
const RETIRED_MODELS = new Set(["anthropic/claude-haiku-5.5", "openai/gpt-5.6-luna", "google/gemini-3.5-flash-lite", "deepseek/deepseek-v4.1-flash"]);

const DEFAULTS = Object.freeze({
  apiKey: "", model: DEFAULT_MODEL, monitorModel: DEFAULT_MONITOR_MODEL, headlines: true, voice: "auto", rememberKey: true,
  listenEngine: "auto", listenBudget: 1
});

let settings = { ...DEFAULTS };
let sessionKey = "";
let spend = { calls: 0, cost: 0, by: {} };

const V1_SETTINGS_KEY = "boardroom-chaos-ai-settings-v1";

try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
  if (saved && typeof saved === "object") {
    // 2.0 and 2.1 had one model and no monitor. The clerk keeps a choice that is still offered
    // (Sonnet) and otherwise moves to the new default; the monitor starts on its own default.
    const legacy = !("monitorModel" in saved);
    settings = { ...DEFAULTS, ...saved };
    if (legacy && RETIRED_MODELS.has(saved.model)) settings.model = DEFAULT_MODEL;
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
export const aiReady = () => Boolean(apiKey());
export const sessionSpend = () => ({ calls: spend.calls, cost: spend.cost, by: { ...spend.by } });
/** Spent this session on always-on listening (the monitor and table transcription). */
export const listeningSpend = () => (spend.by.monitor?.cost || 0) + (spend.by.audio?.cost || 0);
export function modelLabel(id = settings.model) {
  return MODELS.find(m => m.id === id)?.label || id;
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
    max_tokens: maxTokens
  };
  if (typeof temperature === "number") body.temperature = temperature;
  const payload = await request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, timeoutMs);
  track(payload, purpose);
  return { data: extractJson(messageText(payload)), model: payload.model || model };
}

/** Speech to text: a WAV recording sent to an audio-capable model. */
export async function transcribeWav(base64Wav, { language = "en" } = {}) {
  const payload = await request("/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: AUDIO_MODEL,
      max_tokens: 400,
      messages: [{ role: "user", content: [
        { type: "text", text: `Transcribe this recording verbatim (language: ${language}). It is table talk from a Monopoly game: player names, property names like Boardwalk or B. & O. Railroad, and dollar amounts. Reply with only the words spoken.` },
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
  model ||= samples.length ? SPEAKER_MODEL : AUDIO_MODEL;
  const content = [{ type: "text", text: `Transcribe this recording of table talk during a board game (language: ${language}). Players: ${names.join(", ") || "unknown"}. Expect player names, property names like Boardwalk or B. & O. Railroad, and dollar amounts.${samples.length ? " Short voice samples of some players come first, to help tell voices apart." : ""}
Return JSON {"lines":[{"speaker":"a player name or ?","text":"the exact words"}]}: one line per speaker turn, in order; start a new line only when the voice changes. Name a speaker only when you are confident: the voice matches a sample, or the speaker says who they are ("it's Sam", "I'm Sam"). A name used in a sentence ("Sam pays Alex 200") does not tell you who is speaking. Otherwise use "?". Leave out silence, noise and unintelligible speech; if nothing was said, return {"lines":[]}.` }];
  for (const sample of samples) content.push({ type: "text", text: `Voice sample: ${sample.name}` }, { type: "input_audio", input_audio: { data: sample.wav, format: "wav" } });
  content.push({ type: "text", text: "Table audio:" }, { type: "input_audio", input_audio: { data: base64Wav, format: "wav" } });
  const payload = await request("/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model, max_tokens: 800, temperature: 0, response_format: { type: "json_object" }, messages: [{ role: "user", content }], ...(model === SPEAKER_MODEL ? { reasoning: { effort: "low" } } : {}) })
  }, 45_000);
  track(payload, "audio");
  const data = extractJson(messageText(payload));
  const known = new Map(names.map(n => [n.toLowerCase(), n]));
  return (Array.isArray(data.lines) ? data.lines : []).slice(0, 20).map(line => {
    const text = String(line?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
    let speaker = known.get(String(line?.speaker || "").trim().toLowerCase()) || null;
    // With no voice samples, a speaker is known only when they say who they are; otherwise
    // models tend to name whoever is mentioned ("Alex, you owe me" is not Alex talking).
    if (speaker && !samples.length && !namesSelf(text, speaker)) speaker = null;
    return { speaker, text };
  }).filter(line => line.text);
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "I'm Sam", "it's Sam", "this is Sam", "Sam here" (but not "it's Sam's turn"). */
export function namesSelf(text, name) {
  const n = escapeRegExp(name);
  return new RegExp(`(?:\\b(?:i['’]?m|i am|it['’]?s|this is)\\s+${n}|^\\s*${n}\\s+here)(?!['’]s)\\b`, "i").test(text);
}

/** Check the key and report remaining credit. */
export async function testKey() {
  const payload = await request("/key", { method: "GET" }, 20_000);
  const data = payload?.data || {};
  return { label: data.label || "OpenRouter key", remaining: data.limit_remaining ?? null, limit: data.limit ?? null, usage: data.usage ?? null };
}
