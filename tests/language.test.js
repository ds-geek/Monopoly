import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as L from "../public/js/language.js";
import * as E from "../public/js/engine.js";
import { parseLocal } from "../public/js/clerk.js";
import { createMonitor, worthAsking } from "../public/js/monitor.js";

const game = () => E.createGame(["Sam", "Alex", "Priya", "Jo"], { regulator: "off" });

/** Each case gets its own copy of ai.js, loaded over its own storage. */
async function loadAi() {
  const store = new Map();
  globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const AI = await import(`../public/js/ai.js?case=${Math.random()}`);
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  return AI;
}
/** A fake OpenRouter that records each request and answers with reply(body). */
function fakeOpenRouter(reply) {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    return { ok: true, status: 200, json: async () => ({ model: body.model, choices: [{ message: { content: reply(body) } }] }) };
  };
  return sent;
}

test("the table's language picks the recognizer, the voice and the default", () => {
  assert.deepEqual(L.LANGUAGES.map(l => l.id), ["en", "mixed", "hi"]);
  assert.equal(L.languageId("mixed"), "mixed");
  assert.equal(L.languageId("en-US"), "en", "anything unknown is English");
  assert.equal(L.defaultLanguage("hi-IN"), "mixed", "a device set to Hindi starts on Hinglish");
  assert.equal(L.defaultLanguage("en-IN"), "en");
  assert.equal(L.recognizerLocale("mixed", "en-US"), "hi-IN", "Hindi (India) follows Hinglish and writes the English too");
  assert.equal(L.recognizerLocale("hi", "en-GB"), "hi-IN");
  assert.equal(L.recognizerLocale("en", "en-GB"), "en-GB", "English keeps the device's own English");
  assert.equal(L.recognizerLocale("en", "fr-FR"), "en-US");
  assert.equal(L.recognizerLocale("en", "hi-IN"), "en-IN");
  assert.equal(L.voiceLocale("Boardwalk ka rent $50 hai", "mixed", "en-US"), "en-IN", "Latin letters are read by an Indian English voice at a Hindi table");
  assert.equal(L.voiceLocale("हो गया।", "mixed", "en-US"), "hi-IN", "Devanagari is read by a Hindi voice");
  assert.equal(L.voiceLocale("Done.", "en", "en-GB"), "en-GB");
  assert.equal(L.transcriptionNote("en"), "");
  assert.match(L.transcriptionNote("mixed"), /never Devanagari/);
  assert.match(L.transcriptionNote("hi"), /Devanagari/);
  assert.equal(L.phrase("en", "done"), "Done.");
  assert.equal(L.phrase("mixed", "done"), "हो गया।");
  assert.equal(L.phrase("hi", "nope"), "", "an unknown phrase is silent");
});

test("Devanagari is read in Latin letters, and names said in Hindi become the players' names", () => {
  assert.equal(L.toLatin("सैम ने एलेक्स को दो सौ दिए"), "saim ne eleks ko do sau die");
  assert.equal(L.toLatin("खरीदा"), "kharida");
  assert.equal(L.toLatin("समझना"), "samajhna");
  assert.equal(L.toLatin("कंपनी"), "kampani", "an anusvara before p sounds like m");
  assert.equal(L.toLatin("२५०"), "250");
  assert.equal(L.toLatin("Sam ne diye।"), "Sam ne diye.", "Latin text is left as it is");
  const names = ["Sam", "Alex", "Priya", "Jo"];
  assert.equal(L.latinize("सैम ने एलेक्स को दो सौ दिए", names), "Sam ne Alex ko do sau die");
  assert.equal(L.latinize("प्रिया ने फ्री पार्किंग में पंद्रह डाले", names), "Priya ne free parking men pandrah dale");
  assert.equal(L.latinize("जो को जेल भेजो", names), "jo ko jail bhejo", "जो is also Hindi for 'who': it stays a word, and the parser still finds Jo");
  assert.equal(L.latinize("मिस्टर स्मिथ को सौ दो", ["Mister Smith", "Sam"]), "Mister Smith ko sau do", "two-word names");
  assert.equal(L.latinize("साम ने दिए", ["Sam", "Sameer"]).split(" ")[0], "Sam", "the name that matches");
  assert.equal(L.latinize("Sam ne diye", names), "Sam ne diye");
  assert.equal(L.latinize("साठ दिए, साथ में", names), "60 die, sath men", "sixty is not 'with'");
  assert.ok(L.phoneticKeys("Sam").some(k => L.phoneticKeys("saim").includes(k)));
  assert.ok(L.phoneticKeys("George").some(k => L.phoneticKeys("jorj").includes(k)));
});

