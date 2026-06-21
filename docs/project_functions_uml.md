# L2LLM 函数、功能与 UML 结构说明

更新时间：2026-06-16

## 项目概览

L2LLM 是一个本地股票行情研究与 AI 辅助判断系统。当前主线架构为：

- 后端：FastAPI + Pandas + AKShare/iFinD/Moomoo/Yahoo/Twelve Data + Redis + SQLite/DuckDB + OpenAI/Gemini。
- 新前端：React + TypeScript + PixiJS + REST + WebSocket。
- 本地 AI：模块化规则引擎，负责主图 MACD、秒级 MACD、DDE、Wyckoff、K线形态和综合判断。
- 第三方 AI：Chart 与 Micro 两个独立模块，后台低频请求，不阻塞本地 AI。

系统输出仅用于行情研究和策略辅助，不构成投资建议。

## 文件结构

```text
L2LLM/
  backend/
    main.py                 # FastAPI 路由、数据源编排、第三方 AI、WebSocket
    cache_store.py          # Redis 高频缓存封装
    db.py                   # SQLite + DuckDB 历史存储
    ifind_stream.py         # iFinD Push quote/tick 缓存层
    analysis/               # 本地 AI 模块化分析链
      base.py               # AnalysisContext / AnalysisModule 协议
      engine.py             # 构建上下文并运行分析模块
      modules.py            # 默认模块注册
      macd.py               # 主图 MACD / 秒级 MACD
      dde.py                # DDE 与大单净量
      wyckoff.py            # Wyckoff 事件、阶段、买卖信号
      wave.py               # 后续波浪理论模块占位
      composer.py           # 综合信号、K线形态、最终本地 AI 判断
      registry.py           # 可扩展模块注册器
      utils.py              # 指标、数值工具
    providers/
      common.py             # provider 公共工具、代码标准化、K线聚合
      local_cache.py        # 本地历史兜底行情
    research/
      qlib_adapter.py       # optional Qlib offline research adapter and DuckDB baseline analytics
  frontend/
    src/
      App.tsx               # React 主页面和布局
      api.ts                # REST API client
      wsTicks.ts            # WebSocket tick client + polling fallback
      time.ts               # 市场时区解析和格式化
      microstructure.ts     # 前端逐笔、盘口、冰山、资金流辅助计算
      charts/
        PixiKlineChart.tsx  # PixiJS K线、成交量、MA、MACD、十字光标、缩放平移
        PixiOrderBookHeatmap.tsx
      types.ts              # 前后端数据结构类型
      styles.css            # 新前端样式
  public/                   # 旧原生 JS 前端保留备查，不再作为主线
  scripts/
    ifind_push_bridge.py    # iFinD HTTP quote 采样写入 Redis tick/quote
    read_duckdb.py          # 读取 DuckDB 的诊断脚本
    openai_probe.py         # OpenAI 连通性诊断
  data/
    l2llm.db                # SQLite 本地库，需忽略 Git
    l2llm.duckdb            # DuckDB 本地库，需忽略 Git
```

## 当前核心功能

