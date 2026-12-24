/**
 * The table monitor. Everything said at the table (the host's microphone, or remote players'
 * devices) passes through hear():
 *   "clerk, …"          goes to the clerk on the general model (and "clerk, apply / cancel / undo"
 *                       act on the latest proposal);
 *   clear commands      ("Sam pays Alex 200") are parsed on the device, for free;
 *   likely game events  are batched to a cheap model that proposes actions;
 *   everything else     is just transcript.
 * Proposals are never applied by themselves: the table taps Apply (or says "clerk, apply").
 */
import * as C from "./clerk.js";
import { DEED } from "./board.js";
import * as L from "./language.js";

// "Clerk, …" in English or Hindi ("arre clerk", "क्लर्क", "clerk ji": the honorific belongs to the wake word).
const WAKE = /^\s*(?:(?:hey|ok|okay|hi|so|arre|arey|suno|हे|अरे|ओके|सुनो)[\s,]+)?(?:clerk's|clerks|clerk|clark|klerk|klark|क्लर्क|क्लार्क)(?:[\s,]*(ji|jee|sahab|saab|sahib|जी|साहब))?(?![\p{L}\p{M}\p{N}])[\s,.:;!?।-]*(.*)$/iu;
const APPLY = /^(?:please\s+)?(?:apply(?: (?:it|that))?|confirm|do it|yes|yep|yeah|go ahead|approved?|make it so)\b/i;
const DISMISS = /^(?:cancel|dismiss|no|nope|never ?mind|ignore (?:that|it)|scratch that)\b/i;
const UNDO = /^(?:undo(?: that)?|take (?:that|it) back|reverse that)\b/i;
const GAME_WORDS = /\b(?:pay|pays|paid|paying|owe|owes|owed|rent|buy|buys|bought|buying|sell|sells|sold|trade|traded|swap|mortgage|mortgaged|unmortgage|house|houses|hotel|hotels|build|built|jail|bail|roll|rolled|rolls|doubles|chance|chest|tax|auction|bid|loan|borrow|borrowed|jackpot|parking|collect|collects|collected|bankrupt|passed go|go to jail|dollars?|bucks|hundred|thousand|shares?|stocks?)\b/i;
const PLACES = /\b(?:mediterranean|baltic|reading|oriental|vermont|connecticut|charles|electric|virginia|pennsylvania|james|tennessee|new york|kentucky|indiana|illinois|b ?(?:&|and) ?o|atlantic|ventnor|water works|marvin|pacific|north carolina|short line|park place|boardwalk|railroad|utility)\b/i;
/** What the monitor may propose. Deals, contracts and new players need the clerk. */
export const MONITOR_ACTIONS = new Set(["transfer", "buy", "pay_rent", "move_to", "go_to_jail", "collect_pot", "mortgage", "unmortgage", "build", "sell_building", "pass_go", "roll", "end_turn", "take_loan", "repay_loan", "buy_shares", "note"]);
const MIN_CONFIDENCE = 0.6;
/**
 * A yes, no or undo, in English or in Hindi (in either script). In Hindi only a short answer counts
 * ("haan, kar do", not a sentence), and never one that starts with a player's name (Han, Mat, Na).
 */
const said = (english, hindi, text, names = []) => {
  if (english.test(text)) return true;
  const words = L.toLatin(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim().split(" ");
  return words.length <= 4 && !names.includes(words[0]) && hindi.test(words.join(" "));
};
const REPEAT_MS = 90_000;

export const MONITOR_SYSTEM = `You listen to table talk during a house-rules Monopoly game ("Boardroom Chaos") in which an app is the bank. Find game events that people state as done or agreed ("Sam pays Alex 200", "I'll buy it", "you're on my railroad, that's 50") and turn each into app actions. Skip jokes, questions, hypotheticals, haggling that is not agreed, and anything the recent ledger already shows.
Talk may be English, Hindi or both in one sentence (Hinglish), in Latin letters or Devanagari, with names spelled as they sound (सैम is Sam): understand it all alike. Hindi amounts: do sau 200, dhai sau 250, dedh sau 150, saade teen sau 350, hazaar 1000. "Sam ne Alex ko 200 diye" is Sam paying Alex 200; "Priya ne Boardwalk khareeda" is Priya buying it. Write summaries in English.
Use only ids from the context (players P1…, property ids, square indexes 0-39). Resolve "I", "you" and "it" from the speaker and the current turn (usually the square just landed on). If an amount or a person is unclear, skip the event.
Each action is one flat JSON object whose "type" names it, e.g. {"type":"transfer","from":"P3","to":"P4","amount":150,"memo":"Debt"}. Types and fields: transfer {from,to,amount,memo} (from/to may be "BANK" or "POT") · buy {player,property,price?} · pay_rent {player,property} · move_to {player,square} · go_to_jail {player} · collect_pot {player} · mortgage {property} · unmortgage {property} · build {property} · sell_building {property} · pass_go {player} · roll {d1,d2} · end_turn {} · take_loan {player,amount} · repay_loan {player} · buy_shares {player,company,amount} (spend up to amount dollars on another company's new shares at the market price; company is its player id) · note {text}
Return JSON: {"events":[{"summary":"one short sentence that uses names, not he or she","actions":[...],"confidence":0.0,"quote":"the words you relied on"}]}, with an empty list when nothing happened.`;

/** A compact picture of the game for the monitor (much smaller than the clerk's). */
export function monitorContext(s) {
  const t = s.turn;
  return {
    round: s.round,
    turn: { player: t.playerId, dice: t.dice, landing: t.landing ? { square: t.landing.square, kind: t.landing.kind, property: t.landing.propertyId, settled: t.landing.done } : null },
    players: s.players.filter(p => !p.out).map(p => ({ id: p.id, name: p.name, ticker: p.ticker, cash: p.cash, square: p.position, inJail: p.inJail || undefined })),
    owned: Object.fromEntries(Object.entries(s.props).filter(([, p]) => p.owners.length).map(([id, p]) => [id, p.owners.map(o => o.id).join("+")])),
    properties: Object.keys(DEED).join(" "),
    recentLedger: s.ledger.slice(-8).map(e => e.text)
  };
}

/** Is a line worth a model call? Game words or a place (in English or Hindi), or a player and a number. */
export function worthAsking(text, state) {
  const names = state.players.filter(p => !p.out).map(p => p.name);
  const latin = L.hindiNumbers(L.latinize(text, names).toLowerCase().replace(/\s+/g, " ").trim());
  if (GAME_WORDS.test(latin) || PLACES.test(latin) || L.HINDI_GAME_WORDS.test(latin)) return true;
  return /\d/.test(latin) && names.some(name => latin.includes(name.toLowerCase()));
}

/**
 * deps: getState() → game · chatJson(opts) · aiReady() · model() → monitor model id ·
 * canSpend() → false once the listening budget is used · onProposal(p) · onClerk(text, line) ·
 * onCommand(kind, line) with kind apply | dismiss | undo | armed | budget · onError(error)
 */
export function createMonitor(deps) {
  const { getState, chatJson, aiReady, model, canSpend = () => true, onProposal, onClerk, onCommand, onError = () => {}, now = () => Date.now(), quietMs = 2500, minGapMs = 4000 } = deps;
  const transcript = [];
  const seen = new Map();
  let queue = [], timer = null, busy = false, lastCall = -Infinity, armedUntil = 0, answerUntil = 0;

  const fresh = actions => {
    const key = JSON.stringify(actions), at = now();
    for (const [k, t] of seen) if (at - t > REPEAT_MS) seen.delete(k);
    if (seen.has(key)) return false;
    seen.set(key, at);
    return true;
  };

  const schedule = () => {
    clearTimeout(timer);
    const wait = Math.max(queue.length >= 5 ? 0 : quietMs, lastCall + minGapMs - now());
    timer = setTimeout(flush, wait);
  };

  async function flush() {
    clearTimeout(timer); timer = null;
    if (busy || !queue.length) return;
    if (!canSpend()) { queue = []; onCommand("budget", null); return; }
    const state = getState();
    if (!state || state.ended) { queue = []; return; }
    busy = true;
    const batch = new Set(queue);
    queue = [];
    lastCall = now();
    try {
      const talk = transcript.slice(-12).map(l => ({ speaker: l.speaker || "?", text: l.text, ...(batch.has(l) ? { new: true } : {}) }));
      const { data, model: used } = await chatJson({ system: MONITOR_SYSTEM, user: JSON.stringify({ game: monitorContext(state), talk }), maxTokens: 700, timeoutMs: 30_000, model: model(), temperature: 0, purpose: "monitor" });
      for (const event of (Array.isArray(data?.events) ? data.events : []).slice(0, 4)) {
        const confidence = Math.max(0, Math.min(1, Number(event?.confidence) || 0));
        const actions = (Array.isArray(event?.actions) ? event.actions.flat() : []).slice(0, 6).map(C.normalizeAction).filter(a => a && MONITOR_ACTIONS.has(a.type));
        if (confidence < MIN_CONFIDENCE || !actions.length || !fresh(actions)) continue;
        onProposal({ actions, text: String(event.quote || "").trim().slice(0, 200), summary: String(event.summary || "").trim().slice(0, 200), speaker: null, source: used, confidence });
      }
    } catch (error) {
      onError(error);
    } finally {
      busy = false;
      if (queue.length) schedule();
    }
  }

  /** One line of talk: { text, speaker?, source?: "table" | "remote", from? }. Returns how it was handled. */
  function hear(input) {
    const text = String(input?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (text.length < 2) return "ignored";
    const line = { text, speaker: input.speaker || null, source: input.source || "table", from: input.from || null, at: now() };
    transcript.push(line);
    if (transcript.length > 40) transcript.shift();

    const wake = WAKE.exec(text);
    // Players' first names, in lower case: "Han pays Sam 20" is not "haan" (yes).
    const names = (getState()?.players || []).filter(p => !p.out).map(p => p.name.toLowerCase().split(" ")[0]);
    // What follows the wake word. "Clerk ji" is polite, unless a player is called Ji: then it is "clerk, Ji …".
    const after = wake ? (wake[1] && names.includes(wake[1].toLowerCase()) ? `${wake[1]} ${wake[2]}` : wake[2]) : "";
    // Right after the clerk asked "shall I apply it?", a plain yes or no answers it.
    if (!wake && now() < answerUntil) {
      if (said(APPLY, L.HINDI_YES, text, names)) { answerUntil = 0; onCommand("apply", line); return "apply"; }
      if (said(DISMISS, L.HINDI_NO, text, names)) { answerUntil = 0; onCommand("dismiss", line); return "dismiss"; }
    }
    if (wake || now() < armedUntil) {
      const rest = (wake ? after : text).trim();
      armedUntil = 0;
      if (wake && !rest) { armedUntil = now() + 8000; onCommand("armed", line); return "armed"; }
      if (said(APPLY, L.HINDI_YES, rest, names)) { onCommand("apply", line); return "apply"; }
      if (said(DISMISS, L.HINDI_NO, rest, names)) { onCommand("dismiss", line); return "dismiss"; }
      if (said(UNDO, L.HINDI_UNDO, rest, names)) { onCommand("undo", line); return "undo"; }
      onClerk(rest, line);
      return "clerk";
    }

    const state = getState();
    if (!state || state.ended) return "ignored";
    const local = C.parseLocal(text, state);
    if (local) {
      if (fresh(local)) onProposal({ actions: local, text, summary: "", speaker: line.speaker, source: "understood offline", confidence: 1 });
      return "local";
    }
    if (!aiReady() || !worthAsking(text, state)) return "ignored";
    queue.push(line);
    schedule();
    return "queued";
  }

  return {
    hear,
    flush,
    /** The clerk mic button while listening: the next thing said goes to the clerk. */
    arm(ms = 8000) { armedUntil = now() + ms; },
    get armed() { return now() < armedUntil; },
    /** After the clerk proposes something by voice: a bare "yes" / "no" in the next few seconds applies or dismisses it. */
    expectAnswer(ms = 15_000) { answerUntil = now() + ms; },
    transcript: () => transcript.slice(),
    stop() { clearTimeout(timer); timer = null; queue = []; armedUntil = 0; answerUntil = 0; }
  };
}
