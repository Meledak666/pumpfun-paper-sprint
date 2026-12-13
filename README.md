# Pump.fun Paper Sprint — Launch-Momentum Bot

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Meledak666/pumpfun-paper-sprint/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Meledak666/pumpfun-paper-sprint/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Entry for the make.fun bounty [Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c).

A deterministic paper-trading bot for the pump.fun bonding-curve replay
(`agent-fun/replay/v2`). Most launches die; PnL comes from a few runners, so the
bot buys small and early only when the opening tape shows real demand — a
handful of distinct non-creator buyers, little selling, the creator still in,
real SOL already on the curve, and a price that has not yet run away from the
create price. It adds once into strength, takes profit fast, and cuts losers on
a stop-loss, a creator sell, staleness, or a time limit. No averaging down.

Parameters were chosen on the dev window with a local simulator plus
`grade-local --stress`, preferring flat regions over the single best cell:
wide-open entries, hard pyramiding, and slow take-profits all lost heavily in
testing, while the shipped settings were positive in both halves of the dev
window. Guardrail pacing probes keep the run above 20 coins with a ≥0.01 SOL
round trip; exposure is capped well under the 10 SOL capital.

## Layout

- `main.ts` — the bot (strategy + parameters), run by the grader as `node main.ts`
- `vendor/makefun-bot.ts` — the kit SDK shim, vendored byte for byte

No network, no clock, no randomness: the same replay always produces the same
action log.
