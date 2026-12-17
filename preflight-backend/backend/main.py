import os
import threading
import time
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

import ai
import analysis
import bots
import delta
import engine
import precheck

MAX_SIZE = int(os.getenv("MAX_SIZE", "10"))
CONTRACTS = [c.strip() for c in os.getenv("CONTRACTS", "BTCUSD,ETHUSD").split(",") if c.strip()]


def _min_gap() -> float:
    return max(0.0, float(os.getenv("MIN_GAP", "3.0")))


app = FastAPI(title="Bot Pre-Flight Test")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "*").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)
run_lock, last_call, RUNS = threading.Lock(), {}, {}


class RunReq(BaseModel):
    bot_id: str
    symbol: str
    size: float
    fault: str
    side: str = "buy"


class FixReq(BaseModel):
    run_id: str
    policy: str = ""


class AnalyzeReq(BaseModel):
    bot_id: str


class UploadBotReq(BaseModel):
    name: str
    code: str


class CompareReq(BaseModel):
    bot_a_id: str
    bot_b_id: str | None = None
    symbol: str
    size: float
    scenario_ids: list[str] | None = None


def blocked(msg: str, checks: list[dict] | None = None):
    return {
        "run_id": None,
        "block_reason": msg,
        "checks": checks or [],
        "ai": None,
        "events": [],
        "api_logs": [],
        "console_logs": [],
        "errors": [],
        "findings": [],
        "verdict": None,
        "reason": "blocked",
        "orders_found": None,
        "expected_orders": 1,
        "orders": [],
    }


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/config")
def config():
    try:
        cs = [
            {
                "symbol": s,
                "contract_value": delta.product(s)["contract_value"],
                "tick_size": delta.product(s)["tick_size"],
            }
            for s in CONTRACTS
        ]
    except delta.DeltaError as e:
        raise HTTPException(502, str(e))
    return {
        "mode": "mock" if delta.is_mock() else "demo",
        "environment": "Delta Trade CSV Replay" if delta.is_csv_mode() else ("Simulated Exchange" if delta.is_mock() else "Delta Demo"),
        "ai_configured": ai.configured(),
        "max_size": MAX_SIZE,
        "bots": bots.list_selectable_bots(),
        "faults": [{"id": k, "name": v} for k, v in engine.FAULTS.items()] + [{"id": "auto", "name": "Let AI choose"}],
        "scenarios": list(engine.SCENARIOS.values()),
        "contracts": cs,
    }


@app.get("/api/price/{symbol}")
def price(symbol: str):
    if symbol not in CONTRACTS:
        raise HTTPException(404, "Unknown contract")
    try:
        return {"symbol": symbol, "mark_price": delta.mark_price(symbol)}
    except delta.DeltaError as e:
        raise HTTPException(502, str(e))


@app.get("/api/bot/{bot_id}")
def get_bot(bot_id: str):
    if not bots.bot_exists(bot_id):
        raise HTTPException(404, "Unknown bot")
    return bots.get_bot(bot_id)


@app.post("/api/analyze")
def analyze_bot(req: AnalyzeReq):
    if not bots.bot_exists(req.bot_id):
        raise HTTPException(404, "Unknown bot")
    code = bots._source(req.bot_id)
    res = analysis.analyze_source(code)
    return {
        "bot_id": req.bot_id,
        "findings": res["findings"],
        "recommended_tests": res["recommended_tests"],
        "risky_lines": res["risky_lines"],
        "limits": res["limits"],
    }


@app.post("/api/bots/upload")
def upload_bot(req: UploadBotReq):
    try:
        return bots.register_uploaded_bot(req.name, req.code)
    except ValueError as e:
        raise HTTPException(400, str(e))


