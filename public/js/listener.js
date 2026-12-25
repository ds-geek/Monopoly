/**
 * Continuous listening at the table, feeding the monitor (monitor.js). Two engines:
 *   cloud   the microphone, cut into utterances by voice-activity detection, batched into clips
 *           and transcribed by the OpenRouter audio model with best-effort speaker names (helped
 *           by optional voice samples). Roughly $0.05–0.25 per hour of talk.
 *   device  the phone's own recognizer in a restart loop (Android app) or the browser's continuous
 *           recognizer (Chrome). Free, but it cannot tell voices apart.
 * startListening(...) returns { engine, stop(), pause(on) }.
 */
import { transcribeTable, aiReady } from "./ai.js";
import { nativeSpeech, BrowserRecognition, downsample, encodeWav } from "./speech.js";
import { languageId, recognizerLocale } from "./language.js";

const AudioCtx = () => globalThis.AudioContext || globalThis.webkitAudioContext;
const MIC = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } };

export function listenEngines() {
  return {
    cloud: Boolean(aiReady() && globalThis.navigator?.mediaDevices?.getUserMedia && AudioCtx()),
    device: Boolean(nativeSpeech() || BrowserRecognition())
  };
}

/** auto | cloud | device → the engine to use, or null. Auto prefers cloud: it names speakers. */
export function pickEngine(setting = "auto") {
  const e = listenEngines();
  if (setting === "cloud") return e.cloud ? "cloud" : null;
  if (setting === "device") return e.device ? "device" : null;
  return e.cloud ? "cloud" : e.device ? "device" : null;
}

/** language: the table's (en, mixed or hi); locale: the device recognizer's, which follows the language unless given. */
export function startListening({ engine, language = "en", locale = "", onLine, onState = () => {}, players = () => [], samples = () => [], canSpend = () => true }) {
  const lang = languageId(language), tag = locale || recognizerLocale(lang);
  if (engine === "cloud") return cloudLoop({ language: lang, onLine, onState, players, samples, canSpend });
  if (engine === "device") return nativeSpeech() ? nativeLoop({ language: tag, onLine, onState }) : browserLoop({ language: tag, onLine, onState });
  throw new Error("Listening is not available here. Add an OpenRouter key for cloud listening, or use Chrome.");
}

/* ------------------------------------------------------------------ voice-activity detection ------------------------------------------------------------------ */

function concat(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * Cuts a stream of audio chunks into utterances. The noise floor adapts quickly in quiet moments
 * and slowly under constant sound (music, a fan), so steady background noise stops counting as speech.
 */
export function createSegmenter({ rate, onSegment, onSpeech = () => {}, minVoicedMs = 350, endSilenceMs = 900, maxMs = 15_000 }) {
  let noise = 0.008, run = 0, inSpeech = false, segment = [], segMs = 0, voicedMs = 0, silentMs = 0;
  const pre = [];
  return {
    push(chunk) {
      const ms = (chunk.length / rate) * 1000;
      let sum = 0;
      for (let i = 0; i < chunk.length; i += 1) sum += chunk[i] * chunk[i];
      const rms = Math.sqrt(sum / chunk.length);
      const loud = rms > Math.max(0.01, noise * 3);
      noise = loud ? noise * 0.995 + rms * 0.005 : noise * 0.9 + rms * 0.1;
      if (!inSpeech) {
        pre.push(chunk);
        if (pre.length > 4) pre.shift();
        run = loud ? run + 1 : 0;
        if (run >= 2) {
          inSpeech = true;
          segment = pre.splice(0);
          segMs = segment.reduce((n, c) => n + c.length, 0) / rate * 1000;
          voicedMs = run * ms; silentMs = 0;
          onSpeech(true);
        }
        return;
      }
      segment.push(chunk);
      segMs += ms;
      if (loud) { voicedMs += ms; silentMs = 0; } else silentMs += ms;
      if (silentMs >= endSilenceMs || segMs >= maxMs) this.end();
    },
    end() {
      if (!inSpeech) return;
      inSpeech = false; run = 0;
      const done = segment;
      segment = [];
      onSpeech(false);
      if (voicedMs >= minVoicedMs) onSegment(concat(done));
    },
    reset() { inSpeech = false; run = 0; segment = []; pre.length = 0; },
    get speaking() { return inSpeech; }
  };
}

/* ------------------------------------------------------------------ cloud engine ------------------------------------------------------------------ */

async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia(MIC).catch(error => {
    throw new Error(error?.name === "NotAllowedError" ? "Microphone permission was denied." : `The microphone is not available: ${error?.message || error}`);
  });
  const audio = new (AudioCtx())();
  if (audio.state === "suspended") await audio.resume().catch(() => {});
  const source = audio.createMediaStreamSource(stream);
  const node = audio.createScriptProcessor(4096, 1, 1);
  source.connect(node);
  node.connect(audio.destination); // silent output; some browsers only process connected nodes
  return {
    rate: audio.sampleRate, node,
    close() { node.onaudioprocess = null; try { source.disconnect(); node.disconnect(); } catch { /* gone */ } stream.getTracks().forEach(t => t.stop()); audio.close?.().catch?.(() => {}); }
  };
}

