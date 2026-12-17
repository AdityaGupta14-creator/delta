export type ResultStatus = 'PASS' | 'FAIL' | "CAN'T CHECK";
export type BackendVerdict = 'PASS' | 'FAIL' | 'CANT_CHECK';

export interface BotSummary {
  id: string;
  name: string;
  version?: string;
  uploaded?: boolean;
}

export interface ContractConfig {
  symbol: string;
  contract_value: number;
  tick_size: number;
}

export interface FaultOption {
  id: string;
  name: string;
}

export interface ScenarioSpec {
  id: string;
  name: string;
  description: string;
  pass_rule: string;
  fail_rule: string;
}

export interface ConfigResponse {
  mode: 'mock' | 'demo';
  data_source?: 'demo' | 'csv' | 'mock';
  environment: string;
  ai_configured: boolean;
  max_size: number;
  bots: BotSummary[];
  faults: FaultOption[];
  scenarios: ScenarioSpec[];
  contracts: ContractConfig[];
}

export interface PriceResponse {
  symbol: string;
  mark_price: number;
}

export interface AstFinding {
  rule: string;
  rule_id?: string;
  severity?: 'critical' | 'high' | 'medium';
  function?: string;
  line: number;
  end_line?: number;
  message: string;
  evidence?: string;
  suggested_fix?: string;
  suggested_tests: string[];
  code_snippet?: string;
}

export interface AnalyzeResponse {
  bot_id: string;
  findings: AstFinding[];
  recommended_tests: string[];
  risky_lines: [number, number][];
  limits: string;
}

export interface BotDetailsResponse {
  id: string;
  name: string;
  version: string;
  kind: string;
  parent_id?: string | null;
  code: string;
  entry_function?: string | null;
  adapter_mode?: 'gateway' | 'delta_rest';
  line_count?: number;
  risky_lines: [number, number][];
  findings: AstFinding[];
  recommended_tests: string[];
  limits?: string;
}

export interface PrecheckItem {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'warn';
  detail: string;
}

export interface EventExchangeState {
  orders_on_exchange: number;
  bot_status: string;
}

export interface BackendEvent {
  id: string;
  ts: string;
  wall_ts?: string;
  offset_ms: number;
  duration_ms: number;
  phase: 'before' | 'execution' | 'after';
  category: 'normal' | 'exchange_ok' | 'injected_fault' | 'retry' | 'bug' | 'verification';
  label: string;
  name?: string;
  status: 'ok' | 'warn' | 'bad' | 'info';
  source_line?: number | null;
  source_function?: string | null;
  state_before?: EventExchangeState;
  state_after?: EventExchangeState;
  snapshot: Record<string, unknown>;
  details: Record<string, unknown>;
}

export interface BackendRequestRecord {
  name: string;
  method: string;
  path: string;
  status: number | string | null;
  duration_ms: number;
  start_ms: number;
  note?: string;
}

export interface BackendApiLog {
  id: string;
  event_id: string;
  endpoint: string;
  method: string;
  status_code: number | null;
  duration_ms: number;
  offset_ms: number;
  size_bytes: number;
  injected_fault: string | null;
  delayed_ms: number;
  dropped: boolean;
  request_payload: unknown;
  response_payload: unknown;
}

export interface BackendConsoleLog {
  id: string;
  event_id: string | null;
  offset_ms: number;
  level: 'log' | 'warn' | 'error';
  message: string;
}

export interface BackendErrorRecord {
  id: string;
  event_id: string | null;
  severity: 'critical' | 'high' | 'medium';
  title: string;
  message: string;
  file: string;
  function: string;
  line: number;
  rule_id: string;
}

export interface BackendOrder {
  id: string | number;
  client_order_id: string | null;
  side: string;
  size: number;
  price: number | string | null;
  order_type?: string;
  state: string;
  time: string;
  duplicate: boolean;
}

export interface CodeChangeItem {
  id: string;
  title: string;
  what_was_wrong: string;
  why_changed: string;
  scenario: string;
}

export interface RawEvidenceOrder extends BackendOrder {
  source?: string;
  reduce_only?: boolean;
  reason?: string;
}

export interface RawEvidence {
  data_source: 'demo' | 'csv' | 'mock' | string;
  run_id: string;
  symbol: string;
  expected_side: string;
  open_count?: number;
  history_count?: number;
  raw_orders: RawEvidenceOrder[];
  counted_orders: RawEvidenceOrder[];
  excluded_orders: RawEvidenceOrder[];
  error?: string;
}

export interface BackendAiInfo {
  available: boolean;
  test_reason: string;
  risk_found: string;
  explanation: string;
  suggested_fix: {
    policy: string;
    is_replacement?: boolean;
    replacement_name?: string;
    validated?: boolean;
    no_safe_fix?: boolean;
    manual_guidance?: string[];
    diff: string;
    suggested_code?: string | null;
    changes?: CodeChangeItem[];
    explanation: string;
  } | null;
}

export interface BackendRunResult {
  run_id: string | null;
  block_reason: string | null;
  checks?: PrecheckItem[];
  scenario_id?: string;
  scenario_name?: string;
  bot_id?: string;
  bot_name?: string;
  bot_version?: string;
  bot_b_id?: string | null;
  applied_policy?: string;
  original_bot_id?: string;
  instrument?: string;
  environment?: string;
  duration_ms?: number;
  fault?: string;
  verdict: BackendVerdict | null;
  reason?: string;
  summary?: string;
  warnings?: string[];
  orders_found: number | null;
  expected_orders: number;
  events: BackendEvent[];
  api_logs: BackendApiLog[];
  requests?: BackendRequestRecord[];
  console_logs: BackendConsoleLog[];
  errors: BackendErrorRecord[];
  orders: BackendOrder[];
  raw_evidence?: RawEvidence;
  findings: AstFinding[];
  source?: {
    filename: string;
    code: string;
    risky_lines: [number, number][];
  };
  verification?: {
    scenario_id: string;
    run_id: string;
    original_order_count: number;
    final_order_count: number | null;
    retry_count: number;
    alerts_generated: number;
    relevant_event_ids: string[];
    reason: string;
  };
  ai: BackendAiInfo | null;
}

export interface UploadedBotRecord {
  id: string;
  name: string;
  code: string;
  sourceKind?: 'file' | 'paste';
  fileName?: string;
  entry_function?: string | null;
  adapter_mode?: 'gateway' | 'delta_rest';
  line_count?: number;
}