def _execute_single(
    bot_id: str,
    symbol: str,
    size: int,
    fault: str,
    side: str = "buy",
    checks: list[dict] | None = None,
    bot_b_id: str | None = None,
) -> dict:
    bot_meta = bots.get_bot(bot_id)
    code = bot_meta["code"]
    recommended = bot_meta.get("recommended_tests") or []
    pick_reason = ""

    if fault == "auto":
        fault, pick_reason = ai.pick_fault(code, recommended)
    fault = engine.normalize_fault(fault)

    result = engine.run_test(bot_id, symbol, size, fault, side=side)
    ai_res = ai.analyze(code, bot_meta["findings"], result, fault, bot_id)

    fix = None
    if result["verdict"] == "FAIL" or bot_meta["findings"]:
        policy = (ai_res or {}).get("suggested_policy") or ai.default_policy_for(fault, bot_id)
        if not bots.bot_exists(policy) or policy == bot_id:
            policy = ai.default_policy_for(fault, bot_id)
        fix = {
            "policy": policy,
            "diff": bots.diff(bot_id, policy),
            "suggested_code": bots._source(policy),
            "changes": bots.build_change_explanations(bot_id, policy),
            "explanation": (ai_res or {}).get("fix_explanation")
            or f"Switch to '{bots.get_bot(policy)['name']}' pattern to handle '{fault}' safely.",
        }

    a = ai_res or {}
    result.update(
        block_reason=None,
        checks=checks or [],
        bot_id=bot_id,
        bot_b_id=bot_b_id,
        fault=fault,
        findings=bot_meta["findings"],
        source={
            "filename": f"{bot_meta['name']}.py",
            "code": code,
            "risky_lines": bot_meta["risky_lines"],
        },
        ai={
            "available": bool(ai_res),
            "test_reason": a.get("test_reason") or pick_reason or engine.FAULTS.get(fault, fault),
            "risk_found": a.get("risk_found") or (bot_meta["findings"][0]["message"] if bot_meta["findings"] else "none"),
            "explanation": a.get("explanation") or result.get("summary", ""),
            "suggested_fix": fix,
        },
    )
    RUNS[result["run_id"]] = {"bot_id": bot_id, "symbol": symbol, "size": size, "fault": fault, "side": side}
    return result


@app.post("/api/run")
def run(req: RunReq, request: Request):
    checks, block_msg = precheck.run_prechecks(req.symbol, req.size, req.side, CONTRACTS, MAX_SIZE)
    if block_msg:
        return blocked(block_msg, checks=checks)

    fault_norm = engine.normalize_fault(req.fault)
    if not bots.bot_exists(req.bot_id) or fault_norm not in {*engine.SCENARIOS, "auto"}:
        return blocked("Unknown bot or failure scenario.", checks=checks)

    size = int(req.size)
    side = req.side.strip().lower()

    ip = request.client.host if request.client else "x"
    gap = _min_gap()
    if gap > 0 and (time.time() - last_call.get(ip, 0) < gap):
        raise HTTPException(429, "Wait a few seconds between runs.")
    last_call[ip] = time.time()

    if not run_lock.acquire(timeout=60):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        return _execute_single(req.bot_id, req.symbol, size, req.fault, side=side, checks=checks)
    finally:
        run_lock.release()


@app.post("/api/approve-fix")
def approve(req: FixReq, request: Request):
    p = RUNS.get(req.run_id)
    if not p:
        return blocked("That run was not found. Run the test again first.")
    target_policy = req.policy or ai.default_policy_for(p["fault"], p["bot_id"])
    if not bots.bot_exists(target_policy) or target_policy == p["bot_id"]:
        return blocked("Unknown or invalid fix policy.")

    checks, block_msg = precheck.run_prechecks(p["symbol"], p["size"], p.get("side", "buy"), CONTRACTS, MAX_SIZE)
    if block_msg:
        return blocked(block_msg, checks=checks)

    if not run_lock.acquire(timeout=60):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        bot_b_id = bots.create_bot_b_version(p["bot_id"], target_policy)
        res = _execute_single(
            bot_b_id,
            p["symbol"],
            p["size"],
            p["fault"],
            side=p.get("side", "buy"),
            checks=checks,
            bot_b_id=bot_b_id,
        )
        res["approved_from_run_id"] = req.run_id
        res["original_bot_id"] = p["bot_id"]
        res["applied_policy"] = target_policy
        return res
    finally:
        run_lock.release()