| 功能 | 说明 | 主要位置 |
|---|---|---|
| A 股行情 | iFinD HTTP API 优先，失败后回退 AKShare/Eastmoney/Sina，本地库兜底 | `fetch_china_market`, `fetch_ifind_a_share_market`, `fetch_a_share_market`, `fallback_to_local_market` |
| 美股/港股行情 | Moomoo OpenD 优先，失败后 Yahoo，再失败 Twelve Data | `fetch_moomoo_market`, `fetch_yahoo_market`, `fetch_twelve_data_market` |
| REST 行情 | `/api/market` 返回 quote、candles、orderBook、fundFlow 并保存 K线 | `market`, `schedule_market_candle_save` |
| WebSocket ticks | `/ws/ticks` 推送实时 quote，并给 A 股补充 orderBook | `websocket_ticks`, `openTickStream` |
| 本地历史 | 外部源不可用时读 DuckDB/SQLite 历史 K线 | `local_cached_market_payload`, `list_market_candles` |
| React/PixiJS 主图 | K线、成交量、MA、MACD、十字光标、滚轮缩放、拖拽平移、实时价格线 | `PixiKlineChart` |
| Level2 盘口 | 五档/十档盘口与盘口热力图 | `PixiOrderBookHeatmap`, `BookSide` |
| 逐笔成交 | 根据 tick 增量估算主动买卖、识别大单 | `buildTradePrints` |
| 冰山订单识别 | 前端根据盘口厚度和大单冲击识别隐藏补单特征 | `detectIceberg` |
| 本地 AI 判断 | 即时生成方向、置信度、理由、风险和多模块信号 | `run_local_analysis`, `compose_analysis` |
| K线识别 | 趋势、形态、支撑压力位置 | `detect_kline_patterns`, `KlineBlock` |
| Wyckoff | SC/BC、AR、ST、Spring、Upthrust、SOS、LPS、LPSY、A-E 阶段和过滤 | `build_wyckoff_signal`, `WyckoffBlock` |
| DDE 与大单净量 | A 股优先 Eastmoney 资金流，其他市场估算大单净量 | `build_dde_signal`, `calculate_large_order_net_flow`, `mainFlow` |
| 第三方 Chart AI | 只分析主图 candles，缓存 key 含 range/interval | `compact_chart_payload`, `third_party_prompt(type=chart)` |
| 第三方 Micro AI | 只分析 realtime ticks、orderBook、orderFlow，预测未来 30 秒机会 | `compact_micro_payload`, `estimate_order_flow`, `third_party_prompt(type=micro)` |
| 第三方 AI 缓存 | Redis/内存缓存，后台刷新，failed/timeout 短 TTL 自动重试 | `ai_analysis_one`, `schedule_third_party_refresh` |
| 仓位管理 | 中国/美国/香港分市场持仓、收益率、交易止盈止损 | `build_portfolio_snapshot`, `add_portfolio_trade` |
| 本地存储 | K线历史与 AI 判断历史同时写 DuckDB + SQLite | `save_market_candles`, `save_ai_analysis` |
| Research Lab / Qlib | Qlib 作为可选离线投研与模型工厂；无 Qlib 时基于 DuckDB 做因子、回测、训练摘要、预测分数、组合优化 | `backend/research/qlib_adapter.py`, `ResearchLab` |

## 后端函数清单

### `backend/main.py`

| 分组 | 函数 | 用途 |
|---|---|---|
| 启动/中间件 | `startup`, `log_request_timing`, `all_exception_handler`, `favicon` | 初始化数据库、记录请求耗时、统一异常和 favicon |
| 缓存 | `cache_get`, `cache_set` | Redis + 进程内缓存读写 |
| 仓位 | `load_portfolio`, `save_portfolio`, `normalize_portfolio_market`, `normalize_portfolio_symbol`, `fetch_portfolio_quote`, `build_portfolio_snapshot` | 本地仓位读写、分市场汇总、获取现价 |
| HTTP 工具 | `http_json`, `http_text`, `http_json_params`, `run_blocking`, `run_blocking_timeout` | 异步 HTTP 与阻塞 SDK 包装 |
| iFinD | `ifind_enabled`, `ifind_access_token`, `ifind_post`, `ifind_realtime_quote`, `ifind_candles`, `fetch_ifind_a_share_market` | iFinD token、实时行情和 K线 |
| A 股 fallback | `ak_bid_ask`, `a_share_fund_flow`, `ak_minute_candles`, `eastmoney_candles`, `sina_candles`, `sina_quote`, `fetch_a_share_market`, `fetch_china_market` | AKShare/Eastmoney/Sina 行情链路 |
| 实时合并 | `merge_realtime_daily_candle`, `merge_realtime_weekly_candle` | 把实时 quote 合并到日/周 K |
| Moomoo | `moomoo_enabled`, `moomoo_symbol`, `moomoo_ktype`, `moomoo_date_window`, `fetch_moomoo_candles`, `fetch_moomoo_snapshot`, `fetch_moomoo_market` | Moomoo OpenD 美股/港股主数据源 |
| Yahoo/Twelve | `fetch_yahoo_market`, `twelve_data_symbol`, `twelve_data_interval`, `fetch_twelve_data_market` | 美股/港股备用数据源 |
| 第三方 AI | `ai_analysis`, `ai_analysis_one`, `third_party_cache_key`, `third_party_min_interval`, `third_party_cache_ttl`, `schedule_third_party_refresh`, `request_third_party_ai`, `refresh_third_party_ai_cache` | 第三方 AI 分模块缓存和后台刷新 |
| AI Prompt/解析 | `compact_chart_payload`, `compact_micro_payload`, `estimate_order_flow`, `third_party_prompt`, `parse_ai_json`, `recover_partial_ai_json`, `third_party_unavailable` | 构造英文 prompt、解析/修复 JSON、不可用状态 |
| OpenAI/Gemini | `openai_third_party_analysis`, `gemini_third_party_analysis` | 调用 OpenAI Responses API / Gemini generateContent |
| API 路由 | `health`, `portfolio`, `add_portfolio_trade`, `market`, `realtime_quote`, `websocket_ticks`, `ifind_push_ticks`, `analyze`, `history_candles`, `history_analysis`, `research_*` | HTTP/WebSocket 对外接口 |