function cloudLoop({ language, onLine, onState, players, samples, canSpend }) {
  let mic = null, stopped = false, paused = false, busy = false, failures = 0, timer = null;
  let queue = [], queuedSamples = 0;
  const gap = rate => new Float32Array(Math.round(rate * 0.25));

  const flush = async () => {
    clearTimeout(timer); timer = null;
    if (busy || stopped || !queue.length) return;
    if (!canSpend()) { onState("budget"); handle.stop(); return; }
    busy = true;
    const rate = mic.rate;
    const clip = concat(queue.flatMap((seg, i) => (i ? [gap(rate), seg] : [seg])));
    queue = []; queuedSamples = 0;
    onState("transcribing");
    try {
      const lines = await transcribeTable(encodeWav(downsample(clip, rate), 16000), { players: players(), samples: samples(), language });
      failures = 0;
      for (const line of lines) onLine(line);
    } catch (error) {
      failures += 1;
      onState("error", error.message);
      if (failures >= 3) { handle.stop(); return; }
    } finally {
      busy = false;
      if (!stopped) { onState("listening"); if (queue.length) timer = setTimeout(flush, 300); }
    }
  };

  const handle = {
    engine: "cloud",
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      mic?.close();
      onState("idle");
    },
    pause(on) {
      paused = on;
      if (on && segmenter?.speaking) { segmenter.reset(); onState("listening"); if (queue.length && !timer && !busy) timer = setTimeout(flush, 1200); }
      else if (on) segmenter?.reset();
    }
  };
  let segmenter = null;
  (async () => {
    mic = await openMic();
    if (stopped) { mic.close(); return; }
    segmenter = createSegmenter({
      rate: mic.rate,
      onSpeech: on => {
        if (on) { clearTimeout(timer); timer = null; onState("hearing"); return; }
        onState("listening");
        // A cough or a word too short to count still ends the wait: the talk queued before it goes out.
        if (queue.length && !timer && !busy) timer = setTimeout(flush, 1200);
      },
      onSegment: samplesOut => {
        queue.push(samplesOut);
        queuedSamples += samplesOut.length;
        clearTimeout(timer);
        // Send soon after people stop talking, or straight away once a long clip has built up.
        timer = setTimeout(flush, queuedSamples >= mic.rate * 8 ? 0 : 1200);
      }
    });
    mic.node.onaudioprocess = event => { if (!paused && !stopped) segmenter.push(new Float32Array(event.inputBuffer.getChannelData(0))); };
    onState("listening");
  })().catch(error => { onState("error", error.message); handle.stop(); });
  return handle;
}

/** A short clip of one player's voice for the speaker hints (kept in memory for this session only). */
export async function recordClip(ms = 3500) {
  const mic = await openMic();
  const chunks = [];
  try {
    await new Promise(resolve => {
      mic.node.onaudioprocess = event => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      setTimeout(resolve, ms);
    });
  } finally { mic.close(); }
  const clip = concat(chunks);
  let peak = 0;
  for (let i = 0; i < clip.length; i += 1) peak = Math.max(peak, Math.abs(clip[i]));
  if (peak < 0.02) throw new Error("That sample was silent. Try again closer to the phone.");
  return encodeWav(downsample(clip, mic.rate), 16000);
}

/* ------------------------------------------------------------------ device engines ------------------------------------------------------------------ */

