/** The five tabs (Play, Deals, Market, Board, Log), plus the setup and end-of-game screens. */
import * as E from "./engine.js";
import { SQUARES, DEEDS, GROUP_COLORS } from "./board.js";
import { RULES, RULEBOOK_VERSION } from "./rules.js";
import { renderBoard, tokenLabels, inkOn } from "./boardview.js";
import { describeAction } from "./clerk.js";
import {
  esc, usd, usd2, sel, chk, plural, icon, btn, dot, who, groupColor, squareName, ownersLine, buildingsBadge,
  sparkline, changeChip, die, statusChip, assetText, empty, safeColor, playerColor
} from "./ui.js";

/* ------------------------------------------------------------------ setup ------------------------------------------------------------------ */

export function setupView(ui, { hasKey }) {
  const st = ui.setup;
  const count = st.names.length;
  const rows = st.names.map((name, i) => `
    <div class="name-row">
      <span class="dot lg" style="--c:${E.PLAYER_COLORS[i]}"></span>
      <input name="setup-name-${i}" value="${esc(name)}" placeholder="Player ${i + 1}" maxlength="20" autocomplete="off" enterkeyhint="${i < count - 1 ? "next" : "done"}" aria-label="Player ${i + 1} name">
      ${count > E.MIN_PLAYERS ? btn(icon("close"), "setup-remove", { index: i }, "icon ghost", ` aria-label="Remove player ${i + 1}"`) : ""}
    </div>`).join("");
  const stepper = `<div class="stepper" role="group" aria-label="Number of players">
      ${btn(icon("minus"), "setup-count", { delta: -1 }, "icon ghost", ` aria-label="One fewer player"${count <= E.MIN_PLAYERS ? " disabled" : ""}`)}
      <b aria-live="polite">${count}</b>
      ${btn(icon("plus"), "setup-count", { delta: 1 }, "icon ghost", ` aria-label="One more player"${count >= E.MAX_PLAYERS ? " disabled" : ""}`)}
    </div>`;
  const modes = Object.entries(E.REGULATOR_MODES).map(([id, m]) => `
    <label class="radio-card${st.regulator === id ? " on" : ""}">
      <input type="radio" name="setup-regulator" value="${id}"${chk(st.regulator === id)}>
      <b>${esc(m.label)}</b><span>${esc(m.odds)}</span>
    </label>`).join("");
  return `
  <section class="setup">
    <div class="hero">
      <div class="logo">${icon("coins")}</div>
      <h1>Boardroom Chaos</h1>
      <p>The bank, stock exchange, regulator and referee for your Monopoly table. Play on the real board; let the app keep the books.</p>
    </div>
    <div class="card">
      <div class="card-head"><h2>Players <span class="muted small">${E.MIN_PLAYERS}–${E.MAX_PLAYERS}</span></h2>${stepper}</div>
      <div class="names">${rows}</div>
      ${count < E.MAX_PLAYERS ? btn(`${icon("plus")} Add player`, "setup-add", {}, "ghost wide") : ""}
      <p class="muted small">Someone arriving late can join mid-game from Settings or the player strip.</p>
    </div>
    <div class="card">
      <h2>House rules</h2>
      ${`<label class="field"><span class="lbl">Starting cash</span><select name="setup-cash">${[1000, 1500, 2000, 2500].map(v => `<option value="${v}"${sel(v, st.startingCash)}>${usd(v)}</option>`).join("")}</select></label>`}
      <div class="lbl">Regulator</div>
      <div class="radio-cards">${modes}</div>
      <label class="switch"><input type="checkbox" name="setup-parking"${chk(st.freeParking)}><span></span><span>Free Parking jackpot<small class="muted">taxes, fees and bail feed a pot</small></span></label>
      <label class="switch"><input type="checkbox" name="setup-jackpot-tax"${chk(st.jackpotTax)}><span></span><span>Jackpot tax<small class="muted">the pot is taxed 10% to 110% by bracket, and not fairly</small></span></label>
      <label class="switch"><input type="checkbox" name="setup-breaking-news"${chk(st.breakingNews)}><span></span><span>Breaking news<small class="muted">random tariffs, rent holidays, stimulus checks and audits</small></span></label>
    </div>
    <div class="card ai-callout">
      ${icon("spark")}
      <div><b>AI clerk ${hasKey ? "connected" : "optional"}</b><p>${hasKey ? "Speak or type what happened (“Sam pays Alex 200”) or ask for a ruling." : "Common commands work offline. Add an OpenRouter key for free-form requests, voice, rulings and headlines."}</p></div>
      ${btn(hasKey ? "Settings" : "Add key", "open-sheet", { sheet: "settings" }, "ghost")}
    </div>
    <div class="setup-actions">
      ${btn(`Start game ${icon("arrow")}`, "start-game", {}, "primary xl")}
      ${btn(`${icon("share")} Import a saved game`, "import", {}, "ghost")}
    </div>
  </section>`;
}

/* ------------------------------------------------------------------ play ------------------------------------------------------------------ */

