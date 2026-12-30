# AGENT.md: senja-odds-compass

Entry for make.fun `predicted-predictions-week-01` (prediction markets on
predicted.gg, MPPM gamma=10 over 8 UTC-day splits).

- `main.ts` — sandbox entrypoint (offline, no secrets): validates and copies
  `PREDICTED.json` to `/output/PREDICTED.json`. Nothing else is scored.
- `node/bot.mjs` — live bot, runs on the entrant's machine with `CT_API_KEY`
  and `RACE_COMMIT8` from the environment (never commit keys). Diversified
  favorite carry: core favorites 0.86-0.97 at 3% of equity, near-expiry
  extremes 0.97-0.99 at half size, max two contracts per correlated cluster
  (second at half size), 36% deployed cap, spread/liquidity filters,
  take-profit/stop exits, UTC-day tail truncation at -1.8%/+1.4% (wider
  than measured entry friction). Quotes from Polymarket Gamma bestBid/Ask.
- `node/bind.mjs` — bind-by-receipt helper that wrote `PREDICTED.json`.
- Every race order is tagged `mf1.<commit8>.<n>`; prediction contracts only.
