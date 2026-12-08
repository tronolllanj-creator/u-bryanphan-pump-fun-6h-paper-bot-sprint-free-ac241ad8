import {
  type BotState,
  type Batch,
  type OrderInput,
  LAMPORTS_PER_SOL,
} from './vendor/makefun-bot.ts';

// Module State
interface CoinState {
  createdSlot: number;
  creationPrice: bigint;
  creator: string;
  creatorSold: boolean;
  creatorBuyLamports: bigint;
  buyers: Set<string>;
  buyVol: bigint;
  sellVol: bigint;
  entered: boolean;
  exited: boolean;
  firstBuySlot: number;
  lastBuyPrice: bigint;
  lastAddSlot: number;
  adds: number;
  peakPrice: bigint;
  armed: boolean;
}

const COINS = new Map<string, CoinState>();
const PENDING_BUYS = new Map<string, { mint: string; kind: 'first' | 'add' }>();

let buysSent = 0;
let sellsSent = 0;
let clientCounter = 1;

// Constants
const FIRST_BUY = 50_000_000n;
const ADD_BUY = 200_000_000n;
const MAX_ADDS = 3;
const ADD_STEP_NUM = 13n;
const ADD_STEP_DEN = 10n;
const ADD_GAP_SLOTS = 5;
const TRAIL_ARM_NUM = 115n;
const TRAIL_ARM_DEN = 100n;
const TRAIL_KEEP_NUM = 75n;
const TRAIL_KEEP_DEN = 100n;
const STOP_NUM = 80n;
const STOP_DEN = 100n;
const MAX_HOLD_SLOTS = 20000;
const ENTRY_MAX_AGE = 3;
const ENTRY_MIN_BUYERS = 6;
const ENTRY_RISE_NUM = 3n;
const ENTRY_RISE_DEN = 2n;
const ENTRY_MIN_BUY_SHARE_NUM = 6000n;
const ENTRY_MIN_BUY_SHARE_DEN = 10000n;
const CREATOR_MAX_BUY = 500_000_000n;
const MIN_BUY = 10_000_000n;
const MAX_SLIPPAGE_BPS = 500;

// Helper Functions
export function priceOf(vQuote: bigint, vToken: bigint): bigint {
  if (vToken === 0n) return 0n;
  return (vQuote * 1_000_000_000_000n) / vToken;
}

export function fillPriceOf(fill: { quote_lamports: string; token_amount: string }): bigint {
  const tokenAmount = BigInt(fill.token_amount);
  if (tokenAmount === 0n) return 0n;
  return (BigInt(fill.quote_lamports) * 1_000_000_000_000n) / tokenAmount;
}

export function hasPendingSell(state: BotState, mint: string): boolean {
  for (const [, pending] of state.pending) {
    if (pending.order.mint === mint && pending.order.side === 'sell') {
      return true;
    }
  }
  return false;
}

export function hasPendingBuy(state: BotState, mint: string): boolean {
  for (const [, pending] of state.pending) {
    if (pending.order.mint === mint && pending.order.side === 'buy') {
      return true;
    }
  }
  return false;
}

export function curvePrice(state: BotState, mint: string): bigint {
  const curve = state.curves.get(mint);
  if (!curve) return 0n;
  return priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
}

// Main Batch Handler
export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];

  // (1) Process batch.fills
  for (const fill of batch.fills) {
    if (fill.side === 'buy') {
      const pendingBuy = PENDING_BUYS.get(fill.client_id);
      if (pendingBuy) {
        PENDING_BUYS.delete(fill.client_id);
        const coin = COINS.get(pendingBuy.mint);
        if (coin) {
          const fillPrice = fillPriceOf(fill);
          if (pendingBuy.kind === 'first') {
            coin.entered = true;
            coin.firstBuySlot = fill.slot;
            coin.lastBuyPrice = fillPrice;
            coin.lastAddSlot = fill.slot;
            coin.adds = 0;
            coin.peakPrice = fillPrice;
            coin.armed = false;
          } else if (pendingBuy.kind === 'add') {
            coin.adds++;
            coin.lastBuyPrice = fillPrice;
            coin.lastAddSlot = fill.slot;
          }
        }
      }
    }
  }

