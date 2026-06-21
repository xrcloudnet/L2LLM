# Research 函数清单（中文说明）

更新时间：2026-06-20

本文档是 [research_functions.md](C:/Users/windows11/Documents/L2LLM/docs/research_functions.md) 的中文说明版，用来解释当前 Research Lab 相关函数的职责、入口关系和主要调用链。

Research 模块与实时看盘模块是分离的：

- Live Market：负责实时行情、盘口、ticks、秒级 MACD、本地 AI、第三方 AI。
- Research Lab：负责离线数据处理、Qlib 数据管线、因子分析、模型训练、回测、预测分数、组合优化。

## API 路由映射

Research 对外 API 定义在 `backend/main.py`，实际执行时通过 `asyncio.to_thread` 调用 `backend/research/` 里的同步函数。

| HTTP | 路径 | FastAPI endpoint | Research 函数 |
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

职责：把 iFinD 历史 A 股数据加工成本地 Qlib Provider。

整体流程：

```text
iFinD HTTP 历史行情 -> 标准化 DataFrame -> Parquet/Arrow -> Research DuckDB -> Qlib Bin Provider
```

生成目录：

```text
data/research/qlib_data_pipeline/parquet/
data/research/qlib_data_pipeline/qlib_pipeline.duckdb
data/research/qlib_data_pipeline/qlib_provider/
```

### 对外入口函数

| 函数 | 说明 |
|---|---|
| `qlib_data_pipeline_status()` | 返回数据管线状态，包括 iFinD token、构建锁、Parquet/DuckDB/Provider 路径、Qlib 日历/股票数量、DuckDB 行数。 |
| `build_qlib_data_from_ifind(payload)` | iFinD -> Qlib Provider 的主入口。先抢全局构建锁，再执行拉取、写 Parquet、入 DuckDB、导出 Qlib Bin。 |

### 数据管线编排函数

| 函数 | 说明 |
|---|---|
| `_build_qlib_data_from_ifind_locked(payload)` | 获取构建锁后的内部实现。解析股票、周期、日期、Provider 路径，并串起所有处理阶段。 |
| `_fetch_ifind_history(symbols, start_date, end_date, interval)` | 调用 iFinD 历史行情接口，返回标准化后的历史 K 线数据。 |
| `_write_parquet(frame, interval)` | 按股票写入 Parquet 文件，路径形如 `parquet/interval=1d/symbol=sh600519/history.parquet`。 |
| `_load_parquet_to_duckdb(parquet_files)` | 把 Parquet 数据写入 Research DuckDB 表 `qlib_history_bars`，并返回总行数。 |
| `_export_duckdb_to_qlib(provider_uri, interval, symbols)` | 从 DuckDB 导出 Qlib 日历、股票列表和 feature `.bin` 文件。目前 Qlib Bin 导出只支持日频。 |

### iFinD 请求与解析函数

| 函数 | 说明 |
|---|---|
| `_ifind_access_token()` | 读取 `IFIND_ACCESS_TOKEN`；如果没有，则尝试用 `IFIND_REFRESH_TOKEN` 获取新 token。 |
| `_ifind_post(url, payload, access_token, retry=True)` | 向 iFinD 发起 JSON POST 请求；token 异常时可用 refresh token 重试一次。 |
| `_parse_ifind_history_tables(data)` | 从 iFinD 返回结构中解析表格数据，并保留表级别的日期和股票代码。 |
| `_expand_ifind_table(raw_table, table_time)` | 兼容 iFinD 的两种表结构：list-of-dict 和 dict-of-list。 |
| `_with_table_time(row, time_value)` | 当单行数据没有日期字段时，把表级别日期补进去。 |
| `_normalize_history_frame(rows, interval)` | 将 iFinD 原始行转换成 Research/Qlib 统一字段。 |

### Qlib 导出辅助函数