function playerStrip(s) {
  const join = !s.ended && s.players.length < E.MAX_PLAYERS
    ? `<button type="button" role="listitem" class="pchip join" data-act="open-sheet" data-sheet="join" aria-label="Add a player">${icon("plus")}<span class="pworth">Add player</span></button>` : "";
  return `<div class="strip" role="list">${s.players.map(p => {
    const current = s.turn.playerId === p.id && !s.ended;
    const worth = E.netWorth(s, p.id);
    return `<button type="button" role="listitem" class="pchip${current ? " current" : ""}${p.out ? " out" : ""}" style="--c:${safeColor(p.color)}" data-act="open-sheet" data-sheet="player" data-id="${esc(p.id)}"${current ? ' aria-current="true"' : ""}>
      <span class="pname">${esc(p.name)}${p.inJail ? ` ${icon("jail", "xs")}` : ""}</span>
      <span class="pcash">${p.out ? (p.out === "merged" ? "Merged" : "Bankrupt") : usd(p.cash)}</span>
      <span class="pworth">${p.out ? "&nbsp;" : `worth ${usd(worth)}`}</span>
    </button>`;
  }).join("")}${join}</div>`;
}

function diceBlock(s, ui) {
  const t = s.turn, p = E.currentPlayer(s);
  const shown = t.dice ? `<div class="dice-shown${ui.rollFx ? " roll" : ""}">${die(t.dice[0])}${die(t.dice[1])}<span class="dice-total">${t.dice[0] + t.dice[1]}${t.dice[0] === t.dice[1] ? '<small>doubles</small>' : ""}</span></div>` : "";
  if (!t.canRoll) return shown;
  const jail = p.inJail ? `
    <div class="jail-box">${icon("jail")} <div><b>${esc(p.name)} is in Jail</b><small>Roll doubles to get out (attempt ${p.jailTries + 1} of 3), or pay first.</small></div></div>
    <div class="row">${btn(`Pay ${usd(s.settings.bail)} bail`, "pay-bail")}${p.jailCards ? btn("Use Jail card", "use-jail-card") : ""}</div>` : "";
  const waiting = Boolean(t.landing && !t.landing.done);
  const doubles = t.rolled && t.dice && t.dice[0] === t.dice[1] && !p.inJail;
  const again = doubles ? `<p class="note good">Doubles — ${waiting ? "settle this square, then roll again." : "roll again!"}</p>`
    : waiting ? '<p class="note">Settle this square first, then roll.</p>' : "";
  const realReady = ui.realDice && ui.realDice[0] && ui.realDice[1];
  const real = ui.realDice && !waiting ? `
    <div class="real-dice">
      ${[0, 1].map(k => `<div class="pick">${[1, 2, 3, 4, 5, 6].map(n => `<button type="button" class="pickdie${ui.realDice[k] === n ? " on" : ""}" data-act="pick-die" data-die="${k}" data-n="${n}" aria-label="Die ${k + 1}: ${n}">${die(n, "sm")}</button>`).join("")}</div>`).join("")}
      ${btn(realReady ? `Move ${ui.realDice[0] + ui.realDice[1]} squares` : "Pick both dice", "roll-real", {}, "primary wide", realReady ? "" : " disabled")}
    </div>` : "";
  return `${shown}${again}${jail}
    <div class="row roll-row">
      ${btn(`${icon("dice")} ${t.rolled ? "Roll again" : "Roll dice"}`, "roll", {}, "primary xl grow", waiting ? ' disabled title="Settle this square first"' : "")}
      ${btn(ui.realDice ? "Hide" : "Real dice", "toggle-real-dice", {}, "ghost", waiting ? " disabled" : "")}
    </div>${real}`;
}

function rentPreview(s, p, propertyId) {
  const dice = s.turn.dice ? s.turn.dice[0] + s.turn.dice[1] : 0;
  try { return E.rentQuote(s, p.id, propertyId, dice); } catch { return null; }
}

function cardHelper(s, ui, landing) {
  const amt = ui.cardAmount || "";
  const amounts = [10, 15, 20, 25, 50, 100, 150, 200];
  const targets = SQUARES.filter(sq => ["go", "street", "railroad", "utility", "jail"].includes(sq.kind) && (sq.kind !== "street" || ["illinois", "st-charles", "boardwalk"].includes(sq.id)) || sq.id === "reading-railroad");
  return `
    <div class="card-helper">
      <p class="muted">Read the ${landing.deck === "chance" ? "Chance" : "Community Chest"} card, then tell the bank what it says.</p>
      <div class="chips">${amounts.map(n => `<button type="button" class="chip-btn${Number(amt) === n ? " on" : ""}" data-act="card-amount" data-n="${n}">${usd(n)}</button>`).join("")}</div>
      <div class="row"><input name="card-amount" inputmode="numeric" placeholder="Amount" value="${esc(amt)}" class="grow"></div>
      <div class="grid2">
        ${btn("Collect from bank", "card", { type: "collect" })}
        ${btn("Pay the bank", "card", { type: "pay" })}
        ${btn("Collect from each", "card", { type: "collect_each" })}
        ${btn("Pay each player", "card", { type: "pay_each" })}
      </div>
      <div class="grid2">
        ${btn("Repairs $25 / $100", "card", { type: "repairs", house: 25, hotel: 100 })}
        ${btn("Repairs $40 / $115", "card", { type: "repairs", house: 40, hotel: 115 })}
        ${btn("Get out of Jail free", "card", { type: "jail_card" })}
        ${btn("Go to Jail", "card", { type: "go_to_jail" })}
        ${btn("Go back 3", "card", { type: "back_three" })}
        ${btn("Nothing to do", "waive", { reason: "card read" }, "ghost")}
      </div>
      <div class="row"><select name="card-square" class="grow" aria-label="Advance to">${targets.map(sq => `<option value="${sq.index}"${sel(sq.index, ui.cardSquare ?? 0)}>Advance to ${esc(sq.name)}</option>`).join("")}</select>${btn("Go", "card", { type: "move_to" })}</div>
    </div>`;
}

