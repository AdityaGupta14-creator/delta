# Bot Pre-Flight Test

**Can I trust this trading bot with real money?**  
Bot Pre-Flight Test runs Python trading bots inside an isolated subprocess sandbox against a simulated Delta Exchange, injects five realistic network and exchange failures, and uses deterministic rules to classify each run as **SAFE**, **LUCKY**, or **FAILED**.

---

## Quick Start (One Command from a Clean Checkout)

```bash
npm start
```
*(Or `python start.py`)*

This copies `.env.example` to `.env` if missing, builds the Vite frontend if `dist/` is absent, and starts FastAPI at **`http://127.0.0.1:8000`** serving both `/` and `/api/*`.

### Development Mode (Hot Reload)
- **Backend:** `cd preflight-backend/backend && python -m uvicorn main:app --host 127.0.0.1 --port 8000`
- **Frontend:** `npm run dev` (serves `http://localhost:5174` and proxies `/api/*` to `http://127.0.0.1:8000`)

---

## What It Does

1. **1 Bot (`PageBot`)**: Upload a `.py` file or paste Python code (`def my_bot(gw, symbol, size):` or `def run(api, ...):`). Static AST analysis (`R1`–`R8`) highlights risky lines and summarizes findings.
2. **2 Scenario (`PageScenario`)**: Choose a sample bot (`Blind-retry`, `Check-first`, `Wait-and-recheck`, `Capped-retry`, `Stop-and-alert`, `Silent-error`) or your uploaded bot, pick a failure scenario (`reply_lost`, `never_arrived`, `exchange_down`, `late_arrival`, `rejected`, `error_but_kept`, `auto`, or `none` control run), and configure contract, side, and size.
3. **3 Test run (`PageTestRun`)**: Watch an interactive step-by-step timeline and action inspector with Events, API logs, Network, Errors, Orders, and Source tabs.
4. **4 Result and fix (`PageResultFix`)**: Displays the deterministic verdict (`PASS` / `FAIL` / `Can't check`, backed by backend `SAFE` / `LUCKY` / `FAILED` rules with lucky-pass warnings), raw exchange evidence, exposure calculator, validated diff/full corrected code, **Approve fix and retest**, and **Before and after** comparison.

*(The backend also exposes `/api/run-suite`, `/api/ai-explain`, `/api/approve-fix-suite`, and `/api/compare`.)*

---

## Architecture

- **Backend (`preflight-backend/backend/`)**:
  - `main.py`: FastAPI endpoints (`/api/config`, `/api/bots/upload`, `/api/run`, `/api/run-suite`, `/api/ai-explain`, `/api/approve-fix`, `/api/approve-fix-suite`, `/api/compare`), rate limiting, and SPA static serving.
  - `clock.py`: Deterministic `SimClock` and SHA-256 seeded run IDs/order IDs/mark prices (zero wall-clock jitter in deterministic mock mode).
  - `sandbox.py` & `sandbox_worker.py`: Isolated subprocess runner with stripped environment (`PATH`, `PYTHONIOENCODING`), import allow-list (`math`, `time`, `typing`, `dataclasses`, `json`, `decimal`), blocked builtins (`open`, `eval`, `exec`, `compile`, `__import__`, `globals`, `locals`, `vars`, `getattr`, `setattr`, `delattr`, `hasattr`, `breakpoint`, `input`, `memoryview`), `SANDBOX_TIMEOUT`, stdout cap (`SANDBOX_MAX_OUTPUT_BYTES`), and memory caps (`tracemalloc` + OS `RLIMIT_AS` / `GetProcessMemoryInfo`).
  - `analysis.py`: Static Python AST rules `R1`–`R8`.
  - `engine.py`: Fault-injecting `Gateway`, virtual `late_arrival` timer, runaway order cap (`MAX_ORDERS_PER_RUN`), and deterministic 3-state verdict checker (`SAFE`, `LUCKY`, `FAILED`).
  - `fixer.py` & `ai.py`: Rule-based minimal patching + explicit opt-in AI explanation/fix proposal (`POST /api/ai-explain`) with cached offline demo fallback and full 5-scenario validation (`validate_suite_fix`).
  - `delta.py` & `csv_data.py`: Isolated mock exchange, optional historical Delta CSV replay, and optional Delta Demo REST client.
- **Frontend (`project-bolt-sb1-5x8hcjvw/project/`)**: React 18 + TypeScript + Tailwind CSS + `react-resizable-panels`.

---

## What Is Tested

Run the automated backend suite anytime (no API keys required):
```bash
cd preflight-backend/backend
python -m pytest -v
```
- **Unit & Matrix Tests**: `SimClock`, 3-state verdicts across all sample bots × scenarios, `R1`–`R8` AST checks, 20-run determinism assertions, 5-scenario suite & before/after fix verification, deliberate bad-fix rejection, upload validation for empty/binary/syntax/signature/1000-order bots, sandbox import/file/network/timeout/memory limits, and no-AI-key end-to-end operation.
- **Frontend Quality**: `npm run typecheck`, `npm run lint`, and `npm run build`.

---

## Limitations (Honest Scope)

- **Five core failure modes**: Models `reply_lost`, `never_arrived`, `exchange_down`, `late_arrival`, and `rejected` (plus single-run `error_but_kept`), not partial fills, order-book depth, slippage, liquidation, or bracket/OCO orders.
- **Simulated exchange**: In-memory / CSV replay fills market/limit requests deterministically without live order-book matching.
- **Python bots only**: Supports `def my_bot(gw, symbol, size):` gateway bots and `def run(api, ...):` Delta REST adapter bots using allow-listed stdlib modules.
- **Safety vs. profitability**: Passing pre-flight checks verifies order-handling resilience against injected faults—it **does not** prove trading strategy profitability or guarantee safety in live markets.
