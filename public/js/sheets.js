/** Bottom sheets: every focused task (paying, trading, building, asking the clerk, settings). */
import * as E from "./engine.js";
import { SQUARES, DEEDS } from "./board.js";
import { CLERK_MODELS, MONITOR_MODELS, aiSettings, aiReady, sessionSpend, listeningSpend } from "./ai.js";
import { LANGUAGES } from "./language.js";
import { describeAction } from "./clerk.js";
import { heardCards, auctionCard } from "./views.js";
import * as B from "./bot.js";
import {
  esc, usd, usd2, sel, chk, plural, pct, icon, btn, dot, who, groupColor, ownersLine, buildingsBadge, sparkline, changeChip,
  assetText, field, partyOptions, empty, safeColor
} from "./ui.js";

const num = v => (v === "" || v === undefined || v === null ? "" : v);

export function sheetFrame(title, body, { tall = false, cls = "" } = {}) {
  return `<div class="backdrop" data-act="close-sheet"></div>
  <div class="sheet ${tall ? "tall" : ""} ${cls}" role="dialog" aria-modal="true" aria-label="${String(title).replace(/<[^>]*>/g, "").replace(/"/g, "&quot;").replace(/\s+/g, " ").trim()}">
    <div class="grip"></div>
    <header><h2>${title}</h2>${btn(icon("close"), "close-sheet", {}, "icon ghost", ' aria-label="Close"')}</header>
    <div class="sheet-body">${body}</div>
  </div>`;
}

/* ------------------------------------------------------------------ player ------------------------------------------------------------------ */

/** Who plays the seat: a person, or the app's AI at a level (R-31). */
function seatControl(p) {
  if (E.isBot(p)) {
    return `<div class="todo bot-seat"><div>${icon("bot", "xs")} The app's AI plays ${esc(p.name)}
        <select name="player-bot-level" aria-label="How the AI plays">${Object.entries(E.BOT_LEVELS).map(([id, l]) => `<option value="${id}"${sel(id, p.bot.level)}>${esc(l.label)}</option>`).join("")}</select>
        <small class="muted">${esc(E.BOT_LEVELS[p.bot.level].blurb)}</small></div>
      ${btn(`${icon("user", "xs")} Take over`, "bot-seat", { id: p.id, level: "" }, "sm")}</div>`;
  }
  return `<div class="todo"><div>${icon("user", "xs")} Played by a person<small class="muted">Leaving early, or short a player? The app's AI can play this seat from here.</small></div>
    <div class="row">${Object.entries(E.BOT_LEVELS).map(([id, l]) => btn(`${id === "normal" ? `${icon("bot", "xs")} ` : ""}${esc(l.label)}`, "bot-seat", { id: p.id, level: id }, `sm${id === "normal" ? "" : " ghost"}`, ` title="Hand ${esc(p.name)} to the AI: ${esc(l.blurb)}"`)).join("")}</div></div>`;
}

function playerSheet(s, sh) {
  const p = E.getPlayer(s, sh.id);
  const b = E.netWorthBreakdown(s, p.id);
  const owned = DEEDS.map(d => E.prop(s, d.id)).filter(d => d.owners.some(o => o.id === p.id));
  const shares = Object.entries(s.stocks).filter(([, st]) => st.status === "listed" && st.holdings[p.id]).map(([id, st]) => ({ id, st, n: st.holdings[p.id] }));
  const flags = [
    p.inJail && `${icon("jail", "xs")} In Jail`,
    p.jailCards && `${p.jailCards} Get Out of Jail card${p.jailCards > 1 ? "s" : ""}`,
    p.halfRentUntil >= s.round && `Antitrust: half rent through round ${p.halfRentUntil}`,
    p.freezeUntil >= s.round && `Antitrust: no building through round ${p.freezeUntil}`,
    ...(s.passes || []).filter(pass => pass.holderId === p.id && !pass.used && pass.untilRound >= s.round)
      .map(pass => `${icon("card", "xs")} Rent-free pass on ${esc(who(s, pass.grantorId))}'s deeds until round ${pass.untilRound}`),
    p.out && (p.out === "merged" ? `Merged into ${esc(who(s, p.mergedInto))}` : "Bankrupt")
  ].filter(Boolean);
  const dues = E.openDues(s, p.id), loans = E.openLoans(s, p.id);
  const body = `
    <div class="pcard" style="--c:${safeColor(p.color)}">
      <div><small>Cash</small><b>${usd(p.cash)}</b></div>
      <div><small>Net worth</small><b>${usd(b.total)}</b></div>
      <div class="muted small">deeds ${usd(b.property)} · shares ${usd(b.stocks)}${b.debts ? ` · debts −${usd(b.debts)}` : ""} · on ${esc(SQUARES[p.position].name)}</div>
    </div>
    ${flags.length ? `<div class="chips">${flags.map(f => `<span class="chip">${f}</span>`).join("")}</div>` : ""}
    ${p.out ? "" : seatControl(p)}
    ${dues.map(d => `<div class="todo warn"><div>Owes ${usd(d.amount)} · ${esc(d.label)}</div>${btn("Pay", "pay-due", { id: d.id }, "sm primary")}</div>`).join("")}
    ${loans.map(l => `<div class="todo${l.status === "delinquent" ? " warn" : ""}"><div>Bank loan ${usd(l.balance)} due round ${l.dueRound}</div>${btn("Repay", "repay-loan", { id: l.id }, "sm")}</div>`).join("")}
    ${p.out ? "" : `<div class="grid2">
      ${btn(`${icon("coins")} Pay someone`, "open-sheet", { sheet: "transfer", from: p.id })}
      ${btn(`${icon("bank")} Collect from bank`, "open-sheet", { sheet: "transfer", from: E.BANK, to: p.id })}
      ${btn(`${icon("bank")} Borrow`, "open-sheet", { sheet: "loan", id: p.id })}
      ${btn(`${icon("move")} Move token`, "open-sheet", { sheet: "move", id: p.id })}
      ${p.inJail ? btn(`Pay ${usd(s.settings.bail)} bail`, "pay-bail", { id: p.id }) : btn(`${icon("jail")} Send to Jail`, "go-to-jail", { id: p.id })}
      ${btn(`${icon("swap")} Trade with…`, "open-sheet", { sheet: "filing", b: p.id })}
    </div>`}
    <h3 class="sec">Deeds (${owned.length})</h3>
    ${owned.length ? owned.map(d => {
      const share = d.owners.find(o => o.id === p.id).pct;
      return `<div class="deed-row static" style="--g:${groupColor(d.group)}"><span class="band"></span>
        <span class="grow" data-act="open-sheet" data-sheet="property" data-id="${d.id}"><b>${esc(d.name)}</b><small>${share < 100 ? `${pct(share)} · ` : ""}${d.mortgaged ? "mortgaged" : `mortgage value ${usd(d.mortgage)}`}</small></span>
        ${buildingsBadge(d.buildings)}
        ${d.buildings ? btn("Sell bldg", "build", { id: d.id, delta: -1 }, "sm ghost") : btn(d.mortgaged ? "Unmortgage" : "Mortgage", "mortgage", { id: d.id, on: d.mortgaged ? "" : "1" }, "sm ghost")}
      </div>`;
    }).join("") : '<p class="muted">No property yet.</p>'}
    <h3 class="sec">Shares</h3>
    ${shares.length ? shares.map(({ id, st, n }) => `<div class="kv"><span>${dot(s, id)}${esc(st.ticker)} <span class="muted">${n} sh · ${pct(Math.round(n / st.outstanding * 1000) / 10)}</span></span><b>${usd(n * st.price)}</b></div>`).join("") : '<p class="muted">No shares.</p>'}
    ${p.out ? "" : `<div class="danger-zone">${btn("Declare bankruptcy…", "open-sheet", { sheet: "bankrupt", id: p.id }, "ghost danger wide")}</div>`}`;
  return sheetFrame(`${dot(s, p.id, "lg")} ${E.isBot(p) ? `${icon("bot")} ` : ""}${esc(p.name)} <span class="muted">${esc(p.ticker)}</span>`, body, { tall: true });
}

/* ------------------------------------------------------------------ property ------------------------------------------------------------------ */

