"""Delta Exchange client: real demo (testnet) calls, or an in-memory fake when DELTA_MOCK=1."""
import hashlib
import hmac
import json
import os
import random
import threading
import time
from urllib.parse import urlencode
import requests

import csv_data

MOCK = os.getenv("DELTA_MOCK") == "1"
BASE = os.getenv("DELTA_BASE_URL", "https://cdn-ind.testnet.deltaex.org")
DATA = os.getenv("DELTA_DATA_URL") or BASE


class DeltaError(Exception):
    pass


def is_mock() -> bool:
    return os.getenv("DELTA_MOCK") == "1" or MOCK


def is_csv_mode() -> bool:
    return not is_mock() and csv_data.is_configured()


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


def _norm(o):
    return {
        "id": str(o.get("id")),
        "client_order_id": o.get("client_order_id"),
        "side": o.get("side"),
        "size": o.get("size"),
        "price": o.get("average_fill_price") or o.get("limit_price"),
        "state": o.get("state"),
        "time": o.get("created_at"),
    }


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
        _PRICES[symbol] = _PRICES.get(symbol, 100.0) * (1 + (random.random() - 0.5) * 0.0006)
        return round(_PRICES[symbol], 2)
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


def place_order(symbol: str, size: int, cid: str, side: str = "buy"):
    if is_mock() or is_csv_mode():
        tick = csv_data.current_tick(symbol) if is_csv_mode() else None
        fill_price = tick["price"] if tick else mark_price(symbol)
        created = (tick["timestamp"] if tick and tick.get("timestamp") else time.strftime("%Y-%m-%dT%H:%M:%S"))
        with _lock:
            o = {
                "id": random.randint(10**8, 10**9),
                "client_order_id": cid,
                "side": side,
                "size": size,
                "average_fill_price": str(round(float(fill_price), 2)),
                "state": "closed",
                "created_at": created,
            }
            _orders.append(o)
            return _norm(o)
    body = {"product_symbol": symbol, "size": size, "side": side, "order_type": "market_order", "client_order_id": cid}
    return _norm(_call("POST", "/v2/orders", body=body, signed=True))


def list_orders(symbol: str):
    """Open orders plus recent order history for one contract."""
    if is_mock() or is_csv_mode():
        with _lock:
            return [_norm(o) for o in _orders]
    pid = product(symbol)["id"]
    seen = {}
    for path in ("/v2/orders", "/v2/orders/history"):
        rows = _call("GET", path, params={"product_ids": pid, "page_size": 100}, signed=True) or []
        for o in rows:
            seen[str(o.get("id"))] = _norm(o)
    return list(seen.values())


def close_position(symbol: str, size: int, side: str = "sell"):
    """Best effort: flatten what the test placed so the demo account stays flat."""
    if is_mock() or is_csv_mode():
        return True
    try:
        body = {"product_symbol": symbol, "size": size, "side": side, "order_type": "market_order", "reduce_only": "true"}
        _call("POST", "/v2/orders", body=body, signed=True)
        return True
    except DeltaError:
        return False
