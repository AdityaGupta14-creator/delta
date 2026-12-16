import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import {
  approveFixAndRetest,
  fetchBotDetails,
  fetchConfig,
  fetchPrice,
  isMockMode,
  runBotComparison,
  runPreflightTest,
  uploadPythonBot,
} from './api/client';
import { ComparisonLab } from './components/comparison/ComparisonLab';
import { ActionsSidebar } from './components/inspector/ActionsSidebar';
import { DevToolsPanel, type DevToolsTab } from './components/inspector/DevToolsPanel';
import { EventInspectionPane } from './components/inspector/EventInspectionPane';
import { HorizontalTimeline } from './components/inspector/HorizontalTimeline';
import { TopHeader, type WorkspaceView } from './components/inspector/TopHeader';
import { UploadBotModal } from './components/inspector/UploadBotModal';
import type {
  BotSummary,
  BotVersion,
  ComparisonResult,
  ContractConfig,
  FaultOption,
  TestRun,
} from './types/api';

function validateOrderSize(raw: string, maxSize: number): { size: number | null; blockReason: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { size: null, blockReason: `Order size is required. Enter whole contracts from 1 to ${maxSize}.` };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      size: null,
      blockReason: `Order size "${trimmed}" is invalid. Whole contracts only (1 to ${maxSize}); decimals like 1.5 are blocked.`,
    };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 1 || num > maxSize) {
    return {
      size: null,
      blockReason: `Order size ${num} is out of range. Enter whole contracts from 1 to ${maxSize}.`,
    };
  }
  return { size: num, blockReason: null };
}

