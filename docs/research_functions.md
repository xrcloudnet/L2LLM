# Research Function Inventory

Updated: 2026-06-20

This document lists the current Research Lab functions and their roles. The Research layer is intentionally separated from the realtime Live Market path. Live Market handles quotes, ticks, order book, seconds MACD, local AI, and third-party AI. Research handles offline data preparation, Qlib workflows, backtests, prediction scores, and portfolio optimization.

## API Route Mapping

The public FastAPI routes are defined in `backend/main.py` and call the Research functions through `asyncio.to_thread`.

| HTTP | Path | Endpoint function | Research function |
|---|---|---|---|
| GET | `/api/research/qlib/status` | `research_qlib_status_endpoint` | `qlib_status` |
| GET | `/api/research/qlib-data/status` | `research_qlib_data_status_endpoint` | `qlib_data_pipeline_status` |
| POST | `/api/research/qlib-data/ifind-sync` | `research_qlib_data_ifind_sync_endpoint` | `build_qlib_data_from_ifind` |
| POST | `/api/research/factor-analysis` | `research_factor_analysis_endpoint` | `factor_analysis` |
| POST | `/api/research/backtest` | `research_backtest_endpoint` | `backtest` |
| POST | `/api/research/model-training` | `research_model_training_endpoint` | `model_training` |
| GET | `/api/research/prediction` | `research_prediction_endpoint` | `prediction_score` |
| POST | `/api/research/portfolio-optimization` | `research_portfolio_optimization_endpoint` | `portfolio_optimization` |

## `backend/research/qlib_data_pipeline.py`

Purpose: build a local Qlib provider from iFinD historical A-share data.

Flow:

```text
iFinD HTTP history -> normalized DataFrame -> Parquet/Arrow -> Research DuckDB -> Qlib Bin provider
```

Generated storage:

```text
data/research/qlib_data_pipeline/parquet/
data/research/qlib_data_pipeline/qlib_pipeline.duckdb
data/research/qlib_data_pipeline/qlib_provider/
```

### Public Entry Functions

| Function | Role |
|---|---|
| `qlib_data_pipeline_status()` | Returns pipeline readiness: iFinD token state, build lock state, Parquet/DuckDB/provider paths, Qlib calendar/instrument counts, DuckDB row count. |
| `build_qlib_data_from_ifind(payload)` | Main build entry. Acquires the global build lock, then runs iFinD fetch, Parquet write, Research DuckDB load, and Qlib Bin export. |

### Pipeline Orchestration

| Function | Role |
|---|---|
| `_build_qlib_data_from_ifind_locked(payload)` | Internal build implementation after the lock is acquired. Resolves symbols, interval, date range, provider path, then executes all build stages. |
| `_fetch_ifind_history(symbols, start_date, end_date, interval)` | Calls iFinD history API and returns normalized sorted historical bars. |
| `_write_parquet(frame, interval)` | Writes per-symbol Parquet files under `parquet/interval=.../symbol=.../history.parquet`. |
| `_load_parquet_to_duckdb(parquet_files)` | Creates/updates `qlib_history_bars` in the Research DuckDB file and returns total row count. |
| `_export_duckdb_to_qlib(provider_uri, interval, symbols)` | Exports DuckDB rows into Qlib calendar, instrument, and feature `.bin` files. Currently supports daily Qlib export only. |

### iFinD Request And Parsing

| Function | Role |
|---|---|
| `_ifind_access_token()` | Reads `IFIND_ACCESS_TOKEN`; if missing, uses `IFIND_REFRESH_TOKEN` to request a new access token. |
| `_ifind_post(url, payload, access_token, retry=True)` | Sends a JSON POST request to iFinD, retries once on token error when refresh token is available, and raises on API errors. |
| `_parse_ifind_history_tables(data)` | Extracts rows from iFinD response tables and preserves table-level dates/symbols. |
| `_expand_ifind_table(raw_table, table_time)` | Supports both list-of-dict and dict-of-list iFinD table shapes. |
| `_with_table_time(row, time_value)` | Adds table-level date/time into a row when the row has no own date column. |
| `_normalize_history_frame(rows, interval)` | Converts iFinD rows into the canonical Research/Qlib schema. |

