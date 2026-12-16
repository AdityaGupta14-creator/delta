import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  XCircle,
} from 'lucide-react';
import type { ExecutionEvent, TestRun } from '../../types/api';

interface ActionsSidebarProps {
  run: TestRun | null;
  selectedEventId: string | null;
  onSelectEvent: (id: string) => void;
}

function StatusIcon({ status }: { status: ExecutionEvent['status'] }) {
  if (status === 'ok') {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#0ecb81]" aria-hidden="true" />;
  }
  if (status === 'bad') {
    return <XCircle className="h-3.5 w-3.5 shrink-0 text-[#f6465d]" aria-hidden="true" />;
  }
  if (status === 'warn') {
    return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#f59e0b]" aria-hidden="true" />;
  }
  return <CircleDot className="h-3.5 w-3.5 shrink-0 text-[#ff7a00]" aria-hidden="true" />;
}

const PHASE_GROUPS: { key: ExecutionEvent['phase']; title: string }[] = [
  { key: 'before', title: 'BEFORE EXECUTION' },
  { key: 'execution', title: 'EXECUTION' },
  { key: 'after', title: 'AFTER EXECUTION' },
];

export function ActionsSidebar({
  run,
  selectedEventId,
  onSelectEvent,
}: ActionsSidebarProps) {
  const [tab, setTab] = useState<'actions' | 'metadata'>('actions');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const events = run?.events ?? [];

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <aside
      className="pw-panel flex h-full flex-col overflow-hidden"
      aria-label="Execution actions sidebar"
    >
      <div className="flex items-center border-b border-[#252a34] bg-[#181c22] px-2">
        <button
          type="button"
          onClick={() => setTab('actions')}
          className={`px-2.5 py-1.5 text-[11px] font-medium ${
            tab === 'actions' ? 'pw-tab-active' : 'text-[#8b94a5] hover:text-[#f0f2f5]'
          }`}
        >
          Actions
        </button>
        <button
          type="button"
          onClick={() => setTab('metadata')}
          className={`px-2.5 py-1.5 text-[11px] font-medium ${
            tab === 'metadata' ? 'pw-tab-active' : 'text-[#8b94a5] hover:text-[#f0f2f5]'
          }`}
        >
          Metadata
        </button>
      </div>

      <div className="flex-1 overflow-y-auto bg-[#14171c]">
        {tab === 'actions' ? (
          events.length === 0 ? (
            <div className="p-3 font-mono text-[11px] text-[#565e6d]">
              No execution actions recorded yet.
            </div>
          ) : (
            <div>
              {PHASE_GROUPS.map((group) => {
                const items = events.filter((e) => e.phase === group.key);
                if (items.length === 0) return null;
                const isClosed = Boolean(collapsed[group.key]);

                return (
                  <div key={group.key} className="border-b border-[#252a34]">
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.key)}
                      className="flex w-full items-center justify-between bg-[#1b1f26] px-2.5 py-1 text-left font-mono text-[10px] font-semibold tracking-wider text-[#8b94a5] hover:text-[#f0f2f5]"
                    >
                      <span className="flex items-center gap-1">
                        {isClosed ? (
                          <ChevronRight className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                        {group.title}
                      </span>
                      <span className="text-[#565e6d]">{items.length}</span>
                    </button>

                    {!isClosed && (
                      <ul className="divide-y divide-[#20252e]">
                        {items.map((ev) => {
                          const selected = selectedEventId === ev.id;
                          return (
                            <li key={ev.id}>
                              <button
                                type="button"
                                onClick={() => onSelectEvent(ev.id)}
                                className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors ${
                                  selected
                                    ? 'pw-row-selected'
                                    : ev.status === 'bad'
                                      ? 'bg-[#f6465d]/10 hover:bg-[#f6465d]/15'
                                      : 'hover:bg-[#1b1f26]'
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <StatusIcon status={ev.status} />
                                  <div className="min-w-0">
                                    <div className="truncate text-[11.5px] text-[#f0f2f5]">
                                      {ev.label}
                                    </div>
                                    <div className="font-mono text-[10px] text-[#8b94a5]">
                                      {ev.ts}
                                    </div>
                                  </div>
                                </div>
                                <span className="shrink-0 font-mono text-[10px] text-[#8b94a5]">
                                  {ev.duration_ms}ms
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : !run ? (
          <div className="p-3 font-mono text-[11px] text-[#565e6d]">
            Run metadata will appear here after test execution.
          </div>
        ) : (
          <dl className="divide-y divide-[#20252e] p-2.5 font-mono text-[11px]">
            {[
              ['Run ID', run.run_id ?? '—'],
              ['Scenario ID', run.scenario_id ?? '—'],
              ['Bot', `${run.bot_name ?? '—'} (${run.bot_version ?? '—'})`],
              ['Instrument', run.instrument ?? '—'],
              ['Environment', run.environment ?? '—'],
              ['Verdict', run.verdict ?? '—'],
              ['Original orders', String(run.verification?.original_order_count ?? '—')],
              [
                'Final orders',
                run.orders_found === null ? 'unknown' : String(run.orders_found),
              ],
              ['Retries', String(run.verification?.retry_count ?? 0)],
              ['Alerts', String(run.verification?.alerts_generated ?? 0)],
              ['Duration', run.duration_ms !== undefined ? `${run.duration_ms}ms` : '—'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-2 py-1.5">
                <dt className="text-[#8b94a5]">{k}</dt>
                <dd className="text-right text-[#f0f2f5]">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </aside>
  );
}