export function rentTable(d) {
  if (d.kind === "street") {
    const labels = ["Rent", "With colour set", "1 house", "2 houses", "3 houses", "4 houses", "Hotel"];
    const values = [d.rents[0], d.rents[0] * 2, ...d.rents.slice(1)];
    return `<table class="rents">${labels.map((l, i) => `<tr${(i === 0 && !d.buildings) || (i > 1 && d.buildings === i - 1) ? ' class="on"' : ""}><td>${l}</td><td>${usd(values[i])}</td></tr>`).join("")}
      <tr class="muted"><td>House cost</td><td>${usd(d.buildCost)}</td></tr><tr class="muted"><td>Mortgage</td><td>${usd(d.mortgage)}</td></tr></table>`;
  }
  if (d.kind === "railroad") return `<table class="rents">${[1, 2, 3, 4].map(n => `<tr><td>${plural(n, "railroad")} owned</td><td>${usd([25, 50, 100, 200][n - 1])}</td></tr>`).join("")}<tr class="muted"><td>Mortgage</td><td>${usd(d.mortgage)}</td></tr></table>`;
  return `<table class="rents"><tr><td>One utility</td><td>4 × dice</td></tr><tr><td>Both utilities</td><td>10 × dice</td></tr><tr class="muted"><td>Mortgage</td><td>${usd(d.mortgage)}</td></tr></table>`;
}

let ctxUi = {}; // the app's ui, for the auction card's drafts

function propertySheet(s, sh) {
  const d = E.prop(s, sh.id), dr = sh.draft;
  const owned = d.owners.length > 0;
  const current = E.currentPlayer(s);
  const actions = !owned ? `
      <div class="row">${`<select name="buyer" class="grow">${partyOptions(s, dr.buyer || current.id, { bank: false })}</select>`}<input name="price" inputmode="numeric" class="w6" placeholder="${d.price}" value="${esc(num(dr.price))}"></div>
      <div class="row">${btn("Buy", "buy", { id: d.id }, "primary grow")}${btn("Auction", "open-sheet", { sheet: "auction", id: d.id })}</div>`
    : `
      <div class="grid2">
        ${btn(d.mortgaged ? `Unmortgage (${usd(Math.round(d.mortgage * 1.1))})` : `Mortgage (+${usd(d.mortgage)})`, "mortgage", { id: d.id, on: d.mortgaged ? "" : "1" })}
        ${btn(`${icon("swap")} Offer a trade`, "trade-for", { id: d.id })}
        ${d.kind === "street" ? btn(`${icon("plus")} Build (${usd(d.buildCost)})`, "build", { id: d.id, delta: 1 }) : ""}
        ${d.kind === "street" && d.buildings ? btn(`${icon("minus")} Sell building`, "build", { id: d.id, delta: -1 }) : ""}
        ${E.auctionFor(s, d.id) ? "" : btn(`${icon("gavel")} Sell at auction`, "open-sheet", { sheet: "sell", id: d.id })}
      </div>
      ${E.auctionFor(s, d.id) ? auctionCard(s, E.auctionFor(s, d.id), ctxUi) : ""}
      <h3 class="sec">Charge rent</h3>
      <div class="row"><select name="visitor" class="grow">${partyOptions(s, dr.visitor || current.id, { bank: false })}</select>${d.kind === "utility" ? `<input name="dice" inputmode="numeric" class="w4" placeholder="dice" value="${esc(num(dr.dice ?? (s.turn.dice ? s.turn.dice[0] + s.turn.dice[1] : "")))}">` : ""}${btn("Pay rent", "charge-rent", { id: d.id })}</div>`;
  const body = `
    <div class="deed" style="--g:${groupColor(d.group)}">
      <div class="deed-band"><small>${esc(d.kind === "street" ? `${d.group} group` : d.group)}</small><b>${esc(d.name)}</b></div>
      ${rentTable(d)}
    </div>
    <p>${ownersLine(s, d)} ${d.mortgaged ? '<span class="chip st-stalled">mortgaged</span>' : ""} ${buildingsBadge(d.buildings)}${owned && d.kind === "street" && E.ownsWholeGroup(s, d.id) ? ' <span class="chip st-settled">colour set</span>' : ""}</p>
    ${actions}`;
  return sheetFrame(esc(d.name), body, { tall: true });
}

/* ------------------------------------------------------------------ money sheets ------------------------------------------------------------------ */

function transferSheet(s, sh) {
  const dr = sh.draft;
  const from = dr.from ?? sh.from ?? E.currentPlayer(s).id;
  const to = dr.to ?? sh.to ?? E.BANK;
  const body = `
    <div class="grid2">
      ${field("From", `<select name="from">${partyOptions(s, from, { pot: true })}</select>`)}
      ${field("To", `<select name="to">${partyOptions(s, to, { pot: true })}</select>`)}
    </div>
    ${field("Amount", `<input name="amount" inputmode="numeric" placeholder="0" value="${esc(num(dr.amount))}" autofocus>`)}
    <div class="chips">${[10, 25, 50, 100, 150, 200, 500].map(n => `<button type="button" class="chip-btn${Number(dr.amount) === n ? " on" : ""}" data-act="set-draft" data-name="amount" data-value="${n}">${usd(n)}</button>`).join("")}</div>
    ${field("What for", `<input name="memo" placeholder="optional — e.g. card, side bet, loan" value="${esc(dr.memo || "")}" maxlength="80">`)}
    ${btn("Pay", "transfer", {}, "primary xl wide")}`;
  return sheetFrame("Pay or collect", body);
}

function moveSheet(s, sh) {
  const dr = sh.draft;
  const playerId = dr.player ?? sh.id ?? E.currentPlayer(s).id;
  const p = E.getPlayer(s, playerId);
  const body = `
    ${field("Player", `<select name="player">${partyOptions(s, playerId, { bank: false })}</select>`)}
    ${field("Square", `<select name="square">${SQUARES.map(sq => `<option value="${sq.index}"${sel(sq.index, dr.square ?? p.position)}>${sq.index} · ${esc(sq.name)}</option>`).join("")}</select>`, "Use this for card moves, corrections, or when the token went somewhere the dice did not say.")}
    <label class="switch"><input type="checkbox" name="collectGo"${chk(dr.collectGo !== false)}><span></span>Collect GO salary if passing GO</label>
    ${btn("Move", "move", {}, "primary xl wide")}`;
  return sheetFrame("Move a token", body);
}

function auctionSheet(s, sh) {
  const d = E.prop(s, sh.id), dr = sh.draft;
  const open = E.auctionFor(s, d.id);
  const bots = s.players.some(p => E.isActive(p) && E.isBot(p));
  const inApp = open ? "" : `
    <div class="card inset">
      <b>${icon("gavel", "xs")} Run it in the app</b>
      <p class="muted small">The bank auctions <b>${esc(d.name)}</b> (list price ${usd(d.price)}) on everyone's screen: each bid must beat the last, ${bots ? "the AI players bid too, " : ""}players bid from their own devices or here, and the best bid buys it from the bank when the auction closes. No fee.</p>
      ${btn(`${icon("gavel")} Start the bank's auction`, "bank-auction", { id: d.id }, "primary wide")}
    </div>`;
  if (open) {
    return sheetFrame("Auction", `<p>The bank's auction for <b>${esc(d.name)}</b> is open${open.bids.length ? `: the best bid so far is ${usd(Math.max(...open.bids.map(b => b.amount)))}` : ""}. Bid on its card${open.bids.length ? "; the best bid buys it when the auction closes." : ", or call it off to bid out loud and record the result here."}</p>
      <div class="row">${btn("Go to the auction", "goto", { tab: "play", focus: open.id }, "primary grow")}${open.bids.length ? "" : btn("Call it off", "cancel-auction", { id: open.id }, "ghost")}</div>`);
  }
  const body = `${inApp}
    <p>Or bid out loud at the table, starting at $1, and record the winner here.</p>
    ${field("Winner", `<select name="winner">${partyOptions(s, dr.winner || E.activePlayers(s)[0].id, { bank: false })}</select>`)}
    ${field("Winning bid", `<input name="price" inputmode="numeric" value="${esc(num(dr.price))}" placeholder="0">`)}
    ${btn("Record auction", "auction", { id: d.id }, "xl wide")}`;
  return sheetFrame("Auction", body);
}

/** An owner puts a deed up for auction (R-29): public (5% to the bank) or silent (20%), with a reserve. */
function sellSheet(s, sh) {
  const d = E.prop(s, sh.id), dr = sh.draft;
  const owners = d.owners.filter(o => E.isActive(E.getPlayer(s, o.id)));
  if (!owners.length) return sheetFrame("Sell at auction", empty(`${esc(d.name)} has no owner to sell it. The bank auctions unowned deeds when someone lands on them.`));
  const seller = owners.some(o => o.id === dr.seller) ? dr.seller : (owners.find(o => o.id === s.turn.playerId) || owners[0]).id;
  dr.seller = seller;
  const mode = dr.mode === "silent" ? "silent" : "public";
  const stake = owners.find(o => o.id === seller).pct;
  const card = (id, title, text) => `<label class="radio-card${mode === id ? " on" : ""}"><input type="radio" name="auction-mode" value="${id}"${chk(mode === id)}><b>${title}</b><span>${text}</span></label>`;
  const body = `
    <p>Everyone else may bid on ${stake < 100 ? `${esc(who(s, seller))}'s ${pct(stake)} of ` : ""}<b>${esc(d.name)}</b>. The winner pays the seller, and the bank keeps its fee from the price.</p>
    ${owners.length > 1 ? field("Seller", `<select name="seller">${owners.map(o => `<option value="${o.id}"${sel(o.id, seller)}>${esc(who(s, o.id))} (${pct(o.pct)})</option>`).join("")}</select>`) : ""}
    <div class="radio-cards">
      ${card("public", "Public auction", "Open bidding: each bid must beat the last. The bank keeps 5%.")}
      ${card("silent", "Silent auction", "One sealed bid each, which a bidder may change until the close. Bids are read out at the end. The bank keeps 20%.")}
    </div>
    ${field("Reserve", `<input name="reserve" inputmode="numeric" placeholder="$0" value="${esc(num(dr.reserve))}">`, `The lowest price ${esc(who(s, seller))} will accept. List price ${usd(d.price)}${d.mortgaged ? "; it sells still mortgaged" : ""}.`)}
    ${btn(`${icon("gavel")} Open the ${mode} auction`, "open-auction", { id: d.id }, "primary xl wide")}
    <p class="muted small">While the auction runs, ${esc(d.name)} can't be traded, mortgaged or built on. The seller can call it off until the first bid.</p>`;
  return sheetFrame("Sell at auction", body);
}

