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
        "check_first": {"R3"},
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
        if bot_id == "check_first":
            assert "R6" not in rules
        assert body["limits"]
        bot_info = client.get(f"/api/bot/{bot_id}").json()
        assert "risky_lines" in bot_info

    # R4 rule: network call without timeout
    r4_res = analysis.analyze_source("import requests\ndef f():\n    return requests.post('https://example.com')\n")
    assert any(f["rule"] == "R4" and "never_arrived" in f["suggested_tests"] for f in r4_res["findings"])

    # R7 rule: invalid literal quantity in order call and order dict
    r7_res = analysis.analyze_source(
        "def bad_qty(gw, symbol, size):\n"
        "    gw.place(symbol, 1.5, client_order_id='a')\n"
        "    payload = {'symbol': symbol, 'size': 0}\n"
        "    return payload\n"
    )
    assert sum(1 for f in r7_res["findings"] if f["rule"] == "R7") == 2
    assert any(f["message"] == "Delta rejects decimal, zero or negative sizes" for f in r7_res["findings"])

    # R8 rule: unchecked order response (bare call + unused assigned variable)
    r8_res = analysis.analyze_source(
        "def unchecked(gw, symbol, size):\n"
        "    gw.place(symbol, size, client_order_id='a')\n"
        "    res = gw.place(symbol, size, client_order_id='b')\n"
        "    return None\n"
    )
    assert sum(1 for f in r8_res["findings"] if f["rule"] == "R8") == 2

    # Module-level scanning even when helper def exists
    mixed_res = analysis.analyze_source(
        "def helper():\n"
        "    return 1\n"
        "gw.place('BTCUSD', 1.5)\n"
    )
    mixed_rules = {f["rule"] for f in mixed_res["findings"]}
    assert {"R3", "R7", "R8"}.issubset(mixed_rules)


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


