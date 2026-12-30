# senja-odds-compass

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/RadenDani992/senja-odds-compass/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/RadenDani992/senja-odds-compass/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Senja Odds Compass is a live prediction-market paper-trading bot racing on
predicted.gg for make.fun's predicted-predictions-week-01 bounty: seven days
scored by annualized MPPM (gamma = 10) over eight UTC calendar-day splits,
which rewards steady risk-adjusted return and punishes one bad day far more
than it rewards one great day.

## Strategy

Diversified favorite carry. Prediction markets systematically overprice
longshots and underprice favorites (favorite-longshot bias), and near-expiry
favorites also converge toward $1 as time passes. The listed universe is
only about 48 markets in a handful of correlated clusters (Cuba, Bitcoin
thresholds, Fed, best-AI-model, ceasefires, 2028 elections), so correlation
control is the core of the design:

- Universe: contracts predicted.gg lists, quoted from Polymarket's public
  Gamma API (bestBid/bestAsk per market question; NO ask = 1 - YES bid),
  volume24h >= $20k, liquidity >= $40k, spread <= 0.015.
- Two tiers sized by tail risk: core favorites priced 0.86-0.97 at 3% of
  equity each; near-expiry extreme favorites 0.97-0.99 that resolve inside
  the window at half size. Long-dated contracts (>180 days) also half size.
- At most two contracts per correlated cluster, the second at half size
  (cluster cap 4.5% of equity); at most 16 positions, 36% deployed,
  cash-paid, no leverage, no order above 3% of equity (race limit 25%).
- Exits: take profit at bid >= 0.995; cut if the bid falls 13 points below
  entry or under 0.68 (thesis broken).
- UTC-day tail truncation for MPPM: flatten and halt for the day at -1.8%
  (stop) or +1.4% (lock), calibrated wider than predicted.gg's measured
  entry friction (fees, fill slippage above the quoted ask, marks below
  the quoted bid) so the stop reacts to real moves, not to entering.
  Positions open at the deadline are held to their mark instead of paying
  the spread to flatten.
- Every race order carries `client_order_id` `mf1.<commit8>.<n>`.

Sizing was checked with a Monte Carlo over favorite outcomes including gap
losses (a favorite jumping toward 0 before the stop can fill): at ~25-36%
deployed across ~13-15 contracts the median week is a small steady gain
with a bounded left tail, which is what gamma = 10 rewards. That is a
sizing check, not proof of alpha; the bias itself is the bet.

`PREDICTED.json` binds the entry to the fresh predicted.gg agent by signed
receipt. The sandbox entrypoint `main.ts` only copies it to `/output`; the
live bot in `node/bot.mjs` runs on the entrant's own machine.

## Run it

```sh
cd node
CT_API_KEY=... RACE_COMMIT8=<commit8> DRY_RUN=1 ONCE=1 node bot.mjs  # dry cycle, no orders
CT_API_KEY=... RACE_COMMIT8=<commit8> node bot.mjs                   # live
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
