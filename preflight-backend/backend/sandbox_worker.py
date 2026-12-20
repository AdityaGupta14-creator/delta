"""Isolated subprocess worker that executes uploaded bot Python code with zero server credentials."""
import ast
import builtins
from decimal import Decimal
import inspect
import json
import os
import sys
import tracemalloc

ALLOWED_MODULES = {"math", "time", "typing", "dataclasses", "json", "decimal"}
_ACTIVE_GW = None


def _check_memory_budget():
    max_mb = max(32, int(os.environ.get("SANDBOX_MAX_MEMORY_MB", "128")))
    _, peak = tracemalloc.get_traced_memory()
    if peak > max_mb * 1024 * 1024:
        raise MemoryError(f"Peak allocation {peak // (1024 * 1024)} MB exceeded {max_mb} MB limit")


def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level != 0:
        raise ImportError("Relative imports are not allowed in the isolated bot sandbox.")
    root = name.split(".")[0]
    if root not in ALLOWED_MODULES:
        allowed = ", ".join(sorted(ALLOWED_MODULES))
        raise ImportError(f"Import '{name}' is not allowed in the isolated bot sandbox. Allowed modules: {allowed}.")
    mod = builtins.__import__(name, globals, locals, fromlist, level)
    if root == "time" and _ACTIVE_GW is not None:
        mod.sleep = _ACTIVE_GW.sleep
    return mod


class RejectedError(Exception):
    def __init__(self, message="HTTP 429 Too Many Requests", retry_after=1.0):
        super().__init__(message)
        self.retry_after = retry_after


RateLimitError = RejectedError


class BotRunaway(Exception):
    pass


def _apply_memory_limit():
    try:
        max_mb = max(32, int(os.environ.get("SANDBOX_MAX_MEMORY_MB", "128")))
        import resource  # POSIX only

        limit = max_mb * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    except Exception:
        pass
    tracemalloc.start()


class _SandboxGateway:
    def __init__(self):
        self._id = 0

    def _rpc(self, method: str, **kwargs):
        _check_memory_budget()
        self._id += 1
        req = {"id": self._id, "method": method, "params": kwargs}
        sys.stdout.write(json.dumps(req) + "\n")
        sys.stdout.flush()
        line = sys.stdin.readline()
        if not line:
            raise RuntimeError("Sandbox IPC closed")
        resp = json.loads(line)
        err = resp.get("error")
        if err:
            kind = err.get("type", "RuntimeError")
            msg = err.get("message", "Error")
            if kind == "TimeoutError":
                raise TimeoutError(msg)
            if kind == "LookupError":
                raise LookupError(msg)
            if kind in ("RejectedError", "RateLimitError"):
                raise RejectedError(msg, retry_after=float(err.get("retry_after", 1.0)))
            if kind == "BotRunaway":
                raise BotRunaway(msg)
            if kind == "ValueError":
                raise ValueError(msg)
            raise RuntimeError(msg)
        return resp.get("result")

    def make_idempotent_key(self):
        return self._rpc("make_idempotent_key")

    def place(self, symbol, size, client_order_id=None, idempotent=False):
        return self._rpc("place", symbol=symbol, size=size, client_order_id=client_order_id, idempotent=idempotent)

    def lookup_first(self):
        return self._rpc("lookup_first")

    def lookup_by_client_id(self, client_id=None):
        return self._rpc("lookup_by_client_id", client_id=client_id)

    def alert(self, msg):
        return self._rpc("alert", msg=msg)

    def log(self, msg, status="ok"):
        return self._rpc("log", msg=msg, status=status)

    def sleep(self, seconds):
        return self._rpc("sleep", seconds=seconds)

    def print(self, *args):
        return self._rpc("console", message=" ".join(str(a) for a in args))


