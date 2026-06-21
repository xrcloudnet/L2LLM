# L2LLM 股票 AI 行情研究系统

L2LLM 是一个本地股票行情研究与 AI 辅助判断系统，支持中国 A 股、美股、港股。系统包含行情、盘口、K线、WebSocket tick、主图 MACD、秒级 MACD、DDE 资金流、Wyckoff、本地 AI 判断、第三方 OpenAI/Gemini 独立分析，以及三市场仓位管理。

> 输出仅用于行情研究和策略辅助，不构成投资建议。

## 技术栈

- 后端：FastAPI
- 数据处理：Pandas
- A 股数据源：iFinD HTTP API -> AKShare/Eastmoney/Sina fallback -> 本地历史兜底
- 美股/港股数据源：Moomoo OpenD -> Yahoo Finance -> Twelve Data fallback -> 本地历史兜底
- 新前端：React + TypeScript + PixiJS + Vite
- 实时通道：FastAPI WebSocket `/ws/ticks`，失败时前端回退 `/api/realtime`
- 本地 AI：模块化规则引擎，覆盖盘口、K线、DDE、MACD、Wyckoff、短线行为信号
- 第三方 AI：OpenAI/ChatGPT 或 Gemini，Chart/Micro 双模块后台低频独立分析
- 高频缓存：Redis/Memurai，失败时回退进程内缓存
- 本地数据库：DuckDB + SQLite

## 当前能力

- 主图 K线支持 `1m/2m/5m/15m/30m/60m/1d/1wk/1mo/3mo/6mo`。
- range 支持 `1d/5d/1mo/3mo/6mo/ytd/1y/3y/5y/10y/all`。
- PixiJS 主图支持 K线、成交量、MA、MACD、十字光标、滚轮缩放、拖拽平移和实时价格线。
- Level2 盘口、逐笔成交、大单标记、主力资金流、盘口热力图、冰山订单识别已经接入新前端。
- Local AI View、K-line Recognition、Wyckoff 已移动到主图下方。
- 第三方 AI 分为 `chart` 和 `micro`：
  - `chart` 只分析主图 candles，随 range/interval 切换刷新。
  - `micro` 只分析 ticks/orderBook/orderFlow，不随主图 interval 切换刷新。
- 第三方 AI prompt 和输出约束已切换为英文 JSON。
- 涨跌颜色统一为上涨红色、下跌绿色。

## 启动

后端：

```powershell
.\run_fastapi.ps1
```

新前端：

```powershell
npm run frontend:dev
```

构建前端：

```powershell
npm run frontend:build
```

根目录 `npm start` 等价于启动后端脚本：

```powershell
npm start
```

## API

| 路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查，返回 Redis、DuckDB、AI、数据源配置状态 |
| `GET /api/market` | 行情、K线、盘口、资金流 |
| `GET /api/realtime` | 轻量实时 quote |
| `WS /ws/ticks` | WebSocket tick 推送 |
| `POST /api/analyze` | 本地 AI + 第三方 Chart/Micro AI |
| `GET /api/portfolio` | 仓位快照 |
| `POST /api/portfolio/trades` | 保存交易 |
| `GET /api/history/candles` | 查询本地 K线历史 |
| `GET /api/history/analysis` | 查询 AI 判断历史 |
| `GET /api/ifind/push/ticks` | 查看 iFinD Push tick 缓存 |

## 环境变量示例

OpenAI：

```powershell
$env:AI_PROVIDER="openai"
$env:USE_OPENAI="1"
$env:OPENAI_API_KEY="<your-openai-key>"
$env:OPENAI_MODEL="gpt-5-mini"
```

Gemini：

```powershell
$env:AI_PROVIDER="gemini"
$env:GEMINI_API_KEY="<your-gemini-key>"
$env:GEMINI_MODEL="gemini-2.5-flash"
```

Redis / DuckDB：

```powershell
$env:USE_REDIS="1"
$env:REDIS_HOST="127.0.0.1"
$env:REDIS_PORT="6379"
$env:REDIS_DB="0"
$env:USE_DUCKDB="1"
```

iFinD：

```powershell
$env:USE_IFIND="1"
$env:IFIND_ACCESS_TOKEN="<your-ifind-access-token>"
$env:IFIND_REFRESH_TOKEN="<your-ifind-refresh-token>"
$env:USE_IFIND_PUSH="1"
```

Moomoo：

```powershell
$env:USE_MOOMOO="1"
$env:MOOMOO_HOST="127.0.0.1"
$env:MOOMOO_PORT="11111"
```

Twelve Data：

```powershell
$env:TWELVE_DATA_API_KEY="<your-twelve-data-api-key>"
```

## 本地存储

- Redis：短 TTL 高频缓存，包括行情、盘口、iFinD token、iFinD push tick、第三方 AI 结果。
- DuckDB：K线历史与 AI 判断历史的本地分析型存储，文件位于 `data/l2llm.duckdb`。
- SQLite：轻量本地数据库，文件位于 `data/l2llm.db`，也作为外部数据失败时的本地历史兜底。

