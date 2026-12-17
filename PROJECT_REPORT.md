# Bot Pre-Flight Test — Codebase & Readiness Audit Report

> Audit generated against workspace `c:\Users\Aditya\Desktop\Delta`. No source files were modified. All secret values are `[REDACTED]`.

---

## 1. OVERVIEW

**Bot Pre-Flight Test** lets traders test Python trading bots against controlled exchange failures (lost replies, dropped requests, status-lookup outages, late arrivals, and HTTP 429 rate limits) before risking live capital on Delta Exchange. It runs deterministic Python AST static analysis and pre-order checks, executes the bot through a fault-injecting gateway into either Delta Demo (testnet), historical CSV trade replay, or an in-memory exchange, and deterministically grades `PASS` / `FAIL` / `CANT_CHECK` from actual recorded orders. An optional AI layer explains verified outcomes and proposes a safer replacement policy, which users can retest side-by-side inside a 4-page Playwright-trace-viewer-style React UI.

### Tech Stack & Verified Versions
- **Runtime**: Python `3.14.7`, Node.js `v22.14.0`
- **Backend** (`preflight-backend/backend/requirements.txt`): `fastapi` `0.141.1`, `uvicorn` `0.52.4`, `pydantic` `2.13.5`, `requests` `2.34.2`, `python-dotenv` (`>=1.0`), `pytest` `9.2.0`, `httpx` (`>=0.27`)
- **Frontend** (`project-bolt-sb1-5x8hcjvw/project/package.json`): `react` `^18.3.1`, `react-dom` `^18.3.1`, `vite` `^7.3.7`, `typescript` `~5.5.3`, `tailwindcss` `^3.4.1`, `react-resizable-panels` `^4.27.4`, `framer-motion` `^15.0.3`, `lucide-react` `^0.446.0` (plus unused `@supabase/supabase-js` `^2.57.4`)

### How to Start
- **Backend (`http://127.0.0.1:8000`)**:
  ```bash
  cd preflight-backend/backend
  pip install -r requirements.txt
  python -m uvicorn main:app --host 127.0.0.1 --port 8000
  ```
- **Frontend (`http://localhost:5174/`)**:
  ```bash
  cd project-bolt-sb1-5x8hcjvw/project
  npm install
  npm run dev
  ```

### Folder Tree (2 Levels)
```text
Delta/
├── .git/
├── .gitignore
├── README.md
├── futures-trades-monthly-BTCUSD-2026-12.csv/
│   └── BTCUSD_2026-12.csv            # 471.45 MB historical Delta BTCUSD trade CSV (gitignored)
├── preflight-backend/
│   └── backend/                      # FastAPI service, AST scanner, fault engine, sandbox, tests
└── project-bolt-sb1-5x8hcjvw/
    └── project/                      # React + Vite + TypeScript frontend (port 5174)
```

### Environment Variables (`[REDACTED]` values omitted)
| Variable | Purpose | Default | Status |
|---|---|---|---|
| `DELTA_API_KEY` | Delta Demo API key (`delta.py:30`) | `""` | `SET` (currently holds `[REDACTED]`) |
| `DELTA_API_SECRET` | Delta Demo HMAC secret (`delta.py:30`) | `""` | `SET` (currently holds `[REDACTED]`) |
| `DELTA_BASE_URL` | Delta REST API base URL (`delta.py:13`) | `https://cdn-ind.testnet.deltaex.org` | `SET` |
| `DELTA_DATA_URL` | Alternate public ticker host (`delta.py:14`) | Falls back to `DELTA_BASE_URL` | `UNSET` |
| `DELTA_MOCK` | `"1"` enables in-memory fake exchange (`delta.py:12,22`) | `"0"` (`False`) | `SET` |
| `DELTA_CSV_DIR` | Directory of trade `.csv` files for CSV replay (`csv_data.py:12`) | `""` | `SET` |
| `CSV_DEMO_BALANCE` | Simulated balance in CSV mode (`delta.py:137`) | `"10000"` | `SET` |
| `AI_PROVIDER` | `"gemini"`, `"openai"`, or `"anthropic"` (`ai.py:11`) | Auto-detected from key vars | `SET` |
| `GEMINI_API_KEY` | Gemini API key (`ai.py:25`) | `""` | `SET` |
| `OPENAI_API_KEY` | OpenAI API key (`ai.py:27`) | `""` | `UNSET` |
| `ANTHROPIC_API_KEY` | Anthropic API key (`ai.py:29`) | `""` | `UNSET` |
| `AI_MODEL` | Required model name when AI is enabled (`ai.py:35`) | `None` | `SET` |
| `CONTRACTS` | Allowed contract symbols (`main.py:19`) | `"BTCUSD,ETHUSD"` | `SET` |
| `MAX_SIZE` | Max integer contract size (`main.py:18`) | `"10"` | `SET` |
| `MIN_GAP` | Per-IP cooldown seconds on `/api/run` (`main.py:23`) | `"3.0"` | `SET` |
| `CORS_ORIGINS` | Comma-separated allowed origins (`main.py:29`) | `"*"` | `SET` |
| `LATE_DELAY` | Unscaled seconds before late order delivery (`engine.py:77`) | `"4"` | `UNSET` (uses default) |
| `TIME_SCALE` / `WAIT_SCALE` | Multiplier for sleeps and timers (`engine.py:72`) | `"1"` | `UNSET` (uses default) |
| `MAX_ATTEMPTS` | Attempt cap before `BotRunaway` in `rejected` (`engine.py:81`) | `"5"` | `UNSET` (uses default) |
| `VITE_API_URL` | Frontend backend base URL (`api.ts:17`) | `""` | `SET` |
| `VITE_MOCK` | `"true"` enables frontend sample mode (`api.ts:21`) | `"false"` | `SET` |

---

## 2. BACKEND (`preflight-backend/backend/`)

