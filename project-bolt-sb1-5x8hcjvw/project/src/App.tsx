import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'framer-motion';
import type { Layout } from 'react-resizable-panels';
import { ArrowLeft, Play, RefreshCw, RotateCcw } from 'lucide-react';
import {
  analyzeBot,
  approveFixApi,
  deleteUploadedBotApi,
  fetchBotDetails,
  fetchConfig,
  fetchPrice,
  isFrontendMockMode,
  runTestApi,
} from './lib/api';
import type {
  AstFinding,
  BackendRunResult,
  BotDetailsResponse,
  ConfigResponse,
  PrecheckItem,
  UploadedBotRecord,
} from './lib/types';
import { BUILTIN_BOT_IDS, getBotMeta, getScenarioTitle } from './lib/botCatalog';
import { TopBar, RecentRunSummary, WizardPage } from './components/TopBar';
import { PageBot } from './components/PageBot';
import { PageScenario } from './components/PageScenario';
import { PageTestRun } from './components/PageTestRun';
import { PageResultFix, ResultRightTab } from './components/PageResultFix';
import { MotionButton } from './components/MotionButton';

interface StoredRun extends RecentRunSummary {
  result: BackendRunResult;
  beforeRun: BackendRunResult | null;
}

function validateOrderSize(raw: string, maxSize: number): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      value: null,
      error: `Enter an order size from 1 to ${maxSize} whole contracts.`,
    };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return {
      value: null,
      error: `Delta takes whole contracts from 1 to ${maxSize}. "${trimmed}" is not a valid number.`,
    };
  }
  if (!Number.isInteger(num)) {
    return {
      value: null,
      error: `Delta takes whole contracts. ${trimmed} would be rejected.`,
    };
  }
  if (num < 1 || num > maxSize) {
    return {
      value: null,
      error: `Enter a whole number of contracts between 1 and ${maxSize}.`,
    };
  }
  return { value: num, error: null };
}