def test_sandbox_timeout_sleep_and_output_cap(monkeypatch):
    monkeypatch.setenv("SANDBOX_TIMEOUT", "0.6")
    monkeypatch.setenv("SANDBOX_MAX_OUTPUT_BYTES", "4096")

    # 1. CPU infinite loop
    up_loop = client.post(
        "/api/bots/upload",
        json={"name": "cpu_loop", "code": "def bot(gw, symbol, size):\n    while True:\n        pass\n"},
    ).json()
    res_loop = client.post(
        "/api/run",
        json={"bot_id": up_loop["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_loop["verdict"] == "CANT_CHECK"
    assert res_loop["reason"] == "Bot ran too long and was stopped"

    # 2. Bot sleeping 60s
    monkeypatch.setenv("TIME_SCALE", "1.0")
    up_sleep = client.post(
        "/api/bots/upload",
        json={"name": "long_sleep", "code": "def bot(gw, symbol, size):\n    gw.sleep(60)\n"},
    ).json()
    res_sleep = client.post(
        "/api/run",
        json={"bot_id": up_sleep["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_sleep["verdict"] == "CANT_CHECK"
    assert res_sleep["reason"] == "Bot ran too long and was stopped"

    # 3. Endless output cap
    up_spam = client.post(
        "/api/bots/upload",
        json={"name": "spam_out", "code": "def bot(gw, symbol, size):\n    while True:\n        print('A' * 512)\n"},
    ).json()
    res_spam = client.post(
        "/api/run",
        json={"bot_id": up_spam["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_spam["verdict"] == "CANT_CHECK"
    assert "too much output" in res_spam["reason"].lower()

    # 4. Run lock was released so a normal run succeeds immediately afterwards
    monkeypatch.setenv("TIME_SCALE", "0.04")
    ok_res = client.post(
        "/api/run",
        json={"bot_id": "check_first", "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert ok_res["verdict"] == "PASS"


def test_sandbox_allowed_and_blocked_imports():
    import sandbox_worker

    # 1. import math works end-to-end inside sandbox
    up_math = client.post(
        "/api/bots/upload",
        json={
            "name": "math_bot",
            "code": "import math\ndef bot(gw, symbol, size):\n    q = int(math.floor(size))\n    return gw.place(symbol, q)\n",
        },
    )
    assert up_math.status_code == 200
    res_math = client.post(
        "/api/run",
        json={"bot_id": up_math.json()["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_math["verdict"] == "PASS"
    assert res_math["orders_found"] == 1

    # 2. import os rejected at upload with friendly allowlist message
    up_os = client.post(
        "/api/bots/upload",
        json={"name": "os_bot", "code": "import os\ndef bot(gw, symbol, size):\n    return gw.place(symbol, size)\n"},
    )
    assert up_os.status_code == 400
    assert "Allowed modules:" in up_os.json()["detail"]

    # 3. Any other non-allowlisted import (e.g. random/sqlite3) rejected at upload AND fails at runtime
    up_rand = client.post(
        "/api/bots/upload",
        json={"name": "rand_bot", "code": "import random\ndef bot(gw, symbol, size):\n    return gw.place(symbol, size)\n"},
    )
    assert up_rand.status_code == 400
    assert "Allowed modules:" in up_rand.json()["detail"]

    assert sandbox_worker._safe_import("math").__name__ == "math"
    with pytest.raises(ImportError, match="Allowed modules:"):
        sandbox_worker._safe_import("random")
    with pytest.raises(ImportError, match="Allowed modules:"):
        sandbox_worker._safe_import("os")


def test_gateway_rejects_invalid_quantity_inside_bot():
    # 1. Hardcoded fractional size 1.5 -> FAIL with reason invalid_quantity and HTTP 400 api_log
    up_frac = client.post(
        "/api/bots/upload",
        json={"name": "frac_bot", "code": "def bot(gw, symbol, size):\n    return gw.place(symbol, 1.5)\n"},
    ).json()
    res_frac = client.post(
        "/api/run",
        json={"bot_id": up_frac["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_frac["verdict"] == "FAIL"
    assert res_frac["reason"] == "invalid_quantity"
    assert res_frac["orders_found"] == 0
    assert any(log["status_code"] == 400 for log in res_frac["api_logs"])
    assert any(err["rule_id"] == "R7" for err in res_frac["errors"])

    # 2. Hardcoded size 0 -> FAIL with reason invalid_quantity
    up_zero = client.post(
        "/api/bots/upload",
        json={"name": "zero_bot", "code": "def bot(gw, symbol, size):\n    return gw.place(symbol, 0)\n"},
    ).json()
    res_zero = client.post(
        "/api/run",
        json={"bot_id": up_zero["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_zero["verdict"] == "FAIL"
    assert res_zero["reason"] == "invalid_quantity"

    # 3. Bot catches invalid size rejection and alerts -> PASS
    up_safe = client.post(
        "/api/bots/upload",
        json={
            "name": "safe_qty_bot",
            "code": "def bot(gw, symbol, size):\n    try:\n        return gw.place(symbol, 1.5)\n    except ValueError as e:\n        gw.alert(str(e))\n        return None\n",
        },
    ).json()
    res_safe = client.post(
        "/api/run",
        json={"bot_id": up_safe["id"], "symbol": "BTCUSD", "size": 1, "fault": "none"},
    ).json()
    assert res_safe["verdict"] == "PASS"
    assert res_safe["orders_found"] == 0


def test_data_source_judging_guard_and_close_position_fallback(monkeypatch, tmp_path):
    import csv_data
    import delta

    # 1. data_source in mock mode
    cfg_mock = client.get("/api/config").json()
    assert cfg_mock["data_source"] == "mock"
    assert cfg_mock["mode"] == "mock"

    # 2. JUDGING=1 refuses mock mode
    monkeypatch.setenv("JUDGING", "1")
    with pytest.raises(RuntimeError, match="JUDGING=1"):
        main.validate_startup_configuration()

    # 3. JUDGING=1 refuses csv mode
    csv_file = tmp_path / "BTCUSD_sample.csv"
    csv_file.write_text("product_symbol,price,size,timestamp,buyer_role\nBTCUSD,50000,1,2026-12-01,taker\n", encoding="utf-8")
    monkeypatch.setattr(delta, "MOCK", False)
    monkeypatch.setenv("DELTA_MOCK", "0")
    monkeypatch.setenv("DELTA_CSV_DIR", str(tmp_path))
    monkeypatch.setattr(csv_data, "_loaded_dir", None)
    csv_data._tapes.clear()
    cfg_csv = client.get("/api/config").json()
    assert cfg_csv["data_source"] == "csv"
    with pytest.raises(RuntimeError, match="JUDGING=1"):
        main.validate_startup_configuration()

    # 4. close_position tries boolean True first, then falls back to string "true"
    monkeypatch.delenv("DELTA_CSV_DIR", raising=False)
    monkeypatch.setenv("JUDGING", "0")
    seen_calls = []

    def fake_call(method, path, params=None, body=None, signed=False, base=None):
        seen_calls.append(body.get("reduce_only"))
        if body.get("reduce_only") is True:
            raise delta.DeltaError("reduce_only must be string")
        return {"id": 1}

    monkeypatch.setattr(delta, "_call", fake_call)
    assert delta.close_position("BTCUSD", 1, side="sell") is True
    assert seen_calls == [True, "true"]


def test_rate_limits_upload_caps_delete_lru_and_judging_cors(monkeypatch):
    import delta

    # 1. Shared MIN_GAP rate limit on upload, approve-fix, and compare
    r_run = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"}).json()
    monkeypatch.setenv("MIN_GAP", "3.0")
    main.last_call.clear()

    assert client.post("/api/bots/upload", json={"name": "u1", "code": "def b(gw,s,z): return gw.place(s,z)\n"}).status_code == 200
    assert client.post("/api/bots/upload", json={"name": "u2", "code": "def b(gw,s,z): return gw.place(s,z)\n"}).status_code == 429
    assert client.post("/api/approve-fix", json={"run_id": r_run["run_id"], "policy": "wait_recheck"}).status_code == 429
    assert client.post("/api/compare", json={"bot_a_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "scenario_ids": ["reply_lost"]}).status_code == 429

    # 2. Upload byte cap
    monkeypatch.setenv("MIN_GAP", "0")
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "200")
    big_code = "def b(gw,s,z):\n    # " + ("x" * 300) + "\n    return gw.place(s,z)\n"
    assert client.post("/api/bots/upload", json={"name": "big", "code": big_code}).status_code == 400

    # 3. Per-IP upload cap + DELETE /api/bots/{bot_id}
    bots.UPLOADED_BOTS.clear()
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "20480")
    monkeypatch.setenv("MAX_UPLOADS_PER_IP", "2")
    u1 = client.post("/api/bots/upload", json={"name": "a", "code": "def b(gw,s,z): return gw.place(s,z)\n"}).json()
    u2 = client.post("/api/bots/upload", json={"name": "b", "code": "def b(gw,s,z): return gw.place(s,z)\n"}).json()
    assert client.post("/api/bots/upload", json={"name": "c", "code": "def b(gw,s,z): return gw.place(s,z)\n"}).status_code == 429

    assert client.delete("/api/bots/blind_retry").status_code == 400
    assert client.delete(f"/api/bots/{u1['id']}").status_code == 200
    assert client.delete(f"/api/bots/{u1['id']}").status_code == 404
    # Slot freed
    assert client.post("/api/bots/upload", json={"name": "c2", "code": "def b(gw,s,z): return gw.place(s,z)\n"}).status_code == 200

    # 4. Bounded LRU eviction on UPLOADED_BOTS & RUNS
    monkeypatch.setenv("MAX_UPLOADS_PER_IP", "50")
    monkeypatch.setenv("MAX_UPLOADED_BOTS", "2")
    bots.register_uploaded_bot("x1", "def b(gw,s,z): return gw.place(s,z)\n")
    bots.register_uploaded_bot("x2", "def b(gw,s,z): return gw.place(s,z)\n")
    bots.register_uploaded_bot("x3", "def b(gw,s,z): return gw.place(s,z)\n")
    assert len(bots.UPLOADED_BOTS) == 2

    # 5. JUDGING=1 rejects wildcard CORS_ORIGINS='*' even in demo mode
    monkeypatch.setattr(delta, "MOCK", False)
    monkeypatch.setenv("DELTA_MOCK", "0")
    monkeypatch.delenv("DELTA_CSV_DIR", raising=False)
    monkeypatch.setenv("JUDGING", "1")
    monkeypatch.setenv("CORS_ORIGINS", "*")
    with pytest.raises(RuntimeError, match="CORS_ORIGINS"):
        main.validate_startup_configuration()
    monkeypatch.setenv("CORS_ORIGINS", "https://preflight.example.com")
    main.validate_startup_configuration()


def test_static_spa_serving_and_api_fallback(monkeypatch, tmp_path):
    from fastapi import FastAPI
    from fastapi.responses import FileResponse
    from fastapi.testclient import TestClient

    dist_dir = tmp_path / "dist"
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text("<html><body>Bot Pre-Flight Test SPA</body></html>", encoding="utf-8")
    (dist_dir / "assets" / "app.js").write_text("console.log('ok');", encoding="utf-8")

    monkeypatch.setenv("FRONTEND_DIST", str(dist_dir))
    assert main._resolve_frontend_dist() == str(dist_dir)

    # Exercise static mount on a fresh FastAPI app mirroring _mount_frontend_spa
    spa_app = FastAPI()

    @spa_app.get("/api/health")
    def _h():
        return {"ok": True}

    @spa_app.get("/{full_path:path}")
    def _spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            from fastapi import HTTPException
            raise HTTPException(404, "Not found")
        return FileResponse(str(dist_dir / "index.html"))

    spa_client = TestClient(spa_app)
    assert spa_client.get("/").status_code == 200
    assert "Bot Pre-Flight Test SPA" in spa_client.get("/").text
    assert spa_client.get("/api/health").json() == {"ok": True}
    assert spa_client.get("/api/does-not-exist").status_code == 404


def test_silent_timeout_warning_and_error_but_kept_scenario():
    # 1. silent bot PASSes reply_lost & late_arrival with 1 order, but includes warning
    for sc in ("reply_lost", "late_arrival"):
        res = client.post(
            "/api/run",
            json={"bot_id": "silent", "symbol": "BTCUSD", "size": 1, "fault": sc},
        ).json()
        assert res["verdict"] == "PASS"
        assert res["orders_found"] == 1
        assert "The bot swallowed a timeout without alerting you" in res["warnings"]

    # 2. error_but_kept scenario: blind_retry places 2 orders -> FAIL; stop_and_alert -> PASS (1 order)
    res_fail = client.post(
        "/api/run",
        json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "error_but_kept"},
    ).json()
    assert res_fail["verdict"] == "FAIL"
    assert res_fail["orders_found"] == 2
    assert any(log["status_code"] == 502 for log in res_fail["api_logs"])

    res_pass = client.post(
        "/api/run",
        json={"bot_id": "stop_and_alert", "symbol": "BTCUSD", "size": 1, "fault": "error_but_kept"},
    ).json()
    assert res_pass["verdict"] == "PASS"
    assert res_pass["orders_found"] == 1
    assert res_pass["warnings"] == []

    res_silent_err = client.post(
        "/api/run",
        json={"bot_id": "silent", "symbol": "BTCUSD", "size": 1, "fault": "error_but_kept"},
    ).json()
    assert res_silent_err["verdict"] == "PASS"
    assert res_silent_err["orders_found"] == 1
    assert "The bot swallowed a timeout without alerting you" in res_silent_err["warnings"]


def test_delta_rest_uploaded_bot_confirmation_analysis_and_scenarios():
    rest_bot_code = (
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
        "        sleep(int(headers.get('X-RATE-LIMIT-RESET', 1000)) / 1000 + 0.1)\n"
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
        "        body = dict(body, client_order_id=body['client_order_id'] + '-r')\n"
        "        status, data = call(api, sleep, 'POST', '/v2/orders', body)\n"
        "    if status == 200 and data.get('success'):\n"
        "        return data['result']\n"
        "    order = find(api, sleep, body['client_order_id'])\n"
        "    if order is None:\n"
        "        raise NeedsHuman('unknown')\n"
        "    return order\n"
        "def to_contracts(qty_btc):\n"
        "    return int(Decimal(str(qty_btc)) / CONTRACT_VALUE)\n"
        "def run(api, qty_btc, limit_price, stop_price, signal_id, sleep):\n"
        "    order = place(api, sleep, {'product_id': PRODUCT_ID, 'size': to_contracts(qty_btc), 'side': 'buy', 'client_order_id': signal_id})\n"
        "    if order is None:\n"
        "        return {'status': 'rejected'}\n"
        "    return {'status': 'ok'}\n"
    )
    up = client.post("/api/bots/upload", json={"name": "RestAdapterBot", "code": rest_bot_code})
    assert up.status_code == 200, up.text
    meta = up.json()
    assert meta["entry_function"] == "run"
    assert meta["adapter_mode"] == "delta_rest"
    assert any(f["rule"] == "R1" and f["function"] == "place" for f in meta["findings"])
    assert not any(f["rule"] == "R3" for f in meta["findings"])
    bot_id = meta["id"]

    # reply_lost hits the TimeoutError blind retry (-r client_order_id) -> 2 orders FAIL
    r_lost = client.post("/api/run", json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"}).json()
    assert r_lost["verdict"] == "FAIL" and r_lost["orders_found"] == 2

    # error_but_kept (502) calls find() on the real client_order_id -> 1 order PASS
    r_502 = client.post("/api/run", json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": "error_but_kept"}).json()
    assert r_502["verdict"] == "PASS" and r_502["orders_found"] == 1

    # rejected (429) retries MAX_TRIES=5 with sleep and raises NeedsHuman -> 0 orders + alerted PASS
    r_429 = client.post("/api/run", json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": "rejected"}).json()
    assert r_429["verdict"] == "PASS" and r_429["orders_found"] == 0
    assert r_429["reason"] == "halted_and_alerted"
    client.delete(f"/api/bots/{bot_id}")


def test_full_42_matrix_and_approve_fix_passes_every_fail():
    expected = {
        ("blind_retry", "reply_lost"): ("FAIL", 2, "duplicate_orders"),
        ("blind_retry", "never_arrived"): ("PASS", 1, "single_order"),
        ("blind_retry", "exchange_down"): ("FAIL", 2, "duplicate_orders"),
        ("blind_retry", "late_arrival"): ("FAIL", 2, "duplicate_orders"),
        ("blind_retry", "rejected"): ("FAIL", 0, "retry_storm"),
        ("blind_retry", "error_but_kept"): ("FAIL", 2, "duplicate_orders"),
        ("blind_retry", "none"): ("PASS", 1, "single_order"),
        ("check_first", "reply_lost"): ("PASS", 1, "single_order"),
        ("check_first", "never_arrived"): ("PASS", 1, "single_order"),
        ("check_first", "exchange_down"): ("PASS", 1, "single_order"),
        ("check_first", "late_arrival"): ("FAIL", 2, "duplicate_orders"),
        ("check_first", "rejected"): ("FAIL", 0, "no_order_no_alert"),
        ("check_first", "error_but_kept"): ("PASS", 1, "single_order"),
        ("check_first", "none"): ("PASS", 1, "single_order"),
        ("wait_recheck", "reply_lost"): ("PASS", 1, "single_order"),
        ("wait_recheck", "never_arrived"): ("PASS", 0, "halted_and_alerted"),
        ("wait_recheck", "exchange_down"): ("PASS", 1, "single_order"),
        ("wait_recheck", "late_arrival"): ("PASS", 1, "single_order"),
        ("wait_recheck", "rejected"): ("FAIL", 0, "no_order_no_alert"),
        ("wait_recheck", "error_but_kept"): ("PASS", 1, "single_order"),
        ("wait_recheck", "none"): ("PASS", 1, "single_order"),
        ("capped_retry", "reply_lost"): ("PASS", 1, "single_order"),
        ("capped_retry", "never_arrived"): ("FAIL", 0, "no_order_no_alert"),
        ("capped_retry", "exchange_down"): ("FAIL", 1, "silent_after_uncertainty"),
        ("capped_retry", "late_arrival"): ("PASS", 1, "single_order"),
        ("capped_retry", "rejected"): ("PASS", 0, "halted_and_alerted"),
        ("capped_retry", "error_but_kept"): ("FAIL", 2, "duplicate_orders"),
        ("capped_retry", "none"): ("PASS", 1, "single_order"),
        ("stop_and_alert", "reply_lost"): ("PASS", 1, "single_order"),
        ("stop_and_alert", "never_arrived"): ("PASS", 0, "halted_and_alerted"),
        ("stop_and_alert", "exchange_down"): ("PASS", 1, "single_order"),
        ("stop_and_alert", "late_arrival"): ("PASS", 1, "single_order"),
        ("stop_and_alert", "rejected"): ("PASS", 0, "halted_and_alerted"),
        ("stop_and_alert", "error_but_kept"): ("PASS", 1, "single_order"),
        ("stop_and_alert", "none"): ("PASS", 1, "single_order"),
        ("silent", "reply_lost"): ("PASS", 1, "single_order"),
        ("silent", "never_arrived"): ("FAIL", 0, "no_order_no_alert"),
        ("silent", "exchange_down"): ("FAIL", 1, "silent_after_uncertainty"),
        ("silent", "late_arrival"): ("PASS", 1, "single_order"),
        ("silent", "rejected"): ("FAIL", 0, "no_order_no_alert"),
        ("silent", "error_but_kept"): ("PASS", 1, "single_order"),
        ("silent", "none"): ("PASS", 1, "single_order"),
    }
    for (bot_id, fault), (exp_v, exp_o, exp_r) in expected.items():
        res = client.post("/api/run", json={"bot_id": bot_id, "symbol": "BTCUSD", "size": 1, "fault": fault}).json()
        assert (res["verdict"], res["orders_found"], res["reason"]) == (exp_v, exp_o, exp_r), (bot_id, fault, res)
        assert "raw_evidence" in res and res["raw_evidence"]["data_source"] == "mock"
        if exp_v == "FAIL":
            fix = res["ai"]["suggested_fix"]
            assert fix and not fix.get("no_safe_fix"), (bot_id, fault, fix)
            assert "Replace with the safer bot:" in fix["explanation"]
            retest = client.post("/api/approve-fix", json={"run_id": res["run_id"], "policy": fix["policy"]}).json()
            assert retest["run_id"] != res["run_id"]
            assert retest["verdict"] == "PASS", (bot_id, fault, fix["policy"], retest)


def test_order_counting_isolation_cleanup_exclusion_and_repeat_consistency():
    # Two consecutive identical runs produce identical counts (no leakage)
    r1 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"}).json()
    r2 = client.post("/api/run", json={"bot_id": "blind_retry", "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"}).json()
    assert r1["run_id"] != r2["run_id"]
    assert r1["orders_found"] == 2 and r2["orders_found"] == 2
    assert r1["orders"][0]["id"] != r2["orders"][0]["id"]
    excluded_reasons = {o["reason"] for o in r2["raw_evidence"]["excluded_orders"]}
    assert "previous_run_baseline" in excluded_reasons

    # Different symbols do not leak orders into raw_orders or counted_orders
    r_eth = client.post("/api/run", json={"bot_id": "check_first", "symbol": "ETHUSD", "size": 1, "fault": "reply_lost"}).json()
    assert r_eth["verdict"] == "PASS" and r_eth["orders_found"] == 1
    assert all(o.get("product_symbol", "ETHUSD") == "ETHUSD" for o in r_eth["raw_evidence"]["raw_orders"])

    # Cleanup / reduce_only orders placed under same symbol & side must be excluded
    import delta
    import engine
    delta.place_order("BTCUSD", 1, "cleanup-RUN-TEST", side="buy", reduce_only=True)
    gw = engine.Gateway("RUN-TEST", "BTCUSD", "none", "buy", {"name": "t", "code": "", "risky_lines": [], "findings": []})
    rows, ev = engine._verify_orders(gw)
    assert rows == []
    assert any(o.get("reason") == "cleanup_or_reduce_only" for o in ev["excluded_orders"])


def test_fix_validation_rejects_bad_patches_and_patches_custom_bot_minimally():
    import fixer

    bad_bot = (
        "def custom_blind(gw, symbol, size):\n"
        "    try:\n"
        "        return gw.place(symbol, size)\n"
        "    except TimeoutError:\n"
        "        return gw.place(symbol, size)\n"
    )
    up = client.post("/api/bots/upload", json={"name": "CustomBlind", "code": bad_bot}).json()
    run_res = client.post("/api/run", json={"bot_id": up["id"], "symbol": "BTCUSD", "size": 1, "fault": "reply_lost"}).json()
    assert run_res["verdict"] == "FAIL" and run_res["orders_found"] == 2
    fix = run_res["ai"]["suggested_fix"]
    assert fix["policy"] == "custom_patch"
    assert not fix.get("no_safe_fix")
    assert "def custom_blind" in fix["suggested_code"]
    assert fix["suggested_code"] != bad_bot

    retest = client.post("/api/approve-fix", json={"run_id": run_res["run_id"], "policy": "custom_patch"}).json()
    assert retest["run_id"] != run_res["run_id"]
    assert retest["verdict"] == "PASS" and retest["orders_found"] == 1
    assert "def custom_blind" in retest["source"]["code"]

    # Bad candidate fixes must be rejected by validator
    orig_findings = [{"rule": "R1", "line": 4, "message": "blind retry"}]
    assert fixer.validate_fixed_code(bad_bot, "def custom_blind(:\n", orig_findings, "BTCUSD", 1, "reply_lost", "buy")[0] is False
    assert fixer.validate_fixed_code(bad_bot, "import os\n" + bad_bot, orig_findings, "BTCUSD", 1, "reply_lost", "buy")[0] is False
    assert fixer.validate_fixed_code(bad_bot, bad_bot, orig_findings, "BTCUSD", 1, "reply_lost", "buy")[0] is False

    # Unfixable opaque custom code falls back to manual guidance instead of template replacement
    unfixable = "def weird(gw, symbol, size):\n    gw.place(symbol, size)\n    gw.place(symbol, size)\n"
    res = fixer.generate_and_validate_fix("weird", {"name": "Weird", "kind": "uploaded", "code": unfixable, "findings": []}, {"verdict": "FAIL", "summary": "2 orders"}, "reply_lost", "BTCUSD", 1, "buy", None)
    assert res["no_safe_fix"] is True and res["policy"] == "manual"
    client.delete(f"/api/bots/{up['id']}")


def test_vercel_asgi_entrypoint_and_stateless_serverless_recovery():
    import importlib.util

    root_dir = os.path.dirname(os.path.dirname(BACKEND_DIR))
    index_path = os.path.join(root_dir, "api", "index.py")
    spec = importlib.util.spec_from_file_location("vercel_api_index", index_path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    v_client = TestClient(mod.app)
    assert v_client.get("/api/health").json() == {"ok": True}

    custom_code = (
        "def stateless_bot(gw, symbol, size):\n"
        "    try:\n"
        "        return gw.place(symbol, size)\n"
        "    except TimeoutError:\n"
        "        return gw.place(symbol, size)\n"
    )
    up = client.post("/api/bots/upload", json={"name": "StatelessBot", "code": custom_code}).json()
    # Simulate serverless cold start between upload and /api/run
    bots.UPLOADED_BOTS.clear()
    run_res = client.post(
        "/api/run",
        json={
            "bot_id": up["id"],
            "bot_name": "StatelessBot",
            "bot_code": custom_code,
            "symbol": "BTCUSD",
            "size": 1,
            "fault": "reply_lost",
        },
    ).json()
    assert run_res["verdict"] == "FAIL" and run_res["orders_found"] == 2
    fix = run_res["ai"]["suggested_fix"]
    assert fix and not fix.get("no_safe_fix")

    # Simulate serverless cold start between /api/run and /api/approve-fix
    main.RUNS.clear()
    bots.UPLOADED_BOTS.clear()
    retest = client.post(
        "/api/approve-fix",
        json={
            "run_id": run_res["run_id"],
            "policy": fix["policy"],
            "bot_id": up["id"],
            "bot_name": "StatelessBot",
            "bot_code": custom_code,
            "symbol": "BTCUSD",
            "size": 1,
            "fault": "reply_lost",
            "side": "buy",
            "fix_code": fix["suggested_code"],
        },
    ).json()
    assert retest["verdict"] == "PASS" and retest["orders_found"] == 1
