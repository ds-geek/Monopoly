# Boardroom Chaos

**The bank, stock exchange, regulator and referee for a Monopoly game played on a real board.**
Roll real or virtual dice, and the app moves the token and tells you what the square needs. It keeps every balance, deed, share and deal, runs a live stock market between rounds, and has an AI clerk you can talk to: *“Sam pays Alex 200, then Priya buys Boardwalk.”*

Runs in any browser, installs as a web app, and ships as an Android APK (plus an unsigned iOS build). Vanilla JavaScript with no build step and no runtime dependencies.

## Play

```bash
npm start            # http://localhost:8080 (Node 20+)
```

Or open the APK from the latest [release](../../releases). Pass one phone or tablet around the table.

1. **Setup**: 3–6 names, starting cash, regulator strictness, Free Parking jackpot on/off.
2. **Play tab**: tap **Roll dice** (or **Real dice** and tap the faces you rolled). The landing card offers what that square needs: *Buy / Auction*, *Pay rent* (amount pre-computed, antitrust and shared ownership included), *Pay tax*, a **card helper** for Chance and Community Chest, or *Collect jackpot*. Then **End turn**.
3. **Needs attention** collects everything outstanding: bills, overdue loans, unsigned deals, forced auctions.
4. **Undo** (top bar) reverts the last action. An end turn, with its settlements, market moves and taxes, is one step. Undo history survives an app restart.

### Deals: one pipeline for everything
Trades (cash, deeds or fractions of deeds, shares, newly issued shares, Jail cards, plus free-text terms), contracts, company policies and mergers are all **filings**:

> file ($25 fee) → instant regulator stamp (*approved*, *approved with one condition*, *rejected*) → signatures and shareholder votes → **settles automatically two rounds later**

If someone no longer has the promised assets when the deal settles, it **stalls** and retries every turn until it goes through or a party withdraws. No more deals stuck forever.

### Market
Every player is a listed company. Stock prices move each round (noise, a pull toward book value, rare shocks), and the **Boardroom Bulletin** writes a headline for each move. 20% of collected rent is paid to shareholders. The tab also covers bank loans with a floating rate, Tax Day every five rounds, antitrust reviews, and live standings by net worth.

### The clerk
Tap the ✦ button and type or speak. Common table talk is understood **offline** (payments, purchases, dice, moves, jail, mortgages, building). Anything else goes to an AI model through **OpenRouter**, including deal descriptions (“Priya swaps Boardwalk for Park Place plus 100”) and disputes (“Sam promised me 50, is that binding?”). The clerk proposes a checklist, and nothing happens until you tap **Apply**. Applied plans are one undo step. Rulings cite the numbered [house rules](RULES.md) and can be recorded and appealed.

### AI setup (optional)
Settings → paste an OpenRouter key (`sk-or-…`, from [openrouter.ai/keys](https://openrouter.ai/keys)) → **Save**. The key check shows your remaining credit.

- The key lives only on the device (uncheck *Remember* to keep it for the session only). It is sent only to `openrouter.ai`, never written into exported games, and excluded from Android backups.
- Default model: Claude Haiku 5.5 (a clerk request costs well under a cent). Sonnet, GPT, Gemini and DeepSeek are one tap away.
- One key powers the clerk, regulator conditions, market headlines and **cloud voice** (speech is transcribed by Gemini Flash Lite when the device has no speech recognizer).
- With no key, everything else still works: offline clerk commands, house-written conditions and headlines.

## Project layout

```
public/            the whole app (served as-is; also the Capacitor web dir)
  js/engine.js     pure game engine: every action returns a new state; validates invariants
  js/board.js      the 40 squares and title deeds
  js/rules.js      numbered house rules (source of RULES.md and the clerk's prompt)
  js/clerk.js      offline parser, action whitelist + executor, AI prompts
  js/ai.js         OpenRouter client (chat, JSON, audio transcription, key check)
  js/app.js        controller: actions, undo, AI side-jobs, rendering
  js/views.js      Play / Deals / Market / Deeds / Record tabs
  js/sheets.js     bottom sheets (player, deed, pay, deal builder, clerk, settings…)
  js/store.js      persistence (+ native Preferences mirror), undo history
  js/native.js     haptics, synthesized sounds, wake lock, back button, sharing
  js/speech.js     voice: native recognizer → browser recognizer → cloud transcription
mobile/            Capacitor 9 shell; android/ and ios/ are generated, not committed
tests/             node:test suites (engine, clerk) and a Playwright browser test
server.js          zero-dependency static server
```

## Develop

```bash
npm run check        # syntax-check every module
npm test             # engine + clerk unit tests
npm run test:e2e     # plays a game in headless Chromium (needs: npm i --no-save playwright && npx playwright install chromium)
```

Android: see [mobile/README.md](mobile/README.md). CI (`.github/workflows/build-and-release.yml`) runs the tests and builds the APK and an unsigned IPA on every push. Pushing a `v*` tag publishes a GitHub Release.

Saves from v1.x can be imported (Settings → Import). Balances, deeds, stocks, the pot and buildings carry over; open deals do not.
