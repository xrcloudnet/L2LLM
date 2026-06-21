from __future__ import annotations

import json
import os
import pickle
from datetime import datetime, timezone
from importlib import metadata
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from backend.db import duckdb_connect, list_market_candles
from backend.providers.common import CHINA_TZ, normalize_market_response_symbol

ROOT = Path(__file__).resolve().parents[2]
ARTIFACT_DIR = ROOT / "data" / "research"
QLIB_URI = ARTIFACT_DIR / "qlib_uri"
GENERATED_QLIB_PROVIDER_URI = ARTIFACT_DIR / "qlib_data_pipeline" / "qlib_provider"
FEATURE_COLUMNS = ["momentum_5", "momentum_20", "volume_ratio", "rsi14", "ma_gap", "volatility_20"]


def qlib_status() -> dict[str, Any]:
    """Report Qlib readiness without making it part of the realtime path."""
    try:
        version = metadata.version("pyqlib")
        return {
            "available": True,
            "version": version,
            "mode": "qlib-ready",
            "providerUri": _qlib_provider_uri(),
            "message": "Qlib is installed. Offline research endpoints can be wired to Qlib workflows.",
        }
    except metadata.PackageNotFoundError:
        return {
            "available": False,
            "version": None,
            "mode": "local-baseline",
            "providerUri": _qlib_provider_uri(),
            "message": "pyqlib is not installed. Using DuckDB historical candles with local baseline analytics.",
        }


def factor_analysis(payload: dict[str, Any]) -> dict[str, Any]:
    symbol = _symbol(payload)
    interval = str(payload.get("interval") or "1d").lower()
    horizon = _positive_int(payload.get("horizon"), 5)
    df = _load_research_frame(symbol=symbol, interval=interval, limit=_positive_int(payload.get("limit"), 1500), payload=payload)
    if len(df) < 40:
        return _insufficient("factor_analysis", symbol, interval, len(df), 40, df=df)

    if qlib_status().get("available"):
        try:
            return _qlib_factor_analysis(symbol=symbol, interval=interval, horizon=horizon, df=df, payload=payload)
        except Exception as exc:
            fallback = _baseline_factor_analysis(symbol=symbol, interval=interval, horizon=horizon, df=df)
            fallback["metrics"] = {
                "workflow": "local-baseline",
                "dataSource": df.attrs.get("source", "duckdb"),
                "qlibAlphaFallbackReason": str(exc),
                "requestedFactorSet": str(payload.get("factorSet") or "Alpha158"),
            }
            fallback["summary"] = f"Qlib Alpha factor analysis failed, used DuckDB baseline factors: {exc}"
            return fallback
    return _baseline_factor_analysis(symbol=symbol, interval=interval, horizon=horizon, df=df)


def _baseline_factor_analysis(*, symbol: str, interval: str, horizon: int, df: pd.DataFrame) -> dict[str, Any]:
    features = _feature_frame(df, horizon=horizon)
    factor_names = ["momentum_5", "momentum_20", "volume_ratio", "rsi14", "ma_gap", "volatility_20"]
    rows = []
    for name in factor_names:
        ic = _corr(features[name], features["forward_return"])
        latest = _last_number(features[name])
        rows.append(
            {
                "factor": name,
                "ic": ic,
                "latest": latest,
                "direction": "positive" if ic is not None and ic >= 0 else "negative",
                "quality": _quality(ic),
            }
        )

    return {
        "kind": "factor_analysis",
        "symbol": symbol,
        "interval": interval,
        "horizon": horizon,
        "barCount": len(df),
        "qlib": qlib_status(),
        "metrics": {"dataSource": df.attrs.get("source", "duckdb")},
        "factors": rows,
        "summary": _factor_summary(rows),
        "updatedAt": _now(),
    }


def _qlib_factor_analysis(*, symbol: str, interval: str, horizon: int, df: pd.DataFrame, payload: dict[str, Any]) -> dict[str, Any]:
    import qlib
    from qlib.data import D
    from qlib.contrib.data.handler import Alpha158, Alpha360

    if interval != "1d":
        raise RuntimeError("Qlib Alpha158/Alpha360 factor analysis currently requires interval=1d.")
    _init_qlib(qlib)
    factor_set = str(payload.get("factorSet") or "Alpha158")
    handler_cls = Alpha360 if factor_set.lower() == "alpha360" else Alpha158
    qlib_symbol = _qlib_instrument_symbol(symbol)
    dates = _qlib_daily_datetimes(df["time"])
    calendar = pd.to_datetime(D.calendar(freq="day")).tz_localize(None)
    if calendar.empty:
        raise RuntimeError(f"Qlib provider {_qlib_provider_uri()} has no day calendar.")
    provider_start = calendar.min()
    provider_end = calendar.max()
    local_start = dates.min()
    local_end = dates.max()
    start_dt = max(local_start, provider_start)
    end_dt = min(local_end, provider_end)
    date_source = "local-provider-overlap"
    if pd.isna(start_dt) or pd.isna(end_dt) or start_dt > end_dt:
        lookback = min(_positive_int(payload.get("limit"), 500), len(calendar))
        start_dt = calendar[-lookback]
        end_dt = provider_end
        date_source = "provider-latest-no-local-overlap"
    start_time = start_dt.strftime("%Y-%m-%d")
    end_time = end_dt.strftime("%Y-%m-%d")
    handler = handler_cls(
        instruments=[qlib_symbol],
        start_time=start_time,
        end_time=end_time,
        fit_start_time=start_time,
        fit_end_time=end_time,
        freq="day",
        infer_processors=[],
        learn_processors=[],
    )
    raw = handler.fetch(col_set=["feature", "label"], data_key=handler.DK_R)
    if raw.empty:
        raise RuntimeError(
            f"Qlib {factor_set} returned empty data for {qlib_symbol}. "
            f"provider range {provider_start.date()} to {provider_end.date()}, requested {start_time} to {end_time}."
        )
    if isinstance(raw.columns, pd.MultiIndex):
        feature_df = raw["feature"] if "feature" in raw.columns.get_level_values(0) else raw
        label_df = raw["label"] if "label" in raw.columns.get_level_values(0) else None
    else:
        feature_df = raw
        label_df = None
    if label_df is not None and not label_df.empty:
        label = pd.to_numeric(label_df.iloc[:, 0], errors="coerce").reset_index(drop=True)
        feature_data = feature_df.reset_index(drop=True)
    else:
        local_label = _feature_frame(df, horizon=horizon)["forward_return"].tail(len(feature_df)).reset_index(drop=True)
        label = local_label
        feature_data = feature_df.reset_index(drop=True)
    rows = []
    for column in feature_data.columns:
        series = pd.to_numeric(feature_data[column], errors="coerce")
        ic = _corr(series.reset_index(drop=True), label)
        rows.append(
            {
                "factor": str(column),
                "ic": ic,
                "latest": _last_number(series),
                "direction": "positive" if ic is not None and ic >= 0 else "negative",
                "quality": _quality(ic),
                "source": factor_set,
            }
        )
    rows.sort(key=lambda item: abs(item.get("ic") or 0.0), reverse=True)
    max_factors = _positive_int(payload.get("maxFactors"), 20)
    selected = rows[:max_factors]
    return {
        "kind": "factor_analysis",
        "symbol": symbol,
        "interval": interval,
        "horizon": horizon,
        "barCount": len(raw),
        "qlib": qlib_status(),
        "metrics": {
            "workflow": "qlib-alpha",
            "dataSource": df.attrs.get("source", "qlib-provider"),
            "factorSet": factor_set,
            "providerUri": _qlib_provider_uri(),
            "qlibInstrument": qlib_symbol,
            "dateSource": date_source,
            "providerStart": provider_start.strftime("%Y-%m-%d"),
            "providerEnd": provider_end.strftime("%Y-%m-%d"),
            "totalFactors": len(rows),
            "shownFactors": len(selected),
            "startTime": start_time,
            "endTime": end_time,
        },
        "factors": selected,
        "summary": f"Qlib {factor_set} factor analysis completed. {_factor_summary(selected)}",
        "updatedAt": _now(),
    }