### `backend/analysis/`

| 文件 | 函数/类 | 用途 |
|---|---|---|
| `base.py` | `AnalysisContext`, `AnalysisModule` | 本地 AI 上下文与模块协议 |
| `engine.py` | `build_context`, `run_local_analysis` | 组装上下文、执行模块、调用 composer |
| `modules.py` | `MainChartMacdModule`, `SecondsMacdModule`, `DdeModule`, `WyckoffModule` | 默认分析模块适配器 |
| `registry.py` | `AnalysisRegistry` | 可注册/替换模块的扩展入口 |
| `utils.py` | `finite`, `clamp`, `numeric_series`, `compute_indicators` | 指标和数值工具 |
| `macd.py` | `build_realtime_bars`, `build_seconds_macd_signal`, `build_main_chart_macd_signal` | 秒级/主图 MACD 计算 |
| `dde.py` | `estimate_dde_flow`, `calculate_large_order_net_flow`, `build_dde_signal` | DDE 与大单净量 |
| `wyckoff.py` | `insufficient_wyckoff`, `build_wyckoff_signal` | Wyckoff 事件、阶段、过滤、买卖信号 |
| `composer.py` | `label_by_score`, `build_composite_signals`, `detect_kline_patterns`, `compose_analysis` | 综合信号、K线识别和最终本地判断 |
| `wave.py` | `WaveModule` | 后续波浪理论模块扩展占位 |

### `backend/providers/`

| 文件 | 函数 | 用途 |
|---|---|---|
| `common.py` | `normalize_a_share_symbol`, `normalize_market_response_symbol`, `range_window_ms`, `normalize_interval`, `resample_candles`, `synthesize_order_book` | 数据源公共工具 |
| `local_cache.py` | `local_cached_market_payload`, `fallback_to_local_market` | DuckDB/SQLite 本地历史兜底 |

### `backend/research/`

| 文件 | 函数 | 用途 |
|---|---|---|
| `qlib_adapter.py` | `qlib_status` | 检查 `pyqlib` 是否安装，返回 Qlib 可用状态 |
| `qlib_adapter.py` | `factor_analysis` | 优先调用 Qlib Alpha158/Alpha360 计算因子 IC；provider 不完整时回退 DuckDB baseline |
| `qlib_adapter.py` | `backtest` | 基于组合因子分数做离线 baseline 择时回测 |
| `qlib_adapter.py` | `model_training` | 优先运行 Qlib `LGBModel + Recorder + SignalRecord` workflow，失败时回退本地 baseline |
| `qlib_adapter.py` | `prediction_score` | 优先读取 Qlib `pred.pkl`/prediction artifact 输出预测分数，缺失时回退本地 baseline |
| `qlib_adapter.py` | `portfolio_optimization` | 使用 Qlib prediction score + 20周期波动率 + long-only/maxWeight/minProbability 约束生成权重，剩余资金进入 CASH |

### `backend/db.py`

| 函数/类 | 用途 |
|---|---|
| `MarketCandle`, `AiAnalysisHistory` | SQLite ORM 表模型 |
| `init_db`, `ensure_sqlite_columns`, `init_duckdb` | 初始化/补列 SQLite 与 DuckDB |
| `save_market_candles`, `save_market_candles_duckdb` | 保存 K线，去重并避免唯一键冲突 |
| `list_market_candles`, `list_market_candles_duckdb` | 查询本地 K线历史，DuckDB 优先 |
| `save_ai_analysis`, `save_ai_analysis_duckdb` | 保存本地 AI 与第三方 AI 判断历史 |
| `list_ai_analysis`, `list_ai_analysis_duckdb` | 查询 AI 判断历史 |
| `storage_status` | 返回 SQLite/DuckDB 状态 |

