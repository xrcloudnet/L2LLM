# L2LLM 依赖安装清单

更新时间：2026-06-16

## 1. Python 运行环境

建议使用 Python 3.12 或项目当前可用的本机 Python。安装依赖：

```powershell
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

如果使用 Codex 内置运行时，可按实际路径调用对应解释器：

```powershell
& "C:\Users\windows11\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe" -m pip install -r requirements.txt
```

## 2. Python 包说明

| 依赖 | 用途 | 是否必需 |
|---|---|---|
| `fastapi` | 后端 API 服务 | 必需 |
| `uvicorn` | FastAPI ASGI 服务 | 必需 |
| `pandas` | K线、指标、行情数据处理 | 必需 |
| `numpy` | 数值计算辅助 | 必需 |
| `httpx` | iFinD、Yahoo、Twelve Data、OpenAI/Gemini HTTP 请求 | 必需 |
| `akshare` | A 股备用行情、盘口、资金流 | 必需 |
| `SQLAlchemy` | SQLite 本地历史库 ORM | 必需 |
| `duckdb` | DuckDB 本地分析库 | 推荐 |
| `redis` | Redis/Memurai 高频缓存客户端 | 推荐 |
| `moomoo-api` | Moomoo OpenD 美股/港股主数据源 SDK | 美股/港股推荐 |
| `matplotlib` | 研究/回测图表输出 | 可选 |
| `backtrader` | 后续回测模块 | 可选 |
| `pyqlib` | Optional offline Research Lab engine for factor research, backtest workflow, model training, and portfolio optimization | 可选 |
| `lightgbm` | Optional model backend used by Qlib `LGBModel` in Research Lab model training | 可选 |

Qlib is optional by design. Install it separately when needed:

```powershell
python -m pip install pyqlib
python -m pip install lightgbm
```

The realtime market path does not import or require Qlib workflows.

For Qlib `PortAnaRecord` portfolio analysis, configure a complete Qlib provider directory with calendars and instruments:

```powershell
$env:QLIB_PROVIDER_URI="C:\path\to\qlib\cn_data"
```

Without `QLIB_PROVIDER_URI`, Research Lab still runs Qlib prediction based backtests from local artifacts, but `PortAnaRecord` may report that no daily calendar frequency is available.

## 3. 前端依赖

当前新前端是 `frontend/` 下的 React + TypeScript + PixiJS + Vite 工程。

```powershell
npm --prefix frontend install
npm --prefix frontend run dev
```

根目录脚本：

```powershell
npm run frontend:dev
npm run frontend:build
```

开发时通常需要同时启动：

```powershell
.\run_fastapi.ps1
npm run frontend:dev
```

Vite 默认代理 REST `/api` 到 `http://127.0.0.1:5177`。WebSocket tick 直接连接 FastAPI `/ws/ticks`。

## 4. 本地服务依赖

### Redis / Memurai

用于高频缓存、iFinD Push quote/tick 快照、第三方 AI 低频缓存。

```powershell
$env:USE_REDIS="1"
$env:REDIS_HOST="127.0.0.1"
$env:REDIS_PORT="6379"
$env:REDIS_DB="0"
```

Windows 可使用 Memurai；如果使用 Docker Redis：

```powershell
docker compose -f docker-compose.storage.yml up -d
```

### DuckDB

无需单独服务，只需要 Python 包 `duckdb`。数据库文件：

```text
data/l2llm.duckdb
```

### SQLite

Python 标准库自带。数据库文件：

```text
data/l2llm.db
```

## 5. 外部数据源

### A 股：iFinD

```powershell
$env:USE_IFIND="1"
$env:IFIND_ACCESS_TOKEN="<your-ifind-access-token>"
# 或配置 refresh token，由后端刷新 access token
$env:IFIND_REFRESH_TOKEN="<your-ifind-refresh-token>"
```

iFinD Push 缓存层：

```powershell
$env:USE_IFIND_PUSH="1"
$env:IFIND_PUSH_TTL="6"
$env:IFIND_PUSH_STALE_SECONDS="8"
```

临时 HTTP bridge 采样 tick：

```powershell
python scripts\ifind_push_bridge.py 688981 600519 --interval 1
```

### 美股/港股：Moomoo OpenD

```powershell
$env:USE_MOOMOO="1"
$env:MOOMOO_HOST="127.0.0.1"
$env:MOOMOO_PORT="11111"
```

需要本机安装并启动 Moomoo OpenD。若看到 moomoo 日志目录权限错误，通常不是依赖缺失，而是当前终端对用户日志目录不可写。

### Twelve Data

作为美股/港股备用数据源：

```powershell
$env:TWELVE_DATA_API_KEY="<your-twelve-data-api-key>"
```

## 6. 第三方 AI

### OpenAI

