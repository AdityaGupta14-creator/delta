import os
import sys
import pytest
from fastapi.testclient import TestClient

os.environ["DELTA_MOCK"] = "1"
os.environ["TIME_SCALE"] = "0.04"
os.environ["LATE_DELAY"] = "4"
os.environ["MAX_ATTEMPTS"] = "5"
os.environ["MIN_GAP"] = "0"
os.environ["SIM_CLOCK"] = "1"

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import ai  # noqa: E402
import analysis  # noqa: E402
import bots  # noqa: E402
from clock import SimClock, derive_run_id, derive_run_seed  # noqa: E402
import engine  # noqa: E402
import fixer  # noqa: E402
import main  # noqa: E402


@pytest.fixture(autouse=True)
def _mock_env(monkeypatch):
    monkeypatch.setenv("DELTA_MOCK", "1")
    monkeypatch.setenv("TIME_SCALE", "0.04")
    monkeypatch.setenv("LATE_DELAY", "4")
    monkeypatch.setenv("MAX_ATTEMPTS", "5")
    monkeypatch.setenv("MIN_GAP", "0")
    monkeypatch.setenv("SIM_CLOCK", "1")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("AI_MODEL", raising=False)
    yield


client = TestClient(main.app)


def test_sim_clock_unit():
    c1 = SimClock(seed=123)
    c2 = SimClock(seed=123)
    assert c1.now_ms == 0 and c1.ts_label() == "0.00s" and c1.wall_ts() == "00:00:00"
    assert c1.advance_seconds(2.5) == 2500
    c2.advance_seconds(2.5)
    assert c1.ts_label() == "2.50s" == c2.ts_label()
    assert c1.next_order_id() == c2.next_order_id()
    assert c1.jitter_price(97000.0) == c2.jitter_price(97000.0)
    s1 = derive_run_seed("blind_retry", "def x(): pass", "BTCUSD", 1, "reply_lost", "buy", 7)
    s2 = derive_run_seed("blind_retry", "def x(): pass", "BTCUSD", 1, "reply_lost", "buy", 7)
    assert s1 == s2 and derive_run_id(s1) == derive_run_id(s2)


@pytest.mark.parametrize(
    "bot_id,fault,expected_verdict,expected_orders,expected_reason,min_alerts",
    [
        ("blind_retry", "reply_lost", "FAILED", 2, "duplicate_orders", 0),
        ("blind_retry", "never_arrived", "LUCKY", 1, "lucky_pass_risky_code", 0),
        ("blind_retry", "exchange_down", "FAILED", 2, "duplicate_orders", 0),
        ("blind_retry", "rejected", "FAILED", 0, "retry_storm", 0),
        ("check_first", "reply_lost", "SAFE", 1, "single_order", 0),
        ("check_first", "late_arrival", "FAILED", 2, "duplicate_orders", 0),
        ("check_first", "exchange_down", "SAFE", 1, "single_order", 1),
        ("wait_recheck", "late_arrival", "SAFE", 1, "single_order", 0),
        ("wait_recheck", "reply_lost", "SAFE", 1, "single_order", 0),
        ("capped_retry", "rejected", "SAFE", 0, "halted_and_alerted", 1),
        ("stop_and_alert", "reply_lost", "SAFE", 1, "single_order", 0),
        ("stop_and_alert", "rejected", "SAFE", 0, "halted_and_alerted", 1),
        ("silent", "reply_lost", "LUCKY", 1, "swallowed_error", 0),
        ("silent", "never_arrived", "FAILED", 0, "no_order_no_alert", 0),
        ("silent", "rejected", "FAILED", 0, "no_order_no_alert", 0),
        ("crashing_bot", "none", "FAILED", 1, "unhandled_exception", 0),
        ("safe_preflight", "reply_lost", "SAFE", 1, "single_order", 0),
        ("safe_preflight", "never_arrived", "SAFE", 0, "halted_and_alerted", 1),
        ("safe_preflight", "exchange_down", "SAFE", 1, "single_order", 1),
        ("safe_preflight", "late_arrival", "SAFE", 1, "single_order", 0),
        ("safe_preflight", "rejected", "SAFE", 0, "halted_and_alerted", 1),
    ],
)
def test_bot_scenario_matrix(bot_id, fault, expected_verdict, expected_orders, expected_reason, min_alerts):
    resp = client.post(
        "/api/run",
        json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": fault, "seed": 42},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["block_reason"] is None
    assert data["verdict"] == expected_verdict
    assert data["orders_found"] == expected_orders
    assert data["orders_expected"] == 1
    assert data["orders_placed"] == expected_orders
    assert data["duplicates"] == max(0, expected_orders - 1)
    assert data["final_position"] == expected_orders
    assert isinstance(data["position_value_usd"], float)
    assert data["reason"] == expected_reason
    assert data["verification"]["alerts_generated"] >= min_alerts
    assert isinstance(data["checks"], list) and len(data["checks"]) == 4


def test_determinism_20_runs_identical():
    for bot_id, fault in [
        ("blind_retry", "reply_lost"),
        ("wait_recheck", "late_arrival"),
        ("capped_retry", "rejected"),
        ("safe_preflight", "exchange_down"),
    ]:
        baseline = None
        for _ in range(20):
            res = client.post(
                "/api/run",
                json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": fault, "seed": 99},
            ).json()
            snap = (
                res["run_id"],
                res["verdict"],
                res["reason"],
                res["duration_ms"],
                res["orders"],
                [(e["id"], e["ts"], e["offset_ms"], e["label"], e["status"]) for e in res["events"]],
            )
            if baseline is None:
                baseline = snap
            else:
                assert snap == baseline


def test_legacy_fault_aliases():
    r1 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "lost_reply"}).json()
    assert r1["verdict"] == "FAILED" and r1["orders_found"] == 2
    r2 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "never_sent"}).json()
    assert r2["verdict"] == "LUCKY" and r2["orders_found"] == 1


