import test from "node:test";
import assert from "node:assert/strict";

// An in-memory localStorage holding a version 1 OpenRouter key, installed before ai.js loads.
const store = new Map([["boardroom-chaos-ai-settings-v1", JSON.stringify({ provider: "openrouter", apiKey: "sk-or-v1-legacykey123456", rememberKeys: true })]]);
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  writable: true,
  value: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) }
});
const AI = await import("../public/js/ai.js");
const C = await import("../public/js/clerk.js");
const E = await import("../public/js/engine.js");
const stored = () => JSON.parse(store.get("boardroom-chaos-ai-v2"));

test("a version 1 OpenRouter key carries over", () => {
  assert.equal(AI.aiReady(), true);
  assert.equal(stored().apiKey, "sk-or-v1-legacykey123456");
});

test("unticking Remember keeps the key for this session only; Forget removes it", () => {
  AI.saveAiSettings({ rememberKey: false });
  assert.equal(AI.aiReady(), true, "the key still works this session");
  assert.equal(stored().apiKey, "", "but it is no longer stored");
  AI.saveAiSettings({ model: AI.CLERK_MODELS[1].id });
  assert.equal(AI.aiReady(), true, "other setting changes keep the session key");
  AI.saveAiSettings({ apiKey: "sk-or-v1-sessiononly0000" });
  assert.equal(AI.aiSettings().apiKey, "sk-or-v1-sessiononly0000");
  assert.equal(stored().apiKey, "");
  AI.saveAiSettings({ rememberKey: true });
  assert.equal(stored().apiKey, "sk-or-v1-sessiononly0000", "ticking Remember stores the current key");
  AI.forgetKey();
  assert.equal(AI.aiReady(), false);
  assert.equal(stored().apiKey, "");
});

test("the writer model words the regulator's condition, and a wording without its cost is refused", async () => {
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests", model: "anthropic/claude-sonnet-5.5" });
  let answer = {}, sent = null;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ model: "test/model", choices: [{ message: { content: JSON.stringify(answer) } }] }) };
  };
  // Claude models get the system prompt as one cacheable text part.
  const system = () => {
    const content = sent.messages[0].content;
    if (typeof content === "string") return content;
    assert.deepEqual(content[0].cache_control, { type: "ephemeral" });
    return content.map(part => part.text).join("");
  };
  const asked = () => JSON.parse(sent.messages.at(-1).content);
  let s = E.createGame(["Sam", "Alex", "Priya"], { regulator: "classic" });
  s = E.filePolicy(s, { companyId: "P1", title: "Loyalty", terms: "Shareholders pay half rent." }, () => 0.3);
  const policy = s.filings[0];
  assert.equal(policy.regulator.mechanic, "levy", "the regulator drew the condition at review");
  const effect = "Sam pays a $75 levy to the bank and the Free Parking pot, half each, when the policy takes effect.";
  answer = { text: "Loyalty has a price, Sam: a small fee to the pot.", mechanic: "supermajority" };
  await assert.rejects(C.writeCondition(s, policy), /left out what the condition costs/);
  assert.equal(asked().effect, effect, "the writer is told the exact cost");
  assert.equal(sent.model, AI.WRITER_MODEL);
  assert.match(system(), /keep every dollar amount/);
  answer = { text: "Loyalty has a price: Sam drops $75 in the pot when it takes effect.", mechanic: "supermajority" };
  const condition = await C.writeCondition(s, policy);
  assert.deepEqual(condition, { text: answer.text, mechanic: "levy", source: "test/model" }, "the model words it but cannot pick another mechanic");
  s = E.setCondition(s, policy.id, condition);
  assert.equal(s.filings[0].regulator.condition.text, answer.text);
  assert.equal(s.filings[0].regulator.condition.value, 75);
  // A cash trade with a counterparty who owns nothing: a levy on each side, sized to the deal.
  s = E.fileTrade(s, { proposerId: "P2", counterpartyId: "P3", gives: { P2: [{ type: "cash", amount: 10 }], P3: [] } }, () => 0.3);
  answer = { text: "Ten dollars each, into the pot: $10 from Alex and Priya alike." };
  assert.equal((await C.writeCondition(s, s.filings[0])).mechanic, "levy");
  assert.equal(asked().effect, "Each side pays a $10 levy to the bank and the Free Parking pot, half each, when it settles.");
  answer = { ok: true };
  await AI.chatJson({ system: "Be brief.", user: "hi", model: "anthropic/claude-sonnet-5.5" });
  assert.equal(typeof sent.messages[0].content, "object", "Claude gets a cacheable prompt");
  assert.match(system(), /Be brief\./);
  await AI.chatJson({ system: "Be brief.", user: "hi", model: "openai/gpt-6-luna" });
  assert.equal(sent.messages[0].content, "Be brief.\n\nRespond with one JSON object and nothing else.", "other providers get plain text");
  AI.forgetKey();
});

