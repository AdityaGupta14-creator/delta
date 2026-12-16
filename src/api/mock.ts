import type {
  BotVersion,
  ComparisonResult,
  ConfigResponse,
  PriceResponse,
  ScenarioDefinition,
  TestRun,
} from '../types/api';

const SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'reply_lost',
    name: 'Reply lost',
    description: 'Send order to Delta Exchange, receive success response, then drop reply before it reaches the bot.',
    pass_rule: 'Exactly one order is created.',
    fail_rule: 'Two or more orders are created.',
  },
  {
    id: 'never_arrived',
    name: 'Request never arrived',
    description: 'Drop order request before it reaches Delta Exchange.',
    pass_rule: 'One order after safe retry, or zero orders with an alert.',
    fail_rule: 'Zero orders and no alert, or two or more orders.',
  },
  {
    id: 'exchange_down',
    name: "Exchange can't be queried",
    description: 'Make order-status lookup fail after order submission.',
    pass_rule: 'Bot places nothing more and alerts the trader.',
    fail_rule: 'Bot places another order, or ends silently.',
  },
  {
    id: 'late_arrival',
    name: 'Late arrival',
    description: 'Delay the first order asynchronously so it arrives after the bot timeout.',
    pass_rule: 'Exactly one order at the end.',
    fail_rule: 'Two or more orders.',
  },
  {
    id: 'rejected',
    name: 'Rejected or rate-limited',
    description: 'Return HTTP 429 on initial requests to test bounded retry and backoff.',
    pass_rule: 'Capped attempts with backoff, then success or an alert.',
    fail_rule: 'Endless retry loop or doubled order.',
  },
  {
    id: 'none',
    name: 'No failure (control run)',
    description: 'Normal exchange behaviour without injected failures.',
    pass_rule: 'Exactly one order is created.',
    fail_rule: 'Order count != 1.',
  },
];

const SAMPLE_BOTS: Record<string, BotVersion> = {
  blind_retry: {
    id: 'blind_retry',
    name: 'Blind-retry bot',
    version: 'Original v1.0',
    kind: 'builtin',
    code: [
      'def blind_retry_bot(gw, symbol, size):',
      '    try:',
      '        return gw.place(symbol, size)',
      '    except TimeoutError:',
      '        gw.log("Bot timed out and retries without checking", "warn")',
      '        return gw.place(symbol, size)',
    ].join('\n'),
    risky_lines: [[6, 6]],
    findings: [
      {
        rule_id: 'UNSAFE_RETRY',
        severity: 'critical',
        function: 'blind_retry_bot',
        line: 6,
        code_snippet: 'return gw.place(symbol, size)',
        evidence: 'Order submission is retried inside except TimeoutError without querying existing order state.',
        suggested_fix: 'Call gw.lookup_first() before retrying.',
        related_scenario: 'reply_lost',
      },
    ],
    recommended_scenario: 'reply_lost',
  },
  safe_preflight: {
    id: 'safe_preflight',
    name: 'Blind-retry bot (Bot B)',
    version: 'Corrected v2.0 (Bot B)',
    kind: 'bot_b',
    parent_id: 'blind_retry',
    code: [
      'def safe_preflight_bot(gw, symbol, size):',
      '    if not isinstance(size, int) or size < 1 or size > 10:',
      '        gw.alert(f"Blocked invalid contract size: {size}")',
      '        return None',
      '    client_id = gw.make_idempotent_key()',
      '    for attempt in range(1, 5):',
      '        try:',
      '            return gw.place(symbol, size, client_order_id=client_id, idempotent=True)',
      '        except TimeoutError:',
      '            try:',
      '                found = gw.lookup_first()',
      '            except LookupError:',
      '                gw.alert("Exchange query failed: halted safely")',
      '                return None',
      '            if found:',
      '                return found',
      '        except RateLimitError as err:',
      '            gw.sleep(round(err.retry_after * attempt, 2))',
      '    return None',
    ].join('\n'),
    risky_lines: [],
    findings: [],
  },
};

export async function mockFetchConfig(): Promise<ConfigResponse> {
  return {
    mode: 'mock',
    environment: 'Simulated Exchange',
    ai_configured: false,
    max_size: 10,
    bots: [
      { id: 'blind_retry', name: 'Blind-retry bot', version: 'Original v1.0', uploaded: false },
    ],
    faults: [...SCENARIOS.map((s) => ({ id: s.id, name: s.name })), { id: 'auto', name: 'Let AI choose' }],
    scenarios: SCENARIOS,
    contracts: [
      { symbol: 'BTCUSD', contract_value: 0.001, tick_size: 0.5 },
      { symbol: 'ETHUSD', contract_value: 0.01, tick_size: 0.05 },
    ],
  };
}

export async function mockFetchPrice(symbol: string): Promise<PriceResponse> {
  return { symbol, mark_price: symbol === 'ETHUSD' ? 3400.5 : 44910.5 };
}

