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
    await shot("01-setup");
    for (const [i, name] of ["Sam", "Alex", "Priya", "Jo"].entries()) await page.fill(`[name="setup-name-${i}"]`, name);
    await page.click('[name="setup-regulator"][value="off"] >> xpath=..');
    await tap('[data-act="start-game"]');
    assert.equal((await G()).players.length, 4);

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

    // The game and its undo history survive a reload.
    await page.reload();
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
    for (const id of ["P4", "P3", "P2"]) {
      await page.evaluate(pid => document.querySelector(`.pchip[data-id="${pid}"]`).click(), id);
      await tap('#sheet [data-act="open-sheet"][data-sheet="bankrupt"]');
      await tap('#sheet [data-act="bankrupt"]');
    }
    await shot("07-end");
    assert.equal((await G()).ended.winnerId, "P1");
    assert.match(await page.locator("#view").innerText(), /Sam wins/);
    assert.deepEqual(errors, []);
    console.log("e2e: ok");
  } finally {
    await browser.close();
    server.kill();
  }
})().catch(error => { console.error(error); process.exit(1); });
