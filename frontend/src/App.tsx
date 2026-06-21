import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  analyzeMarket,
  fetchMarket,
  fetchPredictionScore,
  fetchResearchPipelineStatus,
  fetchResearchStatus,
  runResearchJob,
  syncResearchPipeline
} from "./api";
import { PixiKlineChart } from "./charts/PixiKlineChart";
import { PixiOrderBookHeatmap } from "./charts/PixiOrderBookHeatmap";
import { bookImbalance, buildTradePrints, detectIceberg, levelVolume, mainFlow } from "./microstructure";
import { CLIENT_TIME_ZONE, inferMarketTimeZone } from "./time";
import { openTickStream } from "./wsTicks";
import type {
  AnalysisPayload,
  KlinePattern,
  LoadParams,
  LocalAnalysis,
  LocalSignal,
  MarketPayload,
  OrderBookLevel,
  RealtimeTick,
  ResearchPipelineResult,
  ResearchPipelineStatus,
  ResearchResult,
  ResearchStatus,
  ThirdPartyAnalysis
} from "./types";
import "./styles.css";

const defaultParams: LoadParams = {
  symbol: "600519",
  range: "1d",
  interval: "1m",
  marketTimeZone: "Asia/Shanghai"
};

function fmt(value: unknown, digits = 2) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "--";
  return numeric.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function pct(value: unknown) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "--";
  return `${numeric >= 0 ? "+" : ""}${numeric.toFixed(2)}%`;
}

function compact(value: unknown, digits = 2) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "--";
  return numeric.toFixed(digits);
}

function directionClass(direction?: string) {
  const value = String(direction || "").toLowerCase();
  if (["bullish", "buy", "long", "bias_up"].includes(value) || direction === "\u504f\u591a") return "bull";
  if (["bearish", "sell", "short", "bias_down"].includes(value) || direction === "\u504f\u7a7a") return "bear";
  return "neutral";
}

function signalTone(signal?: LocalSignal) {
  const action = String(signal?.action || "").toUpperCase();
  const label = String(signal?.label || "");
  const score = Number(signal?.score);
  if (["BUY", "BUY_BIAS", "STRONG_BUY"].includes(action) || label.includes("\u8f83\u5f3a") || label.includes("\u660e\u663e") || label.includes("\u6d41\u5165")) return "bull";
  if (["SELL", "SELL_BIAS", "AVOID"].includes(action) || label.includes("\u9ad8") || label.includes("\u6d41\u51fa")) return "bear";
  if (Number.isFinite(score)) {
    if (score >= 68) return "bull";
    if (score <= 32) return "bear";
  }
  return "neutral";
}

function signalText(signal?: LocalSignal, suffix = "") {
  if (!signal) return "--";
  const label = signal.label || signal.action || "--";
  const score = Number(signal.score);
  return Number.isFinite(score) ? `${label} · ${score.toFixed(0)}${suffix}` : label;
}

function providerLabel(result?: ThirdPartyAnalysis, suffix = "") {
  const provider = result?.aiProvider || result?.engine;
  const name = provider === "gemini" ? "Gemini" : provider === "openai" ? "OpenAI / ChatGPT" : "Third-party AI";
  const status = result?.aiStatus ? ` · ${result.aiStatus}${result.cached ? " · cached" : ""}` : "";
  return `${name}${suffix ? ` · ${suffix}` : ""}${status}`;
}

function compactReason(value?: string) {
  if (!value) return "";
  return value.length > 180 ? `${value.slice(0, 180)}...` : value;
}

function hasPendingThirdParty(analysis: AnalysisPayload | null) {
  const thirdParty = analysis?.thirdParty;
  return [thirdParty?.chart, thirdParty?.micro, thirdParty].some((item) => item?.aiStatus === "pending");
}

function initialPage(): "live" | "research" {
  return new URLSearchParams(window.location.search).get("page") === "research" ? "research" : "live";
}

function openPage(page: "live" | "research") {
  const url = new URL(window.location.href);
  url.searchParams.set("page", page);
  window.open(url.toString(), "_blank", "noopener,noreferrer");
}

