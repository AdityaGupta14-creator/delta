import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitCompare,
  Play,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { CodeChangeItem, ComparisonResult, TestRun } from '../../types/api';

interface ComparisonLabProps {
  comparison: ComparisonResult | null;
  isComparing: boolean;
  error: string | null;
  onRunComparison: () => void;
}

function StepFlow({ run, label }: { run: TestRun; label: string }) {
  const verdictCls =
    run.verdict === 'PASS'
      ? 'text-[#0ecb81] border-[#0ecb81]/50 bg-[#0ecb81]/12'
      : run.verdict === 'FAIL'
        ? 'text-[#f6465d] border-[#f6465d]/50 bg-[#f6465d]/12'
        : 'text-[#f59e0b] border-[#f59e0b]/50 bg-[#f59e0b]/12';

  return (
    <div className="border border-[#252a34] bg-[#0d1015] p-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-semibold text-[#f0f2f5]">
          {label} ({run.run_id})
        </span>
        <span className={`rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] font-bold ${verdictCls}`}>
          {run.verdict} · orders: {run.orders_found ?? 'unknown'} ({run.duration_ms}ms)
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1 font-mono text-[10.5px]">
        {run.events
          .filter((e) => e.phase !== 'before')
          .map((ev, idx, arr) => (
            <div key={ev.id} className="flex items-center gap-1">
              <span
                className={`rounded-[2px] border px-1.5 py-0.5 ${
                  ev.status === 'bad'
                    ? 'border-[#f6465d]/50 bg-[#f6465d]/12 text-[#f6465d]'
                    : ev.status === 'warn'
                      ? 'border-[#f59e0b]/50 bg-[#f59e0b]/12 text-[#f59e0b]'
                      : 'border-[#252a34] bg-[#14171c] text-[#f0f2f5]'
                }`}
              >
                {ev.label}
              </span>
              {idx < arr.length - 1 && (
                <ArrowRight className="h-3 w-3 shrink-0 text-[#565e6d]" />
              )}
            </div>
          ))}
      </div>
    </div>
  );
}

