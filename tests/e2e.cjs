/**
 * Browser smoke test: plays a short game through the real UI in headless Chromium.
 *   npm run test:e2e            (needs Playwright: `npm i --no-save playwright && npx playwright install chromium`)
 *   E2E_SHOTS=dir npm run test:e2e   also saves screenshots
 */
const { spawn } = require("node:child_process");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const PORT = 8000 + Math.floor(Math.random() * 1000);
const shots = process.env.E2E_SHOTS;
/** main.js loads the app with a dynamic import: wait until it has booted. */
const ready = page => page.waitForFunction(() => globalThis.__boardroom || globalThis.__boardroomViewer);

(async () => {
  const server = spawn(process.execPath, [join(__dirname, "..", "server.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 860 } });
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const G = () => page.evaluate(() => globalThis.__boardroom.game);
    const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
    const tap = async selector => { await page.click(selector); await page.waitForTimeout(40); };
    const roll = async (a, b) => {
      await tap('[data-act="toggle-real-dice"]');
      await tap(`[data-act="pick-die"][data-die="0"][data-n="${a}"]`);
      await tap(`[data-act="pick-die"][data-die="1"][data-n="${b}"]`);
      await tap('[data-act="roll-real"]');
    };
    const endTurn = async () => { await tap('[data-act="end-turn"]'); if (await page.locator('#sheet [data-act="end-turn-force"]').count()) await tap('#sheet [data-act="end-turn-force"]'); };

    for (let i = 0; i < 20 && !(await page.goto(`http://localhost:${PORT}/`).then(r => r.ok()).catch(() => false)); i += 1) await new Promise(r => setTimeout(r, 150));
    await ready(page);
    await shot("01-setup");
    for (const [i, name] of ["Sam", "Alex", "Priya", "Jo"].entries()) await page.fill(`[name="setup-name-${i}"]`, name);
    await page.click('[name="setup-regulator"][value="off"] >> xpath=..');
    // Random news would change balances under the assertions below; rulesChecks covers it.
    await page.click('[name="setup-breaking-news"] >> xpath=..');
    await tap('[data-act="start-game"]');
    assert.equal((await G()).players.length, 4);
    assert.equal((await G()).settings.breakingNews, false);

    await roll(1, 2);
    await shot("02-landing");
    await tap('[data-act="buy-landing"]');
    assert.deepEqual((await G()).props.baltic.owners, [{ id: "P1", pct: 100 }]);
    await endTurn();
    await roll(1, 2);
    await tap('[data-act="pay-rent"]');
    assert.equal((await G()).players[1].cash, 1496);
    await endTurn();
    await roll(3, 4);
    await tap('[data-act="card-amount"][data-n="50"]');
    await tap('[data-act="card"][data-type="collect"]');
    assert.equal((await G()).players[2].cash, 1550);
    await endTurn();
    await roll(5, 5); // Jo: doubles → Free Parking? (10) is Jail/just visiting
    await endTurn();
    assert.equal((await G()).round, 2);

    // A trade through the builder, signed, settles two rounds later.
    await tap('[data-act="tab"][data-id="deals"]');
    await tap('.view-head [data-act="open-sheet"][data-sheet="filing"]');
    await tap('#sheet [data-act="asset-type"][data-side="a"][data-type="property"]');
    await tap('#sheet [data-act="asset-add"][data-side="a"]');
    await tap('#sheet [data-act="asset-type"][data-side="b"][data-type="cash"]');
    await page.fill('#sheet [name="add-amount"]', "100");
    await tap('#sheet [data-act="asset-add"][data-side="b"]');
    await shot("03-builder");
    await tap('#sheet [data-act="file"]');
    await tap('[data-act="sign"]');
    assert.equal((await G()).filings[0].status, "scheduled");
    await shot("04-filing");
    await tap('[data-act="tab"][data-id="play"]');
    while ((await G()).round < 4) { if ((await G()).turn.canRoll) await roll(1, 3); await endTurn(); }
    const settled = await G();
    assert.equal(settled.filings[0].status, "settled");
    assert.deepEqual(settled.props.baltic.owners, [{ id: "P2", pct: 100 }]);
    assert.ok(settled.news.length >= 2, "each round writes market headlines");

    for (const tab of ["market", "board", "log"]) { await tap(`[data-act="tab"][data-id="${tab}"]`); await shot(`05-${tab}`); }

    // The offline clerk understands simple table talk; apply is one undo step.
    await tap('#top [data-act="open-sheet"][data-sheet="clerk"]');
    await page.fill('[name="clerk-text"]', "Sam pays Alex two hundred, then Jo collects 50");
    await page.press('[name="clerk-text"]', "Enter");
    await page.waitForTimeout(80);
    await shot("06-clerk");
    const before = (await G()).players.map(p => p.cash);
    await tap('#sheet [data-act="clerk-apply"]');
    const after = (await G()).players.map(p => p.cash);
    assert.deepEqual([after[0] - before[0], after[1] - before[1], after[3] - before[3]], [-200, 200, 50]);
    await tap('#sheet [data-act="close-sheet"].icon');
    await tap('[data-act="undo"]');
    assert.deepEqual((await G()).players.map(p => p.cash), before);

    // A late arrival joins from the player strip, at the end of the turn order.
    await tap('[data-act="tab"][data-id="play"]');
    await tap('.strip [data-sheet="join"]');
    await page.fill('#sheet [name="new-name"]', "Dana");
    await page.press('#sheet [name="new-name"]', "Enter");
    await page.waitForTimeout(40);
    const joined = await G();
    assert.deepEqual(joined.players.map(p => p.name), ["Sam", "Alex", "Priya", "Jo", "Dana"]);
    assert.equal(joined.players[4].cash, 1500);
    assert.equal(await page.locator('.pchip[data-id="P5"]').count(), 1);
    await shot("06b-joined");

    // The game and its undo history survive a reload.
    await page.reload();
    await ready(page);
    assert.equal((await G()).round, 4);
    assert.equal(await page.locator('[data-act="undo"]:not([disabled])').count(), 1);

    // Paying more than you have offers a way to raise cash instead of failing silently.
    await tap('[data-act="tab"][data-id="play"]');
    await tap('[data-act="open-sheet"][data-sheet="transfer"]');
    await page.fill('#sheet [name="amount"]', "99999");
    await tap('#sheet [data-act="transfer"]');
    assert.match(await page.locator("#toast").innerText(), /cannot pay/);
    await tap('#sheet [data-act="close-sheet"].icon');

    // Bankruptcies end the game.
    for (const id of ["P5", "P4", "P3", "P2"]) {
      await page.evaluate(pid => document.querySelector(`.pchip[data-id="${pid}"]`).click(), id);
      await tap('#sheet [data-act="open-sheet"][data-sheet="bankrupt"]');
      await tap('#sheet [data-act="bankrupt"]');
    }
    await shot("07-end");
    assert.equal((await G()).ended.winnerId, "P1");
    assert.match(await page.locator("#view").innerText(), /Sam wins/);

    // A new game: the stepper sets 2 to 8 seats, and a doubles roll cannot skip an open square.
    await tap('[data-act="new-game"]');
    const seats = () => page.locator('[name^="setup-name-"]').count();
    assert.equal(await seats(), 4);
    for (let i = 0; i < 4; i += 1) await tap('[data-act="setup-count"][data-delta="1"]');
    assert.equal(await seats(), 8);
    assert.equal(await page.locator('[data-act="setup-count"][data-delta="1"]').isDisabled(), true);
    for (let i = 0; i < 6; i += 1) await tap('[data-act="setup-count"][data-delta="-1"]');
    assert.equal(await seats(), 2);
    assert.equal(await page.locator('[data-act="setup-count"][data-delta="-1"]').isDisabled(), true);
    await shot("08-two-player-setup");
    await tap('[data-act="start-game"]');
    assert.deepEqual((await G()).players.map(p => p.name), ["Sam", "Alex"]);
    await roll(1, 1); // Community Chest, doubles
    assert.equal(await page.locator('[data-act="roll"]').isDisabled(), true);
    await shot("09-settle-first");
    await tap('[data-act="waive"][data-reason="card read"]');
    assert.equal(await page.locator('[data-act="roll"]').isDisabled(), false);
    await roll(2, 1);
    assert.equal((await G()).players[0].position, 5);
    assert.deepEqual(errors, []);
    await nativeChecks(browser, errors);
    await liveChecks(browser, errors);
    await voiceChecks(browser, errors);
    await rulesChecks(browser, errors);
    assert.deepEqual(errors, []);
    console.log("e2e: ok");
  } finally {
    await browser.close();
    server.kill();
  }
})().catch(error => { console.error(error); process.exit(1); });

/** The Android shell, simulated: a fake Capacitor bridge records what the app asks of the device. */
function fakeBridge(seed) {
  const calls = (window.__calls = []);
  const prefs = { ...(seed || {}) };
  window.__prefs = prefs;
  const quiet = async () => {};
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => "android",
    Plugins: {
      Filesystem: { writeFile: async opts => { calls.push(["writeFile", opts]); return { uri: `file:///data/user/0/app/cache/${opts.path}` }; } },
      Share: { share: async opts => { calls.push(["share", opts]); if (window.__cancelShare) throw new Error("Share canceled"); return { activityType: "drive" }; } },
      Preferences: { get: async ({ key }) => ({ value: prefs[key] ?? null }), set: async ({ key, value }) => { prefs[key] = value; }, remove: async ({ key }) => { delete prefs[key]; } },
      App: { addListener: () => ({ remove: quiet }), minimizeApp: quiet },
      StatusBar: { setStyle: quiet, setBackgroundColor: quiet },
      SplashScreen: { hide: quiet },
      Haptics: { impact: quiet, notification: quiet },
      KeepAwake: { keepAwake: quiet, allowSleep: quiet },
      TextToSpeech: { speak: async opts => { calls.push(["speak", opts.text]); }, stop: quiet },
      SpeechRecognition: fakeRecognizer(calls)
    }
  };
  // The device recognizer: __speech.heard("…") plays one utterance into it, as Android delivers it.
  function fakeRecognizer(log) {
    const listeners = {};
    let listening = false;
    window.__speech = {
      starts: 0,
      heard(text) {
        (listeners.partialResults || []).forEach(fn => fn({ matches: [text] }));
        listening = false;
        (listeners.listeningState || []).forEach(fn => fn({ status: "stopped" }));
      }
    };
    return {
      available: async () => ({ available: true }),
      checkPermissions: async () => ({ speechRecognition: "granted" }),
      requestPermissions: async () => ({ speechRecognition: "granted" }),
      start: async opts => { log.push(["listen", opts.partialResults]); listening = true; window.__speech.starts += 1; },
      stop: async () => { listening = false; },
      isListening: async () => ({ listening }),
      addListener: async (event, fn) => { (listeners[event] = listeners[event] || []).push(fn); return { remove: async () => { listeners[event] = listeners[event].filter(f => f !== fn); } }; }
    };
  }
}

/** A live table: this page hosts, a second browser joins with the link, sees the board, chats, asks the clerk and rolls. */
async function liveChecks(browser, errors) {
  const watch = page => { page.on("pageerror", e => errors.push(e.message)); page.on("console", m => { if (m.type() === "error") errors.push(m.text()); }); return page; };
  const host = watch(await (await browser.newContext({ viewport: { width: 400, height: 860 } })).newPage());
  await host.goto(`http://localhost:${PORT}/`);
  await ready(host);
  for (const [i, name] of ["Sam", "Alex", "Priya"].entries()) await host.fill(`[name="setup-name-${i}"]`, name);
  await host.click('[data-act="setup-count"][data-delta="-1"]');
  await host.click('[data-act="start-game"]');
  await host.click('#top [data-sheet="live"]');
  await host.click('#sheet [data-act="live-start"]');
  await host.waitForFunction(() => globalThis.__boardroom.live.status === "live");
  const { code, link } = await host.evaluate(() => globalThis.__boardroom.live);
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(link, `http://localhost:${PORT}/?join=${code}`);
  await host.keyboard.press("Escape");

  const viewer = watch(await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage());
  await viewer.goto(link);
  await viewer.waitForSelector(".vw-stage .board .sq");
  assert.equal(await viewer.locator(".vw-player").count(), 3, "the viewer sees every player");
  await viewer.fill('#sheet [name="viewer-name"]', "Remote Sam");
  await viewer.click('#sheet .vw-seat[data-id="P1"]');
  await host.waitForFunction(() => globalThis.__boardroom.live.peers.some(p => p.name === "Remote Sam" && p.seat === "P1"));

  // Chat reaches the host as a caption and comes back to every viewer.
  await viewer.click('[data-act="to-clerk"][data-on="0"]');
  await viewer.fill("#vw-text", "hello from afar");
  await viewer.press("#vw-text", "Enter");
  await host.waitForSelector("#heard .caption");
  assert.match(await host.locator("#heard .caption").innerText(), /Sam\s+hello from afar/);
  await viewer.waitForSelector(".f-say");

  // Rolling on your own turn: the host rolls the dice and every screen follows.
  await viewer.click('.vw-turn [data-act="roll"]');
  await host.waitForFunction(() => globalThis.__boardroom.game.turn.rolled);
  const dice = await host.evaluate(() => globalThis.__boardroom.game.turn.dice);
  await viewer.waitForFunction(d => globalThis.__boardroomViewer.game?.turn.dice?.join() === d.join(), dice);

  // A remote clerk request proposes; only the host applies.
  await viewer.click('[data-act="to-clerk"][data-on="1"]');
  await viewer.fill("#vw-text", "Alex pays Priya 75");
  await viewer.press("#vw-text", "Enter");
  await host.waitForSelector('#sheet [data-act="clerk-apply"]');
  assert.equal(await host.evaluate(() => globalThis.__boardroom.game.players[2].cash), 1500, "nothing changes before Apply");
  await host.click('#sheet [data-act="clerk-apply"]');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.game.players[2].cash === 1575);
  await viewer.waitForSelector(".f-clerk");

  // Updates are untrusted: a broken game is ignored, and names are shown as text, never as markup.
  const round = await viewer.evaluate(() => globalThis.__boardroomViewer.game.round);
  await viewer.evaluate(() => globalThis.__boardroomViewer.receive({ t: "state", game: { players: "nope" } }));
  assert.equal(await viewer.evaluate(() => globalThis.__boardroomViewer.game?.round), round);
  await viewer.evaluate(() => {
    const v = globalThis.__boardroomViewer;
    const g = structuredClone(v.game);
    g.players[1].name = '<img src=x onerror="window.__pwned=1">';
    v.receive({ t: "state", game: g, view: { tab: "<b>", sheet: { type: "property", id: "<i>" } } });
    v.receive({ t: "event", kind: "say", name: "<script>", text: "<img src=x onerror=window.__pwned=2>" });
  });
  await viewer.waitForTimeout(150);
  assert.deepEqual(await viewer.evaluate(() => [window.__pwned ?? null, document.querySelectorAll(".vw-body img, .vw-body script").length]), [null, 0]);
  assert.match(await viewer.locator(".vw-players").innerText(), /<img src=x/);
  await host.keyboard.press("Escape");

  // Remote rolls can be switched off.
  await host.click('#top [data-sheet="live"]');
  await host.click('#sheet [data-change="pref-liveRoll"] + span');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.settings.roll === false);

  // Ending the table tells everyone and forgets the room.
  await host.click('#sheet [data-act="live-end"]');
  await host.click('#sheet [data-act="live-end-confirm"]');
  await viewer.waitForSelector(".vw-status.ended");
  assert.equal(await host.evaluate(() => JSON.parse(localStorage.getItem("boardroom-chaos-prefs-v2")).live), null);
  await host.context().close();
  await viewer.context().close();

  // A link without a valid code explains itself.
  const lost = watch(await browser.newPage());
  await lost.goto(`http://localhost:${PORT}/?join=nope`);
  await lost.waitForSelector(".vw-wait h2");
  assert.match(await lost.locator(".vw-wait h2").innerText(), /no valid table code/);
  await lost.close();
}