function landingCard(s, ui) {
  const t = s.turn, l = t.landing, p = E.currentPlayer(s);
  if (!l) return t.canRoll ? "" : `<div class="landing quiet"><p class="muted">${esc(p.name)} is on ${esc(squareName(p.position))}.</p></div>`;
  const sq = SQUARES[l.square];
  const head = (title, sub = "", color = "") => `<div class="landing-head"${color ? ` style="--g:${color}"` : ""}><small>${esc(p.name)} landed on</small><b>${esc(title)}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  const done = l.done && l.outcome ? `<p class="note good">${icon("check", "xs")} ${esc(l.outcome)}</p>` : "";
  let body = "";
  switch (l.kind) {
    case "buy": {
      const d = E.prop(s, l.propertyId);
      body = l.done ? done : `
        <div class="row">${btn(`Buy for ${usd(d.price)}`, "buy-landing", {}, "primary grow")}${btn("Auction", "open-sheet", { sheet: "auction", id: d.id })}</div>
        <div class="row">${btn("Details", "open-sheet", { sheet: "property", id: d.id }, "ghost")}${btn("Pass", "waive", { reason: "passed" }, "ghost")}</div>`;
      return `<div class="landing">${head(d.name, `Unowned · ${usd(d.price)}`, groupColor(d.group))}${body}</div>`;
    }
    case "rent": {
      const d = E.prop(s, l.propertyId);
      const q = rentPreview(s, p, l.propertyId);
      const passes = l.done ? [] : E.usablePasses(s, p.id, l.propertyId);
      const tariff = E.activeEvents(s).find(e => e.kind === "tariff" && e.group === d.group);
      body = l.done ? done : `
        <p>Owned by ${ownersLine(s, d)}${q ? ` · <b>${usd(q.total)}</b> <span class="muted">(${esc(q.note)}${q.halved ? ", antitrust half rent" : ""})</span>` : ""}</p>
        <div class="row">${btn(q ? (q.total ? `Pay ${usd(q.total)} rent` : "No rent due: record it") : "Pay rent", "pay-rent", {}, "primary grow")}${btn("Waive", "waive", { reason: "rent waived" }, "ghost")}</div>
        ${q?.total && tariff ? `<p class="note warn">${esc(tariff.title)}: the owner then pays the bank ${usd(q.total * tariff.factor)}.</p>` : ""}
        ${passes.map(pass => `<div class="row">${btn(`${icon("card")} Use ${esc(who(s, pass.grantorId))}'s rent-free pass`, "pay-rent", { pass: pass.id }, "grow")}</div>`).join("")}`;
      return `<div class="landing">${head(d.name, "", groupColor(d.group))}${body}</div>`;
    }
    case "tax":
      body = l.done ? done : `<div class="row">${btn(`Pay ${usd(l.amount)}`, "pay-tax", {}, "primary grow")}${btn("Waive", "waive", { reason: "tax waived" }, "ghost")}</div>
        <p class="muted small">Goes to ${s.settings.freeParking ? "the Free Parking pot" : "the bank"}.</p>`;
      return `<div class="landing">${head(sq.name, usd(l.amount))}${body}</div>`;
    case "parking": {
      const taxed = s.settings.jackpotTax && s.pot > 0 ? E.jackpotTax(s.pot) : null;
      body = l.done ? (done || '<p class="muted">Nothing in the pot.</p>') : `<div class="row">${btn(`${icon("coins")} Collect ${usd(taxed ? taxed.net : s.pot)}${taxed ? "" : " jackpot"}`, "collect-pot", { id: p.id }, "primary grow")}</div>
        ${taxed ? `<p class="muted small">The ${usd(s.pot)} jackpot, less ${usd(taxed.tax)} jackpot tax (R-19).</p>` : ""}`;
      return `<div class="landing">${head("Free Parking", s.settings.freeParking ? `Pot ${usd(s.pot)}` : "")}${body}</div>`;
    }
    case "card":
      return `<div class="landing">${head(sq.name)}${l.done ? done : cardHelper(s, ui, l)}</div>`;
    case "own": return `<div class="landing quiet">${head(E.prop(s, l.propertyId).name, "Their own property — no rent.", groupColor(E.prop(s, l.propertyId).group))}</div>`;
    case "mortgaged": return `<div class="landing quiet">${head(E.prop(s, l.propertyId).name, "Mortgaged — no rent.", groupColor(E.prop(s, l.propertyId).group))}</div>`;
    case "jailed": return `<div class="landing quiet">${head("Jail", p.inJail ? `In Jail${p.jailTries ? ` · ${p.jailTries} of 3 tries used` : ""}` : "")}</div>`;
    case "visiting": return `<div class="landing quiet">${head("Jail", "Just visiting.")}</div>`;
    case "go": return `<div class="landing quiet">${head("GO", `Collected ${usd(E.goSalary(s))}.`)}</div>`;
    default: return `<div class="landing quiet">${head(sq.name)}</div>`;
  }
}

