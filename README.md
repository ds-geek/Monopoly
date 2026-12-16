# Boardroom Chaos

**The bank, stock exchange, regulator and referee for a Monopoly game played on a real board.**
Roll real or virtual dice, and the app moves the token and tells you what the square needs. It keeps every balance, deed, share and deal, runs a live stock market between rounds, and has an AI clerk you can talk to: *“Sam pays Alex 200, then Priya buys Boardwalk.”* It can listen to the table and keep the books as you talk, and it can put the game online so friends who are not in the room watch the board and play along.

Runs in any browser, installs as a web app, and ships as an Android APK. Vanilla JavaScript with no build step and no runtime dependencies.

## Play

```bash
npm start            # http://localhost:8080 (Node 20+)
```

Or open the APK from the latest [release](../../releases). Pass one phone or tablet around the table.

1. **Setup**: 2 to 8 players (tap − / + or type names; blank rows play as “Player N”), starting cash, regulator strictness, Free Parking jackpot on/off. Someone arriving late joins mid-game with **Add player** (player strip or Settings): end of the turn order, starting cash from the bank, a freshly listed company.
2. **Play tab**: tap **Roll dice** (or **Real dice** and tap the faces you rolled). The landing card offers what that square needs: *Buy / Auction*, *Pay rent* (amount pre-computed, antitrust and shared ownership included), *Pay tax*, a **card helper** for Chance and Community Chest, or *Collect jackpot*. Then **End turn**.
3. **Board tab**: the whole board with every token, owner colours, houses, hotels and mortgages. Tap a square for its deed, rent table and actions, or switch to the **Deeds** list.
4. **Needs attention** collects everything outstanding: bills, overdue loans, unsigned deals, forced auctions.
5. **Undo** (top bar) reverts the last action. An end turn, with its settlements, market moves and taxes, is one step. Undo history survives an app restart.

### Deals: one pipeline for everything
Trades (cash, deeds or fractions of deeds, shares, newly issued shares, Jail cards, plus free-text terms), contracts, company policies and mergers are all **filings**:

> file ($25 fee) → instant regulator stamp (*approved*, *approved with one condition*, *rejected*) → signatures and shareholder votes → **settles automatically two rounds later**

If someone no longer has the promised assets when the deal settles, it **stalls** and retries every turn until it goes through or a party withdraws. No more deals stuck forever.

### Market
Every player is a listed company. Stock prices move each round (noise, a pull toward book value, rare shocks), and the **Boardroom Bulletin** writes a headline for each move. 20% of collected rent is paid to shareholders. The tab also covers bank loans with a floating rate, Tax Day every five rounds, antitrust reviews, and live standings by net worth.

### The clerk
Tap the ✦ button and type or speak, or just say *“clerk, …”* while the app is listening. Common table talk is understood **offline** (payments, purchases, dice, moves, jail, mortgages, building). Anything else goes to an AI model through **OpenRouter**, including deal descriptions (“Priya swaps Boardwalk for Park Place plus 100”) and disputes (“Sam promised me 50, is that binding?”). The clerk proposes a checklist, and nothing happens until you tap **Apply** (or answer *“yes”* when it asks out loud). Applied plans are one undo step. Rulings cite the numbered [house rules](RULES.md) and can be recorded and appealed.

### Listening to the table
Open the clerk and switch on **Listen to the table**. The app follows the conversation and turns what is said into ledger entries:

- **Two models, two jobs.** A fast, inexpensive *table monitor* (Claude Haiku 5.5 by default, about $0.0002 a check) reads the talk and spots game events: *“fine, Jo, here's the 150 I owe you”* becomes a card saying **Priya pays Jo $150** with **Apply** and **Dismiss**. It only runs when a line sounds like the game; common phrases are parsed offline for free. The *clerk* is the general model, called only when you ask: the ✦ button or *“clerk, …”*. It answers aloud when asked aloud.
- **Hands-free.** *“Clerk, apply”*, *“clerk, undo”*, *“clerk, never mind”*. After the clerk proposes something it asks *“Shall I apply it?”*, and a plain *“yes”* or *“no”* answers.
- **Two ways to hear.** *Device* uses the phone's or browser's speech recognizer: free, but it cannot tell voices apart. *Cloud* sends short clips of speech (silence is skipped) to Gemini Flash Lite for transcription, about 5–10¢ an hour of lively play. After **Teach voices** (each player says one sentence), clips go to Gemini Flash, which recognizes who is speaking, about 15–30¢ an hour. Until then, a speaker is named only when they say who they are.
- **Bounded.** A per-session listening budget (Settings → Voice, $1 by default) switches listening off when it is used up; Settings shows the spend by purpose. Nothing heard changes the game until someone confirms it. Audio is never stored, and voice samples stay in memory for the session.
- **Out loud.** *Announce* reads rolls, purchases and rent aloud; the clerk's spoken answers can be on always, only when asked by voice, or never.

### Live table: play with people who are not in the room
Tap the live button in the top bar (or Settings → Live table) and **Go live**. You get a six-character table code and a link, `…/?join=CODE`, to send through the share sheet.