export default function App() {
  const [activePage] = useState<"live" | "research">(() => initialPage());
  const [params, setParams] = useState<LoadParams>(defaultParams);
  const [draft, setDraft] = useState(defaultParams);
  const [market, setMarket] = useState<MarketPayload | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisPayload | null>(null);
  const [latestTick, setLatestTick] = useState<RealtimeTick | null>(null);
  const [ticks, setTicks] = useState<RealtimeTick[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [streamStatus, setStreamStatus] = useState("waiting");
  const tickSymbolRef = useRef(defaultParams.symbol);
  const ticksRef = useRef<RealtimeTick[]>([]);
  const marketRef = useRef<MarketPayload | null>(null);
  const analyzedTickCountRef = useRef(0);

  useEffect(() => {
    if (activePage !== "live") return;
    let cancelled = false;
    const symbolChanged = tickSymbolRef.current !== params.symbol;
    if (symbolChanged) {
      tickSymbolRef.current = params.symbol;
      setLatestTick(null);
      ticksRef.current = [];
      analyzedTickCountRef.current = 0;
      setTicks([]);
    }
    async function load() {
      setLoading(true);
      setError("");
      setAnalysis(null);
      try {
        const nextMarket = await fetchMarket(params);
        if (cancelled) return;
        marketRef.current = nextMarket;
        setMarket(nextMarket);
        const nextAnalysis = await analyzeMarket(nextMarket, params, ticksRef.current);
        if (!cancelled) setAnalysis(nextAnalysis);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Load failed");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [activePage, params]);

  useEffect(() => {
    if (activePage !== "live") return;
    const marketTimeZone = params.marketTimeZone || inferMarketTimeZone(params.symbol, market?.marketType);
    const stream = openTickStream(
      params.symbol,
      (tick) => {
        setLatestTick(tick);
        setTicks((items) => {
          const next = [...items, tick].slice(-240);
          ticksRef.current = next;
          return next;
        });
        if (tick.orderBook || tick.fundFlow) {
          setMarket((current) => current ? {
            ...current,
            orderBook: tick.orderBook || current.orderBook,
            fundFlow: tick.fundFlow || current.fundFlow
          } : current);
        }
      },
      (status) => setStreamStatus(status),
      marketTimeZone
    );
    return () => stream.close();
  }, [activePage, params.symbol, params.marketTimeZone, market?.marketType]);

  useEffect(() => {
    marketRef.current = market;
  }, [market]);

  useEffect(() => {
    if (activePage !== "live") return;
    if (!marketRef.current || !hasPendingThirdParty(analysis)) return;
    const timer = window.setTimeout(async () => {
      try {
        const currentMarket = marketRef.current;
        if (!currentMarket) return;
        const nextAnalysis = await analyzeMarket(currentMarket, params, ticksRef.current);
        setAnalysis(nextAnalysis);
      } catch {
        // The status line in the third-party panel already carries provider errors.
      }
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [activePage, analysis, params]);

  useEffect(() => {
    if (activePage !== "live") return;
    const timer = window.setInterval(async () => {
      const currentMarket = marketRef.current;
      if (!currentMarket) return;
      const currentTicks = ticksRef.current;
      if (currentTicks.length < 2 || currentTicks.length === analyzedTickCountRef.current) return;
      analyzedTickCountRef.current = currentTicks.length;
      try {
        const nextAnalysis = await analyzeMarket(currentMarket, params, currentTicks);
        setAnalysis(nextAnalysis);
      } catch {
        // Keep the last usable local analysis when a throttled refresh fails.
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activePage, params]);

  const displayQuote = useMemo(() => {
    const quote = market?.quote || {};
    return {
      price: latestTick?.price ?? quote.price,
      change: latestTick?.change ?? quote.change,
      changePercent: latestTick?.changePercent ?? quote.changePercent,
      volume: latestTick?.volume ?? quote.volume,
      provider: latestTick?.provider || market?.provider || "--"
    };
  }, [latestTick, market]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const symbol = draft.symbol.trim() || defaultParams.symbol;
    setParams({
      symbol,
      range: draft.range,
      interval: draft.interval,
      marketTimeZone: inferMarketTimeZone(symbol)
    });
  };

  const local = (analysis?.local || analysis || null) as LocalAnalysis | null;
  const orderBook = market?.orderBook || {};
  const prints = useMemo(() => buildTradePrints(ticks), [ticks]);
  const iceberg = useMemo(() => detectIceberg(orderBook, prints), [orderBook, prints]);
  const flow = useMemo(() => mainFlow(market, prints), [market, prints]);
  const imbalance = useMemo(() => bookImbalance(orderBook), [orderBook]);
  const marketTimeZone = params.marketTimeZone || inferMarketTimeZone(params.symbol, market?.marketType);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>{activePage === "live" ? "L2LLM Live Market" : "Research Lab"}</h1>
          <p>{activePage === "live" ? `${market?.symbol || params.symbol} | ${market?.exchange || "--"} | ${displayQuote.provider} | Market TZ ${marketTimeZone} | Client TZ ${CLIENT_TIME_ZONE}` : "Offline research, factor validation, backtest, model factory, prediction score, portfolio optimization"}</p>
        </div>
        <div className="page-tabs">
          <button className={activePage === "live" ? "active" : ""} onClick={() => openPage("live")}>Live Market</button>
          <button className={activePage === "research" ? "active" : ""} onClick={() => openPage("research")}>Research Lab</button>
        </div>
        {activePage === "live" ? <form className="controls" onSubmit={onSubmit}>
          <input value={draft.symbol} onChange={(event) => setDraft({ ...draft, symbol: event.target.value })} />
          <select value={draft.range} onChange={(event) => setDraft({ ...draft, range: event.target.value })}>
            {["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "3y", "5y", "10y", "all"].map((item) => <option key={item}>{item}</option>)}
          </select>
          <select value={draft.interval} onChange={(event) => setDraft({ ...draft, interval: event.target.value })}>
            {["1m", "5m", "15m", "30m", "60m", "1d", "1wk", "1mo"].map((item) => <option key={item}>{item}</option>)}
          </select>
          <button disabled={loading}>{loading ? "Loading" : "Refresh"}</button>
        </form> : null}
      </header>

      {error ? <div className="error-line">{error}</div> : null}

      {activePage === "research" ? <ResearchLab defaultSymbol={params.symbol} /> : <>
      <section className="quote-strip">
        <div><span>Last Price</span><strong>{fmt(displayQuote.price, 3)}</strong></div>
        <div><span>Change</span><strong className={Number(displayQuote.changePercent) >= 0 ? "bull" : "bear"}>{pct(displayQuote.changePercent)}</strong></div>
        <div><span>Volume</span><strong>{fmt(displayQuote.volume, 0)}</strong></div>
        <div><span>Stream</span><strong>{streamStatus}</strong></div>
      </section>

      <section className="workspace">
        <section className="main-column">
          <section className="chart-panel">
            <div className="panel-title">
              <h2>PixiJS Chart</h2>
              <span>{market?.candles?.length || 0} bars</span>
            </div>
            <PixiKlineChart market={market} latestTick={latestTick} />
          </section>

          <section className="analysis-row">
            <section className="panel local-ai-panel">
              <div className="panel-title">
                <h2>Local AI View</h2>
                <span>{analysis ? "ready" : "pending"}</span>
              </div>
              <div className={`direction ${directionClass(local?.direction)}`}>{local?.direction || "--"}</div>
              <p className="summary">{local?.summary || "Waiting for analysis."}</p>
              <LocalMetricsGrid local={local} />
              <LocalSignalsGrid local={local} />
              <div className="analysis-detail-grid">
                <KlineBlock local={local} />
                <WyckoffBlock signal={local?.signals?.wyckoff} />
              </div>
              <div className="analysis-detail-grid">
                <List title="Reasons" items={local?.reasons || []} />
                <List title="Risks" items={local?.risks || []} />
              </div>
            </section>

            <section className="panel third-party-panel chart-ai-panel">
              <div className="panel-title">
                <h2>Third-party AI</h2>
                <span>{analysis?.thirdParty?.chart?.aiStatus || "pending"}</span>
              </div>
              <ThirdPartyBlock
                title="Main Chart Analysis"
                symbol={market?.symbol || params.symbol}
                result={analysis?.thirdParty?.chart}
                emptyText="Waiting for independent chart analysis."
              />
            </section>

            <section className="panel micro-ai-panel">
              <div className="panel-title">
                <h2>Realtime Microstructure Analysis</h2>
                <span>{analysis?.thirdParty?.micro?.aiStatus || "pending"}</span>
              </div>
              <ThirdPartyBlock
                title="AI Micro Signal"
                symbol={market?.symbol || params.symbol}
                result={analysis?.thirdParty?.micro}
                emptyText="Waiting for realtime microstructure analysis."
                micro
              />
            </section>
          </section>
        </section>

        <aside className="side-panel">
          <section className="panel level2-panel">
            <div className="panel-title">
              <h2>Level 2 Book</h2>
              <span>{orderBook.provider || "--"} | imbalance {fmt(imbalance, 3)}</span>
            </div>
            <div className="book-grid">
              <BookSide title="Bids" levels={orderBook.bids || []} />
              <BookSide title="Asks" levels={orderBook.asks || []} />
            </div>
            <PixiOrderBookHeatmap orderBook={orderBook} />
            <p className="note">{orderBook.note || `imbalance ${fmt(orderBook.imbalance, 3)}`}</p>
          </section>

          <section className="panel">
            <div className="panel-title">
              <h2>Time & Sales</h2>
              <span>{prints.length} prints</span>
            </div>
            <div className="tape-list">
              {prints.slice(-12).reverse().map((print, index) => (
                <div className={`tape-row ${print.side} ${print.large ? "large-print" : ""}`} key={`${print.time}-${index}`}>
                  <span>{print.side === "buy" ? "B" : print.side === "sell" ? "S" : "N"}</span>
                  <strong>{fmt(print.price, 3)}</strong>
                  <span>{fmt(print.volumeDelta || print.volume, 0)}</span>
                  <em>{print.large ? "Block" : ""}</em>
                </div>
              ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">
              <h2>Institutional Flow</h2>
              <span>{flow.source}</span>
            </div>
            <div className="metric-row"><span>Main Net</span><strong className={flow.mainNet >= 0 ? "bull" : "bear"}>{fmt(flow.mainNet / 10000, 1)} w</strong></div>
            <div className="metric-row"><span>Main Ratio</span><strong className={flow.mainRatio >= 0 ? "bull" : "bear"}>{fmt(flow.mainRatio, 2)}%</strong></div>
            <div className="metric-row"><span>Live Block Net</span><strong className={flow.printNet >= 0 ? "bull" : "bear"}>{fmt(flow.printNet / 10000, 1)} w</strong></div>
          </section>

          <section className="panel">
            <div className="panel-title">
              <h2>Iceberg Detection</h2>
              <span>{iceberg.detected ? "detected" : "watching"}</span>
            </div>
            <div className={`direction ${iceberg.detected ? "bull" : "neutral"}`}>{iceberg.side} | {iceberg.confidence}%</div>
            <p className="summary">{iceberg.evidence}</p>
          </section>
        </aside>
      </section>
      </>}
    </main>
  );
}

function ResearchLab({ defaultSymbol }: { defaultSymbol: string }) {
  const [symbol, setSymbol] = useState(defaultSymbol || "600519");
  const [interval, setInterval] = useState("1d");
  const [factorSet, setFactorSet] = useState("Alpha158");
  const [symbols, setSymbols] = useState(defaultSymbol || "600519");
  const [startDate, setStartDate] = useState("2018-01-01");
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState<ResearchStatus | null>(null);
  const [pipelineStatus, setPipelineStatus] = useState<ResearchPipelineStatus | null>(null);
  const [pipelineResult, setPipelineResult] = useState<ResearchPipelineResult | null>(null);
  const [results, setResults] = useState<Record<string, ResearchResult>>({});
  const [running, setRunning] = useState("");
  const [error, setError] = useState("");

  const refreshResearchState = async () => {
    const [nextStatus, nextPipelineStatus] = await Promise.all([
      fetchResearchStatus(),
      fetchResearchPipelineStatus()
    ]);
    setStatus(nextStatus);
    setPipelineStatus(nextPipelineStatus);
  };

  useEffect(() => {
    let cancelled = false;
    refreshResearchState()
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Research status failed");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const basePayload = () => ({
    symbol: symbol.trim() || "600519",
    interval,
    factorSet,
    horizon: 5,
    limit: 1500
  });

  const runJob = async (kind: string) => {
    setRunning(kind);
    setError("");
    try {
      let result: ResearchResult;
      if (kind === "prediction") {
        result = await fetchPredictionScore(symbol.trim() || "600519", interval, 800);
      } else if (kind === "optimize") {
        result = await runResearchJob("optimize", {
          interval,
          symbols: symbols.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean),
          limit: 800,
          maxWeight: 0.25
        });
      } else {
        result = await runResearchJob(kind, basePayload());
      }
      setResults((items) => ({ ...items, [kind]: result }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Research job failed");
    } finally {
      setRunning("");
    }
  };

  const runPipelineSync = async () => {
    setRunning("pipeline");
    setError("");
    try {
      const result = await syncResearchPipeline({
        symbols: symbols.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean),
        startDate,
        endDate,
        interval
      });
      setPipelineResult(result);
      await refreshResearchState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Qlib data pipeline failed");
    } finally {
      setRunning("");
    }
  };

  return (
    <section className="research-page">
      {error ? <div className="error-line">{error}</div> : null}
      <section className="panel research-control-panel">
        <div>
          <h2>Research Controls</h2>
          <p className="summary">Qlib is kept as an offline model factory. Realtime market watching stays outside this page.</p>
        </div>
        <div className="research-controls">
          <input value={symbol} onChange={(event) => setSymbol(event.target.value)} placeholder="Symbol" />
          <select value={interval} onChange={(event) => setInterval(event.target.value)}>
            {["1d", "1wk", "1mo"].map((item) => <option key={item}>{item}</option>)}
          </select>
          <select value={factorSet} onChange={(event) => setFactorSet(event.target.value)}>
            {["Alpha158", "Alpha360"].map((item) => <option key={item}>{item}</option>)}
          </select>
          <input value={symbols} onChange={(event) => setSymbols(event.target.value)} placeholder="Portfolio symbols, comma separated" />
        </div>
      </section>

      <QlibDataPipelineCard
        status={pipelineStatus}
        result={pipelineResult}
        symbols={symbols}
        setSymbols={setSymbols}
        startDate={startDate}
        setStartDate={setStartDate}
        endDate={endDate}
        setEndDate={setEndDate}
        interval={interval}
        running={running}
        onRefresh={refreshResearchState}
        onSync={runPipelineSync}
      />

      <section className="research-status-grid">
        <ResearchStatusCard status={status} />
        <ResearchAction title="Factor Analysis" kind="factor" running={running} onRun={runJob} />
        <ResearchAction title="Backtest" kind="backtest" running={running} onRun={runJob} />
        <ResearchAction title="Model Training" kind="train" running={running} onRun={runJob} />
        <ResearchAction title="Prediction Score" kind="prediction" running={running} onRun={runJob} />
        <ResearchAction title="Portfolio Optimization" kind="optimize" running={running} onRun={runJob} />
      </section>

      <section className="research-result-grid">
        <ResearchResultPanel title="Factor Analysis" result={results.factor} />
        <ResearchResultPanel title="Backtest" result={results.backtest} />
        <ResearchResultPanel title="Model Training" result={results.train} />
        <ResearchResultPanel title="Prediction Score" result={results.prediction} />
        <ResearchResultPanel title="Portfolio Optimization" result={results.optimize} wide />
      </section>
    </section>
  );
}

function ResearchStatusCard({ status }: { status: ResearchStatus | null }) {
  return (
    <section className="panel research-action-card">
      <div className="panel-title">
        <h2>Qlib Status</h2>
        <span className={status?.available ? "bull" : "neutral"}>{status?.mode || "checking"}</span>
      </div>
      <div className="metric-row"><span>Available</span><strong>{status ? String(Boolean(status.available)) : "--"}</strong></div>
      <div className="metric-row"><span>Version</span><strong>{status?.version || "--"}</strong></div>
      <p className="summary">{status?.message || "Checking local pyqlib installation."}</p>
    </section>
  );
}

function QlibDataPipelineCard({
  status,
  result,
  symbols,
  setSymbols,
  startDate,
  setStartDate,
  endDate,
  setEndDate,
  interval,
  running,
  onRefresh,
  onSync
}: {
  status: ResearchPipelineStatus | null;
  result: ResearchPipelineResult | null;
  symbols: string;
  setSymbols: (value: string) => void;
  startDate: string;
  setStartDate: (value: string) => void;
  endDate: string;
  setEndDate: (value: string) => void;
  interval: string;
  running: string;
  onRefresh: () => Promise<void>;
  onSync: () => Promise<void>;
}) {
  const isRunning = running === "pipeline";
  return (
    <section className="panel qlib-pipeline-card">
      <div className="panel-title">
        <h2>Qlib Data Pipeline</h2>
        <span className={status?.qlibProviderReady ? "bull" : "neutral"}>{status?.qlibProviderReady ? "provider ready" : "not ready"}</span>
      </div>
      <p className="summary">iFinD history → Parquet / Arrow → DuckDB → Qlib Bin for factor analysis and model training.</p>
      <div className="qlib-pipeline-form">
        <input value={symbols} onChange={(event) => setSymbols(event.target.value)} placeholder="Symbols, comma separated" />
        <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
        <input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
        <div className="readonly-field">{interval}</div>
        <button disabled={Boolean(running)} onClick={onRefresh}>Refresh</button>
        <button disabled={Boolean(running)} onClick={onSync}>{isRunning ? "Building" : "Sync iFinD"}</button>
      </div>
      <div className="research-metrics pipeline-metrics">
        <MetricTile label="iFinD / Token" value={`${status?.ifindEnabled ? "Enabled" : "Disabled"} / ${status?.hasAccessToken ? "Ready" : "Missing"}`} tone={status?.ifindEnabled && status?.hasAccessToken ? "bull" : "neutral"} />
        <MetricTile label="Build Lock" value={status?.buildInProgress ? `Running ${status.buildStartedAt || ""}` : "Idle"} tone={status?.buildInProgress ? "neutral" : "bull"} />
        <MetricTile label="DuckDB Rows" value={status?.duckdbRows ?? "--"} />
        <MetricTile label="Calendar / Instruments" value={`${status?.calendarCount ?? "--"} / ${status?.instrumentCount ?? "--"}`} />
        <MetricTile label="Fetched Rows" value={result?.fetchedRows ?? "--"} />
        <MetricTile label="Qlib Fields" value={formatResearchValue(result?.qlibExport?.fieldCount)} />
        <MetricTile label="Provider" value={status?.qlibProviderUri || result?.qlibProviderUri || "--"} />
      </div>
      {result?.summary ? <p className="summary">{result.summary}</p> : null}
      {result?.qlibExport ? <ResearchKeyValues data={result.qlibExport} /> : null}
    </section>
  );
}

function ResearchAction({ title, kind, running, onRun }: { title: string; kind: string; running: string; onRun: (kind: string) => void }) {
  return (
    <section className="panel research-action-card">
      <div className="panel-title">
        <h2>{title}</h2>
        <span>{running === kind ? "running" : "ready"}</span>
      </div>
      <button disabled={Boolean(running)} onClick={() => onRun(kind)}>{running === kind ? "Running" : "Run"}</button>
    </section>
  );
}

function ResearchResultPanel({ title, result, wide = false }: { title: string; result?: ResearchResult; wide?: boolean }) {
  const qlib = result?.qlib;
  return (
    <section className={`panel research-result-card ${wide ? "wide" : ""}`}>
      <div className="panel-title">
        <h2>{title}</h2>
        <span>{result?.kind || "waiting"}</span>
      </div>
      <p className="summary">{result?.summary || "Run this research job to see results."}</p>
      <div className="research-metrics">
        <MetricTile label="Symbol / Interval" value={`${result?.symbol || "--"} / ${result?.interval || "--"}`} />
        <MetricTile label="Bars" value={result?.barCount ?? "--"} />
        <MetricTile label="Qlib Mode" value={qlib?.mode || "--"} />
      </div>
      {result?.factors ? <ResearchTable rows={result.factors} columns={["factor", "ic", "latest", "quality"]} /> : null}
      {result?.metrics ? <ResearchKeyValues data={result.metrics} /> : null}
      {result?.model ? <ResearchKeyValues data={result.model} /> : null}
      {result?.features ? <ResearchKeyValues data={result.features} /> : null}
      {result?.constraints ? <ResearchKeyValues data={result.constraints} /> : null}
      {result?.score != null || result?.probability != null ? (
        <div className="research-metrics">
          <MetricTile label="Direction" value={result.direction || "--"} tone={directionClass(result.direction)} />
          <MetricTile label="Score" value={compact(result.score, 2)} />
          <MetricTile label="Probability" value={result.probability != null ? `${result.probability}%` : "--"} />
        </div>
      ) : null}
      {result?.weights ? <ResearchTable rows={result.weights} columns={["symbol", "weight", "probability", "source"]} /> : null}
      {result?.skipped?.length ? <ResearchTable rows={result.skipped} columns={["symbol", "reason"]} /> : null}
    </section>
  );
}

function ResearchKeyValues({ data }: { data: Record<string, unknown> }) {
  return (
    <div className="research-kv">
      {Object.entries(data).slice(0, 12).map(([key, value]) => (
        <div className="metric-row" key={key}>
          <span>{key}</span>
          <strong>{formatResearchValue(value)}</strong>
        </div>
      ))}
    </div>
  );
}

function ResearchTable({ rows, columns }: { rows: Array<Record<string, unknown>>; columns: string[] }) {
  const gridTemplateColumns = `repeat(${columns.length}, minmax(0, 1fr))`;
  return (
    <div className="research-table">
      <div className="research-table-row head" style={{ gridTemplateColumns }}>
        {columns.map((column) => <span key={column}>{column}</span>)}
      </div>
      {rows.slice(0, 10).map((row, index) => (
        <div className="research-table-row" key={index} style={{ gridTemplateColumns }}>
          {columns.map((column) => <span key={column}>{formatResearchValue(row[column])}</span>)}
        </div>
      ))}
    </div>
  );
}

function formatResearchValue(value: unknown) {
  if (value == null) return "--";
  if (typeof value === "number") {
    if (Math.abs(value) < 1) return value.toFixed(4);
    return value.toFixed(2);
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function ThirdPartyBlock({
  title,
  symbol,
  result,
  emptyText,
  micro = false
}: {
  title: string;
  symbol: string;
  result?: ThirdPartyAnalysis;
  emptyText: string;
  micro?: boolean;
}) {
  const direction = result?.direction || result?.signalLabel || result?.action || "--";
  const confidence = Number(result?.confidence);
  const notice = result?.aiStatus && result.aiStatus !== "ok" ? compactReason(result.aiReason || result.aiStatus) : "";
  return (
    <div className="third-party-block">
      <div className="third-party-head">
        <h3>{title}</h3>
        <span>{symbol}</span>
      </div>
      <div className="third-party-engine">{providerLabel(result, micro ? "microstructure" : "chart")}</div>
      {notice ? <div className="ai-notice">{notice}</div> : null}
      <div className={`direction ${directionClass(direction)}`}>{direction}</div>
      <div className="metric-row"><span>Confidence</span><strong>{Number.isFinite(confidence) ? `${confidence}%` : "--"}</strong></div>
      {micro ? <MicroMetrics result={result} /> : null}
      <p className="summary">{result?.summary || result?.signalLabel || result?.action || emptyText}</p>
      <div className="third-party-lists">
        <List title="Reasons" items={(result?.reasons?.length ? result.reasons : result?.signalReasons) || []} />
        <List title="Risks" items={result?.risks || []} />
      </div>
    </div>
  );
}

function MicroMetrics({ result }: { result?: ThirdPartyAnalysis }) {
  const opportunity = result?.opportunity30s;
  const iceberg = result?.icebergOrder;
  const behavior = result?.institutionalBehavior;
  const behaviorText = typeof behavior === "string"
    ? behavior
    : behavior
      ? `${behavior.classification || "--"} · ${behavior.confidence ?? "--"}%`
      : "--";
  const behaviorEvidence = typeof behavior === "object" && behavior ? behavior.evidence : "";
  return (
    <div className="micro-complete">
      <div className="micro-metric-grid">
        <MetricTile label="Action / Score" value={`${result?.action || "--"} · ${result?.score ?? "--"}`} />
        <MetricTile label="Signal" value={result?.signalLabel || result?.direction || "--"} />
        <MetricTile label="30s Opportunity" value={opportunity ? `${opportunity.direction || "--"} · ${opportunity.probability ?? "--"}%` : "--"} />
        <MetricTile label="Iceberg Order" value={iceberg ? `${iceberg.detected ? "detected" : "none"} · ${iceberg.side || "--"} · ${iceberg.confidence ?? "--"}%` : "--"} />
        <MetricTile label="Institutional Behavior" value={behaviorText} />
      </div>
      <MicroDetail label="Entry Trigger" value={opportunity?.entryTrigger} />
      <MicroDetail label="Invalidation" value={opportunity?.invalidation} />
      <MicroDetail label="Iceberg Evidence" value={iceberg?.evidence} />
      <MicroDetail label="Institution Evidence" value={behaviorEvidence} />
    </div>
  );
}

function MicroDetail({ label, value }: { label: string; value?: string }) {
  return (
    <div className="micro-detail-row">
      <span>{label}</span>
      <strong>{value || "--"}</strong>
    </div>
  );
}

function LocalMetricsGrid({ local }: { local: LocalAnalysis | null }) {
  const metrics = local?.metrics || {};
  const confidenceScore = [
    local?.confidence != null ? `${local.confidence}%` : "--",
    local?.score != null ? compact(local.score, 2) : "--"
  ].join("/");
  const trendMetrics = [
    compact(metrics.rsi14, 1),
    metrics.volumeRatio != null ? `${compact(metrics.volumeRatio, 2)}X` : "--",
    fmt(metrics.ma20, 2),
    fmt(metrics.ma60, 2)
  ].join("/");
  const supportResistance = [
    fmt(metrics.support, 2),
    fmt(metrics.resistance, 2)
  ].join("/");
  return (
    <div className="ai-metric-grid">
      <MetricTile label="Confidence / Score" value={confidenceScore} tone={directionClass(local?.direction)} />
      <MetricTile label="RSI14 / Volume / MA20 / MA60" value={trendMetrics} />
      <MetricTile label="Support / Resistance" value={supportResistance} />
    </div>
  );
}

function MetricTile({ label, value, tone }: { label: string; value: unknown; tone?: string }) {
  return (
    <div className="metric-tile">
      <span>{label}</span>
      <strong className={tone}>{String(value ?? "--")}</strong>
    </div>
  );
}

function LocalSignalsGrid({ local }: { local: LocalAnalysis | null }) {
  const signals = local?.signals || {};
  const items: Array<[string, LocalSignal | undefined, string]> = [
    ["Main Accumulation", signals.mainAccumulation, "%"],
    ["Hot Money Ignition", signals.hotMoneyIgnition, "%"],
    ["Main Chart MACD", signals.mainChartMacd, ""],
    ["Seconds MACD", signals.secondsMacd, ""],
    ["DDE Flow", signals.ddeFlow, "%"],
    ["Bull Trap Risk", signals.bullTrap, "%"],
    ["Limit-up Probability", signals.limitUpProbability, "%"],
    ["Risk Level", signals.riskLevel, ""]
  ];
  return (
    <div className="signal-grid">
      {items.map(([title, signal, suffix]) => (
        <SignalCard key={title} title={title} signal={signal} suffix={suffix} />
      ))}
    </div>
  );
}

function SignalCard({ title, signal, suffix }: { title: string; signal?: LocalSignal; suffix?: string }) {
  return (
    <div className="signal-card">
      <div className="signal-card-head">
        <span>{title}</span>
        <strong className={signalTone(signal)}>{signalText(signal, suffix)}</strong>
      </div>
      {signal?.action ? <em>{signal.action}</em> : null}
      <ul>
        {(signal?.reasons?.length ? signal.reasons : ["--"]).slice(0, 3).map((item, index) => <li key={index}>{item}</li>)}
      </ul>
      {signal?.risks?.length ? <List title="Signal Risks" items={signal.risks.slice(0, 2)} /> : null}
    </div>
  );
}

function KlineBlock({ local }: { local: LocalAnalysis | null }) {
  const kline = local?.kline;
  const trend = kline?.trend;
  const patterns = kline?.patterns || [];
  const sr = kline?.supportResistance || {};
  return (
    <div className="detail-block">
      <div className="panel-title compact-title">
        <h3>K-line Recognition</h3>
        <span className={signalTone(trend)}>{signalText(trend, "%")}</span>
      </div>
      <p className="summary">{kline?.summary || "--"}</p>
      <div className="metric-row"><span>Position</span><strong>{sr.position || "--"}</strong></div>
      <div className="metric-row"><span>Support / Resistance</span><strong>{fmt(sr.support, 2)} / {fmt(sr.resistance, 2)}</strong></div>
      <div className="pattern-list">
        {(patterns.length ? patterns : [{ name: "--" }]).slice(0, 5).map((pattern, index) => <PatternRow key={index} pattern={pattern} />)}
      </div>
    </div>
  );
}

function PatternRow({ pattern }: { pattern: KlinePattern }) {
  return (
    <div className="pattern-row">
      <strong>{pattern.name || "--"}</strong>
      <span>{pattern.direction || "--"}</span>
      <span>{pattern.strength != null ? `${pattern.strength}` : "--"}</span>
      <em>{pattern.reason || ""}</em>
    </div>
  );
}

function WyckoffBlock({ signal }: { signal?: LocalSignal }) {
  return (
    <div className="detail-block">
      <div className="panel-title compact-title">
        <h3>Wyckoff</h3>
        <span className={signalTone(signal)}>{signalText(signal)}</span>
      </div>
      <div className="metric-row"><span>Phase</span><strong>{signal?.phase || "--"}</strong></div>
      <div className="metric-row"><span>Bias</span><strong>{signal?.bias || "--"}</strong></div>
      <List title="Events" items={(signal?.events || []).map((event) => `${event.code || "--"}: ${event.reason || "--"}`)} />
      <List title="Filters" items={(signal?.filters || []).map((item) => `${item.passed ? "pass" : "fail"} · ${item.name || "--"}: ${item.reason || "--"}`)} />
    </div>
  );
}

function BookSide({ title, levels }: { title: string; levels: OrderBookLevel[] }) {
  return (
    <div>
      <h3>{title}</h3>
      {levels.slice(0, 5).map((level, index) => (
        <div className="book-row" key={`${title}-${index}`}>
          <span>{fmt(level.price, 3)}</span>
          <span>{fmt(levelVolume(level), 0)}</span>
        </div>
      ))}
    </div>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="list-block">
      <h3>{title}</h3>
      <ul>
        {(items.length ? items : ["--"]).slice(0, 5).map((item, index) => <li key={index}>{item}</li>)}
      </ul>
    </div>
  );
}
