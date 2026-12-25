/**
 * Live table client: one WebSocket to a relay room (see relay/room.mjs) that reconnects on its
 * own. The host streams game snapshots into the room; viewers receive them and send table talk,
 * seat claims and roll requests back. Everything that arrives is untrusted and is validated or
 * escaped before use.
 */
import { CARD_DECKS } from "./cards.js";
// 2: the 2.5 game (AI players, the table's draws held on the host). A device on an older page is told to reload.
export const PROTOCOL = 2;
/** The hosted relay this build points at by default (empty: set one in Settings → Live table). */
export const DEFAULT_LIVE_SERVER = "";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const isRoomCode = code => new RegExp(`^[${ALPHABET}]{6}$`).test(String(code || ""));

/** Six characters with no look-alikes (no 0/O, 1/I/L), unbiased. */
export function newRoomCode() {
  let code = "";
  while (code.length < 6) {
    for (const byte of crypto.getRandomValues(new Uint8Array(8))) {
      if (byte < 248 && code.length < 6) code += ALPHABET[byte % ALPHABET.length];
    }
  }
  return code;
}

export const newHostKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");

/** Accepts "boardroom.example.workers.dev", "https://…", "wss://…" or "http://192.168.1.5:8080"; returns an http(s) origin. */
export function normalizeServer(input) {
  let text = String(input || "").trim();
  if (!text) throw new Error("Enter the live server address first.");
  if (!/^[a-z]+:\/\//i.test(text)) text = `https://${text}`;
  const url = new URL(text.replace(/^ws(s?):/i, "http$1:"));
  if (!/^https?:$/.test(url.protocol) || !url.host) throw new Error("The live server must be an http(s) address.");
  return url.origin;
}

/** The room's WebSocket address and the link viewers open. */
export function liveUrls(server, code) {
  const origin = normalizeServer(server);
  const url = new URL(origin);
  return { socket: `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}/live/${code}`, link: `${origin}/?join=${code}` };
}

const FATAL = { 4001: "taken", 4002: "replaced", 4003: "removed", 4004: "full", 4400: "rejected", 4401: "rejected", 4426: "version" };
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];

export class LiveLink {
  /**
   * url: the room's WebSocket address. hello(): the first message after each (re)connect.
   * onMessage(msg) for each JSON message; onStatus(status, info) with status one of
   * connecting | open | retrying | failed | closed.
   */
  constructor({ url, hello, onMessage, onStatus = () => {} }) {
    Object.assign(this, { url, hello, onMessage, onStatus });
    this.ws = null;
    this.attempt = 0;
    this.stopped = false;
    this.retryTimer = null;
    this.pingTimer = null;
    this.lastHeard = 0;
    this.lastError = null;
    this.wake = () => { if (!this.stopped && (!this.ws || this.ws.readyState > 1)) { clearTimeout(this.retryTimer); this.open(); } };
    this.onVisible = () => { if (globalThis.document?.visibilityState === "visible") this.wake(); };
    globalThis.addEventListener?.("online", this.wake);
    globalThis.document?.addEventListener?.("visibilitychange", this.onVisible);
  }

  open() {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.onStatus(this.attempt ? "retrying" : "connecting", { attempt: this.attempt });
    let ws;
    try { ws = new WebSocket(this.url); } catch (error) { this.fail("bad_url", error.message); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.lastHeard = Date.now();
      ws.send(JSON.stringify(this.hello()));
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState !== 1) return;
        // No word from the relay for a while: the connection is dead even if the socket says otherwise.
        if (Date.now() - this.lastHeard > 70_000) { ws.close(); return; }
        ws.send("ping");
      }, 25_000);
    };
    ws.onmessage = event => {
      this.lastHeard = Date.now();
      if (event.data === "pong") return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      if (msg.t === "welcome") { this.attempt = 0; this.onStatus("open", {}); }
      if (msg.t === "error") this.lastError = msg;
      this.onMessage(msg);
    };
    ws.onclose = event => {
      // An old socket closing late leaves the new one's heartbeat alone.
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      this.ws = null;
      if (this.stopped) { this.onStatus("closed", {}); return; }
      const fatal = FATAL[event.code];
      if (fatal) { this.fail(fatal, this.lastError?.message || event.reason || "The live table closed."); return; }
      const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)] + Math.floor(Math.random() * 400);
      this.attempt += 1;
      this.onStatus("retrying", { attempt: this.attempt, delay });
      this.retryTimer = setTimeout(() => this.open(), delay);
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  fail(code, message) {
    this.stopped = true;
    this.onStatus("failed", { code, message });
  }

  get connected() { return this.ws?.readyState === 1; }

  send(message) {
    if (!this.connected) return false;
    this.ws.send(typeof message === "string" ? message : JSON.stringify(message));
    return true;
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    globalThis.removeEventListener?.("online", this.wake);
    globalThis.document?.removeEventListener?.("visibilitychange", this.onVisible);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(1000, "Bye"); } catch { /* already closed */ }
    this.onStatus("closed", {});
  }
}

const CLOSED = new Set(["settled", "rejected", "withdrawn", "void", "fulfilled", "breached"]);
const TRIM = [{ ledger: 80, closed: 20, rulings: 10 }, { ledger: 30, closed: 5, rulings: 3 }, { ledger: 12, closed: 0, rulings: 0 }];

/**
 * What viewers need of the game: everything but older history (the ledger tail, open and recent
 * filings, recent rulings). Higher levels trim harder, for very long games.
 */
export function liveSnapshot(game, level = 0) {
  if (!game) return null;
  const keep = TRIM[Math.max(0, Math.min(TRIM.length - 1, level))];
  let closed = keep.closed;
  // Filings and rulings are stored newest first, the ledger oldest first.
  const filings = game.filings.filter(f => !CLOSED.has(f.status) || closed-- > 0);
  // The table's draws and the AI players' salt stay on the host: with them, anyone could work out the next
  // roll, a regulator ruling or an AI player's sealed bid before it happens.
  const { seed, secret, ...rest } = game;
  return { ...rest, ledger: game.ledger.slice(-keep.ledger), filings, rulings: game.rulings.slice(0, keep.rulings), auctions: sealed(game.auctions), decks: faceDown(game.decks) };
}

/**
 * The decks leave the host face down: how many cards are left and who holds a Jail card, but not the
 * shuffled order, which would show everyone the next card. The order sent is the printed one.
 */
export const faceDown = decks => (decks ? Object.fromEntries(Object.entries(decks).map(([name, d]) => [name, { ...d, order: CARD_DECKS[name] ? CARD_DECKS[name].map(c => c.id) : d.order }])) : decks);

/** Sealed bids leave the host only as "someone bid": the amounts stay on the host until the close. */
export const sealed = auctions => (auctions || []).map(a => (a.status === "open" && a.mode === "silent" ? { ...a, bids: a.bids.map(b => ({ ...b, amount: 1, hidden: true })) } : a));

/** The state message for a game, as JSON, trimmed until it fits comfortably under the relay's limit. */
export function stateMessage(game, extra, maxChars = 400_000) {
  for (let level = 0; level < TRIM.length; level += 1) {
    const text = JSON.stringify({ t: "state", ...extra, game: liveSnapshot(game, level) });
    if (text.length <= maxChars) return text;
  }
  return null;
}
