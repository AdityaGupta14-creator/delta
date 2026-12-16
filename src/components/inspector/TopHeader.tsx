import {
  Download,
  GitCompare,
  Play,
  RotateCcw,
  Terminal,
  Upload,
} from 'lucide-react';
import type {
  BotSummary,
  ContractConfig,
  FaultOption,
  TestRun,
} from '../../types/api';

export type WorkspaceView = 'inspector' | 'comparison';

interface TopHeaderProps {
  view: WorkspaceView;
  onViewChange: (v: WorkspaceView) => void;
  bots: BotSummary[];
  contracts: ContractConfig[];
  faults: FaultOption[];
  maxSize: number;
  selectedBotId: string;
  selectedSymbol: string;
  sizeInput: string;
  selectedFault: string;
  markPrice: number | null;
  environmentLabel: string;
  isMock: boolean;
  activeRun: TestRun | null;
  isRunning: boolean;
  onBotChange: (id: string) => void;
  onSymbolChange: (symbol: string) => void;
  onSizeChange: (val: string) => void;
  onFaultChange: (fault: string) => void;
  onRunTest: () => void;
  onRerun: () => void;
  onCompare: () => void;
  onExportReport: () => void;
  onOpenUpload: () => void;
}

function statusPill(run: TestRun | null) {
  if (!run || !run.verdict) {
    return {
      text: 'READY',
      cls: 'border-[#2e3440] bg-[#1b1f26] text-[#8b94a5]',
    };
  }
  if (run.verdict === 'PASS') {
    return {
      text: 'PASSED',
      cls: 'border-[#0ecb81]/45 bg-[#0ecb81]/14 text-[#0ecb81]',
    };
  }
  if (run.verdict === 'FAIL') {
    return {
      text: 'FAILED',
      cls: 'border-[#f6465d]/45 bg-[#f6465d]/14 text-[#f6465d]',
    };
  }
  return {
    text: "CAN'T CHECK",
    cls: 'border-[#f59e0b]/45 bg-[#f59e0b]/14 text-[#f59e0b]',
  };
}

