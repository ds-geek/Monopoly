/** Rendering helpers shared by the views and sheets. Everything returns HTML strings. */
import * as E from "./engine.js";
import { GROUP_COLORS, SQUARES } from "./board.js";

export const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const usd = E.money;
export const usd2 = E.sharePrice;
export const attr = (name, value) => (value === undefined || value === null || value === false ? "" : value === true ? ` ${name}` : ` ${name}="${esc(value)}"`);
export const sel = (a, b) => (String(a) === String(b) ? " selected" : "");
export const chk = on => (on ? " checked" : "");
export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
export const pct = n => `${Number(n).toFixed(Number.isInteger(Number(n)) ? 0 : 1)}%`;

const ICONS = {
  dice: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.4" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>',
  deals: '<path d="M7 7h10M7 12h10M7 17h6"/><rect x="3" y="3" width="18" height="18" rx="3"/>',
  market: '<path d="M3 17l5-5 4 4 8-8"/><path d="M15 8h5v5"/>',
  board: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/>',
  log: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 010 10h-3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
  send: '<path d="M4 12l16-8-6 16-2-7-8-1z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  swap: '<path d="M7 7h13l-4-4M17 17H4l4 4"/>',
  coins: '<ellipse cx="9" cy="7" rx="6" ry="3"/><path d="M3 7v4c0 1.7 2.7 3 6 3s6-1.3 6-3V7"/><path d="M9 14v3c0 1.7 2.7 3 6 3s6-1.3 6-3v-4c0-1.7-2.7-3-6-3"/>',
  bank: '<path d="M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18"/>',
  jail: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 3v18M15 3v18"/>',
  move: '<path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3"/>',
  card: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  house: '<path d="M4 11l8-7 8 7v9H4z"/>',
  gavel: '<path d="M14 4l6 6M11 7l6 6M4 20l8-8M12.5 5.5l6 6-3 3-6-6z"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 01-8 0z"/><path d="M8 6H4a4 4 0 004 4M16 6h4a4 4 0 01-4 4M12 13v4M8 21h8"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  share: '<path d="M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 002 2h10a2 2 0 002-2v-5"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 015 0c0 1.6-2.5 2-2.5 4M12 17h.01"/>',
  rail: '<path d="M8 3L6 21M16 3l2 18M7.6 7h8.8M7 12h10M6.4 17h11.2"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 00-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0012 3z"/>',
  drop: '<path d="M12 3s6 6.5 6 11a6 6 0 01-12 0c0-4.5 6-11 6-11z"/>',
  live: '<circle cx="12" cy="12" r="2"/><path d="M7.8 16.2a6 6 0 010-8.4M16.2 7.8a6 6 0 010 8.4M4.9 19.1a10 10 0 010-14.2M19.1 4.9a10 10 0 010 14.2"/>',
  wave: '<path d="M3 11v2M7 8v8M11 4v16M15 7v10M19 10v4"/>',
  speaker: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0112 0M16 5.5a3 3 0 010 5M18 20a6 6 0 00-3-5.2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 4h6"/><circle cx="9" cy="14" r="1.3" fill="currentColor"/><circle cx="15" cy="14" r="1.3" fill="currentColor"/><path d="M2 13v3M22 13v3"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  play: '<path d="M7 5l12 7-12 7z"/>'
};
export const icon = (name, cls = "") => `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ""}</svg>`;

/** A button that dispatches a named action with data attributes. */
export function btn(label, action, data = {}, cls = "", extra = "") {
  const attrs = Object.entries(data).map(([k, v]) => attr(`data-${k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`, v)).join("");
  return `<button type="button" class="btn ${cls}" data-act="${esc(action)}"${attrs}${extra}>${label}</button>`;
}