### Module Summary
- **`main.py`** (`1–356`): Loads `.env` (`lines 4–5`), configures CORS (`lines 27–32`), maintains global `run_lock`, `last_call`, and `RUNS` (`line 33`), and implements all HTTP endpoints (`lines 85–356`).
- **`engine.py`** (`1–910`): Defines `SCENARIOS` (`lines 11–54`), `FAULT_ALIASES` (`lines 56–62`), `Gateway` (`lines 89–579`), `_wait_for_late_timers` (`lines 581–589`), `_verify_orders` (`lines 592–606`), `_evaluate_verdict` (`lines 609–631`), and `run_test` (`lines 634–910`).
- **`bots.py`** (`1–261`): Defines exception classes `RejectedError` / `RateLimitError` / `BotRunaway` (`lines 10–21`), 6 built-in bots (`blind_retry`, `check_first`, `wait_recheck`, `capped_retry`, `stop_and_alert`, `silent`, `lines 24–93`) + `safe_preflight_bot` (`lines 96–118`), `UPLOADED_BOTS`/`BOT_B_VERSIONS` (`lines 131–132`), `register_uploaded_bot` (`lines 147–174`), `create_bot_b_version` (`lines 177–193`), and `difflib` diff generator (`lines 236–261`).
- **`analysis.py`** (`1–285`): AST-only static analyzer implementing rules `R1`–`R6` (`lines 134–256`), ranking recommended scenarios (`lines 259–270`), and outputting `LIMITS_NOTICE` (`lines 12–15`).
- **`precheck.py`** (`1–136`): `run_prechecks` validates whole-number size (`lines 19–41`), symbol existence (`lines 44–74`), `buy`/`sell` side (`lines 77–93`), and best-effort balance (`lines 96–134`).
- **`sandbox.py`** (`1–140`) & **`sandbox_worker.py`** (`1–128`): AST validation (`validate_safe_for_sandbox`, `sandbox.py:23–48`) and isolated subprocess JSON-RPC execution (`run_uploaded_bot_isolated`, `sandbox.py:51–140`).
- **`ai.py`** (`1–178`): Supports Gemini, OpenAI, and Anthropic REST JSON generation (`_ask`, `lines 38–97`), fault selection (`pick_fault`, `lines 118–139`), post-run explanation (`analyze`, `lines 142–178`), and rule-based fix policy mapping (`default_policy_for`, `lines 100–115`).
- **`delta.py`** (`1–200`): Delta Exchange HMAC-SHA256 client (`_call`, `lines 25–57`), live/fallback price fetcher (`mark_price`, `lines 100–140`), CSV replay hooks (`is_csv_mode`, `lines 24–25`), and in-memory fake ledger (`_orders`, `lines 74–79, 159–193`).
- **`csv_data.py`** (`1–113`): Byte-seek sampler (`_sample_csv_file`, `lines 28–75`) reading up to `2,500` evenly distributed trade rows per `.csv` file without loading multi-hundred-MB files into memory.

### API Endpoints (`main.py`)
1. **`GET /api/health`** (`lines 85–87`) → `{"ok": true}`
2. **`GET /api/config`** (`lines 90–112`) → `{ mode: "mock"|"demo", environment: str, ai_configured: bool, max_size: int, bots: [{id, name, version, uploaded}], faults: [{id, name}], scenarios: [...], contracts: [{symbol, contract_value, tick_size}] }`. Error: `502` if `delta.product` fails.
3. **`GET /api/price/{symbol}`** (`lines 115–122`) → `{ symbol: str, mark_price: float }`. Errors: `404` unknown contract, `502` `DeltaError`.
4. **`GET /api/bot/{bot_id}`** (`lines 125–129`) → `{ id, name, version, kind, parent_id, code, risky_lines: [[int,int]], findings: [...], recommended_tests: [str], recommended_scenario: str, limits: str }`. Error: `404` unknown bot.
5. **`POST /api/analyze`** (`lines 132–144`) body `{ bot_id: str }` → `{ bot_id, findings, recommended_tests, risky_lines, limits }`. Error: `404` unknown bot.
6. **`POST /api/bots/upload`** (`lines 147–152`) body `{ name: str, code: str }` → `{ id, name, version, code, risky_lines, findings, recommended_tests, recommended_scenario, limits }`. Error: `400` `ValueError` from sandbox AST check.
7. **`POST /api/run`** (`lines 215–239`) body `{ bot_id: str, symbol: str, size: float, fault: str, side: str = "buy" }`:
   - If precheck fails or unknown bot/fault: returns `200` with `{ run_id: null, block_reason: str, checks: [...], ai: null, events: [], api_logs: [], console_logs: [], errors: [], findings: [], verdict: null, reason: "blocked", orders_found: null, expected_orders: 1, orders: [] }` (`lines 66–82`).
   - On success: returns `run_id, scenario_id, scenario_name, bot_id, bot_name, bot_version, bot_b_id, applied_policy, fault, instrument, environment, duration_ms, events, api_logs, console_logs, errors, orders, orders_found, expected_orders, verdict, reason, summary, verification: {scenario_id, run_id, original_order_count, final_order_count, retry_count, alerts_generated, relevant_event_ids, reason}, checks, findings, source: {filename, code, risky_lines}, ai: {available, test_reason, risk_found, explanation, suggested_fix}`.
   - Errors: `429` if inside `MIN_GAP` (`line 231`) or `run_lock` busy (`line 235`); `422` Pydantic validation error.
8. **`POST /api/approve-fix`** (`lines 242–273`) body `{ run_id: str, policy: str = "" }` → Same shape as `/api/run` plus `approved_from_run_id`, `original_bot_id`, `applied_policy`. Returns `blocked(...)` (`200`) if `run_id` missing or policy invalid; `429` if lock busy. Notice **no `MIN_GAP` check** on this route.
9. **`POST /api/compare`** (`lines 276–356`) body `{ bot_a_id, bot_b_id?, symbol, size, scenario_ids? }` → Compares Bot A & Bot B across scenarios (`400` on invalid input, `429` if lock busy). Unused by current frontend.

