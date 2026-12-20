"""Delta Exchange client: real demo (testnet) calls, or an in-memory fake when DELTA_MOCK=1."""
from contextlib import contextmanager
import hashlib
import hmac
import json
import logging
import os
import random
import threading
import time
from urllib.parse import urlencode
import requests

import csv_data

logger = logging.getLogger("preflight.delta")

MOCK = os.getenv("DELTA_MOCK") == "1"
BASE = os.getenv("DELTA_BASE_URL", "https://cdn-ind.testnet.deltaex.org")
DATA = os.getenv("DELTA_DATA_URL") or BASE


class DeltaError(Exception):
    pass


_mock_ctx = threading.local()


def is_mock() -> bool:
    if getattr(_mock_ctx, "active", False) and not getattr(_mock_ctx, "preserve_csv", False):
        return True
    return os.getenv("DELTA_MOCK") == "1" or MOCK


def is_csv_mode() -> bool:
    return not is_mock() and csv_data.is_configured()


def current_data_source() -> str:
    if is_mock():
        return "mock"
    if is_csv_mode():
        return "csv"
    return "demo"


@contextmanager
def isolated_mock_exchange(clock=None, preserve_csv: bool = False):
    """Run deterministic verification on an isolated thread-local order book with zero side effects."""
    prev_active = getattr(_mock_ctx, "active", False)
    prev_orders = getattr(_mock_ctx, "orders", None)
    prev_clock = getattr(_mock_ctx, "clock", None)
    prev_csv = getattr(_mock_ctx, "preserve_csv", False)
    _mock_ctx.active = True
    _mock_ctx.orders = []
    _mock_ctx.clock = clock
    _mock_ctx.preserve_csv = preserve_csv
    try:
        yield
    finally:
        _mock_ctx.active = prev_active
        _mock_ctx.orders = prev_orders
        _mock_ctx.clock = prev_clock
        _mock_ctx.preserve_csv = prev_csv


def capture_mock_context():
    return (
        bool(getattr(_mock_ctx, "active", False)),
        getattr(_mock_ctx, "orders", None),
        getattr(_mock_ctx, "clock", None),
    )


@contextmanager
def use_mock_context(ctx):
    active, orders, clock = ctx if len(ctx) == 3 else (ctx[0], ctx[1], None)
    if not active and clock is None:
        yield
        return
    prev_active = getattr(_mock_ctx, "active", False)
    prev_orders = getattr(_mock_ctx, "orders", None)
    prev_clock = getattr(_mock_ctx, "clock", None)
    _mock_ctx.active = active
    _mock_ctx.orders = orders
    _mock_ctx.clock = clock
    try:
        yield
    finally:
        _mock_ctx.active = prev_active
        _mock_ctx.orders = prev_orders
        _mock_ctx.clock = prev_clock


@contextmanager
def use_run_clock(clock):
    """Attach a deterministic SimClock to thread-local mock/run context."""
    prev_clock = getattr(_mock_ctx, "clock", None)
    _mock_ctx.clock = clock
    try:
        yield
    finally:
        _mock_ctx.clock = prev_clock


def _call(method, path, params=None, body=None, signed=False, base=None):
    query = "?" + urlencode(params) if params else ""
    data = json.dumps(body, separators=(",", ":")) if body else ""
    headers = {"User-Agent": "preflight", "Content-Type": "application/json"}
    if signed:
        key, secret = os.getenv("DELTA_API_KEY", ""), os.getenv("DELTA_API_SECRET", "")
        if not key or not secret:
            raise DeltaError("DELTA_API_KEY or DELTA_API_SECRET is not set")
        ts = str(int(time.time()))
        sig = hmac.new(secret.encode(), (method + ts + path + query + data).encode(), hashlib.sha256).hexdigest()
        headers.update({"api-key": key, "timestamp": ts, "signature": sig})
    last_err = None
    for attempt in range(2):
        try:
            r = requests.request(method, (base or BASE) + path + query, data=data or None, headers=headers, timeout=10)
            payload = r.json()
            last_err = None
            break
        except (requests.RequestException, ValueError) as e:
            last_err = e
            if attempt == 0:
                time.sleep(0.25)
    if last_err is not None:
        raise DeltaError(f"Could not reach Delta: {last_err}")
    if r.status_code >= 400 or payload.get("success") is False:
        err_obj = payload.get("error") or payload
        if isinstance(err_obj, dict) and err_obj.get("code") == "ip_not_whitelisted_for_api_key":
            ip = (err_obj.get("context") or {}).get("client_ip", "unknown")
            raise DeltaError(
                f"Delta Demo API key blocked your IP ({ip}). Whitelist {ip} in Delta Demo API settings or set DELTA_MOCK=1 in backend .env."
            )
        raise DeltaError(str(err_obj)[:300])
    return payload.get("result")