export default function App() {
  const [view, setView] = useState<WorkspaceView>('inspector');

  // Config
  const [bots, setBots] = useState<BotSummary[]>([]);
  const [contracts, setContracts] = useState<ContractConfig[]>([]);
  const [faults, setFaults] = useState<FaultOption[]>([]);
  const [maxSize, setMaxSize] = useState(10);
  const [backendMode, setBackendMode] = useState<'mock' | 'demo'>('demo');
  const [environmentLabel, setEnvironmentLabel] = useState('Delta Demo');
  const [configError, setConfigError] = useState<string | null>(null);

  // Selected inputs
  const [botId, setBotId] = useState('');
  const [symbol, setSymbol] = useState('');
  const [sizeInput, setSizeInput] = useState('1');
  const [fault, setFault] = useState('reply_lost');
  const [markPrice, setMarkPrice] = useState<number | null>(null);

  // Bot & run state
  const [selectedBot, setSelectedBot] = useState<BotVersion | null>(null);
  const [activeRun, setActiveRun] = useState<TestRun | null>(null);
  const [botBId, setBotBId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [devToolsTab, setDevToolsTab] = useState<DevToolsTab>('api_logs');
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [isApprovingFix, setIsApprovingFix] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  // Upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Comparison Lab
  const [comparison, setComparison] = useState<ComparisonResult | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const sizeCheck = useMemo(() => validateOrderSize(sizeInput, maxSize), [sizeInput, maxSize]);

  const loadConfig = useCallback(async () => {
    setConfigError(null);
    try {
      const cfg = await fetchConfig();
      setBots(cfg.bots);
      setContracts(cfg.contracts);
      setFaults(cfg.faults);
      setMaxSize(cfg.max_size || 10);
      setBackendMode(cfg.mode);
      setEnvironmentLabel(cfg.environment ?? (cfg.mode === 'mock' ? 'Simulated Exchange' : 'Delta Demo'));

      if (cfg.bots.length > 0) {
        setBotId((prev) => (prev && cfg.bots.some((b) => b.id === prev) ? prev : cfg.bots[0].id));
      }
      if (cfg.contracts.length > 0) {
        setSymbol((prev) =>
          prev && cfg.contracts.some((c) => c.symbol === prev) ? prev : cfg.contracts[0].symbol,
        );
      }
      if (cfg.faults.length > 0) {
        setFault((prev) => (prev && cfg.faults.some((f) => f.id === prev) ? prev : cfg.faults[0].id));
      }
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Failed to load configuration.');
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (!botId) return;
    const controller = new AbortController();
    fetchBotDetails(botId, controller.signal)
      .then((details) => {
        setSelectedBot(details);
        if (details.kind !== 'bot_b') {
          setBotBId(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setSelectedBot(null);
      });
    return () => controller.abort();
  }, [botId]);

  useEffect(() => {
    if (!symbol) return;
    const controller = new AbortController();
    const pull = () => {
      fetchPrice(symbol, controller.signal)
        .then((res) => setMarkPrice(res.mark_price))
        .catch(() => {});
    };
    pull();
    const id = window.setInterval(pull, 5000);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [symbol]);

  const executeRun = async (targetBotId = botId, targetFault = fault) => {
    if (sizeCheck.size === null || !targetBotId || !symbol) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setRunError(null);
    setHighlightedLine(null);

    try {
      const res = await runPreflightTest(
        { bot_id: targetBotId, symbol, size: sizeCheck.size, fault: targetFault },
        controller.signal,
      );
      setActiveRun(res);
      if (res.events.length > 0) {
        const badOrLast = res.events.find((e) => e.status === 'bad') ?? res.events[res.events.length - 1];
        setSelectedEventId(badOrLast.id);
      } else {
        setSelectedEventId(null);
      }
      if (res.errors.length > 0) {
        setDevToolsTab('errors');
      } else {
        setDevToolsTab('api_logs');
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setRunError(err instanceof Error ? err.message : 'Test run failed.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsRunning(false);
      }
    }
  };

  const handleApproveFix = async () => {
    if (!activeRun?.run_id || !activeRun.ai?.suggested_fix) return;
    setIsApprovingFix(true);
    setRunError(null);
    try {
      const res = await approveFixAndRetest({
        run_id: activeRun.run_id,
        policy: activeRun.ai.suggested_fix.policy,
        symbol,
        size: sizeCheck.size ?? 1,
        fault: activeRun.scenario_id ?? fault,
      });
      if (res.bot_b_id) {
        setBotBId(res.bot_b_id);
        await loadConfig();
      }
      setActiveRun(res);
      if (res.events.length > 0) {
        setSelectedEventId(res.events[res.events.length - 1].id);
      }
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Approve fix failed.');
    } finally {
      setIsApprovingFix(false);
    }
  };

  const handleUploadBot = async (name: string, code: string) => {
    setIsUploading(true);
    setUploadError(null);
    try {
      const created = await uploadPythonBot(name, code);
      await loadConfig();
      setBotId(created.id);
      setSelectedBot(created);
      if (created.recommended_scenario) {
        setFault(created.recommended_scenario);
      }
      setUploadOpen(false);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload Python bot.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleRunComparison = async () => {
    if (sizeCheck.size === null || !botId || !symbol) return;
    const baseBotA =
      selectedBot?.kind === 'bot_b' && selectedBot.parent_id ? selectedBot.parent_id : botId;
    setView('comparison');
    setIsComparing(true);
    setCompareError(null);
    try {
      const res = await runBotComparison({
        bot_a_id: baseBotA,
        bot_b_id: botBId,
        symbol,
        size: sizeCheck.size,
      });
      setComparison(res);
      setBotBId(res.bot_b.id);
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : 'Comparison failed.');
    } finally {
      setIsComparing(false);
    }
  };

  const handleExportReport = () => {
    if (!activeRun) return;
    const report = {
      exported_at: new Date().toISOString(),
      environment: environmentLabel,
      run: activeRun,
      comparison,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeRun.run_id ?? 'preflight-report'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleJumpToSourceLine = (line: number) => {
    setHighlightedLine(line);
    setDevToolsTab('source');
  };

  const blockReason = sizeCheck.blockReason ?? activeRun?.block_reason ?? null;
  const visibleRun = blockReason ? null : activeRun;
  const selectedEvent =
    visibleRun?.events.find((e) => e.id === selectedEventId) ?? null;

  return (
    <div className="flex min-h-screen flex-col bg-[#0d1015] text-[#f0f2f5] lg:h-screen lg:overflow-hidden">
      <TopHeader
        view={view}
        onViewChange={setView}
        bots={bots}
        contracts={contracts}
        faults={faults}
        maxSize={maxSize}
        selectedBotId={botId}
        selectedSymbol={symbol}
        sizeInput={sizeInput}
        selectedFault={fault}
        markPrice={markPrice}
        environmentLabel={environmentLabel}
        isMock={isMockMode() || backendMode === 'mock'}
        activeRun={visibleRun}
        isRunning={isRunning}
        onBotChange={(id) => {
          setBotId(id);
          setActiveRun(null);
          setSelectedEventId(null);
        }}
        onSymbolChange={setSymbol}
        onSizeChange={setSizeInput}
        onFaultChange={setFault}
        onRunTest={() => void executeRun()}
        onRerun={() => void executeRun()}
        onCompare={() => void handleRunComparison()}
        onExportReport={handleExportReport}
        onOpenUpload={() => {
          setUploadError(null);
          setUploadOpen(true);
        }}
      />

      {/* Alert / Blocked banners */}
      {configError && (
        <div className="border-b border-[#f6465d]/60 bg-[#f6465d]/14 px-3 py-1.5 text-xs text-[#f6465d]">
          Backend connection error: {configError}
        </div>
      )}

      {blockReason && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-[#f6465d] bg-[#f6465d]/16 px-3 py-2 text-xs text-[#f0f2f5]"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 text-[#f6465d]" />
          <strong className="text-[#f6465d]">Order blocked:</strong>
          <span>{blockReason}</span>
        </div>
      )}

      {runError && (
        <div className="border-b border-[#f6465d]/60 bg-[#f6465d]/14 px-3 py-1.5 text-xs text-[#f6465d]">
          {runError}
        </div>
      )}

      {view === 'comparison' ? (
        <ComparisonLab
          comparison={comparison}
          isComparing={isComparing}
          error={compareError}
          onRunComparison={() => void handleRunComparison()}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* B. Horizontal Execution Timeline */}
          <HorizontalTimeline
            events={visibleRun?.events ?? []}
            totalDurationMs={visibleRun?.duration_ms ?? 1000}
            selectedEventId={selectedEventId}
            onSelectEvent={(id) => {
              setSelectedEventId(id);
              const found = visibleRun?.events.find((e) => e.id === id);
              if (found?.source_line) setHighlightedLine(found.source_line);
            }}
          />

          {/* C + D: Left Actions Sidebar & Main Event Inspection Panel */}
          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
            <div className="min-h-[240px] lg:min-h-0 lg:col-span-4 xl:col-span-3">
              <ActionsSidebar
                run={visibleRun}
                selectedEventId={selectedEventId}
                onSelectEvent={(id) => {
                  setSelectedEventId(id);
                  const found = visibleRun?.events.find((e) => e.id === id);
                  if (found?.source_line) setHighlightedLine(found.source_line);
                }}
              />
            </div>

            <div className="min-h-[300px] lg:min-h-0 lg:col-span-8 xl:col-span-9">
              <EventInspectionPane
                run={visibleRun}
                selectedBot={selectedBot}
                selectedEvent={selectedEvent}
                isApprovingFix={isApprovingFix}
                onApproveFix={() => void handleApproveFix()}
                onJumpToSourceLine={handleJumpToSourceLine}
              />
            </div>
          </div>

          {/* 4. Bottom Developer Tools Panel */}
          <DevToolsPanel
            activeTab={devToolsTab}
            onTabChange={setDevToolsTab}
            run={visibleRun}
            selectedBot={selectedBot}
            selectedEventId={selectedEventId}
            highlightedLine={highlightedLine}
            onSelectEvent={(id) => setSelectedEventId(id)}
            onJumpToSourceLine={handleJumpToSourceLine}
          />
        </div>
      )}

      <UploadBotModal
        open={uploadOpen}
        isUploading={isUploading}
        error={uploadError}
        onClose={() => setUploadOpen(false)}
        onUpload={(name, code) => void handleUploadBot(name, code)}
      />

      {/* Delta-style bottom connection bar */}
      <footer className="flex items-center justify-between border-t border-[#252a34] bg-[#14171c] px-3 py-1 font-mono text-[11px] text-[#8b94a5]">
        <div className="flex items-center gap-1.5">
          <span
            className={`h-2 w-2 rounded-full ${
              configError ? 'bg-[#f6465d]' : 'bg-[#0ecb81]'
            }`}
          />
          <span className={configError ? 'text-[#f6465d]' : 'text-[#0ecb81]'}>
            {configError ? 'Disconnected' : 'Connected'}
          </span>
          <span className="text-[#565e6d]">·</span>
          <span>{environmentLabel}</span>
        </div>
        <span>
          {symbol || '—'} {markPrice !== null ? `$${markPrice.toFixed(2)}` : ''}
        </span>
      </footer>
    </div>
  );
}
