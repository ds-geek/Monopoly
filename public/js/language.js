/**
 * Languages at the table: English, Hindi, or both in one sentence (Hinglish).
 * The table's choice picks the device recognizer, how the cloud writes speech down and the
 * language the clerk answers in. Understanding never depends on it: the clerk, the monitor and
 * the offline parser follow all three, in Latin letters or in Devanagari.
 * No DOM here: the engine, the parser and the tests use it too.
 */

export const LANGUAGES = Object.freeze([
  { id: "en", label: "English" },
  { id: "mixed", label: "Hindi + English (Hinglish)" },
  { id: "hi", label: "हिन्दी Hindi" }
]);
export const languageId = value => (LANGUAGES.some(l => l.id === value) ? value : "en");
/** A device set to Hindi probably belongs to someone who mixes it with English. */
export const defaultLanguage = (locale = globalThis.navigator?.language || "") => (/^hi\b/i.test(locale) ? "mixed" : "en");
export const speaksHindi = language => language === "hi" || language === "mixed";

const DEVANAGARI = /[\u0900-\u097f]/;
export const hasDevanagari = text => DEVANAGARI.test(String(text ?? ""));

/** English as this table speaks it: Indian English at a Hindi table (it says Hindi words and names better), else the device's own. */
function englishLocale(language, locale) {
  if (speaksHindi(language)) return "en-IN";
  if (/^en-/i.test(locale)) return locale;
  return /-IN$/i.test(locale) ? "en-IN" : "en-US";
}
/**
 * The locale a device recognizer listens in. Hindi (India) is the one that follows Hinglish: it
 * writes Hindi in Devanagari and English words in either script, and the app reads both.
 */
export function recognizerLocale(language, locale = globalThis.navigator?.language || "") {
  return speaksHindi(language) ? "hi-IN" : englishLocale(language, locale);
}
/** The voice to read a line in: a Hindi voice for Devanagari, otherwise English (Indian English at a Hindi table). */
export function voiceLocale(text, language, locale = globalThis.navigator?.language || "") {
  return hasDevanagari(text) ? "hi-IN" : englishLocale(language, locale);
}

/** What the cloud transcriber is told about the table's language ("" for English, which it assumes). */
export function transcriptionNote(language) {
  if (language === "hi") return "The talk is mostly Hindi, with English game words. Write Hindi in Devanagari and English words (names, properties, game terms) in English letters. Do not translate anything. Write amounts and dice as digits (\"do sau\" is 200).";
  if (language === "mixed") return "People speak Hindi, English, or both in one sentence (Hinglish). Write all of it in English letters: English words as English, Hindi words the way people type them in chats (\"Sam ne Alex ko 200 diye\"), never Devanagari. Do not translate anything. Write amounts and dice as digits (\"do sau\" is 200, \"dhai sau\" 250).";
  return "";
}

/* ------------------------------------------------------------------ telling Hindi from English ------------------------------------------------------------------ */

// Words that only Hindi sentences use. Words that are also English or a common name ("to", "main", "do", "the", "mile", "Lena") are left out.
const HINDI_MARKERS = new Set(("ne ko ka ki ke se hai hain tha thi hoga hogi kya kitna kitne kitni kaise kyun kyon kaun kahan kab mein mujhe tujhe usko isko unko humko tumko "
  + "mera meri mere tera teri tere uska uski iska iski unka hamara tumhara tumhari apna apni aap aapka aapki hum humne maine tumne usne unhone yeh ye woh wo voh "
  + "yaar bhai arre nahi nahin haan acha accha achha theek thik chalo bilkul matlab lekin magar agar toh phir fir bhi aur par pe tak sab kuch bahut bohot zyada "
  + "abhi aaj jaldi karo kar karna karni karun karunga kiya kiye diye diya dena dega degi denge liya liye chahiye sakta sakti sakte raha rahi rahe "
  + "wala wali wale gaya gayi gaye jayega jayegi jaayega aaya aaye aayi mila milega baari bari ek ghar bana banao paise rupaye kharida khareeda becha "
  + "sau hazaar pachaas pachas das pandrah pachchees doob").split(" "));
/** Does this line read as Hindi or Hinglish (Devanagari, or two Hindi-only words)? */
export function looksHindi(text) {
  if (hasDevanagari(text)) return true;
  const words = new Set(String(text ?? "").toLowerCase().match(/[a-z]+/g) || []);
  let hits = 0;
  for (const w of words) if (HINDI_MARKERS.has(w) && ++hits >= 2) return true;
  return false;
}

/** How the clerk should write "reply" and "question". spoken: the answer will be read aloud. */
export function replyInstruction(language, text, { spoken = false } = {}) {
  const english = "Write \"reply\" and \"question\" in English.";
  if (language === "hi") return "Write \"reply\" and \"question\" in Hindi, in Devanagari, keeping names, property names and game terms in English letters and amounts as $ figures.";
  if (language !== "mixed" || !looksHindi(text)) return english;
  if (spoken || hasDevanagari(text)) return "The player used Hindi: write \"reply\" and \"question\" in the same mix of Hindi and English, the Hindi words in Devanagari, never romanized (it is read aloud), and English words (names, properties, game terms) in English letters, amounts as $ figures.";
  return "The player typed Hinglish: write \"reply\" and \"question\" the same way, Hindi words in English letters as typed in chats (\"Boardwalk ka rent $50 hai\"), amounts as $ figures.";
}