- Anyone with the link opens it in a browser, with nothing to install, and sees the game as the host does: the board with every token and building, standings, whose turn it is and the dice, the feed, the market and open deals. Viewers follow the host's screen: the deed or player the host opens is highlighted.
- Each remote player picks their seat. On their turn they can **roll** from their own device (the host can switch this off), chat with the table (shown as captions on the host's screen), and **ask the clerk**. Whatever the clerk proposes still waits for the host's **Apply**. While the host's app is listening, *Live mic* adds a remote player's voice to the table talk (captioned on the host's screen and followed by the monitor), and *Read aloud* narrates the game for them.
- Run it next to a Zoom, Meet or Discord call: the live table shares the game, and the call carries faces and voices.
- The host's device is the only source of truth. The relay just forwards messages; everything that comes back from viewers is size-limited, rate-limited and checked before the host acts on it. The host can remove a viewer, and ending the table closes the room. A room is deleted six hours after the last person leaves.

**Relay.** `npm start` serves the app and the relay together, which is all a web host needs. The Android app needs an HTTPS relay. Deploy the Cloudflare Worker in [`relay/`](relay) (the free plan is enough):

```bash
cd relay && npx wrangler deploy      # → https://boardroom-chaos.<your-subdomain>.workers.dev
```

Enter that address in Settings → Live table → Server. The Worker also serves the web app, so the join links it creates open anywhere.

### AI setup (optional)
Settings → paste an OpenRouter key (`sk-or-…`, from [openrouter.ai/keys](https://openrouter.ai/keys)) → **Save**. The key check shows your remaining credit.

- The key lives only on the device (uncheck *Remember* to keep it for the session only). It is sent only to `openrouter.ai`, never written into exported games, never sent to live-table viewers, and excluded from Android backups.
- Default models, chosen by running the app's own prompts through the candidates and weighing accuracy against speed and price:
  - **Clerk: GPT-6 Luna**, the best value: it handled nearly every ruling, trade and rules question in testing, typically in 2–4 seconds, for about $0.0003 a request. **Claude Sonnet 5.5** gives the most capable and personable answers for about a cent a request (a follow-up within a few minutes costs about a third of that because the rulebook part of the prompt is cached).
  - **Table monitor: Claude Haiku 5.5**, the fastest model that reliably spots game events in casual talk without false alarms.
  - **Audio: Gemini.** Flash Lite transcribes; Flash recognizes voices.
  - An evening with the clerk and cloud listening typically costs tens of cents, and the listening budget (Settings → Voice, $1 by default) caps it.
- One key powers the clerk, the table monitor, regulator conditions, market headlines and cloud transcription.
- With no key, everything else still works: offline clerk commands, device listening with offline parsing, house-written conditions and headlines, and the live table.

## Project layout

```
public/            the whole app (served as-is; also the Capacitor web dir)
  js/main.js       entry: the host app, or the viewer when the URL has ?join=CODE
  js/engine.js     pure game engine: every action returns a new state; validates invariants
  js/board.js      the 40 squares and title deeds
  js/rules.js      numbered house rules (source of RULES.md and the clerk's prompt)
  js/clerk.js      offline parser, action whitelist + executor, AI prompts
  js/ai.js         OpenRouter client (chat, JSON, audio transcription, key check, spend by purpose)
  js/app.js        controller: actions, undo, AI side-jobs, listening, live hosting, rendering
  js/views.js      Play / Deals / Market / Board / Record tabs
  js/boardview.js  the visual board (shared by the host and the viewer)
  js/sheets.js     bottom sheets (player, deed, pay, deal builder, clerk, live table, settings…)
  js/listener.js   continuous listening: device recognizer or cloud clips with voice detection
  js/monitor.js    the table monitor: wake words, yes/no answers, batched cheap-model checks
  js/narrate.js    turns new ledger entries into short spoken announcements
  js/live.js       live-table protocol, room codes, a reconnecting socket, snapshot trimming
  js/viewer.js     the remote viewer page
  js/store.js      persistence (+ native Preferences mirror), undo history
  js/native.js     haptics, synthesized sounds, wake lock, back button, sharing, clipboard
  js/speech.js     push-to-talk recognition and text-to-speech (native or browser)
relay/             live-table relay: room logic shared with server.js, Cloudflare Worker + Durable Object
mobile/            Capacitor 9 shell; android/ is generated, not committed
tests/             node:test suites (engine, clerk, AI, live, monitor, voice) and a Playwright browser test
server.js          zero-dependency static server with the live-table relay built in
```

## Develop

```bash
npm run check        # syntax-check every module
npm test             # unit tests: engine, clerk, AI settings, live protocol, monitor, voice (tests/fixtures holds a real v1.5 save)
npm run test:e2e     # plays games in headless Chromium: a simulated Android bridge, a host with live viewers, and voice commands (needs: npm i --no-save playwright && npx playwright install chromium)
```

Android: see [mobile/README.md](mobile/README.md). CI (`.github/workflows/build-and-release.yml`) runs the tests and builds the APK on every push. Pushing a `v*` tag publishes a GitHub Release. Add a signing key to the repository secrets once ([Stable signing](mobile/README.md#stable-signing-recommended)) so every new APK installs as an update; without it each CI build is signed by a throwaway key and replacing the app means uninstalling first.

Saves from v1.x carry over: a game in progress on the same device is picked up on first launch (the original is kept under a backup key), and exported v1 files load through Settings → Import. Balances, deeds, stocks, loans, the pot and buildings carry over; open deals do not. An OpenRouter key saved in v1 carries over too. From 2.0 and 2.1, a clerk set to a model that is no longer offered moves to the new default (a Claude Sonnet choice is kept), and the table monitor starts on its default.