class _DeltaRestApiAdapter:
    """Translates Delta REST calls (POST/GET/DELETE /v2/orders) to the sandbox gateway."""

    def __init__(self, gw: _SandboxGateway, symbol: str, default_size: int, run_id: str):
        self.gw = gw
        self.symbol = symbol
        self.default_size = default_size
        self.run_id = run_id
        self._followup_seq = 0

    def request(self, method: str, path: str, body=None):
        m = (method or "GET").upper()
        p = path or ""
        if m == "POST" and "/orders" in p:
            payload = body if isinstance(body, dict) else {}
            req_size = payload.get("size", self.default_size)
            cid = payload.get("client_order_id")
            # Protective reduce-only/stop-loss orders validate quantity and log without distorting entry order count
            if payload.get("reduce_only") or payload.get("stop_order_type"):
                if (
                    isinstance(req_size, bool)
                    or not isinstance(req_size, (int, float))
                    or not float(req_size).is_integer()
                    or int(req_size) < 1
                ):
                    return 400, {}, {"success": False, "error": f"Invalid follow-up size: {req_size!r}"}
                self._followup_seq += 1
                kind = payload.get("stop_order_type") or "reduce_only_order"
                self.gw.log(f"Protective {kind} placed (size={int(req_size)}, cid={cid})", "ok")
                return 200, {}, {
                    "success": True,
                    "result": {
                        "id": f"sl-{self.run_id}-{self._followup_seq}",
                        "state": "pending",
                        "size": int(req_size),
                        "unfilled_size": int(req_size),
                        "client_order_id": cid or f"{self.run_id}-sl-{self._followup_seq}",
                    },
                }

            try:
                res = self.gw.place(self.symbol, req_size, client_order_id=cid, idempotent=bool(cid))
                res_id = res.get("id") if isinstance(res, dict) else f"{self.run_id}-1"
                res_cid = res.get("client_order_id") if isinstance(res, dict) else cid
                return 200, {}, {
                    "success": True,
                    "result": {
                        "id": res_id,
                        "state": "closed",
                        "size": int(req_size),
                        "unfilled_size": 0,
                        "client_order_id": res_cid or cid or f"{self.run_id}-1",
                    },
                }
            except TimeoutError:
                raise
            except RejectedError as exc:
                msg = str(exc)
                if "429" in msg or "rate" in msg.lower():
                    return 429, {"X-RATE-LIMIT-RESET": "250"}, {"success": False, "error": msg}
                return 502, {}, {"success": False, "error": msg}
            except ValueError as exc:
                return 400, {}, {"success": False, "error": str(exc)}

        if m == "GET" and "/orders" in p:
            cid = None
            if "/client_order_id/" in p:
                cid = p.split("/client_order_id/")[-1].split("?")[0]
            try:
                match = self.gw.lookup_by_client_id(cid)
            except LookupError as exc:
                return 503, {}, {"success": False, "error": str(exc)}
            if match is None:
                return 404, {}, {"success": False, "error": "order_not_found"}
            sz = int(match.get("size") or self.default_size)
            return 200, {}, {
                "success": True,
                "result": {
                    "id": match.get("id"),
                    "state": "closed",
                    "size": sz,
                    "unfilled_size": 0,
                    "client_order_id": match.get("client_order_id") or cid,
                },
            }

        if m == "DELETE" and "/orders" in p:
            self.gw.log(f"Cancelled order via DELETE {p}", "ok")
            return 200, {}, {"success": True}

        return 404, {}, {"success": False, "error": f"Unsupported endpoint {m} {p}"}


def _pick_entrypoint(code: str, ns: dict):
    tree = ast.parse(code)
    top_funcs = [n.name for n in tree.body if isinstance(n, ast.FunctionDef)]
    preferred = ("run", "bot", "execute", "main", "strategy", "trade")
    fn_name = next((name for name in preferred if name in top_funcs), None)
    if fn_name is None:
        for n in tree.body:
            if isinstance(n, ast.FunctionDef):
                args = [a.arg.lower() for a in n.args.args]
                if args and (args[0] in ("gw", "gateway", "api", "client", "exchange") or len(args) == 3):
                    fn_name = n.name
                    break
    if fn_name is None and top_funcs:
        fn_name = top_funcs[-1]
    if not fn_name or fn_name not in ns or not callable(ns[fn_name]):
        raise RuntimeError("No callable bot function found in uploaded code.")

    fn = ns[fn_name]
    sig = inspect.signature(fn)
    params = list(sig.parameters.keys())
    first = params[0].lower() if params else ""
    uses_rest = first in ("api", "client") or any(
        isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and n.func.attr == "request"
        for n in ast.walk(tree)
    ) or any(
        isinstance(n, ast.Constant) and isinstance(n.value, str) and "/v2/orders" in n.value
        for n in ast.walk(tree)
    )
    return fn, params, uses_rest


