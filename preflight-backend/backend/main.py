from collections import OrderedDict
import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import ai
import analysis
import bots
import delta
import engine
import fixer
import precheck

MAX_SIZE = int(os.getenv("MAX_SIZE", "10"))
CONTRACTS = [c.strip() for c in os.getenv("CONTRACTS", "BTCUSD,ETHUSD").split(",") if c.strip()]


def _min_gap() -> float:
    return max(0.0, float(os.getenv("MIN_GAP", "3.0")))


logger = logging.getLogger("preflight")


def data_source_mode() -> str:
    if delta.is_mock():
        return "mock"
    if delta.is_csv_mode():
        return "csv"
    return "demo"


def is_judging_mode() -> bool:
    return os.getenv("JUDGING", "").strip() == "1"


def _max_upload_bytes() -> int:
    return max(64, int(os.getenv("MAX_UPLOAD_BYTES", str(20 * 1024))))


def _max_uploads_per_ip() -> int:
    return max(1, int(os.getenv("MAX_UPLOADS_PER_IP", "100")))


def _max_stored_runs() -> int:
    return max(10, int(os.getenv("MAX_STORED_RUNS", "200")))


def _cors_origins() -> list[str]:
    return [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()]


def validate_startup_configuration() -> None:
    ds = data_source_mode()
    if ds == "mock":
        logger.warning("Running in MOCK mode (DELTA_MOCK=1): exchange orders and prices are simulated in memory.")
    elif ds == "csv":
        logger.warning("Running in CSV REPLAY mode (DELTA_CSV_DIR): market prices come from CSV files and orders are simulated locally.")
    if is_judging_mode():
        if ds in ("mock", "csv"):
            raise RuntimeError(
                f"JUDGING=1 forbids starting in '{ds}' mode. Set DELTA_MOCK=0, clear DELTA_CSV_DIR, and configure real Delta Demo keys."
            )
        if "*" in _cors_origins():
            raise RuntimeError(
                "JUDGING=1 forbids wildcard CORS_ORIGINS='*'. Set CORS_ORIGINS to the exact deployed frontend URL."
            )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    validate_startup_configuration()
    yield


app = FastAPI(title="Bot Pre-Flight Test", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_methods=["*"],
    allow_headers=["*"],
)
run_lock = threading.Lock()
last_call: dict[str, float] = {}
RUNS: OrderedDict[str, dict] = OrderedDict()
SUITES: OrderedDict[str, dict] = OrderedDict()


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "x"


def _enforce_rate_limit(request: Request) -> None:
    ip = _client_ip(request)
    gap = _min_gap()
    now = time.time()
    if gap > 0 and (now - last_call.get(ip, 0.0) < gap):
        raise HTTPException(429, "Wait a few seconds between requests.")
    last_call[ip] = now


def _store_run(run_id: str, meta: dict) -> None:
    if run_id in RUNS:
        RUNS.move_to_end(run_id)
    RUNS[run_id] = meta
    cap = _max_stored_runs()
    while len(RUNS) > cap:
        RUNS.popitem(last=False)


def _store_suite(suite_id: str, meta: dict) -> None:
    if suite_id in SUITES:
        SUITES.move_to_end(suite_id)
    SUITES[suite_id] = meta
    cap = _max_stored_runs()
    while len(SUITES) > cap:
        SUITES.popitem(last=False)


class RunReq(BaseModel):
    bot_id: str
    symbol: str
    size: float
    fault: str
    side: str = "buy"
    seed: int | None = None
    bot_name: str | None = None
    bot_code: str | None = None


class SuiteRunReq(BaseModel):
    bot_id: str
    symbol: str = "BTCUSD"
    size: float = 1
    side: str = "buy"
    seed: int | None = None
    bot_name: str | None = None
    bot_code: str | None = None


class AiExplainReq(BaseModel):
    bot_id: str
    run_id: str | None = None
    suite_id: str | None = None
    fault: str | None = None
    symbol: str = "BTCUSD"
    size: float = 1
    side: str = "buy"
    seed: int | None = None
    bot_name: str | None = None
    bot_code: str | None = None