def backtest(payload: dict[str, Any]) -> dict[str, Any]:
    symbol = _symbol(payload)
    interval = str(payload.get("interval") or "1d").lower()
    df = _load_research_frame(symbol=symbol, interval=interval, limit=_positive_int(payload.get("limit"), 1500), payload=payload)
    if len(df) < 60:
        return _insufficient("backtest", symbol, interval, len(df), 60, df=df)

    qlib_pred = _load_qlib_prediction(symbol, interval)
    if qlib_status().get("available") and qlib_pred is not None:
        return _qlib_backtest(symbol=symbol, interval=interval, df=df, prediction=qlib_pred, payload=payload)
    return _baseline_backtest(symbol=symbol, interval=interval, df=df, note="Run Model Training first to create Qlib prediction artifacts.")


def _baseline_backtest(*, symbol: str, interval: str, df: pd.DataFrame, note: str | None = None) -> dict[str, Any]:
    features = _feature_frame(df, horizon=1)
    signal = _composite_score(features)
    position = (signal > 0).astype(float).shift(1).fillna(0.0)
    returns = features["close"].pct_change().fillna(0.0)
    strategy = position * returns
    curve = (1 + strategy).cumprod()
    benchmark = (1 + returns).cumprod()
    max_drawdown = _max_drawdown(curve)
    total_return = float(curve.iloc[-1] - 1)
    benchmark_return = float(benchmark.iloc[-1] - 1)
    annualized = _annualized_return(curve, interval)
    sharpe = _sharpe(strategy, interval)
    trades = int(((position.diff().fillna(0.0)) > 0).sum())

    return {
        "kind": "backtest",
        "symbol": symbol,
        "interval": interval,
        "barCount": len(df),
        "qlib": qlib_status(),
        "metrics": {
            "workflow": "local-baseline",
            "dataSource": df.attrs.get("source", "duckdb"),
            "totalReturn": total_return,
            "benchmarkReturn": benchmark_return,
            "annualizedReturn": annualized,
            "maxDrawdown": max_drawdown,
            "sharpe": sharpe,
            "trades": trades,
            "winRate": _win_rate(strategy[position > 0]),
        },
        "curve": _curve_points(features, curve, benchmark),
        "summary": f"Baseline factor timing return {total_return:.2%}, benchmark {benchmark_return:.2%}." + (f" {note}" if note else ""),
        "updatedAt": _now(),
    }


def _qlib_backtest(*, symbol: str, interval: str, df: pd.DataFrame, prediction: pd.Series, payload: dict[str, Any]) -> dict[str, Any]:
    portana = _run_portana_record(symbol=symbol, interval=interval, prediction=prediction, payload=payload) if _portana_enabled(payload) else {
        "status": "disabled",
        "error": "PortAnaRecord is disabled by default because it can terminate the FastAPI process in this Windows/Qlib runtime. Set enablePortAna=true or ENABLE_QLIB_PORTANA=1 to run it explicitly.",
    }
    features = _feature_frame(df, horizon=1).dropna(subset=["time", "close"]).copy()
    signal = _align_prediction_to_features(prediction, features, symbol=symbol)
    position = (signal > signal.median()).astype(float).shift(1).fillna(0.0)
    returns = features["close"].pct_change().fillna(0.0)
    strategy = position * returns
    curve = (1 + strategy).cumprod()
    benchmark = (1 + returns).cumprod()
    total_return = float(curve.iloc[-1] - 1)
    benchmark_return = float(benchmark.iloc[-1] - 1)
    metrics = {
        "workflow": "qlib-prediction",
        "dataSource": df.attrs.get("source", "duckdb"),
        "portAnaStatus": portana["status"],
        "portAnaRecorderId": portana.get("recorderId"),
        "portAnaExperiment": portana.get("experimentName"),
        "portAnaArtifactPath": portana.get("artifactPath"),
        "portAnaError": portana.get("error"),
        "totalReturn": total_return,
        "benchmarkReturn": benchmark_return,
        "annualizedReturn": _annualized_return(curve, interval),
        "maxDrawdown": _max_drawdown(curve),
        "sharpe": _sharpe(strategy, interval),
        "trades": int(((position.diff().fillna(0.0)) != 0).sum()),
        "winRate": _win_rate(strategy[position > 0]),
    }
    report_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_backtest_report.pkl"
    curve_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_backtest_curve.csv"
    pd.DataFrame({"return": strategy, "bench": returns, "position": position, "score": signal}).to_pickle(report_file)
    pd.DataFrame({"time": features["time"], "strategy": curve, "benchmark": benchmark}).to_csv(curve_file, index=False)
    metrics["reportArtifact"] = str(report_file)
    metrics["curveArtifact"] = str(curve_file)
    status_note = "PortAnaRecord generated." if portana["status"] == "generated" else f"PortAnaRecord {portana['status']}: {portana.get('error')}"
    return {
        "kind": "backtest",
        "symbol": symbol,
        "interval": interval,
        "barCount": len(df),
        "qlib": qlib_status(),
        "metrics": metrics,
        "curve": _curve_points(features, curve, benchmark),
        "summary": f"Qlib prediction backtest return {total_return:.2%}, benchmark {benchmark_return:.2%}. {status_note}",
        "updatedAt": _now(),
    }


