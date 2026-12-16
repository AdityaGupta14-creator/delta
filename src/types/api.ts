export type Verdict = 'PASS' | 'FAIL' | 'CANT_CHECK';

export type ScenarioId =
  | 'reply_lost'
  | 'request_never_arrived'
  | 'exchange_cant_be_queried'
  | 'late_arrival'
  | 'rate_limited'
  | 'none'
  | 'auto';

export interface BotSummary {
  id: string;
  name: string;
  version?: string;
  uploaded?: boolean;
}

export interface BotVersion {
  id: string;
  name: string;
  version: string;
  kind: 'builtin' | 'uploaded' | 'bot_b' | 'builtin_fix';
  parent_id?: string | null;
  code: string;
  risky_lines: [number, number][];
  findings: AnalysisFinding[];
  recommended_scenario?: ScenarioId | string;
}

export interface ContractConfig {
  symbol: string;
  contract_value: number;
  tick_size: number;
}

export interface ScenarioDefinition {
  id: ScenarioId | string;
  name: string;
  description: string;
  pass_rule: string;
  fail_rule: string;
}

export interface FaultOption {
  id: string;
  name: string;
}

export interface ConfigResponse {
  mode: 'mock' | 'demo';
  environment?: string;
  ai_configured: boolean;
  max_size: number;
  bots: BotSummary[];
  faults: FaultOption[];
  scenarios?: ScenarioDefinition[];
  contracts: ContractConfig[];
}

export interface PriceResponse {
  symbol: string;
  mark_price: number;
}

export interface AnalysisFinding {
  rule_id: string;
  severity: 'critical' | 'high' | 'medium';
  function: string;
  line: number;
  end_line?: number;
  code_snippet: string;
  evidence: string;
  suggested_fix: string;
  related_scenario: string;
}

export interface EventSnapshot {
  kind:
    | 'setup'
    | 'order_request'
    | 'exchange_response'
    | 'injected_failure'
    | 'retry'
    | 'duplicate_order'
    | 'code_error'
    | 'verification'
    | 'alert'
    | 'log'
    | 'generic';
  summary?: string;
  instrument?: string;
  side?: string;
  quantity?: number;
  order_type?: string;
  client_order_id?: string;
  timestamp?: string;
  payload?: unknown;
  scenario?: string;
  why_injected?: string;
  intercepted?: string;
  expected_behaviour?: string;
  actual_behaviour?: string;
  original_order_id?: string | number;
  second_order_id?: string | number;
  original_order_status?: string;
  evidence?: string;
  related_lines?: [number, number][];
  source_code?: string;
  file?: string;
  function?: string;
  line?: number;
  original_code?: string;
  explanation?: string;
  verdict?: Verdict;
  data?: Record<string, unknown>;
}

export interface ExecutionEvent {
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
  snapshot: EventSnapshot;
  details: Record<string, unknown>;
}

export interface OrderRecord {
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

export interface ApiLog {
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

export interface ConsoleLog {
  id: string;
  event_id: string | null;
  offset_ms: number;
  level: 'log' | 'warn' | 'error';
  message: string;
}

export interface ErrorRecord {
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

export interface CodeChangeItem {
  id: string;
  title: string;
  what_was_wrong: string;
  why_changed: string;
  scenario: string;
}

export interface CodeDiff {
  policy: string;
  diff: string;
  suggested_code?: string;
  changes?: CodeChangeItem[];
  explanation: string;
}

export interface AiSection {
  available: boolean;
  test_reason: string;
  risk_found: string;
  explanation: string;
  suggested_fix: CodeDiff | null;
}

export interface VerificationResult {
  scenario_id: string;
  run_id: string;
  original_order_count: number;
  final_order_count: number | null;
  retry_count: number;
  alerts_generated: number;
  relevant_event_ids: string[];
  reason: string;
}

export interface TestRun {
  run_id: string | null;
  block_reason: string | null;
  scenario_id?: string;
  scenario_name?: string;
  bot_id?: string;
  bot_name?: string;
  bot_version?: string;
  bot_b_id?: string | null;
  approved_from_run_id?: string;
  original_bot_id?: string;
  instrument?: string;
  environment?: string;
  duration_ms?: number;
  fault?: string;
  verdict: Verdict | null;
  orders_found: number | null;
  expected_orders: number;
  summary?: string;
  events: ExecutionEvent[];
  api_logs: ApiLog[];
  console_logs: ConsoleLog[];
  errors: ErrorRecord[];
  orders: OrderRecord[];
  findings: AnalysisFinding[];
  source?: {
    filename: string;
    code: string;
    risky_lines: [number, number][];
  };
  verification?: VerificationResult;
  ai: AiSection | null;
}

export interface ComparisonScenarioItem {
  scenario_id: string;
  scenario_name: string;
  bot_a_run: TestRun;
  bot_b_run: TestRun;
}

export interface ComparisonMetricRow {
  metric: string;
  bot_a: string;
  bot_b: string;
}

export interface ComparisonResult {
  bot_a: BotVersion;
  bot_b: BotVersion;
  diff: string;
  changes: CodeChangeItem[];
  scenarios: ComparisonScenarioItem[];
  metrics: ComparisonMetricRow[];
  verdict: {
    bot_a_label: string;
    bot_b_label: string;
    improved_summary: string;
    disclaimer: string;
  };
}