/** The few things the app says by itself, in the table's language. */
// What the app says itself. The Hindi assumes no one's gender, the app's included.
const PHRASES = {
  done: ["Done.", "हो गया।"],
  failed: ["That didn't work.", "ये नहीं हुआ।"],
  applyAsk: ["Shall I apply it?", "Apply कर दूँ?"],
  tapApply: ["Tap Apply to confirm.", "Confirm करने के लिए Apply दबाइए।"],
  yes: ["Yes?", "जी?"],
  okay: ["Okay.", "ठीक है।"],
  undone: ["Undone.", "Undo हो गया।"],
  nothingToApply: ["There's nothing to apply.", "Apply करने को कुछ नहीं है।"],
  nothingToUndo: ["There's nothing to undo.", "Undo करने को कुछ नहीं है।"],
  gotIt: ["Got it:", "ठीक है:"],
  plan: ["Here's the plan:", "ये रहा plan:"]
};
export const phrase = (language, key) => PHRASES[key]?.[speaksHindi(language) ? 1 : 0] ?? "";

/* ------------------------------------------------------------------ Devanagari to Latin letters ------------------------------------------------------------------ */

const CONSONANTS = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v",
  "श": "sh", "ष": "sh", "स": "s", "ह": "h",
  "\u0958": "k", "\u0959": "kh", "\u095a": "g", "\u095b": "z", "\u095c": "d", "\u095d": "dh", "\u095e": "f", "\u095f": "y", "\u0929": "n", "\u0931": "r", "\u0934": "l"
};
// A consonant followed by the nukta sign: क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़ written as two characters.
const WITH_NUKTA = { "क": "k", "ख": "kh", "ग": "g", "ज": "z", "ड": "d", "ढ": "dh", "फ": "f", "य": "y" };
const VOWELS = { "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u", "ऋ": "ri", "ॠ": "ri", "ऌ": "li", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऍ": "e", "ऎ": "e", "ऑ": "o", "ऒ": "o" };
const SIGNS = {
  "\u093e": "a", "\u093f": "i", "\u0940": "i", "\u0941": "u", "\u0942": "u", "\u0943": "ri", "\u0944": "ri", "\u0945": "e", "\u0946": "e",
  "\u0947": "e", "\u0948": "ai", "\u0949": "o", "\u094a": "o", "\u094b": "o", "\u094c": "au", "\u0962": "li", "\u0963": "li"
};
const VIRAMA = "\u094d", NUKTA = "\u093c", ANUSVARA = "\u0902", CHANDRABINDU = "\u0901", VISARGA = "\u0903";

/**
 * One Devanagari word in Latin letters, the way it is usually typed in chats: short vowels
 * (खरीदा → kharida), the silent "a" dropped at the end of a word and between syllables
 * (समझना → samajhna, अगला → agla).
 */
function wordToLatin(word) {
  const units = [];
  const last = () => units[units.length - 1];
  for (let i = 0; i < word.length; i += 1) {
    const ch = word[i];
    if (CONSONANTS[ch]) {
      let latin = CONSONANTS[ch];
      if (word[i + 1] === NUKTA) { latin = WITH_NUKTA[ch] ?? latin; i += 1; }
      units.push({ c: latin, v: "a", inherent: true, coda: "" });
    } else if (SIGNS[ch] !== undefined) {
      const u = last();
      if (u?.c !== undefined && u.inherent) { u.v = SIGNS[ch]; u.inherent = false; } else units.push({ v: SIGNS[ch], coda: "" });
    } else if (ch === VIRAMA) {
      const u = last();
      if (u?.c !== undefined) { u.v = ""; u.inherent = false; }
    } else if (ch === ANUSVARA || ch === CHANDRABINDU) {
      if (last()) last().coda += "n"; else units.push({ v: "", coda: "n" });
    } else if (ch === VISARGA) {
      if (last()) last().coda += "h";
    } else if (VOWELS[ch] !== undefined) {
      units.push({ v: VOWELS[ch], coda: "" });
    }
  }
  const consonant = u => u?.c !== undefined;
  const endsInVowel = u => Boolean(u) && u.v !== "" && !u.coda;
  // Right to left, as Hindi drops it: at the end of the word, and in V C_C V where the next consonant keeps its vowel.
  for (let k = units.length - 1; k >= 0; k -= 1) {
    const u = units[k];
    if (!consonant(u) || !u.inherent || u.coda) continue;
    if (k === units.length - 1) { if (units.length > 1) u.v = ""; continue; }
    if (k > 0 && endsInVowel(units[k - 1]) && consonant(units[k + 1]) && units[k + 1].v !== "") u.v = "";
  }
  return units.map((u, k) => {
    const next = units[k + 1];
    // An anusvara before p, b or m sounds like m (कंपनी → kampani).
    const coda = u.coda.replace(/^n/, /^(?:p|b|m)/.test(next?.c || "") ? "m" : "n");
    return `${u.c || ""}${u.v}${coda}`;
  }).join("");
}

const DIGITS = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9" };
/** Any Devanagari in the text rewritten in Latin letters (digits and the danda too); other text is left alone. */
export function toLatin(text) {
  return String(text ?? "")
    .replace(/[०-९]/g, d => DIGITS[d])
    .replace(/\s*[\u0964\u0965]+/g, ".")
    .replace(/[\u0900-\u0963\u0970-\u097f]+/g, wordToLatin);
}

/* ------------------------------------------------------------------ names said in Hindi ------------------------------------------------------------------ */

/**
 * Keys that two spellings of one name share: "Sam" and सैम (saim), "Alex" and एलेक्स (eleks).
 * Vowels go (only whether the name starts with one stays), and so do the letters English and
 * Hindi spell differently: ph/f, w/v, z/j, c/k/s, aspirated consonants, a silent h.
 */
export function phoneticKeys(word) {
  let s = String(word ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");
  if (!s) return [];
  s = s.replace(/chh/g, "C").replace(/ch/g, "C").replace(/sh/g, "S").replace(/ph/g, "f").replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/q/g, "k").replace(/x/g, "ks").replace(/w/g, "v").replace(/z/g, "j")
    .replace(/([kgjtdpb])h/g, "$1").replace(/y$/, "i");
  const variants = new Set([s]);
  if (/g(?=[eiy])/.test(s)) variants.add(s.replace(/g(?=[eiy])/g, "j")); // George, जॉर्ज; Gita, गीता
  const keys = new Set();
  for (const v of variants) {
    const lead = /^[aeiou]/.test(v) ? "_" : "";
    const withH = v.replace(/h$/, "").replace(/[aeiou]/g, "").replace(/(.)\1+/g, "$1");
    for (const key of [withH, withH.replace(/h/g, "").replace(/(.)\1+/g, "$1")]) if (key.length >= 2) keys.add(lead + key);
  }
  return [...keys];
}

// Hindi words that are never a player's name, however they sound.
const NOT_NAMES = new Set(("ne ko ka ki ke se pe par me men mein main mai hai hain he tha thi the aur ya to toh bhi hi na nahi nahin kya ek do jo vo vah voh yah ye is us un in "
  + "apna mera meri mere tera teri uska iska unka sab kuch abhi phir fir sau hazar de di diya diye die lo le liya liye kar karo kiya gaya gayi aya mil mila mile rupye rupae "
  + "paise bhai yar yaar ji han haan ab jab tab kab sath sat ath tin char panch das bis tis chalis pachas sattar assi nabbe "
  // Pronouns, question words and verbs that sound like names (तुम is not Tom, करना is not Karan, कौन is not Khan).
  + "tum tumhe tumhen tumne tumko tumhara tumhari tumhare tujhe tujhko mujhe mujhko ham hum hame hamen hamne hamko hamara hamari hamare "
  + "aap ap apko aapko aapka aapki aapke apne apni maine mainne usne unhone kisne kisko kiska kiski kaun kaunsa kahan kahaan yahan vahan wahan "
  + "kyon kyun kaise kitna kitne kitni agar lekin magar par bas sirf thik thik accha acha achha chalo chal chalie ruko dekho suno sunao bolo "
  + "bola bole boli kaha kahe kahi dena dene deni deta deti dete dega degi denge lena lene leti leta lete lega legi lenge karna karne karni "
  + "karta karti karte karega karegi karenge karen karein kare chahie chahiye hua hue hui raha rahi rahe gae gai gaye gayi gaya wala wale wali "
  + "vala vale vali jita jiti jite jeeta hara hare haar kam jyada zyada thoda bahut bina sath sar sir pahle pehle bad baad vapas wapas jaldi "
  + "abhi kal aj aaj koi kuchh sabko sabse sabka bari chaal pasa ghar kiraya kharida becha liya diya kiya lie die kie").split(" "));

// English game words that Hindi writes in Devanagari, as wordToLatin spells them.
const LOANWORDS = {
  phri: "free", fri: "free", parking: "parking", rent: "rent", baink: "bank", chans: "chance", kard: "card", dais: "dice", tarn: "turn",
  lon: "loan", sheyar: "share", sheyars: "shares", stok: "stock", stoks: "stocks", hotal: "hotel", haus: "house", morgej: "mortgage",
  mortgej: "mortgage", mortagej: "mortgage", jaikpot: "jackpot", dabal: "double", dabals: "doubles", taiks: "tax", okshan: "auction",
  rol: "roll", phain: "fine", kaish: "cash", proparti: "property", go: "go", jel: "jail", plejar: "player", bid: "bid"
};

// Devanagari words that Latin letters cannot keep apart: साठ (sixty) and साथ (with) are both "saath".
const SPELLED = { "साठ": "60" };

/** name → its keys, for the names that only one player's keys can mean. */
function nameIndex(names) {
  const owners = new Map();
  for (const name of names) {
    const latin = hasDevanagari(name) ? toLatin(name) : name;
    for (const key of phoneticKeys(latin)) owners.set(key, owners.has(key) && owners.get(key) !== name ? null : name);
  }
  return owners;
}
/** The player a word in Devanagari names, when exactly one does. */
// Hindi's commonest little words stay words even beside a player of that name: जो (who) is not Jo, दिया (gave) is not Diya.
const ALWAYS_WORDS = new Set("ne ko ka ki ke se pe par me men mein main hai hain ho tha thi the aur ya to toh bhi hi na nahi nahin kya ek do jo vo vah voh ye yah is us un in diya diye di de lo le liya liye kar karo kiya".split(" "));

function nameFor(word, latin, index, names) {
  if (names.includes(word)) return word;
  if (ALWAYS_WORDS.has(latin)) return null;
  // A name the way the table typed it (बीना for Bina) is that player, however common the word.
  const exact = names.find(name => !hasDevanagari(name) && !/\s/.test(name) && fold(name.toLowerCase()) === fold(latin));
  if (exact) return exact;
  if (NOT_NAMES.has(latin) || LOANWORDS[latin]) return null;
  const found = new Set(phoneticKeys(latin).map(key => index.get(key)).filter(n => n !== undefined));
  return found.size === 1 && !found.has(null) ? [...found][0] : null;
}

/**
 * The text in Latin letters for matching: Devanagari words transliterated, English game words that
 * were written in Devanagari back in English, and a name said in Hindi (सैम) replaced by the
 * player's name as it is spelled at the table (Sam). Latin text is left as it is.
 */
export function latinize(text, names = []) {
  const source = String(text ?? "");
  if (!hasDevanagari(source)) return source;
  const index = nameIndex(names);
  const twoWord = names.filter(n => /\s/.test(n));
  let out = source.replace(/[०-९]/g, d => DIGITS[d]).replace(/\s*[\u0964\u0965]+/g, ".");
  // Two-word names first ("मिस्टर स्मिथ"), trying every pair of neighbouring words ("सैम मिस्टर स्मिथ को").
  if (twoWord.length) {
    const nameKeys = twoWord.map(name => [name, new Set(phoneticKeys(name.replace(/\s+/g, "")))]);
    const pairName = (a, b) => {
      const keys = phoneticKeys(wordToLatin(a) + wordToLatin(b));
      return nameKeys.find(([, own]) => keys.some(k => own.has(k) && index.get(k) !== null))?.[0] || null;
    };
    const runs = [...out.matchAll(/[\u0900-\u0963\u0970-\u097f]+/g)];
    let rebuilt = "", last = 0;
    for (let i = 0; i < runs.length; i += 1) {
      const a = runs[i], b = runs[i + 1];
      const name = b && /^\s+$/.test(out.slice(a.index + a[0].length, b.index)) ? pairName(a[0], b[0]) : null;
      if (!name) continue;
      rebuilt += out.slice(last, a.index) + name;
      last = b.index + b[0].length;
      i += 1;
    }
    out = rebuilt + out.slice(last);
  }
  return out.replace(/[\u0900-\u0963\u0970-\u097f]+/g, word => {
    const latin = wordToLatin(word);
    return SPELLED[word] ?? nameFor(word, latin, index, names) ?? LOANWORDS[latin] ?? latin;
  });
}

/* ------------------------------------------------------------------ Hindi numbers ------------------------------------------------------------------ */

const fold = w => w.replace(/aa/g, "a").replace(/ee/g, "i").replace(/oo/g, "u");
const UNITS = { ek: 1, do: 2, tin: 3, char: 4, panch: 5, chhe: 6, chhah: 6, chah: 6, che: 6, cheh: 6, chheh: 6, sat: 7, ath: 8, nau: 9 };
const TENS = {
  das: 10, dus: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, pandra: 15, solah: 16, satrah: 17, atharah: 18, unnis: 19,
  bis: 20, ikkis: 21, bais: 22, teis: 23, chaubis: 24, pachchis: 25, pachis: 25, chhabbis: 26, sattais: 27, atthais: 28, untis: 29,
  tis: 30, paintis: 35, chalis: 40, paintalis: 45, pachas: 50, pachpan: 55, sath: 60, painsath: 65, sattar: 70, pachhattar: 75, assi: 80, pachasi: 85, nabbe: 90
};
// "saath" is also "with": it only counts inside a bigger number ("teen sau saath", 360).
const ALONE = new Set(Object.keys(TENS).filter(w => w !== "sath"));
const HUNDRED = new Set(["sau"]), THOUSAND = new Set(["hazar", "hajar"]);
const FRACTIONS = { dedh: 1.5, ded: 1.5, dhai: 2.5 };
const ADJUST = { sadhe: 0.5, sade: 0.5, sava: 0.25, sawa: 0.25, paune: -0.25, pone: -0.25 };

// Words that give: "do sau do" is "give 200", and "do sau do do" is "give 202".
const GIVING = new Set(["do", "de", "dedo", "dena", "dene", "dega", "degi", "denge", "diye", "diya", "di", "die", "dijiye", "dijie"]);

/**
 * "do sau" → 200, "dhai sau" → 250, "saade teen sau" → 350, "ek hazaar do sau pachaas" → 1250, "pachaas" → 50.
 * names: the players' names, in lower case: a player called Das is not ten.
 */
export function hindiNumbers(text, names = []) {
  const words = String(text ?? "").split(" ");
  const at = k => fold(words[k] || "");
  const named = new Set(names.flatMap(n => String(n).toLowerCase().split(/\s+/)).filter(Boolean).flatMap(n => [n, fold(n)]));
  const scale = w => HUNDRED.has(w) || THOUSAND.has(w);
  const count = k => {
    const w = at(k);
    if (/^\d+$/.test(w)) return [Number(w), k + 1];
    if ((named.has(words[k]) || named.has(w)) && !scale(at(k + 1))) return null;
    if (w in UNITS) return [UNITS[w], k + 1];
    if (w in TENS) return [TENS[w], k + 1];
    return null;
  };
  // [fraction | adjust count | count] (sau | hazaar), or a bare sau / hazaar.
  const group = (k, scale) => {
    const is = w => (scale === 100 ? HUNDRED : THOUSAND).has(w);
    if (FRACTIONS[at(k)] && is(at(k + 1))) return [FRACTIONS[at(k)] * scale, k + 2];
    if (ADJUST[at(k)] !== undefined) {
      if (is(at(k + 1))) return [(1 + ADJUST[at(k)]) * scale, k + 2];
      const c = count(k + 1);
      if (c && is(at(c[1]))) return [(c[0] + ADJUST[at(k)]) * scale, c[1] + 1];
    }
    const c = count(k);
    if (c && is(at(c[1]))) return [c[0] * scale, c[1] + 1];
    if (is(at(k))) return [scale, k + 1];
    return null;
  };
  const out = [];
  for (let k = 0; k < words.length;) {
    let total = 0, next = k;
    const thousands = group(next, 1000);
    if (thousands) { total += thousands[0]; next = thousands[1]; }
    const hundreds = group(next, 100);
    if (hundreds) { total += hundreds[0]; next = hundreds[1]; }
    if (next > k) {
      const rest = count(next);
      // A "do" ending an amount is the verb ("Sam ko do sau do", give Sam 200), unless a verb of giving follows it.
      const verb = at(next) === "do" && !GIVING.has(at(next + 1));
      if (rest && rest[0] < 100 && !verb) { total += rest[0]; next = rest[1]; }
      out.push(String(Math.round(total)));
      k = next;
      continue;
    }
    const w = at(k);
    out.push(ALONE.has(w) && !named.has(words[k]) && !named.has(w) ? String(TENS[w]) : words[k]);
    k += 1;
  }
  return out.join(" ");
}

/* ------------------------------------------------------------------ table talk in Hindi ------------------------------------------------------------------ */

/** Hindi and Hinglish words that make a line worth showing the monitor (on Latin text, after latinize). */
export const HINDI_GAME_WORDS = /\b(?:paise|paisa|rupa?i?ye|rupees?|rupaya|rupae|kiraa?ya|bhaa?da|khare?e?d\w*|kharid\w*|bech\w*|jail|jel|jurmaa?na|neelami|nilami|boli|udhaa?r|karza?|girvi|ghar|makaa?n|baa?ri|chaal|paa?sa|paa?se|goti|kismat|diye|diya|dega|degi|denge|dena|dene|mile|mila|milega|milenge|jeeta|jita|sau|hazaa?r|hajar)\b/;
/** A Hindi question: never a command. */
export const HINDI_QUESTION = /^(?:kya|kyun|kyon|kyu|kaise|kitna|kitne|kitni|kaun|kab|kahan|kidhar|batao|bataiye|bata do)\b/;
/** Hindi words that join two commands, like "then". */
export const HINDI_THEN = /\b(?:aur phir|aur fir|uske baad|uske bad|phir|fir)\b/g;
/** Rupees are the table's dollars. */
export const RUPEES = /₹|\b(?:rupaiye|rupaye|rupaya|rupiye|rupiya|rupye|rupae|rupay|rupees?|rs)\b\.?/g;

const DICE = { ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, panch: 5, paanch: 5, chhe: 6, chhah: 6, chah: 6, che: 6, cheh: 6, chheh: 6 };
const die = w => (/^[1-6]$/.test(w) ? Number(w) : DICE[w] ?? null);

const alt = list => `(?:${list.join("|")})`;
const AUX = "(?: hai| hain| he| hen| tha| the)?";
const GIVE = alt([
  "de diye", "de diya", "de di", "diye", "diya", "die", "di", "dena hai", "dene hain", "dene hai", "dega", "degi", "denge",
  "de raha hai", "de rahi hai", "de rahe hain", "deta hai", "deti hai", "de do", "dedo", "do", "de", "dijiye", "de dijiye",
  "pay kiye", "pay kiya", "pay ki", "pay kar diye", "pay kar diya", "pay kar di", "pay karega", "pay karegi", "pay karenge", "pay karo", "pay kar do", "pay kar",
  "pe kiye", "pe kiya", "pe kar diye", "pe kar diya", "pe karega", "pe karegi", "pe karo", "bheje", "bheja", "bhej diye", "bhej diya", "bhej do",
  "transfer kiye", "transfer kiya", "transfer kar diye", "transfer kar diya", "transfer karo"
]) + AUX;
const PUT = alt(["daale", "dale", "daala", "dala", "daali", "dali", "daal diye", "dal diye", "daal diya", "dal diya", "daal di", "dal di", "daalo", "dalo", "daal do", "dal do", "rakhe", "rakh diye", "rakh diya"]) + AUX;
const GET = alt(["mile", "mila", "mili", "milenge", "milega", "milegi", "mil gaye", "mil gaya", "mil gayi", "mil gai"]) + AUX;
const TAKE = alt(["liye", "le liye", "liya", "le liya", "li", "le li", "collect kiye", "collect kiya", "collect kar liye", "collect kar liya", "collect kar li"]) + AUX;
const WIN = alt(["jeeta", "jita", "jeeti", "jiti", "jeet liya", "jit liya", "jeet li", "jit li", "jeet gaya", "jit gaya", "jeet gayi", "jit gayi", "le liya", "le li", "liya", "uthaya", "utha liya", "collect kiya", "collect kar liya", "collect kar li"]) + AUX;
const BUY = alt([
  "khareeda", "kharida", "khareedi", "kharidi", "khareede", "kharide", "khareed liya", "kharid liya", "khareed li", "kharid li", "khareedega", "kharidega",
  "khareedegi", "kharidegi", "khareedenge", "kharidenge", "khareed raha hai", "kharid raha hai", "khareed rahi hai", "kharid rahi hai",
  "buy kiya", "buy kar liya", "buy kar li", "buy karega", "buy karegi", "buy kiye", "le liya", "le li", "liya", "lega", "legi"
]) + AUX;
const GO_JAIL = alt(["gaya", "gayi", "gai", "gaye", "ja raha hai", "ja rahi hai", "jaa raha hai", "jaa rahi hai", "jayega", "jaayega", "jaega", "jaaega", "jayegi", "jaayegi", "jaegi", "jaaegi", "chala gaya", "chali gayi", "chali gai", "jao", "jaao", "jaa", "ja", "bheja gaya", "bheji gayi"]);
const SEND_JAIL = alt(["bhejo", "bhej do", "bheja", "bhej diya", "bhej di", "jana padega", "jaana padega", "jana hoga", "jaana hoga", "jana hai", "jaana hai", "jana pada", "jaana pada"]);
const PASS_GO = alt(["paar kiya", "par kiya", "paar kar liya", "par kar liya", "pass kiya", "pass kar liya", "cross kiya", "cross kar liya", "se guzra", "se guzri", "se gujra", "se gujri", "se nikla", "se nikli", "se nikal gaya", "se nikal gayi"]);
const ON = alt(["pe", "par", "pr", "per"]);
const LANDED = alt(["aaya", "aya", "aayi", "ayi", "aai", "ai", "aa gaya", "aa gayi", "aa gai", "a gaya", "a gayi", "gaya", "gayi", "gai", "pahuncha", "pahunchi", "pahunch gaya", "pahunch gayi", "land kiya", "land hua", "land hui", "land ho gaya", "land ho gayi", "hai", "ruka", "ruki", "ruk gaya", "ruk gayi"]);
const RENT = alt(["rent", "kiraya", "kiraaya", "bhada", "bhaada"]);
const PAID_RENT = alt(["diya", "de diya", "diye", "de diye", "di", "de di", "bhara", "bhar diya", "bhare", "bhar diye", "pay kiya", "pay kar diya", "pe kiya", "pe kar diya", "dega", "degi", "denge", "de", "do", "de do", "dena hai", "dene hain"]) + AUX;
const DO_IT = alt(["karo", "kar do", "kardo", "kiya", "kar diya", "kar di", "karna hai", "karunga", "karungi", "karenge", "kar raha hoon", "kar rahi hoon", "kar raha hu", "kar rahi hu", "karta hoon", "karti hoon"]);
const PLEDGE = alt(["rakho", "rakh do", "rakha", "rakh diya", "rakh di"]);
const FREE = alt(["hatao", "hata do", "hataya", "hata diya", "chhudao", "chhuda lo", "chhudaya", "chhuda liya", "chudao", "chuda lo", "chudaya", "chuda liya", "chhuda do", "uthao", "utha lo", "khatam karo", "khatam kar do", "khatm karo", "khatm kar do"]);
const HOUSE = "(?:ek |1 )?(?:ghar|house|makaan|makan|hotel)";
const BUILD = alt(["banao", "bana do", "banaya", "bana diya", "bana di", "banana hai", "banaunga", "banaungi", "banayenge", "banaenge", "build karo", "build kiya", "build kar do", "build kar diya", "lagao", "laga do", "lagaya", "laga diya", "laga di", "daalo", "dalo", "daal do", "dal do", "daala", "dala"]);
const SELL = alt(["becho", "bech do", "becha", "bech diya", "bech di", "bechna hai", "hatao", "hata do", "hataya", "hata diya", "sell karo", "sell kiya", "sell kar do", "sell kar diya"]);
const DICE_WORD = `([1-6]|${Object.keys(DICE).join("|")})`;
const ROLLED = alt(["aaya", "aya", "aaye", "aye", "aaya hai", "aya hai", "aaye hain", "aye hain", "aaye hai", "aye hai", "pada", "pade", "pade hain", "pada hai", "roll kiya", "roll kiye", "roll hua", "roll hue", "hain", "hai"]);
const I = "(?:(?:maine|main|mai|mein|humne|hamne|hum ne|ham ne) )?";
const BID = alt(["lagayi", "lagai", "lagaya", "lagaayi", "laga di", "laga diya", "lagata hai", "lagati hai", "lagao", "lagaunga", "lagaungi", "lagayi hai", "ki", "kiya", "kari", "kara"]);
const TURN_OVER = alt(["khatam", "khatm", "khtm", "khatam hui", "khatm hui", "khatam ho gayi", "khatam ho gai", "khatm ho gayi", "khatm ho gai", "khatam hai", "khatm hai", "over", "over hai", "over ho gayi", "puri", "poori", "puri hui", "poori hui", "done", "ho gayi", "ho gai"]);
const TO_PARTY = { bank: "the bank", "the bank": "the bank", "free parking": "free parking", pot: "the pot", jackpot: "the pot" };
const MEMO = { rent: "rent", kiraya: "rent", kiraaya: "rent", bhada: "rent", bhaada: "rent", fine: "fine", jurmana: "fine", jurmaana: "fine", tax: "tax" };

/**
 * Hinglish table talk as the English commands the offline parser knows: "sam ne alex ko 200 diye"
 * → "sam pays alex 200", "priya ne boardwalk kharida" → "priya buys boardwalk". The clause is
 * lower case with numbers in digits; P is the player-name pattern, a capture group. Returns every
 * reading that matches, best first: the parser keeps the first one it can carry out.
 */
export function hinglishCommands(clause, P) {
  const N = "(\\d+)", NE = "(?: ne)?", TOS = `(${P.slice(1, -1)}|the bank|bank|free parking|pot|jackpot)`;
  const S = `(?:${P}${NE} )?`;
  const party = t => TO_PARTY[t] || t;
  const rules = [
    [`^${P}${NE} ${TOS} ko ${N}(?: (?:ka|ke|ki) (${Object.keys(MEMO).join("|")}))? ${GIVE}$`, m => `${m[1]} pays ${party(m[2])} ${m[3]}${m[4] ? ` for ${MEMO[m[4]]}` : ""}`],
    [`^${P}${NE} ${TOS} ko (${Object.keys(MEMO).join("|")}) (?:ka|ke|ki) ${N} ${GIVE}$`, m => `${m[1]} pays ${party(m[2])} ${m[4]} for ${MEMO[m[3]]}`],
    [`^${P}${NE} ${N} ${TOS} ko ${GIVE}$`, m => `${m[1]} pays ${party(m[3])} ${m[2]}`],
    [`^${P}${NE} ${N} (?:free parking|pot|jackpot)(?: mein| me| main| men| mai| mei)? (?:${PUT}|${GIVE})$`, m => `${m[1]} pays the pot ${m[2]}`],
    [`^${P}${NE} (?:free parking|pot|jackpot)(?: mein| me| main| men| mai| mei| ko) ${N} (?:${PUT}|${GIVE})$`, m => `${m[1]} pays the pot ${m[2]}`],
    [`^(?:the )?bank${NE} ${P} ko ${N} ${GIVE}$`, m => `bank pays ${m[1]} ${m[2]}`],
    [`^${P} ko(?: bank se)? ${N} ${GET}(?: bank se)?$`, m => `${m[1]} gets ${m[2]}`],
    [`^${P}${NE} bank se ${N} ${TAKE}$`, m => `${m[1]} gets ${m[2]}`],
    [`^${P}${NE} ${N} (?:collect kiye|collect kiya|collect kar liye|collect kar liya)(?: bank se)?$`, m => `${m[1]} gets ${m[2]}`],
    [`^${P}${NE} (?:free parking|jackpot|pot)(?: ka paisa| ke paise| ka jackpot| wala jackpot| ka pot)? ${WIN}$`, m => `${m[1]} collects the pot`],
    [`^${P} ko (?:free parking|jackpot|pot)(?: ka paisa| ke paise)? ${GET}$`, m => `${m[1]} collects the pot`],
    [`^${P} (?:jail|jel)(?: mein| me| main| men)? ${GO_JAIL}$`, m => `${m[1]} goes to jail`],
    [`^${P} ko (?:jail|jel) ${SEND_JAIL}$`, m => `${m[1]} goes to jail`],
    [`^${P}${NE} go ${PASS_GO}$`, m => `${m[1]} passed go`],
    [`^${P}${NE} (.+?) (?:ka|ki|ke)(?: ${N})? ${RENT} ${PAID_RENT}$`, m => `${m[1]} pays rent on ${m[2]}`],
    [`^${P}${NE} (.+?)(?: ${N} (?:mein|me|main|men|mai|mei|ka|ke|ki))? ${BUY}$`, m => `${m[1]} buys ${m[2]}${m[3] ? ` for ${m[3]}` : ""}`],
    [`^${P} (.+?) ${ON} ${LANDED}$`, m => `${m[1]} lands on ${m[2]}`],
    [`^${P}${NE} (.+?) (?:${ON}|ke liye|ke lie|ki) ${N} (?:ki |ka )?(?:boli|bid) ${BID}$`, m => `${m[1]} bids ${m[3]} on ${m[2]}`],
    [`^${S}(.+?)(?: ko)? (?:unmortgage|un mortgage) ${DO_IT}$`, m => `unmortgage ${m[2]}`],
    [`^${S}(.+?)(?: ka| ki| ke| ko)? (?:mortgage|girvi)(?: se)? ${FREE}$`, m => `unmortgage ${m[2]}`],
    [`^${S}(.+?)(?: ko)? (?:mortgage|girvi) (?:${DO_IT}|${PLEDGE})$`, m => `mortgage ${m[2]}`],
    [`^${S}(.+?) (?:${ON}|mein|me|main) ${HOUSE} ${BUILD}$`, m => `build on ${m[2]}`],
    [`^${S}(.+?) (?:se|ka|ki|ke|${ON}) ${HOUSE} ${SELL}$`, m => `sell a house on ${m[2]}`],
    [`^${I}${DICE_WORD} (?:aur|or|and) ${DICE_WORD} ${ROLLED}$`, m => (die(m[1]) && die(m[2]) ? `rolled ${die(m[1])} and ${die(m[2])}` : null)],
    [`^${I}roll (?:kiya |kiye |kare |kara )?${DICE_WORD} (?:aur|or|and) ${DICE_WORD}$`, m => (die(m[1]) && die(m[2]) ? `rolled ${die(m[1])} and ${die(m[2])}` : null)],
    [`^(?:(?:dice|paasa|pasa|paase|pase|goti) (?:phenko|fenko|pheko|feko|phenk do|fenk do|daalo|dalo|chalao|chala do|ghumao|ghuma do|roll karo|roll kar do)|phenko|fenko|roll karo|roll kar do|roll kijiye|roll kariye)$`, () => "roll the dice"],
    [`^(?:main|mai|mein) roll (?:karta|karti|kar raha|kar rahi|karunga|karungi)(?: hoon| hun| hu| hoo)?$`, () => "roll the dice"],
    [`^(?:(?:meri|apni|teri|tumhari|aapki|uski|iski|${P} ki) )?(?:baari|bari|turn|chaal) ${TURN_OVER}$`, () => "end turn"],
    [`^(?:baari|bari|turn|chaal) (?:khatam|khatm) (?:karo|kar do|kiya|kar diya|karte hain|karta hoon|karti hoon)$`, () => "end turn"],
    [`^(?:ab )?(?:agla|agle|agli|next)(?: (?:player|wala|waala|wali|waali|ki baari|ka turn|ki turn|baari|turn))?$`, () => "end turn"],
    [`^(?:(?:chance|community chest|chest|kismat)(?: ka| ki| wala| wali)? )?(?:card|patta|patti) (?:uthao|utha lo|nikalo|nikal lo|kheencho|khincho|khicho|lo|le lo|draw karo|draw kar|draw kijiye)$`, () => "draw a card"]
  ];
  const out = [];
  for (const [source, format] of rules) {
    const m = clause.match(new RegExp(source));
    const english = m && format(m);
    if (english && !out.includes(english)) out.push(english);
  }
  return out;
}

/**
 * Yes, no and undo in Hindi, for the monitor (on Latin text, after toLatin): "haan", "theek hai",
 * "nahi", "rehne do", "wapas lo". Not the fillers that start sentences: "haan toh…" (so…), "theek se…" (properly…).
 */
export const HINDI_YES = /^(?:haa?n(?! (?:toh?|par|pr|lekin|magar|but)(?![a-z]))(?: ?ji)?|haanji|hanji|ji haa?n|ji(?=\s*$)|thee?k hai|thik hai|thee?k(?! se(?![a-z]))|thik(?! se(?![a-z]))|kar do|kardo|kar dijiye|laga do|apply karo|apply kar do|confirm karo|ho jaa?ye|bilkul|zaroor|jaroor|jarur)(?![a-z])/;
export const HINDI_NO = /^(?:nahi|nahin|nai|nhi|na|ji nahi|ji nahin|jee nahi|mat karo|mat|rehne do|rahne do|chhodo|chodo|chhod do|chod do|cancel karo|cancel kar do|nahi chahiye)(?![a-z])/;
export const HINDI_UNDO = /^(?:undo karo|undo kar do|wapas lo|vapas lo|wapas le lo|vapas le lo|wapas karo|vapas karo|palat do|palto)(?![a-z])/;