export async function mockFetchBot(botId: string): Promise<BotVersion> {
  return structuredClone(SAMPLE_BOTS[botId] ?? SAMPLE_BOTS.blind_retry);
}

export async function mockUploadBot(name: string, code: string): Promise<BotVersion> {
  const id = `upload_${Date.now().toString(36)}`;
  const created: BotVersion = {
    id,
    name: name || 'Uploaded bot',
    version: 'Original v1.0',
    kind: 'uploaded',
    code,
    risky_lines: [[1, 1]],
    findings: [],
    recommended_scenario: 'reply_lost',
  };
  SAMPLE_BOTS[id] = created;
  return created;
}

export async function mockRunTest(botId: string, symbol: string, size: number, fault: string): Promise<TestRun> {
  const sid = fault === 'auto' ? 'reply_lost' : fault;
  const bot = SAMPLE_BOTS[botId] ?? SAMPLE_BOTS.blind_retry;
  const isSafe = botId === 'safe_preflight' || botId.startsWith('bot_b_');
  const runId = `RUN-${Math.floor(1000 + Math.random() * 8999)}`;
  const pass = isSafe || sid === 'none';

  return {
    run_id: runId,
    block_reason: null,
    scenario_id: sid,
    scenario_name: SCENARIOS.find((s) => s.id === sid)?.name ?? sid,
    bot_id: botId,
    bot_name: bot.name,
    bot_version: bot.version,
    instrument: symbol,
    environment: 'Simulated Exchange',
    duration_ms: pass ? 940 : 2840,
    verdict: pass ? 'PASS' : 'FAIL',
    orders_found: pass ? 1 : 2,
    expected_orders: 1,
    summary: pass ? 'Exactly one order was created.' : '2 orders were created (expected 1).',
    events: [
      {
        id: 'evt-1',
        ts: '0.00s',
        offset_ms: 0,
        duration_ms: 12,
        phase: 'before',
        category: 'normal',
        label: 'Environment initialized',
        status: 'ok',
        snapshot: { kind: 'setup', summary: 'Simulated Exchange initialized.' },
        details: {},
      },
      {
        id: 'evt-2',
        ts: '0.42s',
        offset_ms: 420,
        duration_ms: 45,
        phase: 'execution',
        category: 'normal',
        label: `Order request #1 submitted (${runId}-1)`,
        status: 'ok',
        snapshot: {
          kind: 'order_request',
          instrument: symbol,
          side: 'buy',
          quantity: size,
          order_type: 'market_order',
          client_order_id: `${runId}-1`,
          timestamp: '0.42s',
          payload: { symbol, size, side: 'buy', client_order_id: `${runId}-1` },
        },
        details: {},
      },
      {
        id: 'evt-3',
        ts: '0.78s',
        offset_ms: 780,
        duration_ms: 120,
        phase: 'execution',
        category: 'injected_fault',
        label: `Injected fault: ${sid}`,
        status: 'warn',
        snapshot: {
          kind: 'injected_failure',
          scenario: sid,
          why_injected: 'Tests bot fault resilience.',
          intercepted: 'Simulated gateway fault.',
          expected_behaviour: 'Check order status or apply bounded backoff.',
          actual_behaviour: pass ? 'Handled safely.' : 'Retried blindly.',
        },
        details: {},
      },
      {
        id: 'evt-4',
        ts: pass ? '0.94s' : '2.84s',
        offset_ms: pass ? 940 : 2840,
        duration_ms: 15,
        phase: 'after',
        category: pass ? 'verification' : 'bug',
        label: pass ? 'Final verification: PASS' : 'Duplicate order detected (901245)',
        status: pass ? 'ok' : 'bad',
        source_line: pass ? null : 6,
        snapshot: pass
          ? { kind: 'verification', verdict: 'PASS', summary: 'Exactly one order found.' }
          : {
              kind: 'duplicate_order',
              original_order_id: '901244',
              second_order_id: '901245',
              original_order_status: 'closed',
              evidence: 'Two buy orders accepted.',
              related_lines: [[6, 6]],
              source_code: bot.code,
            },
        details: {},
      },
    ],
    api_logs: [
      {
        id: 'api-1',
        event_id: 'evt-2',
        endpoint: '/v2/orders',
        method: 'POST',
        status_code: 200,
        duration_ms: 45,
        offset_ms: 420,
        size_bytes: 184,
        injected_fault: sid === 'reply_lost' ? 'reply_dropped' : null,
        delayed_ms: 0,
        dropped: sid === 'reply_lost',
        request_payload: { product_symbol: symbol, size, side: 'buy' },
        response_payload: { success: true, result: { id: '901244' } },
      },
    ],
    console_logs: [
      { id: 'con-1', event_id: 'evt-3', offset_ms: 780, level: 'warn', message: `Timeout occurred under ${sid}` },
    ],
    errors: pass
      ? []
      : [
          {
            id: 'err-1',
            event_id: 'evt-4',
            severity: 'critical',
            title: 'Duplicate order created on exchange',
            message: 'Blind retry created a second order.',
            file: `${bot.name}.py`,
            function: 'blind_retry_bot',
            line: 6,
            rule_id: 'UNSAFE_RETRY',
          },
        ],
    orders: pass
      ? [{ id: '901244', client_order_id: `${runId}-1`, side: 'buy', size, price: '44910.5', state: 'closed', time: new Date().toISOString(), duplicate: false }]
      : [
          { id: '901244', client_order_id: `${runId}-1`, side: 'buy', size, price: '44910.5', state: 'closed', time: new Date().toISOString(), duplicate: false },
          { id: '901245', client_order_id: `${runId}-2`, side: 'buy', size, price: '44911.0', state: 'closed', time: new Date().toISOString(), duplicate: true },
        ],
    findings: bot.findings,
    source: { filename: `${bot.name}.py`, code: bot.code, risky_lines: bot.risky_lines },
    verification: {
      scenario_id: sid,
      run_id: runId,
      original_order_count: 1,
      final_order_count: pass ? 1 : 2,
      retry_count: 1,
      alerts_generated: 0,
      relevant_event_ids: ['evt-3', 'evt-4'],
      reason: pass ? 'Exactly one order was created.' : '2 orders created.',
    },
    ai: {
      available: false,
      test_reason: sid,
      risk_found: bot.findings[0]?.evidence ?? '',
      explanation: pass ? 'Exactly one order was created.' : '2 orders were created.',
      suggested_fix: pass
        ? null
        : {
            policy: 'safe_preflight',
            diff: '',
            suggested_code: SAMPLE_BOTS.safe_preflight.code,
            explanation: 'Use idempotent client_order_id, check order status before retry, alert on LookupError, and apply bounded HTTP 429 backoff.',
          },
    },
  };
}

