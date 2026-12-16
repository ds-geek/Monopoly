/**
 * OpenRouter client. One key (entered in Settings, stored only on this device) reaches every
 * model the app uses: the clerk, regulator conditions, market headlines, and audio transcription.
 * OpenRouter allows direct browser calls, so the installed app and any static host work alike.
 */

const SETTINGS_KEY = "boardroom-chaos-ai-v2";
const ENDPOINT = "https://openrouter.ai/api/v1";

export const MODELS = Object.freeze([
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", note: "Fast and cheap — recommended" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", note: "Sharper rulings, ~20× the cost" },
  { id: "openai/gpt-5.6-luna", label: "GPT-5.6 Luna", note: "Budget alternative" },
  { id: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", note: "Fast, multimodal" },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", note: "Cheapest" }
]);
export const DEFAULT_MODEL = MODELS[0].id;
export const AUDIO_MODEL = "google/gemini-3.5-flash-lite";

const DEFAULTS = Object.freeze({ apiKey: "", model: DEFAULT_MODEL, headlines: true, voice: "auto", rememberKey: true });

let settings = { ...DEFAULTS };
let sessionKey = "";
let spend = { calls: 0, cost: 0 };

const V1_SETTINGS_KEY = "boardroom-chaos-ai-settings-v1";

try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
  if (saved && typeof saved === "object") settings = { ...DEFAULTS, ...saved };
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
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* storage full or blocked */ }
  return aiSettings();
}

export function forgetKey() {
  sessionKey = "";
  saveAiSettings({ apiKey: "" });
}

const apiKey = () => (sessionKey || settings.apiKey || "").trim();
export const aiReady = () => Boolean(apiKey());
export const sessionSpend = () => ({ ...spend });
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

function track(payload) {
  spend.calls += 1;
  spend.cost += Number(payload?.usage?.cost) || 0;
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
export async function chatJson({ system, user, maxTokens = 1200, model = settings.model, timeoutMs = 45_000, temperature }) {
  const body = {
    model,
    messages: [{ role: "system", content: `${system}\n\nRespond with one JSON object and nothing else.` }, { role: "user", content: user }],
    response_format: { type: "json_object" },
    max_tokens: maxTokens
  };
  if (typeof temperature === "number") body.temperature = temperature;
  const payload = await request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, timeoutMs);
  track(payload);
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
  track(payload);
  return messageText(payload).trim().replace(/^"|"$/g, "");
}

/** Check the key and report remaining credit. */
export async function testKey() {
  const payload = await request("/key", { method: "GET" }, 20_000);
  const data = payload?.data || {};
  return { label: data.label || "OpenRouter key", remaining: data.limit_remaining ?? null, limit: data.limit ?? null, usage: data.usage ?? null };
}