/** Everything the table owes or must decide, gathered in one list. */
export function attentionItems(s) {
  const items = [];
  for (const due of E.openDues(s)) {
    items.push(`<div class="todo warn"><div><b>${esc(who(s, due.playerId))}</b> owes ${usd(due.amount)} <span class="muted">· ${esc(due.label)}</span></div>
      <div class="row">${btn("Pay", "pay-due", { id: due.id }, "sm primary")}${btn("Raise cash", "open-sheet", { sheet: "player", id: due.playerId }, "sm ghost")}</div></div>`);
  }
  for (const loan of E.openLoans(s).filter(l => l.status === "delinquent")) {
    items.push(`<div class="todo warn"><div><b>${esc(who(s, loan.borrowerId))}</b>'s bank loan is overdue: ${usd(loan.balance)}</div>${btn("Repay", "repay-loan", { id: loan.id }, "sm")}</div>`);
  }
  for (const r of s.reviews.filter(r => r.status === "auction_due")) {
    items.push(`<div class="todo warn"><div>Antitrust: <b>${esc(who(s, r.companyId))}</b> must auction one unimproved property.</div>${btn("Run auction", "open-sheet", { sheet: "divest", id: r.id }, "sm")}</div>`);
  }
  for (const f of s.filings.filter(E.isOpenFiling)) {
    let text = "";
    if (f.status === "awaiting_condition") text = "the regulator is writing a condition…";
    else if (f.status === "awaiting_signatures") {
      const missing = f.parties.filter(id => !f.signatures[id]).map(id => who(s, id));
      const votes = Object.entries(f.votes).filter(([, box]) => !E.voteTally(box, f.threshold).passed).map(([id]) => s.stocks[id].ticker);
      text = [missing.length && `needs ${missing.join(" & ")} to sign`, votes.length && `${votes.join(", ")} vote open`].filter(Boolean).join("; ") || "ready";
    } else if (f.status === "stalled") text = `stalled: ${f.note}`;
    else if (f.status === "scheduled") text = `settles in round ${f.settleRound}`;
    items.push(`<div class="todo${f.status === "stalled" ? " warn" : ""}"><div>“${esc(f.title)}” — ${esc(text)}</div>${btn("Open", "goto", { tab: "deals", focus: f.id }, "sm ghost")}</div>`);
  }
  return items;
}

/** The story that broke at the start of this turn, and the timed stories still in force. */
export function breakingView(s) {
  if (s.ended) return "";
  const fresh = s.turn.newsId ? (s.events || []).find(e => e.id === s.turn.newsId) : null;
  const active = E.activeEvents(s).filter(e => e !== fresh);
  if (!fresh && !active.length) return "";
  return `${fresh ? `<section class="card breaking" role="status"><div class="breaking-head"><b>Breaking news</b><span>${esc(fresh.title)}</span></div><p>${esc(fresh.text)}</p></section>` : ""}
    ${active.length ? `<div class="in-effect"><span class="muted small">In force:</span>${active.map(e => `<span class="chip">${esc(e.title)} <small>to the end of round ${e.until}</small></span>`).join("")}</div>` : ""}`;
}

function newsTicker(s) {
  const latest = s.news[0];
  const moves = s.lastMoves?.moves || [];
  if (!latest && !moves.length) return "";
  const byCompany = Object.fromEntries((latest?.items || []).map(i => [i.companyId, i.text]));
  return `<div class="card news">
    <div class="news-head">${icon("market")} <b>Boardroom Bulletin</b> <span class="muted">round ${latest?.round ?? s.lastMoves.round}</span></div>
    ${moves.map(m => `<div class="news-item" data-act="goto" data-tab="market"><span class="tick" style="--c:${playerColor(s, m.companyId)}">${esc(m.ticker)}</span><span class="ntext">${esc(byCompany[m.companyId] || `${m.ticker} closed at ${usd2(m.to)}.`)}</span>${changeChip(m.change)}</div>`).join("")}
  </div>`;
}

export function playView(s, ui) {
  const p = E.currentPlayer(s);
  const todo = attentionItems(s);
  const nextName = (() => { const order = s.players; let i = order.findIndex(x => x.id === p.id); for (let k = 0; k < order.length; k += 1) { i = (i + 1) % order.length; if (E.isActive(order[i])) return order[i].name; } return ""; })();
  return `
  ${playerStrip(s)}
  ${breakingView(s)}
  <section class="turn card" style="--c:${safeColor(p.color)}">
    <div class="turn-head"><span class="turn-badge">Round ${s.round}</span><h2>${esc(p.name)}'s turn</h2><span class="muted">on ${esc(squareName(p.position))}</span></div>
    ${diceBlock(s, ui)}
    ${landingCard(s, ui)}
  </section>
  ${todo.length ? `<section class="card"><h3>Needs attention</h3>${todo.join("")}</section>` : ""}
  <section class="quick">
    ${btn(`${icon("coins")}<span>Pay / collect</span>`, "open-sheet", { sheet: "transfer" }, "tile")}
    ${btn(`${icon("swap")}<span>Make a deal</span>`, "open-sheet", { sheet: "filing" }, "tile")}
    ${btn(`${icon("move")}<span>Move token</span>`, "open-sheet", { sheet: "move" }, "tile")}
    ${btn(`${icon("spark")}<span>Ask the clerk</span>`, "open-sheet", { sheet: "clerk" }, "tile")}
  </section>
  ${newsTicker(s)}
  <div class="endbar">
    ${btn(`End turn ${icon("arrow")} <small>${esc(nextName)}</small>`, "end-turn", {}, `primary xl wide${s.turn.landing && !s.turn.landing.done ? " pending" : ""}`)}
  </div>`;
}

