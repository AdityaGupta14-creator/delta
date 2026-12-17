# Bot Pre-Flight Test

Test what your Python trading bot does when an order goes wrong on Delta Exchange, before it risks real money.

## Project Structure

- **Backend (`preflight-backend/backend/`)**: FastAPI server with deterministic Python AST analysis (`analysis.py`), pre-order checks (`precheck.py`), an isolated subprocess sandbox (`sandbox.py` / `sandbox_worker.py`), a 5-scenario fault-injecting gateway and deterministic verification engine (`engine.py`), Delta Exchange client (`delta.py`), and AI explanation layer (`ai.py`).
- **Frontend (`project-bolt-sb1-5x8hcjvw/project/`)**: React + Vite + TypeScript + Tailwind fixed-height (`100dvh`) 4-page wizard (`1 Bot`, `2 Scenario`, `3 Test run`, `4 Result and fix`) using `react-resizable-panels` and `framer-motion`, hosted on port `5174`.

## Five Supported Failure Scenarios

1. **Reply gets lost (`reply_lost`)**: Delta accepts the order, then the confirmation reply is dropped before reaching the bot.
2. **Order never arrives (`never_arrived`)**: Request drops before reaching Delta.
3. **Exchange can't be checked (`exchange_down`)**: Order-status lookup fails after an uncertain submission.
4. **Order arrives late (`late_arrival`)**: The initial request arrives asynchronously after the bot's timeout window.
5. **Order is rejected (`rejected`)**: Exchange returns HTTP 429 rate-limit errors.

## Running Locally

1. **Backend (port `8000`)**:
   ```bash
   cd preflight-backend/backend
   pip install -r requirements.txt
   cp .env.example .env
   # Use Delta Demo (testnet) keys only, or set DELTA_MOCK=1 for in-memory development
   python -m uvicorn main:app --host 127.0.0.1 --port 8000
   ```

2. **Frontend (port `5174`)**:
   ```bash
   cd project-bolt-sb1-5x8hcjvw/project
   npm install
   npm run dev
   ```
   Open `http://localhost:5174/`.
