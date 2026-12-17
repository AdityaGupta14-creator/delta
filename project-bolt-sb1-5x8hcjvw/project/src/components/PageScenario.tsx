import React, { useMemo, useRef, useState } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import type { Layout, PanelImperativeHandle } from 'react-resizable-panels';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  MailQuestion,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  ServerCrash,
  Sparkles,
  WifiOff,
  XCircle,
} from 'lucide-react';
import type { BotSummary, ContractConfig, PrecheckItem, UploadedBotRecord } from '../lib/types';
import { BUILTIN_BOT_IDS, FAILURE_SCENARIOS, SPECIAL_SCENARIOS, getBotMeta } from '../lib/botCatalog';
import { ResizableHandle } from './ResizableHandle';

interface PageScenarioProps {
  isNarrow: boolean;
  bots: BotSummary[];
  uploadedBots: UploadedBotRecord[];
  selectedBotId: string;
  onSelectBot: (id: string) => void;
  selectedFault: string;
  onSelectFault: (fault: string) => void;
  recommendedTests: string[];
  contracts: ContractConfig[];
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  selectedSide: 'buy' | 'sell';
  onSelectSide: (side: 'buy' | 'sell') => void;
  sizeInput: string;
  onChangeSize: (size: string) => void;
  maxSize: number;
  sizeError: string | null;
  backendChecks: PrecheckItem[] | null;
  blockReason: string | null;
  runError: string | null;
  savedLayout: Layout | undefined;
  onLayoutChange: (layout: Layout) => void;
}

function ScenarioIcon({
  icon,
  active,
}: {
  icon: (typeof FAILURE_SCENARIOS)[number]['icon'];
  active: boolean;
}) {
  const color = active ? 'var(--accent)' : 'var(--text-secondary)';
  switch (icon) {
    case 'reply_lost':
      return <MailQuestion className="h-5 w-5" style={{ color }} aria-hidden="true" />;
    case 'never_arrived':
      return <WifiOff className="h-5 w-5" style={{ color }} aria-hidden="true" />;
    case 'exchange_down':
      return <ServerCrash className="h-5 w-5" style={{ color }} aria-hidden="true" />;
    case 'late_arrival':
      return <Clock className="h-5 w-5" style={{ color }} aria-hidden="true" />;
    case 'rejected':
      return <Ban className="h-5 w-5" style={{ color }} aria-hidden="true" />;
    case 'error_but_kept':
      return <AlertTriangle className="h-5 w-5" style={{ color }} aria-hidden="true" />;
  }
}