### `backend/ifind_stream.py`

| 函数 | 用途 |
|---|---|
| `set_ifind_push_quote`, `get_ifind_push_quote` | 写入/读取 iFinD Push quote 快照 |
| `append_ifind_push_tick`, `get_ifind_push_ticks` | 写入/读取 iFinD tick 列表 |
| `pushed_quote_to_ifind_shape` | 将 push 快照转换为 iFinD quote shape |

## 前端函数清单

### `frontend/src/App.tsx`

| 函数/组件 | 用途 |
|---|---|
| `App` | 页面主容器：切换 Live Market / Research Lab；Live 页面加载行情、分析、WebSocket ticks |
| `ResearchLab` | 离线投研页面：Factor Analysis、Backtest、Model Training、Prediction Score、Portfolio Optimization |
| `ResearchStatusCard`, `ResearchAction`, `ResearchResultPanel` | Research Lab 状态、执行按钮和结果展示 |
| `fmt`, `pct`, `compact` | 数值/百分比格式化 |
| `directionClass`, `signalTone`, `signalText` | AI 方向和信号颜色/文案 |
| `LocalMetricsGrid`, `MetricTile` | 本地 AI 指标网格 |
| `LocalSignalsGrid`, `SignalCard` | 主力吸筹、游资点火、MACD、DDE、诱多、封板、风险等信号卡 |
| `KlineBlock`, `PatternRow` | K线趋势、形态、支撑压力展示 |
| `WyckoffBlock` | Wyckoff 阶段、bias、events、filters 展示 |
| `BookSide` | 盘口买卖档位 |
| `List` | 通用列表 |

### `frontend/src/charts/PixiKlineChart.tsx`

| 函数/组件 | 用途 |
|---|---|
| `PixiKlineChart` | PixiJS 主图容器，负责初始化、resize、滚轮缩放、拖拽平移、十字光标 |
| `normalizeCandles`, `toMs`, `formatDate` | K线时间标准化和格式化 |
| `movingAverage`, `ema`, `macd` | MA 与 MACD 指标 |
| `drawChart` | 绘制价格区、成交量区、MACD 区、价格线、十字光标 |
| `drawCandles`, `drawMovingAverage`, `drawVolume`, `drawMacd` | 分层绘图 |
| `drawAxisLabels`, `drawPriceGrid`, `drawCrosshair` | 坐标轴、网格、鼠标提示 |

### `frontend/src/charts/PixiOrderBookHeatmap.tsx`

| 函数/组件 | 用途 |
|---|---|
| `PixiOrderBookHeatmap` | 初始化盘口热力图画布 |
| `draw` | 按档位量能绘制 bid/ask 热力条 |

### 其他前端模块

| 文件 | 函数 | 用途 |
|---|---|---|
| `api.ts` | `fetchMarket`, `analyzeMarket`, `fetchRealtime` | REST API client |
| `wsTicks.ts` | `openTickStream`, `normalizeTick`, `wsUrl` | WebSocket tick client 和 polling fallback |
| `time.ts` | `inferMarketTimeZone`, `parseMarketTime`, `formatMarketTime` | 市场时区处理，避免使用 PC 本地时间推断交易日 |
| `microstructure.ts` | `buildTradePrints`, `detectIceberg`, `mainFlow`, `bookImbalance`, `normalizeBook`, `levelVolume` | 逐笔、大单、冰山、盘口失衡、主力资金流辅助计算 |
| `types.ts` | `MarketPayload`, `RealtimeTick`, `LocalAnalysis`, `LocalSignals`, `KlineAnalysis` 等 | 前端类型定义 |

## API 路由

| HTTP/WS | 路径 | 用途 |
|---|---|---|
| GET | `/api/health` | 健康检查、缓存、存储、AI 和数据源配置状态 |
| GET | `/api/market` | 获取 quote、candles、orderBook、fundFlow |
| GET | `/api/realtime` | 轻量实时 quote |
| WS | `/ws/ticks` | 实时 tick 推送，前端失败时回退 `/api/realtime` polling |
| POST | `/api/analyze` | 本地 AI + 第三方 Chart/Micro AI |
| GET | `/api/history/candles` | 查询本地 K线历史 |
| GET | `/api/history/analysis` | 查询 AI 判断历史 |
| GET | `/api/portfolio` | 仓位快照 |
| POST | `/api/portfolio/trades` | 新增交易 |
| GET | `/api/ifind/push/ticks` | 查看 iFinD push tick 缓存 |