def _portana_enabled(payload: dict[str, Any]) -> bool:
    value = payload.get("enablePortAna")
    if value is None:
        value = os.getenv("ENABLE_QLIB_PORTANA")
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def model_training(payload: dict[str, Any]) -> dict[str, Any]:
    symbol = _symbol(payload)
    interval = str(payload.get("interval") or "1d").lower()
    horizon = _positive_int(payload.get("horizon"), 5)
    df = _load_research_frame(symbol=symbol, interval=interval, limit=_positive_int(payload.get("limit"), 1500), payload=payload)
    if len(df) < 80:
        return _insufficient("model_training", symbol, interval, len(df), 80, df=df)

    if qlib_status().get("available"):
        try:
            return _qlib_model_training(symbol=symbol, interval=interval, horizon=horizon, df=df, payload=payload)
        except Exception as exc:
            fallback = _baseline_model_training(symbol=symbol, interval=interval, horizon=horizon, df=df)
            fallback["model"]["qlibFallbackReason"] = str(exc)
            fallback["summary"] = f"Qlib workflow failed, used local baseline fallback: {exc}"
            return fallback
    return _baseline_model_training(symbol=symbol, interval=interval, horizon=horizon, df=df)


def _baseline_model_training(*, symbol: str, interval: str, horizon: int, df: pd.DataFrame) -> dict[str, Any]:
    features = _feature_frame(df, horizon=horizon).dropna()
    train = features[FEATURE_COLUMNS + ["forward_return"]].dropna()
    split = max(20, int(len(train) * 0.8))
    train_part = train.iloc[:split]
    test_part = train.iloc[split:]
    weights = {}
    for col in FEATURE_COLUMNS:
        weights[col] = _corr(train_part[col], train_part["forward_return"]) or 0.0
    pred = _weighted_prediction(test_part, weights)
    accuracy = _direction_accuracy(pred, test_part["forward_return"]) if len(test_part) else None

    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    artifact = ARTIFACT_DIR / f"{symbol}_{interval}_baseline_model.json"
    artifact.write_text(
        json.dumps(
            {
                "symbol": symbol,
                "interval": interval,
                "horizon": horizon,
                "weights": weights,
                "trainedAt": _now(),
            },
            ensure_ascii=True,
            indent=2,
        ),
        encoding="utf-8",
    )

    return {
        "kind": "model_training",
        "symbol": symbol,
        "interval": interval,
        "horizon": horizon,
        "barCount": len(df),
        "qlib": qlib_status(),
        "model": {
            "name": "baseline_factor_score",
            "workflow": "local-baseline",
            "dataSource": df.attrs.get("source", "duckdb"),
            "artifact": str(artifact),
            "trainRows": len(train_part),
            "testRows": len(test_part),
            "directionAccuracy": accuracy,
            "weights": weights,
        },
        "summary": "Local baseline model trained from DuckDB candles. Install pyqlib to replace this with Qlib workflow training.",
        "updatedAt": _now(),
    }


def _qlib_model_training(*, symbol: str, interval: str, horizon: int, df: pd.DataFrame, payload: dict[str, Any]) -> dict[str, Any]:
    import qlib
    from qlib.contrib.model.gbdt import LGBModel
    from qlib.workflow import R
    from qlib.workflow.record_temp import SignalRecord

    mlflow_uri = _init_qlib(qlib)

    features = _feature_frame(df, horizon=horizon).dropna(subset=[*FEATURE_COLUMNS, "forward_return"]).copy()
    if len(features) < 80:
        raise RuntimeError(f"Qlib training needs at least 80 feature rows, found {len(features)}")
    dataset = DuckDbQlibDataset(symbol=_qlib_instrument_symbol(symbol), frame=features, feature_columns=FEATURE_COLUMNS)
    split_info = dataset.split_info()
    if split_info["trainRows"] < 20 or split_info["validRows"] < 5 or split_info["testRows"] < 5:
        raise RuntimeError(f"not enough segmented rows for Qlib training: {split_info}")

    model = LGBModel(
        loss=str(payload.get("loss") or "mse"),
        learning_rate=float(payload.get("learningRate") or 0.05),
        num_leaves=int(payload.get("numLeaves") or 32),
        max_depth=int(payload.get("maxDepth") or 6),
        n_estimators=int(payload.get("nEstimators") or 120),
        colsample_bytree=float(payload.get("colsampleBytree") or 0.8879),
        subsample=float(payload.get("subsample") or 0.8789),
        seed=int(payload.get("seed") or 2026),
        verbosity=-1,
    )

    experiment_name = f"l2llm_qlib_{symbol}_{interval}"
    with R.start(experiment_name=experiment_name):
        recorder = R.get_recorder()
        recorder.log_params(
            symbol=symbol,
            interval=interval,
            horizon=horizon,
            train_rows=split_info["trainRows"],
            valid_rows=split_info["validRows"],
            test_rows=split_info["testRows"],
            features=",".join(FEATURE_COLUMNS),
        )
        model.fit(dataset)
        pred = _normalize_prediction_index(model.predict(dataset, segment="test"), symbol)
        test_label = dataset.label("test").reindex(pred.index)
        ic = _corr(pred.rename("pred"), test_label.rename("label"))
        direction_accuracy = _direction_accuracy(pred, test_label)
        recorder.log_metrics(test_ic=ic or 0.0, direction_accuracy=direction_accuracy or 0.0)
        recorder.save_objects(trained_model=model)
        signal_record_error = None
        try:
            SignalRecord(model, dataset, recorder).generate()
        except Exception as exc:
            signal_record_error = str(exc)
        recorder_id = recorder.id
        recorder_uri = getattr(recorder, "uri", None) or mlflow_uri

    artifact = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_model.pkl"
    with artifact.open("wb") as file:
        pickle.dump(model, file)
    prediction_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_prediction.csv"
    pred.rename("score").to_csv(prediction_file)
    pred_pkl = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_pred.pkl"
    pred.rename("score").to_pickle(pred_pkl)

    return {
        "kind": "model_training",
        "symbol": symbol,
        "interval": interval,
        "horizon": horizon,
        "barCount": len(df),
        "qlib": qlib_status(),
        "model": {
            "name": "qlib_lgbmodel",
            "workflow": "qlib",
            "dataSource": df.attrs.get("source", "duckdb"),
            "qlibInstrument": _qlib_instrument_symbol(symbol),
            "artifact": str(artifact),
            "predictionArtifact": str(prediction_file),
            "predictionPkl": str(pred_pkl),
            "experimentName": experiment_name,
            "recorderId": recorder_id,
            "recorderUri": recorder_uri,
            "trainRows": split_info["trainRows"],
            "validRows": split_info["validRows"],
            "testRows": split_info["testRows"],
            "testIC": ic,
            "directionAccuracy": direction_accuracy,
            "signalRecord": "generated" if signal_record_error is None else "failed",
            "signalRecordError": signal_record_error,
        },
        "summary": "Qlib workflow completed with LGBModel, Recorder, and prediction artifact.",
        "updatedAt": _now(),
    }


