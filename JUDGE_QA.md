# Judge Q&A — Bot Pre-Flight Test

*Every answer below reflects what is actually implemented in the codebase.*

---

### 1. Why run uploaded bots in a subprocess sandbox?
Untrusted Python code must never execute inside the FastAPI server process where environment variables, API keys, and in-memory state live. `sandbox.py` launches `sandbox_worker.py` in a separate subprocess with a stripped environment (`PATH` and `PYTHONIOENCODING` only) communicating over line-delimited JSON stdin/stdout.

### 2. Why are imports and builtins restricted?
Both AST validation (`validate_safe_for_sandbox` in `sandbox.py`) and runtime `safe_builtins` / `_safe_import` in `sandbox_worker.py` restrict imports strictly to `math`, `time`, `typing`, `dataclasses`, `json`, and `decimal`, and forbid `open`, `eval`, `exec`, `compile`, `__import__`, `globals`, `locals`, `vars`, `getattr`, `setattr`, `delattr`, `hasattr`, `breakpoint`, `input`, `memoryview`, and `__dunder__` attribute access. This prevents file reads/writes, network calls outside the fault-injecting gateway, and subprocess spawning. Resource caps stop runaway bots via `SANDBOX_TIMEOUT` (default `20s`), `SANDBOX_MAX_OUTPUT_BYTES` (`256 KB`), `MAX_ORDERS_PER_RUN` (`25`), and `SANDBOX_MAX_MEMORY_MB` (`128 MB`, enforced via `tracemalloc` peak checks plus OS `RLIMIT_AS` on POSIX / `GetProcessMemoryInfo` polling on Windows).

### 3. How are verdicts computed? Can AI override pass/fail?
AI **never** decides verdicts. `engine._evaluate_verdict` uses deterministic rules over the exchange ledger (`delta.list_orders_detailed`), gateway counters (`runaway`, `invalid_quantity`, `placed_after_lookup_failure`, `worker_exception`, `backoff_used`, `alerted`), and static AST findings (`R1`–`R8`):
- **`FAILED`**: duplicate orders (`>= 2`), missing/zero orders without valid alert, unhandled crash, runaway retries, wrong position, placed after failed lookup, or rate-limit retry with zero sleep.
- **`LUCKY`**: final order count/position happens to be valid, but the bot swallowed a fault without alerting or has severe static risks (`R1`, `R2`, `R4`, `R5`, `R6`, `R7`, `R8`).
- **`SAFE`**: orders and final position match expected and no risky code patterns remain.

### 4. How are AI fixes verified?
`POST /api/ai-explain` is strictly opt-in (only triggered when the user clicks Explain/Propose with AI). Any candidate patch—whether proposed by AI or by `fixer._minimal_rule_based_patch`—is parsed, checked against `validate_safe_for_sandbox`, and executed across **all 5 core failure scenarios** (`validate_suite_fix`) inside an isolated thread-local mock exchange before being marked `Verified in sandbox`. Unverified or failing patches are marked `failed` and cannot be auto-applied.

### 5. What happens if there is no AI API key or the API fails?
Nothing blocks or crashes. Stress tests, verdicts, trace replay, static AST analysis, rule-based patching, sandbox verification, and `approve-fix-suite` all run locally with zero external API calls. When `ai.configured()` is false or an AI call fails, `/api/ai-explain` returns `ai_unavailable: true` alongside static findings, a cached verified demo explanation for `blind_retry`, and a deterministic sandbox-verified rule patch.

### 6. Is uploaded bot code kept private?
Uploaded code is kept in a bounded in-memory LRU (`UPLOADED_BOTS`) for the server session and executed only inside the isolated subprocess sandbox. **Bot code is never sent to any external LLM during `/api/bots/upload`, `/api/run`, or `/api/run-suite`**—it is only sent if the user explicitly clicks **Explain with AI** while an AI key is configured.

### 7. How realistic are the failures, and what is NOT covered?
The five failures (`reply_lost`, `never_arrived`, `exchange_down`, `late_arrival`, `rejected`) model real distributed-systems failure modes around order placement (dropped replies after exchange acceptance, pre-ingress drops, 503 lookup outages, delayed execution after client timeout, and HTTP 429 rate-limit loops), plus HTTP 502 (`error_but_kept`) in single runs.  
**Not covered:** order-book depth, partial fills, slippage, funding/liquidation, bracket/OCO orders, non-Python bots, and strategy profitability.

### 8. Roadmap
- Add multi-leg/partial-fill and WebSocket stream fault injection (stale order-book / dropped fill events).
- Add Playwright headless browser CI runs alongside `pytest`.
- Support authenticated Delta Exchange Testnet live runs from a dedicated cloud runner with whitelisted static IPv4.
