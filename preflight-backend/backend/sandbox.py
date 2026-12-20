"""Runs uploaded Python bot code inside an isolated subprocess with stripped environment."""
import ast
import ctypes
import json
import os
import queue
import subprocess
import sys
import threading
import time

import bots
import delta

ALLOWED_MODULES = {"math", "time", "typing", "dataclasses", "json", "decimal"}
FORBIDDEN_MODULES = {
    "os", "sys", "subprocess", "socket", "shutil", "pathlib",
    "ctypes", "importlib", "multiprocessing", "threading",
    "requests", "urllib", "http", "ftplib", "pickle", "pty",
}
FORBIDDEN_CALLS = {
    "eval", "exec", "compile", "__import__", "open",
    "globals", "locals", "vars", "getattr", "setattr",
    "delattr", "hasattr", "breakpoint", "input", "memoryview",
}


class SandboxError(Exception):
    pass


def _import_error_message(mod_name: str) -> str:
    allowed = ", ".join(sorted(ALLOWED_MODULES))
    return f"Import '{mod_name}' is not allowed in the isolated bot sandbox. Allowed modules: {allowed}."


def _sandbox_timeout() -> float:
    return max(0.2, float(os.getenv("SANDBOX_TIMEOUT", "20")))


def _max_output_bytes() -> int:
    return max(1024, int(os.getenv("SANDBOX_MAX_OUTPUT_BYTES", str(256 * 1024))))


def _max_memory_mb() -> int:
    return max(32, int(os.getenv("SANDBOX_MAX_MEMORY_MB", "128")))


def _get_proc_memory_bytes(pid: int) -> int:
    """Best-effort RSS/private working-set memory check across Windows and Linux."""
    if sys.platform == "win32":
        try:
            class _PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_uint32),
                    ("PageFaultCount", ctypes.c_uint32),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            PROCESS_VM_READ = 0x0010
            handle = ctypes.windll.kernel32.OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, False, pid
            )
            if not handle:
                return 0
            try:
                counters = _PROCESS_MEMORY_COUNTERS()
                counters.cb = ctypes.sizeof(counters)
                if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                    return max(int(counters.WorkingSetSize), int(counters.PagefileUsage))
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return 0
        return 0
    try:
        with open(f"/proc/{pid}/statm", "r", encoding="utf-8") as f:
            parts = f.read().split()
            if len(parts) >= 2:
                return int(parts[1]) * os.sysconf("SC_PAGE_SIZE")
    except Exception:
        return 0
    return 0


def _kill_process_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=5,
            )
        except Exception:
            pass
    else:
        try:
            os.killpg(os.getpgid(proc.pid), 9)
        except Exception:
            pass
    try:
        proc.kill()
    except Exception:
        pass
    try:
        proc.wait(timeout=2)
    except Exception:
        pass