/** A sealed bid, entered in private: the amount is never shown again until the close. */
function bidSheet(s, sh) {
  const a = (s.auctions || []).find(x => x.id === sh.id);
  if (!a || a.status !== "open") return sheetFrame("Sealed bid", empty("That auction has closed."));
  const d = E.prop(s, a.propertyId), dr = sh.draft;
  const bidders = E.activePlayers(s).filter(p => p.id !== a.sellerId && (!sh.bidder || p.id === sh.bidder));
  if (!bidders.length) return sheetFrame("Sealed bid", empty("Nobody can bid on this one."));
  const bidder = bidders.some(p => p.id === dr.bidder) ? dr.bidder : (bidders.find(p => p.id === s.turn.playerId) || bidders[0]).id;
  dr.bidder = bidder;
  const had = a.bids.some(b => b.playerId === bidder);
  const body = `
    <p class="note">${icon("lock", "xs")} ${sh.bidder ? "Only you see this." : `Hand the phone to <b>${esc(who(s, bidder))}</b>.`} Nobody sees the amount until ${esc(who(s, a.sellerId))} closes the auction.</p>
    ${sh.bidder ? "" : field("Bidder", `<select name="bidder">${bidders.map(p => `<option value="${p.id}"${sel(p.id, bidder)}>${esc(p.name)}${a.bids.some(b => b.playerId === p.id) ? " (has bid)" : ""}</option>`).join("")}</select>`)}
    ${field(`${had ? "New sealed bid" : "Sealed bid"} for ${esc(d.name)}`, `<input name="sealed" type="password" inputmode="numeric" autocomplete="off" placeholder="$" value="${esc(num(dr.sealed))}">`, `${a.reserve ? `Reserve ${usd(a.reserve)}. ` : ""}At most ${esc(who(s, bidder))}'s cash, ${usd(E.getPlayer(s, bidder).cash)}.${had ? " This replaces the earlier bid." : ""}`)}
    ${btn(`${icon("lock")} Seal the bid`, "sealed-bid", { id: a.id }, "primary xl wide")}`;
  return sheetFrame("Sealed bid", body);
}

function divestSheet(s, sh) {
  const r = s.reviews.find(x => x.id === sh.id), dr = sh.draft;
  if (!r || r.status !== "auction_due") return sheetFrame("Antitrust auction", empty("Nothing is waiting."));
  const options = E.divestOptions(s, r);
  if (!options.length) return sheetFrame("Antitrust auction", empty(`${esc(who(s, r.companyId))} has no unimproved, unmortgaged deed left to auction. The review becomes a $150 fine at the end of this turn.`));
  const body = `
    <p>${esc(who(s, r.companyId))} must sell one unimproved property to the highest bidder (${esc(r.reasons.join(", "))}).</p>
    ${field("Property", `<select name="property">${options.map(id => `<option value="${id}"${sel(id, dr.property)}>${esc(E.prop(s, id).name)}</option>`).join("")}</select>`)}
    ${field("Winner", `<select name="winner">${partyOptions(s, dr.winner, { bank: false, exclude: [r.companyId] })}</select>`)}
    ${field("Winning bid", `<input name="price" inputmode="numeric" value="${esc(num(dr.price))}">`)}
    ${btn("Complete the sale", "divest", { id: r.id }, "primary xl wide")}`;
  return sheetFrame("Antitrust auction", body);
}

export function loanPreview(s, value) {
  const q = E.bankQuote(s), amount = Math.round(Number(value) || 0);
  if (!amount) return "One loan per company at a time. Overdue loans are flagged on the Play tab.";
  return `Repay <b>${usd(amount + Math.round(amount * q.rate / 100))}</b> by round ${s.round + q.term}. One loan per company at a time.`;
}

function loanSheet(s, sh) {
  const dr = sh.draft, q = E.bankQuote(s);
  const borrower = dr.borrower ?? sh.id ?? E.currentPlayer(s).id;
  const body = `
    <div class="stats"><div><small>Rate today</small><b>${q.rate}%</b></div><div><small>Lends</small><b>${usd(q.min)}–${usd(q.max)}</b></div><div><small>Term</small><b>${plural(q.term, "round")}</b></div></div>
    ${field("Borrower", `<select name="borrower">${partyOptions(s, borrower, { bank: false })}</select>`)}
    ${field("Amount", `<input name="amount" inputmode="numeric" value="${esc(num(dr.amount))}" placeholder="${q.min}–${q.max}">`)}
    <p class="muted" id="loan-preview">${loanPreview(s, dr.amount)}</p>
    ${btn("Take the loan", "take-loan", {}, "primary xl wide", q.max < q.min ? " disabled" : "")}`;
  return sheetFrame("Bank loan", body);
}

function joinSheet(s, sh) {
  const dr = sh.draft;
  const seats = E.MAX_PLAYERS - s.players.length;
  if (s.ended) return sheetFrame("Add a player", empty("The game is over."));
  if (seats <= 0) return sheetFrame("Add a player", empty(`The table is full: a game has at most ${E.MAX_PLAYERS} seats, counting players who are out.`));
  const last = E.activePlayers(s).at(-1);
  const level = Object.hasOwn(E.BOT_LEVELS, String(dr["new-bot"])) ? dr["new-bot"] : "";
  const choice = (id, title, text) => `<button type="button" class="radio-card${level === id ? " on" : ""}" data-act="set-draft" data-name="new-bot" data-value="${id}" aria-pressed="${level === id}"><b>${title}</b><span>${text}</span></button>`;
  const body = `
    <p>A late arrival joins at the end of the turn order${last ? `, after ${esc(last.name)}` : ""}. They start on GO with ${usd(s.settings.startingCash)} from the bank and list a company of their own.</p>
    <div class="radio-cards">
      ${choice("", `${icon("user", "xs")} A person`, "plays here or from their own device")}
      ${Object.entries(E.BOT_LEVELS).map(([id, l]) => choice(id, `${icon("bot", "xs")} AI · ${esc(l.label)}`, esc(l.blurb))).join("")}
    </div>
    ${field("Name", `<input name="new-name" value="${esc(dr["new-name"] || "")}" placeholder="${esc(level ? B.botName(s.players.length, s.players.map(p => p.name)) : `Player ${s.players.length + 1}`)}" maxlength="20" autocomplete="off" enterkeyhint="done"${level ? "" : " autofocus"}>`)}
    <p class="muted small">${plural(seats, "seat")} left. Undo removes them again if it was a mistake.</p>
    ${btn(`${icon(level ? "bot" : "plus")} Add ${level ? "the AI player" : "to the game"}`, "add-player", {}, "primary xl wide")}`;
  return sheetFrame("Add a player", body);
}

function bankruptSheet(s, sh) {
  const p = E.getPlayer(s, sh.id), dr = sh.draft;
  const body = `
    <p><b>${esc(p.name)}</b> leaves the game. Their stock is delisted.</p>
    ${field("Bankrupt to", `<select name="creditor">${partyOptions(s, dr.creditor || E.BANK, { exclude: [p.id] })}</select>`, "A player creditor receives the cash, deeds (buildings sold back at half price for them), shares and Jail cards. To the bank, deeds return unowned.")}
    ${btn(`Declare ${esc(p.name)} bankrupt`, "bankrupt", { id: p.id }, "danger xl wide")}`;
  return sheetFrame("Bankruptcy", body);
}

function confirmSheet(s, sh) {
  return sheetFrame(esc(sh.title), `<p>${sh.text}</p><div class="row">${btn("Cancel", "close-sheet", {}, "ghost grow")}${btn(esc(sh.confirm || "Confirm"), sh.action, sh.data || {}, `${sh.danger ? "danger" : "primary"} grow`)}</div>`);
}

/* ------------------------------------------------------------------ stock ------------------------------------------------------------------ */

const budgetOf = value => Math.round(Number(String(value ?? "").replace(/[^0-9.]/g, "")) || 0);

/** What a budget buys at market, for the stock sheet's live preview. */
export function sharePreview(s, companyId, value, buyerId = null) {
  const st = s.stocks[companyId];
  const budget = budgetOf(value), q = E.shareQuote(s, companyId, budget, buyerId);
  const company = esc(who(s, companyId));
  if (!q.available) return buyerId === companyId ? `The exchange holds no ${esc(st.ticker)} shares for ${company} to buy back.` : `No ${esc(st.ticker)} shares for sale: all ${st.authorized} authorized shares are out and the exchange holds none. Buy from a holder with a deal instead.`;
  const sources = [q.exchange && `${q.exchange} from the exchange, paid to the bank`, q.issued && `${q.issued} new, paid to ${company}`].filter(Boolean).join(", and ");
  if (!budget) {
    const waiting = E.exchangeShares(st);
    return `Enter what to spend. Each share bought lifts the price 0.5%, so the order pays the average; the total is rounded to the dollar. ${waiting ? `${waiting} shares wait on the exchange (paid to the bank)${buyerId === companyId ? "" : ", then new ones (paid to " + company + ")"}.` : `New shares are paid to ${company}; ${q.available} left.`}`;
  }
  if (!q.shares) return `${usd(budget)} doesn't buy one share at ${usd2(q.price)}.`;
  return `<b>${plural(q.shares, "share")}</b> at ${usd2(q.avg)} average = <b>${usd(q.cost)}</b> (${sources}). ${esc(st.ticker)} moves ${usd2(q.price)} → ${usd2(q.after)}.${q.cost < budget ? ` The other ${usd(budget - q.cost)} stays with the buyer.` : ""}`;
}

