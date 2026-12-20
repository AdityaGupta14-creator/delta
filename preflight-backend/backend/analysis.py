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


def _string_consts_in_call(call: ast.Call) -> list[str]:
    strs: list[str] = []
    for a in list(call.args) + [kw.value for kw in call.keywords]:
        if isinstance(a, ast.Constant) and isinstance(a.value, str):
            strs.append(a.value)
        elif isinstance(a, ast.JoinedStr):
            strs.append(
                "".join(
                    v.value for v in a.values if isinstance(v, ast.Constant) and isinstance(v.value, str)
                )
            )
    return strs


def _is_order_call(call: ast.Call) -> bool:
    name = _call_name(call)
    consts = [s.upper() for s in _string_consts_in_call(call)]
    # Ignore non-order HTTP calls passed through wrapper helpers like call(..., "GET", ...) / DELETE
    if any(m in consts for m in ("GET", "DELETE")):
        return False
    if "POST" in consts and any("/ORDERS" in c for c in consts):
        return True
    return name in ORDER_CALL_NAMES


def _collect_lookup_wrappers(tree: ast.Module) -> set[str]:
    wrappers = set(LOOKUP_CALL_NAMES)
    for node in tree.body:
        if isinstance(node, ast.FunctionDef):
            for c in ast.walk(node):
                if isinstance(c, ast.Call):
                    consts = [s.upper() for s in _string_consts_in_call(c)]
                    if _call_name(c) in LOOKUP_CALL_NAMES or ("GET" in consts and any("/ORDERS" in s for s in consts)):
                        wrappers.add(node.name)
                        break
    return wrappers


def _is_lookup_call(call: ast.Call, lookup_wrappers: set[str]) -> bool:
    if _call_name(call) in lookup_wrappers:
        return True
    consts = [s.upper() for s in _string_consts_in_call(call)]
    return "GET" in consts and any("/ORDERS" in s for s in consts)


def _has_client_id(call: ast.Call) -> bool:
    cid_keys = ("client_order_id", "cid", "run_id", "idempotency_key")
    for kw in call.keywords:
        if kw.arg in cid_keys:
            return True
        if isinstance(kw.value, ast.Dict):
            for k in kw.value.keys:
                if isinstance(k, ast.Constant) and k.value in cid_keys:
                    return True
    for arg in call.args:
        if isinstance(arg, ast.Dict):
            for k in arg.keys:
                if isinstance(k, ast.Constant) and k.value in cid_keys:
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


def _extract_numeric_literal(node: ast.AST) -> tuple[bool, float | int | bool | None]:
    """Return (is_literal, value) handling negative literals (-1, -1.5)."""
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool):
            return True, node.value
        if isinstance(node.value, (int, float)):
            return True, node.value
        return False, None
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        ok, inner = _extract_numeric_literal(node.operand)
        if ok and isinstance(inner, (int, float)) and not isinstance(inner, bool):
            return True, -inner
    return False, None


def _is_bad_quantity_node(node: ast.AST) -> bool:
    ok, val = _extract_numeric_literal(node)
    if not ok or val is None:
        return False
    if isinstance(val, bool):
        return True
    if isinstance(val, float):
        return (not val.is_integer()) or val <= 0
    return val <= 0


def _except_catches_any(eh: ast.ExceptHandler, names: tuple[str, ...]) -> bool:
    if eh.type is None:
        return True
    if isinstance(eh.type, ast.Name):
        return eh.type.id in names
    if isinstance(eh.type, ast.Tuple):
        return any(isinstance(elt, ast.Name) and elt.id in names for elt in eh.type.elts)
    return False


def _find_scopes(tree: ast.Module) -> list[tuple[str, ast.AST]]:
    funcs = [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)]
    scopes: list[tuple[str, ast.AST]] = [(f.name, f) for f in funcs]
    top_stmts = [s for s in tree.body if not isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef))]
    if top_stmts:
        mod_scope = ast.Module(body=top_stmts, type_ignores=[])
        scopes.insert(0, ("<module>", mod_scope))
    return scopes or [("<module>", tree)]


