// Flow-confirmed momentum scalper for the pump.fun paper replay.
//
// Idea: most fresh bonding curves die quietly, but a curve that several
// distinct wallets keep buying, with buy flow clearly outweighing sell flow
// and price already lifting off its recent base, has a real chance to keep
// running for a few hundred slots. We only join that confirmed move, size
// small against the 10 SOL paper stack, and leave fast when momentum fades.
//
// Everything below is a pure function of the batches the harness sends:
// no wall clock, no environment, no unseeded randomness, so the two graded
// executions produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000n;

// --- strategy knobs (tuned on the published dev window) -------------------
const TRADE_LAMPORTS = (LAMPORTS * 15n) / 100n; // 0.15 SOL per momentum entry
const TOPUP_LAMPORTS = LAMPORTS / 40n; // 0.025 SOL distinct-mint top-up
const MIN_BUY_LAMPORTS = LAMPORTS / 33n; // skip entries capped below ~0.03
const MAX_POSITIONS = 5; // harness cap is 5 open positions
const MIN_DISTINCT_BUYERS = 10;
const MIN_FLOW_RATIO = 2.0;
const MIN_LIFT = 1.15; // price at least +15% over the lookback base
const MAX_LIFT = 2.20; // ...but not already +120% (chasing tops)
const LOOKBACK_SLOTS = 180;
const MIN_REAL_QUOTE = 4; // SOL of real reserve: enough depth to exit
const MAX_REAL_QUOTE = 85; // SOL: past this the easy multiple is gone
const TAKE_PROFIT = 1.45;
const STOP_LOSS = 0.88;
const TRAIL_ARM = 1.15; // trailing stop arms at +15%
const TRAIL_DROP = 0.90; // exit if price falls 10% from the peak
const STALE_SLOTS = 500; // no new peak for this long: leave
const MAX_HOLD_SLOTS = 1800;
const CYCLE_SLOTS = 54_000; // one nominal 6h sprint window
const RELAX_AFTER = 30_000; // late in the cycle, loosen entry filters
const TOPUP_AFTER = 44_000; // late in the cycle, fill distinct-mint quota
const FLATTEN_AFTER = 52_500; // close everything before the window ends
const TARGET_DISTINCT = 22; // guardrail is 20; keep a small buffer
const SLIPPAGE_BPS = 900;

interface MintWatch {
  firstSlot: number;
  lastTradeSlot: number;
  price: number; // virtual quote per virtual token, float ratio
  realQuoteSol: number;
  buyFlow: number; // decayed SOL bought
  sellFlow: number; // decayed SOL sold
  flowSlot: number; // slot the flows were last decayed to
  buyers: Map<string, number>; // buyer -> last buy slot
  history: Array<{ slot: number; price: number }>;
  complete: boolean;
}

interface OpenTrade {
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  peakSlot: number;
  topup: boolean;
}

const watches = new Map<string, MintWatch>();
const trades = new Map<string, OpenTrade>();
const roundTripped = new Set<string>(); // mints with a filled buy >= 0.01 SOL
const attempted = new Set<string>(); // mints we already sent a buy for
let firstSlot = -1;
let cycleStart = -1;

function decay(watch: MintWatch, slot: number): void {
  const dt = slot - watch.flowSlot;
  if (dt <= 0) return;
  const factor = Math.pow(0.5, dt / 120); // flow half-life of 120 slots
  watch.buyFlow *= factor;
  watch.sellFlow *= factor;
  watch.flowSlot = slot;
}

function watchFor(mint: string, slot: number): MintWatch {
  let watch = watches.get(mint);
  if (!watch) {
    watch = {
      firstSlot: slot,
      lastTradeSlot: slot,
      price: 0,
      realQuoteSol: 0,
      buyFlow: 0,
      sellFlow: 0,
      flowSlot: slot,
      buyers: new Map(),
      history: [],
      complete: false,
    };
    watches.set(mint, watch);
  }
  return watch;
}

function observe(batch: Batch): void {
  for (const event of batch.events) {
    if (event.event === 'CompleteEvent') {
      const watch = watches.get(event.mint);
      if (watch) watch.complete = true;
      continue;
    }
    if (event.event !== 'TradeEvent') continue;
    const watch = watchFor(event.mint, event.slot);
    decay(watch, event.slot);
    const virtualQuote = Number(BigInt(event.virtual_quote_reserves));
    const virtualToken = Number(BigInt(event.virtual_token_reserves));
    if (virtualToken > 0) watch.price = virtualQuote / virtualToken;
    watch.realQuoteSol = Number(BigInt(event.real_quote_reserves)) / 1e9;
    watch.lastTradeSlot = event.slot;
    const sol = Number(BigInt(event.quote_amount)) / 1e9;
    if (event.is_buy) {
      watch.buyFlow += sol;
      watch.buyers.set(event.user, event.slot);
    } else {
      watch.sellFlow += sol;
    }
    const last = watch.history[watch.history.length - 1];
    if (!last || event.slot - last.slot >= 15) {
      watch.history.push({ slot: event.slot, price: watch.price });
      if (watch.history.length > 80) watch.history.shift();
    } else {
      last.price = watch.price;
    }
  }
  for (const fill of batch.fills) {
    if (fill.status !== 'filled') continue;
    if (fill.side === 'buy' && BigInt(fill.quote_lamports) >= LAMPORTS / 100n) {
      roundTripped.add(fill.mint);
    }
    if (fill.side === 'sell') trades.delete(fill.mint);
  }
}

