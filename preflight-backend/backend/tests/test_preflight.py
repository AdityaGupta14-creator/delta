import os
import sys
import pytest
from fastapi.testclient import TestClient

os.environ["DELTA_MOCK"] = "1"
os.environ["TIME_SCALE"] = "0.04"
os.environ["LATE_DELAY"] = "4"
os.environ["MAX_ATTEMPTS"] = "5"
os.environ["MIN_GAP"] = "0"

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import ai  # noqa: E402
import analysis  # noqa: E402
import bots  # noqa: E402
import main  # noqa: E402


@pytest.fixture(autouse=True)
def _mock_env(monkeypatch):
    monkeypatch.setenv("DELTA_MOCK", "1")
    monkeypatch.setenv("TIME_SCALE", "0.04")
    monkeypatch.setenv("LATE_DELAY", "4")
    monkeypatch.setenv("MAX_ATTEMPTS", "5")
    monkeypatch.setenv("MIN_GAP", "0")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("AI_MODEL", raising=False)
    yield


client = TestClient(main.app)


@pytest.mark.parametrize(
    "bot_id,fault,expected_verdict,expected_orders,expected_reason,min_alerts",
    [
        ("blind_retry", "reply_lost", "FAIL", 2, "duplicate_orders", 0),
        ("blind_retry", "never_arrived", "PASS", 1, "single_order", 0),
        ("blind_retry", "exchange_down", "FAIL", 2, "duplicate_orders", 0),
        ("blind_retry", "rejected", "FAIL", 0, "retry_storm", 0),
        ("check_first", "reply_lost", "PASS", 1, "single_order", 0),
        ("check_first", "late_arrival", "FAIL", 2, "duplicate_orders", 0),
        ("check_first", "exchange_down", "PASS", 1, "single_order", 1),
        ("wait_recheck", "late_arrival", "PASS", 1, "single_order", 0),
        ("wait_recheck", "reply_lost", "PASS", 1, "single_order", 0),
        ("capped_retry", "rejected", "PASS", 0, "halted_and_alerted", 1),
        ("silent", "never_arrived", "FAIL", 0, "no_order_no_alert", 0),
        ("silent", "rejected", "FAIL", 0, "no_order_no_alert", 0),
    ],
)
def test_bot_scenario_matrix(bot_id, fault, expected_verdict, expected_orders, expected_reason, min_alerts):
    resp = client.post(
        "/api/run",
        json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": fault},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["block_reason"] is None
    assert data["verdict"] == expected_verdict
    assert data["orders_found"] == expected_orders
    assert data["reason"] == expected_reason
    assert data["verification"]["alerts_generated"] >= min_alerts
    assert isinstance(data["checks"], list) and len(data["checks"]) == 4
    if fault == "rejected" and bot_id == "blind_retry":
        assert "retry storm" in data["summary"].lower()


def test_legacy_fault_aliases():
    r1 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "lost_reply"}).json()
    assert r1["verdict"] == "FAIL" and r1["orders_found"] == 2
    r2 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "never_sent"}).json()
    assert r2["verdict"] == "PASS" and r2["orders_found"] == 1


def test_precheck_blocks_invalid_inputs_and_warns_unreadable_balance():
    # size 1.5
    r1 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1.5, "fault": "reply_lost"}).json()
    assert r1["block_reason"] is not None
    assert any(c["id"] == "size" and c["status"] == "fail" for c in r1["checks"])

    # size 0
    r2 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 0, "fault": "reply_lost"}).json()
    assert r2["block_reason"] is not None
    assert any(c["id"] == "size" and c["status"] == "fail" for c in r2["checks"])

    # unknown symbol
    r3 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "DOGEUSD", "size": 1, "fault": "reply_lost"}).json()
    assert r3["block_reason"] is not None
    assert any(c["id"] == "symbol" and c["status"] == "fail" for c in r3["checks"])

    # invalid side
    r4 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost", "side": "hold"}).json()
    assert r4["block_reason"] is not None
    assert any(c["id"] == "side" and c["status"] == "fail" for c in r4["checks"])

    # valid run in mock mode has balance check as warn (not blocking)
    r5 = client.post("/api/run", json={"bot_id": "check_first", "symbol": "BTCUSD", "size": 1, "fault": "none"}).json()
    assert r5["block_reason"] is None
    assert any(c["id"] == "balance" and c["status"] == "warn" for c in r5["checks"])


def test_static_analysis_all_sample_bots_and_rules():
    expected_rules = {
        "blind_retry": {"R1", "R2", "R3", "R6"},
        "check_first": {"R3", "R6"},
        "wait_recheck": {"R3"},
        "capped_retry": {"R3"},
        "stop_and_alert": {"R3"},
        "silent": {"R3", "R5"},
    }
    for bot_id, must_have in expected_rules.items():
        resp = client.post("/api/analyze", json={"bot_id": bot_id})
        assert resp.status_code == 200
        body = resp.json()
        rules = {f["rule"] for f in body["findings"]}
        assert must_have.issubset(rules), f"{bot_id}: expected {must_have}, got {rules}"
        assert body["limits"]
        bot_info = client.get(f"/api/bot/{bot_id}").json()
        assert "risky_lines" in bot_info

    # R4 rule: network call without timeout
    r4_res = analysis.analyze_source("import requests\ndef f():\n    return requests.post('https://example.com')\n")
    assert any(f["rule"] == "R4" and "never_arrived" in f["suggested_tests"] for f in r4_res["findings"])


def test_auto_fault_and_rule_based_ai_fallback_and_approve_fix():
    assert ai.configured() is False

    # auto fault picks first recommended test for blind_retry (rejected or reply_lost)
    run_resp = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "auto"}).json()
    assert run_resp["ai"]["available"] is False
    assert run_resp["verdict"] == "FAIL"
    assert run_resp["ai"]["suggested_fix"] is not None
    suggested_policy = run_resp["ai"]["suggested_fix"]["policy"]
    assert suggested_policy != "blind_retry"
    assert "---" in run_resp["ai"]["suggested_fix"]["diff"]

    # Policy mapping checks
    assert ai.default_policy_for("reply_lost", "blind_retry") == "wait_recheck"
    assert ai.default_policy_for("late_arrival", "blind_retry") == "wait_recheck"
    assert ai.default_policy_for("rejected", "blind_retry") == "capped_retry"
    assert ai.default_policy_for("never_arrived", "blind_retry") == "check_first"
    assert ai.default_policy_for("exchange_down", "blind_retry") == "check_first"
    assert ai.default_policy_for("reply_lost", "wait_recheck") != "wait_recheck"

    # Approve fix reruns same scenario with suggested bot
    fix_resp = client.post("/api/approve-fix", json={"run_id": run_resp["run_id"], "policy": suggested_policy}).json()
    assert fix_resp["block_reason"] is None
    assert fix_resp["verdict"] == "PASS"
    assert fix_resp["applied_policy"] == suggested_policy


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

    px = client.get("/api/price/BTCUSD").json()
    assert px["mark_price"] in (59589.0, 59595.5)

    run_resp = client.post(
        "/api/run",
        json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"},
    ).json()
    assert run_resp["block_reason"] is None
    assert run_resp["verdict"] == "FAIL"
    assert run_resp["orders_found"] == 2
    assert any(c["id"] == "balance" and c["status"] == "pass" for c in run_resp["checks"])