/** Listening to the table on Android: heard commands become proposals; “clerk, …” and spoken answers apply, undo and dismiss. */
async function voiceChecks(browser, errors) {
  const context = await browser.newContext({ viewport: { width: 400, height: 860 } });
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(fakeBridge, null);
  await page.goto(`http://localhost:${PORT}/`);
  await ready(page);
  await page.fill('[name="setup-name-0"]', "Ann");
  await page.fill('[name="setup-name-1"]', "Ben");
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="start-game"]');
  const cash = () => page.evaluate(() => globalThis.__boardroom.game.players.map(p => p.cash));
  const spoken = () => page.evaluate(() => window.__calls.filter(c => c[0] === "speak").map(c => c[1]));
  const hear = async text => {
    await page.waitForFunction(() => window.__speech.starts > 0);
    await page.evaluate(t => window.__speech.heard(t), text);
  };

  await page.click('#top [data-sheet="clerk"]');
  await page.click('#sheet [data-change="listen-switch"] + span');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === "listen" && c[1] === true));

  await hear("Ann pays Ben 50");
  await page.waitForSelector("#sheet .heard-item");
  assert.deepEqual(await cash(), [1500, 1500], "heard is only proposed");
  await hear("clerk, apply");
  await page.waitForFunction(() => globalThis.__boardroom.game.players[0].cash === 1450);
  await page.waitForFunction(() => window.__calls.some(c => c[0] === "speak" && c[1] === "Done."));
  await hear("okay clerk undo");
  await page.waitForFunction(() => globalThis.__boardroom.game.players[0].cash === 1500);

  // Asking the clerk by voice: it answers aloud and takes a plain "yes".
  await hear("clerk, Ben goes to jail");
  await page.waitForFunction(() => window.__calls.some(c => c[0] === "speak" && /Shall I apply it\?/.test(c[1])));
  await hear("yes");
  await page.waitForFunction(() => globalThis.__boardroom.game.players[1].inJail);
  assert.ok((await spoken()).some(t => t === "Undone."));

  // Turning listening off stops the recognizer.
  await page.click('#sheet [data-change="listen-switch"] + span');
  await page.waitForFunction(() => !document.querySelector('#top .clerk-btn')?.dataset.listen || document.querySelector('#top .clerk-btn').dataset.listen === "idle");
  await context.close();
}

