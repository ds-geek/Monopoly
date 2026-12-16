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
  AI.saveAiSettings({ model: AI.MODELS[1].id });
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

test("the regulator prompt offers only mechanics that fit the filing, and the answer is checked", async () => {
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
  let s = E.createGame(["Sam", "Alex", "Priya"], { regulator: "classic" });
  s = E.filePolicy(s, { companyId: "P1", title: "Loyalty", terms: "Shareholders pay half rent." }, () => 0.3);
  const policy = s.filings[0];
  answer = { text: "Alex gets a free night.", mechanic: "rent_relief" };
  await assert.rejects(C.writeCondition(s, policy), /did not fit/);
  assert.match(system(), /supermajority/);
  assert.doesNotMatch(system(), /rent_relief|asset_lock/);
  answer = { text: "Shareholders need 60% to pass this.", mechanic: "supermajority" };
  assert.deepEqual(await C.writeCondition(s, policy), { text: "Shareholders need 60% to pass this.", mechanic: "supermajority", source: "test/model" });
  s = E.fileTrade(s, { proposerId: "P2", counterpartyId: "P3", gives: { P2: [{ type: "cash", amount: 10 }], P3: [] } }, () => 0.3);
  answer = { text: "Priya owes Alex one free landing.", mechanic: "rent_relief" };
  assert.equal((await C.writeCondition(s, s.filings[0])).mechanic, "rent_relief");
  assert.match(system(), /rent_relief/);
  assert.doesNotMatch(system(), /supermajority/, "a cash trade has no vote");
  assert.equal(typeof sent.messages[0].content, "object", "Claude gets a cacheable prompt");
  answer = { ok: true };
  await AI.chatJson({ system: "Be brief.", user: "hi", model: "openai/gpt-6-luna" });
  assert.equal(sent.messages[0].content, "Be brief.\n\nRespond with one JSON object and nothing else.", "other providers get plain text");
  AI.forgetKey();
});