class ApproveSuiteFixReq(BaseModel):
    suite_id: str
    policy: str = ""
    bot_id: str | None = None
    bot_name: str | None = None
    bot_code: str | None = None
    symbol: str = "BTCUSD"
    size: float = 1
    side: str = "buy"
    seed: int | None = None
    fix_code: str | None = None


class FixReq(BaseModel):
    run_id: str
    policy: str = ""
    bot_id: str | None = None
    bot_name: str | None = None
    bot_code: str | None = None
    symbol: str | None = None
    size: float | None = None
    fault: str | None = None
    side: str | None = None
    fix_code: str | None = None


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
    ds = data_source_mode()
    return {
        "mode": "mock" if delta.is_mock() else "demo",
        "data_source": ds,
        "environment": "Delta Trade CSV Replay" if ds == "csv" else ("Simulated Exchange" if ds == "mock" else "Delta Demo"),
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
def upload_bot(req: UploadBotReq, request: Request):
    _enforce_rate_limit(request)
    code_bytes = len(req.code.encode("utf-8", errors="replace"))
    max_bytes = _max_upload_bytes()
    if code_bytes > max_bytes:
        raise HTTPException(400, f"Bot code is too large ({code_bytes} bytes). Maximum allowed is {max_bytes} bytes.")
    ip = _client_ip(request)
    if bots.count_uploads_for_owner(ip) >= _max_uploads_per_ip():
        if ip in ("127.0.0.1", "::1", "localhost") and not is_judging_mode():
            bots.evict_oldest_upload_for_owner(ip)
        else:
            raise HTTPException(429, "Too many uploaded bots for this session. Delete an uploaded bot first.")
    try:
        return bots.register_uploaded_bot(req.name, req.code, owner_ip=ip)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/bots/{bot_id}")
def delete_bot(bot_id: str):
    if bot_id in bots.BOTS:
        raise HTTPException(400, "Built-in sample bots cannot be deleted.")
    if not bots.delete_uploaded_bot(bot_id):
        raise HTTPException(404, "Uploaded bot not found.")
    return {"ok": True, "deleted_id": bot_id}


def _execute_single(
    bot_id: str,
    symbol: str,
    size: int,
    fault: str,
    side: str = "buy",
    checks: list[dict] | None = None,
    bot_b_id: str | None = None,
    seed: int | None = None,
) -> dict:
    bot_meta = bots.get_bot(bot_id)
    code = bot_meta["code"]
    recommended = bot_meta.get("recommended_tests") or []
    pick_reason = ""

    if fault == "auto":
        # Deterministic local pick (do not send user code to AI automatically)
        fault = next((s for s in recommended if s in engine.SCENARIOS), "reply_lost")
        pick_reason = f"Selected '{fault}' from static code scan findings."
    fault = engine.normalize_fault(fault)

    result = engine.run_test(bot_id, symbol, size, fault, side=side, seed=seed)
    det_ai = ai.deterministic_explain(bot_meta["findings"], result, fault)

    fix = fixer.generate_and_validate_fix(
        bot_id=bot_id,
        bot_meta=bot_meta,
        result=result,
        fault=fault,
        symbol=symbol,
        size=size,
        side=side,
        ai_res=None,
    )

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
            "available": ai.configured(),
            "ai_unavailable": not ai.configured(),
            "ran_live_ai": False,
            "test_reason": det_ai.get("test_reason") or pick_reason or engine.FAULTS.get(fault, fault),
            "risk_found": det_ai.get("risk_found") or (bot_meta["findings"][0]["message"] if bot_meta["findings"] else "none"),
            "explanation": det_ai.get("explanation") or result.get("summary", ""),
            "suggested_fix": fix,
        },
    )
    _store_run(
        result["run_id"],
        {
            "bot_id": bot_id,
            "symbol": symbol,
            "size": size,
            "fault": fault,
            "side": side,
            "seed": seed,
            "fix_policy": (fix or {}).get("policy"),
            "fix_code": (fix or {}).get("suggested_code") if fix and not fix.get("no_safe_fix") else None,
        },
    )
    return result


