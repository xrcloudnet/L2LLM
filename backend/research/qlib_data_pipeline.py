from __future__ import annotations

import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
PIPELINE_DIR = ROOT / "data" / "research" / "qlib_data_pipeline"
PARQUET_DIR = PIPELINE_DIR / "parquet"
DUCKDB_FILE = PIPELINE_DIR / "qlib_pipeline.duckdb"
DEFAULT_QLIB_PROVIDER_URI = PIPELINE_DIR / "qlib_provider"
IFIND_BASE_URL = "https://quantapi.51ifind.com/api/v1"
IFIND_HISTORY_ENDPOINT = f"{IFIND_BASE_URL}/cmd_history_quotation"
IFIND_ACCESS_TOKEN_ENDPOINT = f"{IFIND_BASE_URL}/get_access_token"
CANONICAL_COLUMNS = [
    "symbol",
    "qlib_symbol",
    "ifind_code",
    "interval",
    "datetime",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "amount",
    "factor",
    "provider",
    "created_at",
]
QLIB_FIELDS = ["open", "high", "low", "close", "volume", "amount", "factor"]
_BUILD_LOCK = threading.Lock()
_BUILD_STARTED_AT: str | None = None


def qlib_data_pipeline_status() -> dict[str, Any]:
    """Return local pipeline readiness and generated provider metadata."""
    provider_uri = DEFAULT_QLIB_PROVIDER_URI
    calendar_file = provider_uri / "calendars" / "day.txt"
    instrument_file = provider_uri / "instruments" / "all.txt"
    return {
        "kind": "qlib_data_pipeline_status",
        "ifindEnabled": os.getenv("USE_IFIND", "0") == "1",
        "hasAccessToken": bool(os.getenv("IFIND_ACCESS_TOKEN")),
        "hasRefreshToken": bool(os.getenv("IFIND_REFRESH_TOKEN")),
        "parquetDir": str(PARQUET_DIR),
        "duckdbFile": str(DUCKDB_FILE),
        "qlibProviderUri": str(provider_uri),
        "qlibProviderReady": calendar_file.exists() and instrument_file.exists(),
        "buildInProgress": _BUILD_LOCK.locked(),
        "buildStartedAt": _BUILD_STARTED_AT,
        "calendarCount": _line_count(calendar_file),
        "instrumentCount": _line_count(instrument_file),
        "duckdbRows": _duckdb_row_count(),
        "updatedAt": _now(),
    }


def build_qlib_data_from_ifind(payload: dict[str, Any]) -> dict[str, Any]:
    """
    Build an offline Qlib provider from iFinD historical bars.

    Flow: iFinD HTTP -> Arrow Table -> Parquet -> DuckDB canonical table -> Qlib bin provider.
    """
    global _BUILD_STARTED_AT
    if not _BUILD_LOCK.acquire(blocking=False):
        raise RuntimeError("QLIB_DATA_PIPELINE_BUSY: another iFinD -> Qlib provider build is already running.")
    _BUILD_STARTED_AT = _now()
    try:
        return _build_qlib_data_from_ifind_locked(payload)
    finally:
        _BUILD_STARTED_AT = None
        _BUILD_LOCK.release()