/* ------------------------------------------------------------------ deals ------------------------------------------------------------------ */

function stamp(f) {
  if (!f.regulator) return "";
  const label = { approved: "Approved", conditional: "Conditional", rejected: "Rejected" }[f.regulator.outcome];
  return `<div class="stamp ${f.regulator.outcome}">${label}<small>draw ${f.regulator.draw}</small></div>`;
}

function voteBoxView(s, f, companyId, box, open) {
  const t = E.voteTally(box, f.threshold);
  const total = box.total || 1;
  const holders = Object.entries(box.snapshot).filter(([, n]) => n > 0);
  return `<div class="vote">
    <div class="vote-head"><b>${esc(s.stocks[companyId].ticker)} shareholder vote</b><span class="muted">${f.threshold >= 66 ? "needs two-thirds" : `needs more than ${f.threshold}%`}</span></div>
    <div class="bar"><i class="yes" style="width:${(t.yes / total) * 100}%"></i><i class="no" style="width:${(t.no / total) * 100}%"></i><b class="mark" style="left:${f.threshold}%"></b></div>
    <div class="holders">${holders.map(([id, n]) => {
      const ballot = box.ballots[id];
      return `<div class="holder">${dot(s, id)} ${esc(who(s, id))} <span class="muted">${n} sh</span>
        ${ballot ? `<span class="chip ${ballot === "yes" ? "st-settled" : "st-rejected"}">${ballot.toUpperCase()}</span>` : open ? `${btn("Yes", "vote", { id: f.id, company: companyId, holder: id, choice: "yes" }, "sm")}${btn("No", "vote", { id: f.id, company: companyId, holder: id, choice: "no" }, "sm ghost")}` : '<span class="muted">—</span>'}
      </div>`;
    }).join("")}</div>
  </div>`;
}

export function filingCard(s, f, { focus = false } = {}) {
  const open = f.status === "awaiting_signatures";
  const gives = f.kind === "trade" ? `<div class="gives">${f.parties.map(id => `<div><small>${dot(s, id)}${esc(who(s, id))} gives</small>${(f.gives[id] || []).map(a => `<span class="asset">${assetText(s, a)}</span>`).join("") || '<span class="muted">nothing</span>'}</div>`).join(`<span class="swap">${icon("swap")}</span>`)}</div>` : "";
  const merger = f.kind === "merger" ? `<p>${esc(who(s, f.parties[0]))} absorbs ${esc(who(s, f.parties[1]))}. Each ${esc(s.stocks[f.parties[1]].ticker)} share becomes <b>${f.ratio}</b> ${esc(s.stocks[f.parties[0]].ticker)} shares.</p>` : "";
  const cond = f.regulator?.condition;
  const effect = cond ? E.conditionEffect(s, f) : "";
  // The house wording already is the effect; show the cost line when the words differ (an AI wording, or a date set at settlement).
  const showCost = effect && !cond.text.toLowerCase().includes(effect.slice(0, -1).toLowerCase());
  const condition = cond ? `<div class="condition">${icon("gavel", "xs")} <span><b>Condition:</b> ${esc(cond.text)}${showCost ? `<small class="cost"><b>What it costs:</b> ${esc(effect)}</small>` : ""}${open ? '<small class="muted">Sign to accept it, or withdraw the filing (the fee is not refunded).</small>' : ""}</span></div>` : "";
  const drafting = f.status === "awaiting_condition" ? `<div class="condition pending"><span class="spinner"></span> The regulator is drafting a condition…${btn("Use a house condition", "local-condition", { id: f.id }, "sm ghost")}</div>` : "";
  const sigs = ["awaiting_signatures", "scheduled", "stalled"].includes(f.status) || Object.keys(f.signatures).length ? `<div class="sigs">${f.parties.map(id => f.signatures[id]
    ? `<span class="sig ok">${icon("check", "xs")} ${esc(who(s, id))}</span>`
    : open ? btn(`Sign as ${esc(who(s, id))}`, "sign", { id: f.id, party: id }, "sm primary") : `<span class="sig">${esc(who(s, id))}</span>`).join("")}</div>` : "";
  const votes = Object.entries(f.votes).map(([companyId, box]) => voteBoxView(s, f, companyId, box, open)).join("");
  const timing = f.status === "scheduled" ? `<p class="muted small">Settles automatically when round ${f.settleRound} begins.</p>`
    : f.status === "stalled" ? `<p class="note warn">Could not settle: ${esc(f.note)} — retries each turn until fixed or withdrawn.</p>`
    : f.note ? `<p class="muted small">${esc(f.note)}</p>` : "";
  const termsState = f.kind === "policy"
    ? (f.status === "active" ? `<div class="row">${btn("Repeal policy", "contract-status", { id: f.id, status: "void" }, "sm ghost danger")}</div>` : "")
    : (f.kind === "contract" ? ["active", "fulfilled", "breached"].includes(f.status) : f.kind === "trade" && f.terms && f.status === "settled")
      ? `<div class="row"><span class="muted small">Terms:</span>${["fulfilled", "breached", "void"].map(st => btn(st[0].toUpperCase() + st.slice(1), "contract-status", { id: f.id, status: st }, `sm ${f.termsStatus === st ? "on" : "ghost"}`)).join("")}</div>` : "";
  return `<article class="filing card${focus ? " focus" : ""}" id="filing-${f.id}">
    <header><span class="kind">${esc(f.kind)}</span><h3>${esc(f.title)}</h3>${statusChip(f.status)}</header>
    ${stamp(f)}
    ${gives}${merger}
    ${f.terms ? `<blockquote>${esc(f.terms)}</blockquote>` : ""}
    ${condition}${drafting}${sigs}${votes}${timing}${termsState}
    <footer><span class="muted small">Filed round ${f.filedRound} · fees ${usd(f.fee)}${f.termsStatus ? ` · terms ${esc(f.termsStatus)}` : ""}</span>${E.isOpenFiling(f) ? btn("Withdraw", "withdraw", { id: f.id }, "sm ghost danger") : ""}</footer>
  </article>`;
}

