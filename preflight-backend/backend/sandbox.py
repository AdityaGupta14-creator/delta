"""Runs uploaded Python bot code inside an isolated subprocess with stripped environment."""
import ast
import json
import os
import subprocess
import sys

import bots
import delta

FORBIDDEN_MODULES = {
    "os", "sys", "subprocess", "socket", "shutil", "pathlib",
    "ctypes", "importlib", "multiprocessing", "threading",
    "requests", "urllib", "http", "ftplib", "pickle", "pty",
}
FORBIDDEN_CALLS = {"eval", "exec", "compile", "__import__", "open", "globals", "locals", "vars", "getattr", "setattr"}


class SandboxError(Exception):
    pass


def validate_safe_for_sandbox(code: str) -> tuple[bool, str | None]:
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return False, f"Python syntax error at line {e.lineno}: {e.msg}"

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in FORBIDDEN_MODULES:
                    return False, f"Forbidden import '{alias.name}' is not allowed in the isolated bot sandbox."
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root in FORBIDDEN_MODULES:
                return False, f"Forbidden import from '{node.module}' is not allowed in the isolated bot sandbox."
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in FORBIDDEN_CALLS:
                return False, f"Forbidden builtin '{node.func.id}()' is not allowed in the isolated bot sandbox."
        elif isinstance(node, ast.Attribute) and node.attr.startswith("__") and node.attr.endswith("__"):
            return False, f"Dunder attribute access '{node.attr}' is not allowed in the isolated bot sandbox."

    funcs = [n for n in tree.body if isinstance(n, ast.FunctionDef)]
    if not funcs:
        return False, "Uploaded file must define at least one bot function (e.g. def my_bot(gw, symbol, size):)."
    return True, None


def run_uploaded_bot_isolated(code: str, gw, symbol: str, size: int, timeout_s: float = 20.0):
    ok, reason = validate_safe_for_sandbox(code)
    if not ok:
        raise SandboxError(reason or "Bot code failed sandbox security validation.")

    worker_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sandbox_worker.py")
    clean_env = {"PATH": os.environ.get("PATH", ""), "PYTHONIOENCODING": "utf-8"}

    proc = subprocess.Popen(
        [sys.executable, worker_path],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=clean_env,
        cwd=os.path.dirname(worker_path),
    )

    try:
        assert proc.stdin is not None and proc.stdout is not None
        proc.stdin.write(json.dumps({"code": code, "symbol": symbol, "size": size}) + "\n")
        proc.stdin.flush()

        while True:
            line = proc.stdout.readline()
            if not line:
                break
            msg = json.loads(line)
            if msg.get("done"):
                if msg.get("runaway"):
                    raise bots.BotRunaway(msg["runaway"])
                if msg.get("exception"):
                    gw.console("error", f"Sandbox bot raised {msg['exception']}")
                break

            method = msg.get("method")
            params = msg.get("params") or {}
            resp = {"id": msg.get("id")}
            try:
                if method == "place":
                    resp["result"] = gw.place(
                        params["symbol"],
                        params["size"],
                        client_order_id=params.get("client_order_id"),
                        idempotent=bool(params.get("idempotent", False)),
                    )
                elif method == "lookup_first":
                    resp["result"] = gw.lookup_first()
                elif method == "alert":
                    gw.alert(params.get("msg", "Bot alerted trader"))
                    resp["result"] = True
                elif method == "log":
                    gw.log(params.get("msg", ""), params.get("status", "ok"))
                    resp["result"] = True
                elif method == "sleep":
                    gw.sleep(float(params.get("seconds", 0.1)))
                    resp["result"] = True
                elif method == "console":
                    gw.console("log", params.get("message", ""))
                    resp["result"] = True
                else:
                    resp["error"] = {"type": "RuntimeError", "message": f"Unknown method {method}"}
            except delta.DeltaError:
                if proc.poll() is None:
                    proc.kill()
                raise
            except bots.BotRunaway as e:
                resp["error"] = {"type": "BotRunaway", "message": str(e)}
            except TimeoutError as e:
                resp["error"] = {"type": "TimeoutError", "message": str(e)}
            except LookupError as e:
                resp["error"] = {"type": "LookupError", "message": str(e)}
            except Exception as e:
                err_type = type(e).__name__
                err_payload = {"type": err_type, "message": str(e)}
                if hasattr(e, "retry_after"):
                    err_payload["retry_after"] = getattr(e, "retry_after")
                resp["error"] = err_payload

            proc.stdin.write(json.dumps(resp) + "\n")
            proc.stdin.flush()

        proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        proc.kill()
        gw.console("error", "Isolated bot execution timed out and was terminated.")
        raise SandboxError("Uploaded bot exceeded sandbox execution time limit.")
    finally:
        if proc.poll() is None:
            proc.kill()