test("Hindi amounts become digits", () => {
  const cases = {
    "do sau": "200", "dhai sau": "250", "dedh sau": "150", "saade teen sau": "350", "paune do sau": "175", "sava sau": "125",
    "ek hazaar do sau pachaas": "1250", "teen sau saath": "360", "2 sau": "200", "pachaas": "50", "das": "10", "pachchees": "25",
    "sau": "100", "do hazaar": "2000", "dhai hazaar": "2500"
  };
  for (const [hindi, digits] of Object.entries(cases)) assert.equal(L.hindiNumbers(hindi), digits, hindi);
  assert.equal(L.hindiNumbers("mere saath chalo"), "mere saath chalo", "'saath' is also 'with'");
  assert.equal(L.hindiNumbers("ek baar do"), "ek baar do", "a lone unit word is not an amount");
  assert.equal(L.hindiNumbers("Sam ne Alex ko do sau diye"), "Sam ne Alex ko 200 diye");
});

test("Hindi is told apart from English", () => {
  for (const text of ["Baltic pe ek ghar bana do", "usko pachaas de do", "Chance card aaya, speeding fine, pandrah free parking mein", "मुझे पानी चाहिए"]) assert.equal(L.looksHindi(text), true, text);
  for (const text of ["What is the rent on Boardwalk?", "Sam pays Alex 200 and then ends the turn", "I want to go to the main menu", "Can you do it for us", "Lena pays Jo 20 for the mile"]) assert.equal(L.looksHindi(text), false, text);
});

test("the clerk is asked to answer in the language it was asked in", () => {
  assert.match(L.replyInstruction("en", "Sam ne Alex ko 200 diye"), /in English/);
  assert.match(L.replyInstruction("mixed", "What's the rent on Boardwalk?"), /in English/, "English at a Hinglish table gets English");
  assert.match(L.replyInstruction("mixed", "Boardwalk ka rent kitna hai"), /English letters as typed in chats/, "typed Hinglish gets Hinglish");
  assert.match(L.replyInstruction("mixed", "Boardwalk ka rent kitna hai", { spoken: true }), /Devanagari, never romanized \(it is read aloud\)/, "spoken Hinglish gets Devanagari, for the Hindi voice");
  assert.match(L.replyInstruction("mixed", "बोर्डवॉक का किराया कितना है"), /Devanagari/);
  assert.match(L.replyInstruction("hi", "What's the rent?"), /in Hindi, in Devanagari/);
});

