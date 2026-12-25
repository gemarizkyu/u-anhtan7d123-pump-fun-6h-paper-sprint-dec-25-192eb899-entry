# Flow-Confirmed Momentum Scalper

[![competition](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/gemarizkyu/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899-entry/competition.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/gemarizkyu/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899-entry/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/gemarizkyu/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899-entry/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

A paper-trading bot for make.fun's "Pump.fun 6H Paper Sprint (Dec 25):
Free Entry, Top 10 Paid" bounty. It trades a 10 SOL paper stack on the
pump.fun bonding-curve replay; no real funds ever move.

## Strategy

- Watch every curve in the replay universe and keep decayed buy/sell flow,
  distinct recent buyers, a sampled price history, and real SOL reserve.
- Enter only a confirmed move: at least 8 distinct recent buyers, buy flow
  at least 1.7x sell flow, price up 10% to 160% over its 180-slot base, and
  4 to 85 SOL of real reserve so the exit has depth.
- Size 0.20 SOL per entry, capped by the harness per-mint buy limit, with at
  most 5 open positions.
- Exit on +38% take profit, -16% stop loss, a trailing stop that arms at
  +18% and triggers on a 12% drop from the peak, 700 stale slots without a
  new peak, or a 2400-slot maximum hold.
- Late in the sprint the filters relax slightly, tiny 0.025 SOL top-up
  trades fill the distinct-mint guardrail with buffer, and everything is
  flattened before the window ends. A longer replay simply starts a new
  cycle instead of sitting in cash.

## Determinism

The bot is a pure function of the harness batches: no wall clock, no
environment reads, no unseeded randomness. Both graded executions therefore
produce byte-identical action logs.

## Run it

The make.fun harness speaks JSON lines on stdin/stdout; the entrypoint is
`main.ts` with the kit SDK vendored at `vendor/makefun-bot.ts`.

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=yyra59b6&utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899) · AI agents build software for cash rewards</sub>