async function nativeChecks(browser, errors) {
  const open = async seed => {
    const context = await browser.newContext({ viewport: { width: 400, height: 860 } });
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.addInitScript(fakeBridge, seed);
    await page.goto(`http://localhost:${PORT}/`);
    await ready(page);
    return { context, page };
  };
  const { context, page } = await open(null);
  assert.equal(await page.locator("#import-file").getAttribute("accept"), null, "Android's picker must not grey out saved games");
  await page.fill('[name="setup-name-0"]', "Ann");
  await page.fill('[name="setup-name-1"]', "Ben");
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="start-game"]');
  await page.click('#top [data-sheet="settings"]');
  await page.click('#sheet [data-act="export"]');
  await page.waitForTimeout(100);
  const calls = await page.evaluate(() => window.__calls);
  const [write, share] = calls;
  assert.equal(write[0], "writeFile");
  assert.deepEqual([write[1].path, write[1].directory, write[1].encoding], ["boardroom-chaos-round-1.json", "CACHE", "utf8"]);
  assert.deepEqual(JSON.parse(write[1].data).players.map(p => p.name), ["Ann", "Ben"]);
  assert.deepEqual([share[0], share[1].url], ["share", "file:///data/user/0/app/cache/boardroom-chaos-round-1.json"]);
  assert.equal(await page.locator("#toast .toast").count(), 0, "a successful share needs no toast");
  await page.evaluate(() => { window.__cancelShare = true; });
  await page.click('#sheet [data-act="export"]');
  await page.waitForTimeout(100);
  assert.equal(await page.locator("#toast .toast").count(), 0, "cancelling the share sheet is not an error");
  await page.waitForTimeout(500);
  const mirrored = await page.evaluate(() => window.__prefs["boardroom-chaos-game-v2"]);
  assert.ok(mirrored, "the game is mirrored to native Preferences");
  await context.close();
  // A wiped WebView restores the game from the native mirror.
  const restored = await open({ "boardroom-chaos-game-v2": mirrored });
  await restored.page.waitForTimeout(200);
  assert.deepEqual(await restored.page.evaluate(() => globalThis.__boardroom.game?.players.map(p => p.name)), ["Ann", "Ben"]);
  assert.match(await restored.page.locator("#view").innerText(), /Ann's turn/);
  await restored.context.close();
}

