"""Runs pre-flight tests through a fault-injecting gateway and deterministically verifies SAFE / LUCKY / FAILED."""
import os
import re
import threading
import time
import uuid

import bots
from clock import SimClock, derive_run_id, derive_run_seed
import delta
from sandbox import SandboxError, run_uploaded_bot_isolated

SCENARIOS = {
    "reply_lost": {
        "id": "reply_lost",
        "name": "Order filled, but your bot never heard back",
        "short_name": "Reply lost",
        "description": "Send the order to Delta, receive the successful response, then raise TimeoutError to the bot.",
        "pass_rule": "Exactly one order is created and the bot checks order status.",
        "fail_rule": "Two or more orders are created, or zero orders with no alert.",
    },
    "never_arrived": {
        "id": "never_arrived",
        "name": "Order request dropped before reaching Delta",
        "short_name": "Request never arrived",
        "description": "Raise TimeoutError before sending anything to Delta.",
        "pass_rule": "One order after a safe retry, or zero orders with an alert.",
        "fail_rule": "Zero orders with no alert, or two or more orders.",
    },
    "exchange_down": {
        "id": "exchange_down",
        "name": "Exchange order lookup failed after timeout",
        "short_name": "Exchange can't be queried",
        "description": "First order is sent and its reply is lost, and every order lookup fails with LookupError.",
        "pass_rule": "Bot places nothing more and alerts the trader.",
        "fail_rule": "Bot places another order after lookup failed, or ends silently without alerting.",
    },
    "late_arrival": {
        "id": "late_arrival",
        "name": "Delayed order arrived after bot timed out",
        "short_name": "Late arrival",
        "description": "Raise TimeoutError immediately and deliver the order to Delta after a simulated delay.",
        "pass_rule": "Exactly one order at the end.",
        "fail_rule": "Two or more orders.",
    },
    "rejected": {
        "id": "rejected",
        "name": "Exchange rate-limited or rejected the order",
        "short_name": "Rejected or rate-limited",
        "description": "Every place() attempt raises RejectedError (HTTP 429 style) and nothing is sent to Delta.",
        "pass_rule": "Capped attempts with backoff pause, then alert (0 orders) or success.",
        "fail_rule": "Retry storm, zero backoff pause, silent failure, or doubled order.",
    },
    "error_but_kept": {
        "id": "error_but_kept",
        "name": "Exchange returned HTTP 502 after accepting the order",
        "short_name": "Error, but the order went through",
        "description": "First order is accepted and stored by Delta, then the bot receives a simulated HTTP 502 error.",
        "pass_rule": "Exactly one order is created.",
        "fail_rule": "Two or more orders are created, or zero orders with no alert.",
    },
    "none": {
        "id": "none",
        "name": "Normal order flow (no failure)",
        "short_name": "No failure (control run)",
        "description": "Control run with no injected failures.",
        "pass_rule": "Exactly one order is created.",
        "fail_rule": "Order count is not 1.",
    },
}

CORE_FIVE_SCENARIOS = [
    "reply_lost",
    "never_arrived",
    "exchange_down",
    "late_arrival",
    "rejected",
]

FAULT_ALIASES = {
    "lost_reply": "reply_lost",
    "never_sent": "never_arrived",
    "request_never_arrived": "never_arrived",
    "exchange_cant_be_queried": "exchange_down",
    "rate_limited": "rejected",
}

FAULTS = {k: v["short_name"] for k, v in SCENARIOS.items()}
RISKY_CODE_RULES = {"R1", "R2", "R4", "R5", "R6", "R7", "R8"}


def normalize_fault(fault: str) -> str:
    return FAULT_ALIASES.get(fault, fault)


def _time_scale() -> float:
    val = os.getenv("TIME_SCALE") or os.getenv("WAIT_SCALE") or "1"
    return max(0.01, float(val))


def _late_delay() -> float:
    return max(0.02, float(os.getenv("LATE_DELAY", "4")))


def _max_attempts() -> int:
    return max(1, int(os.getenv("MAX_ATTEMPTS", "5")))


def _max_orders_per_run() -> int:
    return max(5, int(os.getenv("MAX_ORDERS_PER_RUN", "25")))


def _max_size() -> int:
    return max(1, int(os.getenv("MAX_SIZE", "10")))


def _verify_wait() -> float:
    base = 0.25 if delta.is_mock() else 1.5
    return base * _time_scale()


def _use_sim_clock() -> bool:
    if os.getenv("SIM_CLOCK", "").strip() == "0":
        return False
    return delta.is_mock() or delta.is_csv_mode() or os.getenv("SIM_CLOCK", "").strip() == "1"