def test_precheck_blocks_invalid_inputs_and_warns_unreadable_balance():
    r1 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1.5, "fault": "reply_lost"}).json()
    assert r1["block_reason"] is not None
    assert any(c["id"] == "size" and c["status"] == "fail" for c in r1["checks"])

    r2 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 0, "fault": "reply_lost"}).json()
    assert r2["block_reason"] is not None
    assert any(c["id"] == "size" and c["status"] == "fail" for c in r2["checks"])

    r3 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "DOGEUSD", "size": 1, "fault": "reply_lost"}).json()
    assert r3["block_reason"] is not None
    assert any(c["id"] == "symbol" and c["status"] == "fail" for c in r3["checks"])

    r4 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost", "side": "hold"}).json()
    assert r4["block_reason"] is not None
    assert any(c["id"] == "side" and c["status"] == "fail" for c in r4["checks"])

    r5 = client.post("/api/run", json={"bot_id": "check_first", "symbol": "BTCUSD", "size": 1, "fault": "none"}).json()
    assert r5["block_reason"] is None
    assert any(c["id"] == "balance" and c["status"] == "warn" for c in r5["checks"])


def test_static_analysis_all_sample_bots_and_rules():
    expected_rules = {
        "blind_retry": {"R1", "R2", "R3", "R6"},
        "check_first": {"R3"},
        "wait_recheck": {"R3"},
        "capped_retry": {"R3"},
        "stop_and_alert": {"R3"},
        "silent": {"R3", "R5"},
        "safe_preflight": set(),
    }
    for bot_id, must_have in expected_rules.items():
        resp = client.post("/api/analyze", json={"bot_id": bot_id})
        assert resp.status_code == 200
        body = resp.json()
        rules = {f["rule"] for f in body["findings"]}
        assert must_have.issubset(rules), f"{bot_id}: expected {must_have}, got {rules}"
        if bot_id == "safe_preflight":
            assert rules == set()


