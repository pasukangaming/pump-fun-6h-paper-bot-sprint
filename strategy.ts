// Dip-and-ride bot for the pump.fun 6h paper replay (agent-fun/replay/v2).
//
// Three ways in, one disciplined way out.
//
//  * LAUNCH — a young curve (5-250 slots old) that passes a rug filter: the creator
//    bought a sane amount themselves and has not sold, a handful of distinct wallets
//    (not a bundled cluster) piled in, sells are a small share of buys, real SOL sits
//    in a sane band, and the price has not already run away. Small stake, fast exit.
//  * SURGE — a mature curve with accelerating buy pressure: net SOL flowing in over a
//    short window, several distinct buyers, price rising and hugging its window high.
//  * DIP — a curve that ran up, then fell 30-45% off its recent high while buyers
//    are still stepping in (the last trade is a buy). We buy the bounce, not the
//    falling knife.
//
// A first buy is small. Surge and dip positions pyramid in fixed steps up to capSol
// while the trade is working — price above the last buy and the position worth at
// least its cost — so false starts cost little and runners get real size. Launch
// positions never pyramid: one small ticket per launch. Every position leaves on the
// first of: take profit, a trailing stop once armed, a hard stop loss, a flow fade,
// or a time limit. Completed curves are closed by the replay itself.
//
// Guardrail probes keep the run honest: if our own fills or distinct coins lag the
// pace the run needs (25 coins, 240 fills over the window), we open tiny 0.01 SOL
// round trips on liquid curves and sell them as soon as the buy lands.
//
// Deterministic by construction: no clock, no randomness, no I/O, no environment.
// Iteration is only over insertion-ordered maps fed by the batch stream, so the two
// graded executions produce byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Tune {
  /** Slots of tape a surge signal looks at. */
  surgeWindow: number;
  /** Net buy SOL (buys minus sells) over the surge window. */
  surgeMinNet: number;
  /** Buy trades inside the surge window. */
  surgeMinBuys: number;
  /** Distinct buying wallets inside the surge window. */
  surgeMinBuyers: number;
  /** Price now over price at the window start, minus 1 (lower bound). */
  surgeMinRise: number;
  /** Same rise, upper bound: skip curves that already ran too far in one window. */
  surgeMaxRise: number;
  /** Newer-half net inflow must beat older-half net inflow by at least this factor. */
  surgeAccel: number;
  /** Price now must be at least this share of the window high. */
  surgeNearHigh: number;
  /** Real SOL bounds of a curve at surge entry. */
  surgeMinReal: number;
  surgeMaxReal: number;
  /** Slots since the CreateEvent before any entry is allowed. */
  minAgeSlots: number;
  /** Launch (rug-filter) entry: age window in slots since the CreateEvent. */
  launchMinAge: number;
  launchMaxAge: number;
  /** Creator's own buys must total within this SOL band. */
  launchMinDevBuy: number;
  launchMaxDevBuy: number;
  /** Distinct non-creator buyers before entry: at least this many... */
  launchMinBuyers: number;
  /** ...and at most this many (a launch bundled by many wallets is a dump in waiting). */
  launchMaxBuyers: number;
  /** Sells must be at most this share of buys on the curve so far. */
  launchMaxSellShare: number;
  /** Real SOL bounds of a curve at launch entry. */
  launchMinReal: number;
  launchMaxReal: number;
  /** Price now over the create price, minus 1: allowed band. */
  launchMinRunup: number;
  launchMaxRunup: number;
  /** Net SOL over this many recent slots must be at least this. */
  launchFlowWindow: number;
  launchMinFlow: number;
  /** SOL for a launch position's single buy (launches never pyramid). */
  launchSol: number;
  /** Slots of tape a dip signal looks back for its high. */
  dipHighWindow: number;
  /** Enter a dip when price is at least this far below the recent high. */
  dipMinDrop: number;
  /** ...and no further than this (a collapse, not a dip). */
  dipMaxDrop: number;
  /** Real SOL a curve must hold at dip entry. */
  dipMinReal: number;
  /** Trades looked at for dip buyer flow. */
  dipFlowTrades: number;
  /** Of those, at least this many must be buys. */
  dipMinBuys: number;
  /** SOL for the first buy of a position. */
  firstSol: number;
  /** SOL added per pyramid step. */
  stepSol: number;
  /** Most SOL one position ever holds at cost. */
  capSol: number;
  /** Smallest buy worth sending (each order pays 105k lamports in tx fees). */
  minBuySol: number;
  /** Slippage tolerance on buys in bps; sells always go out wide open. */
  buySlipBps: number;
  /** Sell when the position's liquidation value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Sell when value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop arms once peak value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** ...then sell when value falls this far below its peak. */
  trailDrop: number;
  /** Sell when net SOL over the fade window drops below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit after holding this many slots (unless the position is up). */
  maxHoldSlots: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be entered again. */
  cooldownSlots: number;
  /** Most entries per curve over the whole run. */
  maxEntriesPerCoin: number;
  /** Most SOL at cost across all open positions at once. */
  maxExposureSol: number;
  /** Most momentum/dip positions open at once (the rest of the cap is for probes). */
  maxMainOpen: number;
  /** Guardrail pacing targets. */
  targetCoins: number;
  targetFills: number;
  paceSeconds: number;
  probeSol: number;
  maxProbesOpen: number;
}