| 函数 | 说明 |
|---|---|
| `_write_qlib_bin(path, start_index, values)` | 写 Qlib FileFeatureStorage 格式，首个 float32 是日历起始索引，后面是字段数值。 |
| `_to_qlib_symbol(symbol)` | 将 A 股代码转换为 Qlib 小写 instrument，例如 `SH600519 -> sh600519`。 |
| `_qlib_freq(interval)` | 将周期映射为 Qlib frequency：`1d -> day`、`1wk -> week`、`1mo -> month`。 |

### 股票、周期与工具函数

| 函数 | 说明 |
|---|---|
| `_payload_symbols(payload)` | 从请求中解析 `symbol` 或 `symbols`，返回去重后的标准 A 股代码。 |
| `_normalize_symbol(symbol)` | 将输入股票代码标准化为 `SHxxxxxx` 或 `SZxxxxxx`。 |
| `_to_ifind_code(symbol)` | 转成 iFinD 代码格式，例如 `SH600519 -> 600519.SH`。 |
| `_ifind_code_to_symbol(code)` | 将 iFinD 代码转回系统内部格式。 |
| `_canonical_interval(interval)` | 将研究周期统一为 `1d`、`1wk`、`1mo`。 |
| `_ifind_interval(interval)` | 将周期转为 iFinD 参数：`D`、`W`、`M`。 |
| `_ifind_token_error(data)` | 判断 iFinD 返回是否属于 token 错误。 |
| `_first_existing_column(frame, candidates)` | 在 DataFrame 中按候选列名查找第一个存在的列，大小写不敏感。 |
| `_duckdb_string_literal(value)` | 转义 DuckDB SQL 字符串字面量。 |
| `_duckdb_row_count()` | 返回 Research DuckDB 中 `qlib_history_bars` 的行数；失败时返回 0。 |
| `_line_count(path)` | 统计 Qlib 日历或股票列表文本中的非空行数。 |
| `_now()` | 返回 UTC ISO 时间戳。 |

## `backend/research/qlib_adapter.py`

职责：为 Research Lab 提供 Qlib Provider 读取、因子分析、模型训练、预测分数、回测和组合优化。

数据源优先级：

```text
QLIB_PROVIDER_URI
-> data/research/qlib_data_pipeline/qlib_provider
-> data/research/qlib_uri
-> 只有显式开启 allowDuckDbFallback=true 或 RESEARCH_ALLOW_DUCKDB_FALLBACK=1 时，才回退 Live DuckDB
```

### 对外工作流函数

| 函数 | 说明 |
|---|---|
| `qlib_status()` | 检查 `pyqlib` 是否安装，并返回当前 Qlib Provider 路径。不会把 Qlib 引入实时行情链路。 |
| `factor_analysis(payload)` | 因子分析入口。优先使用 Qlib Alpha158/Alpha360；失败或不可用时，在允许的情况下使用本地 baseline 因子 IC。 |
| `backtest(payload)` | 回测入口。优先使用 Qlib prediction artifact；没有预测文件时使用本地 baseline timing 回测。`PortAnaRecord` 默认关闭。 |
| `model_training(payload)` | 模型训练入口。优先运行 Qlib `LGBModel + Recorder + SignalRecord`；失败时回退本地 baseline 模型。 |
| `prediction_score(symbol, interval="1d", limit=500)` | 预测分数入口。优先读取 Qlib `pred.pkl` 或 prediction CSV；否则用 baseline 特征打分。 |
| `portfolio_optimization(payload)` | 组合优化入口。使用 Qlib 预测分数或 baseline 分数，加波动率约束生成 long-only 权重。 |

### 因子分析函数

| 函数 | 说明 |
|---|---|
| `_baseline_factor_analysis(symbol, interval, horizon, df)` | 基于本地工程特征计算因子 IC。 |
| `_qlib_factor_analysis(symbol, interval, horizon, df, payload)` | 使用 Qlib Alpha158/Alpha360 handler 从 Provider 中取特征并计算 IC 排名。 |

### 回测函数