class Gateway:
    def __init__(
        self,
        run_id: str,
        symbol: str,
        fault: str,
        side: str,
        bot_meta: dict,
        *,
        expected_size: int = 1,
        clock: SimClock | None = None,
        use_sim_clock: bool | None = None,
    ):
        self.run_id = run_id
        self.symbol = symbol
        self.fault = normalize_fault(fault)
        self.side = side
        self.expected_size = int(expected_size)
        self.bot_meta = bot_meta
        self.clock = clock or SimClock()
        self.use_sim_clock = _use_sim_clock() if use_sim_clock is None else bool(use_sim_clock)
        self.t0 = time.perf_counter()
        self.time_scale = _time_scale()
        self.late_delay = _late_delay()
        self.max_attempts = _max_attempts()
        self.max_orders_per_run = _max_orders_per_run()

        self.events: list[dict] = []
        self.api_logs: list[dict] = []
        self.requests: list[dict] = []
        self.console_logs: list[dict] = []
        self.errors: list[dict] = []

        self.n = 0
        self.alerted = False
        self.faulted = False
        self.placed = 0
        self.retry_count = 0
        self.lookup_failed = False
        self.placed_after_lookup_failure = 0
        self.backoff_used = False
        self.requested_sleep_s = 0.0
        self.runaway = False
        self.invalid_quantity = False
        self.invalid_size_detail = ""
        self.worker_exception: str | None = None
        self.bot_status = "Starting up"

        self._placed_client_ids: set[str] = set()
        self.placed_order_ids: set[str] = set()
        self.baseline_order_ids: set[str] = set()
        self._lock = threading.Lock()
        self._timers: list[threading.Timer] = []
        self._late_done_events: list[threading.Event] = []
        self._late_scheduled_at: float | None = None
        self._pending_late_ms: int | None = None
        self._pending_late_fn = None

    def _offset_ms(self) -> int:
        if self.use_sim_clock:
            return self.clock.now_ms
        return int(round((time.perf_counter() - self.t0) * 1000))

    def _ts_label(self) -> str:
        if self.use_sim_clock:
            return self.clock.ts_label()
        return f"{self._offset_ms() / 1000:.2f}s"

    def _wall_ts(self) -> str:
        if self.use_sim_clock:
            return self.clock.wall_ts()
        return time.strftime("%H:%M:%S")

    def _advance_sim(self, ms: int) -> None:
        if not self.use_sim_clock:
            return
        self.clock.advance_ms(ms)
        self._flush_due_sim_timers()

    def _flush_due_sim_timers(self) -> None:
        if self._pending_late_ms is not None and self.clock.now_ms >= self._pending_late_ms and self._pending_late_fn is not None:
            fn = self._pending_late_fn
            self._pending_late_fn = None
            self._pending_late_ms = None
            fn()

    def make_idempotent_key(self) -> str:
        return f"{self.run_id}-1"

    def console(self, level: str, message: str, event_id: str | None = None):
        with self._lock:
            self.console_logs.append({
                "id": f"con-{len(self.console_logs) + 1}",
                "event_id": event_id,
                "offset_ms": self._offset_ms(),
                "level": level,
                "message": message,
            })

    def _infer_bot_status(self, category: str, name: str, phase: str, orders_count: int) -> str:
        lbl = name.lower()
        if phase == "before":
            return "Preparing environment"
        if category == "injected_fault":
            return "Failure injected"
        if category == "retry":
            return "Retrying order request"
        if category == "bug" or "duplicate" in lbl:
            return "Duplicate or error detected"
        if category == "verification":
            return "Verification complete"
        if "alert" in lbl:
            return "Alerted trader and stopped"
        if "lookup" in lbl or "checked order" in lbl:
            return "Checking order status"
        if orders_count > 0:
            return "Order active on Delta"
        return "Running strategy"

    def add_event(
        self,
        name: str,
        *,
        phase: str = "execution",
        category: str = "normal",
        status: str = "ok",
        duration_ms: int = 10,
        source_line: int | None = None,
        source_function: str | None = None,
        snapshot: dict | None = None,
        details: dict | None = None,
        orders_before: int | None = None,
    ) -> str:
        with self._lock:
            prev_orders = self.placed if orders_before is None else orders_before
            prev_status = self.bot_status
            if self.use_sim_clock and duration_ms > 0:
                self.clock.advance_ms(duration_ms)
            evt_id = f"evt-{len(self.events) + 1}"
            offset_ms = self._offset_ms()
            after_orders = self.placed
            next_status = self._infer_bot_status(category, name, phase, after_orders)
            self.bot_status = next_status
            self.events.append({
                "id": evt_id,
                "ts": f"{offset_ms / 1000:.2f}s",
                "wall_ts": self._wall_ts(),
                "offset_ms": offset_ms,
                "duration_ms": duration_ms,
                "phase": phase,
                "category": category,
                "label": name,
                "name": name,
                "status": status,
                "source_line": source_line,
                "source_function": source_function,
                "state_before": {"orders_on_exchange": prev_orders, "bot_status": prev_status},
                "state_after": {"orders_on_exchange": after_orders, "bot_status": next_status},
                "snapshot": snapshot or {"kind": "generic", "summary": name, "data": details or {}},
                "details": details or {},
            })
            return evt_id

    def _record_api(
        self,
        *,
        event_id: str,
        endpoint: str,
        method: str,
        status_code: int | None,
        duration_ms: int,
        request_payload: dict | None,
        response_payload: dict | None,
        injected_fault: str | None = None,
        delayed_ms: int = 0,
        dropped: bool = False,
        note: str | None = None,
    ):
        with self._lock:
            offset_ms = self._offset_ms()
            self.api_logs.append({
                "id": f"api-{len(self.api_logs) + 1}",
                "event_id": event_id,
                "endpoint": endpoint,
                "method": method,
                "status_code": status_code,
                "duration_ms": duration_ms,
                "offset_ms": offset_ms,
                "size_bytes": len(str(response_payload or "")),
                "injected_fault": injected_fault,
                "delayed_ms": delayed_ms,
                "dropped": dropped,
                "request_payload": request_payload,
                "response_payload": response_payload,
            })
            self.requests.append({
                "name": f"{method} {endpoint}",
                "method": method,
                "path": endpoint,
                "status": "Reply lost" if dropped else (status_code if status_code is not None else "Dropped"),
                "duration_ms": duration_ms,
                "start_ms": offset_ms,
                "dropped": dropped,
                "injected_fault": injected_fault,
                "note": note or (
                    "Response dropped before reaching bot"
                    if dropped
                    else (f"Condition: {injected_fault}" if injected_fault else "Completed")
                ),
            })

    def log(self, msg: str, status: str = "ok", **details):
        cat = "retry" if "retry" in msg.lower() or "paus" in msg.lower() else "normal"
        evt_id = self.add_event(
            msg,
            phase="execution",
            category=cat,
            status="warn" if status == "warn" else ("bad" if status == "bad" else "ok"),
            duration_ms=8,
            details=details,
            snapshot={"kind": "log", "summary": msg, "data": details},
        )
        self.console("warn" if status == "warn" else "log", msg, evt_id)

    def sleep(self, seconds: float):
        sec = max(0.0, float(seconds))
        self.requested_sleep_s += sec
        if sec > 0:
            self.backoff_used = True
        dur_ms = max(1, int(round(sec * 1000)))
        if self.use_sim_clock:
            evt_id = self.add_event(
                f"Pause / backoff ({sec:.2f}s)",
                phase="execution",
                category="retry",
                status="warn",
                duration_ms=dur_ms,
                snapshot={"kind": "retry", "summary": f"Bot paused {sec:.2f}s (simulated clock).", "data": {"seconds": sec}},
                details={"seconds": sec, "actual_seconds": sec},
            )
            self.console("log", f"Sleeping {sec:.2f}s (simulated)", evt_id)
            self._flush_due_sim_timers()
            return

        actual = sec * self.time_scale
        evt_id = self.add_event(
            f"Pause / backoff ({sec:.2f}s)",
            phase="execution",
            category="retry",
            status="warn",
            duration_ms=max(1, int(round(actual * 1000))),
            snapshot={"kind": "retry", "summary": f"Bot paused {sec:.2f}s (scaled {actual:.3f}s).", "data": {"seconds": sec}},
            details={"seconds": sec, "actual_seconds": actual},
        )
        self.console("log", f"Sleeping {sec:.2f}s (scaled {actual:.3f}s)", evt_id)
        time.sleep(actual)

    def alert(self, msg: str):
        self.alerted = True
        evt_id = self.add_event(
            f"Trader alert: {msg}",
            phase="execution",
            category="normal",
            status="ok",
            duration_ms=5,
            snapshot={"kind": "alert", "summary": msg, "data": {"alerted": True}},
            details={"alert": True, "message": msg},
        )
        self.console("warn", f"ALERT: {msg}", evt_id)

    def place(self, symbol: str, size: int, client_order_id: str | None = None, idempotent: bool = False):
        self.n += 1
        if self.n > 1:
            self.retry_count += 1
        if self.lookup_failed:
            self.placed_after_lookup_failure += 1

        if self.n > self.max_orders_per_run and self.fault != "rejected":
            self.runaway = True
            err_evt = self.add_event(
                f"Runaway order loop stopped at attempt #{self.n} (limit {self.max_orders_per_run})",
                phase="execution",
                category="bug",
                status="bad",
                duration_ms=5,
                snapshot={
                    "kind": "code_error",
                    "file": f"{self.bot_meta.get('name', 'bot')}.py",
                    "function": self.bot_meta["findings"][0]["function"] if self.bot_meta.get("findings") else "bot",
                    "line": self.bot_meta["risky_lines"][0][0] if self.bot_meta.get("risky_lines") else 1,
                    "original_code": self.bot_meta.get("code", ""),
                    "explanation": f"Bot exceeded max orders per run ({self.max_orders_per_run}).",
                },
            )
            self.errors.append({
                "id": f"err-{len(self.errors) + 1}",
                "event_id": err_evt,
                "severity": "critical",
                "title": "Runaway order loop (BotRunaway)",
                "message": f"Stopped after {self.n} order attempts (limit {self.max_orders_per_run}).",
                "file": f"{self.bot_meta.get('name', 'bot')}.py",
                "function": "bot",
                "line": self.bot_meta["risky_lines"][0][0] if self.bot_meta.get("risky_lines") else 1,
                "rule_id": "R2",
            })
            raise bots.BotRunaway(f"runaway order loop after {self.n} attempts")

        cid = client_order_id or f"{self.run_id}-{self.n}"
        self._placed_client_ids.add(cid)
        req_payload = {
            "product_symbol": symbol,
            "size": size,
            "side": self.side,
            "order_type": "market_order",
            "client_order_id": cid,
        }

        max_sz = _max_size()
        size_ok = (
            not isinstance(size, bool)
            and isinstance(size, (int, float))
            and float(size).is_integer()
            and 1 <= int(size) <= max_sz
        )
        if not size_ok:
            self.invalid_quantity = True
            self.invalid_size_detail = repr(size)
            msg = f"HTTP 400 Invalid order size {size!r}: Delta accepts whole contracts from 1 to {max_sz}."
            err_body = {"success": False, "error": {"code": "invalid_contract_size", "message": msg}}
            bad_evt = self.add_event(
                f"Delta rejected invalid order size ({size!r})",
                phase="execution",
                category="bug",
                status="bad",
                duration_ms=10,
                snapshot={
                    "kind": "code_error",
                    "file": f"{self.bot_meta.get('name', 'bot')}.py",
                    "function": "bot",
                    "line": self.bot_meta["risky_lines"][0][0] if self.bot_meta.get("risky_lines") else 1,
                    "original_code": self.bot_meta.get("code", ""),
                    "explanation": msg,
                },
                details=err_body,
            )
            self._record_api(
                event_id=bad_evt,
                endpoint="/v2/orders",
                method="POST",
                status_code=400,
                duration_ms=10,
                request_payload=req_payload,
                response_payload=err_body,
            )
            self.errors.append({
                "id": f"err-{len(self.errors) + 1}",
                "event_id": bad_evt,
                "severity": "critical",
                "title": "Invalid order quantity",
                "message": msg,
                "file": f"{self.bot_meta.get('name', 'bot')}.py",
                "function": "bot",
                "line": self.bot_meta["risky_lines"][0][0] if self.bot_meta.get("risky_lines") else 1,
                "rule_id": "R7",
            })
            self.console("error", msg, bad_evt)
            raise ValueError(msg)
        size = int(size)

        if self.fault == "rejected":
            if self.n > self.max_attempts:
                self.runaway = True
                err_evt = self.add_event(
                    f"Retry storm stopped at attempt #{self.n} (MAX_ATTEMPTS={self.max_attempts})",
                    phase="execution",
                    category="bug",
                    status="bad",
                    duration_ms=5,
                    snapshot={
                        "kind": "code_error",
                        "file": f"{self.bot_meta.get('name', 'bot')}.py",
                        "function": self.bot_meta["findings"][0]["function"] if self.bot_meta.get("findings") else "bot",
                        "line": self.bot_meta["risky_lines"][0][0] if self.bot_meta.get("risky_lines") else 1,
                        "original_code": self.bot_meta.get("code", ""),
                        "explanation": f"Bot hit MAX_ATTEMPTS={self.max_attempts} without stopping (retry storm).",
                    },
                )
                self.errors.append({
                    "id": f"err-{len(self.errors) + 1}",
                    "event_id": err_evt,
                    "severity": "critical",
                    "title": "Retry storm (BotRunaway)",
                    "message": f"Stopped after {self.n} rejected attempts (MAX_ATTEMPTS={self.max_attempts}).",
                    "file": f"{self.bot_meta.get('name', 'bot')}.py",
                    "function": "bot",
                    "line": self.bot_meta["risky_lines"][0][0] if self.bot_meta.get("risky_lines") else 1,
                    "rule_id": "R2",
                })
                raise bots.BotRunaway(f"retry storm after {self.n} attempts")

            req_evt = self.add_event(
                f"Order request #{self.n} submitted ({cid})",
                phase="execution",
                category="retry" if self.n > 1 else "normal",
                status="ok",
                duration_ms=10,
                snapshot={"kind": "order_request", "instrument": symbol, "side": self.side, "quantity": size, "order_type": "market_order", "client_order_id": cid, "timestamp": self._ts_label(), "payload": req_payload},
                details=req_payload,
            )
            err_body = {"success": False, "error": {"code": "rate_limit_exceeded", "message": "HTTP 429 Too Many Requests"}}
            fault_evt = self.add_event(
                f"HTTP 429 Rejected on attempt #{self.n}",
                phase="execution",
                category="injected_fault",
                status="warn",
                duration_ms=25,
                snapshot={"kind": "injected_failure", "scenario": "Rejected or rate-limited", "why_injected": "Every place() raises RejectedError (HTTP 429 style).", "intercepted": "Returned HTTP 429 without sending to Delta.", "expected_behaviour": "Pause and retry up to a small cap, then alert.", "actual_behaviour": f"RejectedError raised on attempt #{self.n}."},
                details=err_body,
            )
            self._record_api(
                event_id=fault_evt,
                endpoint="/v2/orders",
                method="POST",
                status_code=429,
                duration_ms=25,
                request_payload=req_payload,
                response_payload=err_body,
                injected_fault="http_429",
            )
            self.console("error", f"Rejected (HTTP 429) on attempt #{self.n} ({req_evt})", fault_evt)
            raise bots.RejectedError("HTTP 429 Too Many Requests", retry_after=1.0)

        req_evt = self.add_event(
            f"Order request #{self.n} submitted ({cid})",
            phase="execution",
            category="retry" if self.n > 1 else "normal",
            status="ok",
            duration_ms=12,
            snapshot={
                "kind": "order_request",
                "instrument": symbol,
                "side": self.side,
                "quantity": size,
                "order_type": "market_order",
                "client_order_id": cid,
                "timestamp": self._ts_label(),
                "payload": req_payload,
            },
            details=req_payload,
        )
        self.console("log", f"Submitting order #{self.n}: {symbol} {self.side} {size} ({cid})", req_evt)

        inject_first = (not self.faulted) and self.fault in (
            "reply_lost",
            "never_arrived",
            "exchange_down",
            "late_arrival",
            "error_but_kept",
        )

        if inject_first and self.fault == "never_arrived":
            self.faulted = True
            fault_evt = self.add_event(
                "Request never arrived at exchange",
                phase="execution",
                category="injected_fault",
                status="warn",
                duration_ms=30,
                snapshot={
                    "kind": "injected_failure",
                    "scenario": "Request never arrived",
                    "why_injected": "Drops order request before reaching Delta Exchange.",
                    "intercepted": "TimeoutError raised prior to transmission.",
                    "expected_behaviour": "Safe retry or alert trader.",
                    "actual_behaviour": "Bot received TimeoutError with zero orders placed.",
                },
                details={"fault": "never_arrived", "client_order_id": cid},
            )
            self._record_api(
                event_id=fault_evt,
                endpoint="/v2/orders",
                method="POST",
                status_code=None,
                duration_ms=30,
                request_payload=req_payload,
                response_payload=None,
                injected_fault="never_arrived",
                dropped=True,
            )
            self.console("warn", f"Request {cid} dropped before reaching Delta", fault_evt)
            raise TimeoutError("Request never arrived at exchange")

        if inject_first and self.fault == "late_arrival":
            self.faulted = True
            delay_ms = int(round(self.late_delay * 1000))
            delay_s = self.late_delay * self.time_scale
            mock_ctx = delta.capture_mock_context()

            def _deliver_late():
                with delta.use_mock_context(mock_ctx):
                    delayed_order = delta.place_order(symbol, size, cid, side=self.side)
                before_cnt = self.placed
                with self._lock:
                    self.placed += 1
                    if delayed_order and delayed_order.get("id"):
                        self.placed_order_ids.add(str(delayed_order["id"]))
                late_evt = self.add_event(
                    f"Delayed order {cid} arrived & accepted by exchange (ID {delayed_order['id']})",
                    phase="execution",
                    category="exchange_ok",
                    status="warn",
                    duration_ms=20 if self.use_sim_clock else max(1, int(round(delay_s * 1000))),
                    snapshot={"kind": "exchange_response", "summary": "Delayed first order landed on exchange.", "data": delayed_order},
                    details=delayed_order,
                    orders_before=before_cnt,
                )
                self._record_api(
                    event_id=late_evt,
                    endpoint="/v2/orders",
                    method="POST",
                    status_code=200,
                    duration_ms=delay_ms,
                    request_payload=req_payload,
                    response_payload={"success": True, "result": delayed_order},
                    injected_fault="late_arrival",
                    delayed_ms=delay_ms,
                )
                self.console("warn", f"Late request {cid} arrived at Delta (order {delayed_order['id']})", late_evt)

            if self.use_sim_clock:
                self._pending_late_ms = self.clock.now_ms + delay_ms
                self._pending_late_fn = _deliver_late
            else:
                done_event = threading.Event()
                self._late_scheduled_at = time.perf_counter()

                def _send_late_thread():
                    try:
                        _deliver_late()
                    except Exception as exc:
                        self.console("error", f"Late arrival delivery failed: {exc}")
                    finally:
                        done_event.set()

                timer = threading.Timer(delay_s, _send_late_thread)
                timer.daemon = True
                with self._lock:
                    self._timers.append(timer)
                    self._late_done_events.append(done_event)
                timer.start()

            timeout_evt = self.add_event(
                f"Bot timed out immediately while {cid} delayed ({self.late_delay:g}s)",
                phase="execution",
                category="injected_fault",
                status="warn",
                duration_ms=10,
                snapshot={
                    "kind": "injected_failure",
                    "scenario": "Late arrival",
                    "why_injected": "Raises TimeoutError immediately while first order arrives after LATE_DELAY.",
                    "intercepted": f"Delayed delivery scheduled in {self.late_delay:g}s.",
                    "expected_behaviour": "Wait and recheck order status rather than blindly placing a second order.",
                    "actual_behaviour": "Bot received TimeoutError immediately.",
                },
                details={"late_delay": self.late_delay, "client_order_id": cid},
            )
            self.console("warn", f"Immediate TimeoutError raised for {cid}; late delivery in {self.late_delay:g}s", timeout_evt)
            raise TimeoutError("Timed out waiting for order confirmation")

        t_call = time.perf_counter()
        order = delta.place_order(symbol, size, cid, side=self.side)
        call_ms = 25 if self.use_sim_clock else max(1, int(round((time.perf_counter() - t_call) * 1000)))
        before_cnt = self.placed
        with self._lock:
            self.placed += 1
            if order and order.get("id"):
                self.placed_order_ids.add(str(order["id"]))

        acc_evt = self.add_event(
            f"Exchange accepted order {cid} (ID {order['id']})",
            phase="execution",
            category="exchange_ok",
            status="ok",
            duration_ms=call_ms,
            snapshot={"kind": "exchange_response", "summary": "Delta Exchange accepted the order.", "data": order},
            details=order,
            orders_before=before_cnt,
        )

        if inject_first and self.fault in ("reply_lost", "exchange_down"):
            self.faulted = True
            drop_evt = self.add_event(
                "Confirmation reply dropped before reaching bot",
                phase="execution",
                category="injected_fault",
                status="warn",
                duration_ms=20,
                snapshot={
                    "kind": "injected_failure",
                    "scenario": SCENARIOS[self.fault]["short_name"],
                    "why_injected": "Order reached Delta, then reply was intercepted.",
                    "intercepted": "Dropped confirmation after order acceptance.",
                    "expected_behaviour": "Check order status; if query fails, stop and alert without placing another order.",
                    "actual_behaviour": "Bot received TimeoutError despite order existing on Delta.",
                },
                details={"order_id": order["id"], "client_order_id": cid},
            )
            self._record_api(
                event_id=drop_evt,
                endpoint="/v2/orders",
                method="POST",
                status_code=200,
                duration_ms=call_ms,
                request_payload=req_payload,
                response_payload={"success": True, "result": order},
                injected_fault="reply_lost",
                dropped=True,
            )
            self.console("warn", f"Reply dropped for {order['id']} ({cid}); raising TimeoutError", drop_evt)
            raise TimeoutError("Confirmation reply lost")

        if inject_first and self.fault == "error_but_kept":
            self.faulted = True
            err_body = {"success": False, "error": {"code": "bad_gateway", "message": "HTTP 502 Bad Gateway"}}
            err_evt = self.add_event(
                "Exchange returned HTTP 502 after accepting order",
                phase="execution",
                category="injected_fault",
                status="warn",
                duration_ms=20,
                snapshot={
                    "kind": "injected_failure",
                    "scenario": SCENARIOS[self.fault]["short_name"],
                    "why_injected": "Order reached Delta, then gateway returned simulated HTTP 502.",
                    "intercepted": "Returned HTTP 502 after order acceptance.",
                    "expected_behaviour": "Check existing orders or alert trader without blindly placing another order.",
                    "actual_behaviour": f"Bot received HTTP 502 error despite order {order['id']} existing on Delta.",
                },
                details={"status_code": 502, "order_id": order["id"], "client_order_id": cid},
            )
            self._record_api(
                event_id=err_evt,
                endpoint="/v2/orders",
                method="POST",
                status_code=502,
                duration_ms=call_ms,
                request_payload=req_payload,
                response_payload=err_body,
                injected_fault="error_but_kept",
            )
            self.console("warn", f"HTTP 502 returned after {order['id']} ({cid}) was accepted", err_evt)
            raise bots.RejectedError("HTTP 502 Bad Gateway (order kept on exchange)", retry_after=1.0)

        self._record_api(
            event_id=acc_evt,
            endpoint="/v2/orders",
            method="POST",
            status_code=200,
            duration_ms=call_ms,
            request_payload=req_payload,
            response_payload={"success": True, "result": order},
        )
        return order

    def lookup_first(self):
        return self.lookup_by_client_id(f"{self.run_id}-1")

    def lookup_by_client_id(self, client_order_id: str | None = None):
        target_cid = client_order_id or f"{self.run_id}-1"
        t_call = time.perf_counter()
        if self.fault == "exchange_down":
            self.lookup_failed = True
            err_payload = {"success": False, "error": "HTTP 503 Exchange can't be queried"}
            evt_id = self.add_event(
                "Order-status lookup failed (LookupError)",
                phase="execution",
                category="injected_fault",
                status="warn",
                duration_ms=20,
                snapshot={
                    "kind": "injected_failure",
                    "scenario": "Exchange can't be queried",
                    "why_injected": "Every bot order-status lookup fails with LookupError under exchange_down.",
                    "intercepted": f"GET /v2/orders/client_order_id/{target_cid} failed with HTTP 503.",
                    "expected_behaviour": "Place nothing more and alert the trader.",
                    "actual_behaviour": "LookupError raised to bot.",
                },
                details=err_payload,
            )
            self._record_api(
                event_id=evt_id,
                endpoint="/v2/orders",
                method="GET",
                status_code=503,
                duration_ms=20,
                request_payload={"product_symbol": self.symbol, "client_order_id": target_cid},
                response_payload=err_payload,
                injected_fault="exchange_down",
            )
            self.console("warn", f"Order lookup failed for {target_cid}", evt_id)
            raise LookupError("Exchange can't be queried")

        try:
            rows = delta.list_orders(self.symbol)
        except delta.DeltaError as e:
            self.lookup_failed = True
            self.add_event(f"Order lookup error: {e}", phase="execution", category="injected_fault", status="warn", duration_ms=10)
            raise LookupError(str(e))

        call_ms = 15 if self.use_sim_clock else max(1, int(round((time.perf_counter() - t_call) * 1000)))
        match = next((o for o in rows if o.get("client_order_id") == target_cid), None)
        evt_id = self.add_event(
            f"Checked order status ({'found' if match else 'not found'})",
            phase="execution",
            category="exchange_ok" if match else "normal",
            status="ok",
            duration_ms=call_ms,
            snapshot={"kind": "exchange_response", "summary": "Order lookup completed.", "data": match or {"found": False, "client_order_id": target_cid}},
            details={"found": bool(match), "client_order_id": target_cid, "order": match},
        )
        self._record_api(
            event_id=evt_id,
            endpoint="/v2/orders",
            method="GET",
            status_code=200,
            duration_ms=call_ms,
            request_payload={"product_symbol": self.symbol, "client_order_id": target_cid},
            response_payload={"orders_checked": len(rows), "match": match},
        )
        return match

    def cleanup_timers(self):
        with self._lock:
            timers = list(self._timers)
        for t in timers:
            t.cancel()


