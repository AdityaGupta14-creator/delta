import React, { useMemo, useRef, useState } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import type { Layout, PanelImperativeHandle } from 'react-resizable-panels';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { BackendRunResult, ContractConfig } from '../lib/types';
import { getBotMeta, getScenarioTitle } from '../lib/botCatalog';
import { CodeViewer } from './CodeViewer';
import { MotionButton } from './MotionButton';
import { ResizableHandle } from './ResizableHandle';

export type ResultRightTab = 'fix' | 'before_after' | 'delta_cares';

interface PageResultFixProps {
  isNarrow: boolean;
  result: BackendRunResult;
  beforeRun: BackendRunResult | null;
  contract: ContractConfig | null;
  livePrice: number | null;
  dataSource: 'demo' | 'csv' | 'mock';
  activeRightTab: ResultRightTab;
  onChangeRightTab: (tab: ResultRightTab) => void;
  retesting: boolean;
  retestError: string | null;
  fixRejected: boolean;
  onApproveFix: (runId: string, policy: string) => void;
  onRejectFix: () => void;
  savedLayout: Layout | undefined;
  onLayoutChange: (layout: Layout) => void;
}

function verdictHeading(v: BackendRunResult['verdict']): string {
  if (v === 'PASS') return 'PASS';
  if (v === 'FAIL') return 'FAIL';
  return "Can't check";
}

function verdictSentence(r: BackendRunResult): string {
  if (r.summary && r.summary.trim().length > 0) return r.summary;
  if (r.verdict === 'FAIL') {
    if (typeof r.orders_found === 'number' && r.orders_found > 1) {
      return `Your bot placed ${r.orders_found} orders instead of 1.`;
    }
    if (r.orders_found === 0) {
      return 'No order was placed and your bot stayed silent.';
    }
    return 'Your bot failed this check.';
  }
  if (r.verdict === 'PASS') {
    if (r.orders_found === 0) {
      return 'No duplicate order was placed and the bot alerted you safely.';
    }
    return 'Your bot placed 1 order and avoided duplicates.';
  }
  return 'The exchange ledger could not be verified.';
}