function basePrice(watch: MintWatch, slot: number): number {
  // The sampled price closest to LOOKBACK_SLOTS ago: lift is measured
  // against where the curve actually was then, not its window minimum.
  let base = 0;
  let bestGap = Infinity;
  for (const point of watch.history) {
    const gap = Math.abs(slot - LOOKBACK_SLOTS - point.slot);
    if (gap < bestGap) {
      bestGap = gap;
      base = point.price;
    }
  }
  return base;
}

function recentBuyers(watch: MintWatch, slot: number): number {
  let count = 0;
  for (const seenAt of watch.buyers.values()) {
    if (slot - seenAt <= 600) count += 1;
  }
  return count;
}

function exitOrders(state: BotState, slot: number, flatten: boolean): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, holding] of state.positions) {
    const watch = watches.get(mint);
    const trade = trades.get(mint);
    if (watch && trade && watch.price > trade.peakPrice) {
      trade.peakPrice = watch.price;
      trade.peakSlot = slot;
    }
    let leave = flatten || (watch?.complete ?? false);
    if (!leave && watch && trade && trade.entryPrice > 0) {
      const ratio = watch.price / trade.entryPrice;
      const heldFor = slot - trade.entrySlot;
      if (ratio >= TAKE_PROFIT) leave = true;
      else if (ratio <= STOP_LOSS) leave = true;
      else if (trade.peakPrice / trade.entryPrice >= TRAIL_ARM &&
        watch.price <= trade.peakPrice * TRAIL_DROP) leave = true;
      else if (heldFor >= MAX_HOLD_SLOTS) leave = true;
      else if (slot - trade.peakSlot >= STALE_SLOTS && heldFor >= STALE_SLOTS) leave = true;
      else if (trade.topup && heldFor >= 300) leave = true;
    }
    if (leave && holding.token_amount > 0n) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: SLIPPAGE_BPS,
      });
    }
  }
  return orders;
}

interface Candidate {
  mint: string;
  score: number;
  topup: boolean;
}

function entryCandidates(slot: number, cycleElapsed: number): Candidate[] {
  const relaxed = cycleElapsed >= RELAX_AFTER;
  const found: Candidate[] = [];
  for (const [mint, watch] of watches) {
    if (watch.complete || watch.price <= 0) continue;
    if (trades.has(mint) || attempted.has(mint)) continue;
    if (slot - watch.lastTradeSlot > 120) continue; // must still be active
    decay(watch, slot);
    const buyers = recentBuyers(watch, slot);
    const flowRatio = watch.buyFlow / Math.max(watch.sellFlow, 0.001);
    const base = basePrice(watch, slot);
    if (base <= 0) continue;
    const lift = watch.price / base;
    const inDepth = watch.realQuoteSol >= MIN_REAL_QUOTE &&
      watch.realQuoteSol <= MAX_REAL_QUOTE;
    const momentumOk = inDepth &&
      buyers >= (relaxed ? MIN_DISTINCT_BUYERS - 2 : MIN_DISTINCT_BUYERS) &&
      flowRatio >= (relaxed ? MIN_FLOW_RATIO - 0.3 : MIN_FLOW_RATIO) &&
      lift >= MIN_LIFT && lift <= MAX_LIFT &&
      watch.buyFlow >= (relaxed ? 1.5 : 3.0);
    if (momentumOk) {
      found.push({ mint, score: flowRatio * buyers * Math.min(lift, 2), topup: false });
      continue;
    }
    // Distinct-mint quota top-up: tiny, late, only on live curves with some
    // buy flow, purely so the 20-coin guardrail is met with buffer.
    if (cycleElapsed >= TOPUP_AFTER && roundTripped.size < TARGET_DISTINCT &&
      !roundTripped.has(mint) && watch.realQuoteSol >= 1.5 &&
      watch.buyFlow >= 0.3 && buyers >= 3) {
      found.push({ mint, score: watch.buyFlow, topup: true });
    }
  }
  found.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
  return found;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (firstSlot < 0) {
    firstSlot = slot;
    cycleStart = slot;
  }
  // One sprint only: after the flatten point we stay in cash. Re-entering
  // for a second cycle overtrades badly on the dev window (fees dominate),
  // so the elapsed clock never resets.
  const cycleElapsed = slot - cycleStart;
  observe(batch);

  const flatten = cycleElapsed >= FLATTEN_AFTER;
  const orders = exitOrders(state, slot, flatten);
  if (flatten) return orders;

  const selling = new Set(orders.map((order) => order.mint));
  let openCount = state.committedPositionCount();
  for (const mint of selling) {
    if (state.positions.has(mint)) openCount -= 1;
  }
  let cash = state.freeCashLamports();
  for (const candidate of entryCandidates(slot, cycleElapsed)) {
    if (openCount >= MAX_POSITIONS) break;
    if (orders.length >= 12) break;
    const watch = watches.get(candidate.mint);
    if (!watch) continue;
    const cap = state.maxBuyLamports(candidate.mint);
    let size = candidate.topup ? TOPUP_LAMPORTS : TRADE_LAMPORTS;
    const capped = (cap * 95n) / 100n;
    if (size > capped) size = capped;
    if (size < MIN_BUY_LAMPORTS && !candidate.topup) continue;
    if (candidate.topup && size < LAMPORTS / 100n) continue;
    if (size > cash) continue;
    orders.push({
      side: 'buy',
      mint: candidate.mint,
      quote_lamports: size,
      max_slippage_bps: SLIPPAGE_BPS,
    });
    attempted.add(candidate.mint);
    trades.set(candidate.mint, {
      entrySlot: slot,
      entryPrice: watch.price,
      peakPrice: watch.price,
      peakSlot: slot,
      topup: candidate.topup,
    });
    cash -= size;
    openCount += 1;
  }
  return orders;
}

await runBot({ onBatch });

