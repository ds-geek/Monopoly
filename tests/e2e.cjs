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
    assert.equal(await page.locator('[data-act="draw-card"]').count(), 1, "the app offers its own shuffled deck");
    await tap('[data-act="card-mode"]'); // the table drew a physical card instead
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
    if (!(await page.locator('[data-act="waive"][data-reason="card read"]').isVisible())) await tap('[data-act="card-mode"]');
    await tap('[data-act="waive"][data-reason="card read"]');
    assert.equal(await page.locator('[data-act="roll"]').isDisabled(), false);
    await roll(2, 1);
    assert.equal((await G()).players[0].position, 5);
    assert.deepEqual(errors, []);
    await nativeChecks(browser, errors);
    await liveChecks(browser, errors);
    await voiceChecks(browser, errors);
    await rulesChecks(browser, errors);
    await botChecks(browser, errors);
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
      TextToSpeech: { speak: async opts => { calls.push(["speak", opts.text, opts.lang]); }, stop: quiet },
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
      start: async opts => { log.push(["listen", opts.partialResults, opts.language]); listening = true; window.__speech.starts += 1; },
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
  const H = () => host.evaluate(() => globalThis.__boardroom.game);
  await host.goto(`http://localhost:${PORT}/`);
  await ready(host);
  for (const [i, name] of ["Sam", "Alex", "Priya"].entries()) await host.fill(`[name="setup-name-${i}"]`, name);
  await host.click('[data-act="setup-count"][data-delta="-1"]');
  // The host goes live before the game starts, so players can add themselves to the setup (R-30).
  await host.click('#top [data-sheet="live"]');
  await host.click('#sheet [data-act="live-start"]');
  await host.waitForFunction(() => globalThis.__boardroom.live.status === "live");
  const { code, link } = await host.evaluate(() => globalThis.__boardroom.live);
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(link, `http://localhost:${PORT}/?join=${code}`);
  await host.keyboard.press("Escape");

  // A first visit before the game: the welcome adds the player's name to the host's setup.
  const viewer = watch(await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage());
  const V = fn => viewer.evaluate(fn);
  await viewer.goto(link);
  await viewer.waitForSelector('#sheet [name="join-name"]');
  await viewer.fill('#sheet [name="join-name"]', "Sam");
  await viewer.click('#sheet [data-act="join"]');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.joined === "Sam");
  await host.waitForSelector(".chip.joined");
  await viewer.click('#sheet [data-act="welcome-step"][data-step="voice"]');
  // The player says which language they speak: the table's (English here) unless they pick another.
  assert.equal(await viewer.locator('#sheet [data-act="my-language"]').count(), 4);
  assert.match(await viewer.locator('#sheet [data-act="my-language"].on').innerText(), /Like the table \(English\)/);
  const viewerStore = () => viewer.evaluate(() => JSON.parse(localStorage.getItem("boardroom-chaos-viewer-v1") || "{}"));
  await viewer.click('#sheet [data-act="my-language"][data-id="hi"]');
  assert.equal((await viewerStore()).language, "hi");
  await viewer.click('#sheet [data-act="my-language"][data-id=""]');
  assert.equal("language" in (await viewerStore()), false);
  await viewer.click('#sheet [data-act="welcome-step"][data-step="tour"]');
  assert.match(await viewer.locator("#sheet").innerText(), /Your turn[\s\S]*Me[\s\S]*Market[\s\S]*Deals/);
  await viewer.click('#sheet [data-act="welcome-done"]');
  // Starting the game lets that device straight into its seat, with a token it keeps for a reload.
  await host.click('[data-act="start-game"]');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.grant?.seat === "P1");
  await host.waitForFunction(() => globalThis.__boardroom.live.peers.some(p => p.name === "Sam" && p.seat === "P1"));
  assert.equal(await viewer.locator(".vw-stage .board .sq").count() > 0, true);
  assert.equal(await viewer.locator(".vw-player").count(), 3, "the player screen shows every player");
  assert.equal(await viewer.locator("#sheet .sheet").count(), 0, "no seat picker: the host already let this device in");

  // Chat reaches the host as a caption and comes back to every screen.
  await viewer.click('[data-act="to-clerk"][data-on="0"]');
  await viewer.fill("#vw-text", "hello from afar");
  await viewer.press("#vw-text", "Enter");
  await host.waitForSelector("#heard .caption");
  assert.match(await host.locator("#heard .caption").innerText(), /Sam\s+hello from afar/);

  // The table's language (Settings → Voice) reaches the players' devices.
  await host.click('#top [data-sheet="settings"]');
  await host.selectOption('#sheet [data-change="pref-language"]', "mixed");
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.settings.language === "mixed");
  await host.selectOption('#sheet [data-change="pref-language"]', "en");
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.settings.language === "en");
  await host.keyboard.press("Escape");
  await viewer.waitForSelector(".f-say");

  // Rolling on your own turn: the host's device rolls and every screen follows.
  await viewer.click('.vw-turn [data-act="roll"]');
  await host.waitForFunction(() => globalThis.__boardroom.game.turn.rolled);
  const dice = (await H()).turn.dice;
  await viewer.waitForFunction(d => globalThis.__boardroomViewer.game?.turn.dice?.join() === d.join(), dice);
  assert.match(await host.locator('#top [data-act="undo"]').getAttribute("aria-label"), /Undo: Sam rolls.*\(own device\)/);
  // The host can undo a device's move like any other.
  await host.click('#top [data-act="undo"]');
  await viewer.waitForFunction(() => !globalThis.__boardroomViewer.game.turn.rolled);
  // Real dice, entered on the player's own screen: 1 + 2 lands on Baltic Avenue, which they buy themselves.
  // Where devices roll the app's dice, dice typed in wait for the host, who can see the real ones.
  await viewer.click('.vw-turn [data-act="toggle-real-dice"]');
  await viewer.click('.vw-turn [data-act="pick-die"][data-die="0"][data-n="1"]');
  await viewer.click('.vw-turn [data-act="pick-die"][data-die="1"][data-n="2"]');
  await viewer.click('.vw-turn [data-act="roll-real"]');
  await host.waitForSelector('#heard [data-act="remote-apply"]');
  assert.match(await host.locator("#heard").innerText(), /Sam rolls 1 and 2[\s\S]*dice typed in/i);
  assert.equal((await H()).turn.rolled, false, "nothing moves before the host applies it");
  await host.click('#heard [data-act="remote-apply"]');
  await viewer.waitForSelector('.vw-turn [data-act="buy-landing"]');
  assert.equal(await viewer.locator('.vw-turn [data-sheet="auction"], .vw-turn [data-reason="rent waived"]').count(), 0, "the bank's auction and waivers stay with the host");
  await viewer.click('.vw-turn [data-act="buy-landing"]');
  await host.waitForFunction(() => globalThis.__boardroom.game.props.baltic.owners[0]?.id === "P1");
  assert.equal((await H()).players[0].cash, 1440);
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.moves.length === 0 && globalThis.__boardroomViewer.game.props.baltic.owners[0]?.id === "P1");

  // Their own account: cash, deeds and shares, on the Me tab.
  await viewer.click('#vw-tabs [data-act="panel"][data-id="me"]');
  assert.match(await viewer.locator("#vw-panel").innerText(), /\$1,440[\s\S]*Your deeds \(1\)[\s\S]*Baltic Avenue/i);
  // Buying shares at market from the device: the preview is the same as the host's.
  await viewer.click('#vw-tabs [data-act="panel"][data-id="market"]');
  await viewer.click('#vw-panel .vw-stock[data-id="P2"]');
  await viewer.fill('#sheet [name="budget"]', "100");
  assert.match(await viewer.locator("#share-preview").innerText(), /shares at \$[\d.]+ average = \$\d+/);
  await viewer.click('#sheet [data-act="v-buy"]');
  await host.waitForFunction(() => (globalThis.__boardroom.game.stocks.P2.holdings.P1 || 0) > 0);
  await viewer.keyboard.press("Escape");

  // A remote clerk request proposes; only the host applies.
  await viewer.click('[data-act="to-clerk"][data-on="1"]');
  await viewer.fill("#vw-text", "Alex pays Priya 75");
  await viewer.press("#vw-text", "Enter");
  await host.waitForSelector('#sheet [data-act="clerk-apply"]');
  assert.equal((await H()).players[2].cash, 1500, "nothing changes before Apply");
  await host.click('#sheet [data-act="clerk-apply"]');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.game.players[2].cash === 1575);
  await viewer.click('#vw-tabs [data-act="panel"][data-id="feed"]');
  await viewer.waitForSelector(".f-clerk");
  await host.keyboard.press("Escape");

  // Updates are untrusted: a broken game is ignored, and names are shown as text, never as markup.
  const round = await V(() => globalThis.__boardroomViewer.game.round);
  await V(() => globalThis.__boardroomViewer.receive({ t: "state", game: { players: "nope" } }));
  assert.equal(await V(() => globalThis.__boardroomViewer.game?.round), round);
  await V(() => {
    const v = globalThis.__boardroomViewer;
    const g = structuredClone(v.game);
    g.players[1].name = '<img src=x onerror="window.__pwned=1">';
    v.receive({ t: "state", game: g, view: { tab: "<b>", sheet: { type: "property", id: "<i>" } }, settings: { devices: true } });
    v.receive({ t: "event", kind: "say", name: "<script>", text: "<img src=x onerror=window.__pwned=2>" });
  });
  await viewer.waitForTimeout(150);
  assert.deepEqual(await V(() => [window.__pwned ?? null, document.querySelectorAll(".vw-body img, .vw-body script").length]), [null, 0]);
  assert.match(await viewer.locator(".vw-players").innerText(), /<img src=x/);

  // Ask-first moves: the host approves each one from the tray.
  await host.click('#top [data-sheet="live"]');
  await host.selectOption('#sheet [data-change="pref-liveMoves"]', "ask");
  await host.keyboard.press("Escape");
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.settings.moves === "ask");
  await viewer.click('.vw-turn [data-act="end-turn"]');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.moves.some(m => m.waiting));
  await host.waitForSelector('#heard [data-act="remote-apply"]');
  assert.match(await host.locator("#heard").innerText(), /Sam's device[\s\S]*ends the turn/i);
  assert.equal((await H()).turn.playerId, "P1", "nothing happens before Apply");
  await host.click('#heard [data-act="remote-apply"]');
  await host.waitForFunction(() => globalThis.__boardroom.game.turn.playerId === "P2");
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.moves.length === 0);
  await host.click('#top [data-sheet="live"]');
  await host.selectOption('#sheet [data-change="pref-liveMoves"]', "apply");
  await host.keyboard.press("Escape");

  // A sealed bid from the player's own screen: Alex sells Boardwalk at a silent auction.
  await host.click('#top [data-act="open-sheet"][data-sheet="clerk"]');
  await host.fill('[name="clerk-text"]', "Alex moves to boardwalk");
  await host.press('[name="clerk-text"]', "Enter");
  await host.waitForTimeout(80);
  await host.click('#sheet [data-act="clerk-apply"]');
  await host.click('#sheet [data-act="close-sheet"].icon');
  await host.click('[data-act="tab"][data-id="play"]');
  await host.click('[data-act="buy-landing"]');
  await host.click('[data-act="tab"][data-id="board"]');
  if (await host.locator('[data-act="board-mode"][data-id="deeds"]:not(.on)').count()) await host.click('[data-act="board-mode"][data-id="deeds"]');
  await host.click('.deed-row[data-id="boardwalk"]');
  await host.click('#sheet [data-act="open-sheet"][data-sheet="sell"]');
  await host.click('#sheet [name="auction-mode"][value="silent"] >> xpath=..');
  await host.click('#sheet [data-act="open-auction"]');
  const auction = (await H()).auctions.find(a => a.status === "open");
  assert.equal(auction.mode, "silent");
  await viewer.click('#vw-tabs [data-act="panel"][data-id="deals"]');
  await viewer.click(`#vw-panel [data-act="open-sheet"][data-sheet="bid"][data-id="${auction.id}"]`);
  await viewer.fill('#sheet [name="sealed"]', "250");
  await viewer.click('#sheet [data-act="sealed-bid"]');
  await host.waitForFunction(id => globalThis.__boardroom.game.auctions.find(a => a.id === id).bids.some(b => b.playerId === "P1" && b.amount === 250), auction.id);
  await viewer.waitForFunction(id => globalThis.__boardroomViewer.game.auctions.find(a => a.id === id).bids.length === 1, auction.id);
  assert.deepEqual(await V(() => globalThis.__boardroomViewer.game.auctions.find(a => a.status === "open").bids.map(b => [b.playerId, b.amount, b.hidden])), [["P1", 1, true]], "nobody sees a sealed amount, not even on the relay");
  assert.doesNotMatch(await viewer.locator("#vw-panel").innerText(), /\$250/);
  const before = (await H()).players.map(p => p.cash);
  await host.click('[data-act="tab"][data-id="deals"]');
  await host.click(`#auction-${auction.id} [data-act="close-auction"]`);
  await host.click('#sheet [data-act="close-auction-force"]');
  const after = await H();
  assert.deepEqual([after.props.boardwalk.owners[0].id, after.players[0].cash, after.players[1].cash], ["P1", before[0] - 250, before[1] + 200]);

  // Sam sells Baltic Avenue at a public auction from the device; Alex bids on the host; Sam closes it.
  await viewer.click('#vw-tabs [data-act="panel"][data-id="me"]');
  await viewer.click('#vw-panel .deed-row[data-id="baltic"]');
  await viewer.click('#sheet [data-act="open-sheet"][data-sheet="sell"]');
  await viewer.click('#sheet [data-act="v-auction"]');
  await host.waitForFunction(() => globalThis.__boardroom.game.auctions.some(a => a.status === "open" && a.propertyId === "baltic"));
  const pub = (await H()).auctions.find(a => a.status === "open" && a.propertyId === "baltic");
  assert.deepEqual([pub.mode, pub.sellerId], ["public", "P1"]);
  await host.selectOption(`[name="bidder-${pub.id}"]`, "P2");
  await host.fill(`[name="bid-amount-${pub.id}"]`, "90");
  await host.click(`#auction-${pub.id} [data-act="bid"]`);
  await viewer.waitForFunction(id => globalThis.__boardroomViewer.game.auctions.find(a => a.id === id)?.bids.length === 1, pub.id);
  assert.match(await viewer.locator(`#vw-panel #auction-${pub.id}`).innerText(), /Bid to beat: \$90 by Alex/);
  await viewer.click(`#vw-panel #auction-${pub.id} [data-act="close-auction"]`);
  await viewer.click('#sheet [data-act="close-auction-force"]');
  await host.waitForFunction(() => globalThis.__boardroom.game.props.baltic.owners[0]?.id === "P2");
  assert.match((await H()).ledger.at(-1).text, /Alex won Baltic Avenue for \$90 at a public auction/);

  // A second device asks for a seat in the middle of the game: the host lets it in from the tray.
  const second = watch(await (await browser.newContext({ viewport: { width: 400, height: 820 } })).newPage());
  await second.goto(link);
  await second.waitForSelector('#sheet .vw-seat[data-id="P3"]');
  await second.fill('#sheet [name="viewer-name"]', "Remote Priya");
  await second.click('#sheet .vw-seat[data-id="P3"]');
  await second.waitForFunction(() => globalThis.__boardroomViewer.claim === "P3");
  await host.keyboard.press("Escape");
  await host.waitForSelector('#heard [data-act="remote-allow"]');
  assert.match(await host.locator("#heard").innerText(), /Remote Priya's device asks to play Priya/);
  await host.click('#heard [data-act="remote-allow"]');
  await second.waitForFunction(() => globalThis.__boardroomViewer.grant?.seat === "P3");
  // Removing the device takes the seat back: its token stops working.
  const secondId = await second.evaluate(() => globalThis.__boardroomViewer.me);
  await host.click('#top [data-sheet="live"]');
  assert.match(await host.locator("#sheet").innerText(), /Remote Priya\s+plays Priya/);
  await host.click(`#sheet [data-act="live-kick"][data-id="${secondId}"]`);
  await second.waitForSelector(".vw-status.failed");
  assert.equal(await host.evaluate(() => JSON.parse(localStorage.getItem("boardroom-chaos-prefs-v2")).seatTokens.tokens.P3 ?? null), null);
  await second.context().close();

  // Remote rolls can be switched off.
  await host.click('#sheet [data-change="pref-liveRoll"] + span');
  await viewer.waitForFunction(() => globalThis.__boardroomViewer.settings.roll === false);

  // Handing Sam's seat to the AI (R-31) lets Sam's device go, and nobody can claim the seat while the AI plays it.
  await host.keyboard.press("Escape");
  await host.click('[data-act="tab"][data-id="play"]');
  await host.click('.pchip[data-id="P1"]');
  await host.click('#sheet [data-act="bot-seat"][data-level="normal"]');
  await viewer.waitForFunction(() => !globalThis.__boardroomViewer.grant && !globalThis.__boardroomViewer.seat);
  assert.match(await viewer.evaluate(() => globalThis.__boardroomViewer.toast || ""), /handed this seat to the app's AI/);
  assert.equal(await host.evaluate(() => JSON.parse(localStorage.getItem("boardroom-chaos-prefs-v2")).seatTokens.tokens.P1 ?? null), null, "its token no longer works");
  await viewer.click('[data-act="who"]');
  await viewer.waitForSelector('#sheet .vw-seat[data-id="P1"][disabled]');
  assert.match(await viewer.locator('#sheet .vw-seat[data-id="P1"]').innerText(), /played by the app's AI/);
  await viewer.keyboard.press("Escape");
  await host.click('#sheet [data-act="close-sheet"].icon');
  await host.click('#top [data-act="bots-pause"]');
  await host.click('#top [data-sheet="live"]');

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
  assert.ok((await page.evaluate(() => window.__calls)).filter(c => c[0] === "listen").every(c => c[2] === "en-US"), "an English table listens in English");

  // A Hinglish table listens in Hindi (India), follows Hinglish in either script offline, and answers in Hindi.
  await page.keyboard.press("Escape");
  await page.click('#top [data-sheet="settings"]');
  await page.selectOption('#sheet [data-change="pref-language"]', "mixed");
  await page.keyboard.press("Escape");
  await page.click('#top [data-sheet="clerk"]');
  await page.click('#sheet [data-change="listen-switch"] + span');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === "listen" && c[1] === true && c[2] === "hi-IN"));
  await hear("Ann ने Ben को साठ दिए");
  await page.waitForSelector("#sheet .heard-item");
  assert.deepEqual(await cash(), [1500, 1500]);
  await hear("क्लर्क, हाँ");
  await page.waitForFunction(() => globalThis.__boardroom.game.players[0].cash === 1440);
  await page.waitForFunction(() => window.__calls.some(c => c[0] === "speak" && c[1] === "हो गया।" && c[2] === "hi-IN"), null, { timeout: 5000 });
  await hear("clerk, wapas lo");
  await page.waitForFunction(() => globalThis.__boardroom.game.players[0].cash === 1500);
  if (!(await page.locator('#sheet [data-change="listen-switch"]').count())) await page.click('#top [data-sheet="clerk"]'); // undo closes the sheet
  await page.click('#sheet [data-change="listen-switch"] + span');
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

/** The 2.3 and 2.4 rules through the UI: the jackpot tax, the stock exchange, auctions, card decks and breaking news. */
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

  // $150 of Ben's stock at $15.00: each share lifts the price 0.5%, so 9 new shares at $15.34 average, $138 to Ben.
  await page.click('[data-act="tab"][data-id="market"]');
  await page.click('.stock[data-id="P2"]');
  await page.fill('#sheet [name="budget"]', "150");
  assert.match(await page.locator("#share-preview").innerText(), /9 shares at \$15\.34 average = \$138 \(9 new, paid to Ben\)\. BEN moves \$15\.00 → \$15\.68\. The other \$12 stays with the buyer/);
  await page.click('#sheet [data-act="buy-shares"]');
  g = await G();
  assert.deepEqual([g.stocks.P2.holdings.P1, g.players[0].cash, g.players[1].cash, g.stocks.P2.price], [9, 1172, 1638, 15.68]);
  assert.match(await page.locator("#sheet").innerText(), /Ann\s+9 sh/, "the sheet stays open with the new holding");
  assert.match(await page.locator("#sheet").innerText(), /why this price[\s\S]*book value[\s\S]*fair value now/i);

  // Selling 4 back to the exchange: the order presses the price down and the bank keeps a 1% fee.
  await page.fill('#sheet [name="sell-qty"]', "4");
  assert.match(await page.locator("#sell-preview").innerText(), /4 shares at \$15\.53 average = \$62, less the \$1 fee: \$61 to Ann\. BEN moves \$15\.68 → \$15\.37/);
  await page.click('#sheet [data-act="sell-shares"]');
  g = await G();
  assert.deepEqual([g.stocks.P2.holdings.P1, g.stocks.P2.holdings.BANK, g.players[0].cash, g.stocks.P2.outstanding], [5, 4, 1233, 109]);
  assert.match(await page.locator("#sheet").innerText(), /The exchange\s+for sale\s+4 sh/);
  // The next buyer takes the exchange's shares first, paid to the bank.
  await page.fill('#sheet [name="budget"]', "50");
  assert.match(await page.locator("#share-preview").innerText(), /3 shares at \$15\.49 average = \$46 \(3 from the exchange, paid to the bank\)/);
  await page.click('#sheet [data-act="close-sheet"].icon');
  assert.match(await page.locator(".stock[data-id=\"P2\"]").innerText(), /4 for sale/);

  // Auctions (R-29). Ann buys Boardwalk, then sells it at a public auction: the bank keeps 5%.
  const clerk = async text => {
    await page.click('#top [data-act="open-sheet"][data-sheet="clerk"]');
    await page.fill('[name="clerk-text"]', text);
    await page.press('[name="clerk-text"]', "Enter");
    await page.waitForTimeout(80);
    await page.click('#sheet [data-act="clerk-apply"]');
    await page.click('#sheet [data-act="close-sheet"].icon');
  };
  const deed = async id => {
    await page.click('[data-act="tab"][data-id="board"]');
    if (await page.locator('[data-act="board-mode"][data-id="deeds"]:not(.on)').count()) await page.click('[data-act="board-mode"][data-id="deeds"]');
    await page.click(`.deed-row[data-id="${id}"]`);
  };
  await clerk("Ann moves to boardwalk");
  await page.click('[data-act="tab"][data-id="play"]');
  await page.click('[data-act="buy-landing"]');
  assert.equal((await G()).players[0].cash, 833);
  await deed("boardwalk");
  await page.click('#sheet [data-act="open-sheet"][data-sheet="sell"]');
  assert.match(await page.locator("#sheet").innerText(), /Public auction[\s\S]*5%[\s\S]*Silent auction[\s\S]*20%/);
  await page.click('#sheet [data-act="open-auction"]');
  g = await G();
  assert.equal(g.auctions[0].status, "open");
  const aucId = g.auctions[0].id;
  await page.click('[data-act="tab"][data-id="deals"]');
  assert.match(await page.locator(`#auction-${aucId}`).innerText(), /Ann's public auction · the bank keeps 5%[\s\S]*No bids yet/);
  await page.fill(`[name="bid-amount-${aucId}"]`, "300");
  await page.click(`#auction-${aucId} [data-act="bid"]`);
  assert.match(await page.locator(`#auction-${aucId}`).innerText(), /Bid to beat: \$300 by Ben/);
  await page.click(`#auction-${aucId} [data-act="close-auction"]`);
  await page.click('#sheet [data-act="close-auction-force"]');
  g = await G();
  assert.deepEqual([g.props.boardwalk.owners, g.players[0].cash, g.players[1].cash], [[{ id: "P2", pct: 100 }], 833 + 300 - 15, 1638 - 300]);
  assert.match(g.ledger.at(-1).text, /Ben won Boardwalk for \$300 at a public auction\. The bank kept \$15 \(5%\), so Ann nets \$285\./);

  // A silent auction: the bid is typed in private and its amount never shows until the close.
  await deed("boardwalk");
  await page.click('#sheet [data-act="open-sheet"][data-sheet="sell"]');
  await page.click('#sheet [name="auction-mode"][value="silent"] >> xpath=..');
  await page.fill('#sheet [name="reserve"]', "200");
  await page.click('#sheet [data-act="open-auction"]');
  g = await G();
  const silentId = g.auctions.find(a => a.status === "open").id;
  assert.equal(g.auctions.find(a => a.id === silentId).mode, "silent");
  await page.click('[data-act="tab"][data-id="deals"]');
  await page.click(`#auction-${silentId} [data-act="open-sheet"][data-sheet="bid"]`);
  assert.equal(await page.locator('#sheet [name="sealed"]').getAttribute("type"), "password");
  await page.fill('#sheet [name="sealed"]', "260");
  await page.click('#sheet [data-act="sealed-bid"]');
  const card = await page.locator(`#auction-${silentId}`).innerText();
  assert.match(card, /Sealed bids from Ann/);
  assert.doesNotMatch(card, /260/, "a sealed amount never shows on the table");
  assert.doesNotMatch((await G()).ledger.at(-1).text, /260/);
  await page.click(`#auction-${silentId} [data-act="close-auction"]`);
  await page.click('#sheet [data-act="close-auction-force"]');
  g = await G();
  assert.deepEqual([g.props.boardwalk.owners, g.players[0].cash, g.players[1].cash], [[{ id: "P1", pct: 100 }], 1118 - 260, 1338 + 260 - 52]);
  assert.match(g.ledger.at(-1).text, /Ann won Boardwalk for \$260 at a silent auction\. The bank kept \$52 \(20%\), so Ben nets \$208\. Sealed bids: Ann \$260\./);

  // Free Parking takes half of each fee by default; Settings can change the share mid-game.
  await page.click('#top [data-sheet="settings"]');
  assert.equal(await page.locator('#sheet [data-change="pot-share"]').inputValue(), "0.5");
  await page.selectOption('#sheet [data-change="pot-share"]', "0.25");
  assert.equal((await G()).settings.potShare, 0.25);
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
  await page.click('#sheet [data-act="close-sheet"].icon');

  // The app's shuffled deck: the drawn card stays face up for the rest of the turn.
  await clerk("Ann moves to community chest");
  await page.click('[data-act="tab"][data-id="play"]');
  await page.click('[data-act="draw-card"]');
  g = await G();
  assert.equal(g.turn.lastCard.deck, "chest");
  assert.equal(g.decks.chest.next, 1);
  assert.match(await page.locator(".drawn-card").innerText(), /community chest/i);
  assert.ok(g.ledger.some(e => e.type === "card_drawn" && e.text.startsWith("Ann drew Community Chest: ")));
  await page.context().close();
}

/** AI players (R-31): seats the app plays at setup, a bank auction they bid in, paced turns, pause, and handing seats over. */
async function botChecks(browser, errors) {
  const page = await browser.newPage({ viewport: { width: 400, height: 860 } });
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  const G = () => page.evaluate(() => globalThis.__boardroom.game);
  const shot = async name => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
  const until = (fn, arg, ms = 30_000) => page.waitForFunction(fn, arg, { timeout: ms, polling: 100 });
  await page.goto(`http://localhost:${PORT}/`);
  await ready(page);

  // Fast pace, from the settings sheet before the game.
  await page.click('#top [data-act="open-sheet"][data-sheet="settings"]');
  await page.selectOption('#sheet select[data-change="pref-botSpeed"]', "fast");
  await page.click('#sheet [data-act="close-sheet"].icon');

  // Three seats: Sam, an AI at the default level, and a hard one; the AI rows take a name of their own.
  await page.fill('[name="setup-name-0"]', "Sam");
  await page.click('[data-act="setup-count"][data-delta="-1"]');
  await page.click('[data-act="setup-bot"][data-index="1"]');
  await page.click('[data-act="setup-bot"][data-index="2"]');
  await page.selectOption('[name="setup-bot-level-2"]', "hard");
  assert.equal(await page.locator('[name="setup-name-1"]').getAttribute("placeholder"), "Byte Buffett");
  assert.match(await page.locator(".setup").innerText(), /The app plays 2 AI seats/);
  await page.click('[name="setup-regulator"][value="off"] >> xpath=..');
  await page.click('[name="setup-breaking-news"] >> xpath=..');
  await shot("20-bot-setup");
  await page.click('[data-act="start-game"]');
  let g = await G();
  assert.deepEqual(g.players.map(p => [p.name, p.bot?.level || null]), [["Sam", null], ["Byte Buffett", "normal"], ["Chip Carnegie", "hard"]]);
  assert.equal(await page.locator('.pchip[data-id="P2"] .ico').count(), 1, "AI seats show a robot in the strip");
  assert.equal(await page.locator('#top [data-act="bots-pause"]').count(), 1);

  // Sam passes on Baltic and the bank auctions it in the app: the AI players bid, and it closes on its own.
  await page.click('[data-act="toggle-real-dice"]');
  await page.click('[data-act="pick-die"][data-die="0"][data-n="1"]');
  await page.click('[data-act="pick-die"][data-die="1"][data-n="2"]');
  await page.click('[data-act="roll-real"]');
  await page.click('.landing [data-act="open-sheet"][data-sheet="auction"]');
  await page.click('#sheet [data-act="bank-auction"]');
  g = await G();
  assert.equal(g.auctions[0].sellerId, "BANK");
  assert.equal(g.turn.landing.kind, "buy");
  assert.equal(g.turn.landing.done, true);
  await until(() => globalThis.__boardroom.game.auctions[0].bids.length >= 1, null, 10_000);
  await shot("21-bank-auction");
  assert.match(await page.locator(".auction").first().innerText(), /The bank's public auction · list price \$60 · no fee/);
  await until(() => globalThis.__boardroom.game.auctions[0].status !== "open", null, 20_000);
  g = await G();
  assert.equal(g.auctions[0].status, "sold");
  assert.ok(["P2", "P3"].includes(g.auctions[0].winnerId));
  assert.deepEqual(g.props.baltic.owners, [{ id: g.auctions[0].winnerId, pct: 100 }]);

  // Sam ends the turn; the AI players play theirs, paced, and the turn comes back to Sam.
  await page.click('[data-act="end-turn"]');
  if (await page.locator('#sheet [data-act="end-turn-force"]').count()) await page.click('#sheet [data-act="end-turn-force"]');
  await until(() => globalThis.__boardroom.game.turn.playerId !== "P1");
  assert.match(await page.locator(".bot-banner").innerText(), /The app plays this turn/);
  await shot("22-bot-turn");
  await until(() => globalThis.__boardroom.game.turn.playerId === "P1" && globalThis.__boardroom.game.round === 2, null, 60_000);
  g = await G();
  const rolls = g.ledger.filter(e => e.type === "roll" || /rolled/.test(e.text)).length;
  assert.ok(rolls >= 3, "both AI players rolled");
  assert.equal(await page.locator(".bot-banner").count(), 0, "no AI banner on a person's turn");
  await shot("23-back-to-sam");

  // Pause: nothing moves until Resume.
  await page.click('.strip [data-sheet="join"]');
  await page.click('#sheet [data-act="set-draft"][data-name="new-bot"][data-value="easy"]');
  await page.click('#sheet [data-act="add-player"]');
  g = await G();
  assert.deepEqual([g.players[3].name, g.players[3].bot], ["Ada Assets", { level: "easy" }]);
  await page.click('#top [data-act="bots-pause"]');
  await page.click('.pchip[data-id="P1"]');
  await page.click('#sheet [data-act="bot-seat"][data-level="normal"]');
  await page.click('#sheet [data-act="close-sheet"].icon');
  g = await G();
  assert.deepEqual(g.players[0].bot, { level: "normal" });
  const seq = g.ledgerSeq;
  await page.waitForTimeout(1500);
  assert.equal((await G()).ledgerSeq, seq, "paused: the AI waits");
  assert.match(await page.locator(".bot-banner").innerText(), /paused/);
  await page.click('.bot-banner [data-act="bots-resume"]');
  // A table of AI players plays on by itself.
  await until(s => globalThis.__boardroom.game.ledgerSeq > s + 8, seq, 30_000);
  // Sam takes the seat back; the AI stops at Sam's turn.
  await page.click('.pchip[data-id="P1"]');
  await page.click('#sheet [data-act="bot-seat"][data-level=""]');
  await page.click('#sheet [data-act="close-sheet"].icon');
  assert.equal((await G()).players[0].bot, undefined);
  await until(() => globalThis.__boardroom.game.turn.playerId === "P1" && globalThis.__boardroom.game.turn.canRoll, null, 60_000);
  const at = (await G()).ledgerSeq;
  await page.waitForTimeout(1200);
  assert.equal((await G()).ledgerSeq, at, "the AI doesn't play a person's turn");
  // Every AI move went through the rules: the save still loads.
  await page.reload();
  await ready(page);
  assert.equal((await G()).players.filter(p => p.bot).length, 3);
  await page.close();
}