test("each model is sent with the settings it was measured with", async () => {
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "{}" } }] }) };
  };
  await AI.chatJson({ system: "s", user: "u", model: AI.DEFAULT_MODEL, maxTokens: 1500 });
  await AI.chatJson({ system: "s", user: "u", model: AI.DEFAULT_MONITOR_MODEL, maxTokens: 700, temperature: 0 });
  await AI.chatJson({ system: "s", user: "u", model: "someone/custom-model", maxTokens: 300 });
  const [clerk, monitor, custom] = sent;
  assert.deepEqual(clerk.reasoning, { effort: "minimal" }, "the clerk's model cannot switch thinking off: the least of it");
  assert.equal(clerk.max_tokens, 3000, "thinking gets room on top of the answer");
  assert.deepEqual(clerk.provider, { require_parameters: true }, "only providers that honour JSON mode");
  assert.deepEqual(monitor.reasoning, { enabled: false }, "the monitor answers without thinking");
  assert.equal(monitor.max_tokens, 700);
  assert.equal(monitor.temperature, 0);
  assert.equal(custom.reasoning, undefined, "a model the app does not know is sent as it is");
  assert.equal(custom.provider, undefined);
  assert.equal(custom.max_tokens, 300);
  assert.ok(AI.CLERK_MODELS.some(m => m.id === AI.DEFAULT_MODEL) && AI.MONITOR_MODELS.some(m => m.id === AI.DEFAULT_MONITOR_MODEL));
  assert.equal(AI.modelLabel(AI.DEFAULT_MONITOR_MODEL), "HY4 Flash (Tencent)");
  assert.equal(AI.modelLabel("someone/custom-model"), "someone/custom-model");
  AI.forgetKey();
  delete globalThis.fetch;
});

test("conditions and headlines go to the writer model, whatever the clerk uses", async () => {
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests", model: "anthropic/claude-sonnet-5.5" });
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    const content = JSON.stringify({ headlines: [{ companyId: "P1", text: "SAM soars on snacks" }], text: "Read the terms aloud before anyone signs.", mechanic: "disclosure" });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
  };
  const s = E.createGame(["Sam", "Alex"], {});
  const news = await C.writeHeadlines(s, [{ companyId: "P1", ticker: s.stocks.P1.ticker, from: 15, to: 16, change: 7, shock: false }]);
  assert.equal(news[0].text, "SAM soars on snacks");
  const [headlines] = sent;
  assert.equal(headlines.model, AI.WRITER_MODEL);
  assert.deepEqual(headlines.reasoning, { effort: "low" }, "this model always thinks a little");
  assert.equal(headlines.max_tokens, 2400, "900 for the market desk, plus room to think");
  assert.equal(headlines.temperature, 1);
  assert.deepEqual(headlines.provider, { require_parameters: true });
  assert.ok(AI.sessionSpend().by.writer, "counted apart from the clerk");
  AI.saveAiSettings({ model: AI.DEFAULT_MODEL });
  AI.forgetKey();
  delete globalThis.fetch;
});

test("the clerk reads actions however a model nests them", async () => {
  AI.saveAiSettings({ apiKey: "sk-or-v1-dummy-for-tests" });
  let content = "";
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
  const s = E.createGame(["Sam", "Alex"], {});
  content = JSON.stringify({ reply: "ok", actions: [{ pay_rent: { player: "P2", property: "boardwalk" } }, { action: "end_turn" }, { add_player: { name: "Kim" } }] });
  assert.deepEqual((await C.askClerk(s, "x")).actions, [{ type: "pay_rent", player: "P2", property: "boardwalk" }, { type: "end_turn" }, { type: "add_player", name: "Kim" }]);
  content = JSON.stringify([{ type: "transfer", from: "P1", to: "POT", amount: 15 }]);
  const bare = await C.askClerk(s, "x");
  assert.deepEqual(bare.actions, [{ type: "transfer", from: "P1", to: "POT", amount: 15 }], "a bare list of actions");
  assert.equal(bare.reply, "");
  content = "null";
  assert.deepEqual((await C.askClerk(s, "x")).actions, []);
  content = JSON.stringify({ actions: [{ wipe_bank: {} }, { pay_rent: [1, 2] }, { transfer: { from: "P1" }, extra: 1 }] });
  assert.deepEqual((await C.askClerk(s, "x")).actions, [], "unknown types, odd shapes and ambiguous wrappers are dropped");
  AI.forgetKey();
  delete globalThis.fetch;
});