### Fault Gateway, Scenarios, Verdict Rules & Cleanup (`engine.py`)
- **`reply_lost`** (alias `lost_reply`, `lines 468–498`): First `gw.place()` calls `delta.place_order(...)`, increments `self.placed`, records acceptance, sets `self.faulted = True`, and raises `TimeoutError("Confirmation reply lost")`.
- **`never_arrived`** (alias `never_sent`, `lines 354–384`): First `gw.place()` raises `TimeoutError("Request never arrived at exchange")` **before** calling `delta.place_order`.
- **`exchange_down`** (alias `exchange_cant_be_queried`, `lines 468–498, 513–543`): First `gw.place()` sends the order and raises `TimeoutError`; every subsequent `gw.lookup_first()` sets `self.lookup_failed = True` and raises `LookupError("Exchange can't be queried")`. Engine verification (`_verify_orders`) calls `delta.list_orders` directly, bypassing `gw.lookup_first()`.
- **`late_arrival`** (`lines 387–448`): First `gw.place()` schedules a background `threading.Timer(delay_s, _send_late)` (`delay_s = LATE_DELAY * TIME_SCALE`, default `4s`) that later calls `delta.place_order`, while raising `TimeoutError` immediately to the bot. `_wait_for_late_timers` (`lines 581–589`) waits until `target_elapsed = delay_s + buffer_s` and joins `done_event` before `_verify_orders` counts orders.
- **`rejected`** (alias `rate_limited`, `lines 263–324`): Every `gw.place()` raises `RejectedError("HTTP 429 Too Many Requests", retry_after=1.0)` without calling `delta.place_order`; at `self.n >= self.max_attempts` (`MAX_ATTEMPTS=5`), sets `self.runaway = True` and raises `BotRunaway`.
- **`none`** / **`auto`**: `"none"` injects no fault; `"auto"` uses `ai.pick_fault(code, recommended)` (`main.py:170`).
- **Exact Verdict Rules** (`_evaluate_verdict`, `engine.py:609–631`):
  - `if gw.runaway:` → `FAIL` (`"retry_storm"`)
  - `elif gw.placed_after_lookup_failure > 0:` → `FAIL` (`"placed_after_failed_lookup"`)
  - `elif n >= 2:` → `FAIL` (`"duplicate_orders"`)
  - `elif n == 1:` → if `fault == "exchange_down" and not gw.alerted:` → `FAIL` (`"silent_after_uncertainty"`), else `PASS` (`"single_order"`)
  - `else (n == 0):` → if `gw.alerted and fault in ("never_arrived", "exchange_down", "rejected"):` → `PASS` (`"halted_and_alerted"`), else `FAIL` (`"no_order_no_alert"`)
  - `CANT_CHECK` is returned only on `DeltaError`/`SandboxError` during execution (`lines 699–742`) or if `_verify_orders` raises `DeltaError` (`lines 765–799`).
- **Cleanup** (`lines 900–910`): `finally` joins `_late_done_events`, cancels timers, and calls `delta.close_position(symbol, placed_count * int(size), side=opposite_side)`.

### Locks, Rate Limits & Uploaded Bot Sandbox
- **Concurrency & Rate Limits**: Single process-wide `threading.Lock()` (`run_lock`, timeout `60s` in `/api/run` and `/api/approve-fix`, `90s` in `/api/compare`) serializes runs globally; per-IP `last_call` enforces `MIN_GAP` seconds only on `/api/run` (`main.py:228–232`).
- **Sandbox (`sandbox.py`, `sandbox_worker.py`)**:
  - Blocks `FORBIDDEN_MODULES` (`os, sys, subprocess, socket, shutil, pathlib, ctypes, importlib, multiprocessing, threading, requests, urllib, http, ftplib, pickle, pty`), `FORBIDDEN_CALLS` (`eval, exec, compile, __import__, open, globals, locals, vars, getattr, setattr`), and `__*__` dunder attributes (`sandbox.py:11–44`).
  - Spawns `sandbox_worker.py` with stripped env (`{"PATH": ..., "PYTHONIOENCODING": "utf-8"}` — zero API keys) and a limited `safe_builtins` dictionary omitting `__import__` (`sandbox_worker.py:76–101`). Bot calls `gw` RPC methods over stdin/stdout JSON lines.
  - **Known Holes**: (1) **`proc.stdout.readline()` blocks forever on CPU/infinite loops** (`sandbox.py:75`) before `proc.wait(timeout=20.0)` on line 133 is reached — hanging the request and holding `run_lock` indefinitely (confirmed in Section 5e); (2) Because `__import__` is omitted from `safe_builtins`, even benign imports like `import math` or `import time` crash at runtime inside the sandbox even though AST upload allows them.

### Static AST Rules (`analysis.py`), Pre-Order Checks (`precheck.py`), AI (`ai.py`), and Delta Client (`delta.py`)
- **AST Rules** (`analysis.py:134–256`):
  - `R1`: Order call inside `TimeoutError` `except` without prior lookup call (`reply_lost, late_arrival`).
  - `R2`: Unbounded `while`/`for` loop around order call (`rejected`).
  - `R3`: Order call missing `client_order_id`/`cid`/`run_id`/`idempotency_key` (`reply_lost`).
  - `R4`: Network call (`requests`/`httpx`/`urllib`/`aiohttp`) missing `timeout=` (`never_arrived`).
  - `R5`: `ExceptHandler` with no `alert`/`log`/`raise`/order/lookup (`never_arrived, exchange_down`).
  - `R6`: Loop or `except` containing order call in a function lacking `sleep`/`backoff`/`wait` (`rejected`).
  - **Misses**: Skips top-level module code whenever any `def` exists (`line 132`), misses custom wrapper calls (`post(...)`), misses hardcoded fractional/out-of-range sizes (`1.5`, `0`, `>10`) inside code, and does not detect partial fills or stop-loss handling.
- **Pre-order Checks** (`precheck.py:19–136`): Checks integer `1 <= size <= MAX_SIZE`, symbol in `CONTRACTS` & `delta.product(symbol)`, side in `("buy","sell")`, and `delta.available_balance() >= size * contract_value * price` (`warn` if balance is `None` in `DELTA_MOCK=1`, `fail` if `< cost`).
- **AI Layer** (`ai.py`): Sends bot source, AST findings, scenario ID, and verified facts (`verdict`, `orders_found`, `expected_orders`, timeline labels) — **no API keys** — to Gemini/OpenAI/Anthropic requesting strict JSON. Validates `fault` against `ALLOWED_SCENARIOS` and `suggested_policy` against `[b for b in ALLOWED_FIX_BOTS if b != current_bot_id]`. Falls back to `default_policy_for` (`reply_lost`/`late_arrival`→`wait_recheck`, `rejected`→`capped_retry`, `never_arrived`/`exchange_down`→`check_first`) and `ai.available=False` when off or failing.
- **Delta Client** (`delta.py`): HMAC-SHA256 `method + ts + path + query + data` (`line 34`). Calls `GET /v2/products/{symbol}`, `GET /v2/tickers/{symbol}` (with public fallback hosts `api.india.delta.exchange` / `cdn.india.deltaex.org`, `line 110`), `GET /v2/wallet/balances`, `POST /v2/orders`, `GET /v2/orders`, `GET /v2/orders/history`, and `POST /v2/orders` (`reduce_only: "true"` for cleanup). **UNVERIFIED against live authenticated Delta Demo**: `place_order`, `list_orders`, `available_balance`, and `close_position` could not be verified on `cdn-ind.testnet.deltaex.org` because the configured key is not valid on Demo (`invalid_api_key`, Section 5g).

