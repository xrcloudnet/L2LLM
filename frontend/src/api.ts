import type {
  AnalysisPayload,
  LoadParams,
  MarketPayload,
  RealtimeTick,
  ResearchPipelineResult,
  ResearchPipelineStatus,
  ResearchResult,
  ResearchStatus,
  PortfolioSnapshot,
  HealthStatus
} from "./types";
import { CLIENT_TIME_ZONE, inferMarketTimeZone } from "./time";

const API_BASE = import.meta.env.VITE_API_BASE || "";

function apiUrl(path: string) {
  return `${API_BASE}${path}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {})
    }
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `${response.status} ${response.statusText}`);
  }
  return response.json() as Promise<T>;
}

export async function fetchMarket(params: LoadParams): Promise<MarketPayload> {
  const marketTimeZone = params.marketTimeZone || inferMarketTimeZone(params.symbol);
  const search = new URLSearchParams({
    symbol: params.symbol,
    range: params.range,
    interval: params.interval,
    marketTimeZone,
    clientTimeZone: CLIENT_TIME_ZONE
  });
  return requestJson<MarketPayload>(`/api/market?${search.toString()}`);
}

export async function analyzeMarket(payload: MarketPayload, params: LoadParams, realtimeTicks: RealtimeTick[] = []): Promise<AnalysisPayload> {
  return requestJson<AnalysisPayload>("/api/analyze", {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      realtimeTicks,
      range: params.range,
      interval: params.interval,
      marketTimeZone: params.marketTimeZone || inferMarketTimeZone(payload.symbol || params.symbol, payload.marketType),
      clientTimeZone: CLIENT_TIME_ZONE
    })
  });
}

export async function fetchRealtime(symbol: string, marketTimeZone = inferMarketTimeZone(symbol)) {
  const search = new URLSearchParams({ symbol, marketTimeZone, clientTimeZone: CLIENT_TIME_ZONE });
  return requestJson(`/api/realtime?${search.toString()}`);
}

export async function fetchResearchStatus(): Promise<ResearchStatus> {
  return requestJson<ResearchStatus>("/api/research/qlib/status");
}

export async function fetchResearchPipelineStatus(): Promise<ResearchPipelineStatus> {
  return requestJson<ResearchPipelineStatus>("/api/research/qlib-data/status");
}

export async function syncResearchPipeline(payload: Record<string, unknown>): Promise<ResearchPipelineResult> {
  return requestJson<ResearchPipelineResult>("/api/research/qlib-data/ifind-sync", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function runResearchJob(kind: string, payload: Record<string, unknown>): Promise<ResearchResult> {
  const paths: Record<string, string> = {
    factor: "/api/research/factor-analysis",
    backtest: "/api/research/backtest",
    train: "/api/research/model-training",
    optimize: "/api/research/portfolio-optimization"
  };
  return requestJson<ResearchResult>(paths[kind], {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchPredictionScore(symbol: string, interval = "1d", limit = 500): Promise<ResearchResult> {
  const search = new URLSearchParams({ symbol, interval, limit: String(limit) });
  return requestJson<ResearchResult>(`/api/research/prediction?${search.toString()}`);
}

export async function fetchPortfolio(market = "all"): Promise<PortfolioSnapshot> {
  const search = new URLSearchParams({ market });
  return requestJson<PortfolioSnapshot>(`/api/portfolio?${search.toString()}`);
}

export async function fetchHealthStatus(): Promise<HealthStatus> {
  return requestJson<HealthStatus>("/api/health");
}