export function dealsView(s, ui) {
  const open = s.filings.filter(E.isOpenFiling);
  const live = s.filings.filter(f => f.status === "active");
  const closed = s.filings.filter(f => !E.isOpenFiling(f) && !live.includes(f));
  const mode = E.REGULATOR_MODES[s.settings.regulator];
  return `
  <div class="view-head"><h2>Deals</h2>${btn(`${icon("plus")} New`, "open-sheet", { sheet: "filing" }, "primary")}</div>
  <p class="muted small">Every trade, contract, company policy and merger is a filing: ${usd(s.settings.legalFee)} legal fee${s.settings.mergerFee ? ` (+${usd(s.settings.mergerFee)} for mergers)` : ""}; regulator ${esc(mode.label)} — ${esc(mode.odds)}. Signed filings settle ${plural(s.settings.lagRounds, "round")} later, automatically.</p>
  ${open.length ? open.map(f => filingCard(s, f, { focus: ui.focus === f.id })).join("") : empty("No open filings. Tap <b>New</b> to propose a trade, write a contract, set a company policy or launch a merger.", "deals")}
  ${live.length ? `<h3 class="sec">In force</h3>${live.map(f => filingCard(s, f)).join("")}` : ""}
  ${closed.length ? `<details class="history"${ui.dealsHistory ? " open" : ""}><summary data-act="toggle-history">History (${closed.length})</summary>${closed.map(f => filingCard(s, f)).join("")}</details>` : ""}`;
}

/* ------------------------------------------------------------------ market ------------------------------------------------------------------ */

export function marketView(s) {
  const q = E.bankQuote(s);
  const stocks = Object.entries(s.stocks).sort(([, a], [, b]) => (a.status === "listed" ? 0 : 1) - (b.status === "listed" ? 0 : 1));
  const standings = E.standingsOf(s);
  const maxWorth = Math.max(1, ...standings.map(r => Math.abs(r.total)));
  return `
  <div class="view-head"><h2>Market</h2></div>
  <p class="muted small">Tap a stock to buy its new shares at the market price, or to trade shares with a holder.</p>
  <section class="stocks">${stocks.map(([id, st]) => {
    const owner = s.players.find(p => p.id === id);
    const book = st.status === "listed" ? E.bookValue(s, id) : 0;
    return `<button type="button" class="stock card${st.status !== "listed" ? " delisted" : ""}" data-act="open-sheet" data-sheet="stock" data-id="${esc(id)}" style="--c:${safeColor(owner.color)}">
      <div class="stock-top"><span class="tick" style="--c:${safeColor(owner.color)}">${esc(st.ticker)}</span><span class="muted">${esc(owner.name)}</span></div>
      ${st.status === "listed" ? `<div class="stock-mid"><b class="price">${usd2(st.price)}</b>${changeChip(st.change)}</div>${sparkline(st.history)}
      <div class="muted small">book ${usd2(book)} · ${st.outstanding} sh</div>` : `<div class="muted">Delisted</div>`}
    </button>`;
  }).join("")}</section>
  <section class="card bank">
    <div class="view-head"><h3>${icon("bank")} Bank</h3>${btn("Borrow", "open-sheet", { sheet: "loan" }, "sm")}</div>
    <div class="stats">
      <div><small>Loan rate</small><b>${q.rate}%</b>${sparkline(s.bank.rateHistory, { w: 60, h: 18 })}</div>
      <div><small>Can lend</small><b>${usd(q.max)}</b></div>
      <div><small>Reserves</small><b>${usd(s.bank.cash)}</b></div>
      ${s.settings.freeParking ? `<div><small>Free Parking</small><b>${usd(s.pot)}</b></div>` : ""}
      <div><small>Houses / hotels</small><b>${s.supply.houses} / ${s.supply.hotels}</b></div>
    </div>
    ${q.emergency ? `<p class="note warn">The bank is printing emergency money (${usd(q.emergency)}) and has stopped lending.</p>` : ""}
    ${E.openLoans(s).map(l => `<div class="todo${l.status === "delinquent" ? " warn" : ""}"><div>${dot(s, l.borrowerId)}<b>${esc(who(s, l.borrowerId))}</b> owes ${usd(l.balance)} <span class="muted">· ${l.rate}% · due round ${l.dueRound}</span></div>${btn("Repay", "repay-loan", { id: l.id }, "sm")}</div>`).join("")}
  </section>
  <section class="card">
    <h3>${icon("trophy")} Standings</h3>
    ${standings.map((r, i) => `<div class="standing${r.out ? " out" : ""}" data-act="open-sheet" data-sheet="player" data-id="${r.id}">
      <span class="rank">${i + 1}</span>${dot(s, r.id)}<span class="grow">${esc(r.name)}${r.out ? ` <small class="muted">${r.out === "merged" ? `merged into ${esc(who(s, r.mergedInto))}` : "bankrupt"}</small>` : ""}</span><b>${usd(r.total)}</b>
      <div class="worthbar"><i style="width:${Math.max(0, r.cash) / maxWorth * 100}%;--c:#38bdf8"></i><i style="width:${r.property / maxWorth * 100}%;--c:#a78bfa"></i><i style="width:${r.stocks / maxWorth * 100}%;--c:#34d399"></i></div>
    </div>`).join("")}
    <p class="legend"><i style="--c:#38bdf8"></i>cash <i style="--c:#a78bfa"></i>property <i style="--c:#34d399"></i>shares in others</p>
  </section>`;
}

