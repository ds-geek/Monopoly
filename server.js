/*
 * Zero-dependency server for local play and tests: `npm start`, then open http://localhost:8080.
 * Serves the app and runs live-table rooms over WebSocket at /live/<CODE>, so phones and laptops
 * on the same network can watch a game (the hosted version of the same relay is relay/worker.mjs).
 */
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { handle, leave, newPeer, emptyRoom, isRoomCode, recipients, LIMITS } from "./relay/room.mjs";

const root = resolve(fileURLToPath(new URL("./public/", import.meta.url)));
const port = Number(process.env.PORT) || 8080;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

export const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = normalize(join(root, path.endsWith("/") ? `${path}index.html` : path));
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    res.end(body);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  }
});

/* ------------------------------------------------------------------ live rooms over WebSocket (RFC 6455, text frames only) ------------------------------------------------------------------ */

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // an empty room keeps its last snapshot this long, for reconnects
const rooms = new Map();

function frame(opcode, payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : Buffer.alloc(n < 65536 ? 4 : 10);
  if (n >= 126) {
    head[0] = 0x80 | opcode;
    if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); } else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  }
  return Buffer.concat([head, payload]);
}

class Connection {
  constructor(socket) {
    this.socket = socket;
    this.peer = newPeer(randomBytes(4).toString("hex"));
    this.buffer = Buffer.alloc(0);
    this.parts = [];
    this.partBytes = 0;
    this.closed = false;
  }
  send(text) { if (!this.closed) this.socket.write(frame(0x1, Buffer.from(text))); }
  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    try { this.socket.end(frame(0x8, body)); } catch { /* already gone */ }
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }
  /** Feed raw bytes; calls deliver(text) for each complete text message. */
  receive(chunk, deliver) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0], b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f;
      let length = b1 & 0x7f, offset = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(LIMITS.maxMessageBytes)) return this.close(1009, "Too large");
        length = Number(big); offset = 10;
      }
      if (!(b1 & 0x80)) return this.close(1002, "Client frames must be masked");
      if (length > LIMITS.maxMessageBytes) return this.close(1009, "Too large");
      if (this.buffer.length < offset + 4 + length) return;
      const mask = this.buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
      this.buffer = this.buffer.subarray(offset + 4 + length);
      if (opcode === 0x8) return this.close(1000);
      if (opcode === 0x9) { this.socket.write(frame(0xA, payload)); continue; }
      if (opcode === 0xA) continue;
      if (opcode === 0x2) return this.close(1003, "Text only");
      if (opcode !== 0x1 && opcode !== 0x0) return this.close(1002, "Unknown opcode");
      if ((opcode === 0x1) === (this.parts.length > 0)) return this.close(1002, "Bad fragmentation");
      this.parts.push(payload);
      this.partBytes += payload.length;
      if (this.partBytes > LIMITS.maxMessageBytes) return this.close(1009, "Too large");
      if (fin) {
        const text = Buffer.concat(this.parts).toString("utf8");
        this.parts = []; this.partBytes = 0;
        deliver(text);
      }
    }
  }
}

server.on("upgrade", (req, socket, head) => {
  const code = /^\/live\/([A-Z0-9]{6})$/.exec(new URL(req.url, "http://x").pathname)?.[1];
  const key = req.headers["sec-websocket-key"];
  if (!isRoomCode(code) || String(req.headers.upgrade).toLowerCase() !== "websocket" || !key || req.headers["sec-websocket-version"] !== "13") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return;
  }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);

  const entry = rooms.get(code) || { room: emptyRoom(), connections: new Set(), idle: null };
  rooms.set(code, entry);
  clearTimeout(entry.idle);
  const connection = new Connection(socket);
  entry.connections.add(connection);
  socket.setTimeout(90_000, () => connection.close(1001, "Idle")); // clients ping every 25 s

  const peers = () => [...entry.connections].map(c => c.peer);
  const byPeer = peer => [...entry.connections].find(c => c.peer === peer);
  const route = (out, sender) => { for (const { to, text } of out) for (const target of recipients(to, peers(), sender)) byPeer(target)?.send(text); };
  const deliver = text => {
    const result = handle(entry.room, peers(), connection.peer, text);
    route(result.out, connection.peer);
    for (const k of result.kick) [...entry.connections].find(c => c.peer.id === k.id)?.close(k.code, k.reason);
    if (result.close) connection.close(result.close.code, result.close.reason);
  };
  const gone = () => {
    if (!entry.connections.delete(connection)) return;
    connection.closed = true;
    route(leave(entry.room, peers(), connection.peer).out, connection.peer);
    if (!entry.connections.size) entry.idle = setTimeout(() => rooms.delete(code), ROOM_TTL_MS).unref();
  };
  socket.on("data", chunk => connection.receive(chunk, deliver));
  socket.on("close", gone);
  socket.on("error", gone);
  if (head?.length) connection.receive(head, deliver);
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(port, () => {
    const lan = Object.values(networkInterfaces()).flat().filter(i => i?.family === "IPv4" && !i.internal).map(i => `http://${i.address}:${port}`);
    console.log(`Boardroom Chaos on http://localhost:${port}${lan.length ? `\nOn this network: ${lan.join("  ")}` : ""}`);
  });
}