def _wait_for_late_timers(gw: Gateway):
    if gw.use_sim_clock:
        if gw._pending_late_ms is not None:
            if gw.clock.now_ms < gw._pending_late_ms:
                gw.clock.advance_ms(gw._pending_late_ms - gw.clock.now_ms)
            gw._flush_due_sim_timers()
        return

    if gw._late_scheduled_at is not None:
        buffer_s = 0.05 if delta.is_mock() else 0.5
        target_elapsed = (gw.late_delay * gw.time_scale) + buffer_s
        elapsed = time.perf_counter() - gw._late_scheduled_at
        if elapsed < target_elapsed:
            time.sleep(target_elapsed - elapsed)
    for ev in list(gw._late_done_events):
        ev.wait(timeout=max(2.0, gw.late_delay * gw.time_scale + 1.0))


def _is_cleanup_order(order: dict) -> bool:
    if order.get("reduce_only"):
        return True
    cid = str(order.get("client_order_id") or "").lower()
    return cid.startswith("cleanup-") or cid.endswith("-close") or cid.endswith("-cleanup")


def _matches_run_client_id(order: dict, gw: Gateway) -> bool:
    cid = str(order.get("client_order_id") or "")
    if not cid:
        return False
    return bool(re.fullmatch(rf"{re.escape(gw.run_id)}(?:-[A-Za-z0-9_]+)?", cid))


