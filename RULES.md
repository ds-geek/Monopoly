# Boardroom Chaos house rules (v2.3.0)

The app enforces these rules and the AI clerk cites them by id in its rulings. This file is generated from `public/js/rules.js`: edit that file, then run `node mobile/scripts/write-rules-md.mjs`.

## Basics

**R-00 · Conventional foundation.** Ordinary Monopoly rules apply unless a numbered rule changes them: movement, rent schedules, auctions, mortgages, even building, the limited supply of 32 houses and 12 hotels, Jail, and bankruptcy.

**R-01 · Player-companies.** Two to eight players. Each player runs one publicly listed company, starts with the table's starting cash ($1,500 unless chosen otherwise), and owns all of its shares. A late arrival may join between actions while seats remain: they sit at the end of the turn order, start on GO with the starting cash from the bank, and list a new company.

**R-02 · The ledger is official.** Every payment, purchase, filing, vote, settlement, tax, and ruling is logged. The ledger is the official record. Undo exists for clerical mistakes, not strategic regret.

**R-03 · Dice and the board.** Roll in the app or tap the faces of the real dice. The app moves the token, pays the GO salary ($200 unless breaking news changes it) for passing or landing on GO, sends a third consecutive double to Jail, and shows what the landing square requires: buy or auction, rent, tax, a card, or the Free Parking jackpot. Rent is due only if the owner asks before the next player rolls; it may be waived.

**R-04 · Jail.** A jailed player may pay $50 bail, use a Get Out of Jail Free card, or try for doubles. Doubles release the player and move them, without a second roll. After the third failed attempt the player pays $50 and moves.

## Filings

**R-05 · Filings.** A filing is a trade between two companies (cash, property shares, stock, new shares, Jail cards, written terms), a standalone contract, a corporate policy, or a merger. Each costs a nonrefundable $25 legal fee; a merger adds a $200 merger fee. Fees go to Free Parking. Ordinary play (rent, buying from the bank, mortgages, building, taxes, bank loans) is never a filing.

**R-06 · The regulator.** Every trade, policy, and merger is reviewed the moment it is filed: approved as written, approved with one condition, or rejected. The odds are fixed for the game when it is created (Classic 10/40/50, Relaxed 30/50/20, or Off). There are no rerolls and no explanations. Standalone contracts are not reviewed.

**R-07 · One condition, with a cost.** A conditional approval adds exactly one condition, and every condition costs something. The regulator draws it at review; the app sizes and enforces it and shows the exact cost on the filing (the AI only words it). The conditions: a regulator levy at settlement (for a trade, each side pays 5% of the deal's value, with deeds at list price and shares at market price, rounded to $5, $10 to $150 each; for a merger, the acquirer pays 10% of the target's market value, $100 to $400; for a policy, the company pays 5% of its market value, $50 to $200; levies go into the pot); two extra settlement rounds; a two-thirds shareholder vote (only for filings with a vote); for trades, one rent-free landing that the counterparty owes the proposer on its properties for three rounds after settlement (only when the counterparty owns property), or a building freeze, with no houses or hotels in the colour groups whose streets change hands for three rounds after settlement (only when streets change hands); for policies, a sunset, after which the policy lapses six rounds after it takes effect. A levy payer who cannot pay stalls the filing until they can or it is withdrawn. A condition is a material change: earlier signatures and votes are cleared, and every party decides again whether the deal is still worth signing.

**R-08 · Signatures and votes.** A filing binds only when every party signs the same final version. Issuing new shares in a trade, policies, and mergers also need the company's shareholders to vote; YES must exceed 50% (or reach two-thirds under a condition) of shares held on the filing date, so abstentions count against. A party's signature counts as a YES vote for every share it holds.

**R-09 · Settlement lag.** Approved and fully signed trades, policies, and mergers settle automatically two full rounds later (four with the extra-rounds condition). If a party no longer has the promised assets at settlement, or cannot pay a levy, the filing stalls; it retries each turn until it settles or a party withdraws it. Contracts take effect as soon as the last party signs.

**R-10 · Withdrawal and repeal.** Either party may withdraw a filing at any time before it settles. Fees are not refunded. A company may repeal one of its policies in force at any time; the repeal is logged.

## Market

**R-11 · Listed stocks.** Each company lists 100 shares at starting cash ÷ 100 per share ($15 with $1,500) and may issue up to 150 in total: other companies can buy the rest at the market price (R-26), or take them in a trade. Shares carry votes and dividends, never a direct claim on a property deed.

**R-12 · Market movement.** After every completed round each stock moves by a random swing plus a pull toward its book value (company net worth per share). Rare shocks happen. Prices stay between $1 and $200.

**R-13 · Rent dividends.** 20% of the rent a company collects is paid out to its shareholders in proportion to shares held; the company keeps 80%.