def prediction_score(symbol: str, interval: str = "1d", limit: int = 500) -> dict[str, Any]:
    normalized = normalize_market_response_symbol(symbol)
    qlib_prediction = _qlib_prediction_score(normalized, interval)
    if qlib_prediction:
        return qlib_prediction

    df = _load_research_frame(symbol=normalized, interval=interval, limit=limit, payload={})
    if len(df) < 40:
        return _insufficient("prediction_score", normalized, interval, len(df), 40, df=df)

    features = _feature_frame(df, horizon=5)
    score = float(_composite_score(features).iloc[-1])
    probability = int(max(0, min(100, round(50 + score * 12))))
    direction = "bullish" if probability >= 58 else "bearish" if probability <= 42 else "neutral"
    latest = features.iloc[-1]
    return {
        "kind": "prediction_score",
        "symbol": normalized,
        "interval": interval,
        "barCount": len(df),
        "qlib": qlib_status(),
        "score": score,
        "probability": probability,
        "direction": direction,
        "features": {
            "dataSource": df.attrs.get("source", "duckdb"),
            "momentum5": _safe_float(latest.get("momentum_5")),
            "momentum20": _safe_float(latest.get("momentum_20")),
            "volumeRatio": _safe_float(latest.get("volume_ratio")),
            "rsi14": _safe_float(latest.get("rsi14")),
            "maGap": _safe_float(latest.get("ma_gap")),
            "volatility20": _safe_float(latest.get("volatility_20")),
        },
        "summary": f"{normalized} baseline prediction is {direction}, probability {probability}%.",
        "updatedAt": _now(),
    }


def _qlib_prediction_score(symbol: str, interval: str) -> dict[str, Any] | None:
    pred_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_pred.pkl"
    csv_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_prediction.csv"
    source = None
    try:
        if pred_file.exists():
            prediction = pd.read_pickle(pred_file)
            source = pred_file
        elif csv_file.exists():
            prediction = pd.read_csv(csv_file, index_col=[0, 1])
            source = csv_file
        else:
            return None
        series = _prediction_series(prediction).dropna()
        if series.empty:
            return None
        latest_score = float(series.iloc[-1])
        mean = float(series.mean())
        std = float(series.std() or 0.0)
        z_score = (latest_score - mean) / max(std, 1e-9)
        probability = int(max(0, min(100, round(50 + z_score * 12))))
        direction = "bullish" if probability >= 58 else "bearish" if probability <= 42 else "neutral"
        latest_index = series.index[-1]
        latest_time = str(latest_index[0] if isinstance(latest_index, tuple) else latest_index)
        return {
            "kind": "prediction_score",
            "symbol": symbol,
            "interval": interval,
            "barCount": int(len(series)),
            "qlib": qlib_status(),
            "score": latest_score,
            "probability": probability,
            "direction": direction,
            "features": {
                "workflow": "qlib",
                "source": str(source),
                "latestPredictionTime": latest_time,
                "predictionMean": mean,
                "predictionStd": std,
                "predictionZScore": z_score,
            },
            "summary": f"{symbol} Qlib prediction is {direction}, probability {probability}%.",
            "updatedAt": _now(),
        }
    except Exception:
        return None


def _prediction_series(prediction: Any) -> pd.Series:
    if isinstance(prediction, pd.Series):
        return prediction.astype(float)
    if isinstance(prediction, pd.DataFrame):
        for column in ["score", "pred", "prediction"]:
            if column in prediction.columns:
                return pd.to_numeric(prediction[column], errors="coerce")
        return pd.to_numeric(prediction.iloc[:, 0], errors="coerce")
    return pd.Series(dtype=float)


def _qlib_provider_uri() -> str:
    configured = os.getenv("QLIB_PROVIDER_URI")
    if configured:
        return configured
    if (GENERATED_QLIB_PROVIDER_URI / "calendars" / "day.txt").exists():
        return str(GENERATED_QLIB_PROVIDER_URI)
    return str(QLIB_URI)


def _qlib_instrument_symbol(symbol: str) -> str:
    value = normalize_market_response_symbol(symbol)
    if len(value) == 8 and value[:2] in {"SH", "SZ"}:
        return value.lower()
    return value.lower()


def _init_qlib(qlib_module: Any) -> str:
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    QLIB_URI.mkdir(parents=True, exist_ok=True)
    mlflow_db = (QLIB_URI / "mlflow.db").resolve().as_posix()
    mlflow_uri = f"sqlite:///{mlflow_db}"
    qlib_module.init(
        provider_uri=_qlib_provider_uri(),
        exp_manager={
            "class": "MLflowExpManager",
            "module_path": "qlib.workflow.expm",
            "kwargs": {"uri": mlflow_uri, "default_exp_name": "l2llm_qlib"},
        },
    )
    return mlflow_uri


def _load_qlib_prediction(symbol: str, interval: str) -> pd.Series | None:
    pred_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_pred.pkl"
    csv_file = ARTIFACT_DIR / f"{symbol}_{interval}_qlib_prediction.csv"
    try:
        if pred_file.exists():
            return _normalize_prediction_index(_prediction_series(pd.read_pickle(pred_file)).dropna(), symbol)
        if csv_file.exists():
            prediction = pd.read_csv(csv_file, index_col=[0, 1])
            return _normalize_prediction_index(_prediction_series(prediction).dropna(), symbol)
    except Exception:
        return None
    return None


def _qlib_daily_datetimes(values: Any) -> pd.Series:
    # A-share daily bars are stored as China-market dates; normalize away UTC 16:00 offsets.
    series = pd.to_numeric(pd.Series(values), errors="coerce")
    return pd.to_datetime(series, unit="ms", utc=True).dt.tz_convert(CHINA_TZ).dt.tz_localize(None).dt.normalize()