/** What selling at market pays, for the stock sheet's live preview. */
export function sellPreview(s, companyId, sellerId, value) {
  const st = s.stocks[companyId];
  if (!sellerId) return `Nobody but ${esc(who(s, companyId))} holds ${esc(st.ticker)} yet.`;
  const held = E.holding(s, companyId, sellerId), promised = E.promisedShares(s, sellerId, companyId), room = E.exchangeRoom(st);
  const free = Math.max(0, held - promised);
  const qty = budgetOf(value), name = esc(who(s, sellerId));
  if (!qty) return `${name} holds ${plural(held, "share")}${promised ? `, ${promised} of them promised in an open deal` : ""}. The exchange pays the average price as the order presses it down (0.5% a share), keeps a 1% fee, and takes ${room} more ${esc(st.ticker)} at most right now.`;
  if (qty > free) return `${name} can sell ${plural(free, "share")} now${promised ? ` (${promised} are promised in an open deal)` : ""}.`;
  if (qty > room) return room ? `The exchange will take only ${room} more ${esc(st.ticker)} shares (it holds at most 30% of a company). Sell the rest to a player in a deal.` : `The exchange holds all the ${esc(st.ticker)} it will take. Sell to a player in a deal, or wait for buyers.`;
  const q = E.sellQuote(s, companyId, qty);
  const paid = q.fee ? `${usd(q.gross)}, less the ${usd(q.fee)} fee: <b>${usd(q.proceeds)}</b>` : `<b>${usd(q.proceeds)}</b>`;
  return `<b>${plural(qty, "share")}</b> at ${usd2(q.avg)} average = ${paid} to ${name}. ${esc(st.ticker)} moves ${usd2(q.price)} → ${usd2(q.after)}.`;
}

const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
const signed = effect => `${effect >= 0 ? "+" : "−"}${Math.abs(Math.round(effect * 100))}%`;

/** Why a stock trades where it does: book value, the multiple's reasons, the last close and the analysts. */
export function whyPrice(s, companyId) {
  const v = E.marketView(s, companyId);
  if (!v) return "";
  const move = s.lastMoves?.moves?.find(m => m.companyId === companyId);
  return `
    <h3 class="sec">Why this price</h3>
    <div class="kv"><span>Book value</span><b>${usd2(v.book)}/sh</b></div>
    ${v.drivers.map(d => `<div class="kv"><span>${esc(capital(d.label))}</span><b class="${d.effect >= 0 ? "up" : "down"}">${signed(d.effect)}</b></div>`).join("") || '<p class="muted small">Nothing unusual: fair value is book value.</p>'}
    <div class="kv total"><span>Fair value now</span><b>${usd2(v.fair)}</b></div>
    ${move ? `<p class="small">Last close (round ${s.lastMoves.round}): ${usd2(move.from)} → <b>${usd2(move.to)}</b> ${changeChip(move.change)}${move.analyst ? ` · analysts ${move.analyst > 0 ? "+" : ""}${move.analyst}%${move.reason ? `: ${esc(move.reason)}` : ""}` : ""}</p>` : ""}
    <p class="muted small">Book value is the company's net worth (cash, deeds, shares in others, less debts) per share. At each round's close the price moves 35% of the way to fair value, keeps a little of its last move, and gets some noise; the AI analysts can add up to 5% either way. Every trade moves it in between (R-27).</p>`;
}