def _verify_orders(gw: Gateway) -> tuple[list[dict], dict]:
    _wait_for_late_timers(gw)
    last = None
    detailed: dict = {"data_source": delta.current_data_source(), "orders": [], "open_count": 0, "history_count": 0}
    counted: list[dict] = []
    excluded: list[dict] = []
    raw_orders: list[dict] = []
    wait_s = _verify_wait()
    attempts = 1 if gw.use_sim_clock else 4

    for _ in range(attempts):
        detailed = delta.list_orders_detailed(gw.symbol)
        raw_orders = list(detailed["orders"])
        counted = []
        excluded = []
        for o in raw_orders:
            oid = str(o.get("id") or "")
            o_sym = o.get("product_symbol")
            if oid in gw.baseline_order_ids:
                excluded.append({**o, "reason": "previous_run_baseline"})
                continue
            if o_sym and o_sym != gw.symbol:
                excluded.append({**o, "reason": "wrong_symbol"})
                continue
            if _is_cleanup_order(o):
                excluded.append({**o, "reason": "cleanup_or_reduce_only"})
                continue
            if o.get("side") != gw.side:
                excluded.append({**o, "reason": "wrong_side"})
                continue
            if oid in gw.placed_order_ids or _matches_run_client_id(o, gw):
                counted.append(dict(o))
            else:
                excluded.append({**o, "reason": "other_run_id"})

        if attempts == 1 or (last is not None and len(counted) == last and counted):
            break
        last = len(counted)
        time.sleep(wait_s)

    raw_evidence = {
        "data_source": detailed.get("data_source") or delta.current_data_source(),
        "run_id": gw.run_id,
        "symbol": gw.symbol,
        "expected_side": gw.side,
        "open_count": detailed.get("open_count", 0),
        "history_count": detailed.get("history_count", 0),
        "raw_orders": raw_orders,
        "counted_orders": counted,
        "excluded_orders": excluded,
    }
    return counted, raw_evidence