@app.post("/api/compare")
def compare(req: CompareReq):
    if not bots.bot_exists(req.bot_a_id) or req.symbol not in CONTRACTS:
        raise HTTPException(400, "Unknown Bot A or contract.")
    if not float(req.size).is_integer() or not 1 <= req.size <= MAX_SIZE:
        raise HTTPException(400, f"Size must be a whole integer between 1 and {MAX_SIZE}.")
    size = int(req.size)

    bot_b_id = req.bot_b_id
    if not bot_b_id or not bots.bot_exists(bot_b_id):
        bot_b_id = bots.create_bot_b_version(req.bot_a_id, "safe_preflight")

    scenario_ids = req.scenario_ids or [
        "reply_lost",
        "never_arrived",
        "exchange_down",
        "late_arrival",
        "rejected",
    ]
    scenario_ids = [engine.normalize_fault(s) for s in scenario_ids if engine.normalize_fault(s) in engine.SCENARIOS]

    if not run_lock.acquire(timeout=90):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        bot_a_meta = bots.get_bot(req.bot_a_id)
        bot_b_meta = bots.get_bot(bot_b_id)

        comparisons = []
        for sid in scenario_ids:
            run_a = engine.run_test(req.bot_a_id, req.symbol, size, sid)
            run_b = engine.run_test(bot_b_id, req.symbol, size, sid)
            comparisons.append({
                "scenario_id": sid,
                "scenario_name": engine.SCENARIOS[sid]["name"],
                "bot_a_run": run_a,
                "bot_b_run": run_b,
            })

        def _status_for(bot_key: str, sid: str) -> str:
            match = next((c for c in comparisons if c["scenario_id"] == sid), None)
            if not match:
                return "Not tested"
            return match[bot_key]["verdict"]

        a_dups = sum(max(0, (c["bot_a_run"]["orders_found"] or 0) - 1) for c in comparisons)
        b_dups = sum(max(0, (c["bot_b_run"]["orders_found"] or 0) - 1) for c in comparisons)
        a_pass = sum(1 for c in comparisons if c["bot_a_run"]["verdict"] == "PASS")
        b_pass = sum(1 for c in comparisons if c["bot_b_run"]["verdict"] == "PASS")
        a_fail = sum(1 for c in comparisons if c["bot_a_run"]["verdict"] == "FAIL")
        b_fail = sum(1 for c in comparisons if c["bot_b_run"]["verdict"] == "FAIL")
        a_dur = sum(c["bot_a_run"]["duration_ms"] for c in comparisons)
        b_dur = sum(c["bot_b_run"]["duration_ms"] for c in comparisons)

        metrics = [
            {"metric": "Duplicate orders", "bot_a": str(a_dups), "bot_b": str(b_dups)},
            {"metric": "Lost confirmation handling", "bot_a": _status_for("bot_a_run", "reply_lost"), "bot_b": _status_for("bot_b_run", "reply_lost")},
            {"metric": "Request never arrived handling", "bot_a": _status_for("bot_a_run", "never_arrived"), "bot_b": _status_for("bot_b_run", "never_arrived")},
            {"metric": "Unknown order status handling", "bot_a": _status_for("bot_a_run", "exchange_down"), "bot_b": _status_for("bot_b_run", "exchange_down")},
            {"metric": "Late arrival handling", "bot_a": _status_for("bot_a_run", "late_arrival"), "bot_b": _status_for("bot_b_run", "late_arrival")},
            {"metric": "Rate-limit handling", "bot_a": _status_for("bot_a_run", "rejected"), "bot_b": _status_for("bot_b_run", "rejected")},
            {"metric": "Total tests passed", "bot_a": f"{a_pass} / {len(comparisons)}", "bot_b": f"{b_pass} / {len(comparisons)}"},
            {"metric": "Total tests failed", "bot_a": f"{a_fail} / {len(comparisons)}", "bot_b": f"{b_fail} / {len(comparisons)}"},
            {"metric": "Execution duration", "bot_a": f"{a_dur} ms", "bot_b": f"{b_dur} ms"},
        ]

        return {
            "bot_a": bot_a_meta,
            "bot_b": bot_b_meta,
            "diff": bots.diff(req.bot_a_id, bot_b_id),
            "changes": bots.build_change_explanations(req.bot_a_id, bot_b_id),
            "scenarios": comparisons,
            "metrics": metrics,
            "verdict": {
                "bot_a_label": "ORIGINAL BOT — Issues detected." if a_fail > 0 else "ORIGINAL BOT — Passed tested scenarios.",
                "bot_b_label": "CORRECTED BOT — Supported tests passed." if b_fail == 0 and b_pass == len(comparisons) else f"CORRECTED BOT — {b_pass}/{len(comparisons)} tests passed.",
                "improved_summary": f"Duplicate orders dropped from {a_dups} to {b_dups}; passed scenarios improved from {a_pass}/{len(comparisons)} to {b_pass}/{len(comparisons)}.",
                "disclaimer": "Passing the supported pre-flight tests reduces known order-handling failures, but is not a guarantee of safe live trading.",
            },
        }
    finally:
        run_lock.release()
