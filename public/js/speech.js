/**
 * Voice in and out.
 * Input (push to talk) with three engines, tried in this order for the "auto" mode:
 *   1. the device recognizer through the native speech plugin (Android app),
 *   2. the browser recognizer (Chrome, Edge, Safari),
 *   3. a short recording sent to OpenRouter for transcription (works anywhere with a key).
 * listen() returns a session { result: Promise<string>, stop(), engine }.
 * Output: speak() uses the native text-to-speech plugin in the Android app, else Web Speech.
 * Continuous listening for the table monitor lives in listener.js.
 */
import { transcribeWav, aiReady } from "./ai.js";
import { languageId, recognizerLocale } from "./language.js";

export const nativeSpeech = () => globalThis.Capacitor?.Plugins?.SpeechRecognition;
export const BrowserRecognition = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
const nativeTts = () => globalThis.Capacitor?.Plugins?.TextToSpeech;

/* ------------------------------------------------------------------ speaking ------------------------------------------------------------------ */

let speaking = 0;
const speakingListeners = new Set();
/** Subscribe to "the app is talking" (the listener pauses so it does not transcribe itself). */
export function onSpeaking(fn) { speakingListeners.add(fn); return () => speakingListeners.delete(fn); }
const setSpeaking = delta => {
  const was = speaking > 0;
  speaking = Math.max(0, speaking + delta);
  if (was !== speaking > 0) speakingListeners.forEach(fn => fn(speaking > 0));
};

export const canSpeak = () => Boolean(nativeTts() || globalThis.speechSynthesis);

// Speech in progress: each resolves its speak() call. stopSpeaking() settles them all, so a voice engine
// that never reports the end can't keep the table listener paused.
const inFlight = new Set();
function settle(promise, ms) {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); inFlight.delete(done); resolve(); };
    const timer = setTimeout(done, ms);
    inFlight.add(done);
    Promise.resolve(promise).then(done, done);
  });
}

/** Say something aloud. Resolves when it has been spoken (or could not be). */
export async function speak(text, { lang = "en-US", rate = 1.05, interrupt = false } = {}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (!clean || !canSpeak()) return;
  setSpeaking(1);
  // Longer than the slowest voice takes to say it.
  const longest = 8000 + clean.length * 120;
  try {
    const tts = nativeTts();
    if (tts) { await settle(tts.speak({ text: clean, lang, rate, queueStrategy: interrupt ? 0 : 1 }), longest); return; }
    const synth = globalThis.speechSynthesis;
    if (interrupt) synth.cancel();
    await settle(new Promise(resolve => {
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.lang = lang;
      utterance.rate = rate;
      let fallback = null;
      const done = () => { clearTimeout(fallback); resolve(); };
      utterance.onend = utterance.onerror = done;
      // Some engines never fire onend: a fallback that starts with the words (queued words wait their turn).
      utterance.onstart = () => { clearTimeout(fallback); fallback = setTimeout(done, 4000 + clean.length * 90); };
      synth.speak(utterance);
    }), longest + 30_000);
  } catch (error) {
    console.warn("Speech output", error);
  } finally {
    setSpeaking(-1);
  }
}

export function stopSpeaking() {
  nativeTts()?.stop().catch(() => {});
  try { globalThis.speechSynthesis?.cancel(); } catch { /* not supported */ }
  for (const done of [...inFlight]) done();
}

/* ------------------------------------------------------------------ push to talk ------------------------------------------------------------------ */
const MAX_RECORDING_MS = 30_000;

export function voiceEngines() {
  return {
    device: Boolean(nativeSpeech() || BrowserRecognition()),
    cloud: Boolean(navigator.mediaDevices?.getUserMedia && globalThis.MediaRecorder && aiReady())
  };
}

export function canListen(mode = "auto") {
  const e = voiceEngines();
  return mode === "device" ? e.device : mode === "cloud" ? e.cloud : e.device || e.cloud;
}

/**
 * language: the table's (en, mixed or hi), for the cloud transcriber; locale: the device recognizer's,
 * which follows the language unless given (Hindi, India for a Hinglish table: see language.js).
 */
