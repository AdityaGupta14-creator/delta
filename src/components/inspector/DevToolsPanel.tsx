import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { BotVersion, ExecutionEvent, TestRun } from '../../types/api';

export type DevToolsTab = 'events' | 'api_logs' | 'network' | 'console' | 'errors' | 'source';

interface DevToolsPanelProps {
  activeTab: DevToolsTab;
  onTabChange: (tab: DevToolsTab) => void;
  run: TestRun | null;
  selectedBot: BotVersion | null;
  selectedEventId: string | null;
  highlightedLine: number | null;
  onSelectEvent: (eventId: string) => void;
  onJumpToSourceLine: (line: number) => void;
}

export function DevToolsPanel({
  activeTab,
  onTabChange,
  run,
  selectedBot,
  selectedEventId,
  highlightedLine,
  onSelectEvent,
  onJumpToSourceLine,
}: DevToolsPanelProps) {
  const [expandedApiId, setExpandedApiId] = useState<string | null>(null);
  const sourceLineRefs = useRef<Record<number, HTMLTableRowElement | null>>({});

  const events = run?.events ?? [];
  const apiLogs = run?.api_logs ?? [];
  const consoleLogs = run?.console_logs ?? [];
  const errors = run?.errors ?? [];
  const sourceCode = run?.source?.code ?? selectedBot?.code ?? '';
  const riskyLines = run?.source?.risky_lines ?? selectedBot?.risky_lines ?? [];

  const selectedEvent: ExecutionEvent | null =
    events.find((e) => e.id === selectedEventId) ?? null;

  const activeLine = highlightedLine ?? selectedEvent?.source_line ?? null;

  useEffect(() => {
    if (activeTab === 'source' && activeLine && sourceLineRefs.current[activeLine]) {
      sourceLineRefs.current[activeLine]?.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }, [activeTab, activeLine]);

  const isRisky = (ln: number) =>
    riskyLines.some(([s, e]) => ln >= s && ln <= e);

  const maxNetSpan = Math.max(
    run?.duration_ms ?? 1000,
    ...apiLogs.map((a) => a.offset_ms + a.duration_ms),
    500,
  );

  const tabs: { id: DevToolsTab; label: string; count?: number; bad?: boolean }[] = [
    { id: 'events', label: 'Events', count: events.length },
    { id: 'api_logs', label: 'API Logs', count: apiLogs.length },
    { id: 'network', label: 'Network', count: apiLogs.length },
    { id: 'console', label: 'Console', count: consoleLogs.length },
    { id: 'errors', label: 'Errors', count: errors.length, bad: errors.length > 0 },
    { id: 'source', label: 'Source' },
  ];

  return (
    <section
      className="flex h-60 flex-col border-t border-[#252a34] bg-[#14171c]"
      aria-label="Bottom developer tools panel"
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-[#252a34] bg-[#181c22] px-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onTabChange(t.id)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium ${
              activeTab === t.id
                ? 'pw-tab-active'
                : 'text-[#8b94a5] hover:text-[#f0f2f5]'
            }`}
          >
            <span>{t.label}</span>
            {t.count !== undefined && (
              <span
                className={`rounded-full px-1.5 py-0 font-mono text-[10px] ${
                  t.bad
                    ? 'bg-[#f6465d]/20 text-[#f6465d]'
                    : 'bg-[#1b1f26] text-[#8b94a5]'
                }`}
              >
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-auto font-mono text-[11px]">
        {activeTab === 'events' && (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="sticky top-0 border-b border-[#252a34] bg-[#181c22] text-[#8b94a5]">
                <th className="px-2.5 py-1">Time</th>
                <th className="px-2.5 py-1">Phase</th>
                <th className="px-2.5 py-1">Event</th>
                <th className="px-2.5 py-1">Category</th>
                <th className="px-2.5 py-1">Status</th>
                <th className="px-2.5 py-1 text-right">Duration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20252e]">
              {events.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-[#565e6d]">
                    No execution events recorded.
                  </td>
                </tr>
              ) : (
                events.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => onSelectEvent(ev.id)}
                    className={`cursor-pointer ${
                      selectedEventId === ev.id
                        ? 'pw-row-selected'
                        : 'hover:bg-[#1b1f26]'
                    }`}
                  >
                    <td className="px-2.5 py-1 text-[#8b94a5]">{ev.ts}</td>
                    <td className="px-2.5 py-1 text-[#565e6d]">{ev.phase}</td>
                    <td className="px-2.5 py-1 font-sans text-[#f0f2f5]">{ev.label}</td>
                    <td className="px-2.5 py-1 text-[#8b94a5]">{ev.category}</td>
                    <td
                      className={`px-2.5 py-1 font-semibold ${
                        ev.status === 'ok'
                          ? 'text-[#0ecb81]'
                          : ev.status === 'bad'
                            ? 'text-[#f6465d]'
                            : 'text-[#f59e0b]'
                      }`}
                    >
                      {ev.status}
                    </td>
                    <td className="px-2.5 py-1 text-right text-[#8b94a5]">
                      {ev.duration_ms}ms
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'api_logs' && (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="sticky top-0 border-b border-[#252a34] bg-[#181c22] text-[#8b94a5]">
                <th className="w-7 px-2 py-1" />
                <th className="px-2.5 py-1">Endpoint</th>
                <th className="px-2.5 py-1">Method</th>
                <th className="px-2.5 py-1">Status</th>
                <th className="px-2.5 py-1">Fault</th>
                <th className="px-2.5 py-1 text-right">Duration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20252e]">
              {apiLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-[#565e6d]">
                    No API calls recorded.
                  </td>
                </tr>
              ) : (
                apiLogs.map((log) => {
                  const open = expandedApiId === log.id;
                  const statusColor =
                    log.status_code === null || log.status_code >= 500
                      ? 'text-[#f6465d]'
                      : log.status_code === 429
                        ? 'text-[#f59e0b]'
                        : 'text-[#0ecb81]';

                  return (
                    <>
                      <tr
                        key={log.id}
                        onClick={() => {
                          setExpandedApiId(open ? null : log.id);
                          if (log.event_id) onSelectEvent(log.event_id);
                        }}
                        className={`cursor-pointer ${
                          selectedEventId === log.event_id
                            ? 'pw-row-selected'
                            : 'hover:bg-[#1b1f26]'
                        }`}
                      >
                        <td className="px-2 py-1 text-[#8b94a5]">
                          {open ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                        </td>
                        <td className="px-2.5 py-1 text-[#f0f2f5]">{log.endpoint}</td>
                        <td className="px-2.5 py-1 text-[#ff7a00]">{log.method}</td>
                        <td className={`px-2.5 py-1 font-semibold ${statusColor}`}>
                          {log.dropped && log.status_code === null
                            ? 'DROPPED'
                            : log.dropped
                              ? `${log.status_code} (reply dropped)`
                              : log.status_code}
                        </td>
                        <td className="px-2.5 py-1 text-[#f59e0b]">
                          {log.injected_fault ?? '—'}
                        </td>
                        <td className="px-2.5 py-1 text-right text-[#8b94a5]">
                          {log.duration_ms}ms
                        </td>
                      </tr>
                      {open && (
                        <tr key={`${log.id}-detail`} className="bg-[#0d1015]">
                          <td colSpan={6} className="p-2.5">
                            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                              <div className="border border-[#252a34] bg-[#14171c] p-2">
                                <div className="mb-1 text-[10px] text-[#8b94a5]">
                                  Request Payload
                                </div>
                                <pre className="max-h-32 overflow-auto text-[11px] text-[#d1d5db]">
                                  {JSON.stringify(log.request_payload, null, 2)}
                                </pre>
                              </div>
                              <div className="border border-[#252a34] bg-[#14171c] p-2">
                                <div className="mb-1 text-[10px] text-[#8b94a5]">
                                  Response Payload
                                </div>
                                <pre className="max-h-32 overflow-auto text-[11px] text-[#d1d5db]">
                                  {JSON.stringify(log.response_payload, null, 2)}
                                </pre>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'network' && (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="sticky top-0 border-b border-[#252a34] bg-[#181c22] text-[#8b94a5]">
                <th className="px-2.5 py-1">Name</th>
                <th className="px-2.5 py-1">Method</th>
                <th className="px-2.5 py-1">Status</th>
                <th className="px-2.5 py-1">Duration</th>
                <th className="px-2.5 py-1">Start</th>
                <th className="w-1/3 px-2.5 py-1">Waterfall / Fault</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20252e]">
              {apiLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-[#565e6d]">
                    No network requests recorded.
                  </td>
                </tr>
              ) : (
                apiLogs.map((log) => {
                  const startPct = Math.min(94, (log.offset_ms / maxNetSpan) * 100);
                  const widthPct = Math.max(
                    3,
                    Math.min(100 - startPct, (log.duration_ms / maxNetSpan) * 100),
                  );
                  const barCls =
                    log.dropped || log.status_code === 429 || log.status_code === 503
                      ? 'bg-[#f59e0b]'
                      : log.status_code && log.status_code >= 500
                        ? 'bg-[#f6465d]'
                        : 'bg-[#0ecb81]';

                  return (
                    <tr
                      key={log.id}
                      onClick={() => log.event_id && onSelectEvent(log.event_id)}
                      className={`cursor-pointer ${
                        selectedEventId === log.event_id
                          ? 'pw-row-selected'
                          : 'hover:bg-[#1b1f26]'
                      }`}
                    >
                      <td className="px-2.5 py-1 text-[#f0f2f5]">{log.endpoint}</td>
                      <td className="px-2.5 py-1 text-[#ff7a00]">{log.method}</td>
                      <td className="px-2.5 py-1 text-[#f0f2f5]">
                        {log.status_code ?? 'DROPPED'}
                      </td>
                      <td className="px-2.5 py-1 text-[#8b94a5]">
                        {log.duration_ms}ms
                        {log.delayed_ms > 0 ? ` (+${log.delayed_ms}ms delay)` : ''}
                      </td>
                      <td className="px-2.5 py-1 text-[#565e6d]">{log.offset_ms}ms</td>
                      <td className="px-2.5 py-1">
                        <div className="relative h-2.5 w-full rounded-[2px] bg-[#0d1015]">
                          <div
                            style={{ left: `${startPct}%`, width: `${widthPct}%` }}
                            className={`absolute inset-y-0 rounded-[1px] ${barCls}`}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'console' && (
          <div className="divide-y divide-[#20252e]">
            {consoleLogs.length === 0 ? (
              <div className="px-3 py-4 text-[#565e6d]">No console output recorded.</div>
            ) : (
              consoleLogs.map((c) => (
                <div
                  key={c.id}
                  onClick={() => c.event_id && onSelectEvent(c.event_id)}
                  className={`flex cursor-pointer items-center gap-3 px-3 py-1 ${
                    c.level === 'error'
                      ? 'bg-[#f6465d]/10 text-[#f6465d]'
                      : c.level === 'warn'
                        ? 'bg-[#f59e0b]/10 text-[#f59e0b]'
                        : 'text-[#f0f2f5] hover:bg-[#1b1f26]'
                  }`}
                >
                  <span className="w-14 shrink-0 text-[#565e6d]">
                    {(c.offset_ms / 1000).toFixed(2)}s
                  </span>
                  <span className="w-10 shrink-0 uppercase text-[10px] font-semibold">
                    {c.level}
                  </span>
                  <span className="break-all">{c.message}</span>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'errors' && (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="sticky top-0 border-b border-[#252a34] bg-[#181c22] text-[#8b94a5]">
                <th className="px-2.5 py-1">Severity</th>
                <th className="px-2.5 py-1">Rule</th>
                <th className="px-2.5 py-1">Issue</th>
                <th className="px-2.5 py-1 text-right">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#20252e]">
              {errors.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-[#565e6d]">
                    No runtime errors detected in this run.
                  </td>
                </tr>
              ) : (
                errors.map((err) => (
                  <tr
                    key={err.id}
                    onClick={() => {
                      if (err.event_id) onSelectEvent(err.event_id);
                      onJumpToSourceLine(err.line);
                    }}
                    className="cursor-pointer bg-[#f6465d]/8 hover:bg-[#f6465d]/14"
                  >
                    <td className="px-2.5 py-1 font-semibold text-[#f6465d]">
                      {err.severity}
                    </td>
                    <td className="px-2.5 py-1 text-[#f59e0b]">{err.rule_id}</td>
                    <td className="px-2.5 py-1 font-sans text-[#f0f2f5]">
                      <div className="font-medium">{err.title}</div>
                      <div className="text-[11px] text-[#8b94a5]">{err.message}</div>
                    </td>
                    <td className="px-2.5 py-1 text-right text-[#ff7a00] underline">
                      {err.function}:{err.line}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === 'source' && (
          <div className="bg-[#0d1015] py-1">
            {!sourceCode ? (
              <div className="px-3 py-4 text-[#565e6d]">
                Select or upload a bot to view its Python source.
              </div>
            ) : (
              <table className="w-full border-collapse leading-5">
                <tbody>
                  {sourceCode.split(/\r?\n/).map((line, i) => {
                    const ln = i + 1;
                    const risky = isRisky(ln);
                    const focused = activeLine === ln;
                    return (
                      <tr
                        key={ln}
                        ref={(el) => {
                          sourceLineRefs.current[ln] = el;
                        }}
                        className={
                          focused
                            ? 'bg-[#ff7a00]/20 text-[#f0f2f5]'
                            : risky
                              ? 'bg-[#f6465d]/14 text-[#f0f2f5]'
                              : 'text-[#d1d5db]'
                        }
                      >
                        <td
                          className={`w-11 select-none border-r px-2.5 text-right ${
                            focused
                              ? 'border-[#ff7a00] text-[#ff7a00]'
                              : risky
                                ? 'border-[#f6465d] text-[#f6465d]'
                                : 'border-[#20252e] text-[#565e6d]'
                          }`}
                        >
                          {ln}
                        </td>
                        <td className="whitespace-pre px-3">
                          {line.length > 0 ? line : ' '}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
