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
node tools/bench/hindi.mjs voices   # once: Hindi and Hinglish test speech (about 10¢)
node tools/bench/hindi.mjs audio   meta/muse-ember-1.1@minimal xiaomi/mimo-v2.6-flash@off
node tools/bench/hindi.mjs monitor meta/muse-ember-1.1@minimal tencent/hy4-flash@off
node tools/bench/hindi.mjs clerk   meta/muse-ember-1.1@minimal
```

Each argument is `model@mode`. Modes:

| Mode | Sends |
|---|---|
| `default` | no reasoning setting (the provider's default) |
| `off`, `none` | `reasoning: {enabled: false}` or `{effort: "none"}` |
| `minimal`, `low`, `medium` | that reasoning effort, with a token cap raised so thinking can't crowd out the answer |

Every request requires providers that honour all its parameters (JSON mode included). Add `+any`
where that leaves no endpoint (some models have none that take JSON mode with a temperature), or
`+fast` to ask for the lowest-latency provider. `REPEAT` sets rounds, `PAR` parallel models,
`CASES` a comma-separated list of case ids to run alone (clerk and hindi), and `OUT` the results
file (default `tools/bench/results/<script>.json`).

| Script | What it checks |
|---|---|
| `clerk.mjs` | 19 requests: rent, cards, building, trades, loans, bankruptcy, rules questions, an ambiguous request. Full marks need the right actions in a plan the engine accepts as a whole; asking a sensible question scores half. |
| `hard.mjs` | 5 judgment calls: an unfiled contract, a player who can't pay, a merger (which players file in the Deals tab). |
| `monitor.mjs` | 15 snippets of table talk: what happened (rent, fines, jail, two events at once), what didn't (jokes, plans, waived rent, something already recorded). |
| `extra.mjs` | Regulator conditions and market headlines: valid mechanics, length, tickers. |
| `audio.mjs` | 4 dialogues between 4 voices: who said what (with voice samples), and the names, amounts and properties heard (without). |
| `hindi.mjs` | The same jobs in Hindi and Hinglish: 4 dialogues transcribed at a Hinglish and a Hindi table (key words heard, and written in the table's script; `SAMPLES=1` adds who said what), 15 snippets for the monitor, and 12 requests for the clerk, which must also answer in the language it was asked in. |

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

Since 2.4 the clerk records a card read aloud as a `card` action, which the app plays, so the card
cases accept it as well as the money moved by hand. A card pays the bank, so a reply that tells the
table its money went into Free Parking now fails: the 2.4 prompt did that on the speeding fine
(55/57), and after the fix Muse Ember scores 57/57.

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

### Hindi and Hinglish

**Transcription** (4 dialogues of Hindi, English and both in one sentence, twice each, at a Hinglish
table that writes Latin letters and at a Hindi table that writes Devanagari)

| Model | Every key word, Hinglish table | Every key word, Hindi table | Right script | Cost per clip | Median |
|---|---|---|---|---|---|
| **Muse Ember 1.1** (Meta), minimal | 8/8 | 8/8 | 16/16 | $0.00012 | 2.7 s |
| Gemini 3.8 Flash, minimal | 8/8 | 8/8 | 16/16 | $0.00065 | 2.1–2.6 s |
| Gemini 4 Hydrogen, minimal | 8/8 | 8/8 | 16/16 | $0.0048 | 4.0 s |
| Qwen3.8 Omni Flash, low | 7/8 | 6/8 | 14/16 | $0.00028 | 9–11 s |
| Gemini 3.5 Flash Lite | 6/8 | 6/8 | 8/16 | $0.00035 | 0.9–1.4 s |
| Gemini 3.1 Flash Lite | 6/8 | 6/8 | 8/16 | $0.00039 | 1.1–1.6 s |
| MiMo V2.6 Flash (Xiaomi), off | 6/8 | 4/8 | 14/16 | $0.00005 | 1.3 s |
| Qwen3.8 Omni Flash, off | 6/8 | 0/8 | 15/16 | $0.00009 | 2.8–3.5 s |
| MiMo V2.6 Pro, off | 4/8 | 2/8 | 15/16 | $0.00017 | 1.7–2.5 s |

MiMo and Qwen missed English names inside Hindi sentences (Kentucky, Park Place) and amounts said
in English; the Flash Lite models wrote Hindi in Latin letters when asked for Devanagari. Nemotron 3
Nano Omni (free) failed every request. With voice samples, Gemini 3.8 Flash got the speakers of 8
of 16 clips right and Qwen3.8 Omni Flash 9 (at three to four times the delay); every one of Gemini's
mistakes took one of the two female voices for the other, which came from the same synthetic speech
engine (it got 16/16 with the English voices). So a Hindi table transcribes with Muse Ember and
still tells voices apart with Gemini 3.8 Flash.

**Monitor** (15 snippets of Hindi and Hinglish talk, in both scripts)

| Model | Right | Cost per check | Median |
|---|---|---|---|
| **Muse Ember 1.1**, minimal | 99/105 (and 29/30 in English) | $0.00005 | 0.6 s |
| Gemma 4 26B, off | 100/105 | $0.000045 | 0.5 s |
| HY4 Flash (Tencent), off | 91/105 | $0.00002 | 0.7 s |
| Gemini 3.1 Flash Lite | 42/45 | $0.00036 | 0.8 s |
| Muse Ember 1.1, low | 42/45 | $0.00013 | 1.1 s |
| Qwen3.8 Flash, off | 41/45 | $0.00016 | 1.3 s |
| DeepSeek V4.1 Flash, off | 40/45 | $0.00005 | 0.5 s |

HY4 Flash, the English pick, missed a luxury tax said in Devanagari and *“main jail ja raha hoon”*
every time. Muse Ember's only misses logged a waived rent as a note, which is harmless; Gemma's
put a player's tax on the bank. So a Hindi table's monitor is Muse Ember.

**Clerk** (14 Hindi and Hinglish requests: actions, questions, rules, chatter, and vague pronouns to
ask about; the reply must be in the player's language: Devanagari for Devanagari, Hinglish in
Latin letters for Hinglish)

| Model | Right | Right language | Cost per request | Median |
|---|---|---|---|---|
| **Muse Ember 1.1**, minimal (final prompt, three rounds) | 42/42 | 42/42 | $0.00009 | 1.0 s |
| Muse Ember 1.1, minimal (first 12 requests, twice) | 24/24 | 24/24 | $0.0001 | 0.9 s |
| DeepSeek V4.1 Flash, low | 21/24 | 24/24 | $0.00013 | 1.5 s |
| Claude Sonnet 5.5 | 23/24 | – | $0.0093 | 3.4 s |
| Kimi K3.1 Pro, off | 20/24 | – | $0.008 | 1.5 s |

DeepSeek, Sonnet and Kimi ran on the first 12 requests with the earlier prompt; Sonnet and Kimi
ran before the language check was fixed, so only their actions are scored. The default clerk
already gets Hindi right, so it stays the clerk at every table.

Repeat runs found two prompt problems, both fixed. Replying in Hinglish made the clerk guess at a
vague pronoun: "usko pachaas de do" (give him or her 50) got the Boardwalk rent proposed in half the
runs, where the English "pay him 50" is always asked about. The prompt now holds Hindi to the same
standard, and two more pronoun cases ("isko do sau de do yaar", "उसे सौ दे दो") check that the fix
is not tuned to one sentence. And a card read aloud got a reply that put its money in Free Parking
(above).

## Caveats

- The cases are small: a model a point behind another is not reliably worse.
- The voices are synthetic and the room is quiet. Real tables are noisier.
- OpenRouter routes each request to one of several providers. Prices and speed differ by provider
  (one model ranged from $0.19 to $4.60 per million input tokens), so re-run before trusting old
  numbers.
