import type {
  BotVersion,
  ComparisonResult,
  ConfigResponse,
  PriceResponse,
  TestRun,
} from '../types/api';
import {
  mockApproveFix,
  mockCompare,
  mockFetchBot,
  mockFetchConfig,
  mockFetchPrice,
  mockRunTest,
  mockUploadBot,
} from './mock';

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

export function isMockMode(): boolean {
  return Boolean(import.meta.env.DEV && import.meta.env.VITE_MOCK === 'true');
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  let response: Response;

  try {
    response = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Network error';
    throw new ApiError(
      `Could not reach backend at ${url || path} (${reason}). Make sure uvicorn is running on port 8000.`,
      0,
    );
  }

  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const detail =
      parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>).detail ??
          (parsed as Record<string, unknown>).message ??
          (parsed as Record<string, unknown>).error
        : null;
    const msg =
      typeof detail === 'string' && detail.trim()
        ? detail
        : `Backend returned HTTP ${response.status} for ${path}.`;
    throw new ApiError(msg, response.status);
  }

  if (parsed === null) {
    throw new ApiError(`Invalid JSON returned from ${path}.`, response.status);
  }

  return parsed as T;
}

export async function fetchConfig(signal?: AbortSignal): Promise<ConfigResponse> {
  if (isMockMode()) return mockFetchConfig();
  return requestJson<ConfigResponse>('/api/config', { method: 'GET', signal });
}

export async function fetchPrice(symbol: string, signal?: AbortSignal): Promise<PriceResponse> {
  if (isMockMode()) return mockFetchPrice(symbol);
  return requestJson<PriceResponse>(`/api/price/${encodeURIComponent(symbol)}`, {
    method: 'GET',
    signal,
  });
}

export async function fetchBotDetails(botId: string, signal?: AbortSignal): Promise<BotVersion> {
  if (isMockMode()) return mockFetchBot(botId);
  return requestJson<BotVersion>(`/api/bot/${encodeURIComponent(botId)}`, {
    method: 'GET',
    signal,
  });
}

export async function uploadPythonBot(name: string, code: string): Promise<BotVersion> {
  if (isMockMode()) return mockUploadBot(name, code);
  return requestJson<BotVersion>('/api/bots/upload', {
    method: 'POST',
    body: JSON.stringify({ name, code }),
  });
}

export async function runPreflightTest(
  payload: { bot_id: string; symbol: string; size: number; fault: string },
  signal?: AbortSignal,
): Promise<TestRun> {
  if (isMockMode()) return mockRunTest(payload.bot_id, payload.symbol, payload.size, payload.fault);
  return requestJson<TestRun>('/api/run', {
    method: 'POST',
    body: JSON.stringify(payload),
    signal,
  });
}

export async function approveFixAndRetest(
  payload: { run_id: string; policy: string; symbol?: string; size?: number; fault?: string },
  signal?: AbortSignal,
): Promise<TestRun> {
  if (isMockMode()) {
    return mockApproveFix(
      payload.run_id,
      payload.symbol ?? 'BTCUSD',
      payload.size ?? 1,
      payload.fault ?? 'reply_lost',
    );
  }
  return requestJson<TestRun>('/api/approve-fix', {
    method: 'POST',
    body: JSON.stringify({ run_id: payload.run_id, policy: payload.policy }),
    signal,
  });
}

export async function runBotComparison(payload: {
  bot_a_id: string;
  bot_b_id?: string | null;
  symbol: string;
  size: number;
  scenario_ids?: string[];
}): Promise<ComparisonResult> {
  if (isMockMode()) {
    return mockCompare(payload.bot_a_id, payload.symbol, payload.size);
  }
  return requestJson<ComparisonResult>('/api/compare', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
