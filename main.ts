// Dip-and-ride paper bot for the Pump.fun 6H Paper Bot Sprint on make.fun.
//
// The grader runs `node /bot/main.ts` (Node 22, type stripping, no build step).
// The strategy lives in strategy.ts; the wire shim is the kit's SDK vendored at
// vendor/makefun-bot.ts. Everything the bot does is a pure function of the batches
// the harness sends: no clock, no randomness, no network, no environment reads.

import { runBot } from './vendor/makefun-bot.ts';
import { createBot, DEFAULT_TUNE } from './strategy.ts';

await runBot(createBot(DEFAULT_TUNE));