def main():
    _apply_memory_limit()
    init_line = sys.stdin.readline()
    if not init_line:
        return
    payload = json.loads(init_line)
    code = payload["code"]
    symbol = payload["symbol"]
    size = payload["size"]
    run_id = payload.get("run_id") or "RUN-SANDBOX"

    global _ACTIVE_GW
    gw = _SandboxGateway()
    _ACTIVE_GW = gw
    safe_builtins = {
        "Exception": Exception,
        "TimeoutError": TimeoutError,
        "LookupError": LookupError,
        "RuntimeError": RuntimeError,
        "ValueError": ValueError,
        "TypeError": TypeError,
        "KeyError": KeyError,
        "IndexError": IndexError,
        "AttributeError": AttributeError,
        "StopIteration": StopIteration,
        "RejectedError": RejectedError,
        "RateLimitError": RateLimitError,
        "BotRunaway": BotRunaway,
        "int": int,
        "float": float,
        "str": str,
        "bytes": bytes,
        "bytearray": bytearray,
        "bool": bool,
        "dict": dict,
        "list": list,
        "tuple": tuple,
        "set": set,
        "len": len,
        "range": range,
        "enumerate": enumerate,
        "zip": zip,
        "any": any,
        "all": all,
        "sum": sum,
        "sorted": sorted,
        "min": min,
        "max": max,
        "abs": abs,
        "round": round,
        "isinstance": isinstance,
        "None": None,
        "True": True,
        "False": False,
        "__import__": _safe_import,
        "__build_class__": builtins.__build_class__,
        "print": gw.print,
    }
    ns = {
        "__builtins__": safe_builtins,
        "__name__": "__uploaded_bot__",
        "RejectedError": RejectedError,
        "RateLimitError": RateLimitError,
        "BotRunaway": BotRunaway,
    }
    try:
        exec(compile(code, "<uploaded_bot>", "exec"), ns, ns)
        fn, params, uses_rest = _pick_entrypoint(code, ns)
        if uses_rest:
            api = _DeltaRestApiAdapter(gw, symbol, size, run_id)
            qty_btc = Decimal(str(size)) * Decimal("0.001")
            arg_map = {
                "api": api,
                "client": api,
                "qty_btc": qty_btc,
                "qty": size,
                "quantity": size,
                "size": size,
                "symbol": symbol,
                "limit_price": "50000",
                "stop_price": "48000",
                "signal_id": run_id,
                "client_order_id": run_id,
                "run_id": run_id,
                "sleep": gw.sleep,
            }
            call_args = [arg_map[p] for p in params if p in arg_map]
            if len(call_args) == len(params):
                fn(*call_args)
            elif len(params) >= 3:
                fn(api, symbol, size)
            elif len(params) == 1:
                fn(api)
            else:
                fn(*call_args)
        else:
            if len(params) >= 3:
                fn(gw, symbol, size)
            elif len(params) == 2:
                fn(gw, symbol)
            elif len(params) == 1:
                fn(gw)
            else:
                fn()
        _check_memory_budget()
        sys.stdout.write(json.dumps({"done": True}) + "\n")
        sys.stdout.flush()
    except MemoryError:
        max_mb = os.environ.get("SANDBOX_MAX_MEMORY_MB", "128")
        sys.stdout.write(json.dumps({"done": True, "memory_limit": f"Bot exceeded memory limit ({max_mb} MB) and was stopped"}) + "\n")
        sys.stdout.flush()
    except BotRunaway as exc:
        sys.stdout.write(json.dumps({"done": True, "runaway": str(exc)}) + "\n")
        sys.stdout.flush()
    except Exception as exc:
        exc_name = type(exc).__name__
        if any(tok in exc_name.lower() for tok in ("human", "alert")):
            gw.alert(f"{exc_name}: {exc}")
            sys.stdout.write(json.dumps({"done": True, "alert_exit": f"{exc_name}: {exc}"}) + "\n")
        else:
            sys.stdout.write(json.dumps({"done": True, "exception": f"{exc_name}: {exc}"}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