**R-26 · Buying shares at market.** Any company may buy another company's new shares at the market price by naming what to spend: it gets as many whole shares as that buys at the current price and pays their total, rounded to the dollar, to the issuing company; the rest stays with the buyer. For example, $150 at $14.37 a share buys 10 shares for $144. Only shares not yet issued (up to 150 per company) can be bought this way, there is no vote, and a company never buys its own. Buying from another holder, or paying with new shares, is a trade at whatever price the parties agree.

## Bank

**R-14 · Bank loans.** The bank lends $50–$500 at a flat rate that rises as its cash runs low, plus a random spread that resets each round, bounded to 5%–30%. The rate locks for three rounds. One unpaid bank loan per company; it becomes delinquent once its due round has passed.

**R-15 · Emergency liquidity.** The bank always honours required payouts. If its tracked cash runs out, the shortfall is recorded as emergency liquidity: new lending stops and the rate sits at 30% until bank receipts repay it.

## Mergers

**R-16 · Mergers.** Any two active companies may merge. At settlement the target's cash, properties, and holdings pass to the acquirer, target shares convert at the price ratio locked when filed, the target is delisted and loses its turn, and the target's other open filings and pending antitrust auctions are void. Merged owners win or lose together. If only one company is left, the game ends.

**R-17 · Antitrust.** A company is reviewed once, automatically, when it completes a merger, owns all four railroads, or owns three complete colour groups. The review picks one: cleared, a $200 fine, half rent, a building freeze, or a forced auction of one unimproved, unmortgaged property. Half rent and the freeze last at least one full round: through the current round when the review runs as a round begins, otherwise through the next round. If no property qualifies, or none is left when the auction is due, the company pays a $150 fine instead.

## Taxes

**R-18 · Tax Day.** After every fifth completed round each company is billed 3% of taxable property value (rounded to $10, minimum $10 if it owns anything) plus net-worth tax: $0 under $2,000, $50 to $2,999, $100 to $3,999, $175 to $4,999, $250 from $5,000. Bills are paid into Free Parking.

**R-19 · Free Parking jackpot.** Taxes, tax squares, bail, legal and merger fees, fines, and regulator levies go into the centre pot. Landing on Free Parking collects it. Under the jackpot tax (on by default in new games; Settings → Game rules), the winner first pays the bank a tax on the pot, by bracket: 10% of the first $200, 30% from $200 to $400, 110% from $400 to $500, 20% from $500 to $800, 60% from $800 to $1,200, and 110% above $1,200. The law is not consistent, so more is not always better: a $400 pot nets $320 but a $500 pot only $310, an $800 pot nets $550, a $1,200 pot nets the most ($710), and every dollar past $1,200 costs $1.10. The jackpot can be turned off when the game is created; the money then goes to the bank.

**R-20 · Whole dollars.** Cash is always whole dollars. Share prices are quoted to the cent; anything paid out from them is rounded to the dollar. Shared payments are split by largest remainder so the parts add up exactly.

## Endgame

**R-21 · Insolvency and bankruptcy.** Cash never goes below zero. A company that cannot pay must mortgage, sell buildings, borrow, or declare bankruptcy to its creditor. A player creditor receives its cash, properties, shares, and Jail cards (buildings are sold back at half price for the creditor). If the bank is the creditor, the properties return unowned and unmortgaged. Either way its own stock is delisted and it leaves the game.

**R-22 · Ending the game.** The last company standing wins; the game ends as soon as bankruptcy or a merger leaves only one. The table may agree to stop at any time; the highest net worth then wins. After the end only notes, rulings and appeals can be recorded; undo reopens the game.

## AI

**R-23 · The AI clerk.** The clerk turns spoken or typed table talk into proposed actions, words the regulator's conditions (it cannot change what they cost), and answers rules questions. Nothing it proposes changes the game until a player confirms it. Its rulings may use only these rules, signed filings, the game state, and the ledger; it may not invent penalties or enforce unrecorded promises.

**R-24 · Appeal.** A ruling may be appealed once. Players not involved vote; if they agree, their decision replaces the ruling, otherwise the ruling stands.

## Events

**R-25 · Breaking news.** With breaking news on (the default in new games; Settings → Game rules), from round 2 a story may break at the start of any turn, at random: about one every two or three rounds, and never more than two timed stories in force at once. Timed stories last until the end of the next round: a 700% tariff on a colour group's rent (each owner there pays the bank 7× every rent it collects; an owner who cannot pay gets a bill), a rent holiday or doubled rent on a group, building costs doubled or halved, or a GO salary of $300 or $100. One-off stories act at once: stimulus checks ($50 to $150 from the bank to every company), a surprise audit (the richest company pays 10% of its cash into the pot), a tax refund ($100 to $250 to one company), a market rally or crash (every stock moves 15%), or a presidential pardon (everyone in Jail walks free).