def _normalize_prediction_index(prediction: pd.Series, symbol: str) -> pd.Series:
    series = _prediction_series(prediction).dropna()
    qlib_symbol = _qlib_instrument_symbol(symbol)
    if series.empty:
        index = pd.MultiIndex.from_arrays([[], []], names=["datetime", "instrument"])
        return pd.Series(dtype=float, index=index)
    if isinstance(series.index, pd.MultiIndex):
        if "datetime" in series.index.names:
            raw_datetime = series.index.get_level_values("datetime")
        else:
            raw_datetime = series.index.get_level_values(0)
        if "instrument" in series.index.names:
            raw_instrument = series.index.get_level_values("instrument")
        elif series.index.nlevels > 1:
            raw_instrument = series.index.get_level_values(1)
        else:
            raw_instrument = [qlib_symbol] * len(series)
    else:
        raw_datetime = series.index
        raw_instrument = [qlib_symbol] * len(series)
    datetimes = pd.to_datetime(raw_datetime, errors="coerce")
    if getattr(datetimes, "tz", None) is not None:
        datetimes = datetimes.tz_convert(CHINA_TZ).tz_localize(None)
    datetimes = pd.Series(datetimes).dt.normalize()
    instruments = [str(item).lower() if str(item).strip() else qlib_symbol for item in raw_instrument]
    normalized = pd.Series(
        pd.to_numeric(series.reset_index(drop=True), errors="coerce").to_numpy(dtype=float),
        index=pd.MultiIndex.from_arrays([datetimes, instruments], names=["datetime", "instrument"]),
        name=series.name or "score",
    ).dropna()
    normalized = normalized[~normalized.index.duplicated(keep="last")]
    return normalized.sort_index()


def _filter_prediction_to_provider(prediction: pd.Series, symbol: str) -> tuple[pd.Series, dict[str, Any]]:
    normalized = _normalize_prediction_index(prediction, symbol)
    qlib_symbol = _qlib_instrument_symbol(symbol)
    calendar = _qlib_provider_calendar()
    instruments = _qlib_provider_instruments()
    info = {
        "providerUri": _qlib_provider_uri(),
        "qlibInstrument": qlib_symbol,
        "providerHasInstrument": not instruments or qlib_symbol in instruments,
        "providerCalendarCount": len(calendar),
        "predictionRowsBeforeFilter": len(normalized),
    }
    if not normalized.empty and calendar:
        dates = normalized.index.get_level_values("datetime")
        normalized = normalized[dates.isin(calendar)]
    if instruments and qlib_symbol not in instruments:
        normalized = normalized.iloc[0:0]
    info["predictionRowsAfterFilter"] = len(normalized)
    return normalized, info


def _qlib_provider_calendar() -> set[pd.Timestamp]:
    calendar_file = Path(_qlib_provider_uri()) / "calendars" / "day.txt"
    if not calendar_file.exists():
        return set()
    dates = pd.to_datetime(
        [line.strip() for line in calendar_file.read_text(encoding="utf-8").splitlines() if line.strip()],
        errors="coerce",
    )
    return {pd.Timestamp(item).normalize() for item in dates if not pd.isna(item)}


def _qlib_provider_instruments() -> set[str]:
    instrument_file = Path(_qlib_provider_uri()) / "instruments" / "all.txt"
    if not instrument_file.exists():
        return set()
    instruments = set()
    for line in instrument_file.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if parts:
            instruments.add(parts[0].lower())
    return instruments


def _run_portana_record(*, symbol: str, interval: str, prediction: pd.Series, payload: dict[str, Any]) -> dict[str, Any]:
    try:
        normalized_prediction, provider_info = _filter_prediction_to_provider(_prediction_series(prediction).dropna(), symbol)
        if normalized_prediction.empty:
            raise RuntimeError(f"Qlib provider has no overlapping prediction rows: {provider_info}")

        import qlib
        from qlib.workflow import R
        from qlib.workflow.record_temp import PortAnaRecord

        _init_qlib(qlib)
        experiment_name = f"l2llm_qlib_backtest_{symbol}_{interval}"
        with R.start(experiment_name=experiment_name):
            recorder = R.get_recorder()
            pred_frame = normalized_prediction.to_frame("score")
            label_frame = pred_frame.rename(columns={"score": "LABEL0"}) if isinstance(pred_frame, pd.DataFrame) else pred_frame
            recorder.save_objects(**{"pred.pkl": pred_frame, "label.pkl": label_frame})
            recorder.log_params(symbol=symbol, interval=interval, workflow="PortAnaRecord", **provider_info)
            topk = int(payload.get("topk") or 1)
            start_time = pred_frame.index.get_level_values("datetime").min().strftime("%Y-%m-%d")
            end_time = pred_frame.index.get_level_values("datetime").max().strftime("%Y-%m-%d")
            config = {
                "strategy": {
                    "class": "TopkDropoutStrategy",
                    "module_path": "qlib.contrib.strategy",
                    "kwargs": {"signal": "<PRED>", "topk": topk, "n_drop": 0},
                },
                "executor": {
                    "class": "SimulatorExecutor",
                    "module_path": "qlib.backtest.executor",
                    "kwargs": {"time_per_step": "day", "generate_portfolio_metrics": True},
                },
                "backtest": {
                    "start_time": start_time,
                    "end_time": end_time,
                    "account": float(payload.get("account") or 1000000),
                    "benchmark": _qlib_instrument_symbol(str(payload.get("benchmark") or symbol)),
                    "exchange_kwargs": {
                        "limit_threshold": float(payload.get("limitThreshold") or 0.095),
                        "deal_price": "close",
                        "open_cost": float(payload.get("openCost") or 0.0005),
                        "close_cost": float(payload.get("closeCost") or 0.0015),
                        "min_cost": float(payload.get("minCost") or 5),
                    },
                },
            }
            artifacts = PortAnaRecord(recorder, config=config, risk_analysis_freq="day", indicator_analysis_freq="day").generate()
            if not artifacts:
                return {
                    "status": "skipped",
                    "recorderId": recorder.id,
                    "experimentName": experiment_name,
                    "artifactPath": "portfolio_analysis",
                    "error": "PortAnaRecord.generate returned no artifacts.",
                }
            return {
                "status": "generated",
                "recorderId": recorder.id,
                "experimentName": experiment_name,
                "artifactPath": "portfolio_analysis",
                "startTime": start_time,
                "endTime": end_time,
                **provider_info,
            }
    except Exception as exc:
        return {"status": "failed", "error": str(exc)}


