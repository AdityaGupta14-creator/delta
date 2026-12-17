import React, { useRef, useState } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import type { Layout, PanelImperativeHandle } from 'react-resizable-panels';
import {
  ArrowRight,
  CheckCircle2,
  Code2,
  FileCode,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AstFinding,
  BotDetailsResponse,
  BotSummary,
  UploadedBotRecord,
} from '../lib/types';
import { formatRuleFinding } from '../lib/botCatalog';
import { uploadBot } from '../lib/api';
import { CodeViewer } from './CodeViewer';
import { MotionButton } from './MotionButton';
import { ResizableHandle } from './ResizableHandle';

interface PageBotProps {
  isNarrow: boolean;
  bots: BotSummary[];
  uploadedBots: UploadedBotRecord[];
  selectedBotId: string;
  onSelectBot: (id: string) => void;
  onBotUploaded: (bot: UploadedBotRecord, details: BotDetailsResponse) => void;
  onDeleteUploadedBot: (id: string) => void;
  onProceedToScenario: () => void;
  botDetails: BotDetailsResponse | null;
  loadingBot: boolean;
  findings: AstFinding[];
  scanLimits: string | null;
  savedLayout: Layout | undefined;
  onLayoutChange: (layout: Layout) => void;
}

interface UploadConfirmation {
  botId: string;
  name: string;
  sourceKind: 'file' | 'paste';
  fileName?: string;
  lineCount: number;
  entryFunction: string | null;
  adapterMode: 'gateway' | 'delta_rest';
  findingsCount: number;
}