function stockSheet(s, sh) {
  const st = s.stocks[sh.id];
  const owner = E.getPlayer(s, sh.id);
  if (st.status !== "listed") return sheetFrame(esc(st.ticker), `<p>${esc(st.ticker)} is delisted.</p>`);
  const holders = Object.entries(st.holdings).sort((a, b) => b[1] - a[1]);
  const dr = sh.draft;
  const exchange = E.exchangeShares(st);
  const buyers = E.activePlayers(s).filter(p => p.id !== sh.id || exchange > 0);
  const buyer = buyers.some(p => p.id === dr.buyer) ? dr.buyer : (buyers.find(p => p.id === s.turn.playerId && p.id !== sh.id) || buyers.find(p => p.id !== sh.id) || buyers[0])?.id;
  dr.buyer = buyer;
  const canBuy = Boolean(buyer) && (exchange > 0 || (buyer !== sh.id && st.outstanding < st.authorized)) && !s.ended;
  const sellers = E.activePlayers(s).filter(p => p.id !== sh.id && (st.holdings[p.id] || 0) > 0);
  const seller = sellers.some(p => p.id === dr.seller) ? dr.seller : (sellers.find(p => p.id === s.turn.playerId) || sellers[0])?.id;
  dr.seller = seller;
  const held = seller ? E.holding(s, sh.id, seller) : 0;
  const share = n => pct(Math.round(n / st.outstanding * 1000) / 10);
  const buy = `
    <h3 class="sec">Buy at market</h3>
    <div class="grid2">
      ${field("Buyer", `<select name="buyer">${buyers.map(p => `<option value="${p.id}"${sel(p.id, buyer)}>${esc(p.name)}${p.id === sh.id ? " (buy back)" : ""}</option>`).join("")}</select>`)}
      ${field("Spend up to", `<input name="budget" inputmode="numeric" value="${esc(num(dr.budget))}" placeholder="$150">`)}
    </div>
    <div class="chips">${[50, 100, 150, 250, 500].map(v => `<button type="button" class="chip-btn${budgetOf(dr.budget) === v ? " on" : ""}" data-act="share-budget" data-amount="${v}">${usd(v)}</button>`).join("")}</div>
    <p class="muted" id="share-preview">${sharePreview(s, sh.id, dr.budget, buyer)}</p>
    ${btn("Buy at market", "buy-shares", { id: sh.id }, "primary wide", canBuy ? "" : " disabled")}`;
  const sell = sellers.length ? `
    <h3 class="sec">Sell at market</h3>
    <div class="grid2">
      ${field("Seller", `<select name="seller">${sellers.map(p => `<option value="${p.id}"${sel(p.id, seller)}>${esc(p.name)} (${st.holdings[p.id]})</option>`).join("")}</select>`)}
      ${field("Shares", `<input name="sell-qty" inputmode="numeric" value="${esc(num(dr["sell-qty"]))}" placeholder="${held}">`)}
    </div>
    <div class="chips">${[...new Set([held, Math.ceil(held / 2), 10, 5].filter(v => v > 0 && v <= held))].map(v => `<button type="button" class="chip-btn${budgetOf(dr["sell-qty"]) === v ? " on" : ""}" data-act="sell-step" data-amount="${v}">${v === held ? `All ${v}` : v}</button>`).join("")}</div>
    <p class="muted" id="sell-preview">${sellPreview(s, sh.id, seller, dr["sell-qty"])}</p>
    ${btn("Sell to the exchange", "sell-shares", { id: sh.id }, "wide", s.ended ? " disabled" : "")}` : `<h3 class="sec">Sell at market</h3><p class="muted small">Only ${esc(owner.name)} holds ${esc(st.ticker)} so far. A company can't sell its own shares on the exchange: it raises money by letting buyers take new shares, or by paying with new shares in a deal.</p>`;
  const body = `
    <div class="stock-hero" style="--c:${safeColor(owner.color)}"><b>${usd2(st.price)}</b>${changeChip(st.change)}<span class="muted">fair ${usd2(E.marketView(s, sh.id).fair)} · book ${usd2(E.bookValue(s, sh.id))}/sh</span></div>
    <div class="bigspark">${sparkline(st.history, { w: 320, h: 70 })}</div>
    ${whyPrice(s, sh.id)}
    <h3 class="sec">Who owns ${esc(st.ticker)}</h3>
    ${holders.map(([id, n]) => `<div class="kv"><span>${id === E.BANK ? `${icon("bank", "xs")} The exchange <small class="muted">for sale</small>` : `${dot(s, id)}${esc(who(s, id))}${id === sh.id ? ' <small class="muted">own shares</small>' : ""}`}</span><span class="muted">${n} sh · ${share(n)}</span><b>${usd(n * st.price)}</b></div>`).join("")}
    <p class="muted small">Ownership is a share count: shares held ÷ the ${st.outstanding} outstanding (${st.authorized} authorized). A price move never changes it; new shares dilute every holder; shares on the exchange don't vote. Rent pays a ${Math.round(s.settings.dividendRate * 100)}% dividend by shares held.</p>
    ${buy}
    ${sell}
    <h3 class="sec">Deals</h3>
    <div class="grid2">
      ${btn("Buy from a holder", "open-sheet", { sheet: "filing", kind: "trade", b: sh.id, bShares: sh.id })}
      ${btn("Pay with new shares", "open-sheet", { sheet: "filing", kind: "trade", a: sh.id, aIssue: sh.id })}
      ${btn("Company policy", "open-sheet", { sheet: "filing", kind: "policy", company: sh.id })}
      ${btn("Merger", "open-sheet", { sheet: "filing", kind: "merger", target: sh.id })}
    </div>`;
  return sheetFrame(`${dot(s, sh.id, "lg")} ${esc(st.ticker)} <span class="muted">${esc(owner.name)}</span>`, body, { tall: true });
}

/* ------------------------------------------------------------------ filing builder ------------------------------------------------------------------ */

function assetAdder(s, dr, side, giverId) {
  const adding = dr.adding?.side === side ? dr.adding.type : null;
  const buttons = `<div class="chips">${[["cash", "Cash"], ["property", "Deed"], ["shares", "Shares"], ["jail_card", "Jail card"]].map(([t, l]) => `<button type="button" class="chip-btn${adding === t ? " on" : ""}" data-act="asset-type" data-side="${side}" data-type="${t}">+ ${l}</button>`).join("")}</div>`;
  if (!adding) return buttons;
  let form = "";
  if (adding === "cash") form = `<input name="add-amount" inputmode="numeric" placeholder="Amount" value="${esc(num(dr["add-amount"]))}" class="grow">`;
  if (adding === "property") {
    const owned = DEEDS.map(d => E.prop(s, d.id)).filter(d => d.owners.some(o => o.id === giverId));
    form = owned.length ? `<select name="add-property" class="grow">${owned.map(d => `<option value="${d.id}"${sel(d.id, dr["add-property"])}>${esc(d.name)}${d.owners.find(o => o.id === giverId).pct < 100 ? ` (${pct(d.owners.find(o => o.id === giverId).pct)})` : ""}</option>`).join("")}</select><input name="add-pct" inputmode="decimal" class="w4" placeholder="100%" value="${esc(num(dr["add-pct"]))}">` : '<span class="muted grow">No deeds to give.</span>';
  }
  if (adding === "shares") {
    const listed = Object.entries(s.stocks).filter(([id, st]) => st.status === "listed" && (st.holdings[giverId] || id === giverId));
    const company = dr["add-company"] || listed[0]?.[0];
    form = `<select name="add-company" class="grow">${listed.map(([id, st]) => `<option value="${id}"${sel(id, company)}>${esc(st.ticker)} (holds ${st.holdings[giverId] || 0})</option>`).join("")}</select><input name="add-shares" inputmode="numeric" class="w4" placeholder="qty" value="${esc(num(dr["add-shares"]))}">
      ${company === giverId ? `<label class="switch sm"><input type="checkbox" name="add-issue"${chk(dr["add-issue"])}><span></span>new</label>` : ""}`;
  }
  if (adding === "jail_card") form = `<span class="grow">One Get Out of Jail Free card</span>`;
  return `${buttons}<div class="row adder">${form}${btn("Add", "asset-add", { side }, "sm primary")}${btn(icon("close"), "asset-cancel", {}, "sm icon ghost")}</div>`;
}

function giveColumn(s, dr, side, giverId) {
  const list = dr[side === "a" ? "givesA" : "givesB"] || [];
  return `<div class="give-col"><div class="lbl">${dot(s, giverId)}${esc(who(s, giverId))} gives</div>
    ${list.map((a, i) => `<span class="asset">${assetText(s, a)} <button type="button" class="x" data-act="asset-remove" data-side="${side}" data-i="${i}" aria-label="Remove">×</button></span>`).join("") || '<p class="muted small">Nothing yet.</p>'}
    ${assetAdder(s, dr, side, giverId)}</div>`;
}

