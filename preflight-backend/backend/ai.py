"""AI layer. Supports Gemini, OpenAI, and Anthropic; returns deterministic fallbacks when unavailable."""
import json
import os
import requests

ALLOWED_SCENARIOS = ["reply_lost", "never_arrived", "exchange_down", "late_arrival", "rejected", "error_but_kept"]
ALLOWED_FIX_BOTS = ["wait_recheck", "capped_retry", "check_first", "stop_and_alert"]


def _provider():
    p = os.getenv("AI_PROVIDER", "").lower()
    if p in ("gemini", "openai", "anthropic"):
        return p
    if os.getenv("GEMINI_API_KEY"):
        return "gemini"
    if os.getenv("OPENAI_API_KEY"):
        return "openai"
    if os.getenv("ANTHROPIC_API_KEY"):
        return "anthropic"
    return ""


def _api_key(provider: str) -> str:
    if provider == "gemini":
        return os.getenv("GEMINI_API_KEY", "")
    if provider == "openai":
        return os.getenv("OPENAI_API_KEY", "")
    if provider == "anthropic":
        return os.getenv("ANTHROPIC_API_KEY", "")
    return ""


def configured():
    p = _provider()
    return bool(os.getenv("AI_MODEL")) and bool(_api_key(p))


def _ask(system: str, user: str, max_tokens: int = 700):
    if not configured():
        return None
    p = _provider()
    model = os.environ["AI_MODEL"]
    key = _api_key(p)
    try:
        if p == "gemini":
            r = requests.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                params={"key": key},
                json={
                    "systemInstruction": {"parts": [{"text": system}]},
                    "contents": [{"parts": [{"text": user}]}],
                    "generationConfig": {
                        "responseMimeType": "application/json",
                        "maxOutputTokens": max_tokens,
                    },
                },
                timeout=30,
            )
            r.raise_for_status()
            parts = r.json()["candidates"][0]["content"]["parts"]
            text = "".join(part.get("text", "") for part in parts if not part.get("thought"))
            if not text:
                text = "".join(part.get("text", "") for part in parts)
        elif p == "openai":
            r = requests.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": "Bearer " + key},
                json={
                    "model": model,
                    "response_format": {"type": "json_object"},
                    "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                },
                timeout=30,
            )
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"]
        else:
            r = requests.post(
                "https://api.anthropic.com/v1/messages",
                headers={
                    "x-api-key": key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": model,
                    "max_tokens": max_tokens,
                    "system": system,
                    "messages": [{"role": "user", "content": user}],
                },
                timeout=30,
            )
            r.raise_for_status()
            text = "".join(b.get("text", "") for b in r.json()["content"])
        return json.loads(text[text.index("{"): text.rindex("}") + 1])
    except Exception:
        return None


def default_policy_for(fault: str, current_bot_id: str) -> str:
    """Rule-based fix policy mapping when AI is off or fails; never returns current_bot_id."""
    mapping = {
        "reply_lost": "wait_recheck",
        "late_arrival": "wait_recheck",
        "rejected": "capped_retry",
        "never_arrived": "check_first",
        "exchange_down": "check_first",
        "error_but_kept": "stop_and_alert",
    }
    candidate = mapping.get(fault, "wait_recheck")
    if candidate != current_bot_id:
        return candidate
    for alt in ALLOWED_FIX_BOTS:
        if alt != current_bot_id:
            return alt
    return "stop_and_alert"


def pick_fault(code: str, recommended_tests: list[str] | None = None) -> tuple[str, str]:
    """Use static recommended_tests first; if AI is configured it may re-rank among allowed scenarios."""
    default_fault = (
        recommended_tests[0]
        if recommended_tests and recommended_tests[0] in ALLOWED_SCENARIOS
        else "reply_lost"
    )
    if not configured():
        return default_fault, ""
    allowed = [s for s in (recommended_tests or ALLOWED_SCENARIOS) if s in ALLOWED_SCENARIOS] or ALLOWED_SCENARIOS
    d = _ask(
        "You review Python trading bots for order-handling failures. Reply with JSON only.",
        "Bot code:\n"
        + code
        + "\n\nChoose the single highest-priority failure to test from ONLY these allowed IDs: "
        + ", ".join(allowed)
        + '. Reply as {"fault": "...", "reason": "one sentence"}.',
        200,
    )
    if isinstance(d, dict) and d.get("fault") in ALLOWED_SCENARIOS:
        return str(d["fault"]), str(d.get("reason", ""))
    return default_fault, ""


