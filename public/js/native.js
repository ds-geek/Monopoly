/**
 * Small bridges to the device: haptics, sounds, screen wake lock, the Android back button,
 * status bar, splash screen and file sharing. Every call degrades quietly on the web.
 */
const Cap = () => globalThis.Capacitor;
const plugin = name => Cap()?.Plugins?.[name];
export const isNative = () => Boolean(Cap()?.isNativePlatform?.());
export const platform = () => Cap()?.getPlatform?.() || "web";

let prefs = { sound: true, haptics: true };
export function configureFeedback(next) { prefs = { ...prefs, ...next }; }

/* ------------------------------------------------------------------ haptics ------------------------------------------------------------------ */

export function haptic(kind = "light") {
  if (!prefs.haptics) return;
  const h = plugin("Haptics");
  if (h) {
    if (kind === "success" || kind === "error" || kind === "warning") h.notification({ type: kind.toUpperCase() }).catch(() => {});
    else h.impact({ style: kind === "heavy" ? "HEAVY" : kind === "medium" ? "MEDIUM" : "LIGHT" }).catch(() => {});
    return;
  }
  navigator.vibrate?.(kind === "error" ? [30, 40, 30] : kind === "heavy" ? 25 : 10);
}

/* ------------------------------------------------------------------ sounds (synthesized, no assets) ------------------------------------------------------------------ */

let audio = null;
function ctx() {
  if (!audio) { const AC = globalThis.AudioContext || globalThis.webkitAudioContext; if (!AC) return null; audio = new AC(); }
  if (audio.state === "suspended") audio.resume().catch(() => {});
  return audio;
}
function tone(freq, start, duration, { type = "sine", gain = 0.08, slide = 0 } = {}) {
  const a = ctx(); if (!a) return;
  const osc = a.createOscillator(), amp = a.createGain();
  const t = a.currentTime + start;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slide) osc.frequency.exponentialRampToValueAtTime(freq * slide, t + duration);
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(amp).connect(a.destination);
  osc.start(t); osc.stop(t + duration + 0.02);
}

const SOUNDS = {
  dice: () => { for (let i = 0; i < 6; i += 1) tone(180 + Math.random() * 260, i * 0.045, 0.04, { type: "square", gain: 0.035 }); },
  cash: () => { tone(988, 0, 0.09, { type: "triangle" }); tone(1319, 0.08, 0.22, { type: "triangle" }); },
  turn: () => { tone(523, 0, 0.12); tone(659, 0.1, 0.12); tone(784, 0.2, 0.2); },
  error: () => tone(220, 0, 0.25, { type: "sawtooth", gain: 0.04, slide: 0.6 }),
  stamp: () => { tone(140, 0, 0.12, { type: "square", gain: 0.06, slide: 0.5 }); },
  jackpot: () => [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.07, 0.18, { type: "triangle" })),
  tap: () => tone(660, 0, 0.04, { gain: 0.03 })
};
export function sound(name) {
  if (!prefs.sound) return;
  try { SOUNDS[name]?.(); } catch { /* audio unavailable */ }
}

/* ------------------------------------------------------------------ wake lock ------------------------------------------------------------------ */

let wakeLock = null;
export async function keepAwake(on) {
  const ka = plugin("KeepAwake");
  try {
    if (ka) { await (on ? ka.keepAwake() : ka.allowSleep()); return; }
    if (on && navigator.wakeLock && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener?.("release", () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not allowed right now */ }
}

/* ------------------------------------------------------------------ app shell ------------------------------------------------------------------ */

export function initNative({ onBack, onResume }) {
  if (!isNative()) return;
  document.documentElement.classList.add("native", `native-${platform()}`);
  plugin("StatusBar")?.setStyle?.({ style: "DARK" }).catch(() => {});
  plugin("StatusBar")?.setBackgroundColor?.({ color: "#0b1020" }).catch(() => {});
  plugin("SplashScreen")?.hide?.().catch(() => {});
  const app = plugin("App");
  app?.addListener?.("backButton", () => { if (!onBack()) app.minimizeApp?.().catch(() => {}); });
  app?.addListener?.("resume", () => onResume?.());
}

/** Copy text to the clipboard (with a fallback for older WebViews). Resolves to true when it worked. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  const area = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  area.style.cssText = "position:fixed;opacity:0;top:0";
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* unsupported */ }
  area.remove();
  return ok;
}

/** Share a link through the system share sheet (app) or Web Share, else copy it. Resolves to "shared", "copied", "cancelled" or "failed". */
export async function shareLink(title, text, url) {
  const share = plugin("Share");
  try {
    if (isNative() && share) { await share.share({ title, text, url, dialogTitle: title }); return "shared"; }
    if (navigator.share) { await navigator.share({ title, text, url }); return "shared"; }
  } catch (error) {
    if (/cancel|abort/i.test(`${error?.name || ""} ${error?.message || error}`)) return "cancelled";
  }
  return (await copyText(url)) ? "copied" : "failed";
}

/**
 * Save or share a text file. In the Android app the file is written to the app cache and handed
 * to the system share sheet (Drive, Files, messaging…), because a WebView ignores download links.
 * On the web: Web Share with a file where supported, else a download link.
 * Resolves to "shared", "cancelled" or "downloaded".
 */
export async function shareFile(name, text, mime = "application/json") {
  const files = plugin("Filesystem"), share = plugin("Share");
  if (isNative() && files && share) {
    const { uri } = await files.writeFile({ path: name, data: text, directory: "CACHE", encoding: "utf8" });
    try {
      await share.share({ title: name, url: uri, dialogTitle: "Save or send the game file" });
      return "shared";
    } catch (error) {
      if (/cancel/i.test(String(error?.message || error))) return "cancelled";
      throw error;
    }
  }
  try {
    const file = new File([text], name, { type: mime });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: name }); return "shared"; }
  } catch (error) { if (error?.name === "AbortError") return "cancelled"; }
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return "downloaded";
}
