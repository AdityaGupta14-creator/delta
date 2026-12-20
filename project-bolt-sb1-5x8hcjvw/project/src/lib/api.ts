import type {
  AnalyzeResponse,
  BackendRunResult,
  BotDetailsResponse,
  ConfigResponse,
  PriceResponse,
} from './types';
import {
  getSampleAnalyze,
  getSampleApproveFix,
  getSampleBotDetails,
  getSampleConfig,
  getSamplePrice,
  getSampleRun,
} from './mock';

const RAW_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';
const API_BASE = RAW_BASE.replace(/\/+$/, '');

export function isFrontendMockMode(): boolean {
  return String(import.meta.env.VITE_MOCK ?? '').toLowerCase() === 'true';
}

function buildUrl(path: string): string {
  return API_BASE ? `${API_BASE}${path}` : path;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(buildUrl(path), {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data && typeof data.detail === 'string') {
        message = data.detail;
      } else if (data && typeof data.message === 'string') {
        message = data.message;
      }
    } catch {
      const text = await res.text().catch(() => '');
      if (text) message = text;
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export function fetchConfig(signal?: AbortSignal): Promise<ConfigResponse> {
  if (isFrontendMockMode()) {
    return Promise.resolve(getSampleConfig());
  }
  return request<ConfigResponse>('/api/config', { signal });
}

export function fetchPrice(symbol: string, signal?: AbortSignal): Promise<PriceResponse> {
  if (isFrontendMockMode()) {
    return Promise.resolve(getSamplePrice(symbol));
  }
  return request<PriceResponse>(`/api/price/${encodeURIComponent(symbol)}`, { signal });
}

export function fetchBotDetails(botId: string, signal?: AbortSignal): Promise<BotDetailsResponse> {
  if (isFrontendMockMode()) {
    return Promise.resolve(getSampleBotDetails(botId));
  }
  return request<BotDetailsResponse>(`/api/bot/${encodeURIComponent(botId)}`, { signal });
}

export function analyzeBot(botId: string): Promise<AnalyzeResponse> {
  if (isFrontendMockMode()) {
    return Promise.resolve(getSampleAnalyze(botId));
  }
  return request<AnalyzeResponse>('/api/analyze', {
    method: 'POST',
    body: JSON.stringify({ bot_id: botId }),
  });
}

export function uploadBot(name: string, code: string): Promise<BotDetailsResponse> {
  if (isFrontendMockMode()) {
    const lineCount = code ? code.split(/\r?\n/).length : 0;
    return Promise.resolve({
      id: `upload-${Date.now()}`,
      name,
      version: 'Uploaded',
      kind: 'uploaded',
      code,
      entry_function: null,
      adapter_mode: 'gateway',
      line_count: lineCount,
      risky_lines: [],
      findings: [],
      recommended_tests: ['reply_lost'],
      limits: 'Sample data mode cannot parse custom Python code. Connect the backend to run a full code scan.',
    });
  }
  return request<BotDetailsResponse>('/api/bots/upload', {
    method: 'POST',
    body: JSON.stringify({ name, code }),
  });
}

export function deleteUploadedBotApi(botId: string): Promise<{ ok: boolean; deleted_id: string }> {
  if (isFrontendMockMode()) {
    return Promise.resolve({ ok: true, deleted_id: botId });
  }
  return request<{ ok: boolean; deleted_id: string }>(`/api/bots/${encodeURIComponent(botId)}`, {
    method: 'DELETE',
  });
}

function normalizeRunResult(res: BackendRunResult): BackendRunResult {
  const raw = res.verdict as string | null;
  if (raw === 'FAILED') {
    return { ...res, verdict: 'FAIL' };
  }
  if (raw === 'LUCKY') {
    const existing = Array.isArray(res.warnings) ? res.warnings : [];
    const luckyNote = 'Lucky pass: final order count matched, but risky code patterns remain.';
    const warnings = existing.includes(luckyNote) ? existing : [luckyNote, ...existing];
    return { ...res, verdict: 'PASS', warnings };
  }
  if (raw === 'SAFE') {
    return { ...res, verdict: 'PASS' };
  }
  return res;
}

export function runTestApi(
  payload: {
    bot_id: string;
    symbol: string;
    size: number;
    fault: string;
    side?: string;
    bot_name?: string;
    bot_code?: string;
  },
  signal?: AbortSignal,
): Promise<BackendRunResult> {
  if (isFrontendMockMode()) {
    return new Promise((resolve) => {
      setTimeout(() => resolve(getSampleRun(payload)), 450);
    });
  }
  return request<BackendRunResult>('/api/run', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  }).then(normalizeRunResult);
}

export function approveFixApi(
  payload: {
    run_id: string;
    policy: string;
    bot_id?: string;
    bot_name?: string;
    bot_code?: string;
    symbol?: string;
    size?: number;
    fault?: string;
    side?: string;
    fix_code?: string;
  },
  signal?: AbortSignal,
): Promise<BackendRunResult> {
  if (isFrontendMockMode()) {
    return new Promise((resolve) => {
      setTimeout(() => resolve(getSampleApproveFix(payload)), 450);
    });
  }
  return request<BackendRunResult>('/api/approve-fix', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  }).then(normalizeRunResult);
}