function filingSheet(s, sh) {
  const dr = sh.draft;
  const kind = dr.kind || "trade";
  const tabs = `<div class="seg">${[["trade", "Trade"], ["contract", "Contract"], ["policy", "Policy"], ["merger", "Merger"]].map(([k, l]) => `<button type="button" class="${kind === k ? "on" : ""}" data-act="set-draft" data-name="kind" data-value="${k}">${l}</button>`).join("")}</div>`;
  const mode = E.REGULATOR_MODES[s.settings.regulator];
  let body = "";
  if (kind === "trade") {
    body = `
      <div class="grid2">
        ${field("Proposer", `<select name="a">${partyOptions(s, dr.a, { bank: false })}</select>`)}
        ${field("With", `<select name="b">${partyOptions(s, dr.b, { bank: false, exclude: [dr.a] })}</select>`)}
      </div>
      <div class="gives builder">${giveColumn(s, dr, "a", dr.a)}<span class="swap">${icon("swap")}</span>${giveColumn(s, dr, "b", dr.b)}</div>
      ${field("Extra terms", `<textarea name="terms" rows="2" placeholder="optional — e.g. 'Alex skips rent on Boardwalk once'">${esc(dr.terms || "")}</textarea>`, "Terms are recorded and enforceable by ruling; the app moves only the assets above.")}`;
  } else if (kind === "contract") {
    body = `
      <div class="lbl">Parties</div>
      <div class="chips">${E.activePlayers(s).map(p => `<button type="button" class="chip-btn${(dr.parties || []).includes(p.id) ? " on" : ""}" data-act="toggle-party" data-id="${p.id}">${dot(s, p.id)}${esc(p.name)}</button>`).join("")}</div>
      ${field("Title", `<input name="title" value="${esc(dr.title || "")}" placeholder="e.g. Non-aggression pact" maxlength="100">`)}
      ${field("Terms", `<textarea name="terms" rows="4" placeholder="What each party promises, for how long, and what happens on breach.">${esc(dr.terms || "")}</textarea>`, "Contracts skip the regulator and bind as soon as every party signs.")}`;
  } else if (kind === "policy") {
    body = `
      ${field("Company", `<select name="company">${partyOptions(s, dr.company, { bank: false })}</select>`)}
      ${field("Title", `<input name="title" value="${esc(dr.title || "")}" placeholder="e.g. Loyalty discount" maxlength="100">`)}
      ${field("Policy", `<textarea name="terms" rows="3" placeholder="e.g. Shareholders pay half rent on our railroads.">${esc(dr.terms || "")}</textarea>`, "Needs a majority shareholder vote of that company.")}`;
  } else {
    const a = s.stocks[dr.acquirer], t = s.stocks[dr.target];
    body = `
      <div class="grid2">
        ${field("Acquirer", `<select name="acquirer">${partyOptions(s, dr.acquirer, { bank: false })}</select>`)}
        ${field("Target", `<select name="target">${partyOptions(s, dr.target, { bank: false, exclude: [dr.acquirer] })}</select>`)}
      </div>
      ${a && t ? `<p>Each ${esc(t.ticker)} share converts into <b>${Math.round(t.price / Math.max(1, a.price) * 100) / 100}</b> ${esc(a.ticker)} shares. Both companies' shareholders vote. The target's cash, deeds and debts move to the acquirer and its player stops taking turns (they keep their new shares).</p>` : ""}
      <p class="muted small">Merger fee ${usd(s.settings.mergerFee)} on top of the legal fee.</p>`;
  }
  return sheetFrame("New filing", `${tabs}${body}
    <p class="muted small">${usd(s.settings.legalFee)} legal fee · regulator ${esc(mode.label)} (${esc(mode.odds)}) · settles ${plural(s.settings.lagRounds, "round")} after signing.</p>
    ${btn("File it", "file", {}, "primary xl wide")}`, { tall: true });
}

/* ------------------------------------------------------------------ clerk ------------------------------------------------------------------ */

const EXAMPLES = ["Sam pays Alex 200", "Priya buys Boardwalk", "Jo rolled 4 and 3", "Alex goes to jail", "Can I build on a mortgaged group?", "Sam swaps Park Place for Alex's railroads plus 100"];

function clerkMessage(s, m, i) {
  if (m.role === "user") return `<div class="msg user">${m.by ? `<small class="by">${esc(m.by)}</small>` : ""}${esc(m.text)}</div>`;
  const actions = m.actions?.length ? `<div class="proposal">
      ${m.actions.map((a, k) => `<label class="act-line${m.applied ? " done" : ""}"><input type="checkbox" data-act="toggle-action" data-msg="${i}" data-k="${k}"${chk(m.selected[k])}${m.applied ? " disabled" : ""}><span>${esc(describeAction(s, a))}</span></label>`).join("")}
      ${m.applied ? `<p class="note good">${icon("check", "xs")} Applied — undo is one tap away.</p>` : `<div class="row">${btn(`Apply ${m.selected.filter(Boolean).length > 1 ? `${m.selected.filter(Boolean).length} steps` : ""}`, "clerk-apply", { msg: i }, "primary grow")}${btn("Dismiss", "clerk-dismiss", { msg: i }, "ghost")}</div>`}
      ${m.error ? `<p class="note warn">${esc(m.error)}</p>` : ""}
    </div>` : "";
  const ruling = m.ruling ? `<div class="ruling-card">
      <b>${icon("gavel", "xs")} ${esc(m.ruling.verdict)}</b><p>${esc(m.ruling.summary)}</p>
      ${m.ruling.orders.length ? `<ul>${m.ruling.orders.map(o => `<li>${esc(o)}</li>`).join("")}</ul>` : ""}
      <p class="muted small">${m.ruling.cited.length ? `Cites ${m.ruling.cited.map(esc).join(", ")} · ` : ""}confidence ${Math.round(m.ruling.confidence * 100)}%</p>
      ${m.recorded ? `<p class="note good">${icon("check", "xs")} Recorded in the Rulings log.</p>` : btn("Record this ruling", "clerk-record", { msg: i }, "sm")}
    </div>` : "";
  return `<div class="msg clerk${m.error && !m.actions?.length ? " err" : ""}">
    ${m.text ? `<p>${esc(m.text)}</p>` : ""}${m.question ? `<p class="q">${esc(m.question)}</p>` : ""}${actions}${ruling}
    <small class="src">${esc(m.source || "")}</small></div>`;
}

const LISTEN_LABEL = { starting: "Starting…", listening: "Listening", hearing: "Hearing someone…", transcribing: "Transcribing…", armed: "Go ahead, I'm listening…" };

/** Continuous listening: the switch, what it is doing, the last few lines heard and the voice samples. */
function listenBar(s, ui, t) {
  if (!s || s.ended) return "";
  const on = t.listening;
  const how = t.engine === "cloud" ? "cloud transcription, names speakers" : "device recognizer";
  const players = E.activePlayers(s);
  const status = on
    ? `<span data-listen="${esc(t.state)}" class="listen-state"><i></i><b class="ls-text">${esc(LISTEN_LABEL[t.state] || "Listening")}</b></span> <span class="muted small">${esc(how)} · $${t.spend.toFixed(3)} of $${t.budget.toFixed(2)}</span>`
    : `<span class="muted small">${t.available ? "I follow the conversation, offer ledger entries for what happens (you tap Apply), and answer when someone says “clerk, …”." : "Needs an OpenRouter key (cloud) or a device speech recognizer."}</span>`;
  return `<div class="listen-bar${on ? " on" : ""}">
    <label class="switch"><input type="checkbox" data-change="listen-switch"${chk(on)}${t.available || on ? "" : " disabled"}><span></span><b>Listen to the table</b></label>
    <div class="listen-status">${status}</div>
    ${on && t.lines.length ? `<ol class="talk">${t.lines.map(l => `<li><b>${esc(l.speaker || (l.source === "remote" ? "Remote" : "?"))}</b> ${esc(l.text)}</li>`).join("")}</ol>` : ""}
    ${heardCards(s, ui.heard || [])}
    ${on && t.engine === "cloud" ? `<details class="voices"${ui.voicesOpen ? " open" : ""}><summary data-act="toggle-voices">Teach voices <span class="muted">(${t.samples.length} of ${players.length})</span></summary>
      <p class="muted small">Each player says one sentence (3 seconds) so the transcriber can tell voices apart. Samples stay in memory for this session only.</p>
      <div class="chips">${players.map(p => `<button type="button" class="chip-btn${t.samples.includes(p.name) ? " on" : ""}" data-act="voice-sample" data-id="${esc(p.id)}"${t.recording ? " disabled" : ""}>${t.recording === p.id ? "Recording…" : `${icon("mic", "xs")} ${esc(p.name)}`}</button>`).join("")}
      ${t.samples.length ? btn("Clear", "voice-clear", {}, "sm ghost") : ""}</div>
    </details>` : ""}
  </div>`;
}

function clerkSheet(s, ui, { hasKey, canVoice, table }) {
  const c = ui.clerk;
  const voice = table?.listening ? (table.state === "armed" ? "armed" : "idle") : c.voice || "idle";
  const thinking = c.thinking ? '<div class="msg clerk thinking"><span class="spinner"></span> Thinking…</div>' : "";
  const log = c.messages.length ? c.messages.map((m, i) => clerkMessage(s, m, i)).join("") : `
    <div class="clerk-intro">
      <p>Tell me what happened at the table, or ask about the rules. Nothing changes until you tap <b>Apply</b>.</p>
      <div class="chips">${EXAMPLES.map(e => `<button type="button" class="chip-btn" data-act="clerk-example" data-text="${esc(e)}">${esc(e)}</button>`).join("")}</div>
      ${hasKey ? "" : `<p class="note">Offline mode: simple commands only. ${btn("Add an OpenRouter key", "open-sheet", { sheet: "settings" }, "sm ghost")} for free-form requests, rulings and cloud voice.</p>`}
    </div>`;
  const micLabel = voice === "listening" || voice === "recording" ? "Stop" : voice === "transcribing" ? "…" : voice === "armed" ? "Go" : "";
  const body = `
    ${table ? listenBar(s, ui, table) : ""}
    <div class="chat" id="chat">${log}${thinking}</div>
    <form class="composer" data-form="clerk">
      <textarea name="clerk-text" rows="1" placeholder="“Sam pays Alex 200, then Priya buys Boardwalk”" enterkeyhint="send">${esc(c.draft || "")}</textarea>
      ${canVoice ? `<button type="button" class="btn icon mic ${voice}" data-act="clerk-mic" aria-label="Voice input">${icon("mic")}${micLabel ? `<small>${micLabel}</small>` : ""}</button>` : ""}
      <button type="submit" class="btn icon primary" aria-label="Send"${c.thinking ? " disabled" : ""}>${icon("send")}</button>
    </form>`;
  return sheetFrame(`${icon("spark")} Clerk`, body, { tall: true, cls: "clerk-sheet" });
}