/* ------------------------------------------------------------------ board ------------------------------------------------------------------ */

/** Who is where, with each token as drawn on the board. */
export function boardLegend(s) {
  const labels = tokenLabels(s);
  return `<div class="board-legend">${s.players.map(p => `<span class="${p.out ? "out" : ""}"><i class="tok" style="--c:${safeColor(p.color)};--ink:${inkOn(p.color)}">${esc(labels[p.id])}</i>${esc(p.name)} <span class="muted">${p.out ? (p.out === "merged" ? "merged" : "bankrupt") : `${usd(p.cash)} · ${esc(squareName(p.position))}${p.inJail ? " (in Jail)" : ""}`}</span></span>`).join("")}</div>`;
}

export function boardView(s, ui) {
  const mode = ui.boardMode || "board";
  const seg = `<div class="seg">${[["board", "Board"], ["deeds", "Deeds"]].map(([id, label]) => `<button type="button" class="${mode === id ? "on" : ""}" data-act="board-mode" data-id="${id}">${label}</button>`).join("")}</div>`;
  if (mode === "board") return `<div class="view-head"><h2>Board</h2></div>${seg}${renderBoard(s)}${boardLegend(s)}<p class="muted small center">Tap a property for its deed, rent and actions.</p>`;
  return `<div class="view-head"><h2>Deeds</h2></div>${seg}${deedList(s, ui)}`;
}

function deedList(s, ui) {
  const filter = ui.boardFilter || "all";
  const groups = [...new Set(DEEDS.map(d => d.group))];
  const match = d => filter === "all" || (filter === "unowned" ? !s.props[d.id].owners.length : s.props[d.id].owners.some(o => o.id === filter));
  const chips = [["all", "All"], ["unowned", "Unowned"], ...E.activePlayers(s).map(p => [p.id, p.name])]
    .map(([id, label]) => `<button type="button" class="chip-btn${filter === id ? " on" : ""}" data-act="board-filter" data-id="${id}">${esc(label)}</button>`).join("");
  const rentText = d => {
    if (!d.owners.length) return usd(d.price);
    if (d.mortgaged) return '<span class="chip st-stalled">mortgaged</span>';
    if (d.kind === "utility") { const n = DEEDS.filter(x => x.kind === "utility" && E.prop(s, x.id).owners.map(o => o.id).join() === d.owners.map(o => o.id).join()).length; return `${n >= 2 ? 10 : 4}× dice`; }
    try { return `rent ${usd(E.rentFor(s, d.id, 7).total)}`; } catch { return ""; }
  };
  return `
  <div class="chips scroll">${chips}</div>
  ${groups.map(g => {
    const list = DEEDS.filter(d => d.group === g && match(d)).map(d => E.prop(s, d.id));
    if (!list.length) return "";
    return `<section class="group"><h4 style="--g:${GROUP_COLORS[g]}">${esc(g)}</h4>${list.map(d => `
      <button type="button" class="deed-row" data-act="open-sheet" data-sheet="property" data-id="${d.id}" style="--g:${groupColor(d.group)}">
        <span class="band"></span>
        <span class="grow"><b>${esc(d.name)}</b><small>${ownersLine(s, d)}</small></span>
        ${buildingsBadge(d.buildings)}
        <span class="rent">${rentText(d)}</span>
      </button>`).join("")}</section>`;
  }).join("")}`;
}

/* ------------------------------------------------------------------ log ------------------------------------------------------------------ */