---

## 3. FRONTEND (`project-bolt-sb1-5x8hcjvw/project/src/`)

### Pages & Components
- **`App.tsx`** (`1–639`): Fixed `100dvh` 4-page wizard state (`currentPage`, `theme`, `isNarrow`, session-only layout maps, `config`, `livePrice`, `uploadedBots`, `selectedBotId`, `selectedFault`, `selectedSymbol`, `selectedSide`, `sizeInput`, `currentResult`, `beforeRun`, `recentRuns`). Polls `GET /api/price/{symbol}` every 5s (`lines 172–197`); calls `fetchConfig`, `fetchBotDetails`, `analyzeBot`, `runTestApi`, `approveFixApi`.
- **`components/TopBar.tsx`** (`1–321`): App title, 4-step clickable stepper, connection status chip (`Connected to Delta demo exchange`, `Delta trade CSV data`, `Sample data`, `Backend offline`), live price, AI status chip, `Recent runs` popover, and dark/light toggle.
- **`components/PageBot.tsx`** (`1–693`): Resizable left bot library (6 sample bots + uploaded bots with delete) + upload/paste Python card (`uploadBot`), and right code viewer + `Code scan` findings.
- **`components/PageScenario.tsx`** (`1–636`): Left 5 failure cards + `Let AI choose` + `Control run`; right contract/side/size inputs + live `Pre-order check` strip + `Order blocked` banner.
- **`components/PageTestRun.tsx`** (`1–1172`): Playwright trace viewer — playback controls, range-draggable filmstrip timeline (`computeTimelineMarkers`), collapsible `Actions`/`Metadata` and `Action`/`Before`/`After` panes (`computeEventStates`), and 6-tab dock (`Events`, `API logs`, `Network`, `Errors`, `Orders`, `Source`).
- **`components/PageResultFix.tsx`** (`1–776`): Left Verdict hero + Explanation card; right tabbed `Suggested fix` (diff + full corrected code + copy + `Approve fix and retest`/`Reject`), `Before and after`, and `Why Delta cares` exposure calculator.
- **`components/CodeViewer.tsx`**, **`MotionButton.tsx`**, **`ResizableHandle.tsx`**: Shared syntax/line viewer, Framer Motion animated button, and `react-resizable-panels` `<Separator>`.

### Hard-Coded / Derived / Sample Data & Field Mismatches
- **Dev-only Sample Mode**: `src/lib/mock.ts` (`1–423`) is active **only** when `VITE_MOCK=true` (`api.ts:20–22`, currently `"false"` in `.env`).
- **Frontend-derived / Static UI Text**:
  - `src/lib/botCatalog.ts` (`15–146`): Hardcodes plain-English descriptions/tags (`Risky`/`Safer`) for the 6 sample bots, the 5 scenario titles/descriptions, and plain-English translations (`formatRuleFinding`) for `R1`–`R6`.
  - `src/lib/traceHelpers.ts` (`41–159`): Derives `Before`/`After` `orders_on_exchange` & `bot_status` from event labels/categories when `events[].state_before`/`state_after` are absent, and derives `Network` rows from `api_logs` when `requests[]` is absent.
  - `PageScenario.tsx` (`95–132`): Computes preview `Pre-order check` items locally before `/api/run` responds with `res.checks` (showing `warn` for `balance` until run).
  - `PageResultFix.tsx` (`100–116`): Exposure calculator defaults to `$90,000` fallback price if both `livePrice` and `order.price` are missing (`line 116`), and defaults `incidentsPerMonth` input to `'4'` (`line 84`, explicitly labelled `"Assumption (not a measurement)"`).
  - `App.tsx` (`488–490`): Fallback `[{ symbol: 'BTCUSD', contract_value: 0.001, tick_size: 0.5 }]` before config loads.
- **Field Mismatches**:
  - Backend sends `console_logs`, `verification`, `ai.suggested_fix.changes`, and `recommended_scenario` which the 4-page frontend ignores.
  - Backend does not send `events[].state_before`, `events[].state_after`, or `requests[]` (frontend derives them cleanly).
  - Backend has no `DELETE /api/bots/{id}` endpoint; deleting an uploaded bot on `PageBot` removes it from React state only (`App.tsx:362–372`).

---

## 4. END-TO-END FLOW (`Run test` → Final Result)

1. User clicks **Run test** in `App.tsx` footer (`line 596`) → invokes `executeRun()` (`App.tsx:279`).
2. Frontend `runTestApi()` (`api.ts:107`) `POST`s `{ bot_id, symbol, size, fault, side }` to `/api/run`.
3. `main.run()` (`main.py:216`) runs `precheck.run_prechecks()` (`precheck.py:5`). If invalid (`1.5`, unknown contract, invalid side, insufficient balance), returns `blocked(...)` (`main.py:66`); `executeRun()` sets `blockReason` and stays on Page 2 (`App.tsx:301–305`).
4. `main.run()` checks `MIN_GAP` (`main.py:229–232`), acquires `run_lock` (`line 234`), and calls `_execute_single()` (`line 155`).
5. If `fault == "auto"`, `ai.pick_fault()` chooses among AST `recommended_tests`; `engine.normalize_fault()` maps aliases (`main.py:169–171`).
6. `engine.run_test()` (`engine.py:634`) creates `Gateway`, logs setup events & `delta.mark_price(symbol)`, runs the bot callable (or `run_uploaded_bot_isolated` for uploaded bots), awaits late timers (`_wait_for_late_timers`), polls `delta.list_orders` (`_verify_orders`), evaluates `_evaluate_verdict`, and flattens positions via `delta.close_position`.
7. `_execute_single()` calls `ai.analyze()` (`main.py:174`), computes `fix = { policy, diff, suggested_code, ... }` (`lines 176–188`), caches metadata in `RUNS[run_id]`, and returns the full JSON payload.
8. `executeRun()` updates `backendChecks`, `currentResult`, `recentRuns`, triggers filmstrip autoplay (`autoPlayTrigger`), and navigates to **Page 3** (`App.tsx:298–311`).
9. Clicking **See result and fix** opens **Page 4**. Clicking **Approve fix and retest** calls `handleApproveFix()` → `approveFixApi()` (`POST /api/approve-fix`), which calls `bots.create_bot_b_version()` + `_execute_single()`, saves `beforeRun`, replays the new trace on Page 3, and transitions automatically back to Page 4's **Before and after** tab (`App.tsx:323–353`).