## 缓存与存储机制

`cache_get()` 先读 Redis，Redis 未命中再读进程内缓存；`cache_set()` 同时写入内存和 Redis。Redis key 使用 `l2llm:` 前缀。

| 数据 | 典型 TTL |
|---|---:|
| `/api/realtime` quote | 1 秒 |
| iFinD realtime quote | 环境变量控制，默认短 TTL |
| Moomoo snapshot | 1-5 秒 |
| Moomoo 分钟 K线 | 8-20 秒 |
| Moomoo 日/周/月 K线 | 60-180 秒 |
| AKShare 分钟 K线 | 6 秒 |
| iFinD access token | 约 1 小时 |
| 第三方 AI Chart | 冷却/TTL 分离，默认低频 |
| 第三方 AI Micro | 按 symbol 缓存，独立于主图 interval |

K线历史和 AI 判断历史同时写入 DuckDB 与 SQLite。查询时 DuckDB 优先，DuckDB 不可用或无结果时回退 SQLite。

## 第三方 AI 双模块

| 模块 | 输入 | 缓存 key | 切换主图周期是否刷新 | 输出 |
|---|---|---|---|---|
| `thirdParty.chart` | `candles`, `quote`, `range`, `interval` | `provider + symbol + range + interval` | 是 | 主图趋势、量价、支撑压力、交易建议 |
| `thirdParty.micro` | `realtimeTicks`, `orderBook`, `orderFlow` | `provider + symbol` | 否 | 冰山订单、机构行为、盘口失衡、未来 30 秒机会 |

当前 prompt 已切换为英文输出，`direction` 使用 `bullish / bearish / neutral`，`action` 使用 `BUY / WAIT / SELL / AVOID`。

## 数据流 UML

```mermaid
flowchart TD
  UI["React + PixiJS Frontend"] --> MarketReq["GET /api/market"]
  UI --> AnalyzeReq["POST /api/analyze"]
  UI --> WsReq["WS /ws/ticks"]

  MarketReq --> MarketAPI["market()"]
  MarketAPI --> CN{"A-share?"}
  CN -->|yes| IFIND["iFinD HTTP"]
  IFIND -->|fail| CNFallback["AKShare / Eastmoney / Sina"]
  CN -->|no| Moomoo["Moomoo OpenD"]
  Moomoo -->|fail| Yahoo["Yahoo Finance"]
  Yahoo -->|fail| Twelve["Twelve Data"]
  CNFallback -->|fail| LocalCache["DuckDB/SQLite local fallback"]

  IFIND --> Normalize["normalize quote / candles / book / flow"]
  CNFallback --> Normalize
  Moomoo --> Normalize
  Yahoo --> Normalize
  Twelve --> Normalize
  LocalCache --> Normalize

  Normalize --> SaveCandles["save_market_candles()"]
  SaveCandles --> DuckDB["DuckDB market_candles"]
  SaveCandles --> SQLite["SQLite market_candles"]
  Normalize --> UI

  WsReq --> WsAPI["websocket_ticks()"]
  WsAPI --> Realtime["realtime_quote()"]
  Realtime --> TickState["frontend ticks buffer"]
  TickState --> Pixi["Pixi price line / tape / microstructure"]
  TickState --> AnalyzeReq

  AnalyzeReq --> LocalAI["run_local_analysis()"]
  LocalAI --> Modules["MACD + DDE + Wyckoff + K-line composer"]
  AnalyzeReq --> ThirdParty["ai_analysis(): chart + micro"]
  ThirdParty --> Cache{"Redis/Memory hit?"}
  Cache -->|hit| ThirdPartyResult["cached thirdParty result"]
  Cache -->|miss| Pending["pending response + background refresh"]
  Pending --> Provider["OpenAI / Gemini"]
  Provider --> Parse["parse_ai_json()"]
  Parse --> StoreAI["cache_set()"]

  LocalAI --> SaveAI["save_ai_analysis()"]
  ThirdPartyResult --> SaveAI
  Pending --> SaveAI
  SaveAI --> DuckAI["DuckDB ai_analysis_history"]
  SaveAI --> SqlAI["SQLite ai_analysis_history"]
  SaveAI --> UI
```