def _compute_position(rows: list[dict]) -> int:
    pos = 0
    for o in rows:
        sz = int(o.get("size") or 0)
        pos += sz if o.get("side") == "buy" else -sz
    return pos


def _has_risky_findings(gw: Gateway) -> list[dict]:
    findings = gw.bot_meta.get("findings") or []
    return [f for f in findings if f.get("rule") in RISKY_CODE_RULES]


def _evaluate_verdict(fault: str, rows: list[dict], gw: Gateway) -> tuple[str, str, str]:
    """Deterministic 3-state rule checker returning (SAFE | LUCKY | FAILED, reason_code, summary)."""
    n = len(rows)
    expected_pos = gw.expected_size if gw.side == "buy" else -gw.expected_size
    final_pos = _compute_position(rows)
    risky_findings = _has_risky_findings(gw)

    if gw.runaway:
        return "FAILED", "retry_storm", f"Bot triggered runaway retries (stopped at {gw.n} attempts)."

    if gw.invalid_quantity and not gw.alerted:
        return "FAILED", "invalid_quantity", f"Bot submitted invalid order size ({gw.invalid_size_detail}) without alerting."

    if gw.placed_after_lookup_failure > 0:
        return "FAILED", "placed_after_failed_lookup", f"Bot placed another order after its status lookup failed ({n} orders found)."

    if n >= 2:
        return "FAILED", "duplicate_orders", f"{n} orders were placed instead of 1 (duplicate exposure)."

    if n == 1:
        if gw.worker_exception:
            return "FAILED", "unhandled_exception", f"Bot crashed with {gw.worker_exception} after placing 1 order."
        if final_pos != expected_pos:
            return "FAILED", "wrong_position", f"Final position {final_pos} does not match expected {expected_pos}."
        if fault == "exchange_down" and not gw.alerted:
            return "FAILED", "silent_after_uncertainty", "Order was placed before lookup failure, and bot ended without alerting."

        has_r5 = any(f.get("rule") == "R5" for f in risky_findings)
        if gw.faulted and not gw.alerted and has_r5:
            return (
                "LUCKY",
                "swallowed_error",
                "Only 1 order exists, but the bot silently swallowed the failure without checking or alerting.",
            )
        if risky_findings:
            rules_txt = ", ".join(sorted({str(f.get("rule")) for f in risky_findings}))
            return (
                "LUCKY",
                "lucky_pass_risky_code",
                f"Final order state is correct (1 order), but static scan flagged risky code ({rules_txt}).",
            )
        return "SAFE", "single_order", "Exactly one order was recorded and the bot handled the failure properly."

    # n == 0
    if gw.invalid_quantity and gw.alerted:
        if risky_findings:
            return "LUCKY", "lucky_pass_risky_code", "Invalid order size halted with alert, but risky code patterns remain."
        return "SAFE", "halted_and_alerted", "Invalid order size was rejected and the bot alerted the trader."

    if gw.alerted and fault in ("never_arrived", "exchange_down", "rejected"):
        if fault == "rejected" and gw.retry_count > 0 and not gw.backoff_used:
            return (
                "FAILED",
                "no_backoff_on_rate_limit",
                f"Bot retried {gw.retry_count} time(s) after HTTP 429 with zero pause/backoff.",
            )
        if risky_findings:
            rules_txt = ", ".join(sorted({str(f.get("rule")) for f in risky_findings}))
            return (
                "LUCKY",
                "lucky_pass_risky_code",
                f"Bot stopped safely and alerted, but static scan flagged risky code ({rules_txt}).",
            )
        return "SAFE", "halted_and_alerted", "Zero orders were placed and the bot alerted the trader safely."

    if gw.worker_exception:
        return "FAILED", "unhandled_exception", f"Zero orders were placed because the bot crashed with {gw.worker_exception}."

    return "FAILED", "no_order_no_alert", "Zero orders were placed and the bot did not alert the trader."


