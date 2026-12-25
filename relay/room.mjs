/**
 * Live-table rooms. One host (the device running the game) streams snapshots to a room; anyone
 * with the room code watches, and can send table talk, a seat claim, a voice sample or a move back.
 *
 * Pure logic shared by the Node server (server.js) and the Cloudflare Durable Object
 * (relay/worker.mjs). Each call takes the room, the connected peers and the sender, mutates
 * them, and returns what to send where. The relay never interprets the game: it keeps the
 * host's latest snapshot for late joiners and passes messages on. Viewers' text is checked
 * for size and rate only; the host app treats everything it receives as untrusted.
 */
export const PROTOCOL = 2;
export const LIMITS = Object.freeze({
  maxMessageBytes: 512 * 1024, // a snapshot with a trimmed ledger is ~20–80 KB
  maxViewers: 40,
  maxEvents: 40,
  sayChars: 400,
  nameChars: 24,
  viewerBurst: 8,
  viewerRefillMs: 1200,
  // A player's own moves come in quick runs (roll, buy, end the turn), so they have a bucket of their own.
  moveBurst: 12,
  moveRefillMs: 400,
  moveBytes: 2048, // one move from a player's device: a small JSON object
  sampleChars: 200_000 // a 3.5 s voice sample, 16 kHz mono WAV in base64, is ~150 000 characters
});
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const isRoomCode = code => typeof code === "string" && /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/.test(code);
const isHostKey = key => typeof key === "string" && /^[a-f0-9]{32,64}$/.test(key);
const isSeat = seat => seat === null || (typeof seat === "string" && /^P\d{1,2}$/.test(seat));
/** The host hands a device a seat token once it lets it into a seat; the relay only checks its shape. */
const isSeatToken = token => typeof token === "string" && /^[a-f0-9]{32}$/.test(token);

export const emptyRoom = () => ({ hostKey: null, state: null, events: [] });
export const newPeer = id => ({ id, role: null, name: "", seat: null, tokens: LIMITS.viewerBurst, refilled: 0, moves: LIMITS.moveBurst, movesRefilled: 0 });

/** Take one token from a peer's bucket, refilling it for the time that passed; false when it is empty. */
function take(peer, key, at, burst, every, now) {
  const have = Number.isFinite(peer[key]) ? peer[key] : burst;
  const refills = Math.floor((now - (peer[at] || 0)) / every);
  let tokens = have;
  if (refills > 0) {
    tokens = Math.min(burst, have + refills);
    peer[at] = tokens >= burst ? now : (peer[at] || 0) + refills * every;
  }
  if (tokens < 1) { peer[key] = tokens; return false; }
  peer[key] = tokens - 1;
  return true;
}

