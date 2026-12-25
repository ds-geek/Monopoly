# Boardroom Chaos

**The bank, stock exchange, regulator and referee for a Monopoly game played on a real board.**
Roll real or virtual dice, and the app moves the token and tells you what the square needs. It keeps every balance, deed, share and deal, runs a stock market that follows each company's books, and has an AI clerk you can talk to: *“Sam pays Alex 200, then Priya buys Boardwalk.”* It can listen to the table and keep the books as you talk, put the game online so every player makes their own moves from their own phone or laptop, in the room or on a call, and fill empty seats with AI players.

Runs in any browser, installs as a web app, and ships as an Android APK: host on an Android phone or a laptop, and everyone else joins in a browser. Vanilla JavaScript with no build step and no runtime dependencies.

## Play

```bash
npm start            # http://localhost:8080 (Node 20+)
```

Or open the APK from the latest [release](../../releases). Pass one phone or tablet around the table, or go live and let everyone play from their own device ([Live table](#live-table-everyone-plays-from-their-own-device)).

1. **Setup**: 2 to 8 players (tap − / + or type names; blank rows play as “Player N”; tap the person icon on a row, or **Add AI player**, for a seat the app plays; with the live table on, players add their own names from their devices), starting cash, regulator strictness, Free Parking jackpot on/off and how much of each fee feeds it (half by default, or all, or a quarter), the jackpot tax and breaking news (both on by default; switch any of these mid-game in Settings → Game rules). Someone arriving late joins mid-game with **Add player** (player strip or Settings): end of the turn order, starting cash from the bank, a freshly listed company.
2. **Play tab**: tap **Roll dice** (or **Real dice** and tap the faces you rolled). The landing card offers what that square needs: *Buy / Auction*, *Pay rent* (amount pre-computed, antitrust and shared ownership included), *Pay tax*, Chance and Community Chest (**draw** from the app's shuffled deck, or tap what the real card says; a card you can't afford becomes a bill), or *Collect jackpot* (net of the jackpot tax). Then **End turn**.
3. **Board tab**: the whole board with every token, owner colours, houses, hotels and mortgages. Tap a square for its deed, rent table and actions (including **Sell at auction**), or switch to the **Deeds** list.
4. **Needs attention** collects everything outstanding: bills, overdue loans, unsigned deals, forced auctions.
5. **Undo** (top bar) reverts the last action. An end turn, with its settlements, market moves and taxes, is one step. Undo history survives an app restart.

### Deals: one pipeline for everything
Trades (cash, deeds or fractions of deeds, shares, newly issued shares, Jail cards, plus free-text terms), contracts, company policies and mergers are all **filings**:

> file ($25 fee) → instant regulator stamp (*approved*, *approved with one condition*, *rejected*) → signatures and shareholder votes → **settles automatically two rounds later**

If someone no longer has the promised assets when the deal settles, it **stalls** and retries every turn until it goes through or a party withdraws. No more deals stuck forever.

**Every regulator condition costs something**, so a conditional approval is a real decision: sign and pay, or walk away. The regulator draws the condition when it stamps the filing, the app sizes it to the deal and enforces it, and the filing card shows **What it costs**:
- a **levy** at settlement: each side of a trade pays 5% of the deal's value ($10–$150), an acquirer 10% of the target's market value ($100–$400), a company 5% of its own for a policy ($50–$200), into the pot;
- **two extra rounds** before settlement;
- a **two-thirds** shareholder vote, where there is a vote;
- for trades, **one rent-free landing** owed to the proposer, or a **building freeze** on the colour groups that change hands, for three rounds after settlement;
- for policies, a **sunset**: the policy lapses six rounds after it takes effect.

With an OpenRouter key the writer model words the condition (*“Approved on one condition: each side antes up $25 to the pot, for the regulator's coffee fund”*), but it cannot change the cost: a wording that drops the amount is replaced by the plain one.

### Market
Every player is a listed company, and its stock trades like a real one ([R-26, R-27](RULES.md#market)):

- **Buy and sell at market.** Tap a stock, say what to spend, and get whole shares for a total rounded to the dollar: the exchange's shares first, then new ones (paid to the company). Sell any shares you hold back to the exchange. Each share bought lifts the price 0.5% and each share sold presses it down the same way, so big orders fill a little worse than the quoted price; the exchange keeps a 1% fee on sales and holds at most 30% of a company. The sheet previews the shares, the average price and where the price ends up before you confirm.
- **Prices follow the books.** At each round's close a stock moves part of the way toward its **fair value**: net worth per share, times a multiple for the company's position. Rent coming in, a little debt and colour sets lift it; heavy or overdue debt, unpaid bills, a thin cash buffer and a CEO in Jail drag it down. Momentum, noise and the odd shock (*takeover rumours*, *a market scare*) keep it lively, and a deal that swaps shares for cash pulls the price toward the deal's price. Every stock shows its fair value and the reasons behind its price.
- **The analysts.** With an OpenRouter key, the writer model reads each round and may nudge each stock up to 5% more, with a one-line reason, and the **Boardroom Bulletin** writes a headline for each move.
- **Ownership** is shares held ÷ shares outstanding. A price move never changes a stake; buying, selling, new shares (which dilute everyone else), a merger or a bankruptcy do.

20% of collected rent is paid to shareholders. Deal cards show what shares are worth at market. The tab also covers bank loans with a floating rate, Tax Day every five rounds, antitrust reviews, and live standings by net worth.

### Auctions
Any owner can sell a property, or their share of one, at auction ([R-29](RULES.md#basics)): **public** (open, rising bids; the bank keeps 5% of the price from the seller) or **silent** (one sealed bid each, changeable until the close, amounts hidden on every screen until then; the bank keeps 20%). Everyone else may bid, a reserve protects the seller, and the seller closes it: the best bid its bidder can still pay wins. The deed can't be traded or mortgaged while it runs.

A deed nobody buys can go to **the bank's auction** in the app ([R-31](RULES.md#basics)): tap **Auction** on the landing card (on a player's own device too) and the auction appears on every screen, under the turn. Everyone may bid, the player who passed too; each bid must beat the last, there is no fee, and the best bid buys the deed from the bank. With AI players at the table the app closes it a few seconds after the last bid; otherwise the host taps **Close**. Bidding out loud and recording the winner still works.

### AI players
Short a player, or want a practice game? Let the app play a seat ([R-31](RULES.md#basics)): at setup, from **Add player** mid-game, or from a player's card (pick a level to hand the seat to the AI, and **Take over** to hand it back). AI players play on the host's device with exactly the moves a player's own device may make, checked by the same rules, at a pace the table can follow (Settings → AI players: relaxed, normal or fast). Move their tokens on the real board as they go.

- **Three levels.** *Easy* buys what it likes, rarely builds and never deals. *Normal* keeps a cash cushion against the rents ahead, builds on its colour sets and offers cash for a deed that completes one. *Hard* values every deed by what it does for its own sets and its rivals', builds fast, trades shares and offers a deed of its own in a deal. In 150 simulated three-way games (`GAMES=150 node tools/bots-soak.mjs`), Hard came first 69 times, Normal 60 and Easy 21: Hard is a little sharper than Normal, and Easy is the one to beat while learning.
- **They play the whole game.** Roll, buy or pass to the bank's auction, bid, pay rent and tax, draw cards, get out of Jail, build evenly, mortgage and unmortgage, borrow and repay, pay bills, and raise cash in order (shares, mortgages, a loan, buildings) before going bankrupt.
- **They deal.** An AI player one or two deeds short of a set offers the holder a price it expects them to take, and answers what is offered: it signs a deal worth it, declines one that isn't and says what it wants, and leaves written terms to the host. It votes its shares like a shareholder.
- **They talk.** Short lines at the big moments (a completed set, a hotel, a big rent, Jail, a declined offer), in the table language, shown on every screen and read aloud when announcing is on. With a key, *fresh lines from the AI* asks the cheap monitor model for a new line each time, for a fraction of a cent a game.
- **The host stays in charge.** The robot button in the top bar pauses and resumes them; an undo pauses them; a seat the AI plays can't be taken by a device. A table of only AI players plays a whole game by itself.

### Jackpot tax and breaking news
**A slower jackpot**: only half of each tax, fine and fee goes into Free Parking by default (the bank keeps the rest); choose all or a quarter instead.

**Jackpot tax**: Free Parking is taxed by bracket, from 10% to 110%, and the law is deliberately inconsistent. A $400 pot nets $320 but a $500 pot only $310; $800 nets $550, $1,200 nets the most ($710), and past $1,200 every extra dollar costs $1.10. The landing card shows the net before you collect.

**Breaking news**: from round 2 a story can break at the start of any turn, at random (about one every two or three rounds, never more than two in force). *President Drump announces a 700% tariff on all Orange rent: owners pay the bank 7× every rent they collect there until the end of next round.* Also rent holidays and booms, lumber tariffs and construction subsidies, a GO salary hike or cut, stimulus checks, surprise audits, tax refunds, market rallies and crashes, and presidential pardons. The story leads the Play tab, live viewers see it, and the ledger records what it cost. Settings → Game rules can also run one on demand.

### The clerk
Tap the ✦ button and type or speak, or just say *“clerk, …”* while the app is listening. Common table talk is understood **offline** (payments, purchases, dice, moves, jail, mortgages, building). Anything else goes to an AI model through **OpenRouter**, including deal descriptions (“Priya swaps Boardwalk for Park Place plus 100”) and disputes (“Sam promised me 50, is that binding?”). The clerk proposes a checklist, and nothing happens until you tap **Apply** (or answer *“yes”* when it asks out loud). Applied plans are one undo step. Rulings cite the numbered [house rules](RULES.md) and can be recorded and appealed.

### Listening to the table
Open the clerk and switch on **Listen to the table**. The app follows the conversation and turns what is said into ledger entries:

- **Two models, two jobs.** A fast, inexpensive *table monitor* (Tencent's HY4 Flash by default, about $0.00001 a check) reads the talk and spots game events: *“fine, Jo, here's the 150 I owe you”* becomes a card saying **Priya pays Jo $150** with **Apply** and **Dismiss**. It only runs when a line sounds like the game; common phrases are parsed offline for free. The *clerk* is the general model, called only when you ask: the ✦ button or *“clerk, …”*. It answers aloud when asked aloud.
- **Hands-free.** *“Clerk, apply”*, *“clerk, undo”*, *“clerk, never mind”*. After the clerk proposes something it asks *“Shall I apply it?”*, and a plain *“yes”* or *“no”* answers.
- **Two ways to hear.** *Device* uses the phone's or browser's speech recognizer: free, but it cannot tell voices apart. *Cloud* sends short clips of speech (silence is skipped) to Xiaomi's MiMo V2.6 Flash for transcription, about 3¢ an hour of nonstop talk. After **Teach voices** (each player says one sentence), clips go to Gemini 3.8 Flash, which recognizes who is speaking, about 30–45¢ an hour (the voice samples go along with every clip). Until then, a speaker is named only when they say who they are.
- **Bounded.** A per-session listening budget (Settings → Voice, $2 by default) switches listening off when it is used up; Settings shows the spend by purpose. Nothing heard changes the game until someone confirms it. Audio is never stored, and voice samples stay in memory for the session.
- **Out loud.** *Announce* reads rolls, purchases and rent aloud; the clerk's spoken answers can be on always, only when asked by voice, or never.

### Hindi, English and Hinglish
Pick the table's language in Settings → Voice → **Table language**: *English*, *Hindi + English (Hinglish)* or *Hindi*. A device set to Hindi starts on Hinglish. Players' devices follow the table, and each player can pick their own language in the welcome or next to *Live mic*.

- **Hearing it.** At a Hinglish or Hindi table the device recognizer listens in Hindi (India), which also writes the English words in a sentence. Cloud listening switches to **Muse Ember 1.1**, the one inexpensive model that heard every name, property and amount in mixed speech (MiMo missed English words inside Hindi sentences). A Hinglish table is transcribed in Latin letters, the way people type Hindi in chats; a Hindi table in Devanagari, with English words in English letters.
- **Understanding it offline.** The offline parser reads Hinglish and Devanagari as it reads English: *“Sam ne Alex ko do sau diye”*, *“सैम ने एलेक्स को दो सौ दिए”*, *“Priya ne Boardwalk chaar sau mein khareeda”*, *“Baltic pe ghar banao”*, *“meri baari khatam”*. Hindi amounts are counted (*do sau* 200, *dhai sau* 250, *dedh sau* 150, *saade teen sau* 350, *ek hazaar do sau pachaas* 1250, rupees as dollars), and names said the Hindi way (सैम) find the player (Sam). Questions, refusals and maybes (*“kya…”*, *“nahi diye”*, *“agar…”*) go to the AI instead.
- **Hands-free in Hindi.** *“Clerk”*, *“clerk ji”*, *“arre clerk”* or *“क्लर्क”* wakes the clerk; *“haan”*, *“theek hai”* or *“kar do”* applies, *“nahi”* or *“rehne do”* dismisses, *“wapas lo”* undoes. Only a short answer counts: *“haan toh, Boardwalk ka rent kitna hai”* is a question for the clerk, and a player called Han, Mat or Ji keeps their name.
- **The AI.** The table monitor and the clerk understand all three languages in either script. At a Hindi table the monitor runs on Muse Ember while Settings keep the default monitor, since HY4 Flash missed Hindi events in testing. The clerk answers in the language it was asked in: English for English, Hinglish for Hinglish, and Hindi in Devanagari when the answer is read aloud, in a Hindi voice. Rulings stay in English.
- **What it costs.** Listening to Hindi costs about two to three times as much as English: roughly 25–50¢ for three hours of nonstop talk, against 10–20¢.
- **Limits.** Property names written in Devanagari (बोर्डवॉक) are not matched offline and go to the AI. The models were tested with synthetic voices in a quiet room.

### Live table: everyone plays from their own device
The host's device (the Android app, or a browser on a laptop) keeps the game and runs the AI. Tap the live button in the top bar (or Settings → Live table) and **Go live**. You get a six-character table code and a link, `…/?join=CODE`, to send through the share sheet or paste into the call's chat.

- **Joining.** Anyone with the link opens it in a browser, with nothing to install and no account. A short welcome walks each player through it: their name (added to the host's setup before the game starts), their voice (a microphone test, and an optional voice sample so the clerk can tell voices apart), and a tour of the screen. When the game starts, every device that added a name gets its seat. Later arrivals ask for a seat and the host lets them in once from the tray (or, by a setting, into any free seat).
- **Their own moves** ([R-30](RULES.md#basics)). On their turn a player rolls (with the app's dice if the host allows it, or their real dice), buys or passes, pays rent or tax, draws a card or records a real one, collects Free Parking, gets out of Jail, and ends the turn, all from their own screen. At any time they can buy and sell shares, borrow and repay, mortgage, build, run an auction or bid in one, sign or withdraw deals, vote their shares, and pay a bill or another player. The phone buzzes when it's their turn.
- **The host stays in charge.** The host's device checks every move (only on that player's own turn, and only with their own money, deeds and shares) and applies it at once, or holds it for approval (Settings → Live table → *Their moves*). Every move is one undo step on the host. A device can't end a turn that still owes rent, a tax or a card; on a shared deed, mortgages and buildings go through the host (they change every owner's money); and a printed card read out for more than any real one pays waits for the host's OK. Waivers stay with the host; a player who passes on a deed can send it to the bank's auction from their own screen.
- **Everything else on the table.** Everyone sees the board with every token and building, the standings, whose turn it is and the dice, the feed, the market and open deals, and follows the host's screen (the deed or player the host opens is highlighted). They can chat (shown as captions on the host's screen) and **ask the clerk**; whatever the clerk proposes still waits for the host's **Apply**. While the host's app is listening, *Live mic* adds a remote player's voice to the table talk, and *Read aloud* narrates the game for them.
- **On a call.** Run it next to a Zoom, Meet or Discord call: the call carries faces and voices, the host's device keeps the books, and everyone plays on their own screen.
- **Safety.** The host's device is the only source of truth. The relay just forwards messages; everything that comes back from players is size-limited, rate-limited and checked before the host acts on it. A seat is bound to a secret token the host issues, so another device can't play it; sealed auction bids never leave the host. The host can remove a device, which takes its seat back, and ending the table closes the room. A room is deleted six hours after the last person leaves.

**Relay.** `npm start` serves the app and the relay together, which is all a web host needs. The Android app needs an HTTPS relay. Deploy the Cloudflare Worker in [`relay/`](relay) (the free plan is enough):

```bash
cd relay && npx wrangler deploy      # → https://boardroom-chaos.<your-subdomain>.workers.dev
```

Enter that address in Settings → Live table → Server. The Worker also serves the web app (`public/` is bundled into it at deploy), so the join links it creates open anywhere.

### AI setup (optional)
Settings → paste an OpenRouter key (`sk-or-…`, from [openrouter.ai/keys](https://openrouter.ai/keys)) → **Save**. The key check shows your remaining credit.

- The key lives only on the device (uncheck *Remember* to keep it for the session only). It is sent only to `openrouter.ai`, never written into exported games, never sent to live-table viewers, and excluded from Android backups.
- Each job has its own model, picked by running the app's own requests through about 40 models from American, Chinese and European labs, open-weight and closed, each at its best reasoning setting, and weighing accuracy against speed and price ([scripts and results](tools/bench/README.md)):
  - **Clerk: Muse Ember 1.1** (Meta). It got every ruling, trade and rules question in testing right, in about a second, for about $0.0001 a request. The list also offers **DeepSeek V4.1 Flash** and **Kimi K3.1 Pro** (both nearly as accurate) and **Claude Sonnet 5.5**, the most careful and personable at about ¾¢ a request.
  - **Table monitor: HY4 Flash** (Tencent). It caught every event in casual talk without false alarms, in about half a second, for about $0.00001 a check. **Qwen3.8 Flash** was as accurate at ten times the price; **Gemma 4 26B** is the fastest. At a Hindi or Hinglish table the monitor uses **Muse Ember**, which got 99 of 105 Hindi and Hinglish snippets right to HY4 Flash's 91.
  - **Regulator conditions and market headlines: GLM 5.3** (Z.ai), the funniest and most on-theme writer in testing, about $0.0002 a call. (Muse Ember sometimes filed a headline under the wrong company.)
  - **Audio: MiMo V2.6 Flash** (Xiaomi) transcribes English, and **Muse Ember** Hindi and Hinglish; **Gemini 3.8 Flash** recognizes voices, the only model that reliably told four voices apart.
  - Each model is sent with the reasoning setting it was tested with, and only to OpenRouter providers that honour JSON mode.
- What it costs: a three-hour game with nonstop talk costs about 10–20¢ with cloud listening, or about $1 once the app knows your voices ($1.40 with eight players). Device listening brings it to a few cents. The listening budget (Settings → Voice, $2 by default) caps it.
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
  js/viewer.js     the player screen: onboarding, a player's own moves, or just watching
  js/remote.js     checks and applies the moves players send from their own devices
  js/cards.js      the Chance and Community Chest decks
  js/store.js      persistence (+ native Preferences mirror), undo history
  js/native.js     haptics, synthesized sounds, wake lock, back button, sharing, clipboard
  js/speech.js     push-to-talk recognition and text-to-speech (native or browser)
  js/language.js   Hindi, English and Hinglish: transliteration, Hindi amounts, Hinglish commands, locales
relay/             live-table relay: room logic shared with server.js, Cloudflare Worker + Durable Object
tools/bench/       model benchmark: the app's own AI requests against any OpenRouter model
mobile/            Capacitor 9 shell; android/ is generated, not committed
tests/             node:test suites (engine, market, cards and auctions, remote moves, random games, clerk, AI, live, monitor, voice, language) and a Playwright browser test
server.js          zero-dependency static server with the live-table relay built in
```

## Develop

```bash
npm run check        # syntax-check every module
npm test             # unit tests: engine, market, cards and auctions, remote moves, random games, clerk, AI settings, live protocol, monitor, voice, Hindi and Hinglish (tests/fixtures holds a real v1.5 save)
npm run test:e2e     # plays games in headless Chromium: a simulated Android bridge, a host with players on their own devices, and voice commands (needs: npm i --no-save playwright && npx playwright install chromium)
```

Android: see [mobile/README.md](mobile/README.md). CI (`.github/workflows/build-and-release.yml`) runs the tests and builds the APK on every push. Pushing a `v*` tag publishes a GitHub Release. Add a signing key to the repository secrets once ([Stable signing](mobile/README.md#stable-signing-recommended)) so every new APK installs as an update; without it each CI build is signed by a throwaway key and replacing the app means uninstalling first.

Saves from v1.x carry over: a game in progress on the same device is picked up on first launch (the original is kept under a backup key), and exported v1 files load through Settings → Import. Balances, deeds, stocks, loans, the pot and buildings carry over; open deals do not. An OpenRouter key saved in v1 carries over too. From 2.0 and 2.1, a clerk set to a model that is no longer offered moves to the new default (a Claude Sonnet choice is kept), and the table monitor starts on its default. From 2.2, a clerk or monitor still on 2.2's defaults (GPT-6 Luna, Claude Haiku 5.5) moves to this release's picks once, and a $1 listening budget becomes $2; models you chose yourself are kept. Games saved before 2.3 load with the jackpot tax and breaking news off; switch them on in Settings → Game rules. Their open conditions keep their old terms, and their companies keep the tickers they listed with (new games name “Player 3” PL3, not PL2). Games saved before 2.4 keep their prices, start the new market from the next close, get freshly shuffled card decks, and move to the half-share Free Parking pot (Settings → Game rules changes it). A host still on 2.3 works with the new player screen as before (watch, pick a seat, roll, chat); players' own moves need the host on 2.4. A player screen left open from 2.3 can watch and chat with a 2.4 host; reloading the link brings the new one.