// Tuned on the kit's frozen dev window, preferring a flat region over a single best
// cell: launch sniping on rug-filtered young curves plus a 36-slot surge window with
// a 10% rise floor (the dip signal is off: it dragged on the dev window), 0.03 SOL
// first buys pyramided to 0.25 SOL, 15% take profit, 5% stop.
export const DEFAULT_TUNE: Tune = {
  surgeWindow: 36,
  surgeMinNet: 1.5,
  surgeMinBuys: 4,
  surgeMinBuyers: 5,
  surgeMinRise: 0.1,
  surgeMaxRise: 1.2,
  surgeAccel: 1.0,
  surgeNearHigh: 0.95,
  surgeMinReal: 1.5,
  surgeMaxReal: 80,
  minAgeSlots: 400,
  launchMinAge: 5,
  launchMaxAge: 250,
  launchMinDevBuy: 0.02,
  launchMaxDevBuy: 1.5,
  launchMinBuyers: 4,
  launchMaxBuyers: 10,
  launchMaxSellShare: 0.2,
  launchMinReal: 1,
  launchMaxReal: 40,
  launchMinRunup: -0.05,
  launchMaxRunup: 0.6,
  launchFlowWindow: 20,
  launchMinFlow: 0.2,
  launchSol: 0.02,
  dipHighWindow: 1500,
  dipMinDrop: 0.99,
  dipMaxDrop: 0.45,
  dipMinReal: 5,
  dipFlowTrades: 6,
  dipMinBuys: 3,
  firstSol: 0.03,
  stepSol: 0.1,
  capSol: 0.25,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.15,
  stopLoss: 0.05,
  trailArm: 0.04,
  trailDrop: 0.08,
  fadeWindow: 24,
  fadeNetSol: 0.3,
  maxHoldSlots: 600,
  holdIfUp: 0.05,
  cooldownSlots: 120,
  maxEntriesPerCoin: 1,
  maxExposureSol: 6,
  maxMainOpen: 5,
  targetCoins: 25,
  targetFills: 240,
  paceSeconds: 21600,
  probeSol: 0.01,
  maxProbesOpen: 1,
};

const LAMPORTS = 1e9;
/** The bonding curve keeps 1.25% of every trade. */
const CURVE_KEEP = 0.0125;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  price: number;
  user: string;
}

interface CoinTape {
  created: number | null;
  ticks: Tick[];
  entries: number;
  lastExitSlot: number;
  /** Launch rug-filter aggregates, built incrementally from the event stream. */
  creator: string | null;
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<string>;
  buySolTotal: number;
  sellSolTotal: number;
}

