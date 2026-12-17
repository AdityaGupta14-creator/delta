# Bot Pre-Flight Test

Test what your Python trading bot does when an order goes wrong on Delta Exchange, before it risks real money.

## Architecture

- **Backend (`preflight-backend/backend/`)**: FastAPI server running an isolated Python bot sandbox (`sandbox.py` / `sandbox_worker.py`), static AST scanner (`analysis.py`, rules `R1`–`R8`), pre-order checks (`precheck.py`), fault-injecting gateway and deterministic verifier (`engine.py`), Delta Demo client (`delta.py`), optional CSV trade replay (`csv_data.py`), and AI explanation layer (`ai.py`).
- **Frontend (`project-bolt-sb1-5x8hcjvw/project/`)**: Fixed-height (`100dvh`) 4-page React + TypeScript + Tailwind wizard (`1 Bot`, `2 Scenario`, `3 Test run`, `4 Result and fix`) using `react-resizable-panels` and `framer-motion`.
- **Single-URL Production Mode**: FastAPI serves the built Vite `dist/` at `/` while keeping all `/api/*` endpoints on the same origin.

## Failure Scenarios & Verdict Rules

1. **Reply gets lost (`reply_lost`)**: Order is sent to Delta, then `TimeoutError` is raised to the bot. `PASS` = `1` order. `FAIL` = `2+` or `0` orders.
2. **Order never arrives (`never_arrived`)**: `TimeoutError` raised before anything reaches Delta. `PASS` = `1` order after safe retry, or `0` orders with trader alert. `FAIL` = `0` orders with no alert, or `2+` orders.
3. **Exchange can't be checked (`exchange_down`)**: First order lands and reply is lost; every `gw.lookup_first()` raises `LookupError`. `PASS` = `1` order and trader alerted (no extra order after lookup failure), or `0` orders with alert. `FAIL` = extra order after failed lookup, or silent exit (`silent_after_uncertainty`).
4. **Order arrives late (`late_arrival`)**: `TimeoutError` raised immediately while a timer delivers the original order after `LATE_DELAY` seconds. `PASS` = `1` order. `FAIL` = `2+` orders.
5. **Order is rejected (`rejected`)**: Every `gw.place()` raises `RejectedError` (HTTP 429 style) without sending to Delta; stops at `MAX_ATTEMPTS` (`retry_storm`). `PASS` = `0` orders with alert (or `1` order). `FAIL` = retry storm or `0` orders with no alert.
6. **Error, but the order went through (`error_but_kept`)**: Order is accepted by Delta, then the bot receives a simulated HTTP 502 (`RejectedError`, not a timeout). Same verdict rules as `reply_lost`.
- **Quantity & Sandbox Rules**: Invalid order sizes inside `gw.place()` fail with `invalid_quantity` unless caught and alerted; runs exceeding `SANDBOX_TIMEOUT` or `SANDBOX_MAX_OUTPUT_BYTES` return `CANT_CHECK`. Silent-swallow passes emit a warning (`"The bot swallowed a timeout without alerting you"`).

## Bot Format & Sandbox Limits

Bots define `def my_bot(gw, symbol, size):` and use `gw.place(symbol, size, client_order_id=...)`, `gw.lookup_first()`, `gw.sleep(seconds)`, `gw.alert(msg)`, and `gw.log(msg)`. Uploaded code runs in a stripped subprocess (`20 KB` upload cap, `SANDBOX_TIMEOUT=20s`, `256 KB` output cap) allowing only `math`, `time`, `typing`, `dataclasses`, `json`, and `decimal` imports; `os`, `sys`, network, file I/O, `eval`/`exec`, and dunders are blocked.

## Running Locally & Self-Check

```bash
# Backend (port 8000)
cd preflight-backend/backend
pip install -r requirements.txt
cp .env.example .env
python scripts/check_delta.py   # optional: verifies outgoing IP + live Delta Demo order flow
python -m uvicorn main:app --host 127.0.0.1 --port 8000

# Frontend (port 5174)
cd project-bolt-sb1-5x8hcjvw/project
npm install
npm run dev
```

Run tests without keys: `cd preflight-backend/backend && python -m pytest -v`.

## Deployment (Single Public Link)

Build and deploy with [Dockerfile](file:///c:/Users/Aditya/Desktop/Delta/Dockerfile) and [render.yaml](file:///c:/Users/Aditya/Desktop/Delta/render.yaml) (multi-stage Node build → Python FastAPI serving `/api/*` + `/` SPA, health check at `/api/health`).

### Key Environment Variables
`DELTA_API_KEY`, `DELTA_API_SECRET`, `DELTA_BASE_URL` (`https://cdn-ind.testnet.deltaex.org`), `DELTA_DATA_URL`, `DELTA_MOCK` (`0`/`1`), `DELTA_CSV_DIR`, `CSV_DEMO_BALANCE` (`10000`), `JUDGING` (`0`/`1`), `AI_PROVIDER`, `GEMINI_API_KEY`/`OPENAI_API_KEY`/`ANTHROPIC_API_KEY`, `AI_MODEL`, `CONTRACTS`, `MAX_SIZE` (`10`), `MIN_GAP` (`3.0`), `SANDBOX_TIMEOUT` (`20`), `SANDBOX_MAX_OUTPUT_BYTES` (`262144`), `LATE_DELAY` (`4`), `TIME_SCALE` (`1`), `MAX_ATTEMPTS` (`5`), `MAX_UPLOAD_BYTES` (`20480`), `MAX_UPLOADS_PER_IP` (`10`), `CORS_ORIGINS`, `FRONTEND_DIST`.

### Judging Checklist
Set these exact env values for live judged deployment:
- `DELTA_MOCK=0` and `DELTA_CSV_DIR=` (empty)
- `JUDGING=1` (refuses mock/CSV mode or `CORS_ORIGINS="*"` at startup)
- `DELTA_BASE_URL=https://cdn-ind.testnet.deltaex.org` + real **Delta Demo** `DELTA_API_KEY` / `DELTA_API_SECRET` (with your server's outgoing IP whitelisted)
- `AI_PROVIDER`, `AI_MODEL`, and corresponding API key set
- `CORS_ORIGINS=https://<your-deployed-url>`

## Known Limits
- Does not simulate partial fills, stop-loss/bracket orders, or bot process restarts mid-flight.
- Static AST analysis (`R1`–`R8`) inspects syntactic patterns only and cannot prove trading code is safe.
- Passing pre-flight tests reduces known failure bugs, **not** a guarantee of safe live trading.
