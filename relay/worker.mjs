/**
 * Hosted live tables on Cloudflare: the Worker serves the web app (bundled from ../public into
 * the script by bundle-public.mjs) and sends each /live/<CODE> WebSocket to a Durable Object for
 * that room. Rooms use the hibernation API, so an idle table costs nothing between messages; the
 * room logic is shared with server.js.
 *
 *   cd relay && npx wrangler deploy
 */
import { DurableObject } from "cloudflare:workers";
import { handle, leave, newPeer, emptyRoom, isRoomCode, recipients, LIMITS } from "./room.mjs";
import { FILES } from "./public-files.gen.mjs";

const ROOM_TTL_MS = 6 * 60 * 60 * 1000;
// Devices ping every 25 s: three missed heartbeats and the connection is gone. A new one says hello at once.
const STALE_MS = 75_000;
const HELLO_MS = 15_000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const code = /^\/live\/([A-Z0-9]{6})$/.exec(url.pathname)?.[1];
    if (code !== undefined) {
      if (!isRoomCode(code)) return new Response("No such table.", { status: 404 });
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("This address takes a WebSocket.", { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }
    return serveFile(request);
  }
};

const binaries = new Map();

/** The app's static files, with the same headers as server.js plus ETags for cheap revalidation. */
function serveFile(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  const path = new URL(request.url).pathname;
  const key = path.endsWith("/") ? `${path}index.html` : path;
  const file = Object.hasOwn(FILES, key) ? FILES[key] : null;
  if (!file) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  const headers = { "Content-Type": file.type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", ETag: file.etag };
  if (request.headers.get("If-None-Match") === file.etag) return new Response(null, { status: 304, headers });
  let body = file.text;
  if (body === undefined) {
    body = binaries.get(key);
    if (!body) { body = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0)); binaries.set(key, body); }
  }
  return new Response(request.method === "HEAD" ? null : body, { headers });
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    // Heartbeats are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async load() {
    if (!this.room) this.room = (await this.ctx.storage.get("room")) || emptyRoom();
    return this.room;
  }

  async fetch() {
    await this.sweep();
    // A room holds its viewers and the host, and a few still saying hello: no more.
    if (this.ctx.getWebSockets().length >= LIMITS.maxViewers + 6) return new Response("This table is full.", { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    server.serializeAttachment({ ...newPeer(crypto.randomUUID().slice(0, 8)), opened: now, seen: now });
    await this.ctx.storage.deleteAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  sockets() {
    return this.ctx.getWebSockets().map(ws => ({ ws, peer: ws.deserializeAttachment() })).filter(x => x.peer && !x.peer.dead);
  }

  /**
   * Close connections that went quiet: no heartbeat answered for STALE_MS (a phone that lost its network
   * leaves its socket open for minutes), or no hello within HELLO_MS. The others hear they left.
   */
  async sweep(now = Date.now()) {
    const list = this.sockets();
    const stale = list.filter(({ ws, peer }) => {
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() || 0;
      const heard = Math.max(pinged, peer.seen || 0, peer.opened || 0);
      return now - heard > STALE_MS || (!peer.role && now - (peer.opened || 0) > HELLO_MS);
    });
    if (!stale.length) return;
    const room = await this.load();
    let left = list;
    for (const { ws, peer } of stale) {
      left = left.filter(x => x.ws !== ws);
      try { ws.serializeAttachment({ ...peer, dead: true }); ws.close(4008, peer.role ? "Timed out" : "Hello first"); } catch { /* already closed */ }
      this.route(leave(room, left.map(x => x.peer), peer).out, peer, left);
    }
    if (!left.length) await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
  }

  route(out, sender, list) {
    const peers = list.map(x => x.peer);
    for (const { to, text } of out) {
      for (const target of recipients(to, peers, sender)) {
        try { list.find(x => x.peer === target)?.ws.send(text); } catch { /* closing */ }
      }
    }
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string") { ws.close(1003, "Text only"); return; }
    const room = await this.load();
    const mine = ws.deserializeAttachment();
    if (mine && !mine.dead) ws.serializeAttachment({ ...mine, seen: Date.now() });
    await this.sweep();
    const list = this.sockets();
    const me = list.find(x => x.ws === ws);
    if (!me) return;
    const result = handle(room, list.map(x => x.peer), me.peer, message);
    ws.serializeAttachment(me.peer);
    if (result.changed) await this.ctx.storage.put("room", room);
    this.route(result.out, me.peer, list);
    for (const k of result.kick) list.find(x => x.peer.id === k.id)?.ws.close(k.code, k.reason);
    if (result.close) ws.close(result.close.code, result.close.reason);
  }

  async webSocketClose(ws) { await this.gone(ws); }
  async webSocketError(ws) { await this.gone(ws); }

  async gone(ws) {
    const room = await this.load();
    const gonePeer = ws.deserializeAttachment();
    const list = this.sockets().filter(x => x.ws !== ws && x.peer.id !== gonePeer?.id);
    // One the sweep closed has been announced already.
    if (gonePeer && !gonePeer.dead) this.route(leave(room, list.map(x => x.peer), gonePeer).out, gonePeer, list);
    if (!list.length) await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
  }

  async alarm() {
    if (!this.ctx.getWebSockets().length) { await this.ctx.storage.deleteAll(); this.room = null; }
  }
}