### Qlib Export Helpers

| Function | Role |
|---|---|
| `_write_qlib_bin(path, start_index, values)` | Writes Qlib FileFeatureStorage format: first float32 is calendar start index, followed by field values. |
| `_to_qlib_symbol(symbol)` | Converts A-share symbol to Qlib lower-case instrument form, such as `sh600519`. |
| `_qlib_freq(interval)` | Maps supported interval to Qlib frequency: `1d -> day`, `1wk -> week`, `1mo -> month`. |

### Symbol, Interval, And Utility Helpers

| Function | Role |
|---|---|
| `_payload_symbols(payload)` | Parses `symbol` or `symbols` from request payload and returns normalized unique symbols. |
| `_normalize_symbol(symbol)` | Normalizes A-share symbols into `SHxxxxxx` or `SZxxxxxx`. |
| `_to_ifind_code(symbol)` | Converts normalized symbol to iFinD code, such as `600519.SH`. |
| `_ifind_code_to_symbol(code)` | Converts iFinD code back to normalized symbol. |
| `_canonical_interval(interval)` | Normalizes research interval into `1d`, `1wk`, or `1mo`. |
| `_ifind_interval(interval)` | Maps interval to iFinD `Interval` parameter: `D`, `W`, or `M`. |
| `_ifind_token_error(data)` | Detects known iFinD token error codes. |
| `_first_existing_column(frame, candidates)` | Finds the first matching column case-insensitively. |
| `_duckdb_string_literal(value)` | Escapes string literals for DuckDB SQL snippets. |
| `_duckdb_row_count()` | Returns row count from Research DuckDB `qlib_history_bars`; returns 0 on missing/unavailable DB. |
| `_line_count(path)` | Counts non-empty lines in Qlib calendar/instrument text files. |
| `_now()` | Returns current UTC ISO timestamp. |

## `backend/research/qlib_adapter.py`

Purpose: provide Research Lab workflows over Qlib provider data, Qlib artifacts, and explicit baseline fallback.

Data source priority:

```text
QLIB_PROVIDER_URI
-> data/research/qlib_data_pipeline/qlib_provider
-> data/research/qlib_uri
-> DuckDB fallback only when allowDuckDbFallback=true or RESEARCH_ALLOW_DUCKDB_FALLBACK=1
```

### Public Workflow Functions

| Function | Role |
|---|---|
| `qlib_status()` | Reports whether `pyqlib` is installed and which provider URI will be used. Does not import Qlib into realtime paths. |
| `factor_analysis(payload)` | Runs Qlib Alpha158/Alpha360 factor analysis when possible; otherwise uses local baseline factor IC when fallback data is available. |
| `backtest(payload)` | Runs prediction-artifact backtest. Uses Qlib prediction artifacts when available; otherwise baseline timing backtest. `PortAnaRecord` is disabled by default. |
| `model_training(payload)` | Runs Qlib `LGBModel + Recorder + SignalRecord` workflow when available; otherwise trains local baseline factor-score model. |
| `prediction_score(symbol, interval="1d", limit=500)` | Reads latest Qlib prediction score from artifacts; otherwise calculates baseline prediction from research frame. |
| `portfolio_optimization(payload)` | Builds long-only constrained portfolio weights from Qlib prediction scores or baseline scores plus volatility constraints. |

### Factor Analysis

| Function | Role |
|---|---|
| `_baseline_factor_analysis(symbol, interval, horizon, df)` | Calculates baseline factors and IC using local feature engineering. |
| `_qlib_factor_analysis(symbol, interval, horizon, df, payload)` | Uses Qlib Alpha158/Alpha360 handler against the configured provider and returns ranked factor IC results. |

### Backtest