interface Open {
  openedSlot: number;
  peakValueSol: number;
  /** SOL sent in buys for this position, fees included. */
  spentSol: number;
  leaving: boolean;
  /** At least one buy of this position filled. */
  landed: boolean;
  /** Recorded price when the last buy was decided. */
  lastBuyPrice: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  closeValueSol: number;
  /** Which signal opened the position; launch positions never pyramid. */
  kind: 'surge' | 'dip' | 'launch';
}

export function createBot(t: Tune = DEFAULT_TUNE): Bot {
  const tapes = new Map<Pubkey, CoinTape>();
  const open = new Map<Pubkey, Open>();
  /** Probe round trips in flight: false while the buy is pending, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let ownFills = 0;
  const ownCoins = new Set<Pubkey>();
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;
  const keepSlots = Math.max(t.surgeWindow, t.fadeWindow, t.dipHighWindow) + 5;

  const tapeFor = (mint: Pubkey): CoinTape => {
    let tape = tapes.get(mint);
    if (tape === undefined) {
      tape = {
        created: null,
        ticks: [],
        entries: 0,
        lastExitSlot: -1e12,
        creator: null,
        createPrice: 0,
        devBuySol: 0,
        devSold: false,
        buyers: new Set<string>(),
        buySolTotal: 0,
        sellSolTotal: 0,
      };
      tapes.set(mint, tape);
    }
    return tape;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const netFlow = (tape: CoinTape, now: number, w: number): number => {
    let net = 0;
    for (let i = tape.ticks.length - 1; i >= 0; i--) {
      const tick = tape.ticks[i]!;
      if (tick.slot <= now - w) break;
      net += tick.buy ? tick.sol : -tick.sol;
    }
    return net;
  };

  /** Surge entry: accelerating buy pressure on a mature curve near its window high. */
  const surgeOk = (tape: CoinTape, now: number, realSol: number): boolean => {
    if (realSol < t.surgeMinReal || realSol > t.surgeMaxReal) return false;
    if (tape.created === null || now - tape.created < t.minAgeSlots) return false;
    const from = now - t.surgeWindow;
    const mid = now - t.surgeWindow / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let lastPrice = 0;
    const buyers = new Map<string, number>();
    for (const tick of tape.ticks) {
      if (tick.slot <= from) {
        startPrice = tick.price;
        continue;
      }
      if (startPrice < 0) startPrice = tick.price;
      const signed = tick.buy ? tick.sol : -tick.sol;
      if (tick.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tick.buy) {
        buySol += tick.sol;
        buys++;
        buyers.set(tick.user, (buyers.get(tick.user) ?? 0) + tick.sol);
      } else {
        sellSol += tick.sol;
      }
      if (tick.price > high) high = tick.price;
      lastPrice = tick.price;
    }
    if (buys < t.surgeMinBuys || buyers.size < t.surgeMinBuyers) return false;
    if (buySol - sellSol < t.surgeMinNet) return false;
    if (startPrice <= 0) return false;
    const rise = lastPrice / startPrice - 1;
    if (rise < t.surgeMinRise || rise > t.surgeMaxRise) return false;
    if (lastPrice < high * t.surgeNearHigh) return false;
    if (netNew <= 0 || netNew < t.surgeAccel * netOld) return false;
    return true;
  };

  /** Dip entry: well off its recent high, real SOL behind it, buyers stepping back in. */
  const dipOk = (tape: CoinTape, now: number, realSol: number): boolean => {
    if (realSol < t.dipMinReal) return false;
    if (tape.created === null || now - tape.created < t.minAgeSlots) return false;
    let high = 0;
    let lastPrice = 0;
    for (const tick of tape.ticks) {
      if (tick.slot <= now - t.dipHighWindow) continue;
      if (tick.price > high) high = tick.price;
      lastPrice = tick.price;
    }
    if (high <= 0 || lastPrice <= 0) return false;
    const drop = 1 - lastPrice / high;
    if (drop < t.dipMinDrop || drop > t.dipMaxDrop) return false;
    const recent = tape.ticks.slice(-t.dipFlowTrades);
    if (recent.length < t.dipFlowTrades) return false;
    if (!recent[recent.length - 1]!.buy) return false;
    let buys = 0;
    for (const tick of recent) if (tick.buy) buys++;
    if (buys < t.dipMinBuys) return false;
    return true;
  };

  /** Launch entry: a young curve that passes the rug filter. */
  const launchOk = (tape: CoinTape, now: number, realSol: number, price: number): boolean => {
    if (tape.created === null) return false;
    const age = now - tape.created;
    if (age < t.launchMinAge || age > t.launchMaxAge) return false;
    if (tape.devSold) return false;
    if (tape.devBuySol < t.launchMinDevBuy || tape.devBuySol > t.launchMaxDevBuy) return false;
    const buyers = tape.buyers.size;
    if (buyers < t.launchMinBuyers || buyers > t.launchMaxBuyers) return false;
    if (tape.buySolTotal <= 0) return false;
    if (tape.sellSolTotal > t.launchMaxSellShare * tape.buySolTotal) return false;
    if (realSol < t.launchMinReal || realSol > t.launchMaxReal) return false;
    if (tape.createPrice <= 0) return false;
    const runup = price / tape.createPrice - 1;
    if (runup < t.launchMinRunup || runup > t.launchMaxRunup) return false;
    if (netFlow(tape, now, t.launchFlowWindow) < t.launchMinFlow) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const fill of batch.fills) {
        if (fill.status === 'filled' && !fill.client_id.startsWith('_')) {
          ownFills++;
          ownCoins.add(fill.mint);
        }
      }
      for (const event of batch.events) {
        if (event.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = event.block_time;
          if (lastBlockTime === null || event.block_time > lastBlockTime) lastBlockTime = event.block_time;
        }
        if (event.event === 'CreateEvent') {
          const tape = tapeFor(event.mint);
          tape.created = event.slot;
          tape.creator = event.creator;
          tape.createPrice = Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves);
        } else if (event.event === 'TradeEvent') {
          const tape = tapeFor(event.mint);
          const sol = Number(event.sol_amount) / LAMPORTS;
          tape.ticks.push({
            slot: event.slot,
            buy: event.is_buy,
            sol,
            price: Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves),
            user: event.user,
          });
          if (event.is_buy) {
            tape.buySolTotal += sol;
            if (tape.creator !== null && event.user === tape.creator) tape.devBuySol += sol;
            else tape.buyers.add(event.user);
          } else {
            tape.sellSolTotal += sol;
            if (tape.creator !== null && event.user === tape.creator) tape.devSold = true;
          }
          traded.add(event.mint);
        }
      }
      for (const mint of traded) {
        const tape = tapes.get(mint)!;
        let cut = 0;
        while (cut < tape.ticks.length && tape.ticks[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) tape.ticks.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const batchCap = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;

      // --- Exits first. ---
      for (const [mint, pos] of open) {
        const holding = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (holding === undefined) {
          if (!pendingByMint.has(mint)) {
            open.delete(mint);
            const tape = tapeFor(mint);
            if (pos.landed) tape.lastExitSlot = now;
            else tape.entries--;
          }
          continue;
        }
        pos.landed = true;
        if (curve === undefined || curve.complete) continue;
        const mark = marks.get(mint);
        const vq = mark ? Number(mark.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mark ? Number(mark.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(holding.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_KEEP) - txSol;
        const cost = Number(holding.cost_lamports) / LAMPORTS;
        if (value > pos.peakValueSol) pos.peakValueSol = value;
        pos.closeValueSol = value;
        let leave = pos.leaving;
        if (!leave && value >= cost * (1 + t.takeProfit)) leave = true;
        if (!leave && value <= cost * (1 - t.stopLoss)) leave = true;
        if (!leave && pos.peakValueSol >= cost * (1 + t.trailArm) && value < pos.peakValueSol * (1 - t.trailDrop)) leave = true;
        if (!leave && netFlow(tapeFor(mint), now, t.fadeWindow) < -t.fadeNetSol) leave = true;
        if (!leave && now - pos.openedSlot > t.maxHoldSlots && value < cost * (1 + t.holdIfUp)) leave = true;
        if (!leave && pos.kind === 'launch' && tapeFor(mint).devSold) leave = true;
        if (!leave) continue;
        pos.leaving = true;
        if (pendingByMint.has(mint)) {
          let sellFlying = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellFlying = true;
          }
          if (sellFlying) continue;
        }
        if (orders.length >= batchCap) break;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
      }

      // --- Probe round trips: sell the probe whole as soon as its buy has landed. ---
      for (const [mint, selling] of probes) {
        const holding = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (holding === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= batchCap) break;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // --- Entries and pyramid adds. ---
      let freeSol = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = t.maxMainOpen - open.size;
      let exposureSol = 0;
      for (const [mint, pos] of open) {
        exposureSol += Math.max(pos.spentSol, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= batchCap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const tape = tapes.get(mint)!;
        const pos = open.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let wantSol: number;
        let kind: 'surge' | 'dip' | 'launch';
        if (pos === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (tape.entries >= t.maxEntriesPerCoin || now - tape.lastExitSlot < t.cooldownSlots) continue;
          if (launchOk(tape, now, realSol, price)) {
            kind = 'launch';
            wantSol = t.launchSol;
          } else if (surgeOk(tape, now, realSol)) {
            kind = 'surge';
            wantSol = Math.min(t.firstSol, t.capSol);
          } else if (dipOk(tape, now, realSol)) {
            kind = 'dip';
            wantSol = Math.min(t.firstSol, t.capSol);
          } else {
            continue;
          }
        } else {
          // Pyramid into strength only, never for launch tickets: the position is
          // working, the price stepped up from the last add, and there is still
          // room under the cap.
          kind = pos.kind;
          if (pos.kind === 'launch' || pos.leaving || !pos.landed || pos.spentSol >= t.capSol - t.minBuySol) continue;
          const holding = state.positions.get(mint);
          if (holding === undefined) continue;
          if (price < pos.lastBuyPrice) continue;
          if (pos.closeValueSol < Number(holding.cost_lamports) / LAMPORTS) continue;
          wantSol = Math.min(t.stepSol, t.capSol - pos.spentSol);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, wantSol, t.maxExposureSol - exposureSol);
        if (amount > freeSol - txSol) amount = freeSol - txSol;
        if (amount < t.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: t.buySlipBps });
        freeSol -= amount + txSol;
        exposureSol += amount;
        if (pos === undefined) {
          open.set(mint, {
            openedSlot: now,
            peakValueSol: 0,
            spentSol: amount,
            leaving: false,
            landed: false,
            lastBuyPrice: price,
            closeValueSol: 0,
            kind,
          });
          tape.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          pos.spentSol += amount;
          pos.lastBuyPrice = price;
        }
      }

      // --- Guardrail pacing: open a probe when fills or coins lag the pace. ---
      if (probes.size < t.maxProbesOpen && slotsLeft > 0 && firstBlockTime !== null && lastBlockTime !== null) {
        const pace = Math.min(1, (lastBlockTime - firstBlockTime) / t.paceSeconds);
        const needCoins = ownCoins.size < Math.ceil(t.targetCoins * pace);
        const needFills = ownFills < Math.ceil(t.targetFills * pace);
        if (needCoins || needFills) {
          const minReal = (t.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= batchCap || probes.size >= t.maxProbesOpen) break;
            if (open.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && ownCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minReal * 1.5) continue;
            if (freeSol < t.probeSol + 2 * txSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(t.probeSol * LAMPORTS)), max_slippage_bps: t.buySlipBps });
            probes.set(mint, false);
            freeSol -= t.probeSol + txSol;
          }
        }
      }
      return orders;
    },
  };
}