export function TopHeader({
  view,
  onViewChange,
  bots,
  contracts,
  faults,
  maxSize,
  selectedBotId,
  selectedSymbol,
  sizeInput,
  selectedFault,
  markPrice,
  environmentLabel,
  isMock,
  activeRun,
  isRunning,
  onBotChange,
  onSymbolChange,
  onSizeChange,
  onFaultChange,
  onRunTest,
  onRerun,
  onCompare,
  onExportReport,
  onOpenUpload,
}: TopHeaderProps) {
  const pill = statusPill(activeRun);
  const currentBotName =
    activeRun?.bot_name ??
    bots.find((b) => b.id === selectedBotId)?.name ??
    'No bot selected';
  const currentVersion =
    activeRun?.bot_version ??
    bots.find((b) => b.id === selectedBotId)?.version ??
    'Original v1.0';

  return (
    <header className="border-b border-[#252a34] bg-[#14171c]">
      {/* Row 1: Delta-styled top bar with trace metadata + view switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252a34] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <div className="flex items-center gap-1.5 font-sans text-xs font-semibold text-[#f0f2f5]">
            <span className="flex h-6 w-6 items-center justify-center rounded-[3px] bg-[#ff7a00]/15 text-[#ff7a00]">
              <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <span>Bot Pre-Flight Test</span>
          </div>

          <span className="text-[#565e6d]">›</span>
          <span className="font-semibold text-[#f0f2f5]">{currentBotName}</span>
          <span className="rounded-[3px] border border-[#2e3440] bg-[#0d1015] px-1.5 py-0.5 text-[10px] text-[#8b94a5]">
            {activeRun?.run_id ?? 'RUN-IDLE'}
          </span>
          <span className="text-[#8b94a5]">Version: {currentVersion}</span>
          <span className="text-[#2e3440]">|</span>
          <span className="text-[#f0f2f5]">
            Instrument: <strong className="text-[#ffffff]">{selectedSymbol || '—'}</strong>
            {markPrice !== null && (
              <span className="ml-1.5 font-semibold text-[#0ecb81]">
                ${markPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            )}
          </span>
          <span className="text-[#2e3440]">|</span>
          <span className="text-[#8b94a5]">
            Environment:{' '}
            <strong className="text-[#ff7a00]">{environmentLabel}</strong>
          </span>
          {isMock && (
            <span className="rounded-[3px] border border-[#f59e0b]/45 bg-[#f59e0b]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#f59e0b]">
              Sample data
            </span>
          )}
          <span className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] font-bold ${pill.cls}`}>
            Status: {pill.text}
          </span>
          {activeRun?.duration_ms !== undefined && (
            <span className="text-[#8b94a5]">
              Duration: {(activeRun.duration_ms / 1000).toFixed(2)}s
            </span>
          )}
        </div>

        {/* Navigation: Execution Inspector vs Comparison Lab */}
        <div className="flex items-center gap-1 rounded-[3px] border border-[#252a34] bg-[#0d1015] p-0.5">
          <button
            type="button"
            onClick={() => onViewChange('inspector')}
            className={`rounded-[2px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
              view === 'inspector'
                ? 'bg-[#1b1f26] text-[#f0f2f5] border-b-2 border-[#ff7a00]'
                : 'text-[#8b94a5] hover:text-[#f0f2f5]'
            }`}
          >
            Execution Inspector
          </button>
          <button
            type="button"
            onClick={() => onViewChange('comparison')}
            className={`inline-flex items-center gap-1 rounded-[2px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
              view === 'comparison'
                ? 'bg-[#1b1f26] text-[#f0f2f5] border-b-2 border-[#ff7a00]'
                : 'text-[#8b94a5] hover:text-[#f0f2f5]'
            }`}
          >
            <GitCompare className="h-3 w-3 text-[#ff7a00]" aria-hidden="true" />
            Comparison Lab
          </button>
        </div>
      </div>

      {/* Row 2: Compact execution & scenario ticker controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#14171c] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-[#8b94a5]">
            <span>Bot</span>
            <select
              value={selectedBotId}
              onChange={(e) => onBotChange(e.target.value)}
              disabled={isRunning}
              className="pw-input h-7 px-2 font-mono text-[11px]"
            >
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.version ?? 'Original'})
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={onOpenUpload}
            disabled={isRunning}
            className="pw-btn inline-flex h-7 items-center gap-1 px-2 text-[11px]"
          >
            <Upload className="h-3 w-3 text-[#ff7a00]" aria-hidden="true" />
            Upload Bot
          </button>

          <label className="flex items-center gap-1.5 text-[11px] text-[#8b94a5]">
            <span>Contract</span>
            <select
              value={selectedSymbol}
              onChange={(e) => onSymbolChange(e.target.value)}
              disabled={isRunning}
              className="pw-input h-7 px-2 font-mono text-[11px]"
            >
              {contracts.map((c) => (
                <option key={c.symbol} value={c.symbol}>
                  {c.symbol}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-[#8b94a5]">
            <span>Qty (1–{maxSize})</span>
            <input
              type="text"
              inputMode="numeric"
              value={sizeInput}
              onChange={(e) => onSizeChange(e.target.value)}
              disabled={isRunning}
              className="pw-input h-7 w-14 px-2 font-mono text-[11px]"
            />
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-[#8b94a5]">
            <span>Failure Scenario</span>
            <select
              value={selectedFault}
              onChange={(e) => onFaultChange(e.target.value)}
              disabled={isRunning}
              className="pw-input h-7 px-2 text-[11px]"
            >
              {faults.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onRunTest}
            disabled={isRunning || !selectedBotId || !selectedSymbol}
            className="pw-btn-primary inline-flex h-7 items-center gap-1.5 px-3 text-[11px]"
          >
            <Play className="h-3 w-3 fill-current" aria-hidden="true" />
            {isRunning ? 'Running...' : 'Run Test'}
          </button>

          <button
            type="button"
            onClick={onRerun}
            disabled={isRunning || !activeRun}
            className="pw-btn inline-flex h-7 items-center gap-1 px-2.5 text-[11px]"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Rerun
          </button>

          <button
            type="button"
            onClick={onCompare}
            disabled={isRunning || !selectedBotId}
            className="pw-btn inline-flex h-7 items-center gap-1 px-2.5 text-[11px]"
          >
            <GitCompare className="h-3 w-3 text-[#ff7a00]" aria-hidden="true" />
            Compare with corrected bot
          </button>

          <button
            type="button"
            onClick={onExportReport}
            disabled={!activeRun}
            className="pw-btn inline-flex h-7 items-center gap-1 px-2.5 text-[11px]"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            Export Report
          </button>
        </div>
      </div>
    </header>
  );
}
