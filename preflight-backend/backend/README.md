# Bot Pre-Flight Test: Backend

FastAPI service that runs Python trading bots through a controlled fault-injecting gateway against **Delta Exchange Demo (testnet)** (or an in-memory fake exchange when `DELTA_MOCK=1`), audits the orders Delta actually holds, and evaluates deterministic PASS / FAIL / CANT_CHECK verdicts.

> **Important:** Use **Delta DEMO (testnet) API keys only**. Never put production keys in `.env` or source code. Never log API keys.

## Setup & Run

```bash
pip install -r requirements.txt
cp .env.example .env      # fill in demo keys and optional AI provider key
uvicorn main:app --reload --port 8000 
```

Run tests without exchange keys:

```bash
pytest
```

## Endpoints

- `GET /api/health` — liveness check (`{"ok": true}`)
- `GET /api/config` — returns `mode`, `environment`, `ai_configured`, `max_size`, `bots`, `faults`, `scenarios`, and `contracts`
- `GET /api/price/{symbol}` — live mark price for a configured contract
- `GET /api/bot/{bot_id}` — bot source (`inspect.getsource`), `risky_lines`, `findings`, and `recommended_tests`
- `POST /api/analyze` (`{ "bot_id": "..." }`) — runs AST rules `R1`–`R6` and returns `{ findings, recommended_tests, risky_lines, limits }`
- `POST /api/bots/upload` (`{ "name": "...", "code": "..." }`) — validates and registers a Python bot for isolated subprocess execution
- `POST /api/run` (`{ "bot_id", "symbol", "size", "fault", "side" }`) — runs pre-order checks (`checks`), executes the test, and returns events, API logs, console logs, orders, verdict, `reason`, `summary`, and `ai`
- `POST /api/approve-fix` (`{ "run_id", "policy" }`) — creates a separate Bot B version using the suggested bot policy and reruns the same scenario
- `POST /api/compare` (`{ "bot_a_id", "bot_b_id", "symbol", "size" }`) — executes Bot A and Bot B across all 5 failure scenarios

## Five Failure Scenarios & Verdict Rules

1. **`reply_lost`** (alias `lost_reply`): First order is sent to Delta, then `TimeoutError` is raised to the bot.
   - `PASS`: 1 order (`single_order`). `FAIL`: 2+ orders or 0 orders.
2. **`never_arrived`** (alias `never_sent`): `TimeoutError` raised before sending anything.
   - `PASS`: 1 order after safe retry, or 0 orders with trader alert. `FAIL`: 0 orders with no alert, or 2+ orders.
3. **`exchange_down`**: First order is sent and its reply is lost; every `gw.lookup_first()` fails with `LookupError`. Engine's final audit still reads the exchange.
   - `PASS`: no second order placed after failed lookup (and trader alerted). `FAIL`: placed another order after lookup failure, or ended silently.
4. **`late_arrival`**: `TimeoutError` raised immediately while a background timer sends the order to Delta after `LATE_DELAY` seconds. Engine waits `LATE_DELAY + buffer` before counting.
   - `PASS`: 1 order. `FAIL`: 2+ orders.
5. **`rejected`**: Every `place()` attempt raises `RejectedError` (HTTP 429 style) and nothing is sent to Delta; stops at `MAX_ATTEMPTS` with `BotRunaway` (`retry_storm`).
   - `PASS`: capped pause/retry attempts then trader alert (0 orders) or success. `FAIL`: retry storm, silent failure, or 2+ orders.
- **`CANT_CHECK`**: Only when Delta rejects the request unexpectedly or the engine's final exchange read fails.

## Environment Variables

- `DELTA_API_KEY` / `DELTA_API_SECRET` — Delta Exchange **Demo (testnet)** credentials only
- `DELTA_BASE_URL` — defaults to `https://cdn-ind.testnet.deltaex.org`
- `DELTA_DATA_URL` — optional alternate base URL for `/v2/tickers/{symbol}`
- `DELTA_MOCK` — `1` for in-memory fake exchange (development/tests), `0` for live Delta Demo
- `AI_PROVIDER` — `gemini`, `openai`, or `anthropic`
- `GEMINI_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` and `AI_MODEL` — optional AI explanation layer
- `CONTRACTS` — comma-separated allowed contracts (default `BTCUSD,ETHUSD`)
- `MAX_SIZE` — maximum whole contracts allowed per test (default `10`)
- `LATE_DELAY` — seconds before delayed order arrives in `late_arrival` (default `4`)
- `TIME_SCALE` — multiplier for sleeps/delays (default `1`, set e.g. `0.04` in tests)
- `MAX_ATTEMPTS` — attempt cap before `BotRunaway` in `rejected` (default `5`)
- `MIN_GAP` — per-visitor cooldown in seconds between runs (default `3.0`)
- `CORS_ORIGINS` — comma-separated allowed CORS origins (default `*`)

## Verify on the Demo Exchange

- Confirm your machine's outgoing IP is whitelisted on the Delta Demo API key (`ip_not_whitelisted_for_api_key`).
- Verify `GET /v2/orders` and `GET /v2/orders/history` pagination/query parameters in `delta.py`.
- Verify `GET /v2/wallet/balances` response fields for your demo account.
- Verify `close_position` `reduce_only` formatting leaves your demo position flat after runs.
- Tune `VERIFY_WAIT` if filled market orders take longer to appear in `/v2/orders/history`.
