"""Isolated subprocess worker that executes uploaded bot Python code with zero server credentials."""
import json
import sys


class RejectedError(Exception):
    def __init__(self, message="HTTP 429 Too Many Requests", retry_after=1.0):
        super().__init__(message)
        self.retry_after = retry_after


RateLimitError = RejectedError


class BotRunaway(Exception):
    pass


class _SandboxGateway:
    def __init__(self):
        self._id = 0

    def _rpc(self, method: str, **kwargs):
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
            raise RuntimeError(msg)
        return resp.get("result")

    def place(self, symbol, size, client_order_id=None, idempotent=False):
        return self._rpc("place", symbol=symbol, size=size, client_order_id=client_order_id, idempotent=idempotent)

    def lookup_first(self):
        return self._rpc("lookup_first")

    def alert(self, msg):
        return self._rpc("alert", msg=msg)

    def log(self, msg, status="ok"):
        return self._rpc("log", msg=msg, status=status)

    def sleep(self, seconds):
        return self._rpc("sleep", seconds=seconds)

    def print(self, *args):
        return self._rpc("console", message=" ".join(str(a) for a in args))


def main():
    init_line = sys.stdin.readline()
    if not init_line:
        return
    payload = json.loads(init_line)
    code = payload["code"]
    symbol = payload["symbol"]
    size = payload["size"]

    gw = _SandboxGateway()
    safe_builtins = {
        "Exception": Exception,
        "TimeoutError": TimeoutError,
        "LookupError": LookupError,
        "RuntimeError": RuntimeError,
        "ValueError": ValueError,
        "TypeError": TypeError,
        "RejectedError": RejectedError,
        "RateLimitError": RateLimitError,
        "BotRunaway": BotRunaway,
        "int": int,
        "float": float,
        "str": str,
        "bool": bool,
        "len": len,
        "range": range,
        "min": min,
        "max": max,
        "abs": abs,
        "round": round,
        "isinstance": isinstance,
        "None": None,
        "True": True,
        "False": False,
        "print": gw.print,
    }
    ns = {
        "__builtins__": safe_builtins,
        "RejectedError": RejectedError,
        "RateLimitError": RateLimitError,
        "BotRunaway": BotRunaway,
    }
    try:
        exec(compile(code, "<uploaded_bot>", "exec"), ns, ns)
        fn = next(
            (v for v in ns.values() if callable(v) and v not in (RejectedError, RateLimitError, BotRunaway, gw.print)),
            None,
        )
        if fn is None:
            raise RuntimeError("No callable bot function found in uploaded code.")
        fn(gw, symbol, size)
        sys.stdout.write(json.dumps({"done": True}) + "\n")
        sys.stdout.flush()
    except BotRunaway as exc:
        sys.stdout.write(json.dumps({"done": True, "runaway": str(exc)}) + "\n")
        sys.stdout.flush()
    except Exception as exc:
        sys.stdout.write(json.dumps({"done": True, "exception": f"{type(exc).__name__}: {exc}"}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
