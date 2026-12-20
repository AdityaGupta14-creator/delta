import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import type { Layout, PanelImperativeHandle } from 'react-resizable-panels';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  XCircle,
} from 'lucide-react';
import type { BackendEvent, BackendRunResult } from '../lib/types';
import { getBotMeta, getScenarioTitle } from '../lib/botCatalog';
import {
  buildNetworkRows,
  computeEventStates,
  computeTimelineMarkers,
} from '../lib/traceHelpers';
import { CodeViewer } from './CodeViewer';
import { MotionButton } from './MotionButton';
import { ResizableHandle } from './ResizableHandle';

interface PageTestRunProps {
  isNarrow: boolean;
  run: BackendRunResult | null;
  running: boolean;
  isRetestReplay: boolean;
  autoPlayTrigger: number;
  selectedBotCode: string;
  selectedBotRiskyLines: [number, number][];
  selectedSize: number;
  onRunAgain: () => void;
  onSeeResult: () => void;
  onReplayComplete?: () => void;
  savedVerticalLayout: Layout | undefined;
  onVerticalLayoutChange: (layout: Layout) => void;
  savedHorizontalLayout: Layout | undefined;
  onHorizontalLayoutChange: (layout: Layout) => void;
}

type LeftTab = 'actions' | 'metadata';
type RightTab = 'action' | 'before' | 'after';
type DockTab = 'events' | 'api_logs' | 'network' | 'errors' | 'orders' | 'source';

function EventStatusIcon({ status }: { status: BackendEvent['status'] }) {
  if (status === 'ok') {
    return <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--pass)' }} aria-hidden="true" />;
  }
  if (status === 'bad') {
    return <XCircle className="h-4 w-4 shrink-0" style={{ color: 'var(--fail)' }} aria-hidden="true" />;
  }
  if (status === 'warn') {
    return <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: 'var(--warn)' }} aria-hidden="true" />;
  }
  return <Info className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />;
}

function markerColor(status: BackendEvent['status']): string {
  if (status === 'ok') return 'var(--pass)';
  if (status === 'bad') return 'var(--fail)';
  if (status === 'warn') return 'var(--warn)';
  return 'var(--accent)';
}