def _build_qlib_data_from_ifind_locked(payload: dict[str, Any]) -> dict[str, Any]:
    symbols = _payload_symbols(payload)
    interval = _canonical_interval(str(payload.get("interval") or "1d"))
    start_date = str(payload.get("startDate") or payload.get("startdate") or "2018-01-01")
    end_date = str(payload.get("endDate") or payload.get("enddate") or datetime.now().strftime("%Y-%m-%d"))
    provider_uri = Path(str(payload.get("providerUri") or DEFAULT_QLIB_PROVIDER_URI))
    if not provider_uri.is_absolute():
        provider_uri = ROOT / provider_uri

    frame = _fetch_ifind_history(symbols=symbols, start_date=start_date, end_date=end_date, interval=interval)
    if frame.empty:
        raise RuntimeError(f"iFinD returned no historical bars for {','.join(symbols)} from {start_date} to {end_date}.")

    parquet_files = _write_parquet(frame, interval=interval)
    duckdb_rows = _load_parquet_to_duckdb(parquet_files)
    export = _export_duckdb_to_qlib(provider_uri=provider_uri, interval=interval, symbols=sorted(frame["symbol"].unique()))
    return {
        "kind": "qlib_data_pipeline_build",
        "source": "iFinD HTTP API",
        "symbols": sorted(frame["symbol"].unique()),
        "interval": interval,
        "startDate": start_date,
        "endDate": end_date,
        "fetchedRows": int(len(frame)),
        "parquetFiles": [str(path) for path in parquet_files],
        "duckdbFile": str(DUCKDB_FILE),
        "duckdbRows": duckdb_rows,
        "qlibProviderUri": str(provider_uri),
        "qlibExport": export,
        "summary": f"Built Qlib bin provider from {len(frame)} iFinD bars for {len(frame['symbol'].unique())} symbol(s).",
        "updatedAt": _now(),
    }


def _fetch_ifind_history(*, symbols: list[str], start_date: str, end_date: str, interval: str) -> pd.DataFrame:
    access_token = _ifind_access_token()
    if not access_token:
        raise RuntimeError("IFIND_ACCESS_TOKEN is required. Set USE_IFIND=1 and IFIND_ACCESS_TOKEN in the runtime environment.")
    codes = [_to_ifind_code(symbol) for symbol in symbols]
    payload = {
        "codes": ",".join(codes),
        "indicators": "preClose,open,high,low,close,change,changeRatio,volume,amount,turnoverRatio",
        "startdate": start_date,
        "enddate": end_date,
        "functionpara": {
            "Interval": _ifind_interval(interval),
            "CPS": "1",
            "Currency": "RMB",
            "Fill": "Blank",
        },
    }
    data = _ifind_post(IFIND_HISTORY_ENDPOINT, payload, access_token=access_token)
    rows = _parse_ifind_history_tables(data)
    frame = _normalize_history_frame(rows, interval=interval)
    if frame.empty:
        return frame
    return frame.sort_values(["qlib_symbol", "datetime"]).drop_duplicates(["qlib_symbol", "datetime"]).reset_index(drop=True)


def _ifind_access_token() -> str:
    token = os.getenv("IFIND_ACCESS_TOKEN", "").strip()
    if token:
        return token
    refresh_token = os.getenv("IFIND_REFRESH_TOKEN", "").strip()
    if not refresh_token:
        return ""
    response = httpx.post(
        IFIND_ACCESS_TOKEN_ENDPOINT,
        headers={"Content-Type": "application/json", "refresh_token": refresh_token},
        timeout=30,
    )
    response.raise_for_status()
    data = response.json()
    if int(data.get("errorcode", -1)) != 0:
        raise RuntimeError(f"iFinD access token request failed: {data.get('errorcode')} {data.get('errmsg')}")
    return str(data.get("data", {}).get("access_token") or data.get("access_token") or "")


def _ifind_post(url: str, payload: dict[str, Any], *, access_token: str, retry: bool = True) -> dict[str, Any]:
    response = httpx.post(
        url,
        json=payload,
        headers={"Content-Type": "application/json", "access_token": access_token},
        timeout=90,
    )
    response.raise_for_status()
    data = response.json()
    if _ifind_token_error(data) and retry and os.getenv("IFIND_REFRESH_TOKEN"):
        return _ifind_post(url, payload, access_token=_ifind_access_token(), retry=False)
    if int(data.get("errorcode", -1)) != 0:
        raise RuntimeError(f"iFinD history request failed: {data.get('errorcode')} {data.get('errmsg')}")
    return data