| Function | Role |
|---|---|
| `_baseline_backtest(symbol, interval, df, note=None)` | Uses local composite factor score as a timing signal and returns curve/metrics. |
| `_qlib_backtest(symbol, interval, df, prediction, payload)` | Uses Qlib prediction scores as trading signals, writes report/curve artifacts, and optionally calls PortAnaRecord. |
| `_portana_enabled(payload)` | Enables PortAnaRecord only when `enablePortAna` or `ENABLE_QLIB_PORTANA` is truthy. |
| `_run_portana_record(symbol, interval, prediction, payload)` | Runs Qlib `PortAnaRecord` and returns recorder/artifact metadata, or failure status. Disabled by default because current Windows Python 3.12 stack can crash in `cvxpy -> qdldl`. |
| `_align_prediction_to_features(prediction, features, symbol)` | Aligns Qlib prediction dates to local feature rows for backtest calculation. |

### Model Training

| Function | Role |
|---|---|
| `_baseline_model_training(symbol, interval, horizon, df)` | Trains a lightweight local baseline by correlating engineered features with forward returns and saves JSON weights. |
| `_qlib_model_training(symbol, interval, horizon, df, payload)` | Trains Qlib `LGBModel`, records an MLflow/Qlib experiment, saves model and prediction artifacts. |

### Prediction Artifacts

| Function | Role |
|---|---|
| `_qlib_prediction_score(symbol, interval)` | Reads `*_qlib_pred.pkl` or `*_qlib_prediction.csv` and converts latest prediction to direction/probability. |
| `_prediction_series(prediction)` | Normalizes Series/DataFrame prediction objects into a numeric Series. |
| `_load_qlib_prediction(symbol, interval)` | Loads stored Qlib prediction artifact and normalizes its MultiIndex. |
| `_normalize_prediction_index(prediction, symbol)` | Converts prediction index into Qlib-style `(datetime, instrument)` MultiIndex. |
| `_filter_prediction_to_provider(prediction, symbol)` | Filters predictions to configured provider calendar and instruments. |

### Qlib Provider Helpers

| Function | Role |
|---|---|
| `_qlib_provider_uri()` | Resolves provider path from `QLIB_PROVIDER_URI`, generated pipeline provider, or `data/research/qlib_uri`. |
| `_qlib_instrument_symbol(symbol)` | Converts market symbol into lower-case Qlib instrument. |
| `_init_qlib(qlib_module)` | Initializes Qlib with provider URI and MLflow experiment manager under `data/research/qlib_uri`. |
| `_qlib_daily_datetimes(values)` | Converts millisecond timestamps into China-market normalized daily datetimes. |
| `_qlib_provider_calendar()` | Reads provider `calendars/day.txt`. |
| `_qlib_provider_instruments()` | Reads provider `instruments/all.txt`. |
| `_load_qlib_provider_frame(symbol, interval, limit)` | Reads OHLCV data from Qlib provider via `D.features`. Currently returns data for `interval=1d`. |

### Research Frame Loading

| Function | Role |
|---|---|
| `_load_research_frame(symbol, interval, limit, payload=None)` | Main data loader for Research workflows. Prefers Qlib provider and only uses DuckDB fallback when explicitly allowed. |
| `_duckdb_fallback_allowed(payload)` | Reads payload `allowDuckDbFallback` or `RESEARCH_ALLOW_DUCKDB_FALLBACK`. |
| `_load_symbol_frame(symbol, interval, limit)` | Loads live historical candles through `list_market_candles`; used only as explicit fallback. |
| `_recent_symbols(limit, interval)` | Reads recent symbols from live DuckDB for fallback portfolio candidate generation. |
| `_symbols_with_qlib_predictions(interval)` | Lists symbols that have local Qlib prediction artifact files. |

### Portfolio Optimization

| Function | Role |
|---|---|
| `_portfolio_constraints(payload)` | Returns long-only, max weight, min weight, min probability, score source, and risk model constraints. |
| `_constrained_long_only_weights(scores, max_weight, min_weight)` | Converts risk-adjusted scores into capped long-only weights. |

### Feature And Metric Utilities

