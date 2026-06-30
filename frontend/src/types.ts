export type Direction = "bullish" | "bearish" | "neutral" | string;

export interface Candle {
  time: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  amount?: number;
  realtime?: boolean;
}

export interface Quote {
  price?: number;
  previousClose?: number;
  open?: number;
  dayHigh?: number;
  dayLow?: number;
  volume?: number;
  amount?: number;
  change?: number;
  changePercent?: number;
  quoteTime?: string;
}

export interface OrderBookLevel {
  price: number;
  volume?: number;
  size?: number;
}

export interface OrderBook {
  provider?: string;
  note?: string;
  bids?: OrderBookLevel[];
  asks?: OrderBookLevel[];
  imbalance?: number;
}

export interface MarketPayload {
  symbol: string;
  name?: string;
  exchange?: string;
  marketType?: string;
  marketState?: string;
  currency?: string;
  provider?: string;
  updatedAt?: string;
  quoteTime?: string;
  quote: Quote;
  candles: Candle[];
  orderBook?: OrderBook;
  fundFlow?: Record<string, unknown>;
}

export interface RealtimeTick {
  symbol: string;
  price: number;
  change?: number;
  changePercent?: number;
  volume?: number;
  amount?: number;
  provider?: string;
  quoteTime?: string;
  updatedAt?: string;
  pushedAt?: string;
  time?: number;
  orderBook?: OrderBook;
  fundFlow?: Record<string, unknown>;
}

export interface TradePrint extends RealtimeTick {
  side: "buy" | "sell" | "neutral";
  volumeDelta: number;
  amountDelta: number;
  large: boolean;
}

export interface AnalysisPayload {
  direction?: Direction;
  confidence?: number;
  score?: number;
  summary?: string;
  reasons?: string[];
  risks?: string[];
  metrics?: LocalMetrics;
  signals?: LocalSignals;
  kline?: KlineAnalysis;
  local?: LocalAnalysis;
  thirdParty?: ThirdPartyBundle;
}

export interface ThirdPartyBundle {
  chart?: ThirdPartyAnalysis;
  micro?: ThirdPartyAnalysis;
  aiProvider?: string;
  aiStatus?: string;
  aiReason?: string;
}

export interface ThirdPartyAnalysis {
  engine?: string;
  aiProvider?: string;
  aiStatus?: string;
  aiReason?: string;
  aiRequestId?: string;
  analysisType?: string;
  available?: boolean;
  cached?: boolean;
  direction?: string;
  confidence?: number;
  summary?: string;
  reasons?: string[];
  risks?: string[];
  action?: string;
  score?: number;
  signalLabel?: string;
  signalReasons?: string[];
  icebergOrder?: {
    detected?: boolean;
    side?: string;
    confidence?: number;
    evidence?: string;
  } | null;
  institutionalBehavior?: {
    classification?: string;
    confidence?: number;
    evidence?: string;
  } | string | null;
  opportunity30s?: {
    direction?: string;
    probability?: number;
    entryTrigger?: string;
    invalidation?: string;
  } | null;
}

export interface LocalAnalysis {
  engine?: string;
  symbol?: string;
  direction?: Direction;
  confidence?: number;
  score?: number;
  summary?: string;
  reasons?: string[];
  risks?: string[];
  metrics?: LocalMetrics;
  signals?: LocalSignals;
  kline?: KlineAnalysis;
  disclaimer?: string;
}

export interface LocalMetrics {
  ma20?: number | null;
  ma60?: number | null;
  rsi14?: number | null;
  volumeRatio?: number | null;
  support?: number | null;
  resistance?: number | null;
}

export interface LocalSignal {
  score?: number;
  label?: string;
  action?: string;
  phase?: string;
  bias?: string;
  reasons?: string[];
  risks?: string[];
  metrics?: Record<string, unknown>;
  events?: Array<{ code?: string; reason?: string }>;
  filters?: Array<{ name?: string; reason?: string; passed?: boolean }>;
}