def _align_prediction_to_features(prediction: pd.Series, features: pd.DataFrame, *, symbol: str) -> pd.Series:
    pred = _normalize_prediction_index(prediction, symbol)
    pred_dates = pred.index.get_level_values("datetime") if isinstance(pred.index, pd.MultiIndex) else pd.to_datetime(pred.index)
    feature_time = _qlib_daily_datetimes(features["time"])
    aligned = pd.Series(pred.to_numpy(dtype=float), index=pred_dates).reindex(feature_time, method="ffill")
    aligned = aligned.bfill().fillna(0.0)
    aligned.index = features.index
    return aligned.astype(float)


def portfolio_optimization(payload: dict[str, Any]) -> dict[str, Any]:
    interval = str(payload.get("interval") or "1d").lower()
    symbols = [normalize_market_response_symbol(item) for item in payload.get("symbols") or [] if str(item).strip()]
    if not symbols:
        symbols = _symbols_with_qlib_predictions(interval=interval) or _recent_symbols(limit=12, interval=interval)
    rows = []
    skipped = []
    min_probability = int(payload.get("minProbability") or 50)
    for symbol in symbols[:30]:
        df = _load_research_frame(symbol=symbol, interval=interval, limit=_positive_int(payload.get("limit"), 500), payload=payload)
        if len(df) < 40:
            skipped.append({"symbol": symbol, "reason": "not enough historical candles"})
            continue
        features = _feature_frame(df, horizon=5)
        volatility = float(features["close"].pct_change().rolling(20).std().iloc[-1] or 0.0)
        qlib_prediction = _qlib_prediction_score(symbol, interval)
        if qlib_prediction:
            score = float(qlib_prediction.get("features", {}).get("predictionZScore") or qlib_prediction.get("score") or 0.0)
            probability = int(qlib_prediction.get("probability") or 0)
            source = "qlib"
            latest_prediction_time = qlib_prediction.get("features", {}).get("latestPredictionTime")
        else:
            score = float(_composite_score(features).iloc[-1])
            probability = int(max(0, min(100, round(50 + score * 12))))
            source = "baseline"
            latest_prediction_time = None
        if probability < min_probability:
            skipped.append({"symbol": symbol, "reason": f"probability {probability}% below threshold {min_probability}%"})
            continue
        risk_adjusted = max(0.0, score) / max(volatility, 0.005)
        rows.append(
            {
                "symbol": symbol,
                "weight": 0.0,
                "score": score,
                "probability": probability,
                "volatility": volatility,
                "riskAdjusted": risk_adjusted,
                "source": source,
                "latestPredictionTime": latest_prediction_time,
            }
        )

    if not rows:
        return {
            "kind": "portfolio_optimization",
            "interval": interval,
            "qlib": qlib_status(),
            "weights": [],
            "constraints": _portfolio_constraints(payload),
            "skipped": skipped,
            "summary": "No symbols passed the Qlib prediction and risk constraints.",
            "updatedAt": _now(),
        }
    weights = _constrained_long_only_weights(
        np.array([row["riskAdjusted"] for row in rows], dtype=float),
        max_weight=float(payload.get("maxWeight") or 0.25),
        min_weight=float(payload.get("minWeight") or 0.0),
    )
    result = []
    for row, weight in zip(rows, weights):
        if float(weight) > 0:
            result.append({**row, "weight": float(weight)})
    cash_weight = max(0.0, 1.0 - float(sum(item["weight"] for item in result)))
    if cash_weight > 1e-9:
        result.append(
            {
                "symbol": "CASH",
                "weight": cash_weight,
                "score": 0.0,
                "probability": 50,
                "volatility": 0.0,
                "riskAdjusted": 0.0,
                "source": "constraint-residual",
                "latestPredictionTime": None,
            }
        )
    result.sort(key=lambda item: item["weight"], reverse=True)
    qlib_count = sum(1 for item in result if item["source"] == "qlib")
    return {
        "kind": "portfolio_optimization",
        "interval": interval,
        "barCountMinimum": 40,
        "qlib": qlib_status(),
        "constraints": _portfolio_constraints(payload),
        "weights": result,
        "skipped": skipped,
        "summary": f"Generated {len(result)} constrained weights using {qlib_count} Qlib prediction scores.",
        "updatedAt": _now(),
    }


class DuckDbQlibDataset:
    """Minimal Qlib-compatible Dataset backed by DuckDB candle features."""

    def __init__(self, *, symbol: str, frame: pd.DataFrame, feature_columns: list[str]):
        self.symbol = symbol
        self.feature_columns = feature_columns
        self.data = self._to_qlib_frame(symbol, frame, feature_columns)
        self.segments = self._build_segments(len(self.data))

    def prepare(self, segments, col_set="feature", data_key=None, **kwargs):
        if isinstance(segments, (list, tuple)):
            return [self.prepare(segment, col_set=col_set, data_key=data_key, **kwargs) for segment in segments]
        segment_frame = self._segment_frame(str(segments))
        if isinstance(col_set, (list, tuple, set)):
            columns = list(col_set)
            return segment_frame.loc[:, segment_frame.columns.get_level_values(0).isin(columns)]
        return segment_frame[col_set]

    def label(self, segment: str = "test") -> pd.Series:
        label_frame = self.prepare(segment, col_set="label")
        if isinstance(label_frame, pd.DataFrame):
            return label_frame.iloc[:, 0]
        return label_frame

    def split_info(self) -> dict[str, int]:
        return {
            "trainRows": len(self._segment_frame("train")),
            "validRows": len(self._segment_frame("valid")),
            "testRows": len(self._segment_frame("test")),
        }

    def _segment_frame(self, segment: str) -> pd.DataFrame:
        start, end = self.segments.get(segment, self.segments["test"])
        return self.data.iloc[start:end].copy()

    @staticmethod
    def _to_qlib_frame(symbol: str, frame: pd.DataFrame, feature_columns: list[str]) -> pd.DataFrame:
        data = frame.copy()
        datetimes = _qlib_daily_datetimes(data["time"])
        index = pd.MultiIndex.from_arrays([datetimes, [symbol] * len(data)], names=["datetime", "instrument"])
        columns = pd.MultiIndex.from_tuples(
            [("feature", col) for col in feature_columns] + [("label", "LABEL0")]
        )
        values = pd.concat(
            [
                data[feature_columns].astype(float).reset_index(drop=True),
                data[["forward_return"]].rename(columns={"forward_return": "LABEL0"}).astype(float).reset_index(drop=True),
            ],
            axis=1,
        )
        result = pd.DataFrame(values.to_numpy(dtype=float), index=index, columns=columns)
        return result.sort_index()

    @staticmethod
    def _build_segments(length: int) -> dict[str, tuple[int, int]]:
        train_end = max(1, int(length * 0.6))
        valid_end = max(train_end + 1, int(length * 0.8))
        valid_end = min(valid_end, length - 1)
        return {
            "train": (0, train_end),
            "valid": (train_end, valid_end),
            "test": (valid_end, length),
        }