export const PageScenario: React.FC<PageScenarioProps> = ({
  isNarrow,
  bots,
  uploadedBots,
  selectedBotId,
  onSelectBot,
  selectedFault,
  onSelectFault,
  recommendedTests,
  contracts,
  selectedSymbol,
  onSelectSymbol,
  selectedSide,
  onSelectSide,
  sizeInput,
  onChangeSize,
  maxSize,
  sizeError,
  backendChecks,
  blockReason,
  runError,
  savedLayout,
  onLayoutChange,
}) => {
  const leftPanelRef = useRef<PanelImperativeHandle | null>(null);
  const rightPanelRef = useRef<PanelImperativeHandle | null>(null);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [mobileTab, setMobileTab] = useState<'scenarios' | 'settings'>('scenarios');

  const recSet = useMemo(() => new Set(recommendedTests), [recommendedTests]);

  const selectableBots = useMemo(() => {
    const byId = new Map(bots.map((b) => [b.id, b]));
    const uploadedOptions = uploadedBots.map((u) => ({
      id: u.id,
      label: `${u.name} (Uploaded)`,
    }));
    const sampleOptions = BUILTIN_BOT_IDS.map((id) => {
      const existing = byId.get(id);
      const meta = getBotMeta(id, existing?.name);
      return {
        id,
        label: `${meta.name} (${meta.safety})`,
      };
    });
    return [...uploadedOptions, ...sampleOptions];
  }, [bots, uploadedBots]);

  const previewChecks: PrecheckItem[] = useMemo(() => {
    if (backendChecks && backendChecks.length > 0) {
      return backendChecks;
    }
    const parsed = Number(sizeInput.trim());
    const wholeOk = sizeInput.trim() !== '' && Number.isFinite(parsed) && Number.isInteger(parsed);
    const sizeOk = wholeOk && parsed >= 1 && parsed <= maxSize;
    const symbolOk = contracts.some((c) => c.symbol === selectedSymbol);

    return [
      {
        id: 'size',
        label: 'Order size',
        status: sizeOk ? 'pass' : 'fail',
        detail: sizeOk
          ? `${parsed} whole contract${parsed === 1 ? '' : 's'} (1 to ${maxSize})`
          : (sizeError ?? `Whole number from 1 to ${maxSize}`),
      },
      {
        id: 'symbol',
        label: 'Contract',
        status: symbolOk ? 'pass' : 'fail',
        detail: symbolOk ? `${selectedSymbol} available on Delta` : 'Select a contract',
      },
      {
        id: 'side',
        label: 'Order side',
        status: 'pass',
        detail: selectedSide === 'buy' ? 'Buy order' : 'Sell order',
      },
      {
        id: 'balance',
        label: 'Balance check',
        status: 'warn',
        detail: 'Verified on Delta when you run the test',
      },
    ];
  }, [backendChecks, contracts, maxSize, selectedSide, selectedSymbol, sizeError, sizeInput]);

  const toggleLeft = () => {
    if (!leftPanelRef.current) return;
    if (leftPanelRef.current.isCollapsed()) leftPanelRef.current.expand();
    else leftPanelRef.current.collapse();
  };

  const toggleRight = () => {
    if (!rightPanelRef.current) return;
    if (rightPanelRef.current.isCollapsed()) rightPanelRef.current.expand();
    else rightPanelRef.current.collapse();
  };

  const leftContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-4 py-2.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div>
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text)' }}>
            Choose what could go wrong
          </h2>
          <p className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
            Pick a controlled failure to inject during the order
          </p>
        </div>
        {!isNarrow && (
          <button
            type="button"
            onClick={toggleLeft}
            className="rounded-md p-1.5 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title="Collapse scenarios"
            aria-label="Collapse scenarios"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <div
          className="grid grid-cols-1 gap-3 md:grid-cols-2"
          role="radiogroup"
          aria-label="Failure scenarios"
        >
          {FAILURE_SCENARIOS.map((scenario) => {
            const selected = selectedFault === scenario.id;
            const recommended = recSet.has(scenario.id);
            return (
              <button
                key={scenario.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onSelectFault(scenario.id)}
                className="flex flex-col justify-between rounded-xl border p-4 text-left transition-colors"
                style={{
                  backgroundColor: selected ? 'var(--accent-soft)' : 'var(--surface-elevated)',
                  borderColor: selected ? 'var(--accent)' : 'var(--border)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className="flex h-9 w-9 items-center justify-center rounded-lg border"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: selected ? 'var(--accent-border)' : 'var(--border)',
                    }}
                  >
                    <ScenarioIcon icon={scenario.icon} active={selected} />
                  </div>
                  {recommended && (
                    <span
                      className="rounded-full border px-2.5 py-0.5 text-[12px] font-medium"
                      style={{
                        backgroundColor: 'var(--warn-soft)',
                        borderColor: 'var(--warn-border)',
                        color: 'var(--warn-text)',
                      }}
                    >
                      Recommended for this bot
                    </span>
                  )}
                </div>
                <div className="mt-3">
                  <div className="text-[15.5px] font-semibold" style={{ color: 'var(--text)' }}>
                    {scenario.title}
                  </div>
                  <p className="mt-1 text-[13.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                    {scenario.description}
                  </p>
                </div>
              </button>
            );
          })}

          {/* Let AI choose */}
          <button
            type="button"
            role="radio"
            aria-checked={selectedFault === 'auto'}
            onClick={() => onSelectFault('auto')}
            className="flex flex-col justify-between rounded-xl border p-4 text-left transition-colors"
            style={{
              backgroundColor: selectedFault === 'auto' ? 'var(--accent-soft)' : 'var(--surface-elevated)',
              borderColor: selectedFault === 'auto' ? 'var(--accent)' : 'var(--border)',
            }}
          >
            <div
              className="flex h-9 w-9 items-center justify-center rounded-lg border"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: selectedFault === 'auto' ? 'var(--accent-border)' : 'var(--border)',
              }}
            >
              <Sparkles
                className="h-5 w-5"
                style={{ color: selectedFault === 'auto' ? 'var(--accent)' : 'var(--text-secondary)' }}
                aria-hidden="true"
              />
            </div>
            <div className="mt-3">
              <div className="text-[15.5px] font-semibold" style={{ color: 'var(--text)' }}>
                {SPECIAL_SCENARIOS.auto.title}
              </div>
              <p className="mt-1 text-[13.5px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                {SPECIAL_SCENARIOS.auto.description}
              </p>
            </div>
          </button>

          {/* Control run (no failure) */}
          <button
            type="button"
            role="radio"
            aria-checked={selectedFault === 'none'}
            onClick={() => onSelectFault('none')}
            className="flex flex-col justify-between rounded-xl border p-4 text-left transition-colors md:col-span-2"
            style={{
              backgroundColor: selectedFault === 'none' ? 'var(--accent-soft)' : 'var(--surface-elevated)',
              borderColor: selectedFault === 'none' ? 'var(--accent)' : 'var(--border)',
            }}
          >
            <div className="flex items-center gap-3">
              <CheckCircle2
                className="h-5 w-5 shrink-0"
                style={{ color: selectedFault === 'none' ? 'var(--accent)' : 'var(--pass)' }}
                aria-hidden="true"
              />
              <div>
                <div className="text-[15px] font-semibold" style={{ color: 'var(--text)' }}>
                  {SPECIAL_SCENARIOS.none.title}
                </div>
                <p className="text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
                  {SPECIAL_SCENARIOS.none.description}
                </p>
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );

  const rightContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-4 py-2.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2">
          {!isNarrow && leftCollapsed && (
            <button
              type="button"
              onClick={toggleLeft}
              className="rounded-md border px-2 py-1 text-[12.5px] font-medium"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <PanelLeftOpen className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
              Scenarios
            </button>
          )}
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text)' }}>
            Order settings & pre-order check
          </h2>
        </div>
        {!isNarrow && (
          <button
            type="button"
            onClick={toggleRight}
            className="rounded-md p-1.5 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title="Collapse order settings"
            aria-label="Collapse order settings"
          >
            <PanelRightClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Backend blocked banner */}
        {blockReason && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border p-3.5 text-[14px]"
            style={{
              backgroundColor: 'var(--fail-soft)',
              borderColor: 'var(--fail-border)',
              color: 'var(--fail-text)',
            }}
          >
            <XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <div className="font-semibold">Order blocked</div>
              <p className="mt-0.5 text-[13.5px]" style={{ color: 'var(--text)' }}>
                {blockReason}
              </p>
            </div>
          </div>
        )}

        {/* Generic backend failure */}
        {runError && (
          <div
            role="alert"
            className="rounded-xl border p-3.5 text-[14px]"
            style={{
              backgroundColor: 'var(--fail-soft)',
              borderColor: 'var(--fail-border)',
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--fail-text)' }}>
              Test could not run
            </div>
            <p className="mt-0.5 text-[13.5px]" style={{ color: 'var(--text)' }}>
              {runError}
            </p>
          </div>
        )}

        {/* Bot & Order fields */}
        <div
          className="space-y-3.5 rounded-xl border p-4"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border)',
          }}
        >
          <div>
            <label
              htmlFor="p2-bot"
              className="mb-1 block text-[13.5px] font-medium"
              style={{ color: 'var(--text)' }}
            >
              Bot to test
            </label>
            <select
              id="p2-bot"
              value={selectedBotId || 'blind_retry'}
              onChange={(e) => onSelectBot(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-[14px]"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text)',
              }}
            >
              {selectableBots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="p2-contract"
              className="mb-1 block text-[13.5px] font-medium"
              style={{ color: 'var(--text)' }}
            >
              Contract
            </label>
            <select
              id="p2-contract"
              value={selectedSymbol}
              onChange={(e) => onSelectSymbol(e.target.value)}
              className="font-mono-num w-full rounded-lg border px-3 py-2 text-[14px]"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text)',
              }}
            >
              {contracts.map((c) => (
                <option key={c.symbol} value={c.symbol}>
                  {c.symbol} (1 contract = {c.contract_value})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-[13.5px] font-medium" style={{ color: 'var(--text)' }}>
                Order side
              </span>
              <div
                className="grid grid-cols-2 rounded-lg border p-1"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                {(['buy', 'sell'] as const).map((side) => {
                  const active = selectedSide === side;
                  return (
                    <button
                      key={side}
                      type="button"
                      onClick={() => onSelectSide(side)}
                      className="rounded-md py-1.5 text-[13.5px] font-medium transition-colors"
                      style={{
                        backgroundColor: active
                          ? side === 'buy'
                            ? 'var(--pass-soft)'
                            : 'var(--fail-soft)'
                          : 'transparent',
                        color: active
                          ? side === 'buy'
                            ? 'var(--pass-text)'
                            : 'var(--fail-text)'
                          : 'var(--text-secondary)',
                      }}
                    >
                      {side === 'buy' ? 'Buy' : 'Sell'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                htmlFor="p2-size"
                className="mb-1 block text-[13.5px] font-medium"
                style={{ color: 'var(--text)' }}
              >
                Order size (contracts)
              </label>
              <input
                id="p2-size"
                type="text"
                inputMode="decimal"
                value={sizeInput}
                onChange={(e) => onChangeSize(e.target.value)}
                aria-invalid={Boolean(sizeError)}
                className="font-mono-num w-full rounded-lg border px-3 py-1.5 text-[14.5px]"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: sizeError ? 'var(--fail)' : 'var(--border-strong)',
                  color: 'var(--text)',
                }}
              />
            </div>
          </div>

          {sizeError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[13.5px]"
              style={{
                backgroundColor: 'var(--fail-soft)',
                borderColor: 'var(--fail-border)',
                color: 'var(--fail-text)',
              }}
            >
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{sizeError}</span>
            </div>
          )}
        </div>

        {/* Pre-order check list */}
        <div
          className="rounded-xl border p-4"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border)',
          }}
        >
          <h3 className="text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
            Pre-order check
          </h3>
          <ul className="mt-2.5 space-y-2">
            {previewChecks.map((check) => {
              const isPass = check.status === 'pass';
              const isFail = check.status === 'fail';
              return (
                <li
                  key={check.id}
                  className="flex items-start gap-2.5 rounded-lg border px-3 py-2 text-[13.5px]"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: isFail
                      ? 'var(--fail-border)'
                      : isPass
                        ? 'var(--pass-border)'
                        : 'var(--border)',
                  }}
                >
                  {isPass ? (
                    <Check className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--pass)' }} aria-hidden="true" />
                  ) : isFail ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--fail)' }} aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--warn)' }} aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium" style={{ color: 'var(--text)' }}>
                      {check.label}
                    </div>
                    <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                      {check.detail}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );

  if (isNarrow) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <div
          className="flex shrink-0 gap-1 border-b px-3 py-2"
          style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => setMobileTab('scenarios')}
            className="rounded-lg border px-3 py-1.5 text-[13.5px] font-medium"
            style={{
              backgroundColor: mobileTab === 'scenarios' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mobileTab === 'scenarios' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)',
            }}
          >
            Scenarios
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('settings')}
            className="rounded-lg border px-3 py-1.5 text-[13.5px] font-medium"
            style={{
              backgroundColor: mobileTab === 'settings' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mobileTab === 'settings' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)',
            }}
          >
            Order & checks
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {mobileTab === 'scenarios' ? leftContent : rightContent}
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full overflow-hidden">
      {rightCollapsed && (
        <button
          type="button"
          onClick={toggleRight}
          className="absolute right-3 top-2.5 z-20 inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[12.5px] font-medium"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Show settings</span>
        </button>
      )}
      <Group
        orientation="horizontal"
        defaultLayout={savedLayout ?? { 'scen-left': 58, 'scen-right': 42 }}
        onLayoutChanged={onLayoutChange}
        className="h-full"
      >
        <Panel
          id="scen-left"
          panelRef={leftPanelRef}
          defaultSize="58%"
          minSize="30%"
          collapsible
          collapsedSize="0%"
          onResize={(size) => setLeftCollapsed(size.asPercentage === 0)}
        >
          {leftContent}
        </Panel>
        <ResizableHandle direction="horizontal" label="Resize scenario cards and order settings" />
        <Panel
          id="scen-right"
          panelRef={rightPanelRef}
          defaultSize="42%"
          minSize="24%"
          collapsible
          collapsedSize="0%"
          onResize={(size) => setRightCollapsed(size.asPercentage === 0)}
        >
          {rightContent}
        </Panel>
      </Group>
    </div>
  );
};