def detect_bot_entrypoint(code: str) -> tuple[str | None, str]:
    """Return (entrypoint_function_name, adapter_mode: 'gateway'|'delta_rest')."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return None, "gateway"

    top_funcs = [n for n in tree.body if isinstance(n, ast.FunctionDef)]
    if not top_funcs:
        return None, "gateway"

    preferred = ("run", "bot", "execute", "main", "strategy", "trade")
    by_name = {f.name: f for f in top_funcs}
    chosen: ast.FunctionDef | None = None
    for name in preferred:
        if name in by_name:
            chosen = by_name[name]
            break

    if chosen is None:
        for fn in top_funcs:
            args = [a.arg.lower() for a in fn.args.args]
            if args and (args[0] in ("gw", "gateway", "api", "client", "exchange") or len(args) == 3):
                chosen = fn
                break

    if chosen is None:
        chosen = top_funcs[-1]

    first_arg = chosen.args.args[0].arg.lower() if chosen.args.args else ""
    uses_rest = first_arg in ("api", "client") or any(
        isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and n.func.attr == "request"
        for n in ast.walk(tree)
    ) or any(
        isinstance(n, ast.Constant) and isinstance(n.value, str) and "/v2/orders" in n.value
        for n in ast.walk(tree)
    )
    return chosen.name, ("delta_rest" if uses_rest else "gateway")


def validate_safe_for_sandbox(code: str) -> tuple[bool, str | None]:
    if not isinstance(code, str) or not code.strip():
        return (
            False,
            "Bot code is empty. Upload a .py file or paste a bot function such as: def my_bot(gw, symbol, size):",
        )
    if "\x00" in code:
        return False, "Uploaded file contains binary data and is not valid Python source code."

    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return False, f"Python syntax error at line {e.lineno}: {e.msg}. Fix the syntax and try again."

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root not in ALLOWED_MODULES:
                    return False, _import_error_message(alias.name)
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root not in ALLOWED_MODULES:
                return False, _import_error_message(node.module or "<relative>")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in FORBIDDEN_CALLS:
                return False, f"Forbidden builtin '{node.func.id}()' is not allowed in the isolated bot sandbox."
        elif isinstance(node, ast.Attribute) and node.attr.startswith("__") and node.attr.endswith("__"):
            return False, f"Dunder attribute access '{node.attr}' is not allowed in the isolated bot sandbox."

    funcs = [n for n in tree.body if isinstance(n, ast.FunctionDef)]
    if not funcs:
        return False, "Uploaded file must define at least one bot function (e.g. def my_bot(gw, symbol, size): or def run(api, ...):)."

    entry_name, adapter_mode = detect_bot_entrypoint(code)
    entry_node = next((f for f in funcs if f.name == entry_name), None)
    if entry_node is not None:
        pos_args = [a.arg for a in entry_node.args.args]
        req_count = len(pos_args) - len(entry_node.args.defaults)
        if len(pos_args) == 0 and entry_node.args.vararg is None:
            return (
                False,
                f"Function '{entry_node.name}()' takes no arguments. Use def {entry_node.name}(gw, symbol, size): or def run(api, ...):",
            )
        if adapter_mode == "gateway" and req_count > 3:
            return (
                False,
                f"Function '{entry_node.name}({', '.join(pos_args)})' requires {req_count} arguments, but gateway bots receive (gw, symbol, size).",
            )
        if adapter_mode == "delta_rest":
            known_rest = {
                "api", "client", "qty_btc", "qty", "quantity", "size", "symbol",
                "limit_price", "stop_price", "signal_id", "client_order_id", "run_id", "sleep",
            }
            req_names = pos_args[:req_count]
            unknown_req = [p for p in req_names if p not in known_rest]
            if unknown_req and len(pos_args) not in (1, 3):
                return (
                    False,
                    f"REST bot '{entry_node.name}' has unsupported required parameter(s): {', '.join(unknown_req)}.",
                )

    return True, None


def run_uploaded_bot_isolated(code: str, gw, symbol: str, size: int, timeout_s: float | None = None):
    ok, reason = validate_safe_for_sandbox(code)
    if not ok:
        raise SandboxError(reason or "Bot code failed sandbox security validation.")

    effective_timeout = timeout_s if timeout_s is not None else _sandbox_timeout()
    max_bytes = _max_output_bytes()
    max_mem_mb = _max_memory_mb()
    max_mem_bytes = max_mem_mb * 1024 * 1024
    deadline = time.monotonic() + effective_timeout

    worker_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sandbox_worker.py")
    clean_env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONIOENCODING": "utf-8",
        "SANDBOX_MAX_MEMORY_MB": str(max_mem_mb),
    }

    popen_kwargs: dict = {
        "stdin": subprocess.PIPE,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "text": True,
        "env": clean_env,
        "cwd": os.path.dirname(worker_path),
    }
    if sys.platform != "win32":
        popen_kwargs["start_new_session"] = True

    proc = subprocess.Popen([sys.executable, worker_path], **popen_kwargs)

    out_queue: queue.Queue[tuple[str, str | None]] = queue.Queue()
    total_bytes = 0
    bytes_lock = threading.Lock()
    overflow_triggered = threading.Event()

    def _reader():
        nonlocal total_bytes
        assert proc.stdout is not None
        try:
            while True:
                line = proc.stdout.readline()
                if not line:
                    out_queue.put(("eof", None))
                    return
                with bytes_lock:
                    total_bytes += len(line.encode("utf-8", errors="replace"))
                    if total_bytes > max_bytes:
                        overflow_triggered.set()
                        out_queue.put(("overflow", None))
                        return
                out_queue.put(("line", line))
        except Exception:
            out_queue.put(("eof", None))

    reader_thread = threading.Thread(target=_reader, daemon=True)
    reader_thread.start()

    try:
        assert proc.stdin is not None
        proc.stdin.write(json.dumps({"code": code, "symbol": symbol, "size": size, "run_id": gw.run_id}) + "\n")
        proc.stdin.flush()

        while True:
            rss = _get_proc_memory_bytes(proc.pid)
            if rss > max_mem_bytes:
                _kill_process_tree(proc)
                gw.console("error", f"Bot exceeded memory limit ({max_mem_mb} MB) and was stopped.")
                raise SandboxError(f"Bot exceeded memory limit ({max_mem_mb} MB) and was stopped")

            remaining = deadline - time.monotonic()
            if remaining <= 0:
                _kill_process_tree(proc)
                gw.console("error", "Bot ran too long and was stopped.")
                raise SandboxError("Bot ran too long and was stopped")

            try:
                kind, line = out_queue.get(timeout=min(remaining, 0.1))
            except queue.Empty:
                rss = _get_proc_memory_bytes(proc.pid)
                if rss > max_mem_bytes:
                    _kill_process_tree(proc)
                    gw.console("error", f"Bot exceeded memory limit ({max_mem_mb} MB) and was stopped.")
                    raise SandboxError(f"Bot exceeded memory limit ({max_mem_mb} MB) and was stopped")
                if time.monotonic() >= deadline:
                    _kill_process_tree(proc)
                    gw.console("error", "Bot ran too long and was stopped.")
                    raise SandboxError("Bot ran too long and was stopped")
                if proc.poll() is not None and out_queue.empty():
                    break
                continue

            if kind == "eof":
                break
            if kind == "overflow" or overflow_triggered.is_set():
                _kill_process_tree(proc)
                gw.console("error", "Bot produced too much output and was stopped.")
                raise SandboxError("Bot produced too much output and was stopped")

            assert line is not None
            msg = json.loads(line)
            if msg.get("done"):
                if msg.get("memory_limit"):
                    raise SandboxError(str(msg["memory_limit"]))
                if msg.get("runaway"):
                    raise bots.BotRunaway(msg["runaway"])
                if msg.get("exception"):
                    exc_text = str(msg["exception"])
                    gw.worker_exception = exc_text
                    err_line = gw.bot_meta["risky_lines"][0][0] if gw.bot_meta.get("risky_lines") else 1
                    ex_evt = gw.add_event(
                        f"Bot raised {exc_text}",
                        phase="execution",
                        category="bug",
                        status="bad",
                        duration_ms=5,
                        source_line=err_line,
                        snapshot={
                            "kind": "code_error",
                            "file": f"{gw.bot_meta.get('name', 'bot')}.py",
                            "function": gw.bot_meta["findings"][0]["function"] if gw.bot_meta.get("findings") else "bot",
                            "line": err_line,
                            "original_code": gw.bot_meta.get("code", ""),
                            "explanation": exc_text,
                        },
                    )
                    gw.errors.append({
                        "id": f"err-{len(gw.errors) + 1}",
                        "event_id": ex_evt,
                        "severity": "critical",
                        "title": "Bot raised exception",
                        "message": exc_text,
                        "file": f"{gw.bot_meta.get('name', 'bot')}.py",
                        "function": gw.bot_meta["findings"][0]["function"] if gw.bot_meta.get("findings") else "bot",
                        "line": err_line,
                        "rule_id": "SANDBOX_EXCEPTION",
                    })
                    gw.console("error", f"Sandbox bot raised {exc_text}", ex_evt)
                break

            method = msg.get("method")
            params = msg.get("params") or {}
            resp = {"id": msg.get("id")}
            try:
                if method == "make_idempotent_key":
                    resp["result"] = gw.make_idempotent_key()
                elif method == "place":
                    resp["result"] = gw.place(
                        params["symbol"],
                        params["size"],
                        client_order_id=params.get("client_order_id"),
                        idempotent=bool(params.get("idempotent", False)),
                    )
                elif method == "lookup_first":
                    resp["result"] = gw.lookup_first()
                elif method == "lookup_by_client_id":
                    resp["result"] = gw.lookup_by_client_id(params.get("client_id"))
                elif method == "alert":
                    gw.alert(params.get("msg", "Bot alerted trader"))
                    resp["result"] = True
                elif method == "log":
                    gw.log(params.get("msg", ""), params.get("status", "ok"))
                    resp["result"] = True
                elif method == "sleep":
                    req_sec = float(params.get("seconds", 0.1))
                    if getattr(gw, "use_sim_clock", False):
                        sim_limit = max(1.0, float(os.getenv("SANDBOX_TIMEOUT", "20")))
                        if getattr(gw, "requested_sleep_s", 0.0) + max(0.0, req_sec) > sim_limit:
                            _kill_process_tree(proc)
                            gw.console("error", "Bot ran too long and was stopped.")
                            raise SandboxError("Bot ran too long and was stopped")
                        gw.sleep(req_sec)
                        resp["result"] = True
                    else:
                        scaled = max(0.0, req_sec) * gw.time_scale
                        rem_after_check = deadline - time.monotonic()
                        if rem_after_check <= 0 or scaled > rem_after_check:
                            time.sleep(max(0.0, rem_after_check))
                            _kill_process_tree(proc)
                            gw.console("error", "Bot ran too long and was stopped.")
                            raise SandboxError("Bot ran too long and was stopped")
                        gw.sleep(req_sec)
                        resp["result"] = True
                elif method == "console":
                    gw.console("log", params.get("message", ""))
                    resp["result"] = True
                else:
                    resp["error"] = {"type": "RuntimeError", "message": f"Unknown method {method}"}
            except (delta.DeltaError, SandboxError):
                _kill_process_tree(proc)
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

            try:
                proc.stdin.write(json.dumps(resp) + "\n")
                proc.stdin.flush()
            except BrokenPipeError:
                break

        rem_wait = max(0.1, deadline - time.monotonic())
        proc.wait(timeout=rem_wait)
    except subprocess.TimeoutExpired:
        _kill_process_tree(proc)
        gw.console("error", "Bot ran too long and was stopped.")
        raise SandboxError("Bot ran too long and was stopped")
    finally:
        _kill_process_tree(proc)
