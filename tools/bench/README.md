# Model benchmark

These scripts run the app's own AI calls (the clerk, the monitor, conditions and headlines, table
listening) against any OpenRouter model. They use the app's real prompts, parsing and game engine,
so a score is what players would see. Re-run them when new models come out; the picks in
`public/js/ai.js` came from these runs.

```sh
export OPENROUTER_API_KEY=sk-or-…   # costs a few cents per model
node tools/bench/clerk.mjs   meta/muse-ember-1.1@minimal moonshotai/kimi-k3.1-pro@off
node tools/bench/monitor.mjs tencent/hy4-flash@off qwen/qwen3.8-flash@off
node tools/bench/extra.mjs   tencent/hy4-flash@off
node tools/bench/hard.mjs    meta/muse-ember-1.1@minimal
node tools/bench/voices.mjs  # once: makes the test speech for audio.mjs (about 10¢)
node tools/bench/audio.mjs   google/gemini-3.8-flash@minimal xiaomi/mimo-v2.6-flash@off
```

Each argument is `model@mode`. Modes:

| Mode | Sends |
|---|---|
| `default` | no reasoning setting (the provider's default) |
| `off`, `none` | `reasoning: {enabled: false}` or `{effort: "none"}` |
| `minimal`, `low`, `medium` | that reasoning effort, with a token cap raised so thinking can't crowd out the answer |

Every request requires providers that honour all its parameters (JSON mode included). Add `+any`
where that leaves no endpoint (some models have none that take JSON mode with a temperature), or
`+fast` to ask for the lowest-latency provider. `REPEAT` sets rounds, `PAR` parallel models, and
`OUT` the results file (default `tools/bench/results/<script>.json`).

| Script | What it checks |
|---|---|
| `clerk.mjs` | 19 requests: rent, cards, building, trades, loans, bankruptcy, rules questions, an ambiguous request. Full marks need the right actions in a plan the engine accepts as a whole; asking a sensible question scores half. |
| `hard.mjs` | 5 judgment calls: an unfiled contract, a player who can't pay, a merger (which players file in the Deals tab). |
| `monitor.mjs` | 15 snippets of table talk: what happened (rent, fines, jail, two events at once), what didn't (jokes, plans, waived rent, something already recorded). |
| `extra.mjs` | Regulator conditions and market headlines: valid mechanics, length, tickers. |
| `audio.mjs` | 4 dialogues between 4 voices: who said what (with voice samples), and the names, amounts and properties heard (without). |

## Results, December 2026

Three rounds of each case, with each model at its best reasoning setting. Costs are what OpenRouter
billed, after prompt caching; times are medians, measured from a cloud server.

**Clerk** (57 requests, then 38 more for the leaders, plus the 15 judgment calls)

| Model | Score | Exactly right | Cost per request | Median |
|---|---|---|---|---|
| **Muse Ember 1.1** (Meta), minimal | 100% | 57/57, then 37/38 and 15/15 | $0.00008 | 0.8 s |
| Claude Sonnet 5.5 | 98% | 56/57, then 38/38 | $0.0072 | 3.1 s |
| Kimi K3.1 Pro (Moonshot), off | 96% | 54/57, then 36/38 and 15/15 | $0.0037 | 1.3 s |
| Seed 2.0 Lite (ByteDance), off | 95% | 54/57 | $0.0011 | 3.0 s |
| GPT-6 Luna | 94% | 51/57 (5 questions), then 35/38 and 14/15 | $0.00017 | 2.3 s |
| Claude Haiku 5.5 | 94% | 50/57 (7 questions) | $0.00045 | 2.9 s |
| DeepSeek V4.1 Flash, low | 93% | 52/57, then 35/38 and 15/15 | $0.00022 | 1.9 s |
| Qwen4 35B-A3B, low | 93% | 52/57 | $0.0002 | 1.4 s |
| GLM 5.3 (Z.ai), low | 92% | 52/57, then 36/38 and 14/15 | $0.0008 | 1.4 s |
| Qwen3.8 Flash, off | 92% | 52/57 | $0.00017 | 2.1 s |
| HY4 (Tencent), off | 90% | 50/57 | $0.00025 | 4.6 s |
| Gemma 4 31B, off | 89% | 50/57 | $0.00042 | 1.0 s |

The score counts a sensible question instead of an answer as half right.

Screened out earlier: DeepSeek V4 Flash and V4 Pro, Qwen3.7 Plus, Qwen4 Max, GLM 5.3 Flash,
MiniMax M3 and M3.1 Flash, HY4 Flash, Seed 2.0 Mini, MiMo V2.6 Flash, Ling 3.1 Flash,
Step 3.7 Flash, ERNIE 5.5 Flash, gpt-oss-120b, Mistral Small, Nemotron 3.5 Lightning and
3 Super, Gemini 3.1 Flash Lite.

**Monitor** (45 checks)

| Model | Right | Cost per check | Median |
|---|---|---|---|
| **HY4 Flash** (Tencent), off | 45/45 (and 30/30 in screening) | $0.000011 | 0.6 s |
| Qwen3.8 Flash, off | 45/45 | $0.000135 | 1.2 s |
| Gemma 4 26B-A4B, off | 44/45 | $0.000057 | 0.4 s |
| Gemini 3.1 Flash Lite | 44/45 | $0.000288 | 0.9 s |
| Muse Ember 1.1, low | 44/45 | $0.000128 | 1.0 s |
| GPT-6 Luna | 42/45 | $0.000128 | 1.1 s |
| DeepSeek V4 Flash, off | 42/45 | $0.000034 | 0.5 s |
| Ling 3.1 Flash, off | 42/45 | $0.000025 | 1.5 s |
| Qwen4 35B-A3B, off | 41/45 | $0.000039 | 0.4 s |
| Claude Haiku 5.5 | 41/45 | $0.000188 | 1.2 s |

**Conditions and headlines** (6 calls, then 10 for the leaders)

| Model | Right | Cost per call | Notes |
|---|---|---|---|
| **GLM 5.3** (Z.ai), low | 6/6, 10/10 | $0.0002 | the funniest; jokes about the game itself |
| DeepSeek V4.1 Flash, low | 10/10 | $0.00012 | good, but guesses players' genders |
| Kimi K3.1 Pro, off | 6/6, 10/10 | $0.0011 | good, office humour |
| Muse Ember 1.1, minimal | 7/10 | $0.00006 | filed headlines under the ticker instead of the company |
| HY4 Flash, off | 6/6 | $0.000017 | one headline came out garbled |
| Claude Haiku 5.5 | 2/6 | $0.0002 | ran out of tokens while thinking |

Qwen4 35B, Gemma 4 31B, GPT-6 Luna and Qwen3.8 Flash also passed 6/6; whether a joke lands is a
judgment call, so read the outputs in `results/extra.json`.

**Listening** (16 clips with the players' voice samples, 4 without)

| Model | Speakers right, with samples | Every key word, without | Cost per clip, with samples | Median |
|---|---|---|---|---|
| **Gemini 3.8 Flash**, minimal | 16/16 (7/8 earlier) | 4/4 | $0.0011 | 3.3 s |
| Qwen3.8 Omni Flash, low | 12/16 | 4/4 | $0.00026 | 4.6 s |
| **MiMo V2.6 Flash** (Xiaomi), off | 8/16 | 4/4 | $0.00006 | 1.1 s |
| Qwen3.8 Omni Flash, off | 8/16 | 4/4 | $0.0001 | 2.1 s |
| Gemini 3.5, 3.1 and 2.5 Flash Lite | 0/8 each | 4/4, 4/4, 3/4 | $0.00035–0.00056 | 1.6–2.2 s |

So the app hears with MiMo (about $0.00005 and 0.7 s a clip without samples) when it doesn't need
to know voices, and switches to Gemini 3.8 Flash once players record samples. A voice nobody
recorded was mislabelled by every model.

## Caveats

- The cases are small: a model a point behind another is not reliably worse.
- The voices are synthetic and the room is quiet. Real tables are noisier.
- OpenRouter routes each request to one of several providers. Prices and speed differ by provider
  (one model ranged from $0.19 to $4.60 per million input tokens), so re-run before trusting old
  numbers.
