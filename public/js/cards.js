/**
 * The in-app Chance and Community Chest decks (R-28): sixteen cards each with the usual effects,
 * written for a boardroom. A table with its own physical cards records what they say instead.
 * Effects use the same shapes the physical-card helper sends to applyCard.
 */
import { SQUARES } from "./board.js";

const at = id => SQUARES.findIndex(sq => sq.id === id);

const chance = [
  ["go", "The board wants you back at headquarters: advance to GO and collect your salary.", { type: "move_to", square: at("go") }],
  ["illinois", "Your keynote went viral: advance to Illinois Avenue.", { type: "move_to", square: at("illinois") }],
  ["st-charles", "Site visit: advance to St. Charles Place.", { type: "move_to", square: at("st-charles") }],
  ["boardwalk", "Investor dinner on the waterfront: advance to Boardwalk.", { type: "move_to", square: at("boardwalk") }],
  ["reading", "Inspect the rail freight contract: take a trip to Reading Railroad.", { type: "move_to", square: at("reading-railroad") }],
  ["railroad-1", "Logistics review: advance to the nearest railroad.", { type: "move_nearest", kind: "railroad" }],
  ["railroad-2", "The courier is late again: advance to the nearest railroad.", { type: "move_nearest", kind: "railroad" }],
  ["utility", "Energy audit: advance to the nearest utility.", { type: "move_nearest", kind: "utility" }],
  ["bonus", "The board approves your bonus: collect $50.", { type: "collect", amount: 50 }],
  ["crypto", "Your crypto side fund pays out before anyone notices: collect $150.", { type: "collect", amount: 150 }],
  ["jail-card", "Your lawyer is very, very good: Get Out of Jail Free. Keep this card until you use it.", { type: "jail_card" }],
  ["back-three", "You forgot your lanyard: go back three spaces.", { type: "back_three" }],
  ["jail", "Insider trading allegations: go directly to Jail. Do not pass GO.", { type: "go_to_jail" }],
  ["repairs", "Office repairs everywhere: pay $25 for each house and $100 for each hotel.", { type: "repairs", perHouse: 25, perHotel: 100 }],
  ["speeding", "Speeding to a pitch meeting: pay a $15 fine.", { type: "pay", amount: 15 }],
  ["chair", "You are elected chair of the board: pay each player $50.", { type: "pay_each", amount: 50 }]
];

const chest = [
  ["go", "Quarterly targets met: advance to GO and collect your salary.", { type: "move_to", square: at("go") }],
  ["bank-slip", "The bank counted your deposit twice and is too embarrassed to fix it: collect $200.", { type: "collect", amount: 200 }],
  ["consultant", "The consultant's invoice arrives: pay $50.", { type: "pay", amount: 50 }],
  ["chairs", "You sold the old office chairs: collect $50.", { type: "collect", amount: 50 }],
  ["jail-card", "HR lost the paperwork: Get Out of Jail Free. Keep this card until you use it.", { type: "jail_card" }],
  ["jail", "The auditors found the shredder: go directly to Jail. Do not pass GO.", { type: "go_to_jail" }],
  ["dividend", "A forgotten investment pays a dividend: collect $100.", { type: "collect", amount: 100 }],
  ["refund", "Tax refund: collect $20.", { type: "collect", amount: 20 }],
  ["birthday", "It's your work anniversary and everyone chips in: collect $10 from each player.", { type: "collect_each", amount: 10 }],
  ["insurance", "Your key-person insurance pays out: collect $100.", { type: "collect", amount: 100 }],
  ["offsite", "The team offsite went badly wrong: pay $100.", { type: "pay", amount: 100 }],
  ["coaching", "Executive coaching fees: pay $50.", { type: "pay", amount: 50 }],
  ["advice", "A rival pays you for advice: collect $25.", { type: "collect", amount: 25 }],
  ["renovations", "Office renovations: pay $40 for each house and $115 for each hotel.", { type: "repairs", perHouse: 40, perHotel: 115 }],
  ["award", "You came second in the Most Synergistic Leader awards: collect $10.", { type: "collect", amount: 10 }],
  ["acquired", "A startup you backed years ago gets acquired: collect $100.", { type: "collect", amount: 100 }]
];

const build = (deck, cards) => Object.freeze(cards.map(([id, text, effect]) => Object.freeze({ id: `${deck}-${id}`, deck, text, effect: Object.freeze(effect) })));

export const CARD_DECKS = Object.freeze({ chance: build("chance", chance), chest: build("chest", chest) });
export const CARD_BY_ID = Object.freeze(Object.fromEntries([...CARD_DECKS.chance, ...CARD_DECKS.chest].map(card => [card.id, card])));
export const DECK_NAMES = Object.freeze({ chance: "Chance", chest: "Community Chest" });

/** A fresh shuffled order of a deck's card ids (Fisher–Yates on the given random source). */
export function shuffleDeck(deck, rng = Math.random) {
  const ids = CARD_DECKS[deck].map(card => card.id);
  for (let i = ids.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}