/* ------------------------------------------------------------------ settings ------------------------------------------------------------------ */

const modelSelect = (change, models, value) => `<select data-change="${change}">${models.map(m => `<option value="${m.id}"${sel(m.id, value)}>${esc(m.label)} — ${esc(m.note)}</option>`).join("")}${models.some(m => m.id === value) ? "" : `<option value="${esc(value)}" selected>${esc(value)}</option>`}</select>`;

function settingsSheet(s, ui, { prefs, version, live, canSpeak }) {
  const ai = aiSettings();
  const dr = ui.sheet.draft;
  const spend = sessionSpend();
  const status = ui.keyStatus;
  const body = `
    <section class="card flat">
      <h3>${icon("spark")} AI clerk · OpenRouter</h3>
      <p class="muted small">One OpenRouter key powers the clerk, the table monitor, regulator conditions, the market desk and cloud voice. The key stays on this device and is sent only to openrouter.ai. Get one at <a href="https://openrouter.ai/keys" target="_blank" rel="noopener">openrouter.ai/keys</a>.</p>
      <div class="row"><input name="ai-key" type="password" autocomplete="off" spellcheck="false" placeholder="${ai.apiKey ? `sk-or-…${esc(ai.apiKey.slice(-4))} saved` : "sk-or-v1-…"}" value="${esc(dr["ai-key"] || "")}" class="grow">${btn("Save", "ai-save-key", {}, "primary")}</div>
      <label class="switch"><input type="checkbox" data-change="ai-remember"${chk(ai.rememberKey)}><span></span>Remember the key on this device</label>
      ${aiReady() ? `<div class="row">${btn("Test key", "ai-test", {}, "sm")}${btn("Forget key", "ai-forget", {}, "sm ghost danger")}</div>` : ""}
      ${status ? `<p class="note ${status.ok ? "good" : "warn"}">${esc(status.text)}</p>` : ""}
      ${field("Clerk model", modelSelect("ai-model", CLERK_MODELS, ai.model), "Answers when you ask: a tap, the mic, or “clerk, …”. Muse Ember was as accurate as Sonnet in our tests, about 1/100¢ a request; Sonnet costs about ¾¢.")}
      ${field("Table monitor model", modelSelect("ai-monitor-model", MONITOR_MODELS, ai.monitorModel), "Follows table talk while listening, so it runs often. HY4 Flash caught every English event in our tests, in about half a second. At a Hindi or Hinglish table Muse Ember listens instead while this is on HY4 Flash: it understood Hindi better.")}
      <label class="switch"><input type="checkbox" data-change="ai-headlines"${chk(ai.headlines)}><span></span>AI market desk: each round's headlines, and an analysts' read that can move a price up to 5%</label>
      ${spend.calls ? `<p class="muted small">This session: ${plural(spend.calls, "AI call")}, about $${spend.cost.toFixed(4)}${listeningSpend() ? ` (listening $${listeningSpend().toFixed(4)})` : ""}.</p>` : ""}
    </section>
    <section class="card flat">
      <h3>${icon("mic")} Voice</h3>
      ${field("Table language", `<select data-change="pref-language">${LANGUAGES.map(l => `<option value="${l.id}"${sel(l.id, prefs.language || "en")}>${esc(l.label)}</option>`).join("")}</select>`, "What the table speaks. A Hinglish or Hindi table listens in Hindi (India), which also catches the English in a sentence; the clerk understands all three and answers in the language it was asked in. Players' devices follow this.")}
      ${field("Push to talk", `<select data-change="ai-voice">${[["auto", "Automatic"], ["device", "Device only"], ["cloud", "Cloud (OpenRouter)"]].map(([v, l]) => `<option value="${v}"${sel(v, ai.voice)}>${l}</option>`).join("")}</select>`, "Automatic uses this device's recognizer and falls back to the cloud.")}
      ${field("Listening to the table", `<select data-change="ai-listen-engine">${[["auto", "Automatic"], ["cloud", "Cloud: tells voices apart"], ["device", "Device: free"]].map(([v, l]) => `<option value="${v}"${sel(v, ai.listenEngine)}>${l}</option>`).join("")}</select>`, "The cloud is more accurate: about 3¢ an hour of nonstop talk, 30–45¢ once it has learned your voices. The device recognizer is free. Automatic uses the cloud when a key is set.")}
      ${field("Listening budget per session", `<select data-change="ai-listen-budget">${[0.25, 0.5, 1, 2, 5].map(v => `<option value="${v}"${sel(v, ai.listenBudget)}>$${v.toFixed(2)}</option>`).join("")}</select>`, "Listening stops by itself once the monitor and transcription have spent this much.")}
      ${field("Read the clerk's answers aloud", `<select data-change="pref-speakClerk">${[["voice", "When asked by voice"], ["always", "Always"], ["off", "Never"]].map(([v, l]) => `<option value="${v}"${sel(v, prefs.speakClerk || "voice")}>${l}</option>`).join("")}</select>`)}
      <label class="switch"><input type="checkbox" data-change="pref-announce"${chk(prefs.announce)}${canSpeak ? "" : " disabled"}><span></span>Announce rolls, purchases and rent aloud</label>
      ${canSpeak ? "" : '<p class="muted small">This device has no text-to-speech voice.</p>'}
    </section>
    <section class="card flat">
      <h3>${icon("bot")} AI players</h3>
      <p class="muted small">Seats the app plays: pick them at setup, add one from the player strip, or hand a seat to the AI from its player card. They play on this device, by the same rules as everyone.</p>
      ${field("Pace", `<select data-change="pref-botSpeed">${Object.entries(B.SPEEDS).map(([id, sp]) => `<option value="${id}"${sel(id, prefs.botSpeed || "normal")}>${esc(sp.label)}</option>`).join("")}</select>`, "How long the table gets to follow each AI move. Fast suits a table of AI players you are watching.")}
      ${field("What they say", `<select data-change="pref-botTalk">${[["quips", "Short lines at big moments"], ["ai", "Fresh lines from the AI (uses the key)"], ["off", "Nothing"]].map(([v, l]) => `<option value="${v}"${sel(v, prefs.botTalk || "quips")}${v === "ai" && !aiReady() ? " disabled" : ""}>${l}</option>`).join("")}</select>`, "They speak in the table language, read aloud when announcing is on, and show on everyone's screen. Fresh lines use the cheap monitor model: a fraction of a cent a game.")}
    </section>
    <section class="card flat">
      <h3>${icon("live")} Live table</h3>
      <p class="muted small">Share the board with remote players: they open a link in any browser. ${live.native && !live.hasDefault ? "The app needs a relay server: deploy the free Cloudflare Worker in the repository's relay folder and enter its address." : "Leave the server empty to use this page's own server."}</p>
      <div class="row"><input name="live-server" inputmode="url" autocomplete="off" spellcheck="false" placeholder="${esc(live.server || "your-relay.workers.dev")}" value="${esc(dr["live-server"] ?? prefs.liveServer ?? "")}" class="grow">${btn("Save", "live-server-save", {}, "sm")}</div>
      ${btn(`${icon("live")} ${live.status === "off" ? "Go live…" : "Live table…"}`, "open-sheet", { sheet: "live" }, "wide")}
    </section>
    <section class="card flat">
      <h3>Table</h3>
      <label class="switch"><input type="checkbox" data-change="pref-sound"${chk(prefs.sound)}><span></span>Sound effects</label>
      <label class="switch"><input type="checkbox" data-change="pref-haptics"${chk(prefs.haptics)}><span></span>Haptics</label>
      <label class="switch"><input type="checkbox" data-change="pref-keepAwake"${chk(prefs.keepAwake)}><span></span>Keep the screen on during a game</label>
    </section>
    ${s ? `<section class="card flat">
      <h3>${icon("spark")} Game rules</h3>
      <label class="switch"><input type="checkbox" data-change="game-rule" data-rule="jackpotTax"${chk(s.settings.jackpotTax)}${s.ended ? " disabled" : ""}><span></span>Jackpot tax on Free Parking</label>
      <p class="muted small">The pot is taxed in brackets from 10% to 110%, and the law is not consistent: a $500 jackpot nets less than a $400 one (R&#8209;19).</p>
      ${s.settings.freeParking ? `${field("Free Parking gets", `<select data-change="pot-share"${s.ended ? " disabled" : ""}>${Object.entries(E.POT_SHARES).sort((a, b) => b[0] - a[0]).map(([v, label]) => `<option value="${v}"${sel(Number(v), s.settings.potShare)}>${label === "all" ? "All" : label === "half" ? "Half" : "A quarter"} of each tax, fine and fee</option>`).join("")}</select>`)}
      <p class="muted small">The bank keeps the rest. Half keeps the jackpot from snowballing (R&#8209;15).</p>` : ""}
      <label class="switch"><input type="checkbox" data-change="game-rule" data-rule="breakingNews"${chk(s.settings.breakingNews)}${s.ended ? " disabled" : ""}><span></span>Breaking news</label>
      <p class="muted small">From round 2, a story can break at the start of any turn: tariffs, rent holidays, stimulus checks, audits (R&#8209;25).</p>
      ${s.settings.breakingNews && !s.ended ? btn("Run a story now", "run-news", {}, "sm") : ""}
    </section>
    <section class="card flat">
      <h3>This game</h3>
      <p class="muted small">${esc(s.name)} · round ${s.round} · ${plural(s.players.length, "player")} · regulator ${esc(E.REGULATOR_MODES[s.settings.regulator].label)} · Free Parking ${s.settings.freeParking ? `on${s.settings.jackpotTax ? ", taxed" : ""}` : "off"} · breaking news ${s.settings.breakingNews ? "on" : "off"}</p>
      <div class="grid2">
        ${btn(`${icon("share")} Export save`, "export")}
        ${btn("Import save", "import")}
        ${s.ended || s.players.length >= E.MAX_PLAYERS ? "" : btn(`${icon("plus")} Add a player`, "open-sheet", { sheet: "join" })}
        ${s.ended ? "" : btn(`${icon("trophy")} End game now`, "confirm-end")}
        ${btn("New game", "confirm-new", {}, "ghost danger")}
      </div>
    </section>` : `<section class="card flat">${btn("Import a saved game", "import", {}, "wide")}</section>`}
    <p class="muted small center">Boardroom Chaos ${esc(version)}</p>`;
  return sheetFrame(`${icon("gear")} Settings`, body, { tall: true });
}

/* ------------------------------------------------------------------ live table ------------------------------------------------------------------ */

const LIVE_STATUS = { connecting: "Connecting…", retrying: "Reconnecting…", live: "Live", failed: "Stopped", off: "Off" };

function liveSheet(s, ui, { live, prefs }) {
  const dr = ui.sheet.draft;
  if (live.status === "off" || live.status === "failed") {
    const needsServer = live.native && !live.server;
    const body = `
      <p>Share this table live. Anyone with the link sees the board, the dice, whose turn it is, the market and the deals as you play, in any browser. Each player can join from their own phone or laptop: add their name before you start, take their seat, and make their own moves (roll, buy, pay, trade shares, bid) while this device keeps the books. Use it alongside a video or voice call.</p>
      ${live.error ? `<p class="note warn">${esc(live.error)}</p>` : ""}
      ${field("Live server", `<input name="live-server" inputmode="url" autocomplete="off" spellcheck="false" placeholder="${esc(live.server || "your-relay.workers.dev")}" value="${esc(dr["live-server"] ?? prefs.liveServer ?? "")}">`,
        needsServer ? "The app needs a relay: deploy the free Cloudflare Worker from the relay folder of the repository, then enter its address." : `Relay: ${esc(live.server)}. Leave empty to keep it.`)}
      ${btn(`${icon("live")} Go live`, "live-start", {}, "primary xl wide")}
      ${live.status === "failed" && prefs.live ? btn("Try the same code again", "live-retry", {}, "ghost wide") : ""}`;
    return sheetFrame(`${icon("live")} Live table`, body);
  }
  const viewers = live.peers;
  const seatName = id => (s && id ? s.players.find(p => p.id === id)?.name : "");
  const body = `
    <div class="live-hero ${esc(live.status)}"><span class="live-dot" aria-hidden="true"></span><b>${LIVE_STATUS[live.status] || esc(live.status)}</b><span class="room-code" aria-label="Room code">${esc(live.code)}</span></div>
    <div class="row"><input readonly value="${esc(live.link)}" class="grow live-link" aria-label="Link for viewers">${btn(icon("copy"), "live-copy", {}, "icon", ' aria-label="Copy link"')}${btn(`${icon("share")} Share`, "live-share", {}, "primary")}</div>
    <p class="muted small">Send the link to remote players. No account or app needed: it opens in a browser and follows your screen.</p>
    <h3 class="sec">${icon("users")} Watching (${viewers.length})</h3>
    ${viewers.length ? viewers.map(p => {
      const seat = live.grants?.[p.id];
      const state = seat ? ` <span class="chip st-settled">${icon("check", "xs")} plays ${esc(seatName(seat))}</span>` : seatName(p.seat) ? ` <span class="muted">· asks to play ${esc(seatName(p.seat))}</span>` : ' <span class="muted">· watching</span>';
      return `<div class="kv"><span>${esc(p.name)}${state}</span>${btn("Remove", "live-kick", { id: p.id }, "sm ghost")}</div>`;
    }).join("") : '<p class="muted">Nobody yet.</p>'}
    <h3 class="sec">Players' own devices</h3>
    ${field("A device asks to play a seat", `<select data-change="pref-liveSeats"><option value="ask"${sel(prefs.liveSeats !== "open", true)}>Ask me first</option><option value="open"${sel(prefs.liveSeats === "open", true)}>Let it into any free seat</option></select>`, "Players who added their name before the game started get their seat straight away. Removing a device takes its seat back.")}
    ${field("Their moves", `<select data-change="pref-liveMoves"><option value="apply"${sel(prefs.liveMoves !== "ask", true)}>Apply at once (you can undo)</option><option value="ask"${sel(prefs.liveMoves === "ask", true)}>Ask me first</option></select>`, "Either way, this device checks every move: only on that player's own turn, and only with their own money, deeds and shares.")}
    <label class="switch"><input type="checkbox" data-change="pref-liveRoll"${chk(prefs.liveRoll !== false)}><span></span>May roll the app's dice for their own turn</label>
    <label class="switch"><input type="checkbox" data-change="pref-liveTalk"${chk(prefs.liveTalk !== false)}><span></span>See captions of what the table says (while listening)</label>
    <p class="muted small">Clerk requests from players' devices come to this device's clerk; anything it proposes still needs your Apply.</p>
    ${btn("End the live table", "live-end", {}, "ghost danger wide")}`;
  return sheetFrame(`${icon("live")} Live table`, body);
}

/* ------------------------------------------------------------------ dispatcher ------------------------------------------------------------------ */

export function renderSheet(s, ui, ctx) {
  const sh = ui.sheet;
  ctxUi = ui;
  if (!sh) return "";
  switch (sh.type) {
    case "settings": return settingsSheet(s, ui, ctx);
    case "clerk": return clerkSheet(s, ui, ctx);
    case "live": return liveSheet(s, ui, ctx);
    case "confirm": return confirmSheet(s, sh);
  }
  if (!s) return "";
  switch (sh.type) {
    case "player": return playerSheet(s, sh);
    case "property": return propertySheet(s, sh);
    case "transfer": return transferSheet(s, sh);
    case "move": return moveSheet(s, sh);
    case "auction": return auctionSheet(s, sh);
    case "sell": return sellSheet(s, sh);
    case "bid": return bidSheet(s, sh);
    case "divest": return divestSheet(s, sh);
    case "join": return joinSheet(s, sh);
    case "loan": return loanSheet(s, sh);
    case "bankrupt": return bankruptSheet(s, sh);
    case "stock": return stockSheet(s, sh);
    case "filing": return filingSheet(s, sh);
    default: return "";
  }
}
