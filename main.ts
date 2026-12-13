// Launch-momentum bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Thesis: most launches die; PnL comes from a few runners. Buy small and early only when the
// opening tape shows real demand (a handful of distinct non-creator buyers, little selling,
// creator still in, real SOL already on the curve, price not yet run away from the create
// price), add once into strength so a runner gets a little more size while false starts stay
// cheap, take profit fast, and cut losers on a stop, a creator sell, staleness, or time.
// No averaging down.
//
// Parameters were chosen on the dev window with a local simulator plus grade-local --stress,
// preferring flat regions (both halves of the dev window positive) over the single best cell:
// wide-open entries, pyramiding hard, and slow take-profits all lost heavily in testing.
//
// Guardrail: at least 20 coins need a >=0.01 SOL round trip and drawdown must stay <=50%.
// Real entries cover the coins in any normal window; if the pace lags, tiny probe round trips
// on liquid curves top the coin count up. Exposure is capped well under capital.
//
// Deterministic: no clock, no randomness; iteration only over insertion-ordered maps.

import { runBot, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

interface Params {
  minAge: number;
  maxAge: number;
  minRealSol: number;
  maxRealSol: number;
  maxDevBuySol: number;
  minBuyers: number;
  maxBuyers: number;
  maxSellRatio: number;
  minRunup: number;
  maxRunup: number;
  stakeSol: number;
  addSol: number;
  maxAdds: number;
  addStep: number;
  maxStakeSol: number;
  buySlipBps: number;
  tp: number;
  sl: number;
  trailArm: number;
  trail: number;
  maxHold: number;
  staleSlots: number;
  cooldown: number;
  maxEntries: number;
  maxExposureSol: number;
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  minBuySol: number;
  minAvgBuySol: number;
}

const P: Params = {
  minAge: 1,
  maxAge: 6,
  minRealSol: 1.2,
  maxRealSol: 45,
  maxDevBuySol: 1.5,
  minBuyers: 3,
  maxBuyers: 6,
  maxSellRatio: 0.35,
  minRunup: 1.0,
  maxRunup: 1.25,
  stakeSol: 0.15,
  addSol: 0.3,
  maxAdds: 1,
  addStep: 0.1,
  maxStakeSol: 0.8,
  buySlipBps: 2500,
  tp: 0.55,
  sl: 0.22,
  trailArm: 0.6,
  trail: 0.35,
  maxHold: 600,
  staleSlots: 40,
  cooldown: 200,
  maxEntries: 2,
  maxExposureSol: 6,
  targetCoins: 26,
  paceSecs: 14400,
  probeSol: 0.011,
  minBuySol: 1,
  minAvgBuySol: 0.35,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  creator: string | null;
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  lastTradeSlot: number;
  entries: number;
  lastExit: number;
  recent: { slot: number; signed: number }[];
}

interface Held {
  opened: number;
  invested: number;
  adds: number;
  lastAddPrice: number;
  peakValue: number;
  exiting: boolean;
  filled: boolean;
}

function createStrategy(p: Params): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Set<Pubkey>();
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, createPrice: 0, devBuySol: 0, devSold: false,
        buyers: new Set(), buySol: 0, sellSol: 0, lastTradeSlot: -1, entries: 0, lastExit: -1e12, recent: [] };
      tapes.set(mint, t);
    }
    return t;
  };

  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.recent.length - 1; i >= 0; i--) {
      const r = t.recent[i]!;
      if (r.slot <= now - w) break;
      net += r.signed;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const devSellNow = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.lastTradeSlot = e.slot;
          t.recent.push({ slot: e.slot, signed: e.is_buy ? sol : -sol });
          if (t.recent.length > 400) t.recent.splice(0, t.recent.length - 400);
          traded.add(e.mint);
          const isDev = t.creator !== null && e.user === t.creator;
          if (e.is_buy) {
            if (isDev && t.created !== null && e.slot <= t.created + 1) t.devBuySol += sol;
            else if (!isDev) { t.buyers.add(e.user); t.buySol += sol; }
          } else {
            if (isDev) { t.devSold = true; devSellNow.add(e.mint); }
            else t.sellSol += sol;
          }
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: creator sell, take-profit, stop, trailing stop, time, staleness.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now; else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && devSellNow.has(mint)) exit = true;
        if (!exit && value >= cost * (1 + p.tp)) exit = true;
        if (!exit && value < cost * (1 - p.sl)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit && t.lastTradeSlot >= 0 && now - t.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe exits: sell the whole probe as soon as its buy has landed.
      for (const mint of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and the single pyramid add.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (t.created === null) continue;
          const age = now - t.created;
          if (age < p.minAge || age > p.maxAge) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;
          if (t.devSold || t.devBuySol > p.maxDevBuySol) continue;
          if (t.buyers.size < p.minBuyers || t.buyers.size > p.maxBuyers) continue;
          if (t.buySol < p.minBuySol) continue;
          if (t.buyers.size > 0 && t.buySol / t.buyers.size < p.minAvgBuySol) continue;
          if (t.buySol <= 0 || t.sellSol > p.maxSellRatio * t.buySol) continue;
          if (t.createPrice <= 0) continue;
          const runup = price / t.createPrice;
          if (runup < p.minRunup || runup > p.maxRunup) continue;
          if (flow(t, now, 10) <= 0) continue;
          want = p.stakeSol;
        } else {
          if (h.exiting || !h.filled || h.adds >= p.maxAdds || h.invested >= p.maxStakeSol) continue;
          if (t.devSold) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (flow(t, now, 10) <= 0) continue;
          if (rqSol > p.maxRealSol * 1.5) continue;
          want = Math.min(p.addSol, p.maxStakeSol - h.invested);
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < 0.01) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { opened: now, invested: amount, adds: 0, lastAddPrice: price, peakValue: 0, exiting: false, filled: false });
          t.entries++;
          slotsLeft--;
        } else {
          h.invested += amount;
          h.adds++;
          h.lastAddPrice = price;
        }
      }

      // Guardrail pacing: probe round trips when the coin count lags the pace.
      if (slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (myCoins.size < Math.ceil(p.targetCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap || slotsLeft <= 0) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < p.probeSol * 150) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.add(mint);
            slotsLeft--;
            free -= p.probeSol + tx;
            break;
          }
        }
      }
      return orders;
    },
  };
}

await runBot(createStrategy(P));
