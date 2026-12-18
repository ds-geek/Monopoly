// Shared harness: run the app's own AI calls against any model with chosen request options.
// Each config is "model@mode[+any|+fast]"; the fetch wrapper swaps in the model and options per call.
// Modes: default (no reasoning setting), off, none, minimal, low, medium. +any lets OpenRouter use
// providers that ignore some parameters (needed where JSON mode plus temperature has no endpoint);
// +fast asks for the lowest-latency provider.
import { mkdirSync } from "node:fs";
const KEY = process.env.OPENROUTER_API_KEY || "";
if (!/^sk-or-/.test(KEY)) { console.error("Set OPENROUTER_API_KEY to an OpenRouter key (sk-or-…)."); process.exit(1); }
const store = new Map([["boardroom-chaos-ai-v2", JSON.stringify({ apiKey: KEY, picks: 3 })]]);
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
const { AsyncLocalStorage } = await import("node:async_hooks");
export const ctx = new AsyncLocalStorage();

/** Request options per mode. maxTokens: raised when the model thinks, so thinking cannot crowd out the answer. */
export const MODES = {
  default: () => ({}),
  off: () => ({ reasoning: { enabled: false } }),
  none: () => ({ reasoning: { effort: "none" } }),
  minimal: big => ({ reasoning: { effort: "minimal" }, max_tokens: big }),
  low: big => ({ reasoning: { effort: "low" }, max_tokens: big }),
  medium: big => ({ reasoning: { effort: "medium" }, max_tokens: big })
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const c = ctx.getStore();
  if (!c) return realFetch(url, init);
  const body = JSON.parse(init.body);
  body.model = c.model;
  const sys = body.messages?.[0];
  if (sys?.role === "system") {
    const text = Array.isArray(sys.content) ? sys.content.map(p => p.text).join("") : sys.content;
    sys.content = c.model.startsWith("anthropic/") ? [{ type: "text", text, cache_control: { type: "ephemeral" } }] : text;
  }
  // The app adds its own picks' settings; drop them so "model@mode" is measured as named.
  delete body.reasoning;
  Object.assign(body, c.extra);
  body.provider = { require_parameters: true, ...(c.provider || {}) };
  const res = await realFetch(url, { ...init, body: JSON.stringify(body) });
  const json = await res.clone().json().catch(() => null);
  c.calls.push({ usage: json?.usage, provider: json?.provider, finish: json?.choices?.[0]?.finish_reason, error: json?.error?.message, content: String(json?.choices?.[0]?.message?.content || "").slice(0, 1500) });
  return res;
};

export function parseConfig(spec, big) {
  const [model, mode = "default"] = spec.split("@");
  const [m, prov] = mode.split("+");
  return { spec, model, mode: m, extra: MODES[m](big), provider: prov === "fast" ? { sort: "latency" } : prov === "any" ? { require_parameters: false } : undefined };
}

/** Run fn under a config; returns { result | error, ms, cost, reasoning, provider, finish }. */
export async function runOne(cfg, fn) {
  const c = { ...cfg, calls: [] };
  const t = Date.now();
  let result, error;
  try { result = await ctx.run(c, fn); } catch (e) { error = e.message; }
  const ms = Date.now() - t;
  const u = c.calls.map(x => x.usage || {});
  return { result, error, ms, cost: u.reduce((a, x) => a + (Number(x.cost) || 0), 0), reasoning: u.reduce((a, x) => a + (x.completion_tokens_details?.reasoning_tokens || 0), 0),
    prompt: u.reduce((a, x) => a + (x.prompt_tokens || 0), 0), cached: u.reduce((a, x) => a + (x.prompt_tokens_details?.cached_tokens || 0), 0), completion: u.reduce((a, x) => a + (x.completion_tokens || 0), 0),
    provider: c.calls.map(x => x.provider).filter(Boolean).join(","), finish: c.calls.map(x => x.finish).filter(Boolean).join(","), apiError: c.calls.map(x => x.error).filter(Boolean).join(","), content: c.calls.map(x => x.content).join("\n") };
}

export function summarize(rows) {
  const n = rows.length, ok = rows.filter(r => r.ok).length, cost = rows.reduce((a, r) => a + r.cost, 0), ms = rows.map(r => r.ms).sort((a, b) => a - b);
  const pct = p => ms[Math.min(n - 1, Math.floor(p * n))] || 0;
  const errors = rows.filter(r => r.error).length;
  const providers = [...new Set(rows.flatMap(r => (r.provider || "").split(",")).filter(Boolean))];
  return { n, ok, cost: cost / Math.max(1, n), median: pct(0.5), p90: pct(0.9), errors, reasoning: Math.round(rows.reduce((a, r) => a + r.reasoning, 0) / Math.max(1, n)), providers };
}

/** Where results are written: tools/bench/results/<name>.json, or $OUT. */
export function resultsFile(name) {
  if (process.env.OUT) return process.env.OUT;
  const dir = new URL("results/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  return new URL(`${name}.json`, dir);
}

/** Limited parallelism. */
export async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