export const PageTestRun: React.FC<PageTestRunProps> = ({
  isNarrow,
  run,
  running,
  isRetestReplay,
  autoPlayTrigger,
  selectedBotCode,
  selectedBotRiskyLines,
  selectedSize,
  onRunAgain,
  onSeeResult,
  onReplayComplete,
  savedVerticalLayout,
  onVerticalLayoutChange,
  savedHorizontalLayout,
  onHorizontalLayoutChange,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const leftPaneRef = useRef<PanelImperativeHandle | null>(null);
  const dockPaneRef = useRef<PanelImperativeHandle | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);

  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const [leftTab, setLeftTab] = useState<LeftTab>('actions');
  const [rightTab, setRightTab] = useState<RightTab>('action');
  const [dockTab, setDockTab] = useState<DockTab>('network');
  const [mobileSection, setMobileSection] = useState<'actions' | 'inspector' | 'dock'>('actions');

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Filmstrip drag range selection (percentages 0..100)
  const [dragStartPct, setDragStartPct] = useState<number | null>(null);
  const [rangePct, setRangePct] = useState<[number, number] | null>(null);

  const events = useMemo(() => run?.events ?? [], [run?.events]);
  const markers = useMemo(() => computeTimelineMarkers(events), [events]);
  const networkRows = useMemo(() => (run ? buildNetworkRows(run) : []), [run]);

  // Reset and start playback when a new run arrives
  useEffect(() => {
    setRangePct(null);
    if (!run || run.events.length === 0) {
      setSelectedIndex(0);
      setPlaying(false);
      return;
    }
    setSelectedIndex(0);
    if (autoPlayTrigger > 0 && !prefersReducedMotion) {
      setPlaying(true);
    } else {
      setSelectedIndex(run.events.length - 1);
      setPlaying(false);
    }
  }, [run, autoPlayTrigger, prefersReducedMotion]);

  // Playback timer
  useEffect(() => {
    if (!playing || events.length === 0) return;
    const intervalMs = isRetestReplay ? 360 : 420;
    const timer = window.setInterval(() => {
      setSelectedIndex((prev) => {
        if (prev >= events.length - 1) {
          setPlaying(false);
          if (isRetestReplay && onReplayComplete) {
            window.setTimeout(() => onReplayComplete(), 450);
          }
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [events.length, isRetestReplay, onReplayComplete, playing]);

  const filteredMarkers = useMemo(() => {
    if (!rangePct) return markers;
    const [lo, hi] = rangePct;
    return markers.filter((m) => m.percent >= lo && m.percent <= hi);
  }, [markers, rangePct]);

  const safeIndex = Math.min(selectedIndex, Math.max(0, events.length - 1));
  const selectedEvent = events[safeIndex] ?? null;

  const states = useMemo(() => {
    if (!run) {
      return {
        before: { orders_on_exchange: 0, bot_status: 'Idle' },
        after: { orders_on_exchange: 0, bot_status: 'Idle' },
        beforeDerived: true,
        afterDerived: true,
      };
    }
    return computeEventStates(run, safeIndex);
  }, [run, safeIndex]);

  const matchingApiLog = useMemo(() => {
    if (!run || !selectedEvent) return null;
    return run.api_logs.find((l) => l.event_id === selectedEvent.id) ?? null;
  }, [run, selectedEvent]);

  const handleStripPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stripRef.current || (e.target as HTMLElement).closest('button')) return;
    const rect = stripRef.current.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    setDragStartPct(pct);
    setRangePct([pct, pct]);
  };

  const handleStripPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartPct === null || !stripRef.current) return;
    const rect = stripRef.current.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    setRangePct([Math.min(dragStartPct, pct), Math.max(dragStartPct, pct)]);
  };

  const handleStripPointerUp = () => {
    if (dragStartPct === null) return;
    setDragStartPct(null);
    if (rangePct && rangePct[1] - rangePct[0] < 2.5) {
      setRangePct(null);
    }
  };

  const toggleLeftPane = () => {
    if (!leftPaneRef.current) return;
    if (leftPaneRef.current.isCollapsed()) leftPaneRef.current.expand();
    else leftPaneRef.current.collapse();
  };

  const toggleDock = () => {
    if (!dockPaneRef.current) return;
    if (dockPaneRef.current.isCollapsed()) dockPaneRef.current.expand();
    else dockPaneRef.current.collapse();
  };

  const verdictLabel = running
    ? 'Running'
    : run?.verdict === 'PASS'
      ? 'PASS'
      : run?.verdict === 'FAIL'
        ? 'FAIL'
        : "Can't check";

  const verdictStyles = running
    ? { bg: 'var(--accent-soft)', border: 'var(--accent-border)', text: 'var(--accent)' }
    : run?.verdict === 'PASS'
      ? { bg: 'var(--pass-soft)', border: 'var(--pass-border)', text: 'var(--pass-text)' }
      : run?.verdict === 'FAIL'
        ? { bg: 'var(--fail-soft)', border: 'var(--fail-border)', text: 'var(--fail-text)' }
        : { bg: 'var(--warn-soft)', border: 'var(--warn-border)', text: 'var(--warn-text)' };

  const sourceCode = run?.source?.code || selectedBotCode;
  const sourceRiskyLines = run?.source?.risky_lines ?? selectedBotRiskyLines;
  const botDisplayName = run?.bot_name ?? getBotMeta(run?.bot_id ?? '').name;
  const scenarioDisplayTitle = getScenarioTitle(run?.scenario_id ?? run?.fault);

  // Sub-views
  const leftPaneContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-2.5 py-1.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="flex gap-1" role="tablist" aria-label="Trace sidebar tabs">
          {(['actions', 'metadata'] as LeftTab[]).map((tab) => {
            const active = leftTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setLeftTab(tab)}
                className="rounded-md px-2.5 py-1 text-[13px] font-medium"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--text)' : 'var(--text-secondary)',
                }}
              >
                {tab === 'actions' ? 'Actions' : 'Metadata'}
              </button>
            );
          })}
        </div>
        {!isNarrow && (
          <button
            type="button"
            onClick={toggleLeftPane}
            className="rounded p-1 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title="Collapse actions panel"
            aria-label="Collapse actions panel"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {leftTab === 'actions' ? (
          filteredMarkers.length === 0 ? (
            <div className="p-4 text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
              {running ? 'Waiting for test steps...' : 'No steps match this range.'}
            </div>
          ) : (
            <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {filteredMarkers.map(({ event, index, timeLabel }) => {
                const selected = index === safeIndex;
                const isFailing = event.status === 'bad';
                return (
                  <li key={event.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setPlaying(false);
                        setSelectedIndex(index);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors"
                      style={{
                        backgroundColor: selected
                          ? 'var(--accent-soft)'
                          : isFailing
                            ? 'var(--fail-soft)'
                            : 'transparent',
                        borderLeft: selected
                          ? '3px solid var(--accent)'
                          : isFailing
                            ? '3px solid var(--fail)'
                            : '3px solid transparent',
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <EventStatusIcon status={event.status} />
                        <span
                          className="truncate text-[13.5px] font-medium"
                          style={{ color: isFailing ? 'var(--fail-text)' : 'var(--text)' }}
                        >
                          {event.label}
                        </span>
                      </div>
                      <div className="font-mono-num flex shrink-0 items-center gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        <span>{timeLabel}</span>
                        <span>{event.duration_ms}ms</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : (
          <dl className="space-y-2.5 p-3.5 text-[13.5px]">
            {[
              { label: 'Run ID', value: run?.run_id ?? '—', mono: true },
              { label: 'Bot', value: botDisplayName },
              { label: 'Contract', value: run?.instrument ?? '—', mono: true },
              { label: 'Order size', value: `${selectedSize} contract(s)`, mono: true },
              { label: 'Scenario', value: scenarioDisplayTitle },
              { label: 'Environment', value: run?.environment ?? 'Test sandbox' },
              { label: 'Start time', value: events[0]?.wall_ts ?? '—', mono: true },
            ].map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-2 border-b pb-2"
                style={{ borderColor: 'var(--border)' }}
              >
                <dt style={{ color: 'var(--text-muted)' }}>{row.label}</dt>
                <dd
                  className={row.mono ? 'font-mono-num font-medium' : 'font-medium'}
                  style={{ color: 'var(--text)' }}
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );

  const renderExchangeStateCard = (
    title: string,
    state: { orders_on_exchange: number; bot_status: string },
    derived: boolean,
  ) => (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[14px] font-semibold" style={{ color: 'var(--text)' }}>
          {title}
        </div>
        {derived && (
          <span
            title="derived from events"
            className="rounded-full border px-2 py-0.5 text-[12px]"
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text-muted)',
            }}
          >
            derived from events
          </span>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div
          className="rounded-xl border p-4"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: state.orders_on_exchange > 1 ? 'var(--fail-border)' : 'var(--border)',
          }}
        >
          <div className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
            Orders on exchange for this run
          </div>
          <div className="mt-1 h-9 overflow-hidden">
            <AnimatePresence mode="wait">
              <motion.div
                key={state.orders_on_exchange}
                initial={prefersReducedMotion ? false : { y: 8, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={prefersReducedMotion ? undefined : { y: -8, opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="font-mono-num text-[26px] font-bold leading-9"
                style={{
                  color: state.orders_on_exchange > 1 ? 'var(--fail-text)' : 'var(--text)',
                }}
              >
                {state.orders_on_exchange}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        <div
          className="rounded-xl border p-4"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border)',
          }}
        >
          <div className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
            Bot status
          </div>
          <div className="mt-2 text-[16px] font-semibold" style={{ color: 'var(--text)' }}>
            {state.bot_status}
          </div>
        </div>
      </div>
    </div>
  );

  const rightPaneContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-3 py-1.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-1" role="tablist" aria-label="Event inspector tabs">
          {!isNarrow && leftCollapsed && (
            <button
              type="button"
              onClick={toggleLeftPane}
              className="mr-1.5 rounded-md border px-2 py-1 text-[12.5px] font-medium"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <PanelLeftOpen className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
              Actions
            </button>
          )}
          {(
            [
              { id: 'action', label: 'Action' },
              { id: 'before', label: 'Before' },
              { id: 'after', label: 'After' },
            ] as { id: RightTab; label: string }[]
          ).map((tab) => {
            const active = rightTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setRightTab(tab.id)}
                className="rounded-md px-3 py-1 text-[13px] font-medium"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--text)' : 'var(--text-secondary)',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!selectedEvent ? (
          <div className="p-5 text-[14px]" style={{ color: 'var(--text-muted)' }}>
            {running ? 'Running test against Delta...' : 'Select an action from the list to inspect its details.'}
          </div>
        ) : rightTab === 'action' ? (
          <div className="space-y-4 p-4">
            <div
              className="rounded-xl border p-4"
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <EventStatusIcon status={selectedEvent.status} />
                  <h3 className="text-[15.5px] font-semibold" style={{ color: 'var(--text)' }}>
                    {selectedEvent.label}
                  </h3>
                </div>
                <span className="font-mono-num text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  {selectedEvent.ts} · {selectedEvent.duration_ms}ms
                </span>
              </div>

              {selectedEvent.snapshot && Object.keys(selectedEvent.snapshot).length > 0 && (
                <div className="mt-3 space-y-1.5 text-[13.5px]">
                  {Object.entries(selectedEvent.snapshot)
                    .filter(([k]) => k !== 'source_code' && k !== 'kind')
                    .map(([k, v]) => (
                      <div key={k} className="flex flex-wrap gap-2">
                        <span className="font-medium" style={{ color: 'var(--text-muted)' }}>
                          {k.replace(/_/g, ' ')}:
                        </span>
                        <span className="font-code break-all" style={{ color: 'var(--text)' }}>
                          {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* Request and response */}
            <div
              className="rounded-xl border p-4"
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border)',
              }}
            >
              <div className="text-[14px] font-semibold" style={{ color: 'var(--text)' }}>
                Request and response
              </div>
              {matchingApiLog ? (
                <div className="mt-2.5 space-y-2.5">
                  <div className="font-mono-num flex flex-wrap items-center gap-3 text-[13px]">
                    <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                      {matchingApiLog.method}
                    </span>
                    <span style={{ color: 'var(--text)' }}>{matchingApiLog.endpoint}</span>
                    <span style={{ color: 'var(--text-muted)' }}>
                      Status: {matchingApiLog.dropped ? 'Reply dropped' : (matchingApiLog.status_code ?? 'Error')}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>{matchingApiLog.duration_ms}ms</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    <div>
                      <div className="mb-1 text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        Request payload
                      </div>
                      <pre
                        className="font-code m-0 overflow-x-auto rounded-lg border p-2.5 text-[12.5px]"
                        style={{
                          backgroundColor: 'var(--surface-code)',
                          borderColor: 'var(--border)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {JSON.stringify(matchingApiLog.request_payload ?? {}, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <div className="mb-1 text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        Response payload
                      </div>
                      <pre
                        className="font-code m-0 overflow-x-auto rounded-lg border p-2.5 text-[12.5px]"
                        style={{
                          backgroundColor: 'var(--surface-code)',
                          borderColor: 'var(--border)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {JSON.stringify(matchingApiLog.response_payload ?? {}, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              ) : (
                <pre
                  className="font-code mt-2 overflow-x-auto rounded-lg border p-2.5 text-[12.5px]"
                  style={{
                    backgroundColor: 'var(--surface-code)',
                    borderColor: 'var(--border)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {JSON.stringify(selectedEvent.details ?? {}, null, 2)}
                </pre>
              )}
            </div>
          </div>
        ) : rightTab === 'before' ? (
          renderExchangeStateCard('Exchange state right before this step', states.before, states.beforeDerived)
        ) : (
          renderExchangeStateCard('Exchange state right after this step', states.after, states.afterDerived)
        )}
      </div>
    </div>
  );

  const dockContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-3 py-1.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Developer tools tabs">
          {(
            [
              { id: 'events', label: 'Events', count: events.length },
              { id: 'api_logs', label: 'API logs', count: run?.api_logs.length ?? 0 },
              { id: 'network', label: 'Network', count: networkRows.length },
              { id: 'errors', label: 'Errors', count: run?.errors.length ?? 0 },
              { id: 'orders', label: 'Orders', count: run?.orders.length ?? 0 },
              { id: 'source', label: 'Source', count: sourceCode ? sourceCode.split(/\r?\n/).length : 0 },
            ] as { id: DockTab; label: string; count: number }[]
          ).map((tab) => {
            const active = dockTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setDockTab(tab.id);
                  if (dockCollapsed) toggleDock();
                }}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] font-medium"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--text)' : 'var(--text-secondary)',
                }}
              >
                <span>{tab.label}</span>
                <span
                  className="font-mono-num rounded-full px-1.5 text-[12px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: tab.id === 'errors' && tab.count > 0 ? 'var(--fail-text)' : 'var(--text-muted)',
                  }}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {!isNarrow && (
          <button
            type="button"
            onClick={toggleDock}
            className="rounded p-1 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title={dockCollapsed ? 'Expand bottom dock' : 'Collapse bottom dock'}
            aria-label={dockCollapsed ? 'Expand bottom dock' : 'Collapse bottom dock'}
          >
            {dockCollapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {dockTab === 'events' && (
          <div className="divide-y p-2 text-[13px]" style={{ borderColor: 'var(--border)' }}>
            {events.map((ev, idx) => (
              <div key={ev.id} className="flex items-center justify-between gap-3 px-2 py-1.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-mono-num w-14 shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {ev.ts}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedIndex(idx)}
                    className="truncate text-left font-medium hover:underline"
                    style={{ color: 'var(--text)' }}
                  >
                    {ev.label}
                  </button>
                </div>
                <span className="font-mono-num shrink-0 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  {ev.phase} · {ev.duration_ms}ms
                </span>
              </div>
            ))}
          </div>
        )}

        {dockTab === 'api_logs' && (
          <div className="space-y-2 p-3">
            {(run?.api_logs.length ?? 0) === 0 ? (
              <p className="text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
                No API logs recorded.
              </p>
            ) : (
              run?.api_logs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-lg border p-2.5 text-[12.5px]"
                  style={{ backgroundColor: 'var(--surface-code)', borderColor: 'var(--border)' }}
                >
                  <div className="font-mono-num flex flex-wrap gap-3 font-medium">
                    <span style={{ color: 'var(--accent)' }}>{log.method}</span>
                    <span style={{ color: 'var(--text)' }}>{log.endpoint}</span>
                    <span style={{ color: 'var(--text-muted)' }}>
                      {log.dropped ? 'Reply dropped' : `Status ${log.status_code ?? 'err'}`}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>{log.duration_ms}ms</span>
                  </div>
                  <pre className="font-code mt-1 overflow-x-auto text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    {JSON.stringify({ request: log.request_payload, response: log.response_payload }, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        )}

        {dockTab === 'network' && (
          networkRows.length === 0 ? (
            <div className="p-4 text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
              No network requests captured yet.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr
                  className="border-b"
                  style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Method</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Duration</th>
                  <th className="px-3 py-2 font-medium">Start</th>
                  <th className="px-3 py-2 font-medium">Note</th>
                </tr>
              </thead>
              <tbody>
                {networkRows.map((row) => (
                  <tr
                    key={row.id}
                    className="border-t"
                    style={{ borderColor: 'var(--border)' }}
                    title={row.derived ? 'derived from events' : undefined}
                  >
                    <td className="font-code px-3 py-2 font-medium" style={{ color: 'var(--text)' }}>
                      {row.name}
                    </td>
                    <td className="font-mono-num px-3 py-2" style={{ color: 'var(--accent)' }}>
                      {row.method}
                    </td>
                    <td
                      className="font-mono-num px-3 py-2"
                      style={{ color: row.dropped ? 'var(--warn-text)' : 'var(--text-secondary)' }}
                    >
                      {String(row.status ?? '—')}
                    </td>
                    <td className="font-mono-num px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                      {row.duration_ms}ms
                    </td>
                    <td className="font-mono-num px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                      {row.start_ms}ms
                    </td>
                    <td className="px-3 py-2" style={{ color: 'var(--text-secondary)' }}>
                      {row.note ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}

        {dockTab === 'errors' && (
          <div className="space-y-2 p-3">
            {(run?.errors.length ?? 0) === 0 ? (
              <p className="text-[13.5px]" style={{ color: 'var(--pass-text)' }}>
                No errors or warnings recorded during execution.
              </p>
            ) : (
              run?.errors.map((err) => (
                <div
                  key={err.id}
                  className="rounded-lg border p-3 text-[13px]"
                  style={{ backgroundColor: 'var(--fail-soft)', borderColor: 'var(--fail-border)' }}
                >
                  <div className="font-semibold" style={{ color: 'var(--fail-text)' }}>
                    {err.title} (Line {err.line})
                  </div>
                  <div className="mt-0.5" style={{ color: 'var(--text)' }}>
                    {err.message}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {dockTab === 'orders' && (
          (run?.orders.length ?? 0) === 0 ? (
            <div className="p-4 text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
              No orders were recorded on Delta for this run.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr
                  className="border-b"
                  style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  <th className="px-3 py-2 font-medium">Order ID</th>
                  <th className="px-3 py-2 font-medium">Client order ID</th>
                  <th className="px-3 py-2 font-medium">Side</th>
                  <th className="px-3 py-2 font-medium">Size</th>
                  <th className="px-3 py-2 font-medium">Price</th>
                  <th className="px-3 py-2 font-medium">State</th>
                  <th className="px-3 py-2 font-medium">Time</th>
                </tr>
              </thead>
              <tbody>
                {run?.orders.map((order, idx) => {
                  const isDup = Boolean(order.duplicate) || idx > 0;
                  return (
                    <tr
                      key={`${order.id}-${idx}`}
                      className="border-t"
                      style={{
                        backgroundColor: isDup ? 'var(--fail-soft)' : 'transparent',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <td className="font-mono-num px-3 py-2 font-medium" style={{ color: 'var(--text)' }}>
                        <span>{order.id}</span>
                        {isDup && (
                          <span
                            className="ml-2 rounded-full border px-2 py-0.5 text-[12px] font-semibold"
                            style={{
                              backgroundColor: 'var(--fail-soft)',
                              borderColor: 'var(--fail-border)',
                              color: 'var(--fail-text)',
                            }}
                          >
                            Duplicate
                          </span>
                        )}
                      </td>
                      <td className="font-mono-num px-3 py-2" style={{ color: 'var(--text-secondary)' }}>
                        {order.client_order_id ?? '—'}
                      </td>
                      <td className="px-3 py-2" style={{ color: 'var(--text)' }}>
                        {order.side === 'sell' ? 'Sell' : 'Buy'}
                      </td>
                      <td className="font-mono-num px-3 py-2" style={{ color: 'var(--text)' }}>
                        {order.size}
                      </td>
                      <td className="font-mono-num px-3 py-2" style={{ color: 'var(--text)' }}>
                        {order.price ? `$${Number(order.price).toLocaleString()}` : 'Market'}
                      </td>
                      <td className="px-3 py-2" style={{ color: 'var(--text-secondary)' }}>
                        {order.state}
                      </td>
                      <td className="font-mono-num px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                        {order.time}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        )}

        {dockTab === 'source' && (
          <CodeViewer
            code={sourceCode}
            riskyLines={sourceRiskyLines}
            activeLine={selectedEvent?.source_line ?? null}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Trace header bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-[15px] font-semibold" style={{ color: 'var(--text)' }}>
            {botDisplayName} · {scenarioDisplayTitle}
          </div>
          {run?.run_id && (
            <span className="font-mono-num text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              {run.run_id}
            </span>
          )}
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold"
            style={{
              backgroundColor: verdictStyles.bg,
              borderColor: verdictStyles.border,
              color: verdictStyles.text,
            }}
          >
            {running && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            <span>{verdictLabel}</span>
          </span>
          {typeof run?.duration_ms === 'number' && !running && (
            <span className="font-mono-num text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              {run.duration_ms}ms
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <MotionButton variant="secondary" loading={running} onClick={onRunAgain}>
            <span className="inline-flex items-center gap-1.5">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Run again</span>
            </span>
          </MotionButton>
          <MotionButton
            variant="primary"
            hasArrow
            disabled={running || !run}
            onClick={onSeeResult}
          >
            See result and fix
          </MotionButton>
        </div>
      </div>

      {/* Filmstrip timeline strip */}
      <div
        className="flex shrink-0 flex-wrap items-center gap-3 border-b px-4 py-2"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        {/* Playback controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={events.length === 0}
            onClick={() => {
              setPlaying(false);
              setSelectedIndex((i) => Math.max(0, i - 1));
            }}
            className="rounded border p-1.5 disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
            title="Previous step"
            aria-label="Previous step"
          >
            <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={events.length === 0}
            onClick={() => {
              if (!playing && safeIndex >= events.length - 1) {
                setSelectedIndex(0);
              }
              setPlaying((p) => !p);
            }}
            className="rounded border p-1.5 disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--accent)',
            }}
            title={playing ? 'Pause playback' : 'Play steps'}
            aria-label={playing ? 'Pause playback' : 'Play steps'}
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            disabled={events.length === 0}
            onClick={() => {
              setPlaying(false);
              setSelectedIndex((i) => Math.min(events.length - 1, i + 1));
            }}
            className="rounded border p-1.5 disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
            title="Next step"
            aria-label="Next step"
          >
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Interactive draggable filmstrip axis */}
        <div
          ref={stripRef}
          onPointerDown={handleStripPointerDown}
          onPointerMove={handleStripPointerMove}
          onPointerUp={handleStripPointerUp}
          onPointerLeave={handleStripPointerUp}
          className="relative h-10 min-w-[220px] flex-1 select-none rounded-lg border px-2"
          style={{
            backgroundColor: 'var(--surface-code)',
            borderColor: 'var(--border)',
          }}
          title="Click a step marker or drag horizontally to filter a time range"
        >
          {/* Baseline rail */}
          <div
            className="absolute left-3 right-3 top-1/2 h-0.5 -translate-y-1/2"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />

          {/* Drag-selected range */}
          {rangePct && (
            <div
              className="pointer-events-none absolute bottom-1 top-1 rounded border"
              style={{
                left: `${rangePct[0]}%`,
                width: `${Math.max(1, rangePct[1] - rangePct[0])}%`,
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent)',
              }}
            />
          )}

          {/* Step markers */}
          {markers.map((m) => {
            const active = m.index === safeIndex;
            const color = markerColor(m.event.status);
            return (
              <div
                key={m.event.id}
                className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                style={{ left: `${m.percent}%` }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setSelectedIndex(m.index);
                  }}
                  onMouseEnter={() => setHoveredIdx(m.index)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  className="flex h-6 w-4 items-center justify-center"
                  aria-label={`${m.event.label} at ${m.timeLabel}`}
                >
                  <span
                    className="block rounded-full transition-transform"
                    style={{
                      width: active ? 13 : 9,
                      height: active ? 13 : 9,
                      backgroundColor: color,
                      boxShadow: active ? '0 0 0 3px var(--accent-soft)' : undefined,
                    }}
                  />
                </button>

                {hoveredIdx === m.index && (
                  <div
                    className="pointer-events-none absolute left-1/2 top-full z-40 mt-1 w-max max-w-[220px] -translate-x-1/2 rounded-lg border px-2.5 py-1.5 text-[12px] shadow-lg"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text)',
                    }}
                  >
                    <div className="font-medium">{m.event.label}</div>
                    <div className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                      {m.timeLabel} · {m.event.duration_ms}ms
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {rangePct && (
          <button
            type="button"
            onClick={() => setRangePct(null)}
            className="rounded-md border px-2.5 py-1 text-[12px] font-medium"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            Clear range
          </button>
        )}
      </div>

      {/* Main split workspace */}
      {isNarrow ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            className="flex shrink-0 gap-1 border-b px-3 py-1.5"
            style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
          >
            {(
              [
                { id: 'actions', label: 'Actions' },
                { id: 'inspector', label: 'Inspector' },
                { id: 'dock', label: 'Logs & orders' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setMobileSection(t.id)}
                className="rounded-md border px-3 py-1 text-[13px] font-medium"
                style={{
                  backgroundColor: mobileSection === t.id ? 'var(--accent-soft)' : 'transparent',
                  borderColor: mobileSection === t.id ? 'var(--accent)' : 'var(--border)',
                  color: 'var(--text)',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {mobileSection === 'actions'
              ? leftPaneContent
              : mobileSection === 'inspector'
                ? rightPaneContent
                : dockContent}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <Group
            orientation="vertical"
            defaultLayout={savedVerticalLayout ?? { 'trace-main': 64, 'trace-dock': 36 }}
            onLayoutChanged={onVerticalLayoutChange}
            className="h-full"
          >
            <Panel id="trace-main" defaultSize="64%" minSize="30%">
              <Group
                orientation="horizontal"
                defaultLayout={savedHorizontalLayout ?? { 'trace-left': 34, 'trace-right': 66 }}
                onLayoutChanged={onHorizontalLayoutChange}
                className="h-full"
              >
                <Panel
                  id="trace-left"
                  panelRef={leftPaneRef}
                  defaultSize="34%"
                  minSize="20%"
                  collapsible
                  collapsedSize="0%"
                  onResize={(size) => setLeftCollapsed(size.asPercentage === 0)}
                >
                  {leftPaneContent}
                </Panel>
                <ResizableHandle direction="horizontal" label="Resize actions and inspector panels" />
                <Panel id="trace-right" defaultSize="66%" minSize="35%">
                  {rightPaneContent}
                </Panel>
              </Group>
            </Panel>

            <ResizableHandle direction="vertical" label="Resize trace workspace and bottom dock" />

            <Panel
              id="trace-dock"
              panelRef={dockPaneRef}
              defaultSize="36%"
              minSize="15%"
              collapsible
              collapsedSize="36px"
              onResize={(size) => setDockCollapsed(size.inPixels <= 44)}
            >
              {dockContent}
            </Panel>
          </Group>
        </div>
      )}
    </div>
  );
};
