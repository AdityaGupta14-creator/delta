# Bot Pre-Flight Test — Execution Inspector & Comparison Lab

A Playwright-Trace-Viewer-inspired developer testing environment for trading bots running against Delta Exchange Demo (testnet) and an isolated simulated gateway.

## Architecture

- **Frontend (`src/`)**: React + Vite + TypeScript + Tailwind dark developer IDE layout:
  - **Execution Inspector**: Top trace header, horizontal proportional execution timeline, left chronological `Actions | Metadata` sidebar, main `Event Inspector | Exchange Orders | AST & AI Fix` panel, and bottom `Events | API Logs | Network | Console | Errors | Source` debugging tabs.
  - **Comparison Lab**: VS Code-style side-by-side Bot A vs Bot B code diff with clickable change explanations, side-by-side execution timelines across all 5 failure scenarios, metrics table, and final verdict.
  - **Bot Upload**: Upload or paste custom `.py` bots analyzed via AST and executed in an isolated worker subprocess.
- **Backend (`preflight-backend/backend/`)**: FastAPI + AST Analyzer + Isolated Subprocess Sandbox (`sandbox.py` / `sandbox_worker.py`) + Deterministic 5-Scenario Verification Engine (`engine.py`) + Delta Exchange Demo client (`delta.py`).

## Five Supported Failure Scenarios

1. **Reply lost (`reply_lost`)**: Exchange accepts order, confirmation is dropped before reaching the bot.
2. **Request never arrived (`request_never_arrived`)**: Order request is dropped before reaching the exchange.
3. **Exchange can't be queried (`exchange_cant_be_queried`)**: Bot's order-status lookup fails (`LookupError` / HTTP 503).
4. **Late arrival (`late_arrival`)**: First order is asynchronously delayed past the bot timeout, then arrives at the exchange.
5. **Rejected or rate-limited (`rate_limited`)**: Exchange returns HTTP 429 Too Many Requests to test bounded retry & backoff.

## Running Locally

1. **Backend**:
   ```bash
   cd preflight-backend/backend
   pip install -r requirements.txt
   python -m uvicorn main:app --host 127.0.0.1 --port 8000
   ```
2. **Frontend**:
   ```bash
   npm install
   npm run dev
   ```
   Open `http://localhost:5173`. Set `VITE_MOCK=true` only if running the UI without a backend.
