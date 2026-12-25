/**
 * What the app's AI players say at the table (R-31): a short line for the moments worth a word, in the
 * table's language (English, Hinglish, Hindi). The line is picked steadily from the moment, so it doesn't
 * flicker between renders; free, and always there. With an AI key the host may ask a model for a fresh
 * line instead (app.js), and falls back to these.
 */
import * as E from "./engine.js";
import { noise } from "./bot.js";

const LINES = Object.freeze({
  buy: {
    en: ["Mine now.", "A fine addition to the portfolio.", "I'll take it.", "Sold, to the machine.", "Every empire starts somewhere."],
    mixed: ["Ab yeh mera hai.", "Portfolio mein ek aur.", "Le liya, done.", "Yeh toh lena hi tha."],
    hi: ["अब यह मेरा है।", "पोर्टफोलियो में एक और।", "ले लिया।", "यह तो लेना ही था।"]
  },
  set: {
    en: ["That completes the set. Rents are going up.", "A full set. You may want to walk around it.", "Monopoly. The real kind."],
    mixed: ["Set poora! Ab rent badhega.", "Pura colour set mera, dhyan se chalna.", "Monopoly ho gayi, boss."],
    hi: ["सेट पूरा! अब किराया बढ़ेगा।", "पूरा रंग मेरा, ध्यान से चलना।", "अब असली मोनोपॉली।"]
  },
  auction_won: {
    en: ["Sold, to me.", "Worth every dollar.", "The gavel has spoken."],
    mixed: ["Bidding jeet li!", "Paisa vasool deal.", "Hathoda bol chuka, mera hai."],
    hi: ["बोली मेरी!", "पैसा वसूल।", "हथौड़ा बोल चुका, यह मेरा है।"]
  },
  rent_big: {
    en: ["Ouch.", "That one stung.", "Noted. Revenge is served with hotels."],
    mixed: ["Arre, itna rent?", "Ouch, yeh dard hua.", "Theek hai, badla hotel se lunga."],
    hi: ["अरे, इतना किराया?", "यह दर्द हुआ।", "ठीक है, बदला होटल से लूँगा।"]
  },
  jail: {
    en: ["I'll be back.", "Jail. Fine. It's quieter in here.", "My lawyers will hear about this."],
    mixed: ["Jail? Koi baat nahi, wapas aaunga.", "Thoda aaram, phir milte hain.", "Mere lawyer se baat karo."],
    hi: ["जेल? कोई बात नहीं, वापस आऊँगा।", "थोड़ा आराम, फिर मिलते हैं।"]
  },
  hotel: {
    en: ["The hotel is open. Mind the bill.", "Check-in is free. Check-out is not.", "A hotel. You're welcome to visit."],
    mixed: ["Hotel khul gaya, bill ready rakhna.", "Check-in free hai, check-out nahi.", "Hotel taiyaar, aao kabhi."],
    hi: ["होटल खुल गया, बिल तैयार रखना।", "आना मुफ़्त है, जाना नहीं।"]
  },
  declined: {
    en: ["No deal.", "Not at that price.", "Tempting. But no."],
    mixed: ["Nahi yaar, deal nahi.", "Is price pe? Nahi.", "Achha offer hai, par nahi."],
    hi: ["नहीं, यह सौदा नहीं।", "इस दाम पर नहीं।", "अच्छा है, पर नहीं।"]
  },
  offer: {
    en: ["{to}, I have an offer you'll like.", "{to}, let's talk business.", "An offer for you, {to}. Read it slowly."],
    mixed: ["{to}, ek offer hai, dekh lo.", "{to}, business ki baat karein?", "{to}, offer bheja hai, soch lo."],
    hi: ["{to}, एक सौदा है, देख लो।", "{to}, काम की बात करें?"]
  },
  signed: {
    en: ["Deal.", "A pleasure doing business.", "Signed."],
    mixed: ["Deal pakki.", "Done, haath milao.", "Sign kar diya."],
    hi: ["सौदा पक्का।", "हाथ मिलाओ, हो गया।"]
  },
  bankrupt: {
    en: ["Well played. I'm out.", "The machine bows out.", "Bankrupt. Remember me fondly."],
    mixed: ["Main bahar, achha khele sab.", "Game over mere liye, well played.", "Chalo, main chala. GG."],
    hi: ["मैं बाहर, सब अच्छा खेले।", "मेरा खेल ख़त्म, बढ़िया खेले।"]
  },
  pot: {
    en: ["Jackpot!", "Free money is the best money.", "Parking pays."],
    mixed: ["Jackpot mera!", "Free ka paisa, best paisa.", "Parking ne paisa diya."],
    hi: ["जैकपॉट मेरा!", "मुफ़्त का पैसा सबसे अच्छा।"]
  }
});

export const MOMENTS = Object.freeze(Object.keys(LINES));

/** How often each moment gets a word: a bot that talks after every purchase gets tiresome. */
const CHANCE = Object.freeze({ buy: 0.3, set: 1, auction_won: 0.8, rent_big: 0.6, jail: 0.6, hotel: 1, declined: 1, offer: 1, signed: 0.7, bankrupt: 1, pot: 0.8 });
/** Moments that always get their line, however recently the bot spoke: someone has to answer them. */
export const MUST_SAY = new Set(["declined", "offer", "bankrupt"]);

/** The line for a moment, in the table's language ("en", "mixed", "hi"). */
export function quip(moment, { language = "en", seed = "", to = "" } = {}) {
  const set = LINES[moment];
  if (!set) return null;
  const list = set[language] || set.en;
  return list[Math.floor(noise(seed, moment) * list.length)].replace("{to}", to || "friend");
}

/** Whether this moment gets a line at all (steady for the same seed). */
export const speaks = (moment, seed = "") => noise(seed, moment, "chance") < (CHANCE[moment] ?? 0);

/**
 * The moment a bot's move made, if any: compares the game before and after. Auctions a bot wins are
 * closed by the host, which asks for "auction_won" itself.
 */
export function momentOf(before, after, botId, move) {
  const was = before?.players.find(p => p.id === botId), me = after?.players.find(p => p.id === botId);
  if (!was || !me) return null;
  switch (move?.type) {
    case "bankrupt": return "bankrupt";
    case "offer_trade": return "offer";
    case "sign": return "signed";
    case "withdraw": return move.say === "declined" ? "declined" : null;
    case "collect_pot": return "pot";
    case "build": return after.props[move.property]?.buildings === 5 ? "hotel" : null;
    case "buy_landing": {
      const id = before.turn?.landing?.propertyId;
      return id && E.ownsWholeGroup(after, id) && E.soleOwner(E.prop(after, id), botId) ? "set" : "buy";
    }
    case "pay_rent": return was.cash - me.cash >= 300 ? "rent_big" : null;
    default: return me.inJail && !was.inJail ? "jail" : null;
  }
}