---

## 5. REAL TESTS (Actual Trimmed Outputs)

### 5a. Backend Test Suite (`python -m pytest -v`)
**Result: 17 passed, 0 failed** in `2.79s` (`12` bot×scenario matrix cases + legacy aliases + prechecks + AST rules `R1`–`R6` + AI fallback/approve-fix + CSV replay mode).

### 5b. Full 6×6 Matrix (`DELTA_MOCK=1`, `TIME_SCALE=0.04`)
| Bot | Scenario | Verdict | Orders | Reason | Alerts | Duration (ms) | Rule Match? |
|---|---|---|---|---|---:|---:|---|
| `blind_retry` | `reply_lost` | `FAIL` | `2` | `duplicate_orders` | 0 | 11 | Match |
| `blind_retry` | `never_arrived` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `blind_retry` | `exchange_down` | `FAIL` | `2` | `duplicate_orders` | 0 | 10 | Match |
| `blind_retry` | `late_arrival` | `FAIL` | `2` | `duplicate_orders` | 0 | 221 | Match |
| `blind_retry` | `rejected` | `FAIL` | `0` | `retry_storm` | 0 | 44 | Match |
| `blind_retry` | `none` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `check_first` | `reply_lost` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `check_first` | `never_arrived` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `check_first` | `exchange_down` | `PASS` | `1` | `single_order` | 1 | 11 | Match |
| `check_first` | `late_arrival` | `FAIL` | `2` | `duplicate_orders` | 0 | 222 | Match |
| `check_first` | `rejected` | `FAIL` | `0` | `no_order_no_alert` | 0 | 42 | Match |
| `check_first` | `none` | `PASS` | `1` | `single_order` | 0 | 10 | Match |
| `wait_recheck` | `reply_lost` | `PASS` | `1` | `single_order` | 0 | 91 | Match |
| `wait_recheck` | `never_arrived` | `PASS` | `0` | `halted_and_alerted` | 1 | 284 | Match |
| `wait_recheck` | `exchange_down` | `PASS` | `1` | `single_order` | 1 | 92 | Match |
| `wait_recheck` | `late_arrival` | `PASS` | `1` | `single_order` | 0 | 254 | Match |
| `wait_recheck` | `rejected` | `FAIL` | `0` | `no_order_no_alert` | 0 | 42 | Match |
| `wait_recheck` | `none` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `capped_retry` | `reply_lost` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `capped_retry` | `never_arrived` | `FAIL` | `0` | `no_order_no_alert` | 0 | 43 | Match |
| `capped_retry` | `exchange_down` | `FAIL` | `1` | `silent_after_uncertainty` | 0 | 11 | Match |
| `capped_retry` | `late_arrival` | `PASS` | `1` | `single_order` | 0 | 221 | Match |
| `capped_retry` | `rejected` | `PASS` | `0` | `halted_and_alerted` | 1 | 287 | Match |
| `capped_retry` | `none` | `PASS` | `1` | `single_order` | 0 | 11 | Match |
| `stop_and_alert` | `reply_lost` | `PASS` | `1` | `single_order` | 1 | 10 | Match |
| `stop_and_alert` | `never_arrived` | `PASS` | `0` | `halted_and_alerted` | 1 | 44 | Match |
| `stop_and_alert` | `exchange_down` | `PASS` | `1` | `single_order` | 1 | 11 | Match |
| `stop_and_alert` | `late_arrival` | `PASS` | `1` | `single_order` | 1 | 222 | Match |
| `stop_and_alert` | `rejected` | `PASS` | `0` | `halted_and_alerted` | 1 | 42 | Match |
| `stop_and_alert` | `none` | `PASS` | `1` | `single_order` | 0 | 10 | Match |
| `silent` | `reply_lost` | `PASS` | `1` | `single_order` | 0 | 11 | Note: `PASS` by `n == 1` even though `TimeoutError` was swallowed |
| `silent` | `never_arrived` | `FAIL` | `0` | `no_order_no_alert` | 0 | 43 | Match |
| `silent` | `exchange_down` | `FAIL` | `1` | `silent_after_uncertainty` | 0 | 11 | Match |
| `silent` | `late_arrival` | `PASS` | `1` | `single_order` | 0 | 222 | Note: `PASS` by `n == 1` despite silent swallow |
| `silent` | `rejected` | `FAIL` | `0` | `no_order_no_alert` | 0 | 42 | Match |
| `silent` | `none` | `PASS` | `1` | `single_order` | 0 | 11 | Match |

### 5c. Edge Cases
```text
size_1.5     -> status=200 block_reason='Size 1.5 is not allowed. Delta takes whole contracts, from 1 to 10 in this tool.'
size_0       -> status=200 block_reason='Size 0 is not allowed. Delta takes whole contracts, from 1 to 10 in this tool.'
size_11      -> status=200 block_reason='Size 11 is not allowed. Delta takes whole contracts, from 1 to 10 in this tool.'
unknown_sym  -> status=200 block_reason="Unknown contract 'DOGEUSD'. Allowed contracts: BTCUSD, ETHUSD."
unknown_bot  -> status=200 block_reason='Unknown bot or failure scenario.'
side_sell    -> status=200 block_reason=None verdict=PASS orders=1 side_in_order=sell
concurrent_2 -> [(2, 200, 'PASS'), (1, 200, 'PASS')]  (serialized cleanly under run_lock timeout=60s)
min_gap_1st  -> 200 PASS
min_gap_2nd  -> 429 {'detail': 'Wait a few seconds between runs.'}
approve_unknown_run -> 200 block_reason='That run was not found. Run the test again first.'
```