| 函数 | 说明 |
|---|---|
| `_baseline_backtest(symbol, interval, df, note=None)` | 用本地综合因子分数作为择时信号，输出收益曲线和指标。 |
| `_qlib_backtest(symbol, interval, df, prediction, payload)` | 用 Qlib 预测分数做信号回测，写入 report/curve artifact，可选调用 PortAnaRecord。 |
| `_portana_enabled(payload)` | 只有请求参数 `enablePortAna` 或环境变量 `ENABLE_QLIB_PORTANA` 为真时，才启用 PortAnaRecord。 |
| `_run_portana_record(symbol, interval, prediction, payload)` | 调用 Qlib `PortAnaRecord` 生成组合分析结果。当前 Windows Python 3.12 环境下可能因 `cvxpy -> qdldl` 崩溃，所以默认关闭。 |
| `_align_prediction_to_features(prediction, features, symbol)` | 将 Qlib 预测日期对齐到本地 feature 行，供回测计算使用。 |

### 模型训练函数

| 函数 | 说明 |
|---|---|
| `_baseline_model_training(symbol, interval, horizon, df)` | 根据工程特征与未来收益的相关性训练一个轻量 baseline 权重模型，并保存 JSON。 |
| `_qlib_model_training(symbol, interval, horizon, df, payload)` | 运行 Qlib `LGBModel` 训练，记录 Qlib/MLflow experiment，并保存模型和预测文件。 |

### 预测文件与预测分数函数

| 函数 | 说明 |
|---|---|
| `_qlib_prediction_score(symbol, interval)` | 读取 `*_qlib_pred.pkl` 或 `*_qlib_prediction.csv`，把最新预测分数转换为方向和概率。 |
| `_prediction_series(prediction)` | 将 Series/DataFrame 形式的预测对象统一转成数值 Series。 |
| `_load_qlib_prediction(symbol, interval)` | 加载本地 Qlib 预测文件，并标准化索引。 |
| `_normalize_prediction_index(prediction, symbol)` | 将预测索引统一为 Qlib 风格 `(datetime, instrument)` MultiIndex。 |
| `_filter_prediction_to_provider(prediction, symbol)` | 根据当前 Qlib Provider 的日历和股票列表过滤预测数据。 |

### Qlib Provider 辅助函数

| 函数 | 说明 |
|---|---|
| `_qlib_provider_uri()` | 解析 Qlib Provider 路径，优先环境变量，其次数据管线生成目录，再到默认 `qlib_uri`。 |
| `_qlib_instrument_symbol(symbol)` | 把市场代码转换为 Qlib 小写 instrument。 |
| `_init_qlib(qlib_module)` | 初始化 Qlib，配置 Provider 和 MLflow experiment manager。 |
| `_qlib_daily_datetimes(values)` | 将毫秒时间戳转换为中国市场日频日期，并去掉时区偏移。 |
| `_qlib_provider_calendar()` | 读取 Qlib Provider 的 `calendars/day.txt`。 |
| `_qlib_provider_instruments()` | 读取 Qlib Provider 的 `instruments/all.txt`。 |
| `_load_qlib_provider_frame(symbol, interval, limit)` | 通过 Qlib `D.features` 读取 OHLCV 数据。目前主要支持 `interval=1d`。 |

### Research 数据加载函数

| 函数 | 说明 |
|---|---|
| `_load_research_frame(symbol, interval, limit, payload=None)` | Research 主数据加载入口。优先 Qlib Provider；只有显式允许时才回退 Live DuckDB。 |
| `_duckdb_fallback_allowed(payload)` | 判断是否允许 DuckDB fallback，读取 payload 或 `RESEARCH_ALLOW_DUCKDB_FALLBACK`。 |
| `_load_symbol_frame(symbol, interval, limit)` | 从 live history 中读取 K 线，只作为显式 fallback。 |
| `_recent_symbols(limit, interval)` | 从 live DuckDB 中取最近有数据的股票，用于 fallback 的组合候选。 |
| `_symbols_with_qlib_predictions(interval)` | 扫描本地 prediction artifact，找出已有 Qlib 预测文件的股票。 |