def _load_research_frame(*, symbol: str, interval: str, limit: int, payload: dict[str, Any] | None = None) -> pd.DataFrame:
    qlib_frame = _load_qlib_provider_frame(symbol=symbol, interval=interval, limit=limit)
    if not qlib_frame.empty:
        qlib_frame.attrs["source"] = "qlib-provider"
        qlib_frame.attrs["providerUri"] = _qlib_provider_uri()
        qlib_frame.attrs["qlibInstrument"] = _qlib_instrument_symbol(symbol)
        return qlib_frame
    if not _duckdb_fallback_allowed(payload or {}):
        empty = pd.DataFrame()
        empty.attrs["source"] = "qlib-provider-missing"
        empty.attrs["providerUri"] = _qlib_provider_uri()
        empty.attrs["qlibInstrument"] = _qlib_instrument_symbol(symbol)
        empty.attrs["fallbackAllowed"] = False
        return empty
    frame = _load_symbol_frame(symbol=symbol, interval=interval, limit=limit)
    if not frame.empty:
        frame.attrs["source"] = "duckdb-fallback"
        frame.attrs["fallbackAllowed"] = True
    return frame


def _duckdb_fallback_allowed(payload: dict[str, Any]) -> bool:
    value = payload.get("allowDuckDbFallback")
    if value is None:
        value = os.getenv("RESEARCH_ALLOW_DUCKDB_FALLBACK", "0")
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def _load_qlib_provider_frame(*, symbol: str, interval: str, limit: int) -> pd.DataFrame:
    if interval != "1d" or not qlib_status().get("available"):
        return pd.DataFrame()
    qlib_symbol = _qlib_instrument_symbol(symbol)
    instruments = _qlib_provider_instruments()
    if instruments and qlib_symbol not in instruments:
        return pd.DataFrame()
    try:
        import qlib
        from qlib.data import D

        _init_qlib(qlib)
        calendar = pd.to_datetime(D.calendar(freq="day")).tz_localize(None)
        if calendar.empty:
            return pd.DataFrame()
        start = calendar[max(0, len(calendar) - limit)]
        end = calendar[-1]
        fields = ["$open", "$high", "$low", "$close", "$volume", "$amount", "$factor"]
        raw = D.features([qlib_symbol], fields, start_time=start.strftime("%Y-%m-%d"), end_time=end.strftime("%Y-%m-%d"), freq="day")
    except Exception:
        return pd.DataFrame()
    if raw.empty:
        return pd.DataFrame()
    frame = raw.reset_index()
    if "instrument" in frame:
        frame = frame[frame["instrument"].astype(str).str.lower() == qlib_symbol]
    rename = {
        "$open": "open",
        "$high": "high",
        "$low": "low",
        "$close": "close",
        "$volume": "volume",
        "$amount": "amount",
        "$factor": "factor",
    }
    frame = frame.rename(columns=rename)
    if "amount" not in frame:
        frame["amount"] = np.nan
    dates = pd.to_datetime(frame["datetime"], errors="coerce")
    frame["time"] = dates.dt.tz_localize(CHINA_TZ).map(lambda item: int(item.timestamp() * 1000) if pd.notna(item) else np.nan)
    for col in ["time", "open", "high", "low", "close", "volume", "amount"]:
        if col in frame:
            frame[col] = pd.to_numeric(frame[col], errors="coerce")
    frame = frame.dropna(subset=["time", "close"]).sort_values("time").drop_duplicates("time")
    return frame[["time", "open", "high", "low", "close", "volume", "amount"]].tail(limit).reset_index(drop=True)


def _load_symbol_frame(*, symbol: str, interval: str, limit: int) -> pd.DataFrame:
    rows = list_market_candles(symbol=symbol, interval=interval, limit=limit)
    if not rows and interval in {"1wk", "1w", "1week"}:
        rows = list_market_candles(symbol=symbol, interval="1d", limit=limit)
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    for col in ["time", "open", "high", "low", "close", "volume", "amount"]:
        if col in df:
            df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(subset=["time", "close"]).sort_values("time").drop_duplicates("time")
    return df.reset_index(drop=True)


def _recent_symbols(limit: int, interval: str) -> list[str]:
    connection = duckdb_connect(read_only=True)
    if connection is None:
        return []
    try:
        rows = connection.execute(
            """
            SELECT symbol, max(time) AS latest_time, count(*) AS bar_count
            FROM market_candles
            WHERE interval = ?
            GROUP BY symbol
            HAVING count(*) >= 40
            ORDER BY latest_time DESC
            LIMIT ?
            """,
            [interval, limit],
        ).fetchall()
        return [str(row[0]) for row in rows]
    except Exception:
        return []
    finally:
        connection.close()


def _symbols_with_qlib_predictions(interval: str) -> list[str]:
    pattern = f"*_{interval}_qlib_pred.pkl"
    symbols = []
    for path in ARTIFACT_DIR.glob(pattern):
        suffix = f"_{interval}_qlib_pred.pkl"
        if path.name.endswith(suffix):
            symbols.append(path.name[: -len(suffix)])
    return sorted(set(symbols))


def _portfolio_constraints(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "longOnly": True,
        "maxWeight": float(payload.get("maxWeight") or 0.25),
        "minWeight": float(payload.get("minWeight") or 0.0),
        "minProbability": int(payload.get("minProbability") or 50),
        "scoreSource": "qlib-prediction-preferred",
        "riskModel": "20-period realized volatility",
    }


def _constrained_long_only_weights(scores: np.ndarray, *, max_weight: float, min_weight: float) -> np.ndarray:
    values = np.maximum(scores.astype(float), 0.0)
    if values.size == 0:
        return values
    if float(values.sum()) <= 0:
        values = np.ones_like(values)
    max_weight = max(0.0, min(float(max_weight), 1.0))
    weights = values / values.sum()
    capped = np.minimum(weights, max_weight)
    if min_weight > 0:
        capped[capped < min_weight] = 0.0
        capped = np.minimum(capped, max_weight)
    return capped


