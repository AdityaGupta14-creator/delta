# Bot Pre-Flight Test: Backend

FastAPI service that validates Python trading bots via static AST analysis, runs them inside an isolated subprocess sandbox through a controlled fault-injecting gateway against **Delta Exchange Demo (testnet)** (or optional CSV replay / in-memory exchange for local development), and deterministically evaluates `PASS` / `FAIL` / `CANT_CHECK` verdicts.

> **Important:** Use **Delta DEMO (testnet) API keys only**. Never put production keys in `.env` or source code. Never log API keys.

## Setup, Self-Check & Tests

```bash
pip install -r requirements.txt
cp .env.example .env            # add Delta Demo keys and optional AI provider key
python scripts/check_delta.py   # prints outgoing public IP + 7-step Delta Demo check
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

Run tests offline (`DELTA_MOCK=1` inside test fixtures):

```bash
python -m pytest -v
```

## Endpoints

- `GET /api/health` — liveness probe (`{"ok": true}`).
- `GET /api/config` — returns `mode`, `data_source` (`"demo" | "csv" | "mock"`), `environment`, `ai_configured`, `max_size`, `bots`, `faults`, `scenarios`, and `contracts`.
- `GET /api/price/{symbol}` — mark price for a configured contract.
- `GET /api/bot/{bot_id}` — bot source, `risky_lines`, `findings`, `recommended_tests`, `recommended_scenario`, `limits`.
- `POST /api/analyze` (`{ "bot_id" }`) — runs AST rules `R1`–`R8` across both helper functions and top-level code.
- `POST /api/bots/upload` (`{ "name", "code" }`) — rate-limited (`MIN_GAP`), checks `MAX_UPLOAD_BYTES` (`20 KB`) and `MAX_UPLOADS_PER_IP` (`10`), validates sandbox safety, and registers the bot.
- `DELETE /api/bots/{bot_id}` — deletes a user-uploaded bot (rejects built-in bots with `400`).
- `POST /api/run` (`{ "bot_id", "symbol", "size", "fault", "side" }`) — runs pre-order checks (`checks`), executes the test, and returns `events`, `api_logs`, `console_logs`, `errors`, `orders`, `verdict`, `reason`, `summary`, `warnings`, `verification`, and `ai`.
- `POST /api/approve-fix` (`{ "run_id", "policy" }`) — rate-limited; creates a Bot B version using `policy` and reruns the same scenario.
- `POST /api/compare` (`{ "bot_a_id", "bot_b_id", "symbol", "size" }`) — rate-limited comparison across scenarios.
- `GET /{full_path}` (when Vite `dist/` or `FRONTEND_DIST` exists) — serves the built SPA with `404` preserved for unknown `/api/*` paths.

## Six Failure Scenarios & Exact Verdict Rules

1. **`reply_lost`** (alias `lost_reply`): First order is sent to Delta, then `TimeoutError` is raised to the bot.
2. **`never_arrived`** (alias `never_sent`): `TimeoutError` is raised before sending anything to Delta.
3. **`exchange_down`** (alias `exchange_cant_be_queried`): First order is sent and reply is lost; every `gw.lookup_first()` raises `LookupError`. Engine audit still reads Delta directly.
4. **`late_arrival`**: `TimeoutError` is raised immediately while a background timer sends the order after `LATE_DELAY * TIME_SCALE` seconds; engine waits before verifying.
5. **`rejected`** (alias `rate_limited`): Every `gw.place()` raises `RejectedError` (HTTP 429 style) and stops at `MAX_ATTEMPTS` with `BotRunaway`.
6. **`error_but_kept`**: First order is accepted and saved on Delta, then the bot receives a simulated HTTP 502 (`RejectedError`, not a timeout).

Deterministic verdict rules (`engine._evaluate_verdict`):
- **`FAIL`**: `BotRunaway` (`retry_storm`), invalid quantity sent without alerting (`invalid_quantity`), order placed after failed lookup (`placed_after_failed_lookup`), `2+` orders found (`duplicate_orders`), `1` order under `exchange_down` with no alert (`silent_after_uncertainty`), or `0` orders with no alert (`no_order_no_alert`).
- **`PASS`**: `1` order (`single_order`, except silent `exchange_down`), or `0` orders with alert (`halted_and_alerted`) for `never_arrived`, `exchange_down`, `rejected`, or rejected invalid quantity. If an exception handler flagged by `R5` swallowed a fault with no alert, `warnings` includes `"The bot swallowed a timeout without alerting you"`.
- **`CANT_CHECK`**: Sandbox timeout/output cap (`Bot ran too long and was stopped`) or unexpected `DeltaError`.

## Supported Bot Format & Sandbox Limits

- Bots implement `def my_bot(gw, symbol, size):` using `gw.place(...)`, `gw.lookup_first()`, `gw.sleep(s)`, `gw.alert(msg)`, and `gw.log(msg)`.
- Subprocess runs with stripped env (`PATH` + `PYTHONIOENCODING` only), bounded by `SANDBOX_TIMEOUT` (`20s`) and `SANDBOX_MAX_OUTPUT_BYTES` (`256 KB`).
- Allowed imports: `math`, `time`, `typing`, `dataclasses`, `json`, `decimal`. Everything else (including `os`, `sys`, `requests`, `eval`, `exec`, `open`, dunder access) is blocked at upload and runtime.

## Environment Variables

- `DELTA_API_KEY` / `DELTA_API_SECRET` — Delta **Demo (testnet)** credentials
- `DELTA_BASE_URL` — Delta REST base URL (default `https://cdn-ind.testnet.deltaex.org`)
- `DELTA_DATA_URL` — optional alternate host for public ticker reads
- `DELTA_MOCK` — `1` for in-memory fake exchange, `0` for real Delta Demo / CSV replay
- `DELTA_CSV_DIR` — optional path to historical Delta trade `.csv` files for zero-cost replay
- `CSV_DEMO_BALANCE` — simulated margin balance in CSV replay mode (default `10000`)
- `JUDGING` — set `1` in judged deployments to refuse mock/CSV mode or wildcard `CORS_ORIGINS="*"`
- `AI_PROVIDER`, `GEMINI_API_KEY`/`OPENAI_API_KEY`/`ANTHROPIC_API_KEY`, `AI_MODEL` — optional AI explanation layer
- `CONTRACTS` (default `BTCUSD,ETHUSD`), `MAX_SIZE` (default `10`)
- `SANDBOX_TIMEOUT` (default `20`), `SANDBOX_MAX_OUTPUT_BYTES` (default `262144`)
- `LATE_DELAY` (default `4`), `TIME_SCALE` (default `1`), `MAX_ATTEMPTS` (default `5`)
- `MIN_GAP` (default `3.0`), `MAX_UPLOAD_BYTES` (default `20480`), `MAX_UPLOADS_PER_IP` (default `10`)
- `MAX_STORED_RUNS` (`200`), `MAX_UPLOADED_BOTS` (`100`), `MAX_BOT_B_VERSIONS` (`200`), `MAX_MOCK_ORDERS` (`500`)
- `CORS_ORIGINS` (default `*`), `FRONTEND_DIST` (optional path to built Vite `dist/`)

## Deployment (Single Public Link)

Use the root multi-stage `Dockerfile` and `render.yaml` (`/api/health` probe). When `FRONTEND_DIST` contains the built Vite `dist/`, FastAPI serves both the SPA at `/` and `/api/*` on a single port (`$PORT` / `8000`).

## Known Limits

- Does not model partial fills, stop-loss/bracket orders, or bot process crashes/restarts mid-execution.
- Static AST analysis (`R1`–`R8`) inspects syntactic patterns only and cannot prove code safe.
- Passing pre-flight tests does not guarantee safe live trading.