@app.post("/api/run")
def run(req: RunReq, request: Request):
    checks, block_msg = precheck.run_prechecks(req.symbol, req.size, req.side, CONTRACTS, MAX_SIZE)
    if block_msg:
        return blocked(block_msg, checks=checks)

    ip = _client_ip(request)
    if not bots.bot_exists(req.bot_id) and req.bot_code:
        code_bytes = len(req.bot_code.encode("utf-8", errors="replace"))
        if code_bytes <= _max_upload_bytes():
            try:
                bots.restore_uploaded_bot(req.bot_id, req.bot_name or "Uploaded bot", req.bot_code, owner_ip=ip)
            except ValueError as e:
                return blocked(str(e), checks=checks)

    fault_norm = engine.normalize_fault(req.fault)
    if not bots.bot_exists(req.bot_id) or fault_norm not in {*engine.SCENARIOS, "auto"}:
        return blocked("Unknown bot or failure scenario.", checks=checks)

    size = int(req.size)
    side = req.side.strip().lower()

    _enforce_rate_limit(request)

    if not run_lock.acquire(timeout=60):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        return _execute_single(req.bot_id, req.symbol, size, req.fault, side=side, checks=checks, seed=req.seed)
    finally:
        run_lock.release()


def _build_suite_payload(
    bot_id: str,
    symbol: str,
    size: int,
    side: str,
    seed: int | None,
    checks: list[dict],
    bot_b_id: str | None = None,
) -> dict:
    bot_meta = bots.get_bot(bot_id)
    results = [
        _execute_single(bot_id, symbol, size, sid, side=side, checks=checks, bot_b_id=bot_b_id, seed=seed)
        for sid in engine.CORE_FIVE_SCENARIOS
    ]
    overall = engine.compute_overall_verdict(results)
    safe_cnt = sum(1 for r in results if r.get("verdict") == "SAFE")
    lucky_cnt = sum(1 for r in results if r.get("verdict") == "LUCKY")
    failed_cnt = sum(1 for r in results if r.get("verdict") in ("FAILED", "CANT_CHECK", None))
    total_dups = sum(int(r.get("duplicates") or 0) for r in results)
    total_extra_usd = round(sum(float(r.get("extra_exposure_usd") or 0.0) for r in results), 2)
    suite_id = f"SUITE-{results[0]['seed'] if results else 42}"

    suite_fix = None
    if overall != "Safe in tested scenarios" or bot_meta["findings"]:
        suite_fix = fixer.generate_suite_fix(
            bot_id=bot_id,
            bot_meta=bot_meta,
            suite_results=results,
            symbol=symbol,
            size=size,
            side=side,
            seed=seed or 42,
        )

    payload = {
        "suite_id": suite_id,
        "block_reason": None,
        "checks": checks,
        "bot_id": bot_id,
        "bot_b_id": bot_b_id,
        "bot_name": bot_meta["name"],
        "bot_version": bot_meta["version"],
        "instrument": symbol,
        "size": size,
        "side": side,
        "seed": seed if seed is not None else 42,
        "environment": results[0]["environment"] if results else "Simulated Exchange",
        "overall_verdict": overall,
        "scorecard": {
            "tests_total": len(results),
            "safe_count": safe_cnt,
            "lucky_count": lucky_cnt,
            "failed_count": failed_cnt,
            "total_duplicates": total_dups,
            "total_extra_exposure_usd": total_extra_usd,
        },
        "findings": bot_meta["findings"],
        "source": {
            "filename": f"{bot_meta['name']}.py",
            "code": bot_meta["code"],
            "risky_lines": bot_meta["risky_lines"],
        },
        "scenarios": results,
        "suggested_fix": suite_fix,
        "ai": {
            "available": ai.configured(),
            "ai_unavailable": not ai.configured(),
            "ran_live_ai": False,
        },
    }
    _store_suite(
        suite_id,
        {
            "bot_id": bot_id,
            "symbol": symbol,
            "size": size,
            "side": side,
            "seed": seed,
            "suite_payload": payload,
            "fix_policy": (suite_fix or {}).get("policy"),
            "fix_code": (suite_fix or {}).get("suggested_code") if suite_fix and not suite_fix.get("no_safe_fix") else None,
        },
    )
    return payload