## 后端 UML 类图

```mermaid
classDiagram
  class FastAPIApp {
    +market()
    +realtime_quote()
    +websocket_ticks()
    +analyze()
    +portfolio()
    +history_candles()
    +history_analysis()
  }

  class ProviderLayer {
    +fetch_china_market()
    +fetch_ifind_a_share_market()
    +fetch_a_share_market()
    +fetch_moomoo_market()
    +fetch_yahoo_market()
    +fetch_twelve_data_market()
    +fallback_to_local_market()
  }

  class LocalAnalysisEngine {
    +build_context()
    +run_local_analysis()
    +AnalysisRegistry
    +AnalysisModule
  }

  class AnalysisModules {
    +MainChartMacdModule
    +SecondsMacdModule
    +DdeModule
    +WyckoffModule
    +WaveModule
  }

  class Composer {
    +build_composite_signals()
    +detect_kline_patterns()
    +compose_analysis()
  }

  class ThirdPartyAI {
    +ai_analysis()
    +ai_analysis_one()
    +compact_chart_payload()
    +compact_micro_payload()
    +third_party_prompt()
    +openai_third_party_analysis()
    +gemini_third_party_analysis()
  }

  class Storage {
    +save_market_candles()
    +list_market_candles()
    +save_ai_analysis()
    +list_ai_analysis()
    +storage_status()
  }

  class Cache {
    +cache_get()
    +cache_set()
    +redis_get()
    +redis_set()
  }

  FastAPIApp --> ProviderLayer
  FastAPIApp --> LocalAnalysisEngine
  FastAPIApp --> ThirdPartyAI
  FastAPIApp --> Storage
  FastAPIApp --> Cache
  LocalAnalysisEngine --> AnalysisModules
  AnalysisModules --> Composer
  ProviderLayer --> Storage
  ThirdPartyAI --> Cache
  ThirdPartyAI --> Storage
```

## 前端 UML 类图

```mermaid
classDiagram
  class App {
    +market
    +analysis
    +latestTick
    +ticks
    +load()
    +openTickStream()
  }

  class ApiClient {
    +fetchMarket()
    +analyzeMarket()
    +fetchRealtime()
  }

  class TickStream {
    +openTickStream()
    +normalizeTick()
    +pollingFallback()
  }

  class PixiKlineChart {
    +drawChart()
    +drawCandles()
    +drawMovingAverage()
    +drawVolume()
    +drawMacd()
    +drawCrosshair()
  }

  class Microstructure {
    +buildTradePrints()
    +detectIceberg()
    +mainFlow()
    +bookImbalance()
  }

  class LocalAIPanel {
    +LocalMetricsGrid()
    +LocalSignalsGrid()
    +KlineBlock()
    +WyckoffBlock()
  }

  class OrderBookPanel {
    +BookSide()
    +PixiOrderBookHeatmap()
  }

  App --> ApiClient
  App --> TickStream
  App --> PixiKlineChart
  App --> LocalAIPanel
  App --> OrderBookPanel
  App --> Microstructure
```

## API 时序图

```mermaid
sequenceDiagram
  participant UI as React Frontend
  participant API as FastAPI
  participant SRC as Data Providers
  participant Cache as Redis/Memory
  participant DB as DuckDB/SQLite
  participant AI as OpenAI/Gemini

  UI->>API: GET /api/market
  API->>SRC: iFinD/Moomoo/Yahoo/Twelve/fallback
  SRC-->>API: quote + candles + orderBook + fundFlow
  API->>DB: save_market_candles()
  API-->>UI: MarketPayload
  UI->>UI: PixiKlineChart render

  UI->>API: WS /ws/ticks
  loop 0.5-10s interval
    API->>API: realtime_quote()
    API-->>UI: RealtimeTick
    UI->>UI: update latest price, tape, heatmap, iceberg
  end

  UI->>API: POST /api/analyze
  API->>API: run_local_analysis()
  par thirdParty.chart
    API->>Cache: chart key provider+symbol+range+interval
    Cache-->>API: cached or miss
    API-)AI: background chart request if miss
  and thirdParty.micro
    API->>Cache: micro key provider+symbol
    Cache-->>API: cached or miss
    API-)AI: background micro request if miss
  end
  API->>DB: save_ai_analysis()
  API-->>UI: local + thirdParty
  UI->>UI: Local AI under main chart, realtime panels on right
```