/** Android's recognizer stops after each pause, so this restarts it and stitches results into lines. */
function nativeLoop({ language, onLine, onState }) {
  const sr = nativeSpeech();
  let stopped = false, paused = false, starting = false, partial = "", watchdog = null, failures = 0, lang = language, fellBack = false;
  const handles = [];
  // What was heard while the app was talking, or after the loop stopped, is not table talk.
  const finish = () => { const text = partial.trim(); partial = ""; if (text && !stopped && !paused) onLine({ text, speaker: null }); };
  const begin = async () => {
    if (stopped || paused || starting) return;
    starting = true;
    try {
      await sr.start({ language: lang, maxResults: 1, partialResults: true, popup: false });
      failures = 0;
      if (!stopped && !paused) onState("listening");
    } catch (error) {
      // Busy right after a stop is normal (the watchdog tries again); a language the phone can't
      // recognize falls back to English (India) once; a recognizer that keeps refusing is reported.
      failures += 1;
      const message = String(error?.message || error || "");
      if (/language/i.test(message) && !fellBack && lang !== "en-IN") {
        fellBack = true; failures = 0;
        onState("error", `This phone can't recognize ${lang}: listening in English (India) instead.`);
        lang = "en-IN";
      } else if (failures >= 8 && !stopped) {
        onState("error", `The phone's speech recognizer keeps refusing${message ? ` (${message})` : ""}. Try cloud listening in Settings.`);
        handle.stop();
      }
    } finally { starting = false; }
  };
  const listen = async (event, fn) => {
    const h = await sr.addListener(event, fn);
    if (stopped) h?.remove?.(); else handles.push(h);
  };
  (async () => {
    const available = await sr.available().catch(() => ({ available: false }));
    if (stopped) return;
    if (!available.available) throw new Error("This device has no speech recognizer. Use cloud listening instead.");
    const perm = await sr.checkPermissions().catch(() => ({}));
    if (perm.speechRecognition !== "granted" && (await sr.requestPermissions()).speechRecognition !== "granted") throw new Error("Microphone permission was denied.");
    if (stopped) return;
    await listen("partialResults", data => { if (!stopped && !paused && data?.matches?.[0]) partial = data.matches[0]; });
    await listen("listeningState", data => { if (data?.status === "stopped") setTimeout(() => { if (!stopped) { finish(); begin(); } }, 700); });
    if (stopped) return;
    // Silence ends a session with an error and no "stopped" event: check and restart.
    watchdog = setInterval(async () => {
      if (stopped || paused || starting) return;
      const state = await sr.isListening().catch(() => ({ listening: true }));
      if (!state.listening && !stopped && !paused) { finish(); begin(); }
    }, 2000);
    await begin();
  })().catch(error => { onState("error", error.message); handle.stop(); });
  const handle = {
    engine: "device",
    stop() {
      if (stopped) return;
      finish();
      stopped = true;
      clearInterval(watchdog);
      sr.stop().catch(() => {});
      handles.splice(0).forEach(h => h?.remove?.());
      onState("idle");
    },
    pause(on) {
      if (on === paused) return;
      paused = on;
      if (on) { partial = ""; sr.stop().catch(() => {}); } else begin();
    }
  };
  return handle;
}

function browserLoop({ language, onLine, onState }) {
  const Recognition = BrowserRecognition();
  let rec = null, stopped = false, paused = false, errors = 0, lang = language, fellBack = false, restart = null;
  const fail = message => { onState("error", message); handle.stop(); };
  const quit = r => { try { r?.abort ? r.abort() : r?.stop(); } catch { /* not running */ } };
  // One recognizer at a time: a stopped one's late events are ignored, and only the current one restarts.
  const begin = () => {
    clearTimeout(restart); restart = null;
    if (stopped || paused || rec) return;
    const self = rec = new Recognition();
    self.lang = lang; self.continuous = true; self.interimResults = false; self.maxAlternatives = 1;
    self.onresult = event => {
      if (rec !== self || stopped || paused) return;
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (!event.results[i].isFinal) continue;
        const text = event.results[i][0].transcript.trim();
        if (text) { errors = 0; onLine({ text, speaker: null }); }
      }
    };
    self.onerror = event => {
      if (rec !== self) return;
      const error = event.error;
      if (error === "not-allowed" || error === "service-not-allowed") { fail("Microphone permission was denied."); return; }
      if (error === "audio-capture") { fail("No microphone was found."); return; }
      if (error === "language-not-supported") {
        if (!fellBack) { fellBack = true; onState("error", `This browser can't recognize ${lang}: listening in English instead.`); lang = lang === "en-IN" ? "en-US" : "en-IN"; return; }
        fail("This browser's recognizer doesn't support the table's language. Try cloud listening in Settings.");
        return;
      }
      if (error === "no-speech" || error === "aborted") return;
      errors += 1;
      if (errors >= 6) fail(`The browser's speech recognizer keeps failing (${error}). Try cloud listening in Settings.`);
    };
    self.onend = () => {
      if (rec !== self) return;
      rec = null;
      // Back off while it keeps failing (a lost connection), up to 8 seconds.
      if (!stopped && !paused) restart = setTimeout(begin, Math.min(8000, 250 * 2 ** errors));
    };
    try { self.start(); onState("listening"); }
    catch { rec = null; errors += 1; if (errors >= 6) fail("The browser's speech recognizer won't start. Try cloud listening in Settings."); else restart = setTimeout(begin, 1000); }
  };
  const handle = {
    engine: "device",
    stop() { if (stopped) return; stopped = true; clearTimeout(restart); const r = rec; rec = null; quit(r); onState("idle"); },
    pause(on) {
      if (on === paused) return;
      paused = on;
      if (on) { clearTimeout(restart); const r = rec; rec = null; quit(r); } else begin();
    }
  };
  begin();
  return handle;
}