@app.post("/api/run-suite")
def run_suite(req: SuiteRunReq, request: Request):
    checks, block_msg = precheck.run_prechecks(req.symbol, req.size, req.side, CONTRACTS, MAX_SIZE)
    if block_msg:
        return blocked(block_msg, checks=checks)

    ip = _client_ip(request)
    if not bots.bot_exists(req.bot_id) and req.bot_code:
        code_bytes = len(req.bot_code.encode("utf-8", errors="replace"))
        if code_bytes <= _max_upload_bytes():
            try:
                bots.restore_uploaded_bot(req.bot_id, req.bot_name or "Uploaded bot", req.bot_code, owner_ip=ip)
            except ValueError as e:
                return blocked(str(e), checks=checks)

    if not bots.bot_exists(req.bot_id):
        return blocked("Unknown bot.", checks=checks)

    _enforce_rate_limit(request)
    size = int(req.size)
    side = req.side.strip().lower()

    if not run_lock.acquire(timeout=90):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        return _build_suite_payload(req.bot_id, req.symbol, size, side, req.seed, checks)
    finally:
        run_lock.release()


@app.post("/api/ai-explain")
def ai_explain(req: AiExplainReq, request: Request):
    """Explicitly run AI explanation & fix proposal ONLY when requested by the trader."""
    _enforce_rate_limit(request)
    ip = _client_ip(request)
    if not bots.bot_exists(req.bot_id) and req.bot_code:
        code_bytes = len(req.bot_code.encode("utf-8", errors="replace"))
        if code_bytes <= _max_upload_bytes():
            try:
                bots.restore_uploaded_bot(req.bot_id, req.bot_name or "Uploaded bot", req.bot_code, owner_ip=ip)
            except ValueError as e:
                raise HTTPException(400, str(e))
    if not bots.bot_exists(req.bot_id):
        raise HTTPException(404, "Bot not found.")

    bot_meta = bots.get_bot(req.bot_id)
    code = bot_meta["code"]
    findings = bot_meta["findings"]
    suite_entry = SUITES.get(req.suite_id) if req.suite_id else None
    suite_results = (suite_entry or {}).get("suite_payload", {}).get("scenarios", [])
    fault = engine.normalize_fault(req.fault or "reply_lost")
    sample_res = suite_results[0] if suite_results else engine.run_test(req.bot_id, req.symbol, int(req.size), fault, side=req.side, seed=req.seed)

    if not ai.configured():
        cached = ai.DEMO_CACHED_EXPLAIN.get(req.bot_id)
        det = cached or ai.deterministic_explain(findings, sample_res, fault)
        fix = fixer.generate_suite_fix(
            bot_id=req.bot_id,
            bot_meta=bot_meta,
            suite_results=suite_results or [sample_res],
            symbol=req.symbol,
            size=int(req.size),
            side=req.side,
            seed=req.seed or 42,
        )
        return {
            "ai_unavailable": True,
            "used_cached_demo": bool(cached),
            "message": "AI API key not configured. Showing static findings and sandbox-verified deterministic fix.",
            "explain": det,
            "suggested_fix": fix,
        }

    ai_res = ai.analyze(code, findings, sample_res, fault, req.bot_id)
    ai_patch = ai.propose_code_fix(code, findings, fault, sample_res.get("summary", ""))
    if ai_res is None and ai_patch is None:
        cached = ai.DEMO_CACHED_EXPLAIN.get(req.bot_id)
        det = cached or ai.deterministic_explain(findings, sample_res, fault)
        fix = fixer.generate_suite_fix(
            bot_id=req.bot_id,
            bot_meta=bot_meta,
            suite_results=suite_results or [sample_res],
            symbol=req.symbol,
            size=int(req.size),
            side=req.side,
            seed=req.seed or 42,
        )
        return {
            "ai_unavailable": True,
            "used_cached_demo": bool(cached),
            "message": "AI provider did not respond. Showing static findings and sandbox-verified fallback.",
            "explain": det,
            "suggested_fix": fix,
        }

    proposed_code = (ai_patch or {}).get("fixed_code")
    proposed_expl = (ai_patch or {}).get("explanation")
    fix = fixer.generate_suite_fix(
        bot_id=req.bot_id,
        bot_meta=bot_meta,
        suite_results=suite_results or [sample_res],
        symbol=req.symbol,
        size=int(req.size),
        side=req.side,
        seed=req.seed or 42,
        proposed_ai_code=proposed_code,
        proposed_ai_expl=proposed_expl,
    )
    return {
        "ai_unavailable": False,
        "used_cached_demo": False,
        "message": "AI explanation and sandbox-verified fix ready.",
        "explain": ai_res or ai.deterministic_explain(findings, sample_res, fault),
        "suggested_fix": fix,
    }


