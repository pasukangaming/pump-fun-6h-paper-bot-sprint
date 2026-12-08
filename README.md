# Pump.fun 6H Paper Bot Sprint — Dip-and-Ride Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/pasukangaming/pump-fun-6h-paper-bot-sprint/rank.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/pasukangaming/pump-fun-6h-paper-bot-sprint/reward.svg)](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the [Pump.fun 6H Paper Bot Sprint](https://make.fun/competitions/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) on make.fun. It trades 10 SOL of paper money on a 6-hour replay of pump.fun bonding-curve events, ranked by net PnL after fees.

## Strategy: dip-and-ride

Three ways in, one disciplined way out — all in `strategy.ts`, tuned on the kit's frozen dev window.

- **Launch entry** — a young curve (5–250 slots old) that passes a rug filter: the creator bought a sane amount themselves and has not sold, a handful of distinct wallets (not a bundled cluster) piled in, sells are a small share of buys, real SOL sits in a sane band, and the price has not already run away. One small 0.02 SOL ticket, never pyramided, exited at once if the creator sells.
- **Surge entry** — a mature curve (past `minAgeSlots` since its CreateEvent) with accelerating buy pressure over a 36-slot window: net SOL flowing in, at least 4 buys from at least 5 distinct wallets, price up 8–120% and hugging its window high, with more inflow in the newer half of the window than the older half.
- **Dip entry** — a curve that ran up and then fell 22–55% off its 1500-slot high while buyers are still stepping in (the last trade is a buy, at least 3 of the last 6 trades are buys) and real SOL of at least 3 behind it.
- **Sizing** — first buy 0.03 SOL, pyramided in 0.10 SOL steps up to 0.40 SOL per position (surge/dip only), only while the trade is working (price above the last buy, position worth at least its cost). Every buy respects the 1%-of-real-reserve size cap and the 5-open-position cap.
- **Exits** — first of: +12% take profit, 10% trailing stop once armed at +5%, −6% hard stop, a flow fade (net SOL under −0.3 over 24 slots), or a 600-slot time limit unless the position is up 5%.
- **Guardrail probes** — if our own fills or distinct coins lag the pace the run needs (25 coins, 240 fills over the window), tiny 0.01 SOL round trips on liquid curves keep the entry above the 20-coin / 0.01 SOL round-trip minimums.

## Determinism

No clock, no randomness, no network, no environment reads. Every decision is a pure function of the batches the harness sends, iterated over insertion-ordered maps, so the two graded executions produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint: hands the tuned strategy to the SDK shim.
- `strategy.ts` — the whole strategy (entries, sizing, exits, probes).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte.
- `LICENSE` — MIT.

## Local grading

From the kit directory (the kit is not part of this repository):

```sh
node --import <keep-dispatcher> cli/makefun.mjs grade-local --kit <kit> --bot <repo> --driver process
node --import <keep-dispatcher> cli/makefun.mjs grade-local --kit <kit> --bot <repo> --driver process --stress 20
```

## License

MIT — see [LICENSE](LICENSE).
