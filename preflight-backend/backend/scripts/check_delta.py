"""Self-check script to verify live Delta Demo connectivity, credentials, and order lifecycle.

Usage:
    python scripts/check_delta.py
"""
import os
import sys
import uuid
import requests
from dotenv import load_dotenv

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

load_dotenv(os.path.join(BACKEND_DIR, ".env"))
os.environ["DELTA_MOCK"] = "0"
os.environ["DELTA_CSV_DIR"] = ""

import delta  # noqa: E402


def report(step: str, ok: bool, detail: str = "") -> None:
    tag = "PASS" if ok else "FAIL"
    print(f"[{tag}] {step}: {detail}")


def check_outgoing_ip() -> None:
    try:
        r = requests.get("https://api.ipify.org?format=json", timeout=6)
        r.raise_for_status()
        ip = r.json().get("ip", "unknown")
        print(f"Outgoing public IP (whitelist this on Delta Demo): {ip}")
    except Exception as exc:
        print(f"Could not determine outgoing public IP: {exc}")


def main() -> int:
    symbol = (os.getenv("CONTRACTS", "BTCUSD").split(",")[0] or "BTCUSD").strip()
    cid = f"CHK-{uuid.uuid4().hex[:8].upper()}"

    print(f"Delta base URL: {os.getenv('DELTA_BASE_URL', delta.BASE)}")
    check_outgoing_ip()

    if not os.getenv("DELTA_API_KEY") or not os.getenv("DELTA_API_SECRET"):
        report("Credentials check", False, "DELTA_API_KEY or DELTA_API_SECRET is not set.")
        return 1
    report("Credentials check", True, "Key and secret loaded (values hidden).")

    # 1. Public ticker
    try:
        px = delta.mark_price(symbol)
        report("1. Public ticker", True, f"{symbol} mark_price={px}")
    except Exception as exc:
        report("1. Public ticker", False, str(exc))
        return 1

    # 2. Available balance
    bal = delta.available_balance()
    if bal is None:
        report("2. Available balance", False, "Could not read wallet balance (check key validity or IP whitelist).")
    else:
        report("2. Available balance", True, f"available_balance={bal}")

    # 3. Place 1 market order
    placed = None
    try:
        placed = delta.place_order(symbol, 1, cid, side="buy")
        report("3. Place 1 market order", True, f"id={placed.get('id')} state={placed.get('state')}")
    except Exception as exc:
        report("3. Place 1 market order", False, str(exc))
        return 1

    # 4. List open orders
    try:
        open_rows = delta._call("GET", "/v2/orders", params={"product_ids": delta.product(symbol)["id"], "page_size": 50}, signed=True) or []
        report("4. List open orders", True, f"count={len(open_rows)}")
    except Exception as exc:
        report("4. List open orders", False, str(exc))

    # 5. Read order history
    hist_rows = []
    try:
        hist_rows = delta._call("GET", "/v2/orders/history", params={"product_ids": delta.product(symbol)["id"], "page_size": 50}, signed=True) or []
        report("5. Read order history", True, f"count={len(hist_rows)}")
    except Exception as exc:
        report("5. Read order history", False, str(exc))

    # 6. Find order by client_order_id
    try:
        all_rows = delta.list_orders(symbol)
        match = next((o for o in all_rows if o.get("client_order_id") == cid), None)
        report("6. Find order by client_order_id", match is not None, f"cid={cid} found={match is not None}")
    except Exception as exc:
        report("6. Find order by client_order_id", False, str(exc))

    # 7. Close position
    ok_close = delta.close_position(symbol, 1, side="sell")
    report("7. Close position", ok_close, "Position closed" if ok_close else "Failed to close position (flatten manually on Delta Demo)")

    return 0 if ok_close else 1


if __name__ == "__main__":
    raise SystemExit(main())
