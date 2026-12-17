"""Generates and strictly validates suggested code fixes before showing them to the trader."""
import ast
import difflib
import os
import re
import textwrap

import ai
import analysis
import bots
import delta
import engine
import sandbox

SCENARIO_POLICY_CANDIDATES: dict[str, list[str]] = {
    "reply_lost": ["wait_recheck", "stop_and_alert", "check_first"],
    "late_arrival": ["wait_recheck", "stop_and_alert", "check_first"],
    "rejected": ["capped_retry", "stop_and_alert"],
    "never_arrived": ["check_first", "stop_and_alert", "wait_recheck"],
    "exchange_down": ["check_first", "stop_and_alert", "wait_recheck"],
    "error_but_kept": ["stop_and_alert", "check_first", "wait_recheck"],
    "none": ["wait_recheck", "check_first", "stop_and_alert"],
}

FAULT_TRIGGERING_RULES: dict[str, set[str]] = {
    "reply_lost": {"R1", "R3", "R8"},
    "late_arrival": {"R1", "R8"},
    "exchange_down": {"R1", "R5"},
    "never_arrived": {"R4", "R5"},
    "rejected": {"R2", "R6"},
    "error_but_kept": {"R1", "R8"},
    "none": {"R7"},
}


def _run_isolated_candidate(code_or_bot_id: str, is_custom_code: bool, symbol: str, size: int, fault: str, side: str) -> tuple[bool, dict | None]:
    """Run candidate policy or patched code in an isolated thread-local mock exchange."""
    prev_ts = os.environ.get("TIME_SCALE")
    prev_ld = os.environ.get("LATE_DELAY")
    # Preserve relative timing: check_first (0s sleep) < LATE_DELAY*TIME_SCALE (0.10s) < wait_recheck (3*2s*TIME_SCALE=0.30s)
    os.environ["TIME_SCALE"] = "0.05"
    os.environ["LATE_DELAY"] = "2.0"
    try:
        with delta.isolated_mock_exchange():
            if not is_custom_code:
                res = engine.run_test(code_or_bot_id, symbol, size, fault, side=side)
                return res.get("verdict") == "PASS", res
            tmp_meta = {
                "id": "fix_candidate",
                "name": "Fix candidate",
                "version": "Candidate",
                "kind": "uploaded",
                "code": code_or_bot_id,
                **analysis.analyze_source(code_or_bot_id),
            }
            gw = engine.Gateway("RUN-FIXCHK", symbol, fault, side, tmp_meta)
            try:
                sandbox.run_uploaded_bot_isolated(code_or_bot_id, gw, symbol, size, timeout_s=5.0)
            except bots.BotRunaway:
                gw.cleanup_timers()
                return False, None
            except Exception:
                gw.cleanup_timers()
                return False, None
            rows, _ = engine._verify_orders(gw)
            verdict, _, _ = engine._evaluate_verdict(fault, rows, gw)
            gw.cleanup_timers()
            return verdict == "PASS", {"verdict": verdict, "orders_found": len(rows)}
    finally:
        if prev_ts is None:
            os.environ.pop("TIME_SCALE", None)
        else:
            os.environ["TIME_SCALE"] = prev_ts
        if prev_ld is None:
            os.environ.pop("LATE_DELAY", None)
        else:
            os.environ["LATE_DELAY"] = prev_ld