def _norm(o, source: str | None = None):
    out = {
        "id": str(o.get("id")),
        "client_order_id": o.get("client_order_id"),
        "side": o.get("side"),
        "size": o.get("size"),
        "price": o.get("average_fill_price") or o.get("limit_price"),
        "state": o.get("state"),
        "time": o.get("created_at"),
        "reduce_only": bool(o.get("reduce_only", False)),
    }
    if o.get("product_symbol"):
        out["product_symbol"] = o.get("product_symbol")
    if source is not None:
        out["source"] = source
    return out


# ---------- in-memory fake exchange (development/tests only) ----------
_lock = threading.Lock()
_orders: list[dict] = []
_PRODUCTS = {
    "BTCUSD": {"id": 1, "contract_value": 0.001, "tick_size": 0.5},
    "ETHUSD": {"id": 2, "contract_value": 0.01, "tick_size": 0.05},
}
_PRICES = {"BTCUSD": 97000.0, "ETHUSD": 3400.0}
_cache: dict[str, dict] = {}


def product(symbol: str):
    if symbol in _cache:
        return _cache[symbol]
    if is_mock() or is_csv_mode():
        if symbol not in _PRODUCTS:
            raise DeltaError("Unknown contract")
        p = dict(_PRODUCTS[symbol])
    else:
        r = _call("GET", f"/v2/products/{symbol}")
        p = {"id": r["id"], "contract_value": float(r["contract_value"]), "tick_size": float(r["tick_size"])}
    _cache[symbol] = p
    return p


_price_cache: dict[str, float] = {}


def mark_price(symbol: str) -> float:
    if is_mock():
        clk = getattr(_mock_ctx, "clock", None)
        base = _PRICES.get(symbol, 100.0)
        if clk is not None:
            return clk.jitter_price(base)
        return round(base, 2)
    if is_csv_mode():
        tick = csv_data.next_tick(symbol)
        if tick is not None:
            val = round(float(tick["price"]), 2)
            _price_cache[symbol] = val
            return val
    try:
        val = float(_call("GET", f"/v2/tickers/{symbol}", base=DATA)["mark_price"])
        _price_cache[symbol] = val
        return val
    except (DeltaError, KeyError, TypeError, ValueError) as primary_err:
        # Fallback to public Delta India data host if testnet CDN DNS fails transiently
        for fallback_base in ("https://api.india.delta.exchange", "https://cdn.india.deltaex.org"):
            if fallback_base == (DATA or BASE):
                continue
            try:
                res = _call("GET", f"/v2/tickers/{symbol}", base=fallback_base)
                if res and res.get("mark_price") is not None:
                    val = float(res["mark_price"])
                    _price_cache[symbol] = val
                    return val
            except (DeltaError, KeyError, TypeError, ValueError):
                continue
        if symbol in _price_cache:
            return _price_cache[symbol]
        raise primary_err


def available_balance() -> float | None:
    """Best-effort available margin balance; returns None if unreadable (never blocks)."""
    if is_mock():
        return None
    if is_csv_mode():
        return float(os.getenv("CSV_DEMO_BALANCE", "10000"))
    try:
        rows = _call("GET", "/v2/wallet/balances", signed=True) or []
        for row in rows:
            if str(row.get("asset_symbol", "")).upper() in ("USD", "USDT"):
                return float(row.get("available_balance", 0))
        if rows:
            return float(rows[0].get("available_balance", 0))
    except (DeltaError, ValueError, TypeError):
        return None
    return None


