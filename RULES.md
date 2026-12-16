# Boardroom Chaos house rules (v2.1.0)

The app enforces these rules and the AI clerk cites them by id in its rulings. This file is generated from `public/js/rules.js`: edit that file, then run `node mobile/scripts/write-rules-md.mjs`.

## Basics

**R-00 · Conventional foundation.** Ordinary Monopoly rules apply unless a numbered rule changes them: movement, rent schedules, auctions, mortgages, even building, the limited supply of 32 houses and 12 hotels, Jail, and bankruptcy.

**R-01 · Player-companies.** Two to eight players. Each player runs one publicly listed company, starts with the table's starting cash ($1,500 unless chosen otherwise), and owns all of its shares. A late arrival may join between actions while seats remain: they sit at the end of the turn order, start on GO with the starting cash from the bank, and list a new company.

**R-02 · The ledger is official.** Every payment, purchase, filing, vote, settlement, tax, and ruling is logged. The ledger is the official record. Undo exists for clerical mistakes, not strategic regret.

**R-03 · Dice and the board.** Roll in the app or tap the faces of the real dice. The app moves the token, pays $200 for passing or landing on GO, sends a third consecutive double to Jail, and shows what the landing square requires: buy or auction, rent, tax, a card, or the Free Parking jackpot. Rent is due only if the owner asks before the next player rolls; it may be waived.

**R-04 · Jail.** A jailed player may pay $50 bail, use a Get Out of Jail Free card, or try for doubles. Doubles release the player and move them, without a second roll. After the third failed attempt the player pays $50 and moves.

## Filings

**R-05 · Filings.** A filing is a trade between two companies (cash, property shares, stock, new shares, Jail cards, written terms), a standalone contract, a corporate policy, or a merger. Each costs a nonrefundable $25 legal fee; a merger adds a $200 merger fee. Fees go to Free Parking. Ordinary play (rent, buying from the bank, mortgages, building, taxes, bank loans) is never a filing.

**R-06 · The regulator.** Every trade, policy, and merger is reviewed the moment it is filed: approved as written, approved with one condition, or rejected. The odds are fixed for the game when it is created (Classic 10/40/50, Relaxed 30/50/20, or Off). There are no rerolls and no explanations. Standalone contracts are not reviewed.

**R-07 · One condition.** A conditional approval adds exactly one measurable condition, which the app enforces: one extra settlement round; a 60% shareholder threshold (only for filings with a vote); public disclosure (the table reads the terms aloud before signing); and, for trades only, a rent-free pass (after settlement the proposer may skip rent once on the counterparty's properties within three rounds) or an asset lock (the traded assets cannot be used in any other filing until this one settles or is withdrawn). A condition is a material change: earlier signatures are cleared and every party must sign again.

**R-08 · Signatures and votes.** A filing binds only when every party signs the same final version. Issuing new shares, policies, and mergers also need the company's shareholders to vote; YES must exceed 50% (or 60% under a condition) of shares held on the filing date, so abstentions count against. A party's signature counts as a YES vote for every share it holds.

**R-09 · Settlement lag.** Approved and fully signed trades, policies, and mergers settle automatically two full rounds later (three with an extra-round condition). If a party no longer has the promised assets at settlement, the filing stalls; it retries each turn until it settles or a party withdraws it. Contracts take effect as soon as the last party signs.

**R-10 · Withdrawal and repeal.** Either party may withdraw a filing at any time before it settles. Fees are not refunded. A company may repeal one of its policies in force at any time; the repeal is logged.

## Market

**R-11 · Listed stocks.** Each company lists 100 shares at starting cash ÷ 100 per share ($15 with $1,500) and may issue up to 150 in total. Shares carry votes and dividends, never a direct claim on a property deed.

**R-12 · Market movement.** After every completed round each stock moves by a random swing plus a pull toward its book value (company net worth per share). Rare shocks happen. Prices stay between $1 and $200.

**R-13 · Rent dividends.** 20% of the rent a company collects is paid out to its shareholders in proportion to shares held; the company keeps 80%.

## Bank

**R-14 · Bank loans.** The bank lends $50–$500 at a flat rate that rises as its cash runs low, plus a random spread that resets each round, bounded to 5%–30%. The rate locks for three rounds. One unpaid bank loan per company; it becomes delinquent once its due round has passed.

**R-15 · Emergency liquidity.** The bank always honours required payouts. If its tracked cash runs out, the shortfall is recorded as emergency liquidity: new lending stops and the rate sits at 30% until bank receipts repay it.

## Mergers

**R-16 · Mergers.** Any two active companies may merge. At settlement the target's cash, properties, and holdings pass to the acquirer, target shares convert at the price ratio locked when filed, the target is delisted and loses its turn, and the target's other open filings and pending antitrust auctions are void. Merged owners win or lose together. If only one company is left, the game ends.

**R-17 · Antitrust.** A company is reviewed once, automatically, when it completes a merger, owns all four railroads, or owns three complete colour groups. The review picks one: cleared, a $200 fine, half rent, a building freeze, or a forced auction of one unimproved, unmortgaged property. Half rent and the freeze last at least one full round: through the current round when the review runs as a round begins, otherwise through the next round. If no property qualifies, or none is left when the auction is due, the company pays a $150 fine instead.

## Taxes

**R-18 · Tax Day.** After every fifth completed round each company is billed 3% of taxable property value (rounded to $10, minimum $10 if it owns anything) plus net-worth tax: $0 under $2,000, $50 to $2,999, $100 to $3,999, $175 to $4,999, $250 from $5,000. Bills are paid into Free Parking.

**R-19 · Free Parking jackpot.** Taxes, tax squares, bail, legal and merger fees, and fines go into the centre pot. Landing on Free Parking collects all of it. The jackpot can be turned off when the game is created; the money then goes to the bank.

**R-20 · Whole dollars.** Cash is always whole dollars. Share prices are quoted to the cent; anything paid out from them is rounded to the dollar. Shared payments are split by largest remainder so the parts add up exactly.

## Endgame

**R-21 · Insolvency and bankruptcy.** Cash never goes below zero. A company that cannot pay must mortgage, sell buildings, borrow, or declare bankruptcy to its creditor. A player creditor receives its cash, properties, shares, and Jail cards (buildings are sold back at half price for the creditor). If the bank is the creditor, the properties return unowned and unmortgaged. Either way its own stock is delisted and it leaves the game.

**R-22 · Ending the game.** The last company standing wins; the game ends as soon as bankruptcy or a merger leaves only one. The table may agree to stop at any time; the highest net worth then wins. After the end only notes, rulings and appeals can be recorded; undo reopens the game.

## AI

**R-23 · The AI clerk.** The clerk turns spoken or typed table talk into proposed actions, writes regulator conditions, and answers rules questions. Nothing it proposes changes the game until a player confirms it. Its rulings may use only these rules, signed filings, the game state, and the ledger; it may not invent penalties or enforce unrecorded promises.

**R-24 · Appeal.** A ruling may be appealed once. Players not involved vote; if they agree, their decision replaces the ruling, otherwise the ruling stands.