test("Hinglish and Devanagari commands are understood offline, like their English", () => {
  const s = game();
  const pairs = [
    ["Sam ne Alex ko do sau diye", "Sam pays Alex 200"],
    ["सैम ने एलेक्स को दो सौ दिए", "Sam pays Alex 200"],
    ["Jo ne Priya ko pachaas ka rent diya", "Jo pays Priya 50 for rent"],
    ["Jo ne Priya ko ₹150 de diye", "Jo pays Priya 150"],
    ["Priya ne dhai sau free parking mein daale", "Priya pays free parking 250"],
    ["प्रिया ने फ्री पार्किंग में पंद्रह डाले", "Priya pays free parking 15"],
    ["bank ne Jo ko sau diye", "bank pays Jo 100"],
    ["Alex ko bank se do sau mile", "Alex gets 200"],
    ["Priya ne free parking jeeta", "Priya collects the pot"],
    ["Alex jail gaya", "Alex goes to jail"],
    ["Jo ko jail bhejo", "Jo goes to jail"],
    ["Sam ne go paar kiya", "Sam passed go"],
    ["Priya ne Boardwalk kharida", "Priya buys Boardwalk"],
    ["Priya ne Boardwalk chaar sau mein khareeda", "Priya buys Boardwalk for 400"],
    ["Jo Illinois pe aaya", "Jo lands on Illinois"],
    ["Baltic girvi rakho", "mortgage Baltic"],
    ["Baltic ka mortgage hatao", "unmortgage Baltic"],
    ["Baltic pe ghar banao", "build on Baltic"],
    ["maine teen aur chaar roll kiya", "I rolled 3 and 4"],
    ["meri baari khatam", "next"],
    ["chance card uthao", "draw a card"],
    ["Sam ne Alex ko 200 diye aur phir meri baari khatam", "Sam pays Alex 200, then next"],
    ["Sam ne Alex ko ek hazaar do sau pachaas diye", "Sam pays Alex 1250"],
    ["Sam ne Alex ko saade teen sau diye", "Sam pays Alex 350"],
    ["Sam ने Alex को साठ दिए", "Sam pays Alex 60"],
    ["सैम ने एलेक्स को डेढ़ सौ दिए", "Sam pays Alex 150"],
    ["सैम ने एलेक्स को साढ़े तीन सौ दिए", "Sam pays Alex 350"]
  ];
  for (const [hinglish, english] of pairs) {
    const expected = parseLocal(english, s);
    assert.ok(expected, `the English reading parses: ${english}`);
    assert.deepEqual(parseLocal(hinglish, s), expected, hinglish);
  }
  assert.deepEqual(parseLocal("draw a card", s), [{ type: "draw_card" }], "the English form too");
});

test("Hindi questions, refusals and maybes are left to the AI", () => {
  const s = game();
  for (const text of ["kya main Boardwalk pe ghar bana sakta hoon?", "Sam ne Alex ko 200 nahi diye", "kitna rent hai Boardwalk ka", "main bank se loan le raha hoon", "yaar bahut garmi hai", "Sam ne Alex ko 200 diye?", "agar Jo jail gaya toh"]) {
    assert.equal(parseLocal(text, s), null, text);
  }
});