export const PageBot: React.FC<PageBotProps> = ({
  isNarrow,
  bots,
  uploadedBots,
  selectedBotId,
  onSelectBot,
  onBotUploaded,
  onDeleteUploadedBot,
  onProceedToScenario,
  botDetails,
  loadingBot,
  findings,
  scanLimits,
  savedLayout,
  onLayoutChange,
}) => {
  const leftPanelRef = useRef<PanelImperativeHandle | null>(null);
  const rightPanelRef = useRef<PanelImperativeHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [mobileTab, setMobileTab] = useState<'bots' | 'code'>('bots');

  // Upload card state (paste first so user can paste -> Upload immediately)
  const [uploadMode, setUploadMode] = useState<'file' | 'paste'>('paste');
  const [uploadName, setUploadName] = useState('');
  const [uploadCode, setUploadCode] = useState('');
  const [attachedFileName, setAttachedFileName] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<'idle' | 'success' | 'error'>('idle');
  const [confirmation, setConfirmation] = useState<UploadConfirmation | null>(null);

  // Keep bots prop referenced for backwards-compatible signature; Page 1 only lists user-uploaded code
  void bots;

  const handleFileSelected = async (file: File) => {
    setUploadError(null);
    if (!file.name.endsWith('.py')) {
      setUploadError('Please pick a Python (.py) file.');
      return;
    }
    const text = await file.text();
    setUploadCode(text);
    setAttachedFileName(file.name);
    if (!uploadName.trim()) {
      setUploadName(file.name.replace(/\.py$/i, ''));
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleFileSelected(file);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    if (!uploadCode.trim()) {
      setUploadError(
        uploadMode === 'file'
          ? 'Drop or choose a .py file first, or switch to "Paste code".'
          : 'Paste your Python bot code first.',
      );
      return;
    }
    const currentSourceKind: 'file' | 'paste' =
      uploadMode === 'file' && attachedFileName ? 'file' : 'paste';
    const currentFileName = attachedFileName ?? undefined;
    const finalName = (uploadName.trim() || 'Uploaded bot').slice(0, 48);
    setUploading(true);
    try {
      const details = await uploadBot(finalName, uploadCode);
      const lineCount = details.line_count ?? uploadCode.split(/\r?\n/).length;
      const entryFn = details.entry_function ?? null;
      const adapterMode = details.adapter_mode ?? 'gateway';
      onBotUploaded(
        {
          id: details.id,
          name: details.name || finalName,
          code: uploadCode,
          sourceKind: currentSourceKind,
          fileName: currentFileName,
          entry_function: entryFn,
          adapter_mode: adapterMode,
          line_count: lineCount,
        },
        details,
      );
      setConfirmation({
        botId: details.id,
        name: details.name || finalName,
        sourceKind: currentSourceKind,
        fileName: currentFileName,
        lineCount,
        entryFunction: entryFn,
        adapterMode,
        findingsCount: details.findings?.length ?? 0,
      });
      setUploadName('');
      setUploadCode('');
      setAttachedFileName(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setUploadFeedback('success');
      window.setTimeout(() => setUploadFeedback('idle'), 1400);
      if (isNarrow) setMobileTab('code');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not upload bot.');
      setUploadFeedback('error');
      window.setTimeout(() => setUploadFeedback('idle'), 1600);
    } finally {
      setUploading(false);
    }
  };

  const toggleLeftPanel = () => {
    if (!leftPanelRef.current) return;
    if (leftPanelRef.current.isCollapsed()) {
      leftPanelRef.current.expand();
    } else {
      leftPanelRef.current.collapse();
    }
  };

  const toggleRightPanel = () => {
    if (!rightPanelRef.current) return;
    if (rightPanelRef.current.isCollapsed()) {
      rightPanelRef.current.expand();
    } else {
      rightPanelRef.current.collapse();
    }
  };

  const leftContent = (
    <div className="flex h-full flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div
        className="flex shrink-0 items-center justify-between border-b px-4 py-2.5"
        style={{ backgroundColor: 'var(--surface-elevated)', borderColor: 'var(--border)' }}
      >
        <div>
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text)' }}>
            Add bot code
          </h2>
          <p className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
            Paste code or choose a .py file, then click Upload to analyze it
          </p>
        </div>
        {!isNarrow && (
          <button
            type="button"
            onClick={toggleLeftPanel}
            className="rounded-md p-1.5 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title="Collapse code upload panel"
            aria-label="Collapse code upload panel"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {/* Paste code or upload .py file FIRST on top left */}
        <form
          onSubmit={handleUploadSubmit}
          className="rounded-xl border p-3.5"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Upload className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <h3 className="text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
                Your Python bot
              </h3>
            </div>

            <div
              className="inline-flex rounded-lg border p-0.5 text-[12.5px]"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
              }}
              role="tablist"
              aria-label="Bot input method"
            >
              {(
                [
                  { id: 'paste', label: 'Paste code' },
                  { id: 'file', label: 'Upload .py file' },
                ] as const
              ).map((tab) => {
                const active = uploadMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setUploadMode(tab.id);
                      setUploadError(null);
                    }}
                    className="rounded-md px-2.5 py-1 font-medium transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                      color: active ? 'var(--text)' : 'var(--text-muted)',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {uploadMode === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className="mt-2.5 rounded-lg border border-dashed p-3.5 text-center transition-colors"
              style={{
                backgroundColor: dragActive ? 'var(--accent-soft)' : 'var(--surface)',
                borderColor: dragActive ? 'var(--accent)' : 'var(--border-strong)',
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".py"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFileSelected(file);
                }}
              />
              <p className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {uploadCode ? (
                  <>
                    File attached:{' '}
                    <span className="font-semibold" style={{ color: 'var(--text)' }}>
                      {attachedFileName ?? 'script.py'}
                    </span>{' '}
                    ({uploadCode.split(/\r?\n/).length} lines) — click Upload to confirm
                  </>
                ) : (
                  'Drop a .py file here or pick one from your computer.'
                )}
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-2 rounded-md border px-3 py-1 text-[13px] font-medium"
                style={{
                  backgroundColor: 'var(--surface-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text)',
                }}
              >
                Choose .py file
              </button>
            </div>
          ) : (
            <div className="mt-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <label htmlFor="paste-bot-code" style={{ color: 'var(--text-muted)' }}>
                  Supports <span className="font-code">(gw, symbol, size)</span> or Delta REST{' '}
                  <span className="font-code">run(api, ...)</span>
                  {uploadCode.trim() ? ` · ${uploadCode.split(/\r?\n/).length} lines ready` : ''}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setUploadCode(
                      [
                        'def my_bot(gw, symbol, size):',
                        '    try:',
                        '        return gw.place(symbol, size)',
                        '    except TimeoutError:',
                        '        return gw.place(symbol, size)',
                      ].join('\n'),
                    );
                    if (!uploadName.trim()) setUploadName('My custom bot');
                    setUploadError(null);
                  }}
                  className="font-medium underline-offset-2 hover:underline"
                  style={{ color: 'var(--accent)' }}
                >
                  Insert starter template
                </button>
              </div>
              <textarea
                id="paste-bot-code"
                rows={9}
                value={uploadCode}
                onChange={(e) => {
                  setUploadCode(e.target.value);
                  setAttachedFileName(null);
                  if (uploadError) setUploadError(null);
                }}
                placeholder={[
                  'Paste your Python trading bot here, then click Upload...',
                  '',
                  'def run(api, qty_btc, limit_price, stop_price, signal_id, sleep):',
                  '    ...',
                ].join('\n')}
                spellCheck={false}
                className="font-code w-full rounded-lg border p-2.5 text-[12.5px] leading-5"
                style={{
                  backgroundColor: 'var(--surface-code)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text)',
                }}
              />
            </div>
          )}

          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
            <label htmlFor="upload-bot-name" className="sr-only">
              Bot name
            </label>
            <input
              id="upload-bot-name"
              type="text"
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              placeholder="Bot name (optional)"
              className="min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-[13.5px]"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text)',
              }}
            />
            <MotionButton
              type="submit"
              variant="primary"
              loading={uploading}
              feedback={uploadFeedback}
            >
              Upload
            </MotionButton>
          </div>

          {uploadError && (
            <p className="mt-2 text-[13px]" style={{ color: 'var(--fail-text)' }}>
              {uploadError}
            </p>
          )}

          {confirmation && uploadedBots.some((b) => b.id === confirmation.botId) && (
            <div
              role="status"
              aria-live="polite"
              className="mt-3 rounded-lg border p-3"
              style={{
                backgroundColor: 'var(--pass-soft)',
                borderColor: 'var(--pass-border)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0"
                    style={{ color: 'var(--pass-text)' }}
                    aria-hidden="true"
                  />
                  <div className="space-y-1 text-[13px]">
                    <p className="font-semibold" style={{ color: 'var(--pass-text)' }}>
                      {confirmation.sourceKind === 'file' && confirmation.fileName
                        ? `Code accepted — ${confirmation.fileName} uploaded`
                        : `Code accepted — ${confirmation.name} uploaded`}
                    </p>
                    <p style={{ color: 'var(--text)' }}>
                      {confirmation.lineCount} lines ·{' '}
                      {confirmation.entryFunction ? (
                        <>
                          Entry <span className="font-code">{confirmation.entryFunction}()</span> (
                          {confirmation.adapterMode === 'delta_rest' ? 'Delta REST adapter' : 'Gateway'})
                        </>
                      ) : (
                        'Validated for sandbox'
                      )}{' '}
                      ·{' '}
                      {confirmation.findingsCount === 0
                        ? '0 scan warnings'
                        : `${confirmation.findingsCount} code-scan finding${confirmation.findingsCount === 1 ? '' : 's'}`}
                    </p>
                  </div>
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="font-code text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  ID: {confirmation.botId}
                </span>
                <button
                  type="button"
                  onClick={onProceedToScenario}
                  className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-semibold"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: '#0b0e14',
                  }}
                >
                  <span>Choose what to test</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </form>

        {/* Uploaded bots only (sample bots can be chosen after clicking "Choose what to test") */}
        {uploadedBots.length > 0 && (
          <div className="space-y-2 pt-1">
            <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Uploaded bots ({uploadedBots.length})
            </div>
            {uploadedBots.map((bot) => {
              const selected = bot.id === selectedBotId;
              return (
                <div
                  key={bot.id}
                  className="flex items-center justify-between gap-2 rounded-xl border p-3 transition-colors"
                  style={{
                    backgroundColor: selected ? 'var(--accent-soft)' : 'var(--surface-elevated)',
                    borderColor: selected ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectBot(bot.id);
                      if (isNarrow) setMobileTab('code');
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-semibold" style={{ color: 'var(--text)' }}>
                        {bot.name}
                      </span>
                      <span
                        className="shrink-0 rounded-full border px-2 py-0.5 text-[11.5px] font-medium"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent)',
                        }}
                      >
                        {selected ? 'Active' : 'Uploaded'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                      {bot.line_count ? `${bot.line_count} lines` : 'Custom Python bot'}
                      {bot.entry_function ? ` · ${bot.entry_function}()` : ''}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmation?.botId === bot.id) setConfirmation(null);
                      onDeleteUploadedBot(bot.id);
                    }}
                    className="shrink-0 rounded-lg border p-2 transition-colors hover:opacity-80"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                      color: 'var(--fail-text)',
                    }}
                    aria-label={`Delete ${bot.name}`}
                    title={`Delete ${bot.name}`}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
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
              onClick={toggleLeftPanel}
              className="rounded-md border px-2 py-1 text-[12.5px] font-medium"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
              title="Expand code upload panel"
            >
              <PanelLeftOpen className="inline h-3.5 w-3.5 mr-1" aria-hidden="true" />
              Upload
            </button>
          )}
          <FileCode className="h-4 w-4" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
          <span className="text-[14.5px] font-semibold" style={{ color: 'var(--text)' }}>
            {selectedBotId && botDetails ? botDetails.name : 'Code & analysis'}
          </span>
          {selectedBotId && (botDetails?.risky_lines?.length ?? 0) > 0 && (
            <span
              className="rounded-full border px-2.5 py-0.5 text-[12px] font-medium"
              style={{
                backgroundColor: 'var(--fail-soft)',
                borderColor: 'var(--fail-border)',
                color: 'var(--fail-text)',
              }}
            >
              Risky lines highlighted
            </span>
          )}
        </div>
        {!isNarrow && (
          <button
            type="button"
            onClick={toggleRightPanel}
            className="rounded-md p-1.5 hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
            title="Collapse code viewer"
            aria-label="Collapse code viewer"
          >
            <PanelRightClose className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Vertical split inside right pane: Code Viewer (top) + Code scan (bottom) */}
      {!selectedBotId && !loadingBot ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <Code2 className="h-9 w-9" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <h3 className="mt-3 text-[16px] font-semibold" style={{ color: 'var(--text)' }}>
            Paste or upload your Python bot first
          </h3>
          <p className="mt-1.5 max-w-md text-[14px]" style={{ color: 'var(--text-secondary)' }}>
            Paste your bot code on the top left (or pick a <span className="font-code">.py</span> file) and click{' '}
            <strong>Upload</strong>. Once accepted, your source lines and code-scan findings appear right here, and you can choose which scenario to test next.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-[3] overflow-hidden border-b" style={{ borderColor: 'var(--border)' }}>
            {loadingBot ? (
              <div className="p-4 text-[14px]" style={{ color: 'var(--text-muted)' }}>
                Loading bot source...
              </div>
            ) : (
              <CodeViewer
                code={botDetails?.code ?? ''}
                riskyLines={botDetails?.risky_lines ?? []}
              />
            )}
          </div>

          <div className="min-h-0 flex-[2] overflow-y-auto p-4">
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <h3 className="text-[15px] font-semibold" style={{ color: 'var(--text)' }}>
                Code scan
              </h3>
            </div>

            {findings.length === 0 ? (
              <div
                className="mt-2.5 flex items-start gap-2 rounded-lg border p-3 text-[13.5px]"
                style={{
                  backgroundColor: 'var(--pass-soft)',
                  borderColor: 'var(--pass-border)',
                  color: 'var(--pass-text)',
                }}
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>No obvious retry or silent-failure bugs flagged in this bot.</span>
              </div>
            ) : (
              <ul className="mt-2.5 space-y-2">
                {findings.map((f, idx) => (
                  <li
                    key={`${f.rule}-${f.line}-${idx}`}
                    className="rounded-lg border px-3.5 py-2.5"
                    style={{
                      backgroundColor: 'var(--warn-soft)',
                      borderColor: 'var(--warn-border)',
                    }}
                  >
                    <div className="flex items-center gap-2 text-[12.5px] font-semibold" style={{ color: 'var(--warn-text)' }}>
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        Line <span className="font-mono-num">{f.line}</span>
                      </span>
                    </div>
                    <p className="mt-0.5 text-[13.5px]" style={{ color: 'var(--text)' }}>
                      {formatRuleFinding(f.rule, f.message)}
                    </p>
                  </li>
                ))}
              </ul>
            )}

            {scanLimits && (
              <p className="mt-3 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                {scanLimits.replace(/\bAST\b/g, 'code scan').replace(/\bStatic analysis\b/g, 'Code scan')}
              </p>
            )}
          </div>
        </div>
      )}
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
            onClick={() => setMobileTab('bots')}
            className="rounded-lg border px-3 py-1.5 text-[13.5px] font-medium"
            style={{
              backgroundColor: mobileTab === 'bots' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mobileTab === 'bots' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)',
            }}
          >
            Upload code
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('code')}
            className="rounded-lg border px-3 py-1.5 text-[13.5px] font-medium"
            style={{
              backgroundColor: mobileTab === 'code' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mobileTab === 'code' ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)',
            }}
          >
            Code & scan
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {mobileTab === 'bots' ? leftContent : rightContent}
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full overflow-hidden">
      {rightCollapsed && (
        <button
          type="button"
          onClick={toggleRightPanel}
          className="absolute right-3 top-2.5 z-20 inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[12.5px] font-medium"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Show code</span>
        </button>
      )}
      <Group
        orientation="horizontal"
        defaultLayout={savedLayout ?? { 'bot-left': 42, 'bot-right': 58 }}
        onLayoutChanged={onLayoutChange}
        className="h-full"
      >
        <Panel
          id="bot-left"
          panelRef={leftPanelRef}
          defaultSize="42%"
          minSize="24%"
          collapsible
          collapsedSize="0%"
          onResize={(size) => setLeftCollapsed(size.asPercentage === 0)}
        >
          {leftContent}
        </Panel>
        <ResizableHandle direction="horizontal" label="Resize bot library and code panel" />
        <Panel
          id="bot-right"
          panelRef={rightPanelRef}
          defaultSize="58%"
          minSize="30%"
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