def pick_verified_builtin_fix(
    bot_id: str,
    fault: str,
    symbol: str,
    size: int,
    side: str,
    ai_res: dict | None,
) -> dict | None:
    """Choose a built-in replacement bot and verify by execution that it passes this scenario."""
    candidates: list[str] = []
    scenario_cands = SCENARIO_POLICY_CANDIDATES.get(fault, [])
    ai_policy = (ai_res or {}).get("suggested_policy")
    # Prefer the verified scenario-specific policy; allow AI choice first only if it's a top scenario match
    if isinstance(ai_policy, str) and ai_policy in scenario_cands and ai_policy != bot_id:
        candidates.append(ai_policy)
    for c in scenario_cands:
        if c not in candidates and c != bot_id and c in bots.BOTS:
            candidates.append(c)
    if isinstance(ai_policy, str) and ai_policy in bots.BOTS and ai_policy not in candidates and ai_policy != bot_id:
        candidates.append(ai_policy)
    for c in ai.ALLOWED_FIX_BOTS:
        if c not in candidates and c != bot_id and c in bots.BOTS:
            candidates.append(c)

    chosen = None
    for cand in candidates:
        ok, _ = _run_isolated_candidate(cand, False, symbol, size, fault, side)
        if ok:
            chosen = cand
            break

    if not chosen:
        return None

    target_name = bots.get_bot(chosen)["name"]
    reason = (ai_res or {}).get("fix_explanation") or f"Uses verified {target_name} handling for '{fault}'."
    return {
        "policy": chosen,
        "is_replacement": True,
        "replacement_name": target_name,
        "validated": True,
        "no_safe_fix": False,
        "diff": bots.diff(bot_id, chosen),
        "suggested_code": bots._source(chosen),
        "changes": bots.build_change_explanations(bot_id, chosen),
        "explanation": f"Replace with the safer bot: {target_name}. {reason}",
    }


def _replace_block_lines(lines: list[str], start_1: int, end_1: int, new_lines: list[str]) -> str:
    return "\n".join(lines[: start_1 - 1] + new_lines + lines[end_1:]) + "\n"