def analyze(code: str, findings: list[dict], result: dict, fault: str, current_bot_id: str):
    """
    Explain the verified run result using only source, static findings, scenario, and verified facts.
    Returns dict with validated enums, or None when AI is unavailable/fails.
    """
    slim_findings = [
        {"rule": f["rule"], "line": f["line"], "message": f["message"]}
        for f in findings
    ]
    facts = {
        "scenario_run": fault,
        "verdict": result.get("verdict"),
        "orders_found": result.get("orders_found"),
        "expected_orders": 1,
        "timeline": [e["label"] for e in result.get("events", [])],
    }
    allowed_fixes = [b for b in ALLOWED_FIX_BOTS if b != current_bot_id]
    d = _ask(
        "You explain trading-bot test results to a trader. Use only the facts given. Do not invent order IDs "
        "or numbers. Reply with JSON only.",
        "Bot code:\n"
        + code
        + "\n\nStatic AST findings:\n"
        + json.dumps(slim_findings)
        + "\n\nVerified test facts:\n"
        + json.dumps(facts)
        + '\n\nReply as {"test_reason": "why this failure matters for this code", "risk_found": "the risk in the '
        'code, or none", "explanation": "what happened, 2 sentences", "suggested_policy": '
        + json.dumps(allowed_fixes)
        + ' or null, "fix_explanation": "what the fix changes, 1 sentence"}.',
    )
    if not isinstance(d, dict):
        return None
    policy = d.get("suggested_policy")
    if policy not in allowed_fixes:
        d["suggested_policy"] = default_policy_for(fault, current_bot_id)
    return d


def propose_code_fix(code: str, findings: list[dict], fault: str, summary: str) -> dict | None:
    """Ask the configured AI model for a minimal patch to the user's own code."""
    if not configured():
        return None
    slim_findings = [
        {"rule": f["rule"], "line": f["line"], "message": f["message"]}
        for f in findings
    ]
    d = _ask(
        "You minimally patch Python trading-bot code to fix safety bugs. Keep the user's function names, "
        "signatures, and unrelated logic intact. Keep any retry sleep short (<= 1.5s per attempt, total sleep <= 10s) "
        "so sandbox verification completes quickly. Never add unauthorized imports (only math, time, typing, "
        "dataclasses, json, decimal allowed). Reply with JSON only.",
        "Original Python code:\n"
        + code
        + "\n\nScenario failed: "
        + fault
        + "\nOutcome: "
        + summary
        + "\nStatic findings: "
        + json.dumps(slim_findings)
        + '\n\nReply as {"fixed_code": "<complete updated python file>", "explanation": "one sentence explaining what changed"}.',
        max_tokens=1600,
    )
    if not isinstance(d, dict) or not isinstance(d.get("fixed_code"), str):
        return None
    return d


DEMO_CACHED_EXPLAIN = {
    "blind_retry": {
        "test_reason": "Blindly calling gw.place() inside TimeoutError creates duplicate orders whenever Delta already accepted the first request.",
        "risk_found": "Retry loop has no order lookup before retrying and no bounded backoff on rate limits.",
        "explanation": "When the confirmation reply is lost or arrives late, the original order is already on Delta. Because the bot retries without querying lookup_first(), a second order opens unintended position exposure.",
        "suggested_policy": "safe_preflight",
        "fix_explanation": "Query existing order status with gw.sleep(2.0) and gw.lookup_first() before deciding whether to halt or alert, and add bounded backoff on rejections.",
    }
}


def deterministic_explain(findings: list[dict], result: dict, fault: str) -> dict:
    """Zero-network rule-based summary shown when AI has not been run or no API key is set."""
    top = findings[0]["message"] if findings else "No critical AST patterns flagged."
    return {
        "ai_unavailable": not configured(),
        "test_reason": f"Stress-testing '{fault}' checks whether the bot avoids duplicate orders, silent drops, and runaway retries.",
        "risk_found": top,
        "explanation": result.get("summary") or "Deterministic rules verified exchange state and bot behavior.",
        "suggested_policy": default_policy_for(fault, str(result.get("bot_id") or "")),
        "fix_explanation": "Rule-based verification ensures the patched bot passes all failure checks in the sandbox.",
    }
