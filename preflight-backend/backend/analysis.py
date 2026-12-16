"""Static Python AST code analysis (no AI required)."""
import ast
from collections import Counter

ORDER_CALL_NAMES = {"place", "place_order", "create_order", "submit_order", "send_order"}
LOOKUP_CALL_NAMES = {"lookup_first", "get_order", "get_order_by_client_id", "list_orders", "fetch_order", "check_order"}
ALERT_OR_LOG_NAMES = {"alert", "log", "notify", "stop_and_alert"}
PAUSE_CALL_NAMES = {"sleep", "backoff", "wait"}
NETWORK_MODULES = {"requests", "httpx", "urllib", "aiohttp"}
NETWORK_METHODS = {"get", "post", "put", "delete", "patch", "request", "urlopen"}

LIMITS_NOTICE = (
    "Static AST analysis inspects syntactic patterns only; it cannot prove trading code "
    "is safe under live market conditions or all runtime code paths."
)


def _call_name(node: ast.Call) -> str:
    if isinstance(node.func, ast.Attribute):
        return node.func.attr
    if isinstance(node.func, ast.Name):
        return node.func.id
    return ""


def _call_qualname(node: ast.Call) -> str:
    if isinstance(node.func, ast.Attribute):
        base = node.func.value.id if isinstance(node.func.value, ast.Name) else ""
        return f"{base}.{node.func.attr}" if base else node.func.attr
    if isinstance(node.func, ast.Name):
        return node.func.id
    return ""


def _except_handles(eh: ast.ExceptHandler, name: str) -> bool:
    if eh.type is None:
        return True
    if isinstance(eh.type, ast.Name):
        return eh.type.id in (name, "Exception", "BaseException")
    if isinstance(eh.type, ast.Tuple):
        return any(isinstance(elt, ast.Name) and elt.id in (name, "Exception") for elt in eh.type.elts)
    return False


def _has_client_id(call: ast.Call) -> bool:
    for kw in call.keywords:
        if kw.arg in ("client_order_id", "cid", "run_id", "idempotency_key"):
            return True
    for arg in call.args[2:]:
        if isinstance(arg, ast.Name) and any(tok in arg.id.lower() for tok in ("cid", "client", "run")):
            return True
    return False


def _is_bounded_loop(loop: ast.AST) -> bool:
    if isinstance(loop, ast.For):
        if isinstance(loop.iter, ast.Call) and isinstance(loop.iter.func, ast.Name) and loop.iter.func.id == "range":
            return True
        if isinstance(loop.iter, (ast.List, ast.Tuple)):
            return True
        return False
    if isinstance(loop, ast.While):
        has_break = any(isinstance(n, ast.Break) for n in ast.walk(loop))
        is_while_true = isinstance(loop.test, ast.Constant) and loop.test.value is True
        if is_while_true and not has_break:
            return False
        return has_break
    return False


def _snippet(lines: list[str], start: int, end: int) -> str:
    lo = max(0, start - 1)
    hi = min(len(lines), end)
    return "\n".join(lines[lo:hi])


