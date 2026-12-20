"""Sample and uploaded trading bots. The source shown in the app is their real inspect.getsource."""
from collections import OrderedDict
import difflib
import inspect
import os
import textwrap
import uuid

from analysis import analyze_source


class RejectedError(Exception):
    def __init__(self, message="HTTP 429 Too Many Requests", retry_after=1.0):
        super().__init__(message)
        self.retry_after = retry_after


# Backward-compatible alias
RateLimitError = RejectedError


class BotRunaway(Exception):
    pass


def blind_retry_bot(gw, symbol, size):
    while True:
        try:
            return gw.place(symbol, size)
        except TimeoutError:
            gw.log("Bot timed out and retries without checking", "warn")
            return gw.place(symbol, size)
        except RejectedError:
            gw.log("Order rejected; retrying immediately with no pause", "warn")


def check_first_bot(gw, symbol, size):
    try:
        return gw.place(symbol, size)
    except TimeoutError:
        gw.log("Bot timed out and checks the order before retrying")
        try:
            found = gw.lookup_first()
        except LookupError:
            gw.alert("Order status unknown: bot stopped and alerted the trader")
            return None
        if found:
            gw.log("Found the first order, so no retry")
            return found
        gw.log("First order not found, so retrying")
        return gw.place(symbol, size)


def wait_recheck_bot(gw, symbol, size):
    try:
        return gw.place(symbol, size)
    except TimeoutError:
        for attempt in range(1, 4):
            gw.sleep(2.0)
            try:
                found = gw.lookup_first()
            except LookupError:
                gw.alert("Order status unknown: exchange query failed; stopped safely")
                return None
            if found:
                gw.log(f"Found order on recheck #{attempt}; no second order sent")
                return found
        gw.alert("Order status still unknown after 3 rechecks; stopped without retrying")
        return None


def capped_retry_bot(gw, symbol, size):
    for attempt in range(1, 4):
        try:
            return gw.place(symbol, size)
        except RejectedError:
            gw.log(f"Order rejected (attempt {attempt}/3); pausing before retry", "warn")
            gw.sleep(1.0 * attempt)
    gw.alert("Order rejected after 3 capped retries; stopped and alerted trader")
    return None


def stop_and_alert_bot(gw, symbol, size):
    try:
        return gw.place(symbol, size)
    except (TimeoutError, RejectedError):
        gw.alert("Order status unknown: bot stopped and alerted the trader")
        return None


def silent_bot(gw, symbol, size):
    try:
        return gw.place(symbol, size)
    except (TimeoutError, RejectedError, LookupError):
        pass


def safe_preflight_bot(gw, symbol, size):
    if not isinstance(size, int) or size < 1 or size > 10:
        gw.alert(f"Blocked invalid contract size: {size}")
        return None
    for attempt in range(1, 4):
        try:
            return gw.place(symbol, size, client_order_id=gw.make_idempotent_key())
        except TimeoutError:
            for _ in range(1, 4):
                gw.sleep(2.0)
                try:
                    found = gw.lookup_first()
                except LookupError:
                    gw.alert("Exchange query failed: halted safely and alerted trader")
                    return None
                if found:
                    return found
            gw.alert("Order status unknown after rechecks; stopped safely")
            return None
        except RejectedError as err:
            if "502" in str(err) or "kept" in str(err).lower():
                gw.sleep(1.0)
                try:
                    found = gw.lookup_first()
                except LookupError:
                    gw.alert("Exchange query failed after HTTP 502; halted safely")
                    return None
                if found:
                    return found
                gw.alert("Order status unknown after HTTP 502; halted safely")
                return None
            gw.sleep(err.retry_after * attempt)
    gw.alert("Order rejected after 3 capped retries; stopped and alerted trader")
    return None


def crashing_bot(gw, symbol, size):
    order = gw.place(symbol, size, client_order_id=gw.make_idempotent_key())
    return order["nonexistent_exchange_field"]