本地数据库文件较大，不能提交到 GitHub；应通过 `.gitignore` 忽略。

## 诊断

```powershell
python backend\test.py
python scripts\read_duckdb.py counts
python scripts\openai_probe.py
npm --prefix frontend run build
```

## Research Lab / Qlib

Qlib is integrated as an optional offline research and model-factory layer. It is intentionally not part of the realtime market watching path.

- Realtime system: quote, order book, ticks, seconds MACD, local AI, third-party AI.
- Research Lab: factor analysis, backtest, model training, prediction score, portfolio optimization.
- Backend APIs: `/api/research/qlib/status`, `/api/research/factor-analysis`, `/api/research/backtest`, `/api/research/model-training`, `/api/research/prediction`, `/api/research/portfolio-optimization`.
- Frontend: switch from `Live Market` to `Research Lab` in the React/PixiJS app.
- Optional packages: install `pyqlib` and `lightgbm` to enable real Qlib `LGBModel + Recorder + SignalRecord` model training. If Qlib training fails, the backend falls back to the local DuckDB baseline and returns the fallback reason.
- Optional Qlib market data: set `QLIB_PROVIDER_URI` to a complete Qlib provider directory when you want `PortAnaRecord` to generate official portfolio analysis artifacts. Without it, Backtest uses the Qlib prediction artifact with local DuckDB prices and reports the PortAnaRecord provider error.
- Portfolio Optimization uses Qlib prediction artifacts when available, combines them with realized volatility, and applies long-only, `maxWeight`, `minProbability`, and residual `CASH` constraints.

健康检查：

```text
http://127.0.0.1:5177/api/health
```

## 文档

完整函数清单、功能说明和 UML 图见：

```text
docs/project_functions_uml.md
```

依赖安装与本地服务准备见：

```text
docs/dependencies.md
```

## 2026-06-19 Update: Live, Research, Qlib Pipeline

The current architecture deliberately separates realtime watching from offline research:

- Live Market handles quotes, order book, ticks, seconds MACD, local AI, third-party chart/micro AI, and portfolio display.
- Research Lab handles factor analysis, backtest, model training, prediction score, and portfolio optimization.
- Qlib remains an offline research/model-factory layer. It is not imported by the realtime quote or WebSocket path.

### Research data pipeline

The Qlib data pipeline is implemented in `backend/research/qlib_data_pipeline.py`.

Flow:

```text
iFinD HTTP history -> Arrow/Parquet -> Research DuckDB -> Qlib Bin provider -> Research Lab workflows
```

Generated files:

```text
data/research/qlib_data_pipeline/parquet/
data/research/qlib_data_pipeline/qlib_pipeline.duckdb
data/research/qlib_data_pipeline/qlib_provider/
```

Pipeline APIs:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/research/qlib-data/status` | Pipeline status, iFinD token status, build lock state, DuckDB rows, provider path |
| `POST` | `/api/research/qlib-data/ifind-sync` | Pull historical data from iFinD, write Parquet/DuckDB, export Qlib Bin |

The pipeline has a process-global build lock. If another sync is running, the API returns `409 QLIB_DATA_PIPELINE_BUSY`.

Only daily Qlib Bin export is currently supported. Weekly/monthly data can be stored in Parquet/DuckDB, but Qlib provider export currently targets day frequency.

### Research provider behavior

`backend/research/qlib_adapter.py` resolves the provider in this order:

1. `QLIB_PROVIDER_URI`
2. `data/research/qlib_data_pipeline/qlib_provider`
3. `data/research/qlib_uri`

Research defaults to Qlib provider reads. It no longer silently reads the Live DuckDB database. DuckDB fallback is explicit only:

```powershell
$env:RESEARCH_ALLOW_DUCKDB_FALLBACK="1"
```

Returned data source labels include `qlib-provider`, `qlib-provider-missing`, and `duckdb-fallback`.

### Live storage behavior

Live storage now uses SQLite as the hot local write path. Live DuckDB writes are disabled by default to avoid Windows file-lock contention during page load and health checks:

```powershell
$env:LIVE_DUCKDB_WRITES="0"
```

Set `LIVE_DUCKDB_WRITES=1` only when intentionally testing DuckDB live writes. The current safer default keeps K-line and AI history in SQLite while Research uses a separate DuckDB file under `data/research/`.

### PortAnaRecord safety note

Qlib `PortAnaRecord` is disabled by default:

```powershell
$env:ENABLE_QLIB_PORTANA="0"
```

On the current Windows Python 3.12 stack, enabling PortAnaRecord can terminate the FastAPI process with a native access violation. The failure has been isolated to the `qdldl` native extension imported through `cvxpy` during Qlib strategy/exchange initialization, not to FastAPI or market data.

Use PortAnaRecord only in an isolated Qlib environment or subprocess. Recommended path: Python 3.10/3.11 dedicated Qlib environment with compatible `numpy`, `cvxpy`, and `qdldl` versions.