export function listen({ mode = "auto", language = "en", locale = "", names = [], onState = () => {} } = {}) {
  const e = voiceEngines();
  const lang = languageId(language), tag = locale || recognizerLocale(lang);
  if ((mode === "device" || mode === "auto") && nativeSpeech()) return nativeListen(tag, onState, mode === "auto" && e.cloud ? () => recordAndTranscribe(lang, onState, names) : null);
  if ((mode === "device" || mode === "auto") && BrowserRecognition()) return browserListen(tag, onState);
  if (mode !== "device" && e.cloud) return recordAndTranscribe(lang, onState, names);
  throw new Error(mode === "cloud" ? "Cloud voice needs an OpenRouter key and microphone access." : "Voice input is not available here. Add an OpenRouter key in Settings to use cloud voice.");
}

function nativeListen(language, onState, fallback = null) {
  const sr = nativeSpeech();
  let stopped = false, inner = null;
  const result = (async () => {
    const available = await sr.available().catch(() => ({ available: false }));
    if (stopped) return "";
    if (!available.available) {
      // Auto mode with a key: record and transcribe in the cloud instead.
      if (fallback) { inner = fallback(); return inner.result; }
      throw new Error("This device has no speech recognizer. Switch voice to Cloud in Settings.");
    }
    const perm = await sr.checkPermissions().catch(() => ({}));
    if (perm.speechRecognition !== "granted") {
      const asked = await sr.requestPermissions();
      if (asked.speechRecognition !== "granted") throw new Error("Microphone permission was denied.");
    }
    if (stopped) return "";
    onState("listening");
    const out = await sr.start({ language, maxResults: 1, partialResults: false, popup: false });
    return (out?.matches?.[0] || "").trim();
  })();
  return {
    get engine() { return inner?.engine || "device"; },
    result: result.finally(() => onState("idle")),
    stop: () => { if (stopped) return; stopped = true; if (inner) inner.stop(); else sr.stop().catch(() => {}); }
  };
}

function browserListen(language, onState) {
  const Recognition = BrowserRecognition();
  const rec = new Recognition();
  rec.lang = language; rec.interimResults = false; rec.maxAlternatives = 1; rec.continuous = false;
  const result = new Promise((resolve, reject) => {
    let text = "";
    rec.onresult = event => { text = Array.from(event.results).map(r => r[0].transcript).join(" ").trim(); };
    rec.onerror = event => reject(new Error(event.error === "not-allowed" ? "Microphone permission was denied." : event.error === "no-speech" ? "I didn't hear anything." : `Voice error: ${event.error}`));
    rec.onend = () => resolve(text);
  });
  onState("listening");
  rec.start();
  return { engine: "device", result: result.finally(() => onState("idle")), stop: () => { try { rec.stop(); } catch { /* already stopped */ } } };
}

function recordAndTranscribe(language, onState, names = []) {
  let recorder = null, stream = null, timer = null;
  let stopRequested = false;
  const result = (async () => {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    onState("recording");
    timer = setTimeout(() => recorder.state !== "inactive" && recorder.stop(), MAX_RECORDING_MS);
    if (stopRequested) recorder.stop();
    await done;
    stream.getTracks().forEach(t => t.stop());
    onState("transcribing");
    const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
    if (blob.size < 1200) throw new Error("The recording was too short.");
    const wav = await toWav16k(blob);
    return (await transcribeWav(wav, { language, names })).trim();
  })();
  return {
    engine: "cloud",
    result: result.finally(() => { clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); onState("idle"); }),
    stop: () => { stopRequested = true; if (recorder && recorder.state !== "inactive") recorder.stop(); }
  };
}

/** Decode any recorded audio, mix to mono, resample to 16 kHz and encode a 16-bit PCM WAV (base64). */
async function toWav16k(blob) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  const decoder = new AC();
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  decoder.close?.();
  const rate = 16000;
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return encodeWav((await offline.startRendering()).getChannelData(0), rate);
}

/** Mono float samples at any rate → 16 kHz (box-filter decimation, fine for speech). */
export function downsample(samples, fromRate, toRate = 16000) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i += 1) {
    const start = Math.floor(i * ratio), end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = start; k < end; k += 1) sum += samples[k];
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

/** Mono float samples → a 16-bit PCM WAV file, base64-encoded. */
export function encodeWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (offset, str) => [...str].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  let binary = "";
  const bytes = new Uint8Array(view.buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