### 组合优化函数

| 函数 | 说明 |
|---|---|
| `_portfolio_constraints(payload)` | 返回组合约束，包括 long-only、最大权重、最小权重、最小概率、风险模型。 |
| `_constrained_long_only_weights(scores, max_weight, min_weight)` | 将风险调整后的分数转成 capped long-only 权重。 |

### 特征与指标工具函数

| 函数 | 说明 |
|---|---|
| `_feature_frame(df, horizon)` | 构造研究特征：收益、动量、MA gap、波动率、量比、RSI14、未来收益。 |
| `_composite_score(features)` | 将动量、趋势、量能、风险因子标准化并合成 baseline 分数。 |
| `_rsi(series, window)` | 用滚动平均上涨/下跌幅计算 RSI。 |
| `_z(series)` | 计算滚动 z-score，并限制在 [-3, 3]。 |
| `_corr(left, right)` | 去除缺失值后计算相关系数，至少需要 20 行。 |
| `_weighted_prediction(frame, weights)` | 按 feature 权重生成 baseline 预测分数。 |
| `_direction_accuracy(pred, actual)` | 计算预测方向与实际收益方向的一致率。 |
| `_curve_points(features, curve, benchmark)` | 对策略曲线和基准曲线降采样，供前端展示。 |
| `_max_drawdown(curve)` | 计算最大回撤。 |
| `_annualized_return(curve, interval)` | 根据周期估算年化收益。 |
| `_sharpe(returns, interval)` | 计算年化 Sharpe。 |
| `_win_rate(returns)` | 计算非零收益中的胜率。 |

### 响应与校验工具函数

| 函数 | 说明 |
|---|---|
| `_factor_summary(rows)` | 根据 IC 排名生成简短因子分析摘要。 |
| `_quality(ic)` | 将 IC 质量标记为 `strong`、`watch`、`weak`、`insufficient`。 |
| `_insufficient(kind, symbol, interval, count, minimum, df=None)` | 构造统一的“数据不足”响应，并带上 Provider/fallback 诊断信息。 |
| `_safe_float(value)` | 将有限数值转成 float；NaN/inf 返回 `None`。 |
| `_last_number(series)` | 返回 Series 中最后一个有效数字。 |
| `_positive_int(value, default)` | 解析正整数，失败时使用默认值。 |
| `_symbol(payload)` | 标准化 `payload["symbol"]`，默认 `600519`。 |
| `_now()` | 返回 UTC ISO 时间戳。 |

## `DuckDbQlibDataset`

职责：把本地工程特征包装成一个最小 Qlib Dataset，供 `_qlib_model_training` 调用。

| 方法 | 说明 |
|---|---|
| `__init__(symbol, frame, feature_columns)` | 将特征 DataFrame 转为 Qlib 风格 MultiIndex 数据，并划分 train/valid/test。 |
| `prepare(segments, col_set="feature", data_key=None, **kwargs)` | Qlib Dataset 兼容接口，按 segment 返回 feature 或 label。 |
| `label(segment="test")` | 返回某个 segment 的 label Series。 |
| `split_info()` | 返回 train/valid/test 的行数。 |
| `_segment_frame(segment)` | 按 segment 边界切片内部 DataFrame。 |
| `_to_qlib_frame(symbol, frame, feature_columns)` | 将本地特征行转换为 Qlib MultiIndex 列：`feature/*` 和 `label/LABEL0`。 |
| `_build_segments(length)` | 按 60%/20%/20% 划分 train、valid、test。 |

## 主调用关系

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

## 使用建议

- 新增 Research 功能时，优先新增独立函数，再由 `backend/main.py` 暴露 API。
- 不要把 Qlib workflow 放进实时行情链路，避免影响 Live Market 响应速度和稳定性。
- Research 默认读 Qlib Provider；需要临时读 live 历史库时，显式传 `allowDuckDbFallback=true`。
- `PortAnaRecord` 目前建议只在隔离环境或子进程中运行，不建议在主 FastAPI 进程中开启。