export function ComparisonLab({
  comparison,
  isComparing,
  error,
  onRunComparison,
}: ComparisonLabProps) {
  const [selectedChange, setSelectedChange] = useState<CodeChangeItem | null>(null);
  const [activeScenarioIdx, setActiveScenarioIdx] = useState(0);

  if (isComparing) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 font-mono text-xs text-[#8b94a5]">
        Running Bot A and Bot B identically across all 5 failure scenarios...
      </div>
    );
  }

  if (!comparison) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <GitCompare className="h-8 w-8 text-[#ff7a00]" />
        <div className="max-w-md space-y-1">
          <h2 className="text-sm font-semibold text-[#f0f2f5]">
            Bot A vs Bot B Comparison Lab
          </h2>
          <p className="text-xs text-[#8b94a5]">
            Run the original bot (Bot A) and the corrected version (Bot B) side by side against identical failure scenarios, exchange conditions, and deterministic PASS/FAIL checks.
          </p>
        </div>
        {error && (
          <div className="border border-[#f6465d]/50 bg-[#f6465d]/12 px-3 py-2 text-xs text-[#f6465d]">
            {error}
          </div>
        )}
        <button
          type="button"
          onClick={onRunComparison}
          className="pw-btn-primary inline-flex h-8 items-center gap-1.5 px-4 text-xs"
        >
          <Play className="h-3.5 w-3.5 fill-current" />
          Run 5-Scenario Comparison
        </button>
      </div>
    );
  }

  const botALines = comparison.bot_a.code.split(/\r?\n/);
  const botBLines = comparison.bot_b.code.split(/\r?\n/);
  const aSet = new Set(botALines);
  const bSet = new Set(botBLines);

  const selectedScenario = comparison.scenarios[activeScenarioIdx] ?? comparison.scenarios[0];
  const changeList = comparison.changes ?? [];
  const activeChange = selectedChange ?? changeList[0] ?? null;

  return (
    <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
      {error && (
        <div className="border border-[#f6465d]/50 bg-[#f6465d]/12 px-3 py-2 text-xs text-[#f6465d]">
          {error}
        </div>
      )}

      <section className="grid grid-cols-1 gap-2 border border-[#252a34] bg-[#14171c] p-3 lg:grid-cols-12">
        <div className="space-y-1.5 lg:col-span-9">
          <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#f6465d]">
              <XCircle className="h-4 w-4" />
              {comparison.verdict.bot_a_label}
            </span>
            <ArrowRight className="h-4 w-4 text-[#565e6d]" />
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0ecb81]">
              <CheckCircle2 className="h-4 w-4" />
              {comparison.verdict.bot_b_label}
            </span>
          </div>
          <p className="text-xs text-[#f0f2f5]">{comparison.verdict.improved_summary}</p>
          <p className="flex items-center gap-1.5 text-[11px] text-[#f59e0b]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {comparison.verdict.disclaimer}
          </p>
        </div>

        <div className="flex items-center justify-end lg:col-span-3">
          <button
            type="button"
            onClick={onRunComparison}
            className="pw-btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-xs"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Rerun Comparison
          </button>
        </div>
      </section>

      <section className="pw-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252a34] bg-[#181c22] px-3 py-1.5">
          <span className="text-xs font-semibold text-[#f0f2f5]">
            Side-by-Side Code Diff — Click any changed line to inspect why
          </span>
          <span className="font-mono text-[11px] text-[#8b94a5]">
            Left: {comparison.bot_a.name} ({comparison.bot_a.version}) · Right: {comparison.bot_b.name} ({comparison.bot_b.version})
          </span>
        </div>

        <div className="grid grid-cols-1 divide-y divide-[#252a34] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <div className="max-h-72 overflow-auto bg-[#0d1015] py-1 font-mono text-[11px] leading-5">
            {botALines.map((line, i) => {
              const removed = line.trim() !== '' && !bSet.has(line);
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => {
                    if (changeList.length > 0) setSelectedChange(changeList[0]);
                  }}
                  className={`flex w-full text-left ${
                    removed
                      ? 'bg-[#f6465d]/16 text-[#f6465d] hover:bg-[#f6465d]/24'
                      : 'text-[#d1d5db] hover:bg-[#1b1f26]'
                  }`}
                >
                  <span className="w-10 shrink-0 select-none border-r border-[#20252e] px-2 text-right text-[#565e6d]">
                    {i + 1}
                  </span>
                  <span className="whitespace-pre px-2.5">{line || ' '}</span>
                </button>
              );
            })}
          </div>

          <div className="max-h-72 overflow-auto bg-[#0d1015] py-1 font-mono text-[11px] leading-5">
            {botBLines.map((line, i) => {
              const added = line.trim() !== '' && !aSet.has(line);
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => {
                    const matched =
                      line.includes('lookup_first')
                        ? changeList.find((c) => c.id === 'chg-idemp')
                        : line.includes('LookupError')
                          ? changeList.find((c) => c.id === 'chg-lookup')
                          : line.includes('RateLimitError')
                            ? changeList.find((c) => c.id === 'chg-429')
                            : changeList.find((c) => c.id === 'chg-qty');
                    setSelectedChange(matched ?? changeList[0] ?? null);
                  }}
                  className={`flex w-full text-left ${
                    added
                      ? 'bg-[#0ecb81]/16 text-[#0ecb81] hover:bg-[#0ecb81]/24'
                      : 'text-[#d1d5db] hover:bg-[#1b1f26]'
                  }`}
                >
                  <span className="w-10 shrink-0 select-none border-r border-[#20252e] px-2 text-right text-[#565e6d]">
                    {i + 1}
                  </span>
                  <span className="whitespace-pre px-2.5">{line || ' '}</span>
                </button>
              );
            })}
          </div>
        </div>

        {activeChange && (
          <div className="border-t border-[#252a34] bg-[#181c22] p-2.5">
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              {changeList.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setSelectedChange(ch)}
                  className={`rounded-[3px] border px-2 py-0.5 text-[11px] ${
                    activeChange.id === ch.id
                      ? 'border-[#ff7a00] bg-[#ff7a00]/15 text-[#f0f2f5]'
                      : 'border-[#252a34] bg-[#0d1015] text-[#8b94a5] hover:text-[#f0f2f5]'
                  }`}
                >
                  {ch.title}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 border border-[#252a34] bg-[#0d1015] p-2 text-xs md:grid-cols-3">
              <div>
                <div className="text-[10px] text-[#f6465d]">What was wrong</div>
                <div className="mt-0.5 text-[#f0f2f5]">{activeChange.what_was_wrong}</div>
              </div>
              <div>
                <div className="text-[10px] text-[#0ecb81]">Why it was changed</div>
                <div className="mt-0.5 text-[#f0f2f5]">{activeChange.why_changed}</div>
              </div>
              <div>
                <div className="text-[10px] text-[#ff7a00]">Failure scenario addressed</div>
                <div className="mt-0.5 font-mono text-[#f0f2f5]">{activeChange.scenario}</div>
              </div>
            </div>
          </div>
        )}
      </section>

      {selectedScenario && (
        <section className="pw-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252a34] bg-[#181c22] px-3 py-1.5">
            <span className="text-xs font-semibold text-[#f0f2f5]">
              Side-by-Side Execution Timelines (Identical Scenario & Inputs)
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {comparison.scenarios.map((sc, idx) => (
                <button
                  key={sc.scenario_id}
                  type="button"
                  onClick={() => setActiveScenarioIdx(idx)}
                  className={`rounded-[3px] border px-2 py-0.5 text-[11px] ${
                    activeScenarioIdx === idx
                      ? 'border-[#ff7a00] bg-[#ff7a00]/18 text-[#f0f2f5]'
                      : 'border-[#252a34] bg-[#0d1015] text-[#8b94a5] hover:text-[#f0f2f5]'
                  }`}
                >
                  {sc.scenario_name}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 p-2.5 lg:grid-cols-2">
            <StepFlow
              run={selectedScenario.bot_a_run}
              label={`BOT A — ${comparison.bot_a.name}`}
            />
            <StepFlow
              run={selectedScenario.bot_b_run}
              label={`BOT B — ${comparison.bot_b.name}`}
            />
          </div>
        </section>
      )}

      <section className="pw-panel overflow-hidden">
        <div className="flex items-center gap-2 border-b border-[#252a34] bg-[#181c22] px-3 py-1.5">
          <ShieldAlert className="h-3.5 w-3.5 text-[#ff7a00]" />
          <span className="text-xs font-semibold text-[#f0f2f5]">
            Comparison Metrics (Actual Backend Execution Results)
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left font-mono text-xs">
            <thead>
              <tr className="border-b border-[#252a34] bg-[#14171c] text-[#8b94a5]">
                <th className="px-3 py-2 font-sans">Metric</th>
                <th className="px-3 py-2">Bot A ({comparison.bot_a.version})</th>
                <th className="px-3 py-2">Bot B ({comparison.bot_b.version})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20252e]">
              {comparison.metrics.map((row) => {
                const colorCell = (val: string) =>
                  val === 'PASS' || val === '0'
                    ? 'text-[#0ecb81] font-semibold'
                    : val === 'FAIL'
                      ? 'text-[#f6465d] font-semibold'
                      : 'text-[#f0f2f5]';

                return (
                  <tr key={row.metric} className="hover:bg-[#1b1f26]">
                    <td className="px-3 py-1.5 font-sans text-[#f0f2f5]">
                      {row.metric}
                    </td>
                    <td className={`px-3 py-1.5 ${colorCell(row.bot_a)}`}>
                      {row.bot_a}
                    </td>
                    <td className={`px-3 py-1.5 ${colorCell(row.bot_b)}`}>
                      {row.bot_b}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