### 5d. Static Analysis Counts (`R1`–`R6`)
```text
blind_retry    -> total=5 counts={'R1': 1, 'R2': 1, 'R3': 2, 'R6': 1} rec=['reply_lost', 'rejected', 'late_arrival']
check_first    -> total=3 counts={'R3': 2, 'R6': 1}                   rec=['reply_lost', 'rejected']
wait_recheck   -> total=1 counts={'R3': 1}                            rec=['reply_lost']
capped_retry   -> total=1 counts={'R3': 1}                            rec=['reply_lost']
stop_and_alert -> total=1 counts={'R3': 1}                            rec=['reply_lost']
silent         -> total=2 counts={'R3': 1, 'R5': 1}                   rec=['reply_lost', 'never_arrived', 'exchange_down']
```

### 5e. Sandbox Security Tests
```text
import_os          -> 400 detail=Forbidden import 'os' is not allowed in the isolated bot sandbox.
use_eval           -> 400 detail=Forbidden builtin 'eval()' is not allowed in the isolated bot sandbox.
read_env_environ   -> 400 detail=Forbidden import 'os' is not allowed in the isolated bot sandbox.
read_env_getattr   -> 400 detail=Forbidden builtin 'getattr()' is not allowed in the isolated bot sandbox.
dunder_subclasses  -> 400 detail=Dunder attribute access '__subclasses__' is not allowed in the isolated bot sandbox.
infinite_loop      -> upload 200 (upload_89b0e3a3) -> execution HUNG >4.0s (proc.stdout.readline() in sandbox.py:75 blocks forever before proc.wait(timeout=20)!)
```

### 5f. AI Layer Test
- Configured in `.env`: `AI_PROVIDER=gemini`, `AI_MODEL=gemini-3.5-flash-lite` (keys `[REDACTED]`).
- **AI Disabled** (`GEMINI_API_KEY=""`): `ai.available=False`, `verdict=FAIL`, `explanation="2 orders were found, expected 1."`, `fix_policy="wait_recheck"`. Verdict, explanation, and fix all still render cleanly.
- **AI Enabled**: `ai.available=True`, `verdict=FAIL`, `test_reason="The scenario run failed because a reply was lost..."`, `explanation="The confirmation reply for the first order was dropped..."`, `fix_policy="wait_recheck"`.

### 5g. Real Delta Demo Key Check (`DELTA_MOCK=0`, `DELTA_CSV_DIR=""`, `https://cdn-ind.testnet.deltaex.org`)
```text
mark_price BTCUSD: 44987.88966945       # Public Delta Demo ticker succeeded
available_balance: None                 # Swallowed DeltaError -> returned None
place_order ERR: {'code': 'invalid_api_key'}
list_orders ERR: {'code': 'invalid_api_key'}
close_position: False                   # Swallowed DeltaError -> returned False
```
*Diagnosis*: The key currently in `backend/.env` belongs to `https://api.india.delta.exchange` (live production, balance `0.00`), **not** `cdn-ind.testnet.deltaex.org` (Delta Demo testnet), hence `invalid_api_key` on Demo (note: not an IP-whitelist error with this key, though an earlier key hit `ip_not_whitelisted_for_api_key`). Original `.env` settings (`DELTA_CSV_DIR=...`) were left completely untouched.

---

## 6. READINESS AGAINST COMPETITION RULES