@app.post("/api/approve-fix-suite")
def approve_suite_fix(req: ApproveSuiteFixReq, request: Request):
    _enforce_rate_limit(request)
    s = SUITES.get(req.suite_id)
    if not s and req.bot_id:
        if not bots.bot_exists(req.bot_id) and req.bot_code:
            code_bytes = len(req.bot_code.encode("utf-8", errors="replace"))
            if code_bytes <= _max_upload_bytes():
                try:
                    bots.restore_uploaded_bot(req.bot_id, req.bot_name or "Uploaded bot", req.bot_code, owner_ip=_client_ip(request))
                except ValueError as e:
                    return blocked(str(e))
        if bots.bot_exists(req.bot_id):
            s = {
                "bot_id": req.bot_id,
                "symbol": req.symbol,
                "size": int(req.size),
                "side": req.side.strip().lower(),
                "seed": req.seed,
                "fix_policy": req.policy,
                "fix_code": req.fix_code,
            }
    if not s:
        return blocked("Suite run not found. Run the 5 failure tests first.")

    target_policy = (req.policy or s.get("fix_policy") or "safe_preflight").strip()
    if target_policy == "manual":
        return blocked("No verified automatic fix is available for this bot.")

    custom_code = None
    if target_policy == "custom_patch":
        custom_code = req.fix_code or s.get("fix_code")
        if not custom_code:
            return blocked("No validated custom patch is attached.")
        from sandbox import validate_safe_for_sandbox

        ok, err = validate_safe_for_sandbox(custom_code)
        if not ok:
            return blocked(err or "Proposed custom patch failed sandbox validation.")
    elif not bots.bot_exists(target_policy):
        return blocked("Unknown fix policy.")

    checks, block_msg = precheck.run_prechecks(s["symbol"], s["size"], s.get("side", "buy"), CONTRACTS, MAX_SIZE)
    if block_msg:
        return blocked(block_msg, checks=checks)

    if not run_lock.acquire(timeout=90):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        bot_b_id = bots.create_bot_b_version(s["bot_id"], target_policy, custom_code=custom_code)
        after_payload = _build_suite_payload(
            bot_b_id,
            s["symbol"],
            s["size"],
            s.get("side", "buy"),
            s.get("seed"),
            checks,
            bot_b_id=bot_b_id,
        )
        return {
            "approved_from_suite_id": req.suite_id,
            "original_bot_id": s["bot_id"],
            "applied_policy": target_policy,
            "before": s.get("suite_payload"),
            "after": after_payload,
            "diff": bots.diff(s["bot_id"], bot_b_id),
        }
    finally:
        run_lock.release()


