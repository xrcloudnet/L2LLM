import { fetchRealtime } from "./api";
import { CLIENT_TIME_ZONE, inferMarketTimeZone, parseMarketTime } from "./time";
import type { RealtimeTick } from "./types";

export interface TickStream {
  close: () => void;
}

export interface WatchlistSnapshot {
  kind: "watchlist";
  symbols: string[];
  count: number;
  okCount: number;
  quotes: Array<{
    symbol: string;
    ok: boolean;
    quote?: unknown;
    error?: string;
    statusCode?: number;
    updatedAt?: string;
  }>;
  interval?: number;
  latencyMs?: number;
  updatedAt?: string;
}

function wsUrl(symbol: string, marketTimeZone: string) {
  const base = import.meta.env.VITE_WS_BASE || "ws://127.0.0.1:5177";
  const search = new URLSearchParams({ symbol, marketTimeZone, clientTimeZone: CLIENT_TIME_ZONE });
  return `${base}/ws/ticks?${search.toString()}`;
}

function watchlistWsUrl(symbols: string[], interval: number) {
  const base = import.meta.env.VITE_WS_BASE || "ws://127.0.0.1:5177";
  const search = new URLSearchParams({
    symbols: symbols.join(","),
    interval: String(interval),
    clientTimeZone: CLIENT_TIME_ZONE
  });
  return `${base}/ws/watchlist?${search.toString()}`;
}

function normalizeTick(raw: unknown, symbol: string, marketTimeZone: string): RealtimeTick | null {
  const item = raw as (Partial<RealtimeTick> & { error?: string }) | null;
  if (item?.error) return null;
  const price = Number(item?.price);
  if (!Number.isFinite(price)) return null;
  return {
    symbol: String(item?.symbol || symbol).toUpperCase(),
    price,
    change: Number.isFinite(Number(item?.change)) ? Number(item?.change) : undefined,
    changePercent: Number.isFinite(Number(item?.changePercent)) ? Number(item?.changePercent) : undefined,
    volume: Number.isFinite(Number(item?.volume)) ? Number(item?.volume) : undefined,
    amount: Number.isFinite(Number(item?.amount)) ? Number(item?.amount) : undefined,
    provider: item?.provider,
    quoteTime: item?.quoteTime,
    updatedAt: item?.updatedAt,
    pushedAt: item?.pushedAt,
    time: parseMarketTime(item?.pushedAt || item?.updatedAt || item?.quoteTime, marketTimeZone),
    orderBook: item?.orderBook,
    fundFlow: item?.fundFlow
  };
}

function normalizeWatchlistSnapshot(raw: unknown, symbols: string[]): WatchlistSnapshot | null {
  const item = raw as Partial<WatchlistSnapshot> | null;
  if (!item || item.kind !== "watchlist" || !Array.isArray(item.quotes)) return null;
  return {
    kind: "watchlist",
    symbols: Array.isArray(item.symbols) ? item.symbols : symbols,
    count: Number(item.count || symbols.length),
    okCount: Number(item.okCount || 0),
    quotes: item.quotes,
    interval: item.interval,
    latencyMs: item.latencyMs,
    updatedAt: item.updatedAt
  };
}

function quoteAliases(rowSymbol: string, tickSymbol?: string, requestedSymbol?: string) {
  const aliases = new Set<string>();
  [rowSymbol, tickSymbol, requestedSymbol].forEach((value) => {
    const symbol = String(value || "").trim().toUpperCase();
    if (!symbol) return;
    aliases.add(symbol);
    if (/^(SH|SZ)\d{6}$/.test(symbol)) aliases.add(symbol.slice(2));
  });
  return aliases;
}

