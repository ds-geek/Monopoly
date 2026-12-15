/**
 * Voice input with three engines, tried in this order for the "auto" mode:
 *   1. the device recognizer through the native speech plugin (Android/iOS app),
 *   2. the browser recognizer (Chrome, Edge, Safari),
 *   3. a short recording sent to OpenRouter for transcription (works anywhere with a key).
 * listen() returns a session { result: Promise<string>, stop(), engine }.
 */
import { transcribeWav, aiReady } from "./ai.js";

const nativeSpeech = () => globalThis.Capacitor?.Plugins?.SpeechRecognition;
const BrowserRecognition = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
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

export function listen({ mode = "auto", language = "en-US", onState = () => {} } = {}) {
  const e = voiceEngines();
  if ((mode === "device" || mode === "auto") && nativeSpeech()) return nativeListen(language, onState);
  if ((mode === "device" || mode === "auto") && BrowserRecognition()) return browserListen(language, onState);
  if (mode !== "device" && e.cloud) return recordAndTranscribe(language, onState);
  throw new Error(mode === "cloud" ? "Cloud voice needs an OpenRouter key and microphone access." : "Voice input is not available here. Add an OpenRouter key in Settings to use cloud voice.");
}

function nativeListen(language, onState) {
  const sr = nativeSpeech();
  let stopped = false;
  const result = (async () => {
    const available = await sr.available().catch(() => ({ available: false }));
    if (!available.available) throw new Error("This device has no speech recognizer. Switch voice to Cloud in Settings.");
    const perm = await sr.checkPermissions().catch(() => ({}));
    if (perm.speechRecognition !== "granted") {
      const asked = await sr.requestPermissions();
      if (asked.speechRecognition !== "granted") throw new Error("Microphone permission was denied.");
    }
    onState("listening");
    const out = await sr.start({ language, maxResults: 1, partialResults: false, popup: false });
    return (out?.matches?.[0] || "").trim();
  })();
  return { engine: "device", result: result.finally(() => onState("idle")), stop: () => { if (!stopped) { stopped = true; sr.stop().catch(() => {}); } } };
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

function recordAndTranscribe(language, onState) {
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
    return (await transcribeWav(wav, { language: language.slice(0, 2) })).trim();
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
  const samples = (await offline.startRendering()).getChannelData(0);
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