def _parse_ifind_history_tables(data: dict[str, Any]) -> list[dict[str, Any]]:
    parsed: list[dict[str, Any]] = []
    tables = data.get("tables") or data.get("data") or []
    if isinstance(tables, dict):
        tables = [tables]
    for table_item in tables:
        if not isinstance(table_item, dict):
            continue
        code = str(table_item.get("thscode") or table_item.get("code") or table_item.get("symbol") or "").strip()
        table_time = (
            table_item.get("time")
            or table_item.get("tradeDate")
            or table_item.get("date")
            or table_item.get("datetime")
        )
        raw_table = table_item.get("table") or table_item.get("data") or table_item.get("rows") or []
        for row in _expand_ifind_table(raw_table, table_time=table_time):
            parsed.append({**row, "ifind_code": code or str(row.get("thscode") or row.get("code") or "")})
    return parsed


def _expand_ifind_table(raw_table: Any, *, table_time: Any) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if isinstance(raw_table, list):
        for index, row in enumerate(raw_table):
            if isinstance(row, dict):
                time_value = table_time[index] if isinstance(table_time, list) and index < len(table_time) else table_time
                rows.append(_with_table_time(row, time_value))
        return rows
    if isinstance(raw_table, dict):
        values = dict(raw_table)
        if table_time is not None and not any(str(key).lower() in {"time", "tradedate", "date", "datetime"} for key in values):
            values["time"] = table_time
        lengths = [len(value) for value in values.values() if isinstance(value, list)]
        if lengths:
            for index in range(max(lengths)):
                row: dict[str, Any] = {}
                for column, value in values.items():
                    row[column] = value[index] if isinstance(value, list) and index < len(value) else value
                rows.append(row)
        else:
            rows.append(values)
    return rows


def _with_table_time(row: dict[str, Any], time_value: Any) -> dict[str, Any]:
    if time_value is None:
        return row
    if any(str(key).lower() in {"time", "tradedate", "date", "datetime"} for key in row):
        return row
    return {"time": time_value, **row}


def _normalize_history_frame(rows: list[dict[str, Any]], *, interval: str) -> pd.DataFrame:
    frame = pd.DataFrame(rows)
    if frame.empty:
        return frame
    frame.columns = [str(column).strip() for column in frame.columns]
    date_column = _first_existing_column(frame, ["time", "tradeDate", "date", "datetime", "ths_time"])
    if date_column is None:
        raise RuntimeError(f"iFinD history response has no date column. Columns: {list(frame.columns)}")
    code_column = _first_existing_column(frame, ["ifind_code", "thscode", "code", "symbol"])
    if code_column is None:
        raise RuntimeError(f"iFinD history response has no symbol column. Columns: {list(frame.columns)}")

    result = pd.DataFrame()
    result["ifind_code"] = frame[code_column].astype(str).str.strip()
    result["symbol"] = result["ifind_code"].map(_ifind_code_to_symbol)
    result["qlib_symbol"] = result["symbol"].map(_to_qlib_symbol)
    result["interval"] = interval
    result["datetime"] = pd.to_datetime(frame[date_column], errors="coerce").dt.strftime("%Y-%m-%d")
    for column in ["open", "high", "low", "close", "volume", "amount"]:
        source = _first_existing_column(frame, [column, column.upper(), column.capitalize()])
        result[column] = pd.to_numeric(frame[source], errors="coerce") if source else np.nan
    result["factor"] = 1.0
    result["provider"] = "iFinD HTTP API"
    result["created_at"] = _now()
    result = result.dropna(subset=["datetime", "close"])
    return result[CANONICAL_COLUMNS]


def _write_parquet(frame: pd.DataFrame, *, interval: str) -> list[Path]:
    import pyarrow as pa
    import pyarrow.parquet as pq

    files: list[Path] = []
    for symbol, symbol_frame in frame.groupby("qlib_symbol"):
        directory = PARQUET_DIR / f"interval={interval}" / f"symbol={symbol}"
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "history.parquet"
        table = pa.Table.from_pandas(symbol_frame[CANONICAL_COLUMNS], preserve_index=False)
        pq.write_table(table, path, compression="zstd")
        files.append(path)
    return files