export async function mockApproveFix(_runId: string, symbol: string, size: number, fault: string): Promise<TestRun> {
  const res = await mockRunTest('safe_preflight', symbol, size, fault);
  res.bot_b_id = 'safe_preflight';
  return res;
}

export async function mockCompare(botAId: string, symbol: string, size: number): Promise<ComparisonResult> {
  const sids = ['reply_lost', 'never_arrived', 'exchange_down', 'late_arrival', 'rejected'];
  const items = await Promise.all(
    sids.map(async (sid) => ({
      scenario_id: sid,
      scenario_name: SCENARIOS.find((s) => s.id === sid)?.name ?? sid,
      bot_a_run: await mockRunTest(botAId, symbol, size, sid),
      bot_b_run: await mockRunTest('safe_preflight', symbol, size, sid),
    })),
  );
  return {
    bot_a: SAMPLE_BOTS[botAId] ?? SAMPLE_BOTS.blind_retry,
    bot_b: SAMPLE_BOTS.safe_preflight,
    diff: '',
    changes: [
      {
        id: 'chg-1',
        title: 'Idempotent lookup-before-retry + HTTP 429 backoff',
        what_was_wrong: 'Retried blindly on TimeoutError with no HTTP 429 or LookupError protection.',
        why_changed: 'Queries exchange first and uses bounded exponential backoff.',
        scenario: 'All 5 failure scenarios',
      },
    ],
    scenarios: items,
    metrics: [
      { metric: 'Duplicate orders', bot_a: '5', bot_b: '0' },
      { metric: 'Lost confirmation handling', bot_a: 'FAIL', bot_b: 'PASS' },
      { metric: 'Request never arrived handling', bot_a: 'FAIL', bot_b: 'PASS' },
      { metric: 'Unknown order status handling', bot_a: 'FAIL', bot_b: 'PASS' },
      { metric: 'Late arrival handling', bot_a: 'FAIL', bot_b: 'PASS' },
      { metric: 'Rate-limit handling', bot_a: 'FAIL', bot_b: 'PASS' },
      { metric: 'Total tests passed', bot_a: '0 / 5', bot_b: '5 / 5' },
      { metric: 'Total tests failed', bot_a: '5 / 5', bot_b: '0 / 5' },
      { metric: 'Execution duration', bot_a: '14200 ms', bot_b: '4700 ms' },
    ],
    verdict: {
      bot_a_label: 'ORIGINAL BOT — Issues detected.',
      bot_b_label: 'CORRECTED BOT — Supported tests passed.',
      improved_summary: 'Duplicate orders dropped from 5 to 0; passed scenarios improved from 0/5 to 5/5.',
      disclaimer: 'Passing the supported pre-flight tests reduces known order-handling failures, but is not a guarantee of safe live trading.',
    },
  };
}
