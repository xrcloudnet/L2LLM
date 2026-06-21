import type { MarketPayload, OrderBook, OrderBookLevel, RealtimeTick, TradePrint } from "./types";

function num(value: unknown, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function levelVolume(level: OrderBookLevel) {
  return num(level.volume ?? level.size);
}

export function normalizeBook(book?: OrderBook) {
  return {
    bids: [...(book?.bids || [])].map((item) => ({ ...item, volume: levelVolume(item) })).sort((a, b) => b.price - a.price),
    asks: [...(book?.asks || [])].map((item) => ({ ...item, volume: levelVolume(item) })).sort((a, b) => a.price - b.price)
  };
}

export function buildTradePrints(ticks: RealtimeTick[]) {
  const volumes = ticks.map((tick) => num(tick.volume)).filter((value) => value > 0);
  const sorted = [...volumes].sort((a, b) => a - b);
  const p90 = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 0;
  const threshold = Math.max(p90, 10000);

  return ticks.map((tick, index): TradePrint => {
    const previous = ticks[index - 1];
    const price = num(tick.price);
    const previousPrice = num(previous?.price, price);
    const volume = num(tick.volume);
    const previousVolume = num(previous?.volume);
    const amount = num(tick.amount);
    const previousAmount = num(previous?.amount);
    const volumeDelta = Math.max(0, volume - previousVolume);
    const amountDelta = Math.max(0, amount - previousAmount);
    const side = price > previousPrice ? "buy" : price < previousPrice ? "sell" : "neutral";
    return {
      ...tick,
      side,
      volumeDelta,
      amountDelta: amountDelta || volumeDelta * price,
      large: volumeDelta >= threshold
    };
  });
}

export function detectIceberg(orderBook: OrderBook | undefined, prints: TradePrint[]) {
  const { bids, asks } = normalizeBook(orderBook);
  const recent = prints.slice(-40);
  const largePrints = recent.filter((item) => item.large);
  const bidWall = bids[0];
  const askWall = asks[0];
  const bidVolume = bidWall ? levelVolume(bidWall) : 0;
  const askVolume = askWall ? levelVolume(askWall) : 0;
  const buyHits = largePrints.filter((item) => item.side === "buy").length;
  const sellHits = largePrints.filter((item) => item.side === "sell").length;
  const side = bidVolume > askVolume * 1.8 && sellHits >= 2 ? "bid" : askVolume > bidVolume * 1.8 && buyHits >= 2 ? "ask" : "none";
  const detected = side !== "none";
  return {
    detected,
    side,
    confidence: detected ? Math.min(88, 45 + largePrints.length * 8) : Math.min(35, largePrints.length * 5),
    evidence: detected
      ? `${side === "bid" ? "Best bid" : "Best ask"} is thick while repeated block prints fail to break the level`
      : "No repeated hidden replenishment pattern after block prints"
  };
}

export function mainFlow(market: MarketPayload | null, prints: TradePrint[]) {
  const flow = market?.fundFlow || {};
  const mainNet = num(flow.mainNetInflow);
  const mainRatio = num(flow.mainNetInflowRatio ?? flow.ddx);
  const printNet = prints.slice(-80).reduce((sum, item) => {
    if (!item.large) return sum;
    const signed = item.side === "buy" ? item.amountDelta : item.side === "sell" ? -item.amountDelta : 0;
    return sum + signed;
  }, 0);
  return {
    source: mainNet ? String(flow.source || "fundFlow") : "realtime large prints",
    mainNet,
    mainRatio,
    printNet,
    direction: mainNet || printNet
  };
}

export function bookImbalance(orderBook: OrderBook | undefined) {
  const { bids, asks } = normalizeBook(orderBook);
  const bid = bids.reduce((sum, item) => sum + levelVolume(item), 0);
  const ask = asks.reduce((sum, item) => sum + levelVolume(item), 0);
  return (bid - ask) / Math.max(1, bid + ask);
}
