import React, { useEffect, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, History, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { BackendVerdict } from '../lib/types';

export type WizardPage = 1 | 2 | 3 | 4;

export interface RecentRunSummary {
  id: string;
  botName: string;
  scenarioTitle: string;
  verdict: BackendVerdict | null;
  ordersFound: number | null;
}

interface TopBarProps {
  currentPage: WizardPage;
  maxReachablePage: WizardPage;
  onSelectPage: (page: WizardPage) => void;
  connectionMode: 'demo' | 'csv' | 'sample' | 'connecting' | 'error';
  priceSymbol: string;
  livePrice: number | null;
  priceError: string | null;
  aiConfigured: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  recentRuns: RecentRunSummary[];
  onSelectRecentRun: (runId: string) => void;
}

const STEPS: { page: WizardPage; label: string }[] = [
  { page: 1, label: '1 Bot' },
  { page: 2, label: '2 Scenario' },
  { page: 3, label: '3 Test run' },
  { page: 4, label: '4 Result and fix' },
];

export const TopBar: React.FC<TopBarProps> = ({
  currentPage,
  maxReachablePage,
  onSelectPage,
  connectionMode,
  priceSymbol,
  livePrice,
  priceError,
  aiConfigured,
  theme,
  onToggleTheme,
  recentRuns,
  onSelectRecentRun,
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    function onDocClick(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [popoverOpen]);

  const isDemo = connectionMode === 'demo' || connectionMode === 'csv';
  const isError = connectionMode === 'error';

  return (
    <header
      className="shrink-0 border-b px-3 py-2 sm:px-5"
      style={{
        backgroundColor: 'var(--surface)',
        borderColor: 'var(--border)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {/* App title */}
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-8 w-8 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)',
            }}
            aria-hidden="true"
          >
            <ShieldCheck className="h-4 w-4" />
          </div>
          <span className="text-[15px] font-semibold tracking-tight" style={{ color: 'var(--text)' }}>
            Bot Pre-Flight Test
          </span>
        </div>

        {/* 4-step wizard stepper */}
        <nav aria-label="Wizard steps" className="order-3 w-full overflow-x-auto lg:order-2 lg:w-auto">
          <ol className="flex items-center gap-1.5">
            {STEPS.map((s) => {
              const isCurrent = currentPage === s.page;
              const isCompleted = s.page < currentPage || (s.page <= maxReachablePage && s.page !== currentPage);
              const isClickable = s.page <= maxReachablePage;
              return (
                <li key={s.page} className="shrink-0">
                  <button
                    type="button"
                    disabled={!isClickable}
                    onClick={() => isClickable && onSelectPage(s.page)}
                    aria-current={isCurrent ? 'step' : undefined}
                    className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                    style={{
                      backgroundColor: isCurrent
                        ? 'var(--accent-soft)'
                        : isCompleted
                          ? 'var(--surface-elevated)'
                          : 'transparent',
                      borderColor: isCurrent
                        ? 'var(--accent)'
                        : isCompleted
                          ? 'var(--pass-border)'
                          : 'var(--border)',
                      color: isCurrent ? 'var(--text)' : 'var(--text-secondary)',
                    }}
                  >
                    {isCompleted && !isCurrent && (
                      <Check className="h-3.5 w-3.5" style={{ color: 'var(--pass)' }} aria-hidden="true" />
                    )}
                    <span>{s.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {/* Status chips & theme toggle */}
        <div className="order-2 flex flex-wrap items-center gap-2 text-[12.5px] lg:order-3">
          {/* Connection status */}
          <div
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium"
            style={{
              backgroundColor: isDemo
                ? 'var(--pass-soft)'
                : isError
                  ? 'var(--fail-soft)'
                  : 'var(--warn-soft)',
              borderColor: isDemo
                ? 'var(--pass-border)'
                : isError
                  ? 'var(--fail-border)'
                  : 'var(--warn-border)',
              color: isDemo ? 'var(--pass-text)' : isError ? 'var(--fail-text)' : 'var(--warn-text)',
            }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor: isDemo ? 'var(--pass)' : isError ? 'var(--fail)' : 'var(--warn)',
              }}
              aria-hidden="true"
            />
            <span>
              {connectionMode === 'csv'
                ? 'Delta trade CSV data'
                : isDemo
                  ? 'Connected to Delta demo exchange'
                  : isError
                    ? 'Backend offline'
                    : connectionMode === 'connecting'
                      ? 'Connecting...'
                      : 'Sample data'}
            </span>
          </div>

          {/* Live price */}
          <div
            className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 sm:inline-flex"
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border)',
            }}
            title={priceError ?? `Live ${priceSymbol} mark price`}
          >
            <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
              {priceSymbol}
            </span>
            <span className="font-mono-num font-semibold" style={{ color: 'var(--text)' }}>
              {livePrice !== null
                ? `$${livePrice.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })}`
                : priceError
                  ? 'Unavailable'
                  : '...'}
            </span>
          </div>

          {/* AI status chip */}
          <div
            className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 md:inline-flex"
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border)',
              color: aiConfigured ? 'var(--text-secondary)' : 'var(--text-muted)',
            }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: aiConfigured ? 'var(--pass)' : 'var(--text-muted)' }}
              aria-hidden="true"
            />
            <span>{aiConfigured ? 'AI ready' : 'Fixed rules'}</span>
          </div>

          {/* Small Recent runs popover */}
          {recentRuns.length > 0 && (
            <div className="relative" ref={popoverRef}>
              <button
                type="button"
                onClick={() => setPopoverOpen((v) => !v)}
                aria-expanded={popoverOpen}
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-medium"
                style={{
                  backgroundColor: 'var(--surface-elevated)',
                  borderColor: popoverOpen ? 'var(--accent)' : 'var(--border)',
                  color: 'var(--text)',
                }}
              >
                <History className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Recent runs</span>
                <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  ({recentRuns.length})
                </span>
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              </button>

              {popoverOpen && (
                <div
                  className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-xl border shadow-xl"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  <div
                    className="border-b px-3 py-2 text-[13px] font-semibold"
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    Recent test runs (this session)
                  </div>
                  <div className="max-h-64 divide-y overflow-y-auto" style={{ borderColor: 'var(--border)' }}>
                    {recentRuns.map((run) => {
                      const vColor =
                        run.verdict === 'PASS'
                          ? 'var(--pass-text)'
                          : run.verdict === 'FAIL'
                            ? 'var(--fail-text)'
                            : 'var(--warn-text)';
                      return (
                        <button
                          key={run.id}
                          type="button"
                          onClick={() => {
                            onSelectRecentRun(run.id);
                            setPopoverOpen(false);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-[13px] transition-colors hover:opacity-90"
                          style={{ backgroundColor: 'var(--surface)' }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 truncate font-medium" style={{ color: 'var(--text)' }}>
                              <Bot className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                              <span className="truncate">{run.botName}</span>
                            </div>
                            <div className="truncate text-[12px]" style={{ color: 'var(--text-muted)' }}>
                              {run.scenarioTitle} · Orders: {run.ordersFound ?? 'unknown'}
                            </div>
                          </div>
                          <span className="font-mono-num shrink-0 font-semibold" style={{ color: vColor }}>
                            {run.verdict === 'CANT_CHECK' ? "Can't check" : (run.verdict ?? '—')}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Theme toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-medium"
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </div>
    </header>
  );
};