| Function | Role |
|---|---|
| `_feature_frame(df, horizon)` | Builds research features: returns, momentum, MA gap, volatility, volume ratio, RSI14, forward return. |
| `_composite_score(features)` | Combines standardized momentum/trend/volume/risk factors into one baseline score. |
| `_rsi(series, window)` | Calculates RSI using rolling average gain/loss. |
| `_z(series)` | Calculates rolling z-score, clipped to [-3, 3]. |
| `_corr(left, right)` | Computes correlation after dropping missing values; requires at least 20 rows. |
| `_weighted_prediction(frame, weights)` | Applies feature weights to standardized feature values. |
| `_direction_accuracy(pred, actual)` | Calculates sign-direction accuracy between prediction and realized return. |
| `_curve_points(features, curve, benchmark)` | Down-samples strategy and benchmark curves for frontend display. |
| `_max_drawdown(curve)` | Calculates maximum drawdown from an equity curve. |
| `_annualized_return(curve, interval)` | Annualizes total return based on interval. |
| `_sharpe(returns, interval)` | Calculates annualized Sharpe ratio. |
| `_win_rate(returns)` | Calculates positive-return ratio for non-zero returns. |

### Response And Validation Utilities

| Function | Role |
|---|---|
| `_factor_summary(rows)` | Builds a short factor-analysis summary from ranked IC rows. |
| `_quality(ic)` | Labels factor IC quality as `strong`, `watch`, `weak`, or `insufficient`. |
| `_insufficient(kind, symbol, interval, count, minimum, df=None)` | Standard insufficient-data response with provider/fallback diagnostics. |
| `_safe_float(value)` | Converts finite numeric values to float; returns `None` for NaN/inf. |
| `_last_number(series)` | Returns the latest valid numeric value. |
| `_positive_int(value, default)` | Parses a positive integer with fallback default. |
| `_symbol(payload)` | Normalizes `payload["symbol"]`, defaulting to `600519`. |
| `_now()` | Returns current UTC ISO timestamp. |

## `DuckDbQlibDataset`

Purpose: minimal Qlib-compatible Dataset wrapper built from local engineered feature rows. It is used by `_qlib_model_training`.

| Method | Role |
|---|---|
| `__init__(symbol, frame, feature_columns)` | Converts feature DataFrame into Qlib-style MultiIndex data and builds train/valid/test segments. |
| `prepare(segments, col_set="feature", data_key=None, **kwargs)` | Qlib Dataset-compatible accessor for feature or label data by segment. |
| `label(segment="test")` | Returns label Series for a segment. |
| `split_info()` | Returns train/valid/test row counts. |
| `_segment_frame(segment)` | Slices internal DataFrame by segment boundaries. |
| `_to_qlib_frame(symbol, frame, feature_columns)` | Converts feature rows into Qlib MultiIndex columns: `feature/*` and `label/LABEL0`. |
| `_build_segments(length)` | Creates 60% train, 20% valid, 20% test segment boundaries. |

## Main Call Graph

```mermaid
flowchart TD
  UI["Research Lab UI"] --> API["/api/research/*"]
  API --> Status["qlib_status"]
  API --> PipelineStatus["qlib_data_pipeline_status"]
  API --> PipelineBuild["build_qlib_data_from_ifind"]
  API --> Factor["factor_analysis"]
  API --> Backtest["backtest"]
  API --> Training["model_training"]
  API --> Prediction["prediction_score"]
  API --> Portfolio["portfolio_optimization"]

  PipelineBuild --> IFIND["_fetch_ifind_history"]
  IFIND --> Parse["_parse_ifind_history_tables"]
  Parse --> Normalize["_normalize_history_frame"]
  Normalize --> Parquet["_write_parquet"]
  Parquet --> ResearchDuck["_load_parquet_to_duckdb"]
  ResearchDuck --> QlibExport["_export_duckdb_to_qlib"]

  Factor --> ResearchFrame["_load_research_frame"]
  Backtest --> ResearchFrame
  Training --> ResearchFrame
  Prediction --> ResearchFrame
  Portfolio --> ResearchFrame
  ResearchFrame --> QlibProvider["_load_qlib_provider_frame"]
  ResearchFrame --> DuckFallback["_load_symbol_frame"]

  Training --> Dataset["DuckDbQlibDataset"]
  Training --> QlibPred["*_qlib_pred.pkl"]
  Backtest --> QlibPred
  Prediction --> QlibPred
  Portfolio --> QlibPred
```