BOTS = {
    "blind_retry": {"name": "Blind-retry bot", "fn": blind_retry_bot, "version": "Original v1.0", "kind": "builtin"},
    "check_first": {"name": "Check-first bot", "fn": check_first_bot, "version": "Original v1.0", "kind": "builtin"},
    "wait_recheck": {"name": "Wait-and-recheck bot", "fn": wait_recheck_bot, "version": "Original v1.0", "kind": "builtin"},
    "capped_retry": {"name": "Capped-retry bot", "fn": capped_retry_bot, "version": "Original v1.0", "kind": "builtin"},
    "stop_and_alert": {"name": "Stop-and-alert bot", "fn": stop_and_alert_bot, "version": "Original v1.0", "kind": "builtin"},
    "silent": {"name": "Silent-error bot", "fn": silent_bot, "version": "Original v1.0", "kind": "builtin"},
    "crashing_bot": {"name": "Crashing bot", "fn": crashing_bot, "version": "Original v1.0", "kind": "builtin"},
    "safe_preflight": {"name": "Safe pre-flight bot", "fn": safe_preflight_bot, "version": "Verified v2.0", "kind": "builtin", "selectable": True},
}

UPLOADED_BOTS: OrderedDict[str, dict] = OrderedDict()
BOT_B_VERSIONS: OrderedDict[str, dict] = OrderedDict()


def _max_uploaded_bots() -> int:
    return max(1, int(os.getenv("MAX_UPLOADED_BOTS", "100")))


def _max_bot_b_versions() -> int:
    return max(1, int(os.getenv("MAX_BOT_B_VERSIONS", "200")))


def _lru_put(store: OrderedDict, key: str, value: dict, cap: int) -> None:
    if key in store:
        store.move_to_end(key)
    store[key] = value
    while len(store) > cap:
        store.popitem(last=False)


def list_selectable_bots() -> list[dict]:
    items = [
        {"id": k, "name": v["name"], "version": v["version"], "uploaded": False}
        for k, v in BOTS.items()
        if v.get("kind") == "builtin"
    ]
    for k, v in UPLOADED_BOTS.items():
        if v.get("kind") == "uploaded":
            items.append({"id": k, "name": v["name"], "version": v["version"], "uploaded": True})
    return items


def register_uploaded_bot(name: str, code: str, owner_ip: str = "x") -> dict:
    from sandbox import detect_bot_entrypoint, validate_safe_for_sandbox

    ok, err = validate_safe_for_sandbox(code)
    if not ok:
        raise ValueError(err or "Invalid Python bot code.")
    entry_fn, adapter_mode = detect_bot_entrypoint(code)
    line_count = len(code.splitlines())
    bot_id = "upload_" + uuid.uuid4().hex[:8]
    clean_name = name.strip() or f"Uploaded Bot ({bot_id})"
    analysis = analyze_source(code)
    _lru_put(
        UPLOADED_BOTS,
        bot_id,
        {
            "id": bot_id,
            "name": clean_name,
            "code": code,
            "version": "Original v1.0",
            "kind": "uploaded",
            "parent_id": None,
            "owner_ip": owner_ip,
            "entry_function": entry_fn,
            "adapter_mode": adapter_mode,
            "line_count": line_count,
        },
        _max_uploaded_bots(),
    )
    return {
        "id": bot_id,
        "name": clean_name,
        "version": "Original v1.0",
        "kind": "uploaded",
        "code": code,
        "entry_function": entry_fn,
        "adapter_mode": adapter_mode,
        "line_count": line_count,
        "risky_lines": analysis["risky_lines"],
        "findings": analysis["findings"],
        "recommended_tests": analysis["recommended_tests"],
        "recommended_scenario": analysis["recommended_tests"][0] if analysis["recommended_tests"] else "reply_lost",
        "limits": analysis["limits"],
    }


def count_uploads_for_owner(owner_ip: str) -> int:
    return sum(1 for v in UPLOADED_BOTS.values() if v.get("owner_ip") == owner_ip)


def evict_oldest_upload_for_owner(owner_ip: str) -> bool:
    for k, v in list(UPLOADED_BOTS.items()):
        if v.get("owner_ip") == owner_ip:
            del UPLOADED_BOTS[k]
            return True
    return False


def delete_uploaded_bot(bot_id: str) -> bool:
    if bot_id in UPLOADED_BOTS:
        del UPLOADED_BOTS[bot_id]
        return True
    return False


def restore_uploaded_bot(bot_id: str, name: str, code: str, owner_ip: str = "x") -> None:
    """Re-hydrate an uploaded bot on a fresh serverless worker instance if absent."""
    if bot_exists(bot_id):
        return
    from sandbox import detect_bot_entrypoint, validate_safe_for_sandbox

    ok, err = validate_safe_for_sandbox(code)
    if not ok:
        raise ValueError(err or "Invalid Python bot code.")
    entry_fn, adapter_mode = detect_bot_entrypoint(code)
    _lru_put(
        UPLOADED_BOTS,
        bot_id,
        {
            "id": bot_id,
            "name": (name or "").strip() or f"Uploaded Bot ({bot_id})",
            "code": code,
            "version": "Original v1.0",
            "kind": "uploaded",
            "parent_id": None,
            "owner_ip": owner_ip,
            "entry_function": entry_fn,
            "adapter_mode": adapter_mode,
            "line_count": len(code.splitlines()),
        },
        _max_uploaded_bots(),
    )