export function openTickStream(symbol: string, onTick: (tick: RealtimeTick) => void, onStatus: (status: string) => void, marketTimeZone = inferMarketTimeZone(symbol)): TickStream {
  let closed = false;
  let socket: WebSocket | null = null;
  let pollTimer = 0;

  const startPolling = () => {
    if (closed || pollTimer) return;
    onStatus("polling /api/realtime");
    const poll = async () => {
      try {
        const tick = normalizeTick(await fetchRealtime(symbol, marketTimeZone), symbol, marketTimeZone);
        if (tick) onTick(tick);
      } catch (error) {
        onStatus(error instanceof Error ? `polling failed: ${error.message}` : "polling failed");
      }
      if (!closed) pollTimer = window.setTimeout(poll, 1000);
    };
    poll();
  };

  try {
    socket = new WebSocket(wsUrl(symbol, marketTimeZone));
    const fallbackTimer = window.setTimeout(() => {
      if (socket?.readyState !== WebSocket.OPEN) {
        socket?.close();
        startPolling();
      }
    }, 1500);

    socket.onopen = () => {
      window.clearTimeout(fallbackTimer);
      onStatus("websocket connected");
    };
    socket.onmessage = (event) => {
      const parsed = JSON.parse(event.data);
      if (parsed?.error) {
        onStatus(`websocket error: ${parsed.error}`);
        return;
      }
      const tick = normalizeTick(parsed, symbol, marketTimeZone);
      if (tick) onTick(tick);
    };
    socket.onerror = () => {
      window.clearTimeout(fallbackTimer);
      startPolling();
    };
    socket.onclose = () => {
      window.clearTimeout(fallbackTimer);
      if (!closed) startPolling();
    };
  } catch {
    startPolling();
  }

  return {
    close: () => {
      closed = true;
      if (pollTimer) window.clearTimeout(pollTimer);
      socket?.close();
    }
  };
}

export function openWatchlistStream(
  symbols: string[],
  onSnapshot: (snapshot: WatchlistSnapshot, quotes: Record<string, RealtimeTick>) => void,
  onStatus: (status: string) => void,
  interval = 3
): TickStream {
  let closed = false;
  let socket: WebSocket | null = null;
  let pollTimer = 0;
  const cleanSymbols = Array.from(new Set(symbols.map((item) => item.trim()).filter(Boolean))).slice(0, 30);

  const emitSnapshot = (snapshot: WatchlistSnapshot) => {
    const quotes: Record<string, RealtimeTick> = {};
    snapshot.quotes.forEach((row, index) => {
      if (!row.ok) return;
      const tick = normalizeTick(row.quote, row.symbol, inferMarketTimeZone(row.symbol));
      if (tick) {
        quoteAliases(row.symbol, tick.symbol, cleanSymbols[index]).forEach((alias) => {
          quotes[alias] = tick;
        });
      }
    });
    onSnapshot(snapshot, quotes);
  };

  const startPolling = () => {
    if (closed || pollTimer) return;
    onStatus("polling watchlist");
    const poll = async () => {
      const rows = await Promise.allSettled(
        cleanSymbols.map(async (symbol) => {
          const quote = await fetchRealtime(symbol, inferMarketTimeZone(symbol));
          return { symbol, ok: true, quote };
        })
      );
      if (!closed) {
        const quotes = rows.map((row, index) => row.status === "fulfilled"
          ? row.value
          : { symbol: cleanSymbols[index], ok: false, error: row.reason instanceof Error ? row.reason.message : "polling failed" }
        );
        emitSnapshot({
          kind: "watchlist",
          symbols: cleanSymbols,
          count: cleanSymbols.length,
          okCount: quotes.filter((row) => row.ok).length,
          quotes,
          interval,
          updatedAt: new Date().toISOString()
        });
        pollTimer = window.setTimeout(poll, Math.max(2000, interval * 1000));
      }
    };
    poll();
  };

  if (!cleanSymbols.length) {
    onStatus("empty watchlist");
    return { close: () => { closed = true; } };
  }

  try {
    socket = new WebSocket(watchlistWsUrl(cleanSymbols, interval));
    const fallbackTimer = window.setTimeout(() => {
      if (socket?.readyState !== WebSocket.OPEN) {
        socket?.close();
        startPolling();
      }
    }, 1800);

    socket.onopen = () => {
      window.clearTimeout(fallbackTimer);
      onStatus("watchlist websocket connected");
    };
    socket.onmessage = (event) => {
      const snapshot = normalizeWatchlistSnapshot(JSON.parse(event.data), cleanSymbols);
      if (snapshot) {
        onStatus(`watchlist websocket ${snapshot.okCount}/${snapshot.count}`);
        emitSnapshot(snapshot);
      }
    };
    socket.onerror = () => {
      window.clearTimeout(fallbackTimer);
      startPolling();
    };
    socket.onclose = () => {
      window.clearTimeout(fallbackTimer);
      if (!closed) startPolling();
    };
  } catch {
    startPolling();
  }

  return {
    close: () => {
      closed = true;
      if (pollTimer) window.clearTimeout(pollTimer);
      socket?.close();
    }
  };
}