export interface LocalSignals {
  mainAccumulation?: LocalSignal;
  hotMoneyIgnition?: LocalSignal;
  mainChartMacd?: LocalSignal;
  secondsMacd?: LocalSignal;
  wyckoff?: LocalSignal;
  ddeFlow?: LocalSignal;
  bullTrap?: LocalSignal;
  limitUpProbability?: LocalSignal;
  riskLevel?: LocalSignal;
  raw?: Record<string, unknown>;
}

export interface KlinePattern {
  name?: string;
  direction?: string;
  strength?: number;
  reason?: string;
}

export interface KlineAnalysis {
  trend?: LocalSignal;
  patterns?: KlinePattern[];
  supportResistance?: {
    support?: number | null;
    resistance?: number | null;
    position?: string;
  };
  summary?: string;
}

export interface LoadParams {
  symbol: string;
  range: string;
  interval: string;
  marketTimeZone?: string;
}

export interface ResearchStatus {
  available?: boolean;
  version?: string | null;
  mode?: string;
  message?: string;
  providerUri?: string;
}

export interface ResearchPipelineStatus {
  kind?: string;
  ifindEnabled?: boolean;
  hasAccessToken?: boolean;
  hasRefreshToken?: boolean;
  parquetDir?: string;
  duckdbFile?: string;
  qlibProviderUri?: string;
  qlibProviderReady?: boolean;
  buildInProgress?: boolean;
  buildStartedAt?: string | null;
  calendarCount?: number;
  instrumentCount?: number;
  duckdbRows?: number;
  updatedAt?: string;
}

export interface ResearchPipelineResult {
  kind?: string;
  source?: string;
  symbols?: string[];
  interval?: string;
  startDate?: string;
  endDate?: string;
  fetchedRows?: number;
  parquetFiles?: string[];
  duckdbFile?: string;
  duckdbRows?: number;
  qlibProviderUri?: string;
  qlibExport?: Record<string, unknown>;
  summary?: string;
  updatedAt?: string;
}

export interface ResearchResult {
  kind?: string;
  symbol?: string;
  interval?: string;
  barCount?: number;
  qlib?: ResearchStatus;
  summary?: string;
  updatedAt?: string;
  factors?: Array<Record<string, unknown>>;
  metrics?: Record<string, unknown>;
  model?: Record<string, unknown>;
  score?: number;
  probability?: number;
  direction?: string;
  features?: Record<string, unknown>;
  weights?: Array<Record<string, unknown>>;
  constraints?: Record<string, unknown>;
  skipped?: Array<Record<string, unknown>>;
  curve?: Array<Record<string, unknown>>;
  available?: boolean;
}

export interface PortfolioPosition {
  market?: string;
  symbol?: string;
  quantity?: number;
  averageCost?: number;
  cost?: number;
  marketValue?: number;
  unrealizedPnl?: number;
  unrealizedPnlPercent?: number;
  takeProfit?: number | null;
  stopLoss?: number | null;
  [key: string]: unknown;
}

export interface PortfolioTrade {
  id?: string;
  market?: string;
  symbol?: string;
  side?: string;
  quantity?: number;
  price?: number;
  time?: string;
  takeProfit?: number | null;
  stopLoss?: number | null;
  note?: string;
  [key: string]: unknown;
}

export interface PortfolioSnapshot {
  market?: string;
  account?: {
    equity?: number;
    cost?: number;
    marketValue?: number;
    totalPnl?: number;
    totalPnlPercent?: number;
    positionRatio?: number;
    [key: string]: unknown;
  };
  positions?: PortfolioPosition[];
  trades?: PortfolioTrade[];
  summary?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface HealthStatus {
  ok?: boolean;
  runtime?: string;
  data?: Record<string, unknown>;
  features?: Record<string, unknown>;
  cache?: Record<string, unknown>;
  storage?: Record<string, unknown>;
  ai?: Record<string, unknown>;
  [key: string]: unknown;
}