export function logView(s, ui) {
  const tab = ui.logTab || "ledger";
  const seg = `<div class="seg">${[["ledger", "Ledger"], ["rulings", `Rulings${s.rulings.length ? ` (${s.rulings.length})` : ""}`], ["rules", "Rules"]].map(([id, label]) => `<button type="button" class="${tab === id ? "on" : ""}" data-act="log-tab" data-id="${id}">${label}</button>`).join("")}</div>`;
  let body = "";
  if (tab === "ledger") {
    const query = (ui.logQuery || "").toLowerCase();
    const entries = s.ledger.filter(e => !query || e.text.toLowerCase().includes(query)).slice(-300).reverse();
    let lastRound = null;
    body = `<div class="row"><input name="log-query" type="search" placeholder="Search the ledger" value="${esc(ui.logQuery || "")}" class="grow"></div>
      <div class="row"><input name="note-text" placeholder="Add a note to the record" class="grow" maxlength="500">${btn("Add", "add-note", {}, "sm")}</div>
      <ol class="ledger">${entries.map(e => {
        const header = e.round !== lastRound ? `<li class="round-sep">Round ${e.round}</li>` : "";
        lastRound = e.round;
        return `${header}<li class="t-${esc(e.type)}">${esc(e.text)}</li>`;
      }).join("") || "<li class='muted'>Nothing matches.</li>"}</ol>`;
  } else if (tab === "rulings") {
    body = s.rulings.length ? s.rulings.map(r => `<article class="card ruling">
      <header>${icon("gavel")}<h3>${esc(r.verdict)}</h3>${r.appeal ? `<span class="chip ${r.appeal.outcome === "upheld" ? "st-settled" : "st-rejected"}">${esc(r.appeal.outcome)}</span>` : ""}</header>
      ${r.question ? `<p class="muted small">Q: ${esc(r.question)}</p>` : ""}
      <p>${esc(r.summary)}</p>
      ${r.orders.length ? `<ul>${r.orders.map(o => `<li>${esc(o)}</li>`).join("")}</ul>` : ""}
      <p class="muted small">Round ${r.round}${r.cited.length ? ` · cites ${r.cited.map(esc).join(", ")}` : ""}${r.confidence ? ` · confidence ${Math.round(r.confidence * 100)}%` : ""}${r.model ? ` · ${esc(r.model)}` : ""}</p>
      ${r.appeal ? (r.appeal.note ? `<p class="small">Appeal: ${esc(r.appeal.note)}</p>` : "") : `<div class="row">${btn("Appeal: uphold", "appeal", { id: r.id, outcome: "upheld" }, "sm ghost")}${btn("Appeal: overturn", "appeal", { id: r.id, outcome: "overturned" }, "sm ghost")}</div>`}
    </article>`).join("") : empty("No rulings yet. Ask the clerk a rules question or describe a dispute.", "gavel");
  } else {
    const cats = [...new Set(RULES.map(r => r.category))];
    body = `<p class="muted small">House rulebook v${RULEBOOK_VERSION}. The clerk cites these ids in its rulings.</p>${cats.map(c => `<section class="card rules"><h3>${esc(c)}</h3>${RULES.filter(r => r.category === c).map(r => `<details><summary><span class="rid">${esc(r.id)}</span> ${esc(r.title)}</summary><p>${esc(r.text)}</p></details>`).join("")}</section>`).join("")}`;
  }
  return `<div class="view-head"><h2>Record</h2></div>${seg}${body}`;
}

/* ------------------------------------------------------------------ heard at the table ------------------------------------------------------------------ */

/** What the table monitor heard, each waiting for Apply (in the floating tray, or in the clerk while it is open). */
export function heardCards(s, heard) {
  if (!s || s.ended) return "";
  return heard.map(h => `<div class="heard-item" role="group" aria-label="Heard at the table">
      <div class="heard-head">${icon("wave", "xs")}<b>Heard${h.speaker ? ` · ${esc(h.speaker)}` : ""}</b>${h.quote ? `<q>${esc(h.quote)}</q>` : ""}</div>
      <ul>${h.actions.map(a => `<li>${esc(describeAction(s, a))}</li>`).join("")}</ul>
      <div class="row">${btn(`${icon("check")} Apply`, "heard-apply", { id: h.id }, "primary sm grow")}${btn("Dismiss", "heard-dismiss", { id: h.id }, "ghost sm")}</div>
    </div>`).join("");
}

/** The floating tray: the latest caption and the heard proposals. Hidden while a sheet is open. */
export function heardTray(s, heard, caption) {
  const cap = caption ? `<div class="caption${caption.source === "remote" ? " remote" : ""}">${icon(caption.source === "remote" ? "live" : "wave", "xs")}<b>${esc(caption.speaker || (caption.source === "remote" ? "Remote" : "Table"))}</b><span>${esc(caption.text)}</span></div>` : "";
  return `${cap}${heardCards(s, heard)}`;
}

/* ------------------------------------------------------------------ the end ------------------------------------------------------------------ */

export function endView(s) {
  const st = s.ended.standings;
  const podium = [st[1], st[0], st[2]].filter(Boolean);
  return `<section class="end">
    <div class="confetti" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</div>
    <div class="hero">${icon("trophy")}<h1>${esc(who(s, s.ended.winnerId))} wins!</h1><p class="muted">Game over after ${plural(s.ended.round, "round")} — ${esc(s.ended.reason)}.</p></div>
    <div class="podium">${podium.map(r => { const place = st.indexOf(r) + 1; return `<div class="place p${place}" style="--c:${playerColor(s, r.id)}"><b>${esc(r.name)}</b><span>${usd(r.total)}</span><div class="step">${place}</div></div>`; }).join("")}</div>
    <div class="card">${st.map((r, i) => `<div class="standing"><span class="rank">${i + 1}</span>${dot(s, r.id)}<span class="grow">${esc(r.name)}</span><span class="muted small">cash ${usd(r.cash)} · deeds ${usd(r.property)} · shares ${usd(r.stocks)}${r.debts ? ` · debts −${usd(r.debts)}` : ""}</span><b>${usd(r.total)}</b></div>`).join("")}</div>
    <div class="setup-actions">${btn("New game", "new-game", {}, "primary xl")}${btn(`${icon("share")} Export the record`, "export", {}, "ghost")}${btn("Back to the board", "review-ended", {}, "ghost")}</div>
  </section>`;
}
