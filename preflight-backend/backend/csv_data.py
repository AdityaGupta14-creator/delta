"""Fast byte-seek sampler and replay stream for large Delta Exchange futures trade CSV files."""
import csv
import glob
import os
import threading

_lock = threading.Lock()
_tapes: dict[str, list[dict]] = {}
_cursors: dict[str, int] = {}
_loaded_dir: str | None = None


def _resolve_csv_dir() -> str | None:
    raw = os.getenv("DELTA_CSV_DIR", "").strip()
    if not raw:
        return None
    if os.path.isabs(raw):
        return raw if os.path.isdir(raw) else None
    backend_dir = os.path.dirname(os.path.abspath(__file__))
    candidate = os.path.normpath(os.path.join(backend_dir, raw))
    if os.path.isdir(candidate):
        return candidate
    if os.path.isdir(raw):
        return os.path.abspath(raw)
    return None


def _sample_csv_file(path: str, max_samples: int = 2500) -> dict[str, list[dict]]:
    size_bytes = os.path.getsize(path)
    by_symbol: dict[str, list[dict]] = {}
    if size_bytes <= 0:
        return by_symbol

    with open(path, "rb") as f:
        header_line = f.readline().decode("utf-8", errors="replace").strip()
        if not header_line:
            return by_symbol
        headers = [h.strip() for h in next(csv.reader([header_line]))]
        data_start = f.tell()
        span = max(1, size_bytes - data_start)

        step = max(1, span // max_samples)
        seen_positions: set[int] = set()

        for i in range(max_samples):
            pos = data_start + (i * step)
            if pos >= size_bytes:
                break
            f.seek(pos)
            # If we jumped into the middle of a line, discard partial fragment
            if pos > data_start:
                f.readline()
            actual_pos = f.tell()
            if actual_pos in seen_positions or actual_pos >= size_bytes:
                continue
            seen_positions.add(actual_pos)

            raw_line = f.readline().decode("utf-8", errors="replace").strip()
            if not raw_line:
                continue
            try:
                vals = next(csv.reader([raw_line]))
                if len(vals) != len(headers):
                    continue
                row = dict(zip(headers, vals))
                sym = str(row.get("product_symbol") or row.get("symbol") or "").strip().upper()
                price_val = float(row["price"])
                if not sym or price_val <= 0:
                    continue
                tick = {
                    "symbol": sym,
                    "price": price_val,
                    "size": float(row.get("size") or 1),
                    "timestamp": str(row.get("timestamp") or "").strip(),
                    "buyer_role": str(row.get("buyer_role") or "").strip(),
                }
                by_symbol.setdefault(sym, []).append(tick)
            except (ValueError, KeyError, StopIteration):
                continue

    return by_symbol


def _ensure_loaded() -> None:
    global _loaded_dir
    csv_dir = _resolve_csv_dir()
    if not csv_dir:
        return
    with _lock:
        if _loaded_dir == csv_dir and _tapes:
            return
        _tapes.clear()
        _cursors.clear()
        for path in sorted(glob.glob(os.path.join(csv_dir, "*.csv"))):
            sampled = _sample_csv_file(path)
            for sym, rows in sampled.items():
                _tapes.setdefault(sym, []).extend(rows)
        for sym in _tapes:
            _cursors[sym] = 0
        _loaded_dir = csv_dir


def is_configured() -> bool:
    return _resolve_csv_dir() is not None


def has_symbol(symbol: str) -> bool:
    _ensure_loaded()
    return symbol.upper() in _tapes and len(_tapes[symbol.upper()]) > 0


def available_symbols() -> list[str]:
    _ensure_loaded()
    return sorted(_tapes.keys())


def next_tick(symbol: str) -> dict | None:
    _ensure_loaded()
    sym = symbol.upper()
    with _lock:
        rows = _tapes.get(sym)
        if not rows:
            return None
        idx = _cursors.get(sym, 0) % len(rows)
        tick = rows[idx]
        _cursors[sym] = (idx + 1) % len(rows)
        return dict(tick)


def current_tick(symbol: str) -> dict | None:
    _ensure_loaded()
    sym = symbol.upper()
    with _lock:
        rows = _tapes.get(sym)
        if not rows:
            return None
        idx = _cursors.get(sym, 0) % len(rows)
        return dict(rows[idx])