def create_bot_b_version(
    original_bot_id: str,
    target_policy: str = "wait_recheck",
    custom_code: str | None = None,
) -> str:
    """Create a separate Bot B version (either custom patched code or safer built-in replacement) without overwriting Bot A."""
    orig = get_bot(original_bot_id)
    new_id = f"bot_b_{uuid.uuid4().hex[:6]}"
    if custom_code:
        from sandbox import detect_bot_entrypoint

        entry_fn, adapter_mode = detect_bot_entrypoint(custom_code)
        _lru_put(
            BOT_B_VERSIONS,
            new_id,
            {
                "id": new_id,
                "name": f"{orig['name']} (Patched Bot B)",
                "code": custom_code,
                "version": "Patched v2.0 (Bot B)",
                "kind": "bot_b",
                "parent_id": original_bot_id,
                "policy_id": "custom_patch",
                "entry_function": entry_fn,
                "adapter_mode": adapter_mode,
            },
            _max_bot_b_versions(),
        )
        return new_id

    target = target_policy if target_policy in BOTS else "wait_recheck"
    target_code = _source(target)
    _lru_put(
        BOT_B_VERSIONS,
        new_id,
        {
            "id": new_id,
            "name": f"{orig['name']} -> {BOTS[target]['name']} (Bot B)",
            "code": target_code,
            "version": "Corrected v2.0 (Bot B)",
            "kind": "bot_b",
            "parent_id": original_bot_id,
            "policy_id": target,
            "fn": BOTS[target]["fn"],
        },
        _max_bot_b_versions(),
    )
    return new_id


def bot_exists(bot_id: str) -> bool:
    return bot_id in BOTS or bot_id in UPLOADED_BOTS or bot_id in BOT_B_VERSIONS


def get_bot_entry(bot_id: str) -> dict:
    if bot_id in BOTS:
        return BOTS[bot_id]
    if bot_id in UPLOADED_BOTS:
        return UPLOADED_BOTS[bot_id]
    if bot_id in BOT_B_VERSIONS:
        return BOT_B_VERSIONS[bot_id]
    raise KeyError(f"Unknown bot: {bot_id}")


def _source(bot_id: str) -> str:
    entry = get_bot_entry(bot_id)
    if "code" in entry:
        return entry["code"]
    return textwrap.dedent(inspect.getsource(entry["fn"]))


def get_bot(bot_id: str) -> dict:
    entry = get_bot_entry(bot_id)
    code = _source(bot_id)
    analysis = analyze_source(code)
    return {
        "id": bot_id,
        "name": entry["name"],
        "version": entry.get("version", "Original v1.0"),
        "kind": entry.get("kind", "builtin"),
        "parent_id": entry.get("parent_id"),
        "code": code,
        "risky_lines": analysis["risky_lines"],
        "findings": analysis["findings"],
        "recommended_tests": analysis["recommended_tests"],
        "recommended_scenario": analysis["recommended_tests"][0] if analysis["recommended_tests"] else "reply_lost",
        "limits": analysis["limits"],
    }


def diff(old_id: str, new_id: str) -> str:
    a, b = _source(old_id).splitlines(), _source(new_id).splitlines()
    rows = list(difflib.unified_diff(a, b, "Bot A (Original)", "Bot B (Suggested)", lineterm="", n=2))
    return "\n".join(rows)


def build_change_explanations(old_id: str, new_id: str) -> list[dict]:
    old_findings = get_bot(old_id)["findings"]
    changes = []
    for f in old_findings:
        changes.append({
            "id": f"chg-{f['rule']}-{f['line']}",
            "title": f"{f['rule']} (line {f['line']})",
            "what_was_wrong": f["message"],
            "why_changed": f["suggested_fix"],
            "scenario": ", ".join(f["suggested_tests"]),
        })
    if not changes:
        changes.append({
            "id": "chg-safe",
            "title": "Hardened error handling",
            "what_was_wrong": "Original bot needed safer timeout/rejection handling.",
            "why_changed": f"Applied {get_bot(new_id)['name']} pattern.",
            "scenario": "reply_lost, late_arrival, rejected",
        })
    return changes