```powershell
$env:AI_PROVIDER="openai"
$env:USE_OPENAI="1"
$env:OPENAI_API_KEY="<your-openai-key>"
$env:OPENAI_MODEL="gpt-5-mini"
```

### Gemini

```powershell
$env:AI_PROVIDER="gemini"
$env:GEMINI_API_KEY="<your-gemini-key>"
$env:GEMINI_MODEL="gemini-2.5-flash"
```

低频和超时参数：

```powershell
$env:THIRD_PARTY_AI_TIMEOUT="20"
$env:THIRD_PARTY_CHART_MIN_INTERVAL="600"
$env:THIRD_PARTY_MICRO_MIN_INTERVAL="30"
$env:THIRD_PARTY_CHART_CACHE_TTL="1800"
$env:THIRD_PARTY_MICRO_CACHE_TTL="1200"
$env:THIRD_PARTY_ERROR_CACHE_TTL="15"
$env:OPENAI_MAX_OUTPUT_TOKENS="1000"
$env:OPENAI_REASONING_EFFORT="minimal"
```

## 7. 推荐启动顺序

1. 启动 Redis/Memurai。
2. 如需美股/港股主数据源，启动 Moomoo OpenD。
3. 启动后端：

```powershell
.\run_fastapi.ps1
```

4. 启动新前端：

```powershell
npm run frontend:dev
```

5. 如需 iFinD tick 采样，另开 PowerShell：

```powershell
python scripts\ifind_push_bridge.py 688981 600519 --interval 1
```

## 8. 快速验证

```powershell
python backend\test.py
python scripts\read_duckdb.py counts
python scripts\openai_probe.py
npm --prefix frontend run build
```

健康检查：

```text
http://127.0.0.1:5177/api/health
```

## 9. 2026-06-19 dependency and runtime notes

### Core Python packages

These packages are required or recommended by the current implementation:

| Package | Purpose | Required |
|---|---|---|
| `fastapi` | Backend API service | Yes |
| `uvicorn` | ASGI server | Yes |
| `pandas` | Market data processing | Yes |
| `SQLAlchemy` | SQLite ORM and local history | Yes |
| `duckdb` | Local analytical store and Research pipeline store | Recommended |
| `pyarrow` | Parquet/Arrow bridge for Qlib data pipeline | Recommended for Research |
| `redis` | Redis/Memurai cache client | Recommended |
| `httpx` | HTTP data providers and AI calls | Yes |
| `akshare` | A-share fallback data | Recommended |
| `moomoo` | Moomoo OpenD SDK | Optional |
| `pyqlib` | Offline Research Lab engine | Optional |
| `lightgbm` | Qlib LGBModel training backend | Optional |

### Storage toggles

Live and Research storage are separated:

```text
Live SQLite:      data/l2llm.db
Live DuckDB:      data/l2llm.duckdb
Research DuckDB:  data/research/qlib_data_pipeline/qlib_pipeline.duckdb
Research Qlib:    data/research/qlib_data_pipeline/qlib_provider/
```

Recommended defaults:

```powershell
$env:LIVE_DUCKDB_WRITES="0"
$env:RESEARCH_ALLOW_DUCKDB_FALLBACK="0"
$env:ENABLE_QLIB_PORTANA="0"
```

`LIVE_DUCKDB_WRITES=0` keeps the live page from holding a DuckDB write connection during hot market requests. SQLite remains the live local persistence path.

`RESEARCH_ALLOW_DUCKDB_FALLBACK=0` makes Research Lab prefer the Qlib provider and clearly report provider-missing status instead of silently reading the live database.

### Qlib Data Pipeline

The current iFinD-to-Qlib pipeline requires `pyarrow`, `duckdb`, and iFinD token configuration:

```powershell
$env:USE_IFIND="1"
$env:IFIND_ACCESS_TOKEN="<your-ifind-access-token>"
```

Frontend Research Lab exposes a `Qlib Data Pipeline` card. Backend APIs:

```text
GET  /api/research/qlib-data/status
POST /api/research/qlib-data/ifind-sync
```

The sync operation has a global build lock. A second concurrent sync returns `409 QLIB_DATA_PIPELINE_BUSY`.

### PortAnaRecord / cvxpy / qdldl warning

On the current Windows Python 3.12 environment, `PortAnaRecord` can crash the Python interpreter. The isolated repro shows:

```text
import cvxpy -> imports qdldl -> Windows access violation
```

Observed package stack:

```text
pyqlib 0.9.7
cvxpy 1.9.1
qdldl 0.1.9.post1
numpy 2.4.6
scipy 1.17.1
Python 3.12
```

Keep `ENABLE_QLIB_PORTANA=0` in the main FastAPI process. If official Qlib portfolio analysis is needed, run it from a dedicated Python 3.10/3.11 Qlib environment or an isolated subprocess.