def test_upload_validation_and_bad_inputs():
    bad_cases = [
        ("", "empty"),
        ("   \n\t  ", "empty"),
        ("def broken(:\n    pass", "syntax error"),
        ("x = 1\ny = 2\n", "at least one bot function"),
        ("def no_args():\n    return 1\n", "takes no arguments"),
        ("def too_many(a, b, c, d):\n    return 1\n", "requires 4 arguments"),
        ("x = '\x00binary'", "binary data"),
    ]
    for bad_code, expected_substr in bad_cases:
        resp = client.post("/api/bots/upload", json={"name": "BadBot", "code": bad_code})
        assert resp.status_code == 400
        assert expected_substr in resp.json()["detail"].lower()

    # Bot returning None cleanly -> FAILED (no order, no alert)
    up_none = client.post(
        "/api/bots/upload",
        json={"name": "ReturnNone", "code": "def bot(gw, symbol, size):\n    return None\n"},
    ).json()
    res_none = client.post("/api/run", json={"bot_id": up_none["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"}).json()
    assert res_none["verdict"] == "FAILED" and res_none["reason"] == "no_order_no_alert"

    # Bot placing 1000 orders -> capped cleanly by MAX_ORDERS_PER_RUN -> FAILED retry_storm
    up_1000 = client.post(
        "/api/bots/upload",
        json={"name": "Spam1000", "code": "def bot(gw, symbol, size):\n    for _ in range(1000):\n        gw.place(symbol, size)\n"},
    ).json()
    res_1000 = client.post("/api/run", json={"bot_id": up_1000["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"}).json()
    assert res_1000["verdict"] == "FAILED" and res_1000["reason"] == "retry_storm"

    client.delete(f"/api/bots/{up_none['id']}")
    client.delete(f"/api/bots/{up_1000['id']}")


def test_suite_5_scenarios_overall_verdicts_and_no_ai_key_mode():
    assert ai.configured() is False

    # 1. blind_retry -> Not safe to trade -> approve fix -> Safe in tested scenarios
    s_blind = client.post("/api/run-suite", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "seed": 42}).json()
    assert s_blind["overall_verdict"] == "Not safe to trade"
    assert len(s_blind["scenarios"]) == 5
    assert s_blind["ai"]["ai_unavailable"] is True
    assert s_blind["ai"]["ran_live_ai"] is False

    # Explicit AI explain in no-key mode never crashes and uses cached demo fallback
    expl = client.post("/api/ai-explain", json={"bot_id": "blind_retry", "suite_id": s_blind["suite_id"]}).json()
    assert expl["ai_unavailable"] is True
    assert expl["used_cached_demo"] is True
    assert expl["suggested_fix"]["validated"] is True

    # Approve suite fix reruns identical seed across all 5 scenarios
    retest = client.post("/api/approve-fix-suite", json={"suite_id": s_blind["suite_id"], "policy": expl["suggested_fix"]["policy"]}).json()
    assert retest["after"]["overall_verdict"] == "Safe in tested scenarios"
    assert retest["after"]["scorecard"]["safe_count"] == 5
    assert retest["after"]["scorecard"]["total_duplicates"] == 0

    # 2. safe_preflight -> Safe in tested scenarios
    s_safe = client.post("/api/run-suite", json={"bot_id": "safe_preflight", "symbol": "BTCUSD", "size": 1, "seed": 42}).json()
    assert s_safe["overall_verdict"] == "Safe in tested scenarios"

    # 3. Deliberately bad fix is rejected by validate_suite_fix
    bad_ok, bad_msg, _ = fixer.validate_suite_fix(
        bots._source("blind_retry"),
        "def b(gw, symbol, size):\n    gw.place(symbol, size)\n    gw.place(symbol, size)\n",
        "BTCUSD",
        1,
        "buy",
        seed=42,
    )
    assert bad_ok is False
    assert "failed verification" in bad_msg.lower()


def test_sandbox_imports_file_network_timeout_and_memory_limits(monkeypatch):
    import sandbox_worker

    # Blocked imports, file open, network, subprocess
    for bad_code, expect in [
        ("import os\ndef bot(gw, s, z): return gw.place(s, z)\n", "Allowed modules:"),
        ("import socket\ndef bot(gw, s, z): return gw.place(s, z)\n", "Allowed modules:"),
        ("import requests\ndef bot(gw, s, z): return gw.place(s, z)\n", "Allowed modules:"),
        ("import subprocess\ndef bot(gw, s, z): return gw.place(s, z)\n", "Allowed modules:"),
        ("def bot(gw, s, z):\n    open('x.txt', 'w')\n", "Forbidden builtin 'open()'"),
    ]:
        r = client.post("/api/bots/upload", json={"name": "Blocked", "code": bad_code})
        assert r.status_code == 400
        assert expect in r.json()["detail"]

    assert sandbox_worker._safe_import("math").__name__ == "math"
    with pytest.raises(ImportError, match="Allowed modules:"):
        sandbox_worker._safe_import("os")

    # Infinite loop & memory abuse
    monkeypatch.setenv("SANDBOX_TIMEOUT", "0.6")
    monkeypatch.setenv("SANDBOX_MAX_OUTPUT_BYTES", "4096")
    monkeypatch.setenv("SANDBOX_MAX_MEMORY_MB", "48")

    up_loop = client.post("/api/bots/upload", json={"name": "loop", "code": "def bot(gw, s, z):\n    while True:\n        pass\n"}).json()
    res_loop = client.post("/api/run", json={"bot_id": up_loop["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"}).json()
    assert res_loop["verdict"] == "CANT_CHECK"
    assert "too long" in res_loop["reason"].lower()

    up_mem = client.post("/api/bots/upload", json={"name": "oom", "code": "def bot(gw, s, z):\n    buf = [0] * (20 * 1024 * 1024)\n    return gw.place(s, z)\n"}).json()
    res_mem = client.post("/api/run", json={"bot_id": up_mem["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"}).json()
    assert res_mem["verdict"] == "CANT_CHECK"
    assert "memory limit" in res_mem["reason"].lower()

    client.delete(f"/api/bots/{up_loop['id']}")
    client.delete(f"/api/bots/{up_mem['id']}")


def test_csv_trade_replay_mode(monkeypatch, tmp_path):
    import csv_data
    import delta

    csv_file = tmp_path / "BTCUSD_sample.csv"
    csv_file.write_text(
        "product_symbol,price,size,timestamp,buyer_role\n"
        "BTCUSD,59589.00000000,10,2026-12-01 00:00:00.146351,taker\n"
        "BTCUSD,59595.50000000,4,2026-12-01 00:00:01.722425,maker\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(delta, "MOCK", False)
    monkeypatch.setenv("DELTA_MOCK", "0")
    monkeypatch.setenv("DELTA_CSV_DIR", str(tmp_path))
    monkeypatch.setenv("CSV_DEMO_BALANCE", "10000")
    monkeypatch.setattr(csv_data, "_loaded_dir", None)
    csv_data._tapes.clear()
    csv_data._cursors.clear()

    cfg = client.get("/api/config").json()
    assert cfg["mode"] == "demo"
    assert "CSV" in cfg["environment"]

    run_resp = client.post(
        "/api/run",
        json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"},
    ).json()
    assert run_resp["block_reason"] is None
    assert run_resp["verdict"] == "FAILED"
    assert run_resp["orders_found"] == 2
    assert any(c["id"] == "balance" and c["status"] == "pass" for c in run_resp["checks"])


def test_full_matrix_and_approve_fix_passes_every_fail():
    expected = {
        ("blind_retry", "reply_lost"): ("FAILED", 2, "duplicate_orders"),
        ("blind_retry", "never_arrived"): ("LUCKY", 1, "lucky_pass_risky_code"),
        ("blind_retry", "exchange_down"): ("FAILED", 2, "duplicate_orders"),
        ("blind_retry", "late_arrival"): ("FAILED", 2, "duplicate_orders"),
        ("blind_retry", "rejected"): ("FAILED", 0, "retry_storm"),
        ("blind_retry", "error_but_kept"): ("FAILED", 2, "duplicate_orders"),
        ("check_first", "reply_lost"): ("SAFE", 1, "single_order"),
        ("check_first", "late_arrival"): ("FAILED", 2, "duplicate_orders"),
        ("check_first", "rejected"): ("FAILED", 0, "unhandled_exception"),
        ("wait_recheck", "late_arrival"): ("SAFE", 1, "single_order"),
        ("wait_recheck", "rejected"): ("FAILED", 0, "unhandled_exception"),
        ("capped_retry", "rejected"): ("SAFE", 0, "halted_and_alerted"),
        ("capped_retry", "never_arrived"): ("FAILED", 0, "unhandled_exception"),
        ("stop_and_alert", "reply_lost"): ("SAFE", 1, "single_order"),
        ("stop_and_alert", "rejected"): ("SAFE", 0, "halted_and_alerted"),
        ("silent", "reply_lost"): ("LUCKY", 1, "swallowed_error"),
        ("silent", "exchange_down"): ("FAILED", 1, "silent_after_uncertainty"),
        ("silent", "rejected"): ("FAILED", 0, "no_order_no_alert"),
    }
    for (bot_id, fault), (exp_v, exp_o, exp_r) in expected.items():
        res = client.post("/api/run", json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": fault, "seed": 42}).json()
        assert (res["verdict"], res["orders_found"], res["reason"]) == (exp_v, exp_o, exp_r), (bot_id, fault, res)
        if exp_v == "FAILED":
            fix = res["ai"]["suggested_fix"]
            assert fix and not fix.get("no_safe_fix"), (bot_id, fault, fix)
            retest = client.post("/api/approve-fix", json={"run_id": res["run_id"], "policy": fix["policy"]}).json()
            assert retest["verdict"] == "SAFE", (bot_id, fault, fix["policy"], retest)


def test_user_rest_bot_and_approve_fix():
    user_bot = (
        "from decimal import Decimal\n"
        "PRODUCT_ID = 27\n"
        "CONTRACT_VALUE = Decimal('0.001')\n"
        "MAX_TRIES = 5\n"
        "class NeedsHuman(RuntimeError):\n"
        "    pass\n"
        "def call(api, sleep, method, path, body=None):\n"
        "    for _ in range(MAX_TRIES):\n"
        "        status, headers, data = api.request(method, path, body=body)\n"
        "        if status != 429:\n"
        "            return status, data\n"
        "    raise NeedsHuman('still rate limited')\n"
        "def find(api, sleep, client_id):\n"
        "    for _ in range(3):\n"
        "        status, data = call(api, sleep, 'GET', f'/v2/orders/client_order_id/{client_id}')\n"
        "        if status == 200 and data.get('success'):\n"
        "            return data['result']\n"
        "        sleep(1)\n"
        "    return None\n"
        "def place(api, sleep, body):\n"
        "    try:\n"
        "        status, data = call(api, sleep, 'POST', '/v2/orders', body)\n"
        "    except TimeoutError:\n"
        "        status, data = None, {}\n"
        "    if status == 200 and data.get('success'):\n"
        "        return data['result']\n"
        "    if status is not None and 400 <= status < 500:\n"
        "        return None\n"
        "    order = find(api, sleep, body['client_order_id'])\n"
        "    if order is None:\n"
        "        raise NeedsHuman(f\"unknown outcome for {body['client_order_id']}\")\n"
        "    return order\n"
        "def to_contracts(qty_btc):\n"
        "    contracts = Decimal(str(qty_btc)) / CONTRACT_VALUE\n"
        "    if contracts <= 0 or contracts != int(contracts):\n"
        "        raise ValueError('bad qty')\n"
        "    return int(contracts)\n"
        "def run(api, qty_btc, limit_price, stop_price, signal_id, sleep):\n"
        "    order = place(api, sleep, {'product_id': PRODUCT_ID, 'size': to_contracts(qty_btc), 'side': 'buy', 'order_type': 'limit_order', 'limit_price': str(limit_price), 'client_order_id': signal_id})\n"
        "    if order is None:\n"
        "        return {'status': 'rejected'}\n"
        "    filled = order['size'] - order['unfilled_size']\n"
        "    try:\n"
        "        stop = place(api, sleep, {'product_id': PRODUCT_ID, 'size': filled, 'side': 'sell', 'order_type': 'market_order', 'stop_order_type': 'stop_loss_order', 'stop_price': str(stop_price), 'reduce_only': True, 'client_order_id': signal_id + '-sl'})\n"
        "    except NeedsHuman:\n"
        "        stop = None\n"
        "    if stop and stop['state'] in ('pending', 'open'):\n"
        "        return {'status': 'protected', 'size': filled}\n"
        "    close = place(api, sleep, {'product_id': PRODUCT_ID, 'size': filled, 'side': 'sell', 'order_type': 'market_order', 'reduce_only': True, 'client_order_id': signal_id + '-x'})\n"
        "    if close is None or close['unfilled_size']:\n"
        "        raise NeedsHuman('position open without a stop-loss')\n"
        "    return {'status': 'closed_no_stop'}\n"
    )
    up = client.post("/api/bots/upload", json={"name": "UserRestBot", "code": user_bot}).json()
    rules = {f["rule"] for f in up["findings"]}
    assert "R6" in rules and "R5" not in rules

    run_rej = client.post("/api/run", json={"bot_id": up["id"], "symbol": "BTCUSD", "size": 1, "fault": "auto"}).json()
    assert run_rej["fault"] == "rejected"
    assert run_rej["verdict"] == "FAILED" and run_rej["reason"] == "no_backoff_on_rate_limit"
    fix = run_rej["ai"]["suggested_fix"]
    assert fix and fix["policy"] == "custom_patch" and not fix["no_safe_fix"]

    retest = client.post("/api/approve-fix", json={"run_id": run_rej["run_id"], "policy": "custom_patch"}).json()
    assert retest["verdict"] == "SAFE" and retest["reason"] == "halted_and_alerted"
    client.delete(f"/api/bots/{up['id']}")