## 扩展新分析模块的方式

以后增加波浪理论、筹码分布、量化回测信号等模块时，推荐按以下路径：

1. 在 `backend/analysis/` 新增独立模块文件，实现纯函数算法。
2. 在 `modules.py` 中新增 `AnalysisModule` 适配器。
3. 在 `DEFAULT_ANALYSIS_MODULES` 或 `AnalysisRegistry` 中注册。
4. 在 `composer.py` 中决定该模块如何影响最终方向、理由、风险。
5. 在 `frontend/src/types.ts` 增加对应类型，在 `App.tsx` 新增展示块。

这样可以避免继续膨胀 `backend/main.py`，也方便后续加入仓位管理、交易执行、回测和策略编排。

## Research Lab Addendum

Research Lab keeps Qlib as an optional offline research and model-factory layer. It does not run in the realtime quote, WebSocket, seconds MACD, or third-party AI path.

| HTTP | Path | Purpose |
|---|---|---|
| GET | `/api/research/qlib/status` | Qlib optional dependency status |
| POST | `/api/research/factor-analysis` | Offline factor IC and latest factor values |
| POST | `/api/research/backtest` | Qlib prediction artifact backtest; PortAnaRecord is disabled by default and can be explicitly enabled for isolated workflow tests |
| POST | `/api/research/model-training` | Offline Qlib LGBModel training with Recorder and SignalRecord; baseline fallback on failure |
| GET | `/api/research/prediction` | Prediction score from Qlib prediction artifact; baseline fallback when no artifact exists |
| POST | `/api/research/portfolio-optimization` | Qlib prediction score + volatility constrained portfolio weights |

```mermaid
flowchart LR
  DuckDB["DuckDB historical candles"] --> Research["backend/research/qlib_adapter.py"]
  Qlib["Optional pyqlib + lightgbm"] --> Research
  Research --> Factor["Factor Analysis"]
  Research --> Backtest["Backtest"]
  Research --> Train["Model Training"]
  Research --> Predict["Prediction Score"]
  Research --> Portfolio["Portfolio Optimization"]
  Research --> API["/api/research/*"]
  API --> UI["React ResearchLab"]
```

## 2026-06-19 Full Architecture Update

### Current boundaries

| Area | Current behavior |
|---|---|
| Live Market | Realtime quote, K-line, order book, ticks, seconds MACD, local AI, third-party chart/micro AI |
| Research Lab | Offline factor analysis, backtest, model training, prediction score, portfolio optimization |
| Qlib | Offline provider/workflow layer only; not used in realtime quote or WebSocket path |
| Live storage | SQLite hot write path; live DuckDB writes disabled by default |
| Research storage | Separate Parquet + Research DuckDB + Qlib Bin provider |

### New or updated files

| File | Role |
|---|---|
| `backend/research/qlib_data_pipeline.py` | iFinD history to Parquet/Arrow, Research DuckDB, and Qlib Bin provider |
| `backend/research/qlib_adapter.py` | Research workflow adapter; provider-first reads; explicit DuckDB fallback only |
| `backend/db.py` | SQLite/DuckDB persistence, DuckDB write lock diagnostics, live write toggle |
| `frontend/src/api.ts` | Research pipeline status/sync API clients |
| `frontend/src/types.ts` | Research pipeline response types |
| `frontend/src/App.tsx` | Research Lab data pipeline card and workflow panels |

### Qlib data pipeline functions

| Function | Purpose |
|---|---|
| `qlib_data_pipeline_status` | Report provider path, iFinD/token state, build lock state, DuckDB rows, calendar/instrument status |
| `build_qlib_data_from_ifind` | Main sync entry: pull iFinD history, write Parquet, load DuckDB, export Qlib provider |
| `_parse_ifind_history_tables` | Normalize iFinD HTTP table responses and table-level date fields |
| `_write_parquet` | Persist normalized historical records as Arrow/Parquet |
| `_load_parquet_to_duckdb` | Load Parquet files into the Research DuckDB database |
| `_export_duckdb_to_qlib` | Export daily Qlib Bin provider files, calendars, and instruments |