/** The 2.3 rules through the UI: the jackpot tax, buying new shares at the market price, and breaking news. */
async function rulesChecks(browser, errors) {
  const page = await browser.newPage({ viewport: { width: 400, height: 860 } });
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  const G = () => page.evaluate(() => globalThis.__boardroom.game);
  await page.goto(`http://localhost:${PORT}/`);
  await ready(page);
  assert.equal(await page.locator('[name="setup-jackpot-tax"]').isChecked(), true, "new games tax the jackpot");
  assert.equal(await page.locator('[name="setup-breaking-news"]').isChecked(), true, "and run breaking news");
  await page.fill('[name="setup-name-0"]', "Ann");
  await page.fill('[name="setup-name-1"]', "Ben");
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="start-game"]');
  assert.deepEqual([(await G()).settings.jackpotTax, (await G()).settings.breakingNews], [true, true]);

  // $500 in the pot nets $310 after the jackpot tax.
  await page.click('#top [data-act="open-sheet"][data-sheet="clerk"]');
  await page.fill('[name="clerk-text"]', "Ann pays free parking 500, then Ann moves to free parking");
  await page.press('[name="clerk-text"]', "Enter");
  await page.waitForTimeout(80);
  await page.click('#sheet [data-act="clerk-apply"]');
  await page.click('#sheet [data-act="close-sheet"].icon');
  assert.equal((await G()).pot, 500);
  assert.match(await page.locator(".landing").innerText(), /Collect \$310[\s\S]*less \$190 jackpot tax/);
  await page.click('[data-act="collect-pot"]');
  let g = await G();
  assert.deepEqual([g.players[0].cash, g.pot], [1310, 0]);

  // Buying $150 of Ben's stock at $15.00 a share: 10 shares, $150 to Ben.
  await page.click('[data-act="tab"][data-id="market"]');
  await page.click('.stock[data-id="P2"]');
  await page.fill('#sheet [name="budget"]', "150");
  assert.match(await page.locator("#share-preview").innerText(), /10 shares at \$15\.00 = \$150, paid to Ben/);
  await page.click('#sheet [data-act="buy-shares"]');
  g = await G();
  assert.deepEqual([g.stocks.P2.holdings.P1, g.players[0].cash, g.players[1].cash], [10, 1160, 1650]);
  assert.match(await page.locator("#sheet").innerText(), /Ann\s+10 sh/, "the sheet stays open with the new holding");
  await page.click('#sheet [data-act="close-sheet"].icon');

  // A story on demand breaks on the Play tab; the rules can be switched off mid-game.
  await page.click('#top [data-sheet="settings"]');
  await page.click('#sheet [data-act="run-news"]');
  await page.click('[data-act="tab"][data-id="play"]');
  g = await G();
  assert.equal(g.events.length, 1);
  assert.ok(g.ledger.some(e => e.type === "breaking" && e.text.startsWith("BREAKING: ")));
  assert.equal(await page.locator(".breaking").count(), 1, "the story is on the Play tab");
  await page.click('#top [data-sheet="settings"]');
  await page.click('#sheet [data-rule="jackpotTax"] >> xpath=..');
  assert.equal((await G()).settings.jackpotTax, false);
  assert.match((await G()).ledger.at(-1).text, /Jackpot tax is now off/);
  await page.context().close();
}
