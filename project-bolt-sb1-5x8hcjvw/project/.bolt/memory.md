# Project memory

## Product intent & audience

- Trading Bot Execution Inspector: a developer-tools platform for traders to upload Python trading bots, analyze code, run them against controlled exchange-failure scenarios, inspect execution traces, and compare original (Bot A) vs fixed (Bot B) versions.
- Target audience: traders/developers evaluating bot robustness; framed as a "judge can follow the story" flow: Upload → Analyze → Test → Inspect → Fix → Compare → Export.
- Explicitly out of scope: trading charts, portfolios, market news, generic analytics.
- Core domains modeled: Bot, Bot version, Test run, Scenario, Execution event, Order record, API log, Analysis finding, Code diff, Verification result.

## Brand personality & voice

- Precision instrument aesthetic: dense, technical, forensic — a "pre-flight test" / trace-viewer feel, not a marketing site.
- Voice: factual, evidence-driven. Results must show exact evidence; no unverifiable claims.
- Trust rules carried into UX language: verification is deterministic (never LLM-decided); demo/simulated data must be clearly labeled and never mixed with real results; passing tests must not imply safe live trading.

## Visual design & UX direction

- Playwright-inspired execution inspector: dense multi-panel trace layout, priority on the inspector layout and interactive timeline/event inspector.
- Bottom tabs: Network (request timing, delays, drops, injected HTTP errors), Console (prints, warnings, exceptions, retries), Errors (issues + severity + source location), Source (Python code with line numbers, highlighted problem lines, navigation from selected event). All tabs must be interactive; no dead/decorative buttons.
- Scenario selector with five failure scenarios: Reply Lost, Request Never Arrived, Exchange Can't Be Queried, Late Arrival (must model real async delivery, not fake timeouts), Rejected/Rate-Limited (bounded retries, backoff).
- Comparison Lab page: VS Code-style side-by-side diff (red = removed/unsafe, green = added/corrected, neutral = unchanged); clicking a change explains what was wrong, why changed, which scenario it addresses. Side-by-side timelines and metrics table per bot. Final verdict section with explicit caveats.
- Dark and light mode toggle; responsive layout for smaller screens.
- Interactive: selectable timeline events, expandable API request details, run/rerun, dynamic result updates, exportable reports.
- Results taxonomy: PASS / FAIL / CAN'T CHECK (used when evidence is unreliable), with stored evidence (scenario ID, run ID, order counts, retries, alerts, event IDs, reason).

## Decisions, constraints & rationale

- Frontend: vite-react (JSX, Tailwind, lucide-react), `@/` path alias — per `.bolt/prompt` global instructions.
- Intended production architecture: Python FastAPI backend with AST parsing, trading-specific detection rules, control-flow/order-handling analysis; frontend/backend layers kept separate. Backend not yet implemented — current build uses clearly labeled demonstration data behind a clean API integration structure.
- Verification must be deterministic and backend-computed from recorded events and exchange order records; never hardcoded or AI-invented results. AI may only explain findings and propose fixes, not assert safety or fabricate outcomes.
- Bot A is never overwritten; Bot B is created only after trader approves proposed fixes.
- Execution safety: uploaded Python never runs on the main web server — isolated execution environments, controlled exchange access, backend-side credential management, no API secrets in frontend code, Delta Demo kept separate from live trading.
- Late-build fix: moved font import above Tailwind directives to resolve stylesheet build warning; type checks and production build pass.

## Open questions & assumptions

- FastAPI backend is not yet implemented; the whole current experience runs on labeled demo data. Backend contracts/endpoints still need to be defined and wired.
- Actual bot execution sandboxing (how uploaded Python is safely run and instrumented) is unresolved.
- Definition of "safe retry" per scenario (counts, backoff bounds, alert thresholds) may need tuning once real verification runs exist.
- Export report format and destination (client-side generation vs backend) not yet decided.
- Assumption: five scenarios fully cover the demo scope; additional scenario types deferred.