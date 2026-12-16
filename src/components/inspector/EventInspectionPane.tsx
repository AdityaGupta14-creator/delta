import { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  BotVersion,
  ExecutionEvent,
  TestRun,
} from '../../types/api';

interface EventInspectionPaneProps {
  run: TestRun | null;
  selectedBot: BotVersion | null;
  selectedEvent: ExecutionEvent | null;
  isApprovingFix: boolean;
  onApproveFix: () => void;
  onJumpToSourceLine: (line: number) => void;
}

function ExpandableJson({ title, data }: { title: string; data: unknown }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="border border-[#252a34] bg-[#0d1015]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between bg-[#1b1f26] px-2.5 py-1 text-left font-mono text-[11px] font-medium text-[#f0f2f5] hover:bg-[#222731]"
      >
        <span className="flex items-center gap-1">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {title}
        </span>
      </button>
      {open && (
        <pre className="max-h-52 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed text-[#d1d5db]">
          {typeof data === 'string' ? data : JSON.stringify(data, null, 2)}
        </pre>
      )}
    </div>
  );
}

function FieldGrid({ rows }: { rows: [string, string | number | undefined | null][] }) {
  return (
    <dl className="grid grid-cols-1 gap-px border border-[#252a34] bg-[#252a34] sm:grid-cols-2">
      {rows.map(([label, val]) => (
        <div key={label} className="bg-[#14171c] px-2.5 py-1.5">
          <dt className="text-[10px] text-[#8b94a5]">{label}</dt>
          <dd className="mt-0.5 break-all font-mono text-[11.5px] text-[#f0f2f5]">
            {val === null || val === undefined || val === '' ? '—' : String(val)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function EventInspectionPane({
  run,
  selectedBot,
  selectedEvent,
  isApprovingFix,
  onApproveFix,
  onJumpToSourceLine,
}: EventInspectionPaneProps) {
  const [tab, setTab] = useState<'inspector' | 'orders' | 'ai_fix'>('inspector');

  const findings = run?.findings ?? selectedBot?.findings ?? [];
  const verdict = run?.verdict;

  return (
    <section
      className="pw-panel flex h-full flex-col overflow-hidden"
      aria-label="Event inspection main panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252a34] bg-[#181c22] px-2">
        <div className="flex items-center">
          <button
            type="button"
            onClick={() => setTab('inspector')}
            className={`px-2.5 py-1.5 text-[11px] font-medium ${
              tab === 'inspector' ? 'pw-tab-active' : 'text-[#8b94a5] hover:text-[#f0f2f5]'
            }`}
          >
            Event Inspector
          </button>
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`px-2.5 py-1.5 text-[11px] font-medium ${
              tab === 'orders' ? 'pw-tab-active' : 'text-[#8b94a5] hover:text-[#f0f2f5]'
            }`}
          >
            Exchange Orders ({run?.orders.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setTab('ai_fix')}
            className={`px-2.5 py-1.5 text-[11px] font-medium ${
              tab === 'ai_fix' ? 'pw-tab-active' : 'text-[#8b94a5] hover:text-[#f0f2f5]'
            }`}
          >
            AST & AI Fix ({findings.length})
          </button>
        </div>

        {run && verdict && (
          <div className="flex items-center gap-2 py-1 pr-1 font-mono text-[11px]">
            {verdict === 'PASS' ? (
              <span className="inline-flex items-center gap-1 text-[#0ecb81]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                PASS · orders found: {run.orders_found}, expected: {run.expected_orders}
              </span>
            ) : verdict === 'FAIL' ? (
              <span className="inline-flex items-center gap-1 text-[#f6465d]">
                <XCircle className="h-3.5 w-3.5" />
                FAIL · orders found: {run.orders_found}, expected: {run.expected_orders}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[#f59e0b]">
                <AlertTriangle className="h-3.5 w-3.5" />
                CAN&apos;T CHECK · orders found: unknown
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto bg-[#14171c] p-3">
        {tab === 'inspector' ? (
          !run ? (
            <div className="space-y-3">
              <div className="border border-[#252a34] bg-[#1b1f26] p-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#f0f2f5]">
                  <Code2 className="h-4 w-4 text-[#ff7a00]" />
                  <span>Ready for pre-flight trace inspection</span>
                </div>
                <p className="mt-1 text-xs text-[#8b94a5]">
                  Select or upload a Python trading bot, pick one of the five failure scenarios, and click <strong>Run Test</strong> to record timeline events, exchange API calls, and deterministic PASS/FAIL verification.
                </p>
              </div>

              {findings.length > 0 && (
                <div className="border border-[#252a34] bg-[#1b1f26] p-3">
                  <div className="mb-2 text-xs font-semibold text-[#f59e0b]">
                    Static AST findings detected before execution ({findings.length})
                  </div>
                  <div className="space-y-1.5">
                    {findings.map((f, i) => (
                      <div
                        key={i}
                        className="flex flex-wrap items-center justify-between gap-2 border border-[#252a34] bg-[#0d1015] px-2.5 py-1.5 text-[11px]"
                      >
                        <div>
                          <span className="font-mono font-semibold text-[#f6465d]">
                            {f.rule_id}
                          </span>
                          <span className="mx-1.5 text-[#565e6d]">·</span>
                          <span className="text-[#f0f2f5]">{f.evidence}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onJumpToSourceLine(f.line)}
                          className="font-mono text-[10px] text-[#ff7a00] hover:underline"
                        >
                          Line {f.line}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : !selectedEvent ? (
            <div className="font-mono text-xs text-[#565e6d]">
              Select any event from the timeline or Actions list to inspect it.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252a34] pb-2">
                <div>
                  <div className="font-mono text-[10px] text-[#8b94a5]">
                    {selectedEvent.phase.toUpperCase()} · {selectedEvent.id} · {selectedEvent.ts} ({selectedEvent.duration_ms}ms)
                  </div>
                  <h2 className="text-sm font-semibold text-[#f0f2f5]">
                    {selectedEvent.label}
                  </h2>
                </div>
                {selectedEvent.source_line && (
                  <button
                    type="button"
                    onClick={() => onJumpToSourceLine(selectedEvent.source_line!)}
                    className="pw-btn inline-flex items-center gap-1 px-2 py-1 font-mono text-[11px] text-[#ff7a00]"
                  >
                    <Code2 className="h-3 w-3" />
                    Jump to line {selectedEvent.source_line}
                  </button>
                )}
              </div>

              {selectedEvent.snapshot.kind === 'order_request' && (
                <>
                  <FieldGrid
                    rows={[
                      ['Instrument', selectedEvent.snapshot.instrument],
                      ['Order side', selectedEvent.snapshot.side],
                      ['Quantity', selectedEvent.snapshot.quantity],
                      ['Order type', selectedEvent.snapshot.order_type],
                      ['Client order ID', selectedEvent.snapshot.client_order_id],
                      ['Request timestamp', selectedEvent.snapshot.timestamp],
                    ]}
                  />
                  <ExpandableJson
                    title="Request payload"
                    data={selectedEvent.snapshot.payload ?? selectedEvent.details}
                  />
                </>
              )}

              {selectedEvent.snapshot.kind === 'injected_failure' && (
                <>
                  <FieldGrid
                    rows={[
                      ['Failure scenario', selectedEvent.snapshot.scenario],
                      ['Why it was injected', selectedEvent.snapshot.why_injected],
                      ['Intercepted / modified response', selectedEvent.snapshot.intercepted],
                      ['Expected bot behaviour', selectedEvent.snapshot.expected_behaviour],
                      ['Actual bot behaviour', selectedEvent.snapshot.actual_behaviour],
                    ]}
                  />
                  <ExpandableJson title="Fault details" data={selectedEvent.details} />
                </>
              )}

              {selectedEvent.snapshot.kind === 'duplicate_order' && (
                <>
                  <FieldGrid
                    rows={[
                      ['Original order ID', selectedEvent.snapshot.original_order_id],
                      ['Second order ID', selectedEvent.snapshot.second_order_id],
                      ['Original order status', selectedEvent.snapshot.original_order_status],
                      ['Duplicate detection evidence', selectedEvent.snapshot.evidence],
                    ]}
                  />
                  {selectedEvent.snapshot.source_code && (
                    <ExpandableJson
                      title={`Related Python source (lines ${(selectedEvent.snapshot.related_lines ?? []).map(([s, e]) => `${s}-${e}`).join(', ') || 'all'})`}
                      data={selectedEvent.snapshot.source_code}
                    />
                  )}
                </>
              )}

              {selectedEvent.snapshot.kind === 'code_error' && (
                <>
                  <FieldGrid
                    rows={[
                      ['Source file', selectedEvent.snapshot.file],
                      ['Function name', selectedEvent.snapshot.function],
                      ['Line number', selectedEvent.snapshot.line],
                      ['Explanation', selectedEvent.snapshot.explanation],
                    ]}
                  />
                  {selectedEvent.snapshot.original_code && (
                    <ExpandableJson
                      title="Original Python code"
                      data={selectedEvent.snapshot.original_code}
                    />
                  )}
                </>
              )}

              {['setup', 'exchange_response', 'retry', 'verification', 'alert', 'log', 'generic'].includes(
                selectedEvent.snapshot.kind,
              ) && (
                <>
                  <div className="border border-[#252a34] bg-[#1b1f26] p-2.5 text-xs text-[#f0f2f5]">
                    {selectedEvent.snapshot.summary ?? selectedEvent.label}
                  </div>
                  <ExpandableJson
                    title="Event snapshot data"
                    data={selectedEvent.snapshot.data ?? selectedEvent.details}
                  />
                </>
              )}

              {run.verification && (
                <div className="border border-[#252a34] bg-[#1b1f26] p-2.5">
                  <div className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#8b94a5]">
                    Deterministic Verification Evidence
                  </div>
                  <FieldGrid
                    rows={[
                      ['Scenario ID', run.verification.scenario_id],
                      ['Run ID', run.verification.run_id],
                      ['Original order count', run.verification.original_order_count],
                      [
                        'Final order count',
                        run.verification.final_order_count === null
                          ? 'unknown'
                          : run.verification.final_order_count,
                      ],
                      ['Retry count', run.verification.retry_count],
                      ['Alerts generated', run.verification.alerts_generated],
                      ['Verification reason', run.verification.reason],
                      ['Relevant event IDs', run.verification.relevant_event_ids.join(', ')],
                    ]}
                  />
                </div>
              )}
            </div>
          )
        ) : tab === 'orders' ? (
          <div>
            {!run ? (
              <p className="font-mono text-xs text-[#565e6d]">
                No exchange orders yet. Run a test to inspect recorded orders.
              </p>
            ) : run.orders.length === 0 ? (
              <p className="font-mono text-xs text-[#8b94a5]">
                {run.verdict === 'CANT_CHECK'
                  ? 'Exchange orders could not be queried for this run.'
                  : 'Zero orders were recorded on the exchange for this run.'}
              </p>
            ) : (
              <div className="overflow-x-auto border border-[#252a34]">
                <table className="w-full border-collapse text-left font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-[#252a34] bg-[#1b1f26] text-[#8b94a5]">
                      <th className="px-2.5 py-1.5">Order ID</th>
                      <th className="px-2.5 py-1.5">Client Order ID</th>
                      <th className="px-2.5 py-1.5">Side</th>
                      <th className="px-2.5 py-1.5 text-right">Qty</th>
                      <th className="px-2.5 py-1.5 text-right">Price</th>
                      <th className="px-2.5 py-1.5">State</th>
                      <th className="px-2.5 py-1.5 text-right">Time</th>
                      <th className="px-2.5 py-1.5 text-right">Verification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#20252e]">
                    {run.orders.map((o, idx) => (
                      <tr key={`${o.id}-${idx}`} className="hover:bg-[#1b1f26]">
                        <td className="px-2.5 py-1.5 text-[#f0f2f5]">{o.id}</td>
                        <td className="px-2.5 py-1.5 text-[#8b94a5]">
                          {o.client_order_id ?? '—'}
                        </td>
                        <td
                          className={`px-2.5 py-1.5 font-semibold ${
                            o.side === 'buy' ? 'text-[#0ecb81]' : 'text-[#f6465d]'
                          }`}
                        >
                          {o.side}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-[#f0f2f5]">{o.size}</td>
                        <td className="px-2.5 py-1.5 text-right text-[#f0f2f5]">
                          {o.price ?? '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#f0f2f5]">{o.state}</td>
                        <td className="px-2.5 py-1.5 text-right text-[#8b94a5]">{o.time}</td>
                        <td className="px-2.5 py-1.5 text-right">
                          {o.duplicate || idx > 0 ? (
                            <span className="rounded-[2px] border border-[#f6465d]/50 bg-[#f6465d]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#f6465d]">
                              Duplicate
                            </span>
                          ) : (
                            <span className="text-[10px] text-[#0ecb81]">Primary</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {run?.ai && (
              <div className="border border-[#252a34] bg-[#1b1f26] p-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f0f2f5]">
                    <Bot className="h-3.5 w-3.5 text-[#ff7a00]" />
                    AI Explanation
                  </span>
                  {!run.ai.available && (
                    <span className="font-mono text-[10px] text-[#f59e0b]">
                      AI unavailable (deterministic analysis shown)
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-[#f0f2f5]">{run.ai.explanation}</p>
              </div>
            )}

            {findings.length > 0 && (
              <div className="overflow-x-auto border border-[#252a34]">
                <table className="w-full border-collapse text-left font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-[#252a34] bg-[#1b1f26] text-[#8b94a5]">
                      <th className="px-2.5 py-1.5">Rule ID</th>
                      <th className="px-2.5 py-1.5">Severity</th>
                      <th className="px-2.5 py-1.5">Location</th>
                      <th className="px-2.5 py-1.5">Evidence & Fix</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#20252e]">
                    {findings.map((f, i) => (
                      <tr key={i} className="hover:bg-[#1b1f26]">
                        <td className="px-2.5 py-1.5 font-semibold text-[#f6465d]">
                          {f.rule_id}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#f59e0b]">{f.severity}</td>
                        <td className="px-2.5 py-1.5">
                          <button
                            type="button"
                            onClick={() => onJumpToSourceLine(f.line)}
                            className="text-[#ff7a00] hover:underline"
                          >
                            {f.function}:{f.line}
                          </button>
                        </td>
                        <td className="px-2.5 py-1.5 font-sans text-[#f0f2f5]">
                          <div>{f.evidence}</div>
                          <div className="mt-0.5 text-[11px] text-[#0ecb81]">
                            Suggested: {f.suggested_fix}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {run?.ai?.suggested_fix && (
              <div className="space-y-2 border border-[#252a34] bg-[#1b1f26] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#f0f2f5]">
                    <ShieldAlert className="h-3.5 w-3.5 text-[#ff7a00]" />
                    Proposed Fix (creates separate Bot B)
                  </div>
                  <button
                    type="button"
                    onClick={onApproveFix}
                    disabled={isApprovingFix}
                    className="pw-btn-primary inline-flex h-7 items-center gap-1.5 px-3 text-[11px]"
                  >
                    <Check className="h-3 w-3" />
                    {isApprovingFix ? 'Creating Bot B & Retesting...' : 'Approve Fix & Create Bot B'}
                  </button>
                </div>

                <p className="text-xs text-[#8b94a5]">
                  {run.ai.suggested_fix.explanation}
                </p>

                <div className="max-h-56 overflow-auto border border-[#252a34] bg-[#0d1015] py-1 font-mono text-[11px] leading-5">
                  {run.ai.suggested_fix.diff.split(/\r?\n/).map((line, i) => {
                    const isDel = line.startsWith('-') && !line.startsWith('---');
                    const isAdd = line.startsWith('+') && !line.startsWith('+++');
                    return (
                      <div
                        key={i}
                        className={`whitespace-pre px-2.5 ${
                          isDel
                            ? 'bg-[#f6465d]/14 text-[#f6465d]'
                            : isAdd
                              ? 'bg-[#0ecb81]/14 text-[#0ecb81]'
                              : 'text-[#d1d5db]'
                        }`}
                      >
                        {line || ' '}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