/** Plain single-line text: no control characters, collapsed spaces, bounded length. */
export function cleanText(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

const json = value => JSON.stringify(value);
const peerList = peers => peers.filter(p => p.role).map(({ id, role, name, seat }) => ({ id, role, name, seat }));
const hostOnline = (peers, except) => peers.some(p => p.role === "host" && p !== except);

/**
 * Handle one message from `sender` (one of `peers`). Returns
 *   { out: [{ to, text }], close?: { code, reason }, kick: [{ id, code, reason }], changed }
 * where `to` is "self", "host", "viewers", "all" or a peer id, and `changed` says the room
 * (not just the sender) needs saving.
 */
export function handle(room, peers, sender, text, now = Date.now()) {
  const result = { out: [], kick: [], changed: false };
  const self = message => result.out.push({ to: "self", text: typeof message === "string" ? message : json(message) });
  const error = (code, message, close = null) => { self({ t: "error", code, message }); if (close) result.close = close; return result; };

  if (text === "ping") { self("pong"); return result; }
  if (typeof text !== "string" || text.length > LIMITS.maxMessageBytes) return error("too_big", "That message is too large.", { code: 1009, reason: "Too large" });
  let msg;
  try { msg = JSON.parse(text); } catch { return error("bad_json", "Messages must be JSON."); }
  if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return error("bad_message", "Unknown message.");

  if (!sender.role) {
    if (msg.t !== "hello") return error("hello_first", "Say hello first.", { code: 4400, reason: "Hello first" });
    if (msg.v !== PROTOCOL) return error("version", "This live table needs a newer version of the app.", { code: 4426, reason: "Protocol version" });
    if (msg.role === "host") {
      if (!isHostKey(msg.key)) return error("bad_key", "Invalid host key.", { code: 4401, reason: "Bad key" });
      if (room.hostKey && room.hostKey !== msg.key) return error("taken", "Another device is hosting this table.", { code: 4001, reason: "Room taken" });
      room.hostKey = msg.key;
      result.changed = true;
      sender.role = "host";
      sender.name = cleanText(msg.name, LIMITS.nameChars) || "Host";
      // The same host reconnecting (new network, app restarted): the old connection goes.
      for (const p of peers) if (p !== sender && p.role === "host") result.kick.push({ id: p.id, code: 4002, reason: "Replaced by a newer connection" });
      self({ t: "welcome", id: sender.id, role: "host", peers: peerList(peers.filter(p => !result.kick.some(k => k.id === p.id))) });
      result.out.push({ to: "viewers", text: json({ t: "host", online: true }) });
    } else if (msg.role === "viewer") {
      if (peers.filter(p => p.role === "viewer").length >= LIMITS.maxViewers) return error("full", "This table is full.", { code: 4004, reason: "Full" });
      sender.role = "viewer";
      sender.name = cleanText(msg.name, LIMITS.nameChars) || "Guest";
      sender.seat = isSeat(msg.seat ?? null) ? msg.seat ?? null : null;
      self({ t: "welcome", id: sender.id, role: "viewer", host: hostOnline(peers, sender), peers: peerList(peers) });
      if (room.state) self(room.state);
      if (room.events.length) self({ t: "events", list: room.events.map(e => JSON.parse(e)) });
    } else {
      return error("bad_role", "Unknown role.", { code: 4400, reason: "Bad role" });
    }
    result.out.push({ to: "all", text: json({ t: "peers", list: peerList(peers.filter(p => !result.kick.some(k => k.id === p.id))) }) });
    return result;
  }

  if (sender.role === "host") {
    switch (msg.t) {
      case "state":
        room.state = text;
        result.changed = true;
        result.out.push({ to: "viewers", text });
        return result;
      case "event": {
        if (typeof msg.kind !== "string") return error("bad_event", "Events need a kind.");
        room.events.push(text);
        if (room.events.length > LIMITS.maxEvents) room.events.splice(0, room.events.length - LIMITS.maxEvents);
        result.changed = true;
        result.out.push({ to: "viewers", text });
        return result;
      }
      case "direct": {
        const target = peers.find(p => p.id === msg.to && p.role === "viewer");
        if (target && msg.body && typeof msg.body === "object") result.out.push({ to: target.id, text: json(msg.body) });
        return result;
      }
      case "kick": {
        const target = peers.find(p => p.id === msg.id && p.role === "viewer");
        if (target) result.kick.push({ id: target.id, code: 4003, reason: "Removed by the host" });
        result.out.push({ to: "all", text: json({ t: "peers", list: peerList(peers.filter(p => p !== target)) }) });
        return result;
      }
      case "end":
        Object.assign(room, emptyRoom());
        result.changed = true;
        result.out.push({ to: "viewers", text: json({ t: "ended" }) });
        result.close = { code: 1000, reason: "Ended" };
        return result;
      default:
        return error("bad_message", "Unknown message.");
    }
  }

  // Viewers: small token buckets keep one noisy tab from flooding the host.
  const allowed = msg.t === "act"
    ? take(sender, "moves", "movesRefilled", LIMITS.moveBurst, LIMITS.moveRefillMs, now)
    : take(sender, "tokens", "refilled", LIMITS.viewerBurst, LIMITS.viewerRefillMs, now);
  if (!allowed) return msg.t === "act" ? error("slow_moves", "That's a lot of moves at once: wait a moment, then try again.") : error("slow_down", "Too many messages: wait a moment.");
  const from = { from: sender.id, name: sender.name, seat: sender.seat };
  switch (msg.t) {
    case "say": {
      const said = cleanText(msg.text, LIMITS.sayChars);
      if (!said) return result;
      if (!hostOnline(peers, sender)) return error("host_offline", "The host is offline right now.");
      result.out.push({ to: "host", text: json({ t: "say", ...from, text: said, live: Boolean(msg.live), clerk: Boolean(msg.clerk) }) });
      return result;
    }
    case "roll":
      if (!hostOnline(peers, sender)) return error("host_offline", "The host is offline right now.");
      result.out.push({ to: "host", text: json({ t: "roll", ...from }) });
      return result;
    // Asking to play a seat (with the token from an earlier visit, if any), joining the host's setup
    // by name, a move, or a voice sample: all go to the host, which decides.
    case "claim": {
      // seat null gives the seat back: the device goes on watching.
      if (msg.seat !== null && (!isSeat(msg.seat ?? null) || !msg.seat)) return error("bad_seat", "Unknown seat.");
      if (msg.token != null && !isSeatToken(msg.token)) return error("bad_token", "Pick your seat again.");
      if (!hostOnline(peers, sender)) return error("host_offline", "The host is offline right now.");
      result.out.push({ to: "host", text: json({ t: "claim", ...from, seat: msg.seat, token: msg.seat === null ? null : msg.token ?? null }) });
      return result;
    }
    case "join": {
      const name = cleanText(msg.name, LIMITS.nameChars);
      if (!name) return error("bad_name", "Enter your name.");
      if (!hostOnline(peers, sender)) return error("host_offline", "The host is offline right now.");
      result.out.push({ to: "host", text: json({ t: "join", ...from, name }) });
      return result;
    }
    case "act": {
      const id = typeof msg.id === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(msg.id) ? msg.id : null;
      const move = msg.move && typeof msg.move === "object" && !Array.isArray(msg.move) ? msg.move : null;
      if (!id || !move || !isSeatToken(msg.token) || json(move).length > LIMITS.moveBytes) return error("bad_move", "That move didn't make sense.");
      if (!hostOnline(peers, sender)) return error("host_offline", "The host is offline right now.");
      result.out.push({ to: "host", text: json({ t: "act", ...from, id, token: msg.token, move }) });
      return result;
    }
    case "sample": {
      if (!isSeatToken(msg.token) || typeof msg.wav !== "string" || msg.wav.length > LIMITS.sampleChars || !/^UklGR[A-Za-z0-9+/]+={0,2}$/.test(msg.wav)) return error("bad_sample", "That voice sample didn't come through.");
      if (!hostOnline(peers, sender)) return error("host_offline", "The host is offline right now.");
      result.out.push({ to: "host", text: json({ t: "sample", ...from, token: msg.token, wav: msg.wav }) });
      return result;
    }
    case "seat":
    case "name":
      if (msg.t === "seat") { if (!isSeat(msg.seat ?? null)) return error("bad_seat", "Unknown seat."); sender.seat = msg.seat ?? null; }
      else sender.name = cleanText(msg.name, LIMITS.nameChars) || sender.name;
      result.out.push({ to: "all", text: json({ t: "peers", list: peerList(peers) }) });
      return result;
    default:
      return error("bad_message", "Unknown message.");
  }
}

/** A peer disconnected. `peers` no longer includes it. */
export function leave(room, peers, gone) {
  const out = [];
  if (!gone.role) return { out };
  out.push({ to: "all", text: json({ t: "peers", list: peerList(peers) }) });
  if (gone.role === "host" && !peers.some(p => p.role === "host")) out.push({ to: "viewers", text: json({ t: "host", online: false }) });
  return { out };
}

/** Who a routed message goes to. */
export function recipients(to, peers, sender) {
  if (to === "self") return [sender];
  if (to === "all") return peers.filter(p => p.role);
  if (to === "host") return peers.filter(p => p.role === "host");
  if (to === "viewers") return peers.filter(p => p.role === "viewer");
  return peers.filter(p => p.id === to);
}