/** Colours end up inside style attributes, so only a plain hex colour gets through. */
export const safeColor = color => (/^#[0-9a-f]{6}$/i.test(String(color)) ? color : "#64748b");
export const playerColor = (s, id) => safeColor(s.players.find(p => p.id === id)?.color);
export const dot = (s, id, size = "") => `<span class="dot ${size}" style="--c:${playerColor(s, id)}"></span>`;
export const who = (s, id) => E.nameOf(s, id);
export const Who = (s, id) => { const n = E.nameOf(s, id); return n.charAt(0).toUpperCase() + n.slice(1); };
export const groupColor = group => GROUP_COLORS[group] || "#64748b";
export const squareName = index => SQUARES[index]?.name || "?";

export function ownersLine(s, p) {
  if (!p.owners.length) return '<span class="muted">Unowned</span>';
  return p.owners.map(o => `${dot(s, o.id)}${esc(who(s, o.id))}${o.pct < 100 ? ` <span class="muted">${pct(o.pct)}</span>` : ""}`).join(" · ");
}

export function buildingsBadge(n) {
  if (!n) return "";
  return n === 5 ? '<span class="bld hotel" title="Hotel">H</span>' : `<span class="bld" title="${n} houses">${"▮".repeat(n)}</span>`;
}

export function sparkline(values, { w = 84, h = 26 } = {}) {
  if (!values || values.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}"></svg>`;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - min) / span) * (h - 4)).toFixed(1)}`).join(" ");
  const up = values[values.length - 1] >= values[0];
  return `<svg class="spark ${up ? "up" : "down"}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

export const changeChip = change => {
  const n = Number(change) || 0;
  return `<span class="chg ${n > 0 ? "up" : n < 0 ? "down" : ""}">${n > 0 ? "▲" : n < 0 ? "▼" : "•"} ${Math.abs(n).toFixed(1)}%</span>`;
};

const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
export function die(n, cls = "") {
  const on = PIPS[n] || [];
  return `<span class="die ${cls}" aria-label="${n}">${Array.from({ length: 9 }, (_, i) => `<i${on.includes(i + 1) ? ' class="on"' : ""}></i>`).join("")}</span>`;
}

export const STATUS_LABELS = {
  awaiting_condition: "Regulator writing condition", awaiting_signatures: "Awaiting signatures", scheduled: "Scheduled", stalled: "Stalled",
  settled: "Settled", active: "In force", rejected: "Rejected", withdrawn: "Withdrawn", void: "Void", fulfilled: "Fulfilled", breached: "Breached", lapsed: "Lapsed"
};
export const statusChip = status => `<span class="chip st-${esc(status)}">${esc(STATUS_LABELS[status] || status)}</span>`;

export function assetText(s, a) {
  if (a.type === "cash") return usd(a.amount);
  if (a.type === "property") return `${a.pct < 100 ? `${pct(a.pct)} of ` : ""}${esc(E.prop(s, a.propertyId).name)}`;
  if (a.type === "shares") {
    const price = s.stocks[a.companyId]?.price;
    return `${a.shares} ${a.issue ? "new " : ""}${esc(s.stocks[a.companyId]?.ticker || a.companyId)} shares${price ? ` <small class="muted">≈ ${usd(a.shares * price)} at market</small>` : ""}`;
  }
  if (a.type === "jail_card") return `${a.qty} Jail card${a.qty > 1 ? "s" : ""}`;
  return "?";
}

export function field(label, control, hint = "") {
  return `<label class="field"><span class="lbl">${label}</span>${control}${hint ? `<span class="hint">${hint}</span>` : ""}</label>`;
}

export function partyOptions(s, selected, { bank = true, pot = false, exclude = [] } = {}) {
  const list = E.activePlayers(s).filter(p => !exclude.includes(p.id)).map(p => `<option value="${p.id}"${sel(p.id, selected)}>${esc(p.name)}</option>`);
  if (bank) list.push(`<option value="${E.BANK}"${sel(E.BANK, selected)}>The bank</option>`);
  if (pot && s.settings.freeParking) list.push(`<option value="${E.POT}"${sel(E.POT, selected)}>Free Parking pot</option>`);
  return list.join("");
}

export const empty = (text, iconName = "info") => `<div class="empty">${icon(iconName)}<p>${text}</p></div>`;

export function timeAgo(iso) {
  const sec = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}