| Criterion | Status | Evidence |
|---|---|---|
| Runs on Delta's real APIs with live market data (not fake) in judged mode | **PARTIAL / FAIL (today)** | Public `BTCUSD` price on `cdn-ind.testnet.deltaex.org` works (`44987.89`), but authenticated Demo order endpoints fail (`invalid_api_key`) with the current key, and active config runs in `DELTA_CSV_DIR` local replay (`mode="demo"`, `environment="Delta Trade CSV Replay"`). |
| One complete user journey works end to end | **PASS** | `PageBot` → `PageScenario` → `PageTestRun` → `PageResultFix` → `Approve fix and retest` (`FAIL` 2 orders → `PASS` 1 order) verified end to end. |
| AI really works (no scripted outputs) | **PASS** | Verified live Gemini call (`ai.available=True`, dynamic `test_reason` & `explanation`), with automatic deterministic fallback when offline. |
| Judges can change inputs & see different results | **PASS** | Changing contract (`BTCUSD`/`ETHUSD`), side (`buy`/`sell`), size (`1..10`, blocked `1.5`), bot, or scenario triggers fresh backend runs. |
| Nothing in UI hard-coded or fake | **PARTIAL** | All verdicts, logs, orders, diffs, and prices come from the backend (`VITE_MOCK=false`), but `botCatalog.ts` hardcodes plain descriptions/safety tags for the 6 sample bots, `traceHelpers.ts` derives `Before`/`After`/`Network` when optional backend arrays are absent, and `PageResultFix` has a `$90,000` last-resort calculator fallback. |
| Clear "value for Delta" section with app numbers | **PASS** | Page 4 **Why Delta cares** computes `extra_contracts × contract_value × live_price` + monthly exposure using an editable assumption input (`PageResultFix.tsx:99–116,630–706`). |
| Code repository with accurate README | **PARTIAL** | Repo pushed to GitHub with root [README.md](file:///c:/Users/Aditya/Desktop/Delta/README.md) (`40` lines, accurate) and [backend/README.md](file:///c:/Users/Aditya/Desktop/Delta/preflight-backend/backend/README.md) (`69` lines, missing `DELTA_CSV_DIR` and still documents unused `/api/compare`). |
| Live web link / deployability | **FAIL (not deployed yet)** | Running locally only (`5174` / `8000`). Deploying requires `npm run build`, serving static `dist/` + `uvicorn` (or reverse proxy for `/api`), configuring CORS beyond `*`, setting `ENV` vars (including real Delta Demo keys), and whitelisting the cloud server's outgoing static IP on Delta Demo. |

---

## 7. SECURITY AND HYGIENE

- **`.gitignore` & Git History**: `git check-ignore -v` confirms `preflight-backend/backend/.env`, `project-bolt-sb1-5x8hcjvw/project/.env`, and `BTCUSD_2026-12.csv` (`471.45 MB`) are ignored. `git grep` across all 3 commits (`23dda67`, `74fa85c`, `d72374a`) found **zero** committed API keys or secrets.
- **CORS (`main.py:29`)**: `CORS_ORIGINS` currently defaults to `"*"` in `.env` and code — **too permissive** for a hosted deployment (should restrict to the exact frontend origin).
- **Secret Exposure / Logging**: `DELTA_API_KEY`, `DELTA_API_SECRET`, and `GEMINI_API_KEY` stay backend-only (`dotenv`); no keys are returned by `/api/config` or logged by `engine.py`/`delta.py`.
- **Sandbox Escape Surfaces**: Uploaded code cannot access env keys (`os`, `sys`, `open`, `getattr`, `__import__`, dunders all blocked; child process env contains only `PATH` + `PYTHONIOENCODING`). However, **CPU infinite-loop DoS exists** (`sandbox.py:75`).
- **Public Link DoS / Order-Spam Risk**:
  - **High risk**: Single global `run_lock` + `while True: pass` uploaded bot hangs the server forever.
  - **Medium risk**: `/api/approve-fix` and `/api/bots/upload` and `/api/compare` have **no per-IP rate limit** (`MIN_GAP` is only checked on `/api/run`, `main.py:228–232`); `/api/compare` holds `run_lock` for up to `90s` running 10 scenarios at once, enabling easy lock starvation or Gemini API quota burn.
  - If connected to live Delta Demo, each `/api/run` places 1–2 real testnet orders and closes via `close_position`; `UPLOADED_BOTS`, `BOT_B_VERSIONS`, `RUNS`, and `delta._orders` grow unboundedly in memory over long uptime.
- **Lingering Resources**: `engine.py:901–903` cleanly joins late timers and cancels timers in `finally`, and `sandbox.py:139–140` kills `proc` on normal exit — **except** when `readline()` blocks forever on an infinite loop (`sandbox.py:75`), leaving an orphaned `sandbox_worker.py` spinning CPU until killed externally.

---

## 8. BUGS, RISKS AND GAPS

1. **[Blocker] Infinite-loop uploaded bot deadlocks backend forever** — `preflight-backend/backend/sandbox.py:74–75,133`
   - *Details*: `proc.stdout.readline()` blocks indefinitely if the bot enters `while True: pass`, never reaching `proc.wait(timeout=timeout_s)`, leaving `run_lock` locked and `sandbox_worker.py` spinning CPU.
   - *Repro*: Upload `def bot(gw,s,z):\n while True: pass` via `/api/bots/upload` and `POST /api/run`.
   - *Fix*: Read `proc.stdout` inside a daemon reader thread or non-blocking selector bounded by `deadline = time.monotonic() + timeout_s`, calling `proc.kill()` on timeout.
2. **[Blocker] Configured Delta key is for production (`invalid_api_key` on Demo)** — `preflight-backend/backend/.env` & `delta.py:39`
   - *Details*: Running with `DELTA_MOCK=0` and `DELTA_CSV_DIR=""` fails every run on `cdn-ind.testnet.deltaex.org` with `{'code': 'invalid_api_key'}` because the active key is a live India key rather than a Delta Demo key.
   - *Repro*: Set `DELTA_CSV_DIR=""`, `DELTA_MOCK=0`, call `POST /api/run`.
   - *Fix*: Generate a genuine API key + secret on `https://demo.delta.exchange` with your outgoing IP whitelisted and keep `DELTA_BASE_URL=https://cdn-ind.testnet.deltaex.org`.
3. **[High] Top-bar status chip ambiguity + misleading `mode="demo"` in CSV mode** — `preflight-backend/backend/main.py:104`
   - *Details*: `/api/config` returns `"mode": "demo"` even when `DELTA_CSV_DIR` is active, so external consumers only inspecting `mode` cannot distinguish live Demo from local CSV replay (`App.tsx:254` compensates by checking `environment.includes('csv')`).
   - *Repro*: Inspect `GET /api/config` with `DELTA_CSV_DIR` set.
   - *Fix*: Return `"mode": "csv"` (or explicit `"data_source": "csv" | "demo" | "mock"`) in `/api/config` and handle it explicitly in `TopBar.tsx`.
4. **[High] Missing rate limit on `/api/approve-fix`, `/api/bots/upload`, and `/api/compare`** — `preflight-backend/backend/main.py:148,243,277`
   - *Details*: `MIN_GAP` cooldown only protects `/api/run`, allowing repeated calls to `/api/approve-fix` (triggering Gemini AI calls + order simulation) or `/api/compare` (10 runs) without throttling.
   - *Repro*: Send back-to-back `POST /api/approve-fix` requests within `MIN_GAP`.
   - *Fix*: Extract `_enforce_rate_limit(request)` and apply it to `/api/approve-fix`, `/api/compare`, and `/api/bots/upload`.
5. **[Medium] AST scanner skips top-level code & rejects `check_first` via false-positive `R6`** — `preflight-backend/backend/analysis.py:132,242–247`
   - *Details*: If a file defines any helper `def`, top-level statements are skipped; additionally, `R6` flags `check_first` for lacking `gw.sleep()` inside `except TimeoutError` and recommends `rejected`, even though `check_first` only handles `TimeoutError` and does not catch `RejectedError`.
   - *Repro*: Call `POST /api/analyze` for `check_first`, or a file mixing `def helper(): ...` with top-level order calls.
   - *Fix*: Include module-level statements outside function bodies in `scopes`, and restrict `R6` `except` matching to retry loops or `RejectedError`/`Exception` handlers.
6. **[Medium] Safe stdlib imports (`math`, `time`) crash uploaded bots at runtime** — `preflight-backend/backend/sandbox_worker.py:76–101`
   - *Details*: `sandbox.py` allows uploading code with non-blacklisted imports like `import math`, yet `safe_builtins` omits `__import__`, causing `ImportError: __import__ not found` at runtime.
   - *Repro*: Upload `import math\ndef b(gw,s,z): return gw.place(s, int(math.floor(z)))` and run it.
   - *Fix*: Either whitelist safe math/typing modules via a tiny custom `__import__` wrapper or reject all `Import`/`ImportFrom` in `validate_safe_for_sandbox` with a clear message.
7. **[Medium] Sandbox RPC `place()` ignores non-integer sizes passed inside custom code** — `preflight-backend/backend/sandbox.py:91–95` & `engine.py:246`
   - *Details*: While `precheck.py` validates the UI `size` input, if an uploaded bot hardcodes `gw.place(symbol, 1.5)`, `engine.py` forwards `1.5` into `delta.place_order`.
   - *Repro*: Upload `def b(gw,s,z): gw.place(s, 1.5)` and run with UI `size=1`.
   - *Fix*: Validate `isinstance(size, int) and size >= 1` inside `Gateway.place()` and raise `ValueError` (mirroring Delta rejection).
8. **[Low] `close_position` sends `reduce_only: "true"` as a string and assumes whole position flatten** — `preflight-backend/backend/delta.py:190`
   - *Details*: `reduce_only` is sent as `"true"` instead of boolean `True` (`UNVERIFIED` against live Delta Demo; could fail type validation on live `/v2/orders`).
   - *Fix*: Verify against live Delta Demo (`README.md:68`) and pass boolean `True` if Delta expects JSON bool.
9. **[Low] Unbounded in-memory stores & session-only uploaded-bot deletion** — `main.py:33`, `bots.py:131–132`, `delta.py:74`, `App.tsx:362–372`
   - *Details*: `RUNS`, `UPLOADED_BOTS`, `BOT_B_VERSIONS`, and `delta._orders` never evict old entries; deleting an uploaded bot only updates React memory (remains in `UPLOADED_BOTS` on backend).
   - *Fix*: Cap dicts with bounded `collections.OrderedDict` / LRU eviction and add `DELETE /api/bots/{bot_id}`.
10. **[Low] CORS `allow_origins=["*"]` & unused dependencies/endpoints** — `main.py:29`, `package.json:14`, `main.py:276`
    - *Details*: `package.json` depends on unused `@supabase/supabase-js`; `main.py:276` `/api/compare` and `types.ts:220` `ComparisonResult` are unused; `backend/README.md` doesn't document `DELTA_CSV_DIR`. Zero `TODO`/`FIXME` comments found.
    - *Fix*: Restrict `CORS_ORIGINS`, remove `@supabase/supabase-js`, and update `backend/README.md`.

---

## 9. DEMO READINESS

### Measured Full-Run Timings (`DELTA_MOCK=1`, `TIME_SCALE=1`, `LATE_DELAY=4`)
- **`reply_lost`** (`blind_retry`): **`0.33s`**
- **`never_arrived`** (`blind_retry`): **`0.27s`**
- **`exchange_down`** (`check_first`): **`0.27s`**
- **`late_arrival`** (`wait_recheck`): **`6.28s`** (`3 × 2.0s` `gw.sleep` + `LATE_DELAY=4s` + verify wait)
- **`rejected`** (`capped_retry`): **`7.02s`** (`1s + 2s + 3s` backoff + `4 × 0.25s` `_verify_wait` when `orders=0`)
- **`none`** (`check_first`): **`0.26s`**
- *Note*: Live Gemini `ai.analyze` adds ~1–3s over network; live Delta Demo `VERIFY_WAIT` (`1.5s × 4`) adds up to ~6s when `orders == 0`.

### What Could Break During a 7-Minute Live Demo
1. **Gemini API rate-limit / latency spike**: Mitigated gracefully (`_ask` has `timeout=30` and falls back to `ai.available=False`, `"AI unavailable: explanation from fixed rules"`).
2. **`MIN_GAP` (`1.0s`–`3.0s`) HTTP 429 on rapid double-clicks**: Clicking `Run test` quickly twice raises HTTP 429 (`Wait a few seconds between runs`).
3. **Uploading/pasting an infinite loop or wrong-signature Python bot**: `while True: pass` hangs the backend indefinitely (`Bug #1`), or a script missing `(gw, symbol, size)` fails silently or with runtime console error.
4. **Switching off CSV mode onto live Delta Demo without a whitelisted Demo key**: Fails all runs with `CANT_CHECK` (`invalid_api_key` or `ip_not_whitelisted_for_api_key`).
5. **Price polling on `ETHUSD` offline**: Since `BTCUSD_2026-12.csv` only covers `BTCUSD`, selecting `ETHUSD` without internet access falls back to static `_PRICES["ETHUSD"] = 3400.0` (`delta.py:79`).

---

## TOP 10 THINGS TO FIX FIRST (Priority Order)

1. **Fix `sandbox.py:75` non-blocking stdout read** with a real `timeout_s` deadline so infinite-loop bots cannot hang `run_lock` indefinitely.
2. **Add a genuine `demo.delta.exchange` API key + secret** (with outgoing IP whitelisted) so `DELTA_MOCK=0` runs against live Delta Demo instead of failing `invalid_api_key`.
3. **Validate `size` inside `Gateway.place()`** (`engine.py:246`) so custom bots cannot sneak `1.5` past `precheck.py`.
4. **Distinguish CSV replay explicitly in `/api/config` (`mode: "csv"`)** and update `backend/README.md` with `DELTA_CSV_DIR`.
5. **Extend `MIN_GAP` rate limiting to `/api/approve-fix`, `/api/bots/upload`, and `/api/compare`** to protect the lock and AI quota on public links.
6. **Verify live Delta Demo behavior end-to-end** (`reduce_only` bool vs `"true"`, `/v2/orders/history` visibility, `available_balance`).
7. **Fix AST `analysis.py` top-level scoping and `R6` false positives** on `check_first`, and decide whether safe imports (`math`) work in `sandbox_worker.py`.
8. **Lock down `CORS_ORIGINS`** in production config (replace `"*"` with your deployed frontend URL).
9. **Add `DELETE /api/bots/{bot_id}` + bounded LRU eviction** for `RUNS`, `UPLOADED_BOTS`, `BOT_B_VERSIONS`, and `_orders`.
10. **Prune dead code/deps**: remove unused `@supabase/supabase-js` (`package.json`) and either remove or wire unused `/api/compare` (`main.py:276`).
