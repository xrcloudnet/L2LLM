import { fetchRealtime } from "./api";
import { CLIENT_TIME_ZONE, inferMarketTimeZone, parseMarketTime } from "./time";
import type { RealtimeTick } from "./types";

export interface TickStream {
  close: () => void;
}

function wsUrl(symbol: string, marketTimeZone: string) {
  const base = import.meta.env.VITE_WS_BASE || "ws://127.0.0.1:5177";
  const search = new URLSearchParams({ symbol, marketTimeZone, clientTimeZone: CLIENT_TIME_ZONE });
  return `${base}/ws/ticks?${search.toString()}`;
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