test("the monitor hears “clerk”, yes, no and undo in Hindi", () => {
  const seen = { clerk: [], commands: [] };
  const monitor = createMonitor({
    getState: () => game(), chatJson: async () => ({ data: { events: [] } }), aiReady: () => true, model: () => "cheap/monitor",
    onProposal: () => {}, onClerk: text => seen.clerk.push(text), onCommand: kind => seen.commands.push(kind), quietMs: 60_000, minGapMs: 0
  });
  assert.equal(monitor.hear({ text: "क्लर्क, बोर्डवॉक का किराया कितना है?" }), "clerk");
  assert.equal(monitor.hear({ text: "arre clerk, Boardwalk ka rent kitna hai" }), "clerk");
  assert.deepEqual(seen.clerk, ["बोर्डवॉक का किराया कितना है?", "Boardwalk ka rent kitna hai"]);
  assert.equal(monitor.hear({ text: "clerk haan" }), "apply");
  assert.equal(monitor.hear({ text: "क्लर्क, हाँ" }), "apply");
  assert.equal(monitor.hear({ text: "clerk rehne do" }), "dismiss");
  assert.equal(monitor.hear({ text: "suno clerk, wapas lo" }), "undo");
  monitor.expectAnswer(10_000);
  assert.equal(monitor.hear({ text: "ठीक है" }), "apply");
  monitor.expectAnswer(10_000);
  assert.equal(monitor.hear({ text: "ji nahi" }), "dismiss");
  monitor.expectAnswer(10_000);
  assert.notEqual(monitor.hear({ text: "ha ha ha" }), "apply", "laughter is not a yes");
  assert.deepEqual(seen.commands, ["apply", "apply", "dismiss", "undo", "apply", "dismiss"]);
  // Fillers and honorifics are not answers: these go to the clerk as requests.
  assert.equal(monitor.hear({ text: "clerk, haan toh Boardwalk ka rent kitna hai" }), "clerk");
  assert.equal(monitor.hear({ text: "clerk, theek se batao" }), "clerk");
  assert.equal(monitor.hear({ text: "clerk ji, batao Boardwalk kiska hai" }), "clerk");
  assert.equal(monitor.hear({ text: "क्लर्क जी, हाँ" }), "apply");
  assert.equal(monitor.hear({ text: "clerk haan ji" }), "apply");
  assert.equal(monitor.hear({ text: "Clerk ji" }), "armed");
  assert.deepEqual(seen.clerk.slice(2), ["haan toh Boardwalk ka rent kitna hai", "theek se batao", "batao Boardwalk kiska hai"]);
  monitor.expectAnswer(10_000);
  assert.notEqual(monitor.hear({ text: "haan yaar, Sam ne Alex ko do sau diye the" }), "apply", "a sentence that starts with haan is not a yes");
  monitor.stop();

  const asked = [];
  const ji = createMonitor({
    getState: () => E.createGame(["Ji", "Sam"], { regulator: "off" }), chatJson: async () => ({ data: { events: [] } }), aiReady: () => true, model: () => "cheap/monitor",
    onProposal: () => {}, onClerk: text => asked.push(text), onCommand: () => {}, quietMs: 60_000, minGapMs: 0
  });
  assert.equal(ji.hear({ text: "clerk, Ji pays Sam 20" }), "clerk");
  assert.deepEqual(asked, ["Ji pays Sam 20"], "a player called Ji keeps their name");
  ji.stop();
  const names = createMonitor({
    getState: () => E.createGame(["Han", "Mat", "Sam"], { regulator: "off" }), chatJson: async () => ({ data: { events: [] } }), aiReady: () => true, model: () => "cheap/monitor",
    onProposal: () => {}, onClerk: text => asked.push(text), onCommand: () => {}, quietMs: 60_000, minGapMs: 0
  });
  assert.equal(names.hear({ text: "clerk, Han pays Sam 20" }), "clerk", "Han is not haan");
  assert.equal(names.hear({ text: "clerk, Mat goes to jail" }), "clerk", "Mat is not mat (don't)");
  assert.equal(names.hear({ text: "clerk, haan" }), "apply");
  names.stop();
});

test("Hindi table talk about the game reaches the monitor; chit-chat does not", () => {
  const s = game();
  for (const text of ["Jo, ye lo tumhare dedh sau", "मैंने Boardwalk खरीदा", "Priya ne rent diya", "सैम को दो सौ दे दो"]) assert.equal(worthAsking(text, s), true, text);
  for (const text of ["yaar bahut garmi hai", "aaj khana kya hai", "मुझे पानी चाहिए"]) assert.equal(worthAsking(text, s), false, text);
});

test("a Hindi table is transcribed by the model that heard Hindi best, as the table writes it", async () => {
  const AI = await loadAi();
  const sent = fakeOpenRouter(body => (body.response_format ? JSON.stringify({ lines: [{ speaker: "राहुल", text: "मैं राहुल हूँ, Boardwalk मेरा है" }, { speaker: "Priya", text: "Priya, ye lo 50" }] }) : "Sam ne Alex ko 200 diye"));
  assert.equal(AI.audioModel("en"), AI.AUDIO_MODEL);
  assert.equal(AI.audioModel("mixed"), AI.HINDI_AUDIO_MODEL);
  assert.notEqual(AI.HINDI_AUDIO_MODEL, AI.AUDIO_MODEL);
  assert.equal(await AI.transcribeWav("UklGRg==", { language: "mixed", names: ["Sam", "Alex"] }), "Sam ne Alex ko 200 diye");
  assert.equal(sent[0].model, AI.HINDI_AUDIO_MODEL);
  assert.match(sent[0].messages[0].content[0].text, /^Transcribe this recording verbatim\. People speak Hindi, English, or both/);
  const lines = await AI.transcribeTable("UklGRg==", { players: [{ name: "Rahul" }, { name: "Priya" }], language: "hi" });
  assert.equal(sent[1].model, AI.HINDI_AUDIO_MODEL);
  assert.match(sent[1].messages[0].content[0].text, /Write Hindi in Devanagari/);
  assert.deepEqual(lines.map(l => l.speaker), ["Rahul", null], "a name in Devanagari is the player; naming someone else is not saying who you are");
  await AI.transcribeTable("UklGRg==", { players: [{ name: "Rahul" }], language: "en" });
  assert.match(sent[2].messages[0].content[0].text, /^Transcribe this recording of table talk during a board game \(language: en\)\./, "English prompts are as they were");
  assert.equal(sent[2].model, AI.AUDIO_MODEL);
  delete globalThis.fetch;
});

