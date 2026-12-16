/**
 * Hosted live tables on Cloudflare: the Worker serves the web app (../public) and sends each
 * /live/<CODE> WebSocket to a Durable Object for that room. Rooms use the hibernation API, so an
 * idle table costs nothing between messages; the room logic is shared with server.js.
 *
 *   cd relay && npx wrangler deploy
 */
import { DurableObject } from "cloudflare:workers";
import { handle, leave, newPeer, emptyRoom, isRoomCode, recipients } from "./room.mjs";

const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const code = /^\/live\/([A-Z0-9]{6})$/.exec(url.pathname)?.[1];
    if (code !== undefined) {
      if (!isRoomCode(code)) return new Response("No such table.", { status: 404 });
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("This address takes a WebSocket.", { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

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
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(newPeer(crypto.randomUUID().slice(0, 8)));
    await this.ctx.storage.deleteAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  sockets() {
    return this.ctx.getWebSockets().map(ws => ({ ws, peer: ws.deserializeAttachment() }));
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
    if (gonePeer) this.route(leave(room, list.map(x => x.peer), gonePeer).out, gonePeer, list);
    if (!list.length) await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
  }

  async alarm() {
    if (!this.ctx.getWebSockets().length) { await this.ctx.storage.deleteAll(); this.room = null; }
  }
}