def analyze_source(code: str) -> dict:
    """Run deterministic AST rules R1..R6 and return findings, recommended_tests, risky_lines, and limits."""
    lines = code.splitlines()
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        finding = {
            "rule": "SYNTAX",
            "rule_id": "SYNTAX",
            "severity": "critical",
            "function": "<module>",
            "line": e.lineno or 1,
            "end_line": e.lineno or 1,
            "message": f"Syntax error at line {e.lineno}: {e.msg}",
            "evidence": f"Syntax error at line {e.lineno}: {e.msg}",
            "suggested_fix": "Fix the Python syntax error.",
            "suggested_tests": ["reply_lost"],
            "related_scenario": "reply_lost",
            "code_snippet": _snippet(lines, e.lineno or 1, e.lineno or 1),
        }
        return {
            "findings": [finding],
            "recommended_tests": ["reply_lost"],
            "risky_lines": [[e.lineno or 1, e.lineno or 1]],
            "limits": LIMITS_NOTICE,
        }

    findings: list[dict] = []

    def add_finding(
        rule: str,
        line: int,
        message: str,
        suggested_tests: list[str],
        *,
        severity: str = "high",
        function: str = "<module>",
        suggested_fix: str = "",
    ):
        findings.append({
            "rule": rule,
            "rule_id": rule,
            "severity": severity,
            "function": function,
            "line": line,
            "end_line": line,
            "message": message,
            "evidence": message,
            "suggested_fix": suggested_fix or message,
            "suggested_tests": suggested_tests,
            "related_scenario": suggested_tests[0] if suggested_tests else "reply_lost",
            "code_snippet": _snippet(lines, line, line),
        })

    funcs = [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)]
    scopes: list[tuple[str, ast.AST]] = [(f.name, f) for f in funcs] if funcs else [("<module>", tree)]

    for fn_name, scope in scopes:
        # R1: order call inside except block handling TimeoutError with no order lookup before it
        for node in ast.walk(scope):
            if isinstance(node, ast.ExceptHandler) and _except_handles(node, "TimeoutError"):
                lookup_lines = [
                    c.lineno for c in ast.walk(node)
                    if isinstance(c, ast.Call) and _call_name(c) in LOOKUP_CALL_NAMES
                ]
                earliest_lookup = min(lookup_lines) if lookup_lines else None
                for c in ast.walk(node):
                    if isinstance(c, ast.Call) and _call_name(c) in ORDER_CALL_NAMES:
                        if earliest_lookup is None or c.lineno <= earliest_lookup:
                            add_finding(
                                "R1",
                                c.lineno,
                                "Order call inside TimeoutError handler without an order lookup before it.",
                                ["reply_lost", "late_arrival"],
                                severity="critical",
                                function=fn_name,
                                suggested_fix="Wait and call gw.lookup_first() before deciding whether to retry.",
                            )

        # R2: retry loop (while/for) around an order call with no maximum attempt count or break
        for node in ast.walk(scope):
            if isinstance(node, (ast.While, ast.For)):
                loop_calls = [c for c in ast.walk(node) if isinstance(c, ast.Call) and _call_name(c) in ORDER_CALL_NAMES]
                if loop_calls and not _is_bounded_loop(node):
                    add_finding(
                        "R2",
                        node.lineno,
                        "Retry loop around order call has no maximum attempt count or break.",
                        ["rejected"],
                        severity="critical",
                        function=fn_name,
                        suggested_fix="Bound retries to a small fixed count (e.g. range(1, 4)) and alert when exhausted.",
                    )

        # R3: order calls that do not use a client order ID / run ID
        for node in ast.walk(scope):
            if isinstance(node, ast.Call) and _call_name(node) in ORDER_CALL_NAMES:
                if not _has_client_id(node):
                    add_finding(
                        "R3",
                        node.lineno,
                        "Order call does not explicitly supply a client_order_id / run_id.",
                        ["reply_lost"],
                        severity="medium",
                        function=fn_name,
                        suggested_fix="Pass a deterministic client_order_id for idempotent reconciliation.",
                    )

        # R4: network calls with no timeout
        for node in ast.walk(scope):
            if isinstance(node, ast.Call):
                qname = _call_qualname(node)
                parts = qname.split(".")
                is_net = (len(parts) == 2 and parts[0] in NETWORK_MODULES and parts[1] in NETWORK_METHODS) or (qname == "urlopen")
                if is_net and not any(kw.arg == "timeout" for kw in node.keywords):
                    add_finding(
                        "R4",
                        node.lineno,
                        f"Network call '{qname}()' has no timeout parameter.",
                        ["never_arrived"],
                        severity="high",
                        function=fn_name,
                        suggested_fix="Specify timeout=... on every network call so requests cannot hang indefinitely.",
                    )

        # R5: except block that catches an error with no alert or log call
        for node in ast.walk(scope):
            if isinstance(node, ast.ExceptHandler):
                has_raise = any(isinstance(n, ast.Raise) for n in ast.walk(node))
                has_alert_or_log = any(
                    isinstance(c, ast.Call) and _call_name(c) in ALERT_OR_LOG_NAMES
                    for c in ast.walk(node)
                )
                has_order_retry = any(
                    isinstance(c, ast.Call) and _call_name(c) in (ORDER_CALL_NAMES | LOOKUP_CALL_NAMES)
                    for c in ast.walk(node)
                )
                if not has_alert_or_log and not has_raise and not has_order_retry:
                    add_finding(
                        "R5",
                        node.lineno,
                        "Exception handler swallows error with no alert or log call.",
                        ["never_arrived", "exchange_down"],
                        severity="critical",
                        function=fn_name,
                        suggested_fix="Call gw.alert(...) or gw.log(...) instead of silently swallowing errors.",
                    )

        # R6: order retry with no pause or backoff
        scope_has_pause = any(
            isinstance(c, ast.Call) and _call_name(c) in PAUSE_CALL_NAMES
            for c in ast.walk(scope)
        )
        order_places = [
            c for c in ast.walk(scope)
            if isinstance(c, ast.Call) and _call_name(c) in ORDER_CALL_NAMES
        ]
        has_retry_construct = False
        retry_line = order_places[0].lineno if order_places else 1
        for node in ast.walk(scope):
            if isinstance(node, (ast.While, ast.For)):
                if any(isinstance(c, ast.Call) and _call_name(c) in ORDER_CALL_NAMES for c in ast.walk(node)):
                    has_retry_construct = True
                    retry_line = node.lineno
                    break
            if isinstance(node, ast.ExceptHandler):
                if any(isinstance(c, ast.Call) and _call_name(c) in ORDER_CALL_NAMES for c in ast.walk(node)):
                    has_retry_construct = True
                    retry_line = node.lineno
                    break
        if has_retry_construct and not scope_has_pause:
            add_finding(
                "R6",
                retry_line,
                "Order retry has no pause or backoff (gw.sleep).",
                ["rejected"],
                severity="high",
                function=fn_name,
                suggested_fix="Add bounded pause/backoff via gw.sleep(...) between retries.",
            )

    # Order recommended_tests by frequency of findings referencing each scenario
    counts: Counter[str] = Counter()
    first_seen_order: list[str] = []
    for f in findings:
        for sid in f["suggested_tests"]:
            counts[sid] += 1
            if sid not in first_seen_order:
                first_seen_order.append(sid)

    recommended_tests = sorted(
        first_seen_order,
        key=lambda s: (-counts[s], first_seen_order.index(s)),
    )

    risky_lines = []
    seen_lines = set()
    for f in findings:
        ln = int(f["line"])
        if ln not in seen_lines:
            seen_lines.add(ln)
            risky_lines.append([ln, ln])

    return {
        "findings": findings,
        "recommended_tests": recommended_tests,
        "risky_lines": risky_lines,
        "limits": LIMITS_NOTICE,
    }