def _feature_frame(df: pd.DataFrame, horizon: int) -> pd.DataFrame:
    frame = df.copy()
    frame["return_1"] = frame["close"].pct_change()
    frame["momentum_5"] = frame["close"].pct_change(5)
    frame["momentum_20"] = frame["close"].pct_change(20)
    frame["ma20"] = frame["close"].rolling(20).mean()
    frame["ma60"] = frame["close"].rolling(60).mean()
    frame["ma_gap"] = frame["close"] / frame["ma20"] - 1
    frame["volatility_20"] = frame["return_1"].rolling(20).std()
    frame["volume_ma20"] = frame["volume"].rolling(20).mean()
    frame["volume_ratio"] = frame["volume"] / frame["volume_ma20"]
    frame["rsi14"] = _rsi(frame["close"], 14)
    frame["forward_return"] = frame["close"].shift(-horizon) / frame["close"] - 1
    return frame.replace([np.inf, -np.inf], np.nan)


def _composite_score(features: pd.DataFrame) -> pd.Series:
    momentum = _z(features["momentum_5"]) * 0.35 + _z(features["momentum_20"]) * 0.25
    trend = _z(features["ma_gap"]) * 0.20
    volume = _z(features["volume_ratio"]) * 0.10
    risk = _z(features["volatility_20"]) * -0.10
    return (momentum + trend + volume + risk).fillna(0.0)


def _rsi(series: pd.Series, window: int) -> pd.Series:
    delta = series.diff()
    gain = delta.clip(lower=0).rolling(window).mean()
    loss = (-delta.clip(upper=0)).rolling(window).mean()
    rs = gain / loss.replace(0, np.nan)
    return 100 - 100 / (1 + rs)


def _z(series: pd.Series) -> pd.Series:
    rolling_mean = series.rolling(60, min_periods=20).mean()
    rolling_std = series.rolling(60, min_periods=20).std()
    return ((series - rolling_mean) / rolling_std.replace(0, np.nan)).clip(-3, 3)


def _corr(left: pd.Series, right: pd.Series) -> float | None:
    values = pd.concat([left, right], axis=1).dropna()
    if len(values) < 20:
        return None
    value = values.iloc[:, 0].corr(values.iloc[:, 1])
    return _safe_float(value)


def _weighted_prediction(frame: pd.DataFrame, weights: dict[str, float]) -> pd.Series:
    score = pd.Series(0.0, index=frame.index)
    for col, weight in weights.items():
        score = score + _z(frame[col]).fillna(0.0) * weight
    return score


def _direction_accuracy(pred: pd.Series, actual: pd.Series) -> float | None:
    values = pd.concat([pred, actual], axis=1).dropna()
    if values.empty:
        return None
    return float((np.sign(values.iloc[:, 0]) == np.sign(values.iloc[:, 1])).mean())


def _curve_points(features: pd.DataFrame, curve: pd.Series, benchmark: pd.Series) -> list[dict[str, float]]:
    points = []
    step = max(1, len(features) // 80)
    for index in range(0, len(features), step):
        points.append(
            {
                "time": int(features.iloc[index]["time"]),
                "strategy": float(curve.iloc[index]),
                "benchmark": float(benchmark.iloc[index]),
            }
        )
    if points and points[-1]["time"] != int(features.iloc[-1]["time"]):
        points.append({"time": int(features.iloc[-1]["time"]), "strategy": float(curve.iloc[-1]), "benchmark": float(benchmark.iloc[-1])})
    return points


def _max_drawdown(curve: pd.Series) -> float:
    drawdown = curve / curve.cummax() - 1
    return float(drawdown.min())


def _annualized_return(curve: pd.Series, interval: str) -> float:
    periods = 252 if interval in {"1d", "1wk", "1w", "1week"} else 252 * 240
    if len(curve) < 2:
        return 0.0
    return float(curve.iloc[-1] ** (periods / len(curve)) - 1)


def _sharpe(returns: pd.Series, interval: str) -> float | None:
    std = float(returns.std() or 0.0)
    if std <= 0:
        return None
    periods = 252 if interval in {"1d", "1wk", "1w", "1week"} else 252 * 240
    return float(returns.mean() / std * np.sqrt(periods))


def _win_rate(returns: pd.Series) -> float | None:
    values = returns[returns != 0]
    if values.empty:
        return None
    return float((values > 0).mean())


def _factor_summary(rows: list[dict[str, Any]]) -> str:
    ranked = sorted(rows, key=lambda item: abs(item.get("ic") or 0.0), reverse=True)
    if not ranked or ranked[0].get("ic") is None:
        return "Not enough forward returns to estimate factor IC."
    best = ranked[0]
    return f"Strongest baseline factor is {best['factor']} with IC {best['ic']:.3f}."


def _quality(ic: float | None) -> str:
    if ic is None:
        return "insufficient"
    value = abs(ic)
    if value >= 0.08:
        return "strong"
    if value >= 0.03:
        return "watch"
    return "weak"


def _insufficient(kind: str, symbol: str, interval: str, count: int, minimum: int, df: pd.DataFrame | None = None) -> dict[str, Any]:
    attrs = getattr(df, "attrs", {}) if df is not None else {}
    source = attrs.get("source", "unknown")
    fallback_note = ""
    if source == "qlib-provider-missing":
        fallback_note = " Qlib provider does not contain this symbol/interval and DuckDB fallback is disabled."
    return {
        "kind": kind,
        "symbol": symbol,
        "interval": interval,
        "barCount": count,
        "qlib": qlib_status(),
        "available": False,
        "metrics": {
            "dataSource": source,
            "providerUri": attrs.get("providerUri") or _qlib_provider_uri(),
            "qlibInstrument": attrs.get("qlibInstrument") or _qlib_instrument_symbol(symbol),
            "fallbackAllowed": attrs.get("fallbackAllowed"),
        },
        "summary": f"Need at least {minimum} candles, found {count}. Fetch more historical data first.{fallback_note}",
        "updatedAt": _now(),
    }


def _safe_float(value: Any) -> float | None:
    numeric = float(value) if value is not None else np.nan
    if not np.isfinite(numeric):
        return None
    return numeric


def _last_number(series: pd.Series) -> float | None:
    valid = series.dropna()
    if valid.empty:
        return None
    return _safe_float(valid.iloc[-1])


def _positive_int(value: Any, default: int) -> int:
    try:
        numeric = int(value)
        return numeric if numeric > 0 else default
    except Exception:
        return default


def _symbol(payload: dict[str, Any]) -> str:
    return normalize_market_response_symbol(str(payload.get("symbol") or "600519"))


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()