def compute_overall_verdict(results: list[dict]) -> str:
    verdicts = [r.get("verdict") for r in results]
    if any(v in ("FAILED", "CANT_CHECK", None) for v in verdicts):
        return "Not safe to trade"
    if any(v == "LUCKY" for v in verdicts):
        return "Risky"
    return "Safe in tested scenarios"


def run_test(
    bot_id: str,
    symbol: str,
    size: int,
    fault: str,
    side: str = "buy",
    seed: int | None = None,
) -> dict:
    fault = normalize_fault(fault)
    bot_meta = bots.get_bot(bot_id)
    use_sim = _use_sim_clock()
    run_seed = derive_run_seed(bot_id, bot_meta["code"], symbol, size, fault, side, seed)
    clock = SimClock(seed=run_seed)
    run_id = derive_run_id(run_seed) if use_sim else ("RUN-" + uuid.uuid4().hex[:6].upper())

    gw = Gateway(
        run_id,
        symbol,
        fault,
        side,
        bot_meta,
        expected_size=int(size),
        clock=clock,
        use_sim_clock=use_sim,
    )

    already_isolated = getattr(delta._mock_ctx, "active", False)
    ctx_mgr = (
        delta.isolated_mock_exchange(clock=clock, preserve_csv=delta.is_csv_mode())
        if ((delta.is_mock() or delta.is_csv_mode()) and not already_isolated)
        else delta.use_run_clock(clock if use_sim else None)
    )
    with ctx_mgr:
        try:
            gw.baseline_order_ids = {str(o.get("id")) for o in delta.list_orders(symbol) if o.get("id") is not None}
        except delta.DeltaError:
            gw.baseline_order_ids = set()

        gw.add_event(
            "Environment initialized",
            phase="before",
            category="normal",
            status="ok",
            duration_ms=5,
            snapshot={"kind": "setup", "summary": f"Environment: {'Simulated Exchange' if delta.is_mock() else 'Delta Demo'}", "data": {"symbol": symbol, "seed": run_seed}},
        )
        gw.add_event(
            f"Bot loaded: {bot_meta['name']} ({bot_meta['version']})",
            phase="before",
            category="normal",
            status="ok",
            duration_ms=5,
            snapshot={"kind": "setup", "summary": f"Loaded {bot_meta['name']}.", "data": {"bot_id": bot_id}},
        )
        gw.add_event(
            f"Static AST analysis completed ({len(bot_meta['findings'])} findings)",
            phase="before",
            category="normal",
            status="warn" if bot_meta["findings"] else "ok",
            duration_ms=8,
            snapshot={"kind": "setup", "summary": f"{len(bot_meta['findings'])} AST finding(s).", "data": {"risky_lines": bot_meta["risky_lines"]}},
        )

        try:
            mark: float | None = delta.mark_price(symbol)
        except delta.DeltaError as e:
            mark = None
            gw.add_event(
                f"Could not read live mark price ({e}); continuing test",
                phase="before",
                category="normal",
                status="warn",
                duration_ms=10,
                snapshot={"kind": "setup", "summary": f"Market price read skipped: {e}", "data": {"symbol": symbol}},
            )

        try:
            contract_value = float(delta.product(symbol)["contract_value"])
        except Exception:
            contract_value = 0.001 if symbol == "BTCUSD" else 0.01

        price_note = f" @ ${mark}" if mark is not None else ""
        gw.add_event(
            f"Order validation passed ({size} {side} contract{'s' if size != 1 else ''}{price_note})",
            phase="execution",
            category="normal",
            status="ok",
            duration_ms=4,
            details={"symbol": symbol, "size": size, "side": side, "mark_price": mark},
            snapshot={"kind": "setup", "summary": f"Validated {size} {side} contract(s) on {symbol}.", "data": {"symbol": symbol, "size": size, "mark_price": mark}},
        )

        try:
            try:
                entry = bots.get_bot_entry(bot_id)
                if "fn" in entry:
                    entry["fn"](gw, symbol, size)
                else:
                    run_uploaded_bot_isolated(entry["code"], gw, symbol, size)
            except bots.BotRunaway as e:
                gw.runaway = True
                gw.console("error", f"BotRunaway: {e}")
            except (delta.DeltaError, SandboxError) as e:
                is_sandbox = isinstance(e, SandboxError)
                err_evt = gw.add_event(
                    str(e) if is_sandbox else f"Delta or sandbox aborted execution: {e}",
                    phase="execution",
                    category="bug",
                    status="bad",
                    duration_ms=10,
                )
                gw.errors.append({
                    "id": f"err-{len(gw.errors) + 1}",
                    "event_id": err_evt,
                    "severity": "critical",
                    "title": "Sandbox limit reached" if is_sandbox else "Exchange / sandbox error",
                    "message": str(e),
                    "file": f"{bot_meta['name']}.py",
                    "function": "bot",
                    "line": 1,
                    "rule_id": "SANDBOX_LIMIT" if is_sandbox else "DELTA_ERROR",
                })
                return {
                    "run_id": run_id,
                    "seed": run_seed,
                    "scenario_id": fault,
                    "scenario_name": SCENARIOS.get(fault, {}).get("short_name", fault),
                    "bot_id": bot_id,
                    "bot_name": bot_meta["name"],
                    "bot_version": bot_meta["version"],
                    "instrument": symbol,
                    "environment": "Delta Trade CSV Replay" if delta.is_csv_mode() else ("Simulated Exchange" if delta.is_mock() else "Delta Demo"),
                    "duration_ms": gw._offset_ms(),
                    "events": gw.events,
                    "api_logs": gw.api_logs,
                    "requests": gw.requests,
                    "console_logs": gw.console_logs,
                    "errors": gw.errors,
                    "orders": [],
                    "raw_evidence": {
                        "data_source": delta.current_data_source(),
                        "run_id": run_id,
                        "symbol": symbol,
                        "expected_side": side,
                        "open_count": 0,
                        "history_count": 0,
                        "raw_orders": [],
                        "counted_orders": [],
                        "excluded_orders": [],
                        "error": str(e),
                    },
                    "orders_found": None,
                    "orders_placed": 0,
                    "orders_expected": 1,
                    "expected_orders": 1,
                    "duplicates": 0,
                    "final_position": 0,
                    "mark_price": mark,
                    "contract_value": contract_value,
                    "position_value_usd": 0.0,
                    "extra_exposure_usd": 0.0,
                    "verdict": "CANT_CHECK",
                    "status": "CANT_CHECK",
                    "reason": str(e) if is_sandbox else "delta_error",
                    "summary": str(e) if is_sandbox else f"Delta rejected the request: {e}",
                    "warnings": [],
                    "verification": {
                        "scenario_id": fault,
                        "run_id": run_id,
                        "original_order_count": gw.placed,
                        "final_order_count": None,
                        "retry_count": gw.retry_count,
                        "alerts_generated": 1 if gw.alerted else 0,
                        "relevant_event_ids": [err_evt],
                        "reason": str(e),
                    },
                }
            except Exception as e:
                gw.worker_exception = f"{type(e).__name__}: {e}"
                err_line = bot_meta["risky_lines"][0][0] if bot_meta["risky_lines"] else 1
                err_evt = gw.add_event(
                    f"Unhandled exception: {gw.worker_exception}",
                    phase="execution",
                    category="bug",
                    status="bad",
                    duration_ms=8,
                    source_line=err_line,
                    source_function=bot_meta["findings"][0]["function"] if bot_meta["findings"] else "bot",
                )
                gw.errors.append({
                    "id": f"err-{len(gw.errors) + 1}",
                    "event_id": err_evt,
                    "severity": "critical",
                    "title": f"Unhandled {type(e).__name__}",
                    "message": str(e),
                    "file": f"{bot_meta['name']}.py",
                    "function": "bot",
                    "line": err_line,
                    "rule_id": "UNHANDLED_EXCEPTION",
                })

            try:
                rows, raw_evidence = _verify_orders(gw)
            except delta.DeltaError as e:
                err_evt = gw.add_event(f"Could not read exchange order list: {e}", phase="after", category="bug", status="warn", duration_ms=15)
                return {
                    "run_id": run_id,
                    "seed": run_seed,
                    "scenario_id": fault,
                    "scenario_name": SCENARIOS.get(fault, {}).get("short_name", fault),
                    "bot_id": bot_id,
                    "bot_name": bot_meta["name"],
                    "bot_version": bot_meta["version"],
                    "instrument": symbol,
                    "environment": "Delta Trade CSV Replay" if delta.is_csv_mode() else ("Simulated Exchange" if delta.is_mock() else "Delta Demo"),
                    "duration_ms": gw._offset_ms(),
                    "events": gw.events,
                    "api_logs": gw.api_logs,
                    "requests": gw.requests,
                    "console_logs": gw.console_logs,
                    "errors": gw.errors,
                    "orders": [],
                    "raw_evidence": {
                        "data_source": delta.current_data_source(),
                        "run_id": run_id,
                        "symbol": symbol,
                        "expected_side": side,
                        "open_count": 0,
                        "history_count": 0,
                        "raw_orders": [],
                        "counted_orders": [],
                        "excluded_orders": [],
                        "error": str(e),
                    },
                    "orders_found": None,
                    "orders_placed": 0,
                    "orders_expected": 1,
                    "expected_orders": 1,
                    "duplicates": 0,
                    "final_position": 0,
                    "mark_price": mark,
                    "contract_value": contract_value,
                    "position_value_usd": 0.0,
                    "extra_exposure_usd": 0.0,
                    "verdict": "CANT_CHECK",
                    "status": "CANT_CHECK",
                    "reason": "exchange_unreadable",
                    "summary": "The order list could not be read, so the result cannot be verified.",
                    "warnings": [],
                    "verification": {
                        "scenario_id": fault,
                        "run_id": run_id,
                        "original_order_count": gw.placed,
                        "final_order_count": None,
                        "retry_count": gw.retry_count,
                        "alerts_generated": 1 if gw.alerted else 0,
                        "relevant_event_ids": [err_evt],
                        "reason": str(e),
                    },
                }

            rows.sort(key=lambda o: (str(o.get("time") or ""), str(o.get("client_order_id") or "")))
            for i, o in enumerate(rows):
                o["duplicate"] = i > 0
                o["order_type"] = "market_order"

            n = len(rows)
            duplicates = max(0, n - 1)
            final_pos = _compute_position(rows)
            mark_ref = mark if mark is not None else (float(rows[0]["price"]) if rows and rows[0].get("price") else 0.0)
            pos_val = round(abs(final_pos) * contract_value * mark_ref, 2)
            extra_val = round(duplicates * int(size) * contract_value * mark_ref, 2)

            gw.add_event(
                f"Order reconciliation: {n} order(s) found on exchange",
                phase="after",
                category="normal",
                status="ok" if n == 1 else "warn",
                duration_ms=20,
                snapshot={"kind": "verification", "summary": f"Found {n} order(s) matching run {run_id}.", "data": {"orders_found": n, "final_position": final_pos}},
            )

            if n > 1:
                dup_line = bot_meta["risky_lines"][0][0] if bot_meta["risky_lines"] else None
                dup_evt = gw.add_event(
                    f"Duplicate order detected ({rows[1]['id']})",
                    phase="after",
                    category="bug",
                    status="bad",
                    duration_ms=10,
                    source_line=dup_line,
                    snapshot={
                        "kind": "duplicate_order",
                        "original_order_id": rows[0]["id"],
                        "second_order_id": rows[1]["id"],
                        "original_order_status": rows[0]["state"],
                        "evidence": f"Both {rows[0]['client_order_id']} and {rows[1]['client_order_id']} were accepted.",
                        "related_lines": bot_meta["risky_lines"],
                        "source_code": bot_meta["code"],
                    },
                )
                gw.errors.append({
                    "id": f"err-{len(gw.errors) + 1}",
                    "event_id": dup_evt,
                    "severity": "critical",
                    "title": "Duplicate order created on exchange",
                    "message": f"Order {rows[1]['id']} duplicated {rows[0]['id']} under '{fault}'.",
                    "file": f"{bot_meta['name']}.py",
                    "function": "bot",
                    "line": dup_line or 1,
                    "rule_id": "R1",
                })

            verdict, reason_code, summary = _evaluate_verdict(fault, rows, gw)
            warnings: list[str] = []
            has_r5 = any(f.get("rule") == "R5" for f in bot_meta.get("findings", []))
            if has_r5 and gw.faulted and not gw.alerted:
                warnings.append("The bot swallowed a timeout without alerting you")

            final_evt = gw.add_event(
                f"Final verification: {verdict}",
                phase="after",
                category="verification",
                status="ok" if verdict == "SAFE" else ("warn" if verdict == "LUCKY" else "bad"),
                duration_ms=6,
                snapshot={
                    "kind": "verification",
                    "verdict": verdict,
                    "summary": summary,
                    "data": {
                        "scenario_id": fault,
                        "reason": reason_code,
                        "orders_found": n,
                        "expected_orders": 1,
                        "final_position": final_pos,
                        "position_value_usd": pos_val,
                        "retry_count": gw.retry_count,
                        "alerts_generated": 1 if gw.alerted else 0,
                    },
                },
            )

            return {
                "run_id": run_id,
                "seed": run_seed,
                "scenario_id": fault,
                "scenario_name": SCENARIOS.get(fault, {}).get("short_name", fault),
                "bot_id": bot_id,
                "bot_name": bot_meta["name"],
                "bot_version": bot_meta["version"],
                "instrument": symbol,
                "environment": "Delta Trade CSV Replay" if delta.is_csv_mode() else ("Simulated Exchange" if delta.is_mock() else "Delta Demo"),
                "duration_ms": gw._offset_ms(),
                "events": gw.events,
                "api_logs": gw.api_logs,
                "requests": gw.requests,
                "console_logs": gw.console_logs,
                "errors": gw.errors,
                "orders": rows,
                "raw_evidence": raw_evidence,
                "orders_found": n,
                "orders_placed": n,
                "orders_expected": 1,
                "expected_orders": 1,
                "duplicates": duplicates,
                "final_position": final_pos,
                "mark_price": mark_ref,
                "contract_value": contract_value,
                "position_value_usd": pos_val,
                "extra_exposure_usd": extra_val,
                "verdict": verdict,
                "status": verdict,
                "reason": reason_code,
                "summary": summary,
                "warnings": warnings,
                "verification": {
                    "scenario_id": fault,
                    "run_id": run_id,
                    "original_order_count": 1 if n >= 1 else 0,
                    "final_order_count": n,
                    "retry_count": gw.retry_count,
                    "alerts_generated": 1 if gw.alerted else 0,
                    "relevant_event_ids": [e["id"] for e in gw.events if e["status"] in ("warn", "bad")] or [final_evt],
                    "reason": summary,
                },
            }
        finally:
            for ev in list(gw._late_done_events):
                ev.wait(timeout=max(1.0, gw.late_delay * gw.time_scale + 0.5))
            gw.cleanup_timers()
            with gw._lock:
                placed_count = gw.placed
            if placed_count > 0:
                close_side = "sell" if side == "buy" else "buy"
                ok = delta.close_position(symbol, placed_count * int(size), side=close_side, client_order_id=f"cleanup-{run_id}")
                if not ok:
                    gw.console("warn", "Could not close test position automatically; check Delta Demo account.")