### Research adapter behavior

| Workflow | Data source behavior |
|---|---|
| Factor Analysis | Uses Qlib provider and Alpha158/Alpha360 when available; otherwise reports provider-missing unless explicit fallback is enabled |
| Model Training | Runs Qlib `LGBModel + Recorder + SignalRecord` when provider data covers the symbol |
| Prediction Score | Reads Qlib `pred.pkl` or generated prediction artifacts |
| Backtest | Uses Qlib prediction artifact plus provider/local frame; `PortAnaRecord` disabled by default |
| Portfolio Optimization | Combines Qlib prediction score with volatility constraints to generate weights |

Research provider resolution order:

```text
QLIB_PROVIDER_URI
-> data/research/qlib_data_pipeline/qlib_provider
-> data/research/qlib_uri
```

DuckDB fallback is explicit:

```powershell
$env:RESEARCH_ALLOW_DUCKDB_FALLBACK="1"
```

### Storage and lock model

```mermaid
flowchart LR
  LiveUI["Live Market page"] --> API["FastAPI live APIs"]
  API --> SQLite["SQLite hot local store\ndata/l2llm.db"]
  API -. "disabled by default\nLIVE_DUCKDB_WRITES=0" .-> LiveDuck["Live DuckDB\ndata/l2llm.duckdb"]
  ResearchUI["Research Lab"] --> ResearchAPI["/api/research/*"]
  ResearchAPI --> Provider["Qlib Provider\nqlib_data_pipeline/qlib_provider"]
  Pipeline["iFinD sync pipeline"] --> Parquet["Parquet/Arrow"]
  Parquet --> ResearchDuck["Research DuckDB\nqlib_pipeline.duckdb"]
  ResearchDuck --> Provider
```

`backend/db.py::storage_status` reports `busy`, `writeLocked`, `recentEvents`, `pid`, and `liveWritesEnabled`.

Live DuckDB write behavior:

```powershell
$env:LIVE_DUCKDB_WRITES="0"  # default and recommended
$env:LIVE_DUCKDB_WRITES="1"  # only for intentional DuckDB live-write testing
```

### Updated Research APIs

| HTTP | Path | Purpose |
|---|---|---|
| GET | `/api/research/qlib/status` | Qlib dependency and provider status |
| GET | `/api/research/qlib-data/status` | iFinD-to-Qlib pipeline status |
| POST | `/api/research/qlib-data/ifind-sync` | Build provider from iFinD historical data |
| POST | `/api/research/factor-analysis` | Factor IC/latest factor values |
| POST | `/api/research/backtest` | Prediction-based backtest; optional isolated PortAnaRecord |
| POST | `/api/research/model-training` | Qlib model training workflow |
| GET | `/api/research/prediction` | Prediction score from Qlib artifacts |
| POST | `/api/research/portfolio-optimization` | Prediction + risk constrained portfolio weights |

### Qlib pipeline UML

```mermaid
sequenceDiagram
  participant UI as Research Lab
  participant API as FastAPI
  participant IF as iFinD HTTP
  participant PQ as Parquet/Arrow
  participant RDB as Research DuckDB
  participant QP as Qlib Provider
  participant QA as qlib_adapter

  UI->>API: POST /api/research/qlib-data/ifind-sync
  API->>API: acquire global build lock
  API->>IF: fetch historical candles
  IF-->>API: table rows + table-level dates
  API->>PQ: write normalized parquet
  API->>RDB: load parquet into qlib_pipeline.duckdb
  API->>QP: export day-frequency bin provider
  API-->>UI: sync result

  UI->>API: POST /api/research/factor-analysis
  API->>QA: _load_research_frame()
  QA->>QP: read provider data
  QA-->>API: qlib-provider frame
  API-->>UI: factor metrics
```

### PortAnaRecord crash note

`ENABLE_QLIB_PORTANA=1` is not recommended in the main FastAPI process on the current Windows Python 3.12 runtime. Isolated testing showed process exit `-1073741819` with a Windows access violation during:

```text
PortAnaRecord -> normal_backtest -> TopkDropoutStrategy -> cvxpy -> qdldl
```

`import qdldl` alone reproduces the native crash in this environment. Treat this as a native dependency compatibility issue, not a FastAPI/data issue. Use an isolated Qlib runtime for official `PortAnaRecord`.