// Mark exits for entered coins with no position and no pending sell
  for (const [mint, coin] of COINS) {
    if (coin.entered && !coin.exited) {
      const hasPos = state.positions.has(mint);
      const hasSellPending = hasPendingSell(state, mint);
      if (!hasPos && !hasSellPending) {
        coin.exited = true;
      }
    }
  }

  // (2) Process batch.events
  for (const event of batch.events) {
    if (event.event === 'CreateEvent') {
      if (!COINS.has(event.mint)) {
        const creationPrice = priceOf(
          BigInt(event.virtual_sol_reserves),
          BigInt(event.virtual_token_reserves)
        );
        COINS.set(event.mint, {
          createdSlot: event.slot,
          creationPrice,
          creator: event.creator,
          creatorSold: false,
          creatorBuyLamports: 0n,
          buyers: new Set<string>(),
          buyVol: 0n,
          sellVol: 0n,
          entered: false,
          exited: false,
          firstBuySlot: 0,
          lastBuyPrice: 0n,
          lastAddSlot: 0,
          adds: 0,
          peakPrice: 0n,
          armed: false,
        });
      }
    } else if (event.event === 'TradeEvent') {
      let coin = COINS.get(event.mint);
      if (!coin) {
        // Create minimal entry if not exists
        const curve = state.curves.get(event.mint);
        let creationPrice = 0n;
        if (curve) {
          creationPrice = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        } else {
          creationPrice = priceOf(
            BigInt(event.virtual_sol_reserves),
            BigInt(event.virtual_token_reserves)
          );
        }
        coin = {
          createdSlot: event.slot,
          creationPrice,
          creator: event.creator,
          creatorSold: false,
          creatorBuyLamports: 0n,
          buyers: new Set<string>(),
          buyVol: 0n,
          sellVol: 0n,
          entered: false,
          exited: false,
          firstBuySlot: 0,
          lastBuyPrice: 0n,
          lastAddSlot: 0,
          adds: 0,
          peakPrice: 0n,
          armed: false,
        };
        COINS.set(event.mint, coin);
      }

      const solAmount = BigInt(event.sol_amount);
      if (event.is_buy) {
        coin.buyers.add(event.user);
        coin.buyVol += solAmount;
      } else {
        coin.sellVol += solAmount;
      }

      if (event.user === coin.creator) {
        if (event.is_buy) {
          coin.creatorBuyLamports += solAmount;
        } else {
          coin.creatorSold = true;
        }
      }
    } else if (event.event === 'CompleteEvent') {
      // CompleteEvent: nothing specific needed here, state.curves tracks complete
    }
  }

  // (3) Exits, in COINS insertion order
  for (const [mint, coin] of COINS) {
    const pos = state.positions.get(mint);
    if (!pos) continue;

    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;

    if (hasPendingSell(state, mint)) continue;

    const avgCost = (pos.cost_lamports * 1_000_000_000_000n) / pos.token_amount;
    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);

    let shouldSell = false;

    if (!coin.armed) {
      if (price * TRAIL_ARM_DEN >= avgCost * TRAIL_ARM_NUM) {
        coin.armed = true;
        coin.peakPrice = price;
      }
    }

    if (coin.armed) {
      if (price > coin.peakPrice) {
        coin.peakPrice = price;
      }
      if (price * TRAIL_KEEP_DEN <= coin.peakPrice * TRAIL_KEEP_NUM) {
        shouldSell = true;
      }
    } else {
      if (price * STOP_DEN <= avgCost * STOP_NUM) {
        shouldSell = true;
      }
    }

    if (state.slot - coin.firstBuySlot >= MAX_HOLD_SLOTS) {
      shouldSell = true;
    }

    if (shouldSell) {
      const clientId = 's' + (++clientCounter);
      sellsSent++;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: clientId,
      });
    }
  }

  // (4) Adds, in COINS insertion order
  for (const [mint, coin] of COINS) {
    if (!coin.entered || coin.exited) continue;
    if (!state.positions.has(mint)) continue;
    if (coin.adds >= MAX_ADDS) continue;
    if (hasPendingBuy(state, mint)) continue;

    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;

    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);

    if (
      price * ADD_STEP_DEN >= coin.lastBuyPrice * ADD_STEP_NUM &&
      state.slot - coin.lastAddSlot >= ADD_GAP_SLOTS
    ) {
      const maxBuy = state.maxBuyLamports(mint);
      const amount = ADD_BUY < maxBuy ? ADD_BUY : maxBuy;

      if (amount >= MIN_BUY && state.freeCashLamports() >= amount + state.txFeeLamports()) {
        const clientId = 'b' + (++clientCounter);
        buysSent++;
        PENDING_BUYS.set(clientId, { mint, kind: 'add' });
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: amount,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: clientId,
        });
      }
    }
  }

  // (5) Entries
  // Gather mints touched by this batch's TradeEvents
  const touchedMints = new Set<string>();
  for (const event of batch.events) {
    if (event.event === 'TradeEvent') {
      touchedMints.add(event.mint);
    }
  }

  for (const mint of touchedMints) {
    const coin = COINS.get(mint);
    if (!coin) continue;
    if (coin.entered || coin.exited) continue;
    if (state.positions.has(mint)) continue;
    if (hasPendingBuy(state, mint)) continue;

    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;

    const age = state.slot - coin.createdSlot;
    if (age > ENTRY_MAX_AGE) continue;
    if (coin.buyers.size < ENTRY_MIN_BUYERS) continue;

    const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
    if (price * ENTRY_RISE_DEN < coin.creationPrice * ENTRY_RISE_NUM) continue;

    const totalVol = coin.buyVol + coin.sellVol;
    if (totalVol > 0n) {
      if (coin.buyVol * ENTRY_MIN_BUY_SHARE_DEN < totalVol * ENTRY_MIN_BUY_SHARE_NUM) {
        continue;
      }
    } else {
      continue;
    }

    if (coin.creatorSold) continue;
    if (coin.creatorBuyLamports > CREATOR_MAX_BUY) continue;

    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) continue;

    const maxBuy = state.maxBuyLamports(mint);
    const amount = FIRST_BUY < maxBuy ? FIRST_BUY : maxBuy;

    if (amount >= MIN_BUY && state.freeCashLamports() >= amount + state.txFeeLamports()) {
      const clientId = 'b' + (++clientCounter);
      buysSent++;
      PENDING_BUYS.set(clientId, { mint, kind: 'first' });
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: amount,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: clientId,
      });

      // Respect max orders per batch cap if needed
      if (orders.length >= state.hello.caps.max_orders_per_batch) {
        break;
      }
    }
  }

  return orders;
}

export function summarize(state: BotState): string {
    const cashSol = (Number(state.cash) / 1e9).toFixed(4);
    const openCount = state.positions.size;
    let enteredCount = 0;
    let exitedCount = 0;
    for (const coin of COINS.values()) {
        if (coin.entered) enteredCount++;
        if (coin.exited) exitedCount++;
    }
    const curvesSize = COINS.size;
    return `FIRST LIGHT done cash=${cashSol} open=${openCount} entered=${enteredCount} exited=${exitedCount} buys=${buysSent} sells=${sellsSent} curves=${curvesSize}`;
}