test("speakers who say who they are in Hindi are named", async () => {
  const AI = await loadAi();
  assert.equal(AI.namesSelf("main Sam hoon", "Sam"), true);
  assert.equal(AI.namesSelf("मैं Sam हूँ, बोलो", "Sam"), true);
  assert.equal(AI.namesSelf("Sam bol raha hoon", "Sam"), true);
  assert.equal(AI.namesSelf("hi, Priya bol rahi hu", "Priya"), true);
  assert.equal(AI.namesSelf("main Samantha hoon", "Sam"), false);
  assert.equal(AI.namesSelf("Sam ko 200 do", "Sam"), false);
});

test("at a Hindi table the monitor listens with the model that understood Hindi, unless Settings picked another", async () => {
  const AI = await loadAi();
  assert.equal(AI.monitorModelFor("en"), AI.DEFAULT_MONITOR_MODEL);
  assert.equal(AI.monitorModelFor("mixed"), AI.HINDI_MONITOR_MODEL);
  assert.equal(AI.monitorModelFor("hi"), AI.HINDI_MONITOR_MODEL);
  AI.saveAiSettings({ monitorModel: "google/gemma-4-26b-a4b-it" });
  assert.equal(AI.monitorModelFor("mixed"), "google/gemma-4-26b-a4b-it", "a model someone chose stays");
  assert.ok(AI.MONITOR_MODELS.some(m => m.id === AI.HINDI_MONITOR_MODEL));
});

test("the clerk is told how to answer only when the table speaks Hindi", async () => {
  const AI = await import("../public/js/ai.js"); // the copy clerk.js uses
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  const C = await import("../public/js/clerk.js");
  const sent = fakeOpenRouter(() => JSON.stringify({ reply: "Boardwalk ka rent $50 hai.", actions: [] }));
  await C.askClerk(game(), "Boardwalk ka rent kitna hai");
  await C.askClerk(game(), "Boardwalk ka rent kitna hai", { language: L.replyInstruction("mixed", "Boardwalk ka rent kitna hai") });
  assert.doesNotMatch(sent[0].messages.at(-1).content, /REPLY LANGUAGE/);
  assert.match(sent[1].messages.at(-1).content, /REPLY LANGUAGE: The player typed Hinglish/);
  assert.match(sent[0].messages[0].content, /Hindi or both in one sentence \(Hinglish\)/, "the clerk always understands Hindi");
  AI.forgetKey();
  delete globalThis.fetch;
});

test("a player named in Devanagari gets a readable ticker", () => {
  const s = E.createGame(["राहुल", "प्रिया", "José", "Sam"], { regulator: "off" });
  assert.deepEqual(s.players.map(p => p.ticker), ["RAH", "PRI", "JOS", "SAM"]);
});

test("every module works offline: the service worker caches each one", () => {
  const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  for (const file of readdirSync(new URL("../public/js/", import.meta.url)).filter(f => f.endsWith(".js"))) assert.ok(sw.includes(`"js/${file}"`), `sw.js caches js/${file}`);
});
