import * as readline from "node:readline";

// BTC Ledger Bot - Momentum + Mean Reversion Strategy
// Trades ETH, SOL, RAY against BTC to maximize final BTC

interface Candle {
  asset: string;
  t: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

interface Position {
  qty: bigint;
  lastClose: bigint;
}

interface PendingOrder {
  asset: string;
  action: "buy" | "sell";
  pct: number;
  spendBTC?: bigint;
  sellQty?: bigint;
}

// State
const BTC_SCALE = 1_000_000_000_000n; // 10^12 pBTC
let btcBalance = BTC_SCALE; // Start with 1 BTC = 10^12 pBTC
const positions = new Map<string, Position>();
const pendingOrders: PendingOrder[] = [];

// Price history for momentum calculation
const priceHistory = new Map<string, bigint[]>();
const HISTORY_LEN = 8; // Look back 8 candles (~2 hours)
const SHORT_WINDOW = 3;
const LONG_WINDOW = 8;

// Drawdown tracking
let peakEquity = BTC_SCALE;
let equityCurve: bigint[] = [BTC_SCALE];

function getHistory(asset: string): bigint[] {
  if (!priceHistory.has(asset)) priceHistory.set(asset, []);
  return priceHistory.get(asset)!;
}

function addPrice(asset: string, price: bigint): void {
  const h = getHistory(asset);
  h.push(price);
  if (h.length > HISTORY_LEN) h.shift();
}

function avg(prices: bigint[]): bigint {
  if (prices.length === 0) return 0n;
  let sum = 0n;
  for (const p of prices) sum += p;
  return sum / BigInt(prices.length);
}

function getTotalEquity(): bigint {
  let equity = btcBalance;
  for (const [, pos] of positions) {
    if (pos.qty > 0n && pos.lastClose > 0n) {
      equity += (pos.qty * pos.lastClose) / BTC_SCALE;
    }
  }
  return equity;
}

function processPendingOrders(asset: string, openPrice: bigint): void {
  const toProcess = pendingOrders.filter(o => o.asset === asset);
  const remaining = pendingOrders.filter(o => o.asset !== asset);
  pendingOrders.length = 0;
  pendingOrders.push(...remaining);

  for (const order of toProcess) {
    if (order.action === "buy" && order.spendBTC !== undefined) {
      if (order.spendBTC > btcBalance) continue; // rejected
      if (openPrice === 0n) continue;
      const qty = (order.spendBTC * 9970n / 10000n) * BTC_SCALE / openPrice;
      if (qty === 0n) continue; // rejected
      btcBalance -= order.spendBTC;
      const pos = positions.get(asset) ?? { qty: 0n, lastClose: openPrice };
      pos.qty += qty;
      positions.set(asset, pos);
    } else if (order.action === "sell" && order.sellQty !== undefined) {
      const pos = positions.get(asset);
      if (!pos || pos.qty === 0n) continue;
      const sellQty = order.sellQty > pos.qty ? pos.qty : order.sellQty;
      if (sellQty === 0n) continue;
      const proceeds = (sellQty * openPrice / BTC_SCALE) * 9970n / 10000n;
      pos.qty -= sellQty;
      btcBalance += proceeds;
      if (pos.qty === 0n) positions.delete(asset);
      else positions.set(asset, pos);
    }
  }
}

function decide(candle: Candle): { action: string; pct?: number } {
  const asset = candle.asset;
  const closePrice = BigInt(candle.close);
  const openPrice = BigInt(candle.open);

  // Process pending orders for this asset at open price
  processPendingOrders(asset, openPrice);

  // Update position's last close
  const pos = positions.get(asset);
  if (pos) {
    pos.lastClose = closePrice;
    positions.set(asset, pos);
  }

  // Update price history
  addPrice(asset, closePrice);
  const history = getHistory(asset);

  // Update equity and drawdown tracking
  const equity = getTotalEquity();
  if (equity > peakEquity) peakEquity = equity;
  equityCurve.push(equity);

  // Not enough history yet - hold
  if (history.length < SHORT_WINDOW) {
    return { action: "hold" };
  }

  // Calculate momentum signals
  const shortPrices = history.slice(-SHORT_WINDOW);
  const longPrices = history.slice(-Math.min(LONG_WINDOW, history.length));
  const shortMA = avg(shortPrices);
  const longMA = avg(longPrices);

  // Current drawdown check - be conservative if drawdown is too deep
  const currentDrawdown = peakEquity > 0n
    ? Number(peakEquity - equity) / Number(peakEquity)
    : 0;

  const currentPos = positions.get(asset);
  const hasPosition = currentPos && currentPos.qty > 0n;

  // Calculate position value as % of total equity
  let positionPct = 0;
  if (hasPosition && equity > 0n) {
    const posVal = (currentPos.qty * closePrice) / BTC_SCALE;
    positionPct = Number(posVal * 100n / equity);
  }

  // Momentum signal: short MA vs long MA
  const bullish = shortMA > longMA;
  const bearish = shortMA < longMA;

  // Momentum strength
  const maDiff = longMA > 0n
    ? Number(shortMA > longMA ? shortMA - longMA : longMA - shortMA) / Number(longMA)
    : 0;
  const strongSignal = maDiff > 0.005; // 0.5% difference = strong signal

  // Risk management: limit drawdown
  if (currentDrawdown > 0.15 && hasPosition) {
    // Sell to reduce exposure when drawdown is severe
    return { action: "sell", pct: 50 };
  }

  // BUY signal: bullish momentum, no/small position
  if (bullish && strongSignal && positionPct < 25) {
    // Buy 25% of portfolio
    const E = getTotalEquity();
    const spend = E * 25n / 100n;
    // Queue the buy
    pendingOrders.push({
      asset,
      action: "buy",
      pct: 25,
      spendBTC: spend,
    });
    return { action: "buy", pct: 25 };
  }

  // ADD to position: very strong bullish signal, small position
  if (bullish && maDiff > 0.01 && positionPct > 0 && positionPct < 50) {
    const E = getTotalEquity();
    const spend = E * 20n / 100n;
    pendingOrders.push({
      asset,
      action: "buy",
      pct: 20,
      spendBTC: spend,
    });
    return { action: "buy", pct: 20 };
  }

  // SELL signal: bearish momentum with position
  if (bearish && strongSignal && hasPosition) {
    const pos2 = positions.get(asset)!;
    const E = getTotalEquity();
    const sellAmt = E * 20n / 100n;
    const sellQty = closePrice > 0n ? sellAmt * BTC_SCALE / closePrice : 0n;
    if (sellQty > 0n) {
      pendingOrders.push({
        asset,
        action: "sell",
        pct: 20,
        sellQty: sellQty > pos2.qty ? pos2.qty : sellQty,
      });
    }
    return { action: "sell", pct: 20 };
  }

  // FULL EXIT: very strong bearish signal
  if (bearish && maDiff > 0.015 && hasPosition) {
    const pos2 = positions.get(asset)!;
    pendingOrders.push({
      asset,
      action: "sell",
      pct: 100,
      sellQty: pos2.qty,
    });
    return { action: "sell", pct: 100 };
  }

  return { action: "hold" };
}

async function main() {
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let candle: Candle;
    try {
      candle = JSON.parse(trimmed);
    } catch {
      // Invalid JSON - output hold
      process.stdout.write('{"action":"hold"}\n');
      continue;
    }

    const decision = decide(candle);

    if (decision.action === "buy" || decision.action === "sell") {
      process.stdout.write(
        JSON.stringify({ action: decision.action, pct: decision.pct }) + "\n"
      );
    } else {
      process.stdout.write('{"action":"hold"}\n');
    }
  }
}

main();