def _minimal_rule_based_patch(code: str, findings: list[dict], fault: str) -> tuple[str | None, str]:
    """Produce a minimal edit inside the user's own code targeting the detected failure pattern."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return None, ""

    lines = code.splitlines()
    rule_set = {f["rule"] for f in findings}
    _, adapter_mode = sandbox.detect_bot_entrypoint(code)

    # 0. Fix wrong BTCUSD contract value (e.g. CONTRACT_VALUE = Decimal("0.01") -> Decimal("0.001"))
    if "R7" in rule_set:
        for f in findings:
            if f.get("rule") == "R7" and "CONTRACT_VALUE" in f.get("message", ""):
                ln = int(f["line"])
                if 1 <= ln <= len(lines):
                    orig_line = lines[ln - 1]
                    fixed_line = re.sub(r'(["\'])0\.01\1', r'\g<1>0.001\g<1>', orig_line)
                    if fixed_line == orig_line:
                        fixed_line = re.sub(r'\b0\.01\b', '0.001', orig_line)
                    if fixed_line != orig_line:
                        patched = _replace_block_lines(lines, ln, ln, [fixed_line])
                        return patched, 'Update CONTRACT_VALUE from 0.01 to 0.001 BTC to match Delta BTCUSD contracts.'

    # 1. REST bot with TimeoutError handler retrying POST /v2/orders without lookup
    if adapter_mode == "delta_rest" and ("R1" in rule_set or fault in ("reply_lost", "late_arrival", "exchange_down", "error_but_kept")):
        has_find = any(isinstance(n, ast.FunctionDef) and n.name == "find" for n in tree.body)
        has_needs_human = any(isinstance(n, ast.ClassDef) and n.name == "NeedsHuman" for n in tree.body)
        for node in ast.walk(tree):
            if isinstance(node, ast.ExceptHandler) and analysis._except_handles(node, "TimeoutError"):
                if not node.body:
                    continue
                b_start = min(stmt.lineno for stmt in node.body)
                b_end = max(getattr(stmt, "end_lineno", stmt.lineno) for stmt in node.body)
                indent = re.match(r"^(\s*)", lines[b_start - 1]).group(1) if b_start - 1 < len(lines) else "        "
                err_cls = "NeedsHuman" if has_needs_human else "RuntimeError"
                if has_find:
                    replacement = [
                        f"{indent}for _ in range(3):",
                        f"{indent}    sleep(2)",
                        f"{indent}    existing = find(api, sleep, body[\"client_order_id\"])",
                        f"{indent}    if existing is not None:",
                        f"{indent}        return existing",
                        f"{indent}raise {err_cls}(f\"unknown outcome for {{body['client_order_id']}}\")",
                    ]
                else:
                    replacement = [
                        f"{indent}for _ in range(3):",
                        f"{indent}    sleep(2)",
                        f"{indent}    st, _, res = api.request(\"GET\", f\"/v2/orders/client_order_id/{{body['client_order_id']}}\")",
                        f"{indent}    if st == 200 and isinstance(res, dict) and res.get(\"success\"):",
                        f"{indent}        return res[\"result\"]",
                        f"{indent}raise {err_cls}(f\"unknown outcome for {{body['client_order_id']}}\")",
                    ]
                patched = _replace_block_lines(lines, b_start, b_end, replacement)
                return patched, "Wait and query existing order status via find() inside TimeoutError instead of placing a duplicate '-r' order."

    # 2. Gateway bot: fix TimeoutError blind retry / missing lookup (R1)
    if "R1" in rule_set or fault in ("reply_lost", "late_arrival", "exchange_down"):
        for node in ast.walk(tree):
            if isinstance(node, ast.ExceptHandler) and analysis._except_handles(node, "TimeoutError"):
                if not node.body:
                    continue
                b_start = min(stmt.lineno for stmt in node.body)
                b_end = max(getattr(stmt, "end_lineno", stmt.lineno) for stmt in node.body)
                indent = re.match(r"^(\s*)", lines[b_start - 1]).group(1) if b_start - 1 < len(lines) else "        "
                replacement = [
                    f"{indent}for _attempt in range(1, 4):",
                    f"{indent}    gw.sleep(2.0)",
                    f"{indent}    try:",
                    f"{indent}        existing = gw.lookup_first()",
                    f"{indent}    except LookupError:",
                    f"{indent}        gw.alert(\"Order status unknown: lookup failed; stopped safely\")",
                    f"{indent}        return None",
                    f"{indent}    if existing:",
                    f"{indent}        gw.log(f\"Found existing order on check #{{_attempt}}; no retry sent\")",
                    f"{indent}        return existing",
                    f"{indent}gw.alert(\"Order outcome still unknown after rechecks; stopped safely\")",
                    f"{indent}return None",
                ]
                patched = _replace_block_lines(lines, b_start, b_end, replacement)
                return patched, "Wait and verify existing order via gw.lookup_first() on timeout instead of retrying blindly."

    # 3. Retry loop with no pause/backoff (REST 429 loop or gateway while loop)
    if "R2" in rule_set or "R6" in rule_set or fault == "rejected":
        if adapter_mode == "delta_rest":
            for node in ast.walk(tree):
                if isinstance(node, ast.For) and any(
                    isinstance(k, ast.Constant) and k.value == 429 for k in ast.walk(node)
                ):
                    has_sleep = any(
                        isinstance(c, ast.Call) and analysis._call_name(c) in analysis.PAUSE_CALL_NAMES
                        for c in ast.walk(node)
                    )
                    if not has_sleep and node.body:
                        last_stmt = node.body[-1]
                        ins_line = getattr(last_stmt, "end_lineno", last_stmt.lineno)
                        body_indent = re.match(r"^(\s*)", lines[last_stmt.lineno - 1]).group(1) if last_stmt.lineno - 1 < len(lines) else "        "
                        sleep_line = f'{body_indent}sleep(int(headers.get("X-RATE-LIMIT-RESET", 1000)) / 1000 + 0.1)'
                        patched = "\n".join(lines[:ins_line] + [sleep_line] + lines[ins_line:]) + "\n"
                        return patched, "Add backoff sleep inside the HTTP 429 retry loop before retrying."
        for node in ast.walk(tree):
            if isinstance(node, ast.While) and not analysis._is_bounded_loop(node):
                w_start = node.lineno
                w_end = getattr(node, "end_lineno", w_start)
                indent = re.match(r"^(\s*)", lines[w_start - 1]).group(1)
                order_call = "gw.place(symbol, size)"
                replacement = [
                    f"{indent}for _attempt in range(1, 4):",
                    f"{indent}    try:",
                    f"{indent}        return {order_call}",
                    f"{indent}    except TimeoutError:",
                    f"{indent}        gw.sleep(2.0)",
                    f"{indent}        try:",
                    f"{indent}            existing = gw.lookup_first()",
                    f"{indent}        except LookupError:",
                    f"{indent}            gw.alert(\"Exchange unreachable during status check; stopped\")",
                    f"{indent}            return None",
                    f"{indent}        if existing:",
                    f"{indent}            return existing",
                    f"{indent}        gw.alert(\"Order status still unknown; stopped without duplicate\")",
                    f"{indent}        return None",
                    f"{indent}    except RejectedError:",
                    f"{indent}        gw.log(f\"Order rejected (attempt {{_attempt}}/3); backing off\", \"warn\")",
                    f"{indent}        gw.sleep(1.0 * _attempt)",
                    f"{indent}gw.alert(\"Order rejected after 3 capped retries; stopped and alerted trader\")",
                    f"{indent}return None",
                ]
                patched = _replace_block_lines(lines, w_start, w_end, replacement)
                return patched, "Replace the unbounded retry loop with bounded retries, backoff sleep, and trader alert."

    # 4. Silent exception handler (R5)
    if "R5" in rule_set:
        for node in ast.walk(tree):
            if isinstance(node, ast.ExceptHandler):
                has_raise = any(isinstance(n, ast.Raise) for n in ast.walk(node))
                has_alert_or_log = any(
                    isinstance(c, ast.Call) and analysis._call_name(c) in analysis.ALERT_OR_LOG_NAMES
                    for c in ast.walk(node)
                )
                has_order_or_lookup = any(
                    isinstance(c, ast.Call) and (analysis._is_order_call(c) or analysis._call_name(c) in analysis.LOOKUP_CALL_NAMES)
                    for c in ast.walk(node)
                )
                if not has_raise and not has_alert_or_log and not has_order_or_lookup and node.body:
                    b_start = min(stmt.lineno for stmt in node.body)
                    b_end = max(getattr(stmt, "end_lineno", stmt.lineno) for stmt in node.body)
                    indent = re.match(r"^(\s*)", lines[b_start - 1]).group(1)
                    replacement = [
                        f"{indent}gw.alert(\"Order failure intercepted; stopped safely and alerted trader\")",
                        f"{indent}return None",
                    ]
                    patched = _replace_block_lines(lines, b_start, b_end, replacement)
                    return patched, "Alert the trader inside the exception handler instead of silently swallowing the failure."

    return None, ""


def validate_fixed_code(
    original_code: str,
    fixed_code: str,
    original_findings: list[dict],
    symbol: str,
    size: int,
    fault: str,
    side: str,
) -> tuple[bool, str]:
    """Validate syntax, sandbox security, cleared AST findings, and real sandbox execution."""
    if not fixed_code or fixed_code.strip() == original_code.strip():
        return False, "Proposed fix made no code changes."
    try:
        ast.parse(fixed_code)
    except SyntaxError as exc:
        return False, f"Proposed fix has syntax error: {exc.msg}"

    ok, err = sandbox.validate_safe_for_sandbox(fixed_code)
    if not ok:
        return False, err or "Proposed fix failed sandbox validation."

    new_analysis = analysis.analyze_source(fixed_code)
    new_findings = new_analysis.get("findings", [])
    if any(f.get("rule") == "SYNTAX" for f in new_findings):
        return False, "Proposed fix introduced a syntax finding."

    trigger_rules = FAULT_TRIGGERING_RULES.get(fault, set())
    orig_trigger_cnt = sum(1 for f in original_findings if f.get("rule") in trigger_rules)
    new_trigger_cnt = sum(1 for f in new_findings if f.get("rule") in trigger_rules)
    if orig_trigger_cnt > 0 and new_trigger_cnt >= orig_trigger_cnt:
        return False, "Triggering static-analysis findings were not resolved."

    passed, _ = _run_isolated_candidate(fixed_code, True, symbol, size, fault, side)
    if not passed:
        return False, f"Candidate patch still fails scenario '{fault}' when executed in sandbox."

    return True, ""


def build_manual_guidance(findings: list[dict], fault: str) -> list[str]:
    guidance: list[str] = []
    for f in findings:
        fix = f.get("suggested_fix")
        if fix:
            msg = f"Line {f.get('line', '?')} ({f.get('rule', 'RULE')}): {fix}"
            if msg not in guidance:
                guidance.append(msg)
    if not guidance:
        guidance.append(
            f"Before retrying after '{fault}', query existing order status by client_order_id and alert the operator if status remains unknown."
        )
    return guidance


def generate_and_validate_fix(
    bot_id: str,
    bot_meta: dict,
    result: dict,
    fault: str,
    symbol: str,
    size: int,
    side: str,
    ai_res: dict | None,
) -> dict | None:
    """Return a validated fix dict for failed runs or risky code, or an honest manual-guidance payload."""
    findings = bot_meta.get("findings") or []
    if result.get("verdict") != "FAIL" and not findings:
        return None

    kind = bot_meta.get("kind", "builtin")
    if kind == "builtin":
        fix = pick_verified_builtin_fix(bot_id, fault, symbol, size, side, ai_res)
        if fix is not None:
            return fix
        return {
            "policy": "manual",
            "is_replacement": False,
            "validated": False,
            "no_safe_fix": True,
            "diff": "",
            "suggested_code": None,
            "changes": bots.build_change_explanations(bot_id, ai.default_policy_for(fault, bot_id)),
            "explanation": "No safe automatic fix; here is manual guidance.",
            "manual_guidance": build_manual_guidance(findings, fault),
        }

    # Uploaded or custom Bot B: patch the user's own code minimally, never swap in an unrelated template
    original_code = bot_meta["code"]
    candidates: list[tuple[str, str]] = []

    if ai.configured():
        ai_patch = ai.propose_code_fix(original_code, findings, fault, result.get("summary", ""))
        if ai_patch and ai_patch.get("fixed_code"):
            candidates.append((str(ai_patch["fixed_code"]), str(ai_patch.get("explanation") or "AI-assisted minimal fix.")))

    rule_code, rule_expl = _minimal_rule_based_patch(original_code, findings, fault)
    if rule_code:
        candidates.append((rule_code, rule_expl))

    for cand_code, expl in candidates:
        dedented = textwrap.dedent(cand_code)
        ok, _ = validate_fixed_code(original_code, dedented, findings, symbol, size, fault, side)
        if ok:
            diff_lines = list(
                difflib.unified_diff(
                    original_code.splitlines(),
                    dedented.splitlines(),
                    "Bot A (Original)",
                    "Bot B (Patched)",
                    lineterm="",
                    n=2,
                )
            )
            return {
                "policy": "custom_patch",
                "is_replacement": False,
                "validated": True,
                "no_safe_fix": False,
                "diff": "\n".join(diff_lines),
                "suggested_code": dedented,
                "changes": [
                    {
                        "id": "chg-custom-patch",
                        "title": f"Patched {bot_meta.get('name', 'Uploaded bot')}",
                        "what_was_wrong": (findings[0]["message"] if findings else result.get("summary", "")),
                        "why_changed": expl,
                        "scenario": fault,
                    }
                ],
                "explanation": expl,
            }

    return {
        "policy": "manual",
        "is_replacement": False,
        "validated": False,
        "no_safe_fix": True,
        "diff": "",
        "suggested_code": None,
        "changes": [],
        "explanation": "No safe automatic fix; here is manual guidance.",
        "manual_guidance": build_manual_guidance(findings, fault),
    }