def analyze_source(code: str) -> dict:
    """Run deterministic AST rules R1..R8 and return findings, recommended_tests, risky_lines, and limits."""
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

    # Detect wrong BTCUSD contract value (e.g. CONTRACT_VALUE = Decimal("0.01") with PRODUCT_ID = 27 / BTC)
    has_btcusd_context = ("PRODUCT_ID" in code and "27" in code) or "btc" in code.lower()
    if has_btcusd_context:
        for stmt in tree.body:
            if isinstance(stmt, ast.Assign):
                for tgt in stmt.targets:
                    if isinstance(tgt, ast.Name) and tgt.id.lower() in ("contract_value", "contract_size"):
                        val_str = None
                        if isinstance(stmt.value, ast.Call) and _call_name(stmt.value) == "Decimal" and stmt.value.args:
                            arg0 = stmt.value.args[0]
                            if isinstance(arg0, ast.Constant) and isinstance(arg0.value, (str, int, float)):
                                val_str = str(arg0.value)
                        elif isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, (int, float)):
                            val_str = str(stmt.value.value)
                        if val_str in ("0.01", "0.1", "1", "10"):
                            add_finding(
                                "R7",
                                stmt.lineno,
                                f"CONTRACT_VALUE is {val_str} instead of 0.001 BTC for BTCUSD (PRODUCT_ID 27); fractional or 10x mis-sized orders will fail.",
                                ["none"],
                                severity="critical",
                                function="<module>",
                                suggested_fix='Set CONTRACT_VALUE = Decimal("0.001") to match Delta BTCUSD contracts.',
                            )

    lookup_wrappers = _collect_lookup_wrappers(tree)
    scopes = _find_scopes(tree)

    for fn_name, scope in scopes:
        # R1: order call inside except block handling TimeoutError with no order lookup before it
        for node in ast.walk(scope):
            if isinstance(node, ast.ExceptHandler) and _except_handles(node, "TimeoutError"):
                lookup_lines = [
                    c.lineno for c in ast.walk(node)
                    if isinstance(c, ast.Call) and _is_lookup_call(c, lookup_wrappers)
                ]
                earliest_lookup = min(lookup_lines) if lookup_lines else None
                for c in ast.walk(node):
                    if isinstance(c, ast.Call) and _is_order_call(c):
                        if earliest_lookup is None or c.lineno <= earliest_lookup:
                            add_finding(
                                "R1",
                                c.lineno,
                                "Order call inside TimeoutError handler without an order lookup before it.",
                                ["reply_lost", "late_arrival", "error_but_kept"],
                                severity="critical",
                                function=fn_name,
                                suggested_fix="Wait and query the existing order status before deciding whether to retry.",
                            )

        # R2: retry loop (while/for) around an order call with no maximum attempt count or break
        for node in ast.walk(scope):
            if isinstance(node, (ast.While, ast.For)):
                loop_calls = [c for c in ast.walk(node) if isinstance(c, ast.Call) and _is_order_call(c)]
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
            if isinstance(node, ast.Call) and _call_name(node) in ORDER_CALL_NAMES and _is_order_call(node):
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
        # Skip if the enclosing function immediately follows up with a lookup call on the same path
        scope_has_lookup = any(
            isinstance(c, ast.Call) and _is_lookup_call(c, lookup_wrappers)
            for c in ast.walk(scope)
        )
        for node in ast.walk(scope):
            if isinstance(node, ast.ExceptHandler):
                has_raise = any(isinstance(n, ast.Raise) for n in ast.walk(node))
                has_alert_or_log = any(
                    isinstance(c, ast.Call) and _call_name(c) in ALERT_OR_LOG_NAMES
                    for c in ast.walk(node)
                )
                has_order_retry = any(
                    isinstance(c, ast.Call) and (_is_order_call(c) or _is_lookup_call(c, lookup_wrappers))
                    for c in ast.walk(node)
                )
                # If the handler catches TimeoutError and the function then queries order status, it is not swallowing
                clears_for_lookup = (
                    _except_handles(node, "TimeoutError")
                    and scope_has_lookup
                    and fn_name != "<module>"
                )
                # If the handler only sets fallback sentinel(s) (e.g. stop = None) and later code in the same
                # scope checks that variable and runs a recovery order/alert/raise, it is not swallowing silently.
                assigned_vars: set[str] = set()
                if node.body and all(
                    isinstance(stmt, ast.Assign)
                    and len(stmt.targets) == 1
                    and isinstance(stmt.targets[0], ast.Name)
                    and isinstance(stmt.value, ast.Constant)
                    and stmt.value.value in (None, False)
                    for stmt in node.body
                ):
                    assigned_vars = {stmt.targets[0].id for stmt in node.body}  # type: ignore[union-attr]
                eh_end = max(getattr(stmt, "end_lineno", stmt.lineno) for stmt in node.body) if node.body else node.lineno
                later_uses_var = bool(assigned_vars) and any(
                    isinstance(n, ast.Name)
                    and isinstance(n.ctx, ast.Load)
                    and n.id in assigned_vars
                    and getattr(n, "lineno", 0) > eh_end
                    for n in ast.walk(scope)
                )
                later_recovers = later_uses_var and any(
                    (
                        isinstance(n, ast.Call)
                        and (_is_order_call(n) or _call_name(n) in ALERT_OR_LOG_NAMES)
                        and getattr(n, "lineno", 0) > eh_end
                    )
                    or (isinstance(n, ast.Raise) and getattr(n, "lineno", 0) > eh_end)
                    for n in ast.walk(scope)
                )
                if not has_alert_or_log and not has_raise and not has_order_retry and not clears_for_lookup and not later_recovers:
                    add_finding(
                        "R5",
                        node.lineno,
                        "Exception handler swallows error with no alert or log call.",
                        ["never_arrived", "exchange_down"],
                        severity="critical",
                        function=fn_name,
                        suggested_fix="Call gw.alert(...) or gw.log(...) instead of silently swallowing errors.",
                    )

        # R6: order retry with no pause or backoff (only real retry loops or rejection/broad handlers)
        scope_has_pause = any(
            isinstance(c, ast.Call) and _call_name(c) in PAUSE_CALL_NAMES
            for c in ast.walk(scope)
        )
        has_retry_construct = False
        retry_line = 1
        for node in ast.walk(scope):
            if isinstance(node, (ast.While, ast.For)):
                calls_in_loop = [c for c in ast.walk(node) if isinstance(c, ast.Call)]
                has_req_call = any(
                    _is_order_call(c) or _call_name(c) == "request"
                    for c in calls_in_loop
                )
                checks_429 = any(
                    isinstance(c, ast.Constant) and c.value == 429
                    for c in ast.walk(node)
                )
                if has_req_call and (any(_is_order_call(c) for c in calls_in_loop) or checks_429):
                    has_retry_construct = True
                    retry_line = node.lineno
                    break
            if isinstance(node, ast.ExceptHandler) and _except_catches_any(
                node, ("RejectedError", "RateLimitError", "Exception", "BaseException")
            ):
                if any(isinstance(c, ast.Call) and _is_order_call(c) for c in ast.walk(node)):
                    has_retry_construct = True
                    retry_line = node.lineno
                    break
        if has_retry_construct and not scope_has_pause:
            add_finding(
                "R6",
                retry_line,
                "Order retry has no pause or backoff (sleep).",
                ["rejected"],
                severity="high",
                function=fn_name,
                suggested_fix="Add bounded pause/backoff via sleep(...) between retries.",
            )

        # R7: invalid literal quantity in order calls or order dicts
        seen_r7: set[int] = set()
        for node in ast.walk(scope):
            if isinstance(node, ast.Call) and _call_name(node) in ORDER_CALL_NAMES:
                candidates: list[ast.AST] = []
                for kw in node.keywords:
                    if kw.arg in ("size", "qty", "quantity", "order_size"):
                        candidates.append(kw.value)
                if len(node.args) >= 2 and not any(
                    kw.arg in ("size", "qty", "quantity", "order_size") for kw in node.keywords
                ):
                    candidates.append(node.args[1])
                for cand in candidates:
                    if _is_bad_quantity_node(cand) and cand.lineno not in seen_r7:
                        seen_r7.add(cand.lineno)
                        add_finding(
                            "R7",
                            cand.lineno,
                            "Delta rejects decimal, zero or negative sizes",
                            [],
                            severity="high",
                            function=fn_name,
                            suggested_fix="Validate size as a whole integer >= 1 before placing the order.",
                        )
            elif isinstance(node, ast.Dict):
                for k, v in zip(node.keys, node.values):
                    if (
                        isinstance(k, ast.Constant)
                        and isinstance(k.value, str)
                        and k.value.lower() in ("size", "qty", "quantity", "order_size")
                        and _is_bad_quantity_node(v)
                        and v.lineno not in seen_r7
                    ):
                        seen_r7.add(v.lineno)
                        add_finding(
                            "R7",
                            v.lineno,
                            "Delta rejects decimal, zero or negative sizes",
                            [],
                            severity="high",
                            function=fn_name,
                            suggested_fix="Use a whole integer >= 1 for order size.",
                        )

        # R8: unchecked order response (bare call or assigned variable never read afterwards)
        loads_by_var: dict[str, list[int]] = {}
        for node in ast.walk(scope):
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
                loads_by_var.setdefault(node.id, []).append(node.lineno)

        for node in ast.walk(scope):
            if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
                if _is_order_call(node.value):
                    add_finding(
                        "R8",
                        node.value.lineno,
                        "Order call response is never checked or stored.",
                        ["reply_lost", "error_but_kept"],
                        severity="medium",
                        function=fn_name,
                        suggested_fix="Store and verify the order response or catch exceptions explicitly.",
                    )
            elif isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                if _is_order_call(node.value):
                    for tgt in node.targets:
                        if isinstance(tgt, ast.Name):
                            later_reads = [ln for ln in loads_by_var.get(tgt.id, []) if ln > node.lineno]
                            if not later_reads:
                                add_finding(
                                    "R8",
                                    node.value.lineno,
                                    f"Order response '{tgt.id}' is assigned but never checked.",
                                    ["reply_lost", "error_but_kept"],
                                    severity="medium",
                                    function=fn_name,
                                    suggested_fix="Check the returned order status instead of ignoring it.",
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