export const PageResultFix: React.FC<PageResultFixProps> = ({
  isNarrow,
  result,
  beforeRun,
  contract,
  livePrice,
  dataSource,
  activeRightTab,
  onChangeRightTab,
  retesting,
  retestError,
  fixRejected,
  onApproveFix,
  onRejectFix,
  savedLayout,
  onLayoutChange,
}) => {
  const leftPanelRef = useRef<PanelImperativeHandle | null>(null);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [mobileColumn, setMobileColumn] = useState<'verdict' | 'actions'>('verdict');
  const [incidentsPerMonth, setIncidentsPerMonth] = useState('4');
  const [fixView, setFixView] = useState<'diff' | 'code'>('diff');
  const [copiedCode, setCopiedCode] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  const handleCopyCode = (text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1500);
  };

  const isPass = result.verdict === 'PASS';
  const isFail = result.verdict === 'FAIL';
  const verdictColor = isPass ? 'var(--pass)' : isFail ? 'var(--fail)' : 'var(--warn)';
  const verdictText = isPass ? 'var(--pass-text)' : isFail ? 'var(--fail-text)' : 'var(--warn-text)';
  const verdictBg = isPass ? 'var(--pass-soft)' : isFail ? 'var(--fail-soft)' : 'var(--warn-soft)';
  const verdictBorder = isPass ? 'var(--pass-border)' : isFail ? 'var(--fail-border)' : 'var(--warn-border)';

  const ordersCountText =
    result.orders_found === null || result.orders_found === undefined
      ? 'unknown'
      : String(result.orders_found);

  // Calculator math based on failed/current run
  const calcSourceRun = beforeRun ?? result;
  const extraContracts = useMemo(() => {
    if (typeof calcSourceRun.orders_found === 'number' && calcSourceRun.orders_found > 1) {
      const sz = Number(calcSourceRun.orders[0]?.size ?? 1);
      return (calcSourceRun.orders_found - 1) * (Number.isFinite(sz) && sz > 0 ? sz : 1);
    }
    return 1;
  }, [calcSourceRun]);

  const contractValue = contract?.contract_value ?? 0.001;
  const orderPrice = Number(calcSourceRun.orders[0]?.price);
  const calcPrice =
    livePrice !== null && Number.isFinite(livePrice) && livePrice > 0
      ? livePrice
      : Number.isFinite(orderPrice) && orderPrice > 0
        ? orderPrice
        : null;
  const perIncidentExposure = calcPrice !== null ? extraContracts * contractValue * calcPrice : null;
  const incidentsNum = Math.max(0, Number(incidentsPerMonth) || 0);
  const monthlyExposure = perIncidentExposure !== null ? perIncidentExposure * incidentsNum : null;

  const verifiedLabel =
    dataSource === 'demo'
      ? 'Verified on: Delta demo exchange'
      : dataSource === 'csv'
        ? 'Verified on: CSV replay (not live)'
        : 'Verified on: Sample data';

  const diffLines = result.ai?.suggested_fix?.diff
    ? result.ai.suggested_fix.diff.split(/\r?\n/)
    : [];

  const toggleLeft = () => {
    if (!leftPanelRef.current) return;
    if (leftPanelRef.current.isCollapsed()) leftPanelRef.current.expand();
    else leftPanelRef.current.collapse();
  };

  const leftContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-4 py-2.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
          Verdict & explanation
        </div>
        {!isNarrow && (
          <button
            type="button"
            onClick={toggleLeft}
            className="rounded p-1 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title="Collapse verdict panel"
            aria-label="Collapse verdict panel"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Verdict Hero */}
        <div
          className="rounded-xl border p-5"
          style={{ backgroundColor: verdictBg, borderColor: verdictBorder }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {isPass ? (
                <CheckCircle2 className="h-8 w-8 shrink-0" style={{ color: verdictColor }} aria-hidden="true" />
              ) : isFail ? (
                <XCircle className="h-8 w-8 shrink-0" style={{ color: verdictColor }} aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-8 w-8 shrink-0" style={{ color: verdictColor }} aria-hidden="true" />
              )}
              <span className="text-[32px] font-bold leading-none" style={{ color: verdictText }}>
                {verdictHeading(result.verdict)}
              </span>
            </div>
            <span className="font-mono-num text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
              Expected {result.expected_orders ?? 1}, found {ordersCountText}
            </span>
          </div>

          <p className="mt-3 text-[15.5px] font-medium" style={{ color: 'var(--text)' }}>
            {verdictSentence(result)}
          </p>

          <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
            <span>{result.bot_name ?? getBotMeta(result.bot_id ?? '').name}</span>
            <span>·</span>
            <span>{getScenarioTitle(result.scenario_id ?? result.fault)}</span>
            {result.run_id && (
              <>
                <span>·</span>
                <span className="font-mono-num">Run ID: {result.run_id}</span>
              </>
            )}
          </div>
          <div className="mt-1.5 text-[12.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {verifiedLabel}
          </div>

          {result.warnings && result.warnings.length > 0 && (
            <div
              role="note"
              className="mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-[13.5px]"
              style={{
                backgroundColor: 'var(--warn-soft)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn-text)',
              }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-0.5" style={{ color: 'var(--text)' }}>
                {result.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* AI Explanation Card */}
        <div
          className="rounded-xl border p-4"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <h3 className="text-[15.5px] font-semibold" style={{ color: 'var(--text)' }}>
                Explanation
              </h3>
            </div>

            {!result.ai?.available && (
              <span
                className="rounded-full border px-2.5 py-0.5 text-[12px] font-medium"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-secondary)',
                }}
              >
                AI unavailable: explanation from fixed rules
              </span>
            )}
          </div>

          <div className="mt-3 space-y-3">
            <div
              className="rounded-lg border p-3.5"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="text-[13px] font-medium" style={{ color: 'var(--text-muted)' }}>
                Why this test
              </div>
              <p className="mt-1 text-[14.5px]" style={{ color: 'var(--text)' }}>
                {result.ai?.test_reason ||
                  'Checked how the bot behaves when Delta fails to confirm or respond.'}
              </p>
            </div>

            <div
              className="rounded-lg border p-3.5"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="text-[13px] font-medium" style={{ color: 'var(--text-muted)' }}>
                What went wrong
              </div>
              <p className="mt-1 text-[14.5px]" style={{ color: 'var(--text)' }}>
                {result.ai?.explanation || result.ai?.risk_found || verdictSentence(result)}
              </p>
            </div>
          </div>
        </div>

        {/* Collapsible Raw Exchange Evidence */}
        <div
          className="rounded-xl border"
          style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => setEvidenceOpen((v) => !v)}
            aria-expanded={evidenceOpen}
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
          >
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <span className="text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
                Evidence
              </span>
              <span className="font-mono-num text-[12px]" style={{ color: 'var(--text-muted)' }}>
                ({result.raw_evidence?.counted_orders?.length ?? result.orders.length} counted
                {result.raw_evidence?.raw_orders
                  ? ` / ${result.raw_evidence.raw_orders.length} read from ${result.raw_evidence.data_source}`
                  : ''})
              </span>
            </div>
            {evidenceOpen ? (
              <ChevronDown className="h-4 w-4" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
            )}
          </button>

          {evidenceOpen && (
            <div className="space-y-3 border-t px-4 py-3 text-[12.5px]" style={{ borderColor: 'var(--border)' }}>
              {result.raw_evidence ? (
                <>
                  <div className="flex flex-wrap gap-3" style={{ color: 'var(--text-secondary)' }}>
                    <span>
                      Data source:{' '}
                      <strong className="font-code" style={{ color: 'var(--text)' }}>
                        {result.raw_evidence.data_source}
                      </strong>
                    </span>
                    <span>
                      Run ID:{' '}
                      <strong className="font-code" style={{ color: 'var(--text)' }}>
                        {result.raw_evidence.run_id}
                      </strong>
                    </span>
                    <span>
                      Counted:{' '}
                      <strong className="font-mono-num" style={{ color: 'var(--text)' }}>
                        {result.raw_evidence.counted_orders.length}
                      </strong>
                    </span>
                    <span>
                      Excluded:{' '}
                      <strong className="font-mono-num" style={{ color: 'var(--text)' }}>
                        {result.raw_evidence.excluded_orders.length}
                      </strong>
                    </span>
                  </div>

                  {result.raw_evidence.error && (
                    <p style={{ color: 'var(--fail-text)' }}>{result.raw_evidence.error}</p>
                  )}

                  <div>
                    <div className="mb-1 font-semibold" style={{ color: 'var(--text)' }}>
                      Orders counted for this run ({result.raw_evidence.counted_orders.length})
                    </div>
                    {result.raw_evidence.counted_orders.length === 0 ? (
                      <p style={{ color: 'var(--text-muted)' }}>No orders matched this run ID.</p>
                    ) : (
                      <div className="overflow-x-auto rounded-lg border" style={{ borderColor: 'var(--border)' }}>
                        <table className="font-code w-full border-collapse text-left text-[11.5px]">
                          <thead>
                            <tr style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)' }}>
                              <th className="px-2 py-1.5">ID</th>
                              <th className="px-2 py-1.5">Client ID</th>
                              <th className="px-2 py-1.5">Side</th>
                              <th className="px-2 py-1.5">Size</th>
                              <th className="px-2 py-1.5">State</th>
                              <th className="px-2 py-1.5">Source</th>
                            </tr>
                          </thead>
                          <tbody>
                            {result.raw_evidence.counted_orders.map((o) => (
                              <tr key={`${o.id}-${o.client_order_id}`} className="border-t" style={{ borderColor: 'var(--border)' }}>
                                <td className="px-2 py-1">{o.id}</td>
                                <td className="px-2 py-1">{o.client_order_id ?? '—'}</td>
                                <td className="px-2 py-1">{o.side}</td>
                                <td className="px-2 py-1">{o.size}</td>
                                <td className="px-2 py-1">{o.state}</td>
                                <td className="px-2 py-1">{o.source ?? result.raw_evidence?.data_source}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {result.raw_evidence.excluded_orders.length > 0 && (
                    <div>
                      <div className="mb-1 font-semibold" style={{ color: 'var(--text)' }}>
                        Orders returned by exchange &amp; excluded ({result.raw_evidence.excluded_orders.length})
                      </div>
                      <div className="overflow-x-auto rounded-lg border" style={{ borderColor: 'var(--border)' }}>
                        <table className="font-code w-full border-collapse text-left text-[11.5px]">
                          <thead>
                            <tr style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)' }}>
                              <th className="px-2 py-1.5">ID</th>
                              <th className="px-2 py-1.5">Client ID</th>
                              <th className="px-2 py-1.5">Side</th>
                              <th className="px-2 py-1.5">Source</th>
                              <th className="px-2 py-1.5">Why excluded</th>
                            </tr>
                          </thead>
                          <tbody>
                            {result.raw_evidence.excluded_orders.slice(0, 15).map((o, idx) => (
                              <tr key={`ex-${o.id}-${idx}`} className="border-t" style={{ borderColor: 'var(--border)' }}>
                                <td className="px-2 py-1">{o.id}</td>
                                <td className="px-2 py-1">{o.client_order_id ?? '—'}</td>
                                <td className="px-2 py-1">{o.side}</td>
                                <td className="px-2 py-1">{o.source ?? result.raw_evidence?.data_source}</td>
                                <td className="px-2 py-1">{o.reason ?? 'filtered'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p style={{ color: 'var(--text-muted)' }}>
                  No raw ledger breakdown was returned for this run.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const rightContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-3 py-1.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Fix and impact tabs">
          {!isNarrow && leftCollapsed && (
            <button
              type="button"
              onClick={toggleLeft}
              className="mr-1 rounded-md border px-2 py-1 text-[12.5px] font-medium"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <PanelLeftOpen className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
              Verdict
            </button>
          )}
          {(
            [
              { id: 'fix', label: 'Suggested fix' },
              { id: 'before_after', label: 'Before and after' },
              { id: 'delta_cares', label: 'Why Delta cares' },
            ] as { id: ResultRightTab; label: string }[]
          ).map((tab) => {
            const active = activeRightTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onChangeRightTab(tab.id)}
                className="rounded-lg px-3 py-1.5 text-[13.5px] font-medium transition-colors"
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

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {activeRightTab === 'fix' && (
          <div className="space-y-4">
            {!isFail || !result.ai?.suggested_fix ? (
              <div
                className="rounded-xl border p-5"
                style={{
                  backgroundColor: isPass ? 'var(--pass-soft)' : 'var(--surface-elevated)',
                  borderColor: isPass ? 'var(--pass-border)' : 'var(--border)',
                }}
              >
                <div className="flex items-center gap-2 text-[15.5px] font-semibold" style={{ color: isPass ? 'var(--pass-text)' : 'var(--text)' }}>
                  <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>
                    {isPass
                      ? 'No code fix needed — this bot passed the selected test.'
                      : 'No automated code change was proposed for this run.'}
                  </span>
                </div>
                {beforeRun && isPass && (
                  <div className="mt-3 space-y-3">
                    <p className="text-[14px]" style={{ color: 'var(--text-secondary)' }}>
                      Check &ldquo;Before and after&rdquo; to compare runs, or copy the verified corrected bot code below.
                    </p>
                    {result.source?.code && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13.5px] font-semibold" style={{ color: 'var(--text)' }}>
                            Verified corrected Python code
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyCode(result.source?.code ?? '')}
                            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12.5px] font-medium"
                            style={{
                              backgroundColor: 'var(--surface)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text)',
                            }}
                          >
                            {copiedCode ? (
                              <>
                                <Check className="h-3.5 w-3.5" style={{ color: 'var(--pass)' }} aria-hidden="true" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Copy code</span>
                              </>
                            )}
                          </button>
                        </div>
                        <div className="max-h-72 overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                          <CodeViewer code={result.source.code} />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : result.ai.suggested_fix.no_safe_fix ? (
              <div
                className="space-y-3 rounded-xl border p-5"
                style={{
                  backgroundColor: 'var(--warn-soft)',
                  borderColor: 'var(--warn-border)',
                }}
              >
                <div className="flex items-center gap-2 text-[15.5px] font-semibold" style={{ color: 'var(--warn-text)' }}>
                  <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>No safe automatic fix; here is manual guidance</span>
                </div>
                <p className="text-[14px]" style={{ color: 'var(--text)' }}>
                  An automatic patch could not be verified to pass the isolated sandbox run cleanly. Review the issues below and apply the change manually:
                </p>
                {result.ai.suggested_fix.manual_guidance && result.ai.suggested_fix.manual_guidance.length > 0 && (
                  <ul className="list-disc space-y-1.5 pl-5 text-[13.5px]" style={{ color: 'var(--text)' }}>
                    {result.ai.suggested_fix.manual_guidance.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : fixRejected ? (
              <div
                className="rounded-xl border p-5 text-[14.5px]"
                style={{
                  backgroundColor: 'var(--surface-elevated)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-secondary)',
                }}
              >
                Suggested fix dismissed. Go back to pick another bot or scenario to test again.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wrench className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                    <h3 className="text-[15.5px] font-semibold" style={{ color: 'var(--text)' }}>
                      {result.ai.suggested_fix.is_replacement
                        ? `Replace with the safer bot: ${result.ai.suggested_fix.replacement_name ?? getBotMeta(result.ai.suggested_fix.policy).name}`
                        : 'Suggested patch for your bot'}
                    </h3>
                  </div>
                </div>

                <p className="text-[14.5px]" style={{ color: 'var(--text)' }}>
                  {result.ai.suggested_fix.explanation}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    className="inline-flex rounded-lg border p-0.5 text-[12.5px]"
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border)',
                    }}
                    role="tablist"
                    aria-label="Fix display mode"
                  >
                    {(
                      [
                        { id: 'diff', label: 'Changes diff' },
                        { id: 'code', label: 'Full corrected code' },
                      ] as const
                    ).map((mode) => {
                      const active = fixView === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setFixView(mode.id)}
                          className="rounded-md px-3 py-1 font-medium transition-colors"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                            color: active ? 'var(--text)' : 'var(--text-muted)',
                          }}
                        >
                          {mode.label}
                        </button>
                      );
                    })}
                  </div>

                  {result.ai.suggested_fix.suggested_code && (
                    <button
                      type="button"
                      onClick={() => handleCopyCode(result.ai?.suggested_fix?.suggested_code ?? '')}
                      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12.5px] font-medium"
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text)',
                      }}
                    >
                      {copiedCode ? (
                        <>
                          <Check className="h-3.5 w-3.5" style={{ color: 'var(--pass)' }} aria-hidden="true" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copy corrected code</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {fixView === 'code' && result.ai.suggested_fix.suggested_code ? (
                  <div className="max-h-72 overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border)' }}>
                    <CodeViewer code={result.ai.suggested_fix.suggested_code} />
                  </div>
                ) : (
                  diffLines.length > 0 && (
                    <div
                      className="max-h-72 overflow-auto rounded-xl border py-2"
                      style={{
                        backgroundColor: 'var(--surface-code)',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <pre className="font-code m-0 min-w-max text-[13px] leading-6">
                        {diffLines.map((line, i) => {
                          const isAdd = line.startsWith('+') && !line.startsWith('+++');
                          const isDel = line.startsWith('-') && !line.startsWith('---');
                          const isHead =
                            line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++');
                          return (
                            <div
                              key={i}
                              className="whitespace-pre px-3.5"
                              style={{
                                backgroundColor: isAdd
                                  ? 'var(--pass-soft)'
                                  : isDel
                                    ? 'var(--fail-soft)'
                                    : 'transparent',
                                color: isAdd
                                  ? 'var(--pass-text)'
                                  : isDel
                                    ? 'var(--fail-text)'
                                    : isHead
                                      ? 'var(--text-muted)'
                                      : 'var(--text)',
                              }}
                            >
                              {line || ' '}
                            </div>
                          );
                        })}
                      </pre>
                    </div>
                  )
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <MotionButton
                    variant="primary"
                    loading={retesting}
                    disabled={!result.run_id}
                    onClick={() =>
                      result.run_id &&
                      result.ai?.suggested_fix &&
                      onApproveFix(result.run_id, result.ai.suggested_fix.policy)
                    }
                  >
                    Approve fix and retest
                  </MotionButton>

                  <MotionButton variant="secondary" disabled={retesting} onClick={onRejectFix}>
                    Reject
                  </MotionButton>

                  {retestError && (
                    <span className="text-[13.5px]" style={{ color: 'var(--fail-text)' }}>
                      {retestError}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {activeRightTab === 'before_after' && (
          !beforeRun ? (
            <div
              className="rounded-xl border p-5 text-[14.5px]"
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text-secondary)',
              }}
            >
              Approve a suggested fix first to compare the original failing run side-by-side against the verified retest.
            </div>
          ) : (
            <div
              className="space-y-4 rounded-xl border p-5"
              style={{
                backgroundColor: isPass ? 'var(--pass-soft)' : 'var(--surface-elevated)',
                borderColor: isPass ? 'var(--pass-border)' : 'var(--border)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text)' }}>
                  Before and after retest
                </h3>
                {isPass ? (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-[13px] font-semibold"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--pass-border)',
                      color: 'var(--pass-text)',
                    }}
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Duplicate avoided under the same failure</span>
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-[13px] font-semibold"
                    style={{
                      backgroundColor: 'var(--fail-soft)',
                      borderColor: 'var(--fail-border)',
                      color: 'var(--fail-text)',
                    }}
                  >
                    <XCircle className="h-4 w-4" aria-hidden="true" />
                    <span>Retest still did not pass — fix failed</span>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto_1fr] md:items-center">
                <div
                  className="rounded-xl border p-4"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--fail-border)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Before ({beforeRun.bot_name ?? getBotMeta(beforeRun.bot_id ?? '').name})
                    </span>
                    <span className="font-mono-num text-[14.5px] font-bold" style={{ color: 'var(--fail-text)' }}>
                      {verdictHeading(beforeRun.verdict)}
                    </span>
                  </div>
                  <div className="font-mono-num mt-2 text-[14px]" style={{ color: 'var(--text)' }}>
                    Orders found: {beforeRun.orders_found ?? 'unknown'}
                  </div>
                  <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {verdictSentence(beforeRun)}
                  </p>
                </div>

                <div className="hidden justify-center md:flex" aria-hidden="true">
                  <ArrowRight className="h-5 w-5" style={{ color: isPass ? 'var(--pass)' : 'var(--text-muted)' }} />
                </div>

                <div
                  className="rounded-xl border p-4"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: isPass ? 'var(--pass-border)' : isFail ? 'var(--fail-border)' : 'var(--border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      After ({result.bot_name ?? getBotMeta(result.bot_id ?? '').name})
                    </span>
                    <span
                      className="font-mono-num text-[14.5px] font-bold"
                      style={{ color: isPass ? 'var(--pass-text)' : isFail ? 'var(--fail-text)' : 'var(--warn-text)' }}
                    >
                      {verdictHeading(result.verdict)}
                    </span>
                  </div>
                  <div className="font-mono-num mt-2 text-[14px]" style={{ color: 'var(--text)' }}>
                    Orders found: {ordersCountText}
                  </div>
                  <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {verdictSentence(result)}
                  </p>
                </div>
              </div>
            </div>
          )
        )}

        {activeRightTab === 'delta_cares' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Calculator className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text)' }}>
                Why this matters for Delta
              </h3>
            </div>
            <p className="text-[14.5px]" style={{ color: 'var(--text-secondary)' }}>
              When a bot blindly retries a lost reply on Delta Exchange, it opens extra unintended exposure with real margin. Catching that bug before going live prevents surprise positions.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div
                className="rounded-xl border p-4"
                style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
              >
                <div className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
                  Unintended exposure avoided per incident
                </div>
                <div className="font-mono-num mt-1 text-[22px] font-bold" style={{ color: 'var(--text)' }}>
                  {perIncidentExposure !== null
                    ? `$${perIncidentExposure.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : 'Price unavailable'}
                </div>
                <div className="font-mono-num mt-1 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                  {calcPrice !== null
                    ? `${extraContracts} extra contract${extraContracts === 1 ? '' : 's'} × ${contractValue} × $${calcPrice.toLocaleString()}`
                    : 'Waiting for contract mark price'}
                </div>
              </div>

              <div
                className="rounded-xl border p-4"
                style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
              >
                <div className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
                  Estimated monthly exposure avoided
                </div>
                <div className="font-mono-num mt-1 text-[22px] font-bold" style={{ color: monthlyExposure !== null ? 'var(--pass-text)' : 'var(--text-muted)' }}>
                  {monthlyExposure !== null
                    ? `$${monthlyExposure.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : '—'}
                </div>
                <div className="mt-1 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                  {monthlyExposure !== null ? 'Based on your monthly incident assumption below' : 'Requires live or fill price'}
                </div>
              </div>
            </div>

            <div
              className="rounded-xl border p-4"
              style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
            >
              <label
                htmlFor="p4-incidents-month"
                className="block text-[13.5px] font-medium"
                style={{ color: 'var(--text)' }}
              >
                Incidents prevented per month
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <input
                  id="p4-incidents-month"
                  type="number"
                  min={0}
                  max={1000}
                  value={incidentsPerMonth}
                  onChange={(e) => setIncidentsPerMonth(e.target.value)}
                  className="font-mono-num w-24 rounded-lg border px-3 py-1.5 text-[15px] font-semibold"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text)',
                  }}
                />
                <span className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
                  Assumption (not a measurement)
                </span>
              </div>
            </div>
          </div>
        )}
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
            onClick={() => setMobileColumn('verdict')}
            className="rounded-lg border px-3 py-1.5 text-[13.5px] font-medium"
            style={{
              backgroundColor: mobileColumn === 'verdict' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mobileColumn === 'verdict' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)',
            }}
          >
            Verdict & explanation
          </button>
          <button
            type="button"
            onClick={() => setMobileColumn('actions')}
            className="rounded-lg border px-3 py-1.5 text-[13.5px] font-medium"
            style={{
              backgroundColor: mobileColumn === 'actions' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mobileColumn === 'actions' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)',
            }}
          >
            Fix & Delta impact
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {mobileColumn === 'verdict' ? leftContent : rightContent}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-hidden">
      <Group
        orientation="horizontal"
        defaultLayout={savedLayout ?? { 'res-left': 46, 'res-right': 54 }}
        onLayoutChanged={onLayoutChange}
        className="h-full"
      >
        <Panel
          id="res-left"
          panelRef={leftPanelRef}
          defaultSize="46%"
          minSize="26%"
          collapsible
          collapsedSize="0%"
          onResize={(size) => setLeftCollapsed(size.asPercentage === 0)}
        >
          {leftContent}
        </Panel>
        <ResizableHandle direction="horizontal" label="Resize verdict and fix panels" />
        <Panel id="res-right" defaultSize="54%" minSize="32%">
          {rightContent}
        </Panel>
      </Group>
    </div>
  );
};