def place_order(symbol: str, size: int, cid: str, side: str = "buy", reduce_only: bool = False):
    if is_mock() or is_csv_mode():
        clk = getattr(_mock_ctx, "clock", None)
        tick = csv_data.current_tick(symbol) if is_csv_mode() else None
        fill_price = tick["price"] if tick else mark_price(symbol)
        created = (
            tick["timestamp"]
            if tick and tick.get("timestamp")
            else (clk.iso_ts() if clk is not None else time.strftime("%Y-%m-%dT%H:%M:%S"))
        )
        src = "csv" if is_csv_mode() else "mock"
        oid = clk.next_order_id() if clk is not None else random.randint(10**8, 10**9)
        o = {
            "id": oid,
            "product_symbol": symbol,
            "client_order_id": cid,
            "side": side,
            "size": size,
            "average_fill_price": str(round(float(fill_price), 2)),
            "state": "closed",
            "created_at": created,
            "reduce_only": bool(reduce_only),
        }
        tl_orders = getattr(_mock_ctx, "orders", None) if getattr(_mock_ctx, "active", False) else None
        if tl_orders is not None:
            tl_orders.append(o)
            return _norm(o, source=src)
        with _lock:
            _orders.append(o)
            max_orders = max(50, int(os.getenv("MAX_MOCK_ORDERS", "500")))
            if len(_orders) > max_orders:
                del _orders[:-max_orders]
            return _norm(o, source=src)
    body = {
        "product_symbol": symbol,
        "size": size,
        "side": side,
        "order_type": "market_order",
        "client_order_id": cid,
        "reduce_only": bool(reduce_only),
    }
    return _norm(_call("POST", "/v2/orders", body=body, signed=True), source="open")


def list_orders_detailed(symbol: str) -> dict:
    """Read open + history orders from the configured exchange source, deduplicated by order ID."""
    ds = current_data_source()
    if is_mock() or is_csv_mode():
        tl_orders = getattr(_mock_ctx, "orders", None) if getattr(_mock_ctx, "active", False) else None
        if tl_orders is not None:
            rows = [_norm(o, source=ds) for o in tl_orders]
            return {"data_source": ds, "orders": rows, "open_count": len(rows), "history_count": 0}
        with _lock:
            rows = [
                _norm(o, source=ds)
                for o in _orders
                if (o.get("product_symbol") or symbol) == symbol
            ]
        return {"data_source": ds, "orders": rows, "open_count": len(rows), "history_count": 0}

    pid = product(symbol)["id"]
    seen: dict[str, dict] = {}
    open_rows = _call("GET", "/v2/orders", params={"product_ids": pid, "page_size": 100}, signed=True) or []
    for o in open_rows:
        oid = str(o.get("id"))
        seen[oid] = _norm(o, source="open")

    hist_rows = _call("GET", "/v2/orders/history", params={"product_ids": pid, "page_size": 100}, signed=True) or []
    for o in hist_rows:
        oid = str(o.get("id"))
        src = "open+history" if oid in seen else "history"
        normed = _norm(o, source=src)
        seen[oid] = normed

    return {
        "data_source": "demo",
        "orders": list(seen.values()),
        "open_count": len(open_rows),
        "history_count": len(hist_rows),
    }


def list_orders(symbol: str):
    """Open orders plus recent order history for one contract."""
    return list_orders_detailed(symbol)["orders"]


def close_position(symbol: str, size: int, side: str = "sell", client_order_id: str | None = None):
    """Best effort: flatten what the test placed so the demo account stays flat."""
    if is_mock() or is_csv_mode():
        return True
    last_err = None
    cleanup_cid = client_order_id or f"cleanup-{int(time.time() * 1000)}"
    for reduce_val in (True, "true"):
        try:
            body = {
                "product_symbol": symbol,
                "size": size,
                "side": side,
                "order_type": "market_order",
                "reduce_only": reduce_val,
                "client_order_id": cleanup_cid,
            }
            _call("POST", "/v2/orders", body=body, signed=True)
            logger.info("close_position succeeded with reduce_only=%r (%s)", reduce_val, type(reduce_val).__name__)
            return True
        except DeltaError as e:
            last_err = e
            logger.warning("close_position failed with reduce_only=%r: %s", reduce_val, e)
    logger.error("close_position failed after boolean and string reduce_only fallback: %s", last_err)
    return False