export function App() {
  const prefersReducedMotion = useReducedMotion();
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 900 : false,
  );

  // Wizard navigation state
  const [currentPage, setCurrentPage] = useState<WizardPage>(1);
  const [direction, setDirection] = useState<1 | -1>(1);

  // Remembered panel sizes in memory (no browser storage)
  const [botLayout, setBotLayout] = useState<Layout | undefined>(undefined);
  const [scenarioLayout, setScenarioLayout] = useState<Layout | undefined>(undefined);
  const [traceVertLayout, setTraceVertLayout] = useState<Layout | undefined>(undefined);
  const [traceHorizLayout, setTraceHorizLayout] = useState<Layout | undefined>(undefined);
  const [resultLayout, setResultLayout] = useState<Layout | undefined>(undefined);

  // Backend config & prices
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);

  // Page 1 state (starts unselected until user pastes/uploads code on Page 1, or defaults when entering Page 2)
  const [uploadedBots, setUploadedBots] = useState<UploadedBotRecord[]>([]);
  const [uploadedCache, setUploadedCache] = useState<Record<string, BotDetailsResponse>>({});
  const [selectedBotId, setSelectedBotId] = useState<string>('');
  const [botDetails, setBotDetails] = useState<BotDetailsResponse | null>(null);
  const [loadingBot, setLoadingBot] = useState(false);
  const [findings, setFindings] = useState<AstFinding[]>([]);
  const [recommendedTests, setRecommendedTests] = useState<string[]>(['reply_lost']);
  const [scanLimits, setScanLimits] = useState<string | null>(null);

  // Page 2 state
  const [selectedFault, setSelectedFault] = useState<string>('reply_lost');
  const [selectedSymbol, setSelectedSymbol] = useState<string>('BTCUSD');
  const [selectedSide, setSelectedSide] = useState<'buy' | 'sell'>('buy');
  const [sizeInput, setSizeInput] = useState<string>('1');
  const [backendChecks, setBackendChecks] = useState<PrecheckItem[] | null>(null);
  const [blockReason, setBlockReason] = useState<string | null>(null);

  // Page 3 & 4 state
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [currentResult, setCurrentResult] = useState<BackendRunResult | null>(null);
  const [beforeRun, setBeforeRun] = useState<BackendRunResult | null>(null);
  const [autoPlayTrigger, setAutoPlayTrigger] = useState(0);
  const [isRetestReplay, setIsRetestReplay] = useState(false);
  const [resultTab, setResultTab] = useState<ResultRightTab>('fix');
  const [retesting, setRetesting] = useState(false);
  const [retestError, setRetestError] = useState<string | null>(null);
  const [fixRejected, setFixRejected] = useState(false);
  const [recentRuns, setRecentRuns] = useState<StoredRun[]>([]);

  // Apply theme
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Responsive <900px listener
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 899px)');
    const update = () => setIsNarrow(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const navigateTo = useCallback(
    (nextPage: WizardPage) => {
      if (nextPage === 2 && !selectedBotId) {
        setSelectedBotId(uploadedBots[0]?.id ?? 'blind_retry');
      }
      setDirection(nextPage >= currentPage ? 1 : -1);
      setCurrentPage(nextPage);
    },
    [currentPage, selectedBotId, uploadedBots],
  );

  // Fetch initial config
  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    setConfigError(null);
    try {
      const cfg = await fetchConfig();
      setConfig(cfg);
      if (cfg.contracts.length > 0 && !cfg.contracts.some((c) => c.symbol === selectedSymbol)) {
        setSelectedSymbol(cfg.contracts[0].symbol);
      }
      if (selectedBotId && !selectedBotId.startsWith('upload')) {
        const allowed = new Set<string>(BUILTIN_BOT_IDS);
        if (!allowed.has(selectedBotId)) {
          const first = cfg.bots.find((b) => allowed.has(b.id));
          if (first) setSelectedBotId(first.id);
        }
      }
    } catch (err) {
      setConfigError(
        err instanceof Error ? err.message : 'Could not connect to the backend.',
      );
    } finally {
      setConfigLoading(false);
    }
  }, [selectedBotId, selectedSymbol]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  // Poll live mark price every 5 seconds
  useEffect(() => {
    if (configError && !isFrontendMockMode()) return;
    let cancelled = false;
    const sym = selectedSymbol || 'BTCUSD';

    async function refresh() {
      try {
        const res = await fetchPrice(sym);
        if (!cancelled) {
          setLivePrice(res.mark_price);
          setPriceError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPriceError(err instanceof Error ? err.message : 'Price unavailable');
        }
      }
    }

    refresh();
    const id = window.setInterval(refresh, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [configError, selectedSymbol]);

  // Fetch selected bot source + code scan findings
  useEffect(() => {
    let cancelled = false;
    if (!selectedBotId) {
      setBotDetails(null);
      setFindings([]);
      setRecommendedTests(['reply_lost']);
      setScanLimits(null);
      setLoadingBot(false);
      return;
    }
    if (uploadedCache[selectedBotId]) {
      const cached = uploadedCache[selectedBotId];
      setBotDetails(cached);
      setFindings(cached.findings ?? []);
      setRecommendedTests(cached.recommended_tests ?? []);
      setScanLimits(cached.limits ?? null);
      return;
    }

    setLoadingBot(true);
    async function loadBot() {
      try {
        const [details, scan] = await Promise.all([
          fetchBotDetails(selectedBotId),
          analyzeBot(selectedBotId).catch(() => null),
        ]);
        if (cancelled) return;
        setBotDetails(details);
        setFindings(scan?.findings ?? details.findings ?? []);
        setRecommendedTests(scan?.recommended_tests ?? details.recommended_tests ?? []);
        setScanLimits(scan?.limits ?? details.limits ?? null);
      } catch {
        if (!cancelled) {
          setBotDetails(null);
          setFindings([]);
          setRecommendedTests([]);
        }
      } finally {
        if (!cancelled) setLoadingBot(false);
      }
    }
    loadBot();
    return () => {
      cancelled = true;
    };
  }, [selectedBotId, uploadedCache]);

  const maxSize = config?.max_size ?? 10;
  const { value: validSize, error: sizeError } = useMemo(
    () => validateOrderSize(sizeInput, maxSize),
    [sizeInput, maxSize],
  );

  const selectedContract = useMemo(() => {
    if (!config) return null;
    return config.contracts.find((c) => c.symbol === selectedSymbol) ?? config.contracts[0] ?? null;
  }, [config, selectedSymbol]);

  const connectionMode: 'demo' | 'csv' | 'sample' | 'connecting' | 'error' = useMemo(() => {
    if (isFrontendMockMode()) return 'sample';
    if (configLoading && !config) return 'connecting';
    if (configError && !config) return 'error';
    if (config?.data_source === 'csv') return 'csv';
    if (config?.data_source === 'mock') return 'sample';
    if (config?.data_source === 'demo') return 'demo';
    if (config?.environment?.toLowerCase().includes('csv')) return 'csv';
    if (config?.mode === 'demo') return 'demo';
    return 'sample';
  }, [config, configError, configLoading]);

  const maxReachablePage: WizardPage = useMemo(() => {
    if (currentResult && !currentResult.block_reason) return 4;
    if (running) return 3;
    return 2;
  }, [currentResult, running]);

  const recordRecentRun = useCallback((res: BackendRunResult, prior: BackendRunResult | null) => {
    if (!res.run_id || res.block_reason) return;
    const stored: StoredRun = {
      id: res.run_id,
      botName: res.bot_name ?? getBotMeta(res.bot_id ?? '').name,
      scenarioTitle: getScenarioTitle(res.scenario_id ?? res.fault),
      verdict: res.verdict,
      ordersFound: res.orders_found,
      result: res,
      beforeRun: prior,
    };
    setRecentRuns((prev) => [stored, ...prev.filter((r) => r.id !== stored.id)].slice(0, 10));
  }, []);

  const executeRun = useCallback(async () => {
    if (validSize === null) return;
    const activeBotId = selectedBotId || uploadedBots[0]?.id || 'blind_retry';
    if (!selectedBotId) setSelectedBotId(activeBotId);
    setRunning(true);
    setRunError(null);
    setBlockReason(null);
    setBeforeRun(null);
    setRetestError(null);
    setFixRejected(false);
    setIsRetestReplay(false);

    try {
      const uploadedMeta = uploadedCache[activeBotId] ?? uploadedBots.find((b) => b.id === activeBotId);
      const res = await runTestApi({
        bot_id: activeBotId,
        symbol: selectedSymbol,
        size: validSize,
        fault: selectedFault,
        side: selectedSide,
        ...(uploadedMeta?.code ? { bot_name: uploadedMeta.name, bot_code: uploadedMeta.code } : {}),
      });

      if (res.checks) {
        setBackendChecks(res.checks);
      }
      if (res.block_reason) {
        setBlockReason(res.block_reason);
        setRunning(false);
        return; // Stay on Page 2 when blocked
      }

      setCurrentResult(res);
      recordRecentRun(res, null);
      setResultTab(res.verdict === 'FAIL' ? 'fix' : 'delta_cares');
      setAutoPlayTrigger((n) => n + 1);
      navigateTo(3);
    } catch (err) {
      setRunError(
        err instanceof Error
          ? err.message
          : 'Could not reach the backend to run the test.',
      );
    } finally {
      setRunning(false);
    }
  }, [navigateTo, recordRecentRun, selectedBotId, selectedFault, selectedSide, selectedSymbol, uploadedBots, uploadedCache, validSize]);

  const handleApproveFix = async (runId: string, policy: string) => {
    if (!currentResult) return;
    setRetesting(true);
    setRetestError(null);
    const originalRun = currentResult;

    try {
      const retestRes = await approveFixApi({
        run_id: runId,
        policy,
        bot_id: originalRun.bot_id,
        bot_name: originalRun.bot_name,
        bot_code: originalRun.source?.code,
        symbol: originalRun.instrument ?? selectedSymbol,
        size: validSize ?? 1,
        fault: originalRun.scenario_id ?? originalRun.fault ?? selectedFault,
        side: selectedSide,
        fix_code: originalRun.ai?.suggested_fix?.suggested_code ?? undefined,
      });
      setBeforeRun(originalRun);
      setCurrentResult(retestRes);
      recordRecentRun(retestRes, originalRun);
      setResultTab('before_after');
      setIsRetestReplay(true);
      setAutoPlayTrigger((n) => n + 1);
      navigateTo(3);
    } catch (err) {
      setRetestError(
        err instanceof Error ? err.message : 'Could not run the retest.',
      );
    } finally {
      setRetesting(false);
    }
  };

  const handleReplayComplete = useCallback(() => {
    if (!isRetestReplay) return;
    setIsRetestReplay(false);
    setResultTab('before_after');
    setDirection(1);
    setCurrentPage(4);
  }, [isRetestReplay]);

  const handleBotUploaded = (record: UploadedBotRecord, details: BotDetailsResponse) => {
    setUploadedBots((prev) => [record, ...prev.filter((b) => b.id !== record.id)]);
    setUploadedCache((prev) => ({ ...prev, [details.id]: details }));
    setSelectedBotId(details.id);
    setBackendChecks(null);
  };

  const handleDeleteUploaded = (id: string) => {
    void deleteUploadedBotApi(id).catch(() => undefined);
    const remaining = uploadedBots.filter((b) => b.id !== id);
    setUploadedBots(remaining);
    setUploadedCache((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
    if (selectedBotId === id) {
      setSelectedBotId(currentPage === 1 ? (remaining[0]?.id ?? '') : (remaining[0]?.id ?? 'blind_retry'));
    }
  };

  const handleSelectRecent = (runId: string) => {
    const found = recentRuns.find((r) => r.id === runId);
    if (!found) return;
    setBeforeRun(found.beforeRun);
    setCurrentResult(found.result);
    setIsRetestReplay(false);
    setFixRejected(false);
    setRetestError(null);
    setResultTab(found.beforeRun ? 'before_after' : found.result.verdict === 'FAIL' ? 'fix' : 'delta_cares');
    navigateTo(4);
  };

  const pageVariants = prefersReducedMotion
    ? {
        initial: { opacity: 1, x: 0 },
        animate: { opacity: 1, x: 0 },
        exit: { opacity: 1, x: 0 },
      }
    : {
        initial: (dir: number) => ({ opacity: 0, x: dir > 0 ? 18 : -18 }),
        animate: { opacity: 1, x: 0 },
        exit: (dir: number) => ({ opacity: 0, x: dir > 0 ? -18 : 18 }),
      };

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="flex h-dvh flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
      >
        <TopBar
          currentPage={currentPage}
          maxReachablePage={maxReachablePage}
          onSelectPage={navigateTo}
          connectionMode={connectionMode}
          priceSymbol={selectedSymbol || 'BTCUSD'}
          livePrice={livePrice}
          priceError={priceError}
          aiConfigured={Boolean(config?.ai_configured)}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          recentRuns={recentRuns}
          onSelectRecentRun={handleSelectRecent}
        />

        {/* Backend offline banner if initial load failed */}
        {configError && !isFrontendMockMode() && (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-[13.5px]"
            style={{
              backgroundColor: 'var(--fail-soft)',
              borderColor: 'var(--fail-border)',
              color: 'var(--text)',
            }}
          >
            <span>
              <strong style={{ color: 'var(--fail-text)' }}>Backend unreachable: </strong>
              {configError}. Check that the FastAPI server is running.
            </span>
            <MotionButton variant="secondary" onClick={loadConfig}>
              <span className="inline-flex items-center gap-1.5">
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </span>
            </MotionButton>
          </div>
        )}

        {/* Fixed-height main wizard stage */}
        <main className="relative min-h-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" custom={direction}>
            <motion.div
              key={currentPage}
              custom={direction}
              variants={pageVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="h-full overflow-hidden"
            >
              {currentPage === 1 && (
                <PageBot
                  isNarrow={isNarrow}
                  bots={config?.bots ?? []}
                  uploadedBots={uploadedBots}
                  selectedBotId={selectedBotId}
                  onSelectBot={(id) => {
                    setSelectedBotId(id);
                    setBackendChecks(null);
                  }}
                  onBotUploaded={handleBotUploaded}
                  onDeleteUploadedBot={handleDeleteUploaded}
                  onProceedToScenario={() => navigateTo(2)}
                  botDetails={botDetails}
                  loadingBot={loadingBot}
                  findings={findings}
                  scanLimits={scanLimits}
                  savedLayout={botLayout}
                  onLayoutChange={setBotLayout}
                />
              )}

              {currentPage === 2 && (
                <PageScenario
                  isNarrow={isNarrow}
                  bots={config?.bots ?? []}
                  uploadedBots={uploadedBots}
                  selectedBotId={selectedBotId}
                  onSelectBot={(id) => {
                    setSelectedBotId(id);
                    setBackendChecks(null);
                    setBlockReason(null);
                    setRunError(null);
                  }}
                  selectedFault={selectedFault}
                  onSelectFault={(f) => {
                    setSelectedFault(f);
                    setBlockReason(null);
                    setRunError(null);
                  }}
                  recommendedTests={recommendedTests}
                  contracts={
                    config?.contracts ?? [
                      { symbol: 'BTCUSD', contract_value: 0.001, tick_size: 0.5 },
                    ]
                  }
                  selectedSymbol={selectedSymbol}
                  onSelectSymbol={(sym) => {
                    setSelectedSymbol(sym);
                    setBackendChecks(null);
                    setBlockReason(null);
                  }}
                  selectedSide={selectedSide}
                  onSelectSide={(side) => {
                    setSelectedSide(side);
                    setBackendChecks(null);
                    setBlockReason(null);
                  }}
                  sizeInput={sizeInput}
                  onChangeSize={(val) => {
                    setSizeInput(val);
                    setBackendChecks(null);
                    setBlockReason(null);
                  }}
                  maxSize={maxSize}
                  sizeError={sizeError}
                  backendChecks={backendChecks}
                  blockReason={blockReason}
                  runError={runError}
                  savedLayout={scenarioLayout}
                  onLayoutChange={setScenarioLayout}
                />
              )}

              {currentPage === 3 && (
                <PageTestRun
                  isNarrow={isNarrow}
                  run={currentResult}
                  running={running || retesting}
                  isRetestReplay={isRetestReplay}
                  autoPlayTrigger={autoPlayTrigger}
                  selectedBotCode={botDetails?.code ?? ''}
                  selectedBotRiskyLines={botDetails?.risky_lines ?? []}
                  selectedSize={validSize ?? 1}
                  onRunAgain={executeRun}
                  onSeeResult={() => {
                    setIsRetestReplay(false);
                    navigateTo(4);
                  }}
                  onReplayComplete={handleReplayComplete}
                  savedVerticalLayout={traceVertLayout}
                  onVerticalLayoutChange={setTraceVertLayout}
                  savedHorizontalLayout={traceHorizLayout}
                  onHorizontalLayoutChange={setTraceHorizLayout}
                />
              )}

              {currentPage === 4 && currentResult && (
                <PageResultFix
                  isNarrow={isNarrow}
                  result={currentResult}
                  beforeRun={beforeRun}
                  contract={selectedContract}
                  livePrice={livePrice}
                  dataSource={
                    connectionMode === 'csv'
                      ? 'csv'
                      : connectionMode === 'demo'
                        ? 'demo'
                        : 'mock'
                  }
                  activeRightTab={resultTab}
                  onChangeRightTab={setResultTab}
                  retesting={retesting}
                  retestError={retestError}
                  fixRejected={fixRejected}
                  onApproveFix={handleApproveFix}
                  onRejectFix={() => setFixRejected(true)}
                  savedLayout={resultLayout}
                  onLayoutChange={setResultLayout}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>

        {/* Wizard footer bar */}
        <footer
          className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-2.5 sm:px-5"
          style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div>
            {currentPage > 1 && (
              <MotionButton
                variant="secondary"
                onClick={() => navigateTo((currentPage - 1) as WizardPage)}
              >
                <span className="inline-flex items-center gap-1.5">
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Back</span>
                </span>
              </MotionButton>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {currentPage === 1 && (
              <MotionButton variant="primary" hasArrow onClick={() => navigateTo(2)}>
                Choose what to test
              </MotionButton>
            )}

            {currentPage === 2 && (
              <MotionButton
                variant="primary"
                loading={running}
                disabled={Boolean(sizeError) || (Boolean(configError) && !isFrontendMockMode())}
                onClick={executeRun}
              >
                <span className="inline-flex items-center gap-1.5">
                  {!running && <Play className="h-4 w-4" aria-hidden="true" />}
                  <span>{running ? 'Running test...' : 'Run test'}</span>
                </span>
              </MotionButton>
            )}

            {currentPage === 3 && (
              <MotionButton
                variant="primary"
                hasArrow
                disabled={running || !currentResult}
                onClick={() => {
                  setIsRetestReplay(false);
                  navigateTo(4);
                }}
              >
                See result and fix
              </MotionButton>
            )}

            {currentPage === 4 && (
              <>
                <MotionButton variant="secondary" loading={running} onClick={executeRun}>
                  <span className="inline-flex items-center gap-1.5">
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Run again</span>
                  </span>
                </MotionButton>
                <MotionButton variant="primary" hasArrow onClick={() => navigateTo(1)}>
                  Test another bot
                </MotionButton>
              </>
            )}
          </div>
        </footer>
      </div>
    </MotionConfig>
  );
}

export default App;