@app.post("/api/approve-fix")
def approve(req: FixReq, request: Request):
    _enforce_rate_limit(request)
    p = RUNS.get(req.run_id)
    if not p:
        # Stateless fallback for serverless instances where original RUNS memory isn't shared
        if req.bot_id and req.symbol and req.size is not None and req.fault:
            if not bots.bot_exists(req.bot_id) and req.bot_code:
                code_bytes = len(req.bot_code.encode("utf-8", errors="replace"))
                if code_bytes <= _max_upload_bytes():
                    try:
                        bots.restore_uploaded_bot(req.bot_id, req.bot_name or "Uploaded bot", req.bot_code, owner_ip=_client_ip(request))
                    except ValueError as e:
                        return blocked(str(e))
            if bots.bot_exists(req.bot_id):
                p = {
                    "bot_id": req.bot_id,
                    "symbol": req.symbol,
                    "size": int(req.size),
                    "fault": engine.normalize_fault(req.fault),
                    "side": (req.side or "buy").strip().lower(),
                    "fix_policy": req.policy,
                    "fix_code": req.fix_code,
                }
        if not p:
            return blocked("That run was not found. Run the test again first.")
    requested_policy = (req.policy or p.get("fix_policy") or ai.default_policy_for(p["fault"], p["bot_id"])).strip()
    if requested_policy == "manual":
        return blocked("No safe automatic fix was available for this run.")

    custom_code = None
    if requested_policy == "custom_patch":
        custom_code = p.get("fix_code") or req.fix_code
        if not custom_code:
            return blocked("No validated custom patch is attached to this run.")
        from sandbox import validate_safe_for_sandbox

        ok, err = validate_safe_for_sandbox(custom_code)
        if not ok:
            return blocked(err or "Proposed custom patch failed sandbox validation.")
        target_policy = "custom_patch"
    else:
        target_policy = requested_policy
        if not bots.bot_exists(target_policy) or target_policy == p["bot_id"]:
            return blocked("Unknown or invalid fix policy.")

    checks, block_msg = precheck.run_prechecks(p["symbol"], p["size"], p.get("side", "buy"), CONTRACTS, MAX_SIZE)
    if block_msg:
        return blocked(block_msg, checks=checks)

    if not run_lock.acquire(timeout=60):
        raise HTTPException(429, "Another test is running. Try again in a moment.")
    try:
        bot_b_id = bots.create_bot_b_version(p["bot_id"], target_policy, custom_code=custom_code)
        res = _execute_single(
            bot_b_id,
            p["symbol"],
            p["size"],
            p["fault"],
            side=p.get("side", "buy"),
            checks=checks,
            bot_b_id=bot_b_id,
            seed=p.get("seed"),
        )
        res["approved_from_run_id"] = req.run_id
        res["original_bot_id"] = p["bot_id"]
        res["applied_policy"] = target_policy
        return res
    finally:
        run_lock.release()


@app.post("/api/compare")
def compare(req: CompareReq, request: Request):
    _enforce_rate_limit(request)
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
        a_pass = sum(1 for c in comparisons if c["bot_a_run"]["verdict"] in ("SAFE", "LUCKY"))
        b_pass = sum(1 for c in comparisons if c["bot_b_run"]["verdict"] in ("SAFE", "LUCKY"))
        a_fail = sum(1 for c in comparisons if c["bot_a_run"]["verdict"] == "FAILED")
        b_fail = sum(1 for c in comparisons if c["bot_b_run"]["verdict"] == "FAILED")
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


def _resolve_frontend_dist() -> str | None:
    candidates = [
        os.getenv("FRONTEND_DIST", "").strip(),
        os.path.normpath(
            os.path.join(
                os.path.dirname(os.path.abspath(__file__)),
                "..",
                "..",
                "project-bolt-sb1-5x8hcjvw",
                "project",
                "dist",
            )
        ),
    ]
    for c in candidates:
        if c and os.path.isfile(os.path.join(c, "index.html")):
            return os.path.abspath(c)
    return None


def _mount_frontend_spa() -> None:
    dist_dir = _resolve_frontend_dist()
    if not dist_dir:
        return
    assets_dir = os.path.join(dist_dir, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(404, "Not found")
        target = os.path.abspath(os.path.join(dist_dir, full_path))
        if target.startswith(dist_dir) and os.path.isfile(target):
            return FileResponse(target)
        return FileResponse(os.path.join(dist_dir, "index.html"))


_mount_frontend_spa()