def _load_parquet_to_duckdb(parquet_files: list[Path]) -> int:
    import duckdb

    PIPELINE_DIR.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect(str(DUCKDB_FILE))
    try:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS qlib_history_bars (
              symbol VARCHAR,
              qlib_symbol VARCHAR,
              ifind_code VARCHAR,
              interval VARCHAR,
              datetime DATE,
              open DOUBLE,
              high DOUBLE,
              low DOUBLE,
              close DOUBLE,
              volume DOUBLE,
              amount DOUBLE,
              factor DOUBLE,
              provider VARCHAR,
              created_at TIMESTAMP,
              PRIMARY KEY (qlib_symbol, interval, datetime)
            )
            """
        )
        parquet_sql = "[" + ",".join(_duckdb_string_literal(path.as_posix()) for path in parquet_files) + "]"
        connection.execute(f"CREATE OR REPLACE TEMP TABLE incoming_qlib_bars AS SELECT * FROM read_parquet({parquet_sql})")
        connection.execute(
            """
            DELETE FROM qlib_history_bars
            WHERE (qlib_symbol, interval, datetime) IN (
              SELECT qlib_symbol, interval, CAST(datetime AS DATE) FROM incoming_qlib_bars
            )
            """
        )
        connection.execute(
            """
            INSERT INTO qlib_history_bars
            SELECT
              symbol,
              qlib_symbol,
              ifind_code,
              interval,
              CAST(datetime AS DATE),
              open,
              high,
              low,
              close,
              volume,
              amount,
              factor,
              provider,
              CAST(created_at AS TIMESTAMP)
            FROM incoming_qlib_bars
            """
        )
        return int(connection.execute("SELECT count(*) FROM qlib_history_bars").fetchone()[0])
    finally:
        connection.close()


def _export_duckdb_to_qlib(*, provider_uri: Path, interval: str, symbols: list[str]) -> dict[str, Any]:
    import duckdb

    freq = _qlib_freq(interval)
    if freq != "day":
        raise RuntimeError("Qlib bin export currently supports daily bars only.")
    provider_uri.mkdir(parents=True, exist_ok=True)
    (provider_uri / "calendars").mkdir(parents=True, exist_ok=True)
    (provider_uri / "instruments").mkdir(parents=True, exist_ok=True)
    (provider_uri / "features").mkdir(parents=True, exist_ok=True)

    connection = duckdb.connect(str(DUCKDB_FILE), read_only=True)
    try:
        symbol_filter = [_to_qlib_symbol(symbol) for symbol in symbols]
        frame = connection.execute(
            """
            SELECT qlib_symbol, datetime, open, high, low, close, volume, amount, factor
            FROM qlib_history_bars
            WHERE interval = ? AND qlib_symbol IN (SELECT * FROM UNNEST(?))
            ORDER BY datetime, qlib_symbol
            """,
            [interval, symbol_filter],
        ).fetchdf()
    finally:
        connection.close()
    if frame.empty:
        raise RuntimeError("DuckDB has no rows to export into Qlib bin format.")

    frame["datetime"] = pd.to_datetime(frame["datetime"]).dt.strftime("%Y-%m-%d")
    calendar = sorted(frame["datetime"].dropna().unique().tolist())
    calendar_index = {date: index for index, date in enumerate(calendar)}
    (provider_uri / "calendars" / f"{freq}.txt").write_text("\n".join(calendar) + "\n", encoding="utf-8")

    instruments: list[str] = []
    exported_fields = 0
    for qlib_symbol, symbol_frame in frame.groupby("qlib_symbol"):
        data = symbol_frame.sort_values("datetime").drop_duplicates("datetime").set_index("datetime")
        start_date = str(data.index.min())
        end_date = str(data.index.max())
        instruments.append(f"{qlib_symbol}\t{start_date}\t{end_date}")
        feature_dir = provider_uri / "features" / qlib_symbol.lower()
        feature_dir.mkdir(parents=True, exist_ok=True)
        start_index = calendar_index[start_date]
        full_dates = calendar[start_index : calendar_index[end_date] + 1]
        aligned = data.reindex(full_dates)
        for field in QLIB_FIELDS:
            values = pd.to_numeric(aligned[field], errors="coerce").to_numpy(dtype=np.float32)
            _write_qlib_bin(feature_dir / f"{field}.{freq}.bin", start_index=start_index, values=values)
            exported_fields += 1

    (provider_uri / "instruments" / "all.txt").write_text("\n".join(sorted(instruments)) + "\n", encoding="utf-8")
    return {
        "providerUri": str(provider_uri),
        "frequency": freq,
        "calendarCount": len(calendar),
        "instrumentCount": len(instruments),
        "fieldCount": exported_fields,
        "fields": QLIB_FIELDS,
        "calendarStart": calendar[0],
        "calendarEnd": calendar[-1],
    }


def _write_qlib_bin(path: Path, *, start_index: int, values: np.ndarray) -> None:
    # Qlib FileFeatureStorage stores the calendar start index as the first float32.
    payload = np.hstack([[float(start_index)], values.astype(np.float32)])
    payload.astype("<f").tofile(path)


def _payload_symbols(payload: dict[str, Any]) -> list[str]:
    raw = payload.get("symbols") or payload.get("symbol") or "600519"
    if isinstance(raw, str):
        values = [item.strip() for item in raw.replace("，", ",").split(",")]
    else:
        values = [str(item).strip() for item in raw]
    symbols = [_normalize_symbol(item) for item in values if item]
    if not symbols:
        raise RuntimeError("At least one A-share symbol is required.")
    return sorted(set(symbols))


def _normalize_symbol(symbol: str) -> str:
    value = str(symbol).strip().upper().replace(".", "")
    if len(value) == 8 and value[:2] in {"SH", "SZ"}:
        return value
    digits = "".join(ch for ch in value if ch.isdigit())
    if len(digits) != 6:
        raise RuntimeError(f"Unsupported A-share symbol: {symbol}")
    prefix = "SH" if digits.startswith(("5", "6", "9")) else "SZ"
    return f"{prefix}{digits}"


def _to_ifind_code(symbol: str) -> str:
    normalized = _normalize_symbol(symbol)
    return f"{normalized[2:]}.{normalized[:2]}"


def _ifind_code_to_symbol(code: str) -> str:
    value = str(code).strip().upper()
    if "." in value:
        digits, exchange = value.split(".", 1)
        return f"{exchange[:2]}{digits}"
    return _normalize_symbol(value)


def _to_qlib_symbol(symbol: str) -> str:
    return _normalize_symbol(symbol).lower()


def _canonical_interval(interval: str) -> str:
    value = interval.lower()
    if value in {"1d", "d", "day"}:
        return "1d"
    if value in {"1wk", "1w", "week", "w"}:
        return "1wk"
    if value in {"1mo", "1m", "month", "m"}:
        return "1mo"
    raise RuntimeError(f"Unsupported research interval for Qlib pipeline: {interval}")


def _ifind_interval(interval: str) -> str:
    return {"1d": "D", "1wk": "W", "1mo": "M"}[_canonical_interval(interval)]


def _qlib_freq(interval: str) -> str:
    return {"1d": "day", "1wk": "week", "1mo": "month"}[_canonical_interval(interval)]


def _ifind_token_error(data: dict[str, Any]) -> bool:
    try:
        return int(data.get("errorcode", 0)) in {-1010, -1302, -1303}
    except Exception:
        return False


def _first_existing_column(frame: pd.DataFrame, candidates: list[str]) -> str | None:
    lower_map = {str(column).lower(): str(column) for column in frame.columns}
    for candidate in candidates:
        match = lower_map.get(candidate.lower())
        if match:
            return match
    return None


def _duckdb_string_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _duckdb_row_count() -> int:
    if not DUCKDB_FILE.exists():
        return 0
    try:
        import duckdb

        connection = duckdb.connect(str(DUCKDB_FILE), read_only=True)
        try:
            return int(connection.execute("SELECT count(*) FROM qlib_history_bars").fetchone()[0])
        finally:
            connection.close()
    except Exception:
        return 0


def _line_count(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip())


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()
