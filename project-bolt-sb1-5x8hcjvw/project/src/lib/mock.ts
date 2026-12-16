import type {
  AnalyzeResponse,
  BackendRunResult,
  BotDetailsResponse,
  ConfigResponse,
  PriceResponse,
} from './types';

const SAMPLE_BOTS: Record<
  string,
  {
    name: string;
    version: string;
    code: string;
    risky_lines: [number, number][];
    findings: AnalyzeResponse['findings'];
    recommended_tests: string[];
  }
> = {
  blind_retry: {
    name: 'Blind-retry bot',
    version: 'v1.0',
    code: [
      'def blind_retry(gw, size):',
      '    cid = f"{gw.run_id}-1"',
      '    try:',
      '        gw.place(size, client_order_id=cid)',
      '    except TimeoutError:',
      '        # Places a second order immediately without checking Delta',
      '        gw.place(size, client_order_id=f"{gw.run_id}-retry")',
    ].join('\n'),
    risky_lines: [[5, 7]],
    findings: [
      {
        rule: 'R1',
        line: 7,
        message: 'Order retry runs in TimeoutError handler with no lookup_first check.',
        suggested_tests: ['reply_lost', 'late_arrival'],
        severity: 'critical',
        function: 'blind_retry',
      },
    ],
    recommended_tests: ['reply_lost', 'late_arrival'],
  },
  check_first: {
    name: 'Check-first bot',
    version: 'v1.0',
    code: [
      'def check_first(gw, size):',
      '    cid = f"{gw.run_id}-1"',
      '    try:',
      '        gw.place(size, client_order_id=cid)',
      '    except TimeoutError:',
      '        try:',
      '            if gw.lookup_first(cid) is not None:',
      '                return',
      '        except LookupError:',
      '            gw.alert("Exchange could not be checked")',
      '            return',
      '        gw.place(size, client_order_id=f"{gw.run_id}-2")',
    ].join('\n'),
    risky_lines: [],
    findings: [],
    recommended_tests: ['late_arrival'],
  },
  wait_recheck: {
    name: 'Wait-and-recheck bot',
    version: 'v1.0',
    code: [
      'def wait_recheck(gw, size):',
      '    cid = f"{gw.run_id}-1"',
      '    try:',
      '        gw.place(size, client_order_id=cid)',
      '    except TimeoutError:',
      '        for _ in range(3):',
      '            gw.sleep(1.5)',
      '            try:',
      '                if gw.lookup_first(cid) is not None:',
      '                    return',
      '            except LookupError:',
      '                break',
      '        gw.alert("Order state unknown; manual review required")',
    ].join('\n'),
    risky_lines: [],
    findings: [],
    recommended_tests: ['reply_lost'],
  },
  capped_retry: {
    name: 'Capped-retry bot',
    version: 'v1.0',
    code: [
      'def capped_retry(gw, size):',
      '    for attempt in range(3):',
      '        try:',
      '            gw.place(size, client_order_id=f"{gw.run_id}-{attempt}")',
      '            return',
      '        except RejectedError:',
      '            gw.sleep(0.5 * (attempt + 1))',
      '    gw.alert("Stopped after 3 rejected attempts")',
    ].join('\n'),
    risky_lines: [],
    findings: [],
    recommended_tests: ['rejected'],
  },
  stop_and_alert: {
    name: 'Stop-and-alert bot',
    version: 'v1.0',
    code: [
      'def stop_and_alert(gw, size):',
      '    try:',
      '        gw.place(size, client_order_id=f"{gw.run_id}-1")',
      '    except Exception as exc:',
      '        gw.alert(f"Order interrupted: {exc}")',
    ].join('\n'),
    risky_lines: [],
    findings: [],
    recommended_tests: ['never_arrived'],
  },
  silent: {
    name: 'Silent-error bot',
    version: 'v1.0',
    code: [
      'def silent(gw, size):',
      '    try:',
      '        gw.place(size, client_order_id=f"{gw.run_id}-1")',
      '    except Exception:',
      '        pass',
    ].join('\n'),
    risky_lines: [[4, 5]],
    findings: [
      {
        rule: 'R5',
        line: 5,
        message: 'Except block catches an error with no alert or log call.',
        suggested_tests: ['never_arrived', 'exchange_down'],
        severity: 'high',
        function: 'silent',
      },
    ],
    recommended_tests: ['never_arrived', 'exchange_down'],
  },
};

export function getSampleConfig(): ConfigResponse {
  return {
    mode: 'mock',
    environment: 'Simulated Exchange',
    ai_configured: false,
    max_size: 10,
    bots: Object.entries(SAMPLE_BOTS).map(([id, b]) => ({
      id,
      name: b.name,
      version: b.version,
      kind: 'builtin',
    })),
    faults: [
      { id: 'reply_lost', name: 'Reply lost' },
      { id: 'never_arrived', name: 'Request never arrived' },
      { id: 'exchange_down', name: "Exchange can't be queried" },
      { id: 'late_arrival', name: 'Late arrival' },
      { id: 'rejected', name: 'Rejected or rate-limited' },
      { id: 'none', name: 'No failure (control run)' },
    ],
    scenarios: [
      {
        id: 'reply_lost',
        name: 'Reply lost',
        description: 'Send the order to Delta, then drop the reply before it reaches the bot.',
        pass_rule: 'Exactly one order is created.',
        fail_rule: 'Two or more orders are created.',
      },
      {
        id: 'never_arrived',
        name: 'Request never arrived',
        description: 'Drop the order request before it reaches Delta.',
        pass_rule: 'One order after safe retry, or zero orders with alert.',
        fail_rule: 'Zero orders without alert, or two or more orders.',
      },
      {
        id: 'exchange_down',
        name: "Exchange can't be queried",
        description: 'Order-status lookup fails after an uncertain submission.',
        pass_rule: 'Bot places nothing more and alerts.',
        fail_rule: 'Places another order or exits silently.',
      },
      {
        id: 'late_arrival',
        name: 'Late arrival',
        description: 'Deliver the first order after the bot times out.',
        pass_rule: 'Exactly one order at the end.',
        fail_rule: 'Two or more orders.',
      },
      {
        id: 'rejected',
        name: 'Rejected or rate-limited',
        description: 'Return HTTP 429 style rejections.',
        pass_rule: 'Bounded retries then alert or success.',
        fail_rule: 'Retry storm or silent exit.',
      },
    ],
    contracts: [
      { symbol: 'BTCUSD', contract_value: 0.001, tick_size: 0.5 },
      { symbol: 'ETHUSD', contract_value: 0.01, tick_size: 0.05 },
      { symbol: 'SOLUSD', contract_value: 1, tick_size: 0.01 },
    ],
  };
}

export function getSamplePrice(symbol: string): PriceResponse {
  const prices: Record<string, number> = {
    BTCUSD: 94250.5,
    ETHUSD: 3380.25,
    SOLUSD: 192.4,
  };
  return {
    symbol,
    mark_price: prices[symbol] ?? 94250.5,
  };
}

export function getSampleBotDetails(botId: string): BotDetailsResponse {
  const bot = SAMPLE_BOTS[botId] ?? SAMPLE_BOTS.blind_retry;
  return {
    id: botId in SAMPLE_BOTS ? botId : 'blind_retry',
    name: bot.name,
    version: bot.version,
    kind: 'builtin',
    code: bot.code,
    risky_lines: bot.risky_lines,
    findings: bot.findings,
    recommended_tests: bot.recommended_tests,
    limits: 'Code scan checks common order-safety patterns, not full live runtime behaviour.',
  };
}

export function getSampleAnalyze(botId: string): AnalyzeResponse {
  const bot = getSampleBotDetails(botId);
  return {
    bot_id: bot.id,
    findings: bot.findings,
    recommended_tests: bot.recommended_tests,
    risky_lines: bot.risky_lines,
    limits: bot.limits ?? 'Code scan cannot prove a bot is safe for live funds.',
  };
}

const sampleRunStore = new Map<string, { fault: string; symbol: string; size: number; side: string }>();

export function getSampleRun(payload: {
  bot_id: string;
  symbol: string;
  size: number;
  fault: string;
  side?: string;
}): BackendRunResult {
  const side = payload.side ?? 'buy';
  const sizeNum = Number(payload.size);
  const price = getSamplePrice(payload.symbol).mark_price;
  const fault = payload.fault === 'auto' ? 'reply_lost' : payload.fault;

  if (!Number.isInteger(sizeNum) || sizeNum < 1 || sizeNum > 10) {
    return {
      run_id: null,
      block_reason: `Delta takes whole contracts from 1 to 10. ${payload.size} would be rejected.`,
      checks: [
        {
          id: 'size',
          label: 'Order size',
          status: 'fail',
          detail: `Size ${payload.size} is not a whole contract from 1 to 10.`,
        },
        { id: 'symbol', label: 'Contract symbol', status: 'pass', detail: `${payload.symbol} is available.` },
        { id: 'side', label: 'Order side', status: 'pass', detail: `Side '${side}' is valid.` },
        { id: 'balance', label: 'Account balance', status: 'warn', detail: 'Sample data mode balance.' },
      ],
      verdict: null,
      orders_found: null,
      expected_orders: 1,
      events: [],
      api_logs: [],
      console_logs: [],
      errors: [],
      orders: [],
      findings: [],
      ai: null,
    };
  }

  const runId = `sample-${Math.random().toString(16).slice(2, 8)}`;
  sampleRunStore.set(runId, { fault, symbol: payload.symbol, size: sizeNum, side });
  const bot = getSampleBotDetails(payload.bot_id);
  const isBlindFail = payload.bot_id === 'blind_retry' && (fault === 'reply_lost' || fault === 'late_arrival');

  if (isBlindFail) {
    return {
      run_id: runId,
      block_reason: null,
      scenario_id: fault,
      scenario_name: 'Reply lost',
      bot_id: payload.bot_id,
      bot_name: bot.name,
      bot_version: bot.version,
      instrument: payload.symbol,
      environment: 'Sample data',
      duration_ms: 820,
      verdict: 'FAIL',
      reason: 'duplicate_order',
      summary: 'Your bot placed 2 orders instead of 1 because it retried after the reply was lost.',
      orders_found: 2,
      expected_orders: 1,
      checks: [
        { id: 'size', label: 'Order size', status: 'pass', detail: `${sizeNum} whole contract(s).` },
        { id: 'symbol', label: 'Contract symbol', status: 'pass', detail: `${payload.symbol} valid.` },
        { id: 'side', label: 'Order side', status: 'pass', detail: `Side '${side}' valid.` },
        { id: 'balance', label: 'Account balance', status: 'pass', detail: 'Sample balance sufficient.' },
      ],
      events: [
        { id: 'e1', ts: '0.00s', offset_ms: 0, label: 'Pre-flight environment started', phase: 'before', category: 'normal', status: 'ok', duration_ms: 40, snapshot: { kind: 'generic', summary: 'Started', data: { instrument: payload.symbol } }, details: { instrument: payload.symbol } },
        { id: 'e2', ts: '0.18s', offset_ms: 180, label: 'First order accepted by Delta', phase: 'execution', category: 'exchange_ok', status: 'ok', duration_ms: 140, snapshot: { kind: 'generic', summary: 'Accepted', data: { client_order_id: `${runId}-1` } }, details: { client_order_id: `${runId}-1` } },
        { id: 'e3', ts: '0.24s', offset_ms: 240, label: 'Order confirmation reply lost before reaching bot', phase: 'execution', category: 'injected_fault', status: 'warn', duration_ms: 60, snapshot: { kind: 'generic', summary: 'Reply lost', data: { fault } }, details: { fault } },
        { id: 'e4', ts: '0.45s', offset_ms: 450, label: 'Bot timed out and sent a second order without checking', phase: 'execution', category: 'retry', status: 'bad', duration_ms: 210, source_line: 7, snapshot: { kind: 'generic', summary: 'Blind retry', data: { client_order_id: `${runId}-retry` } }, details: { client_order_id: `${runId}-retry` } },
        { id: 'e5', ts: '0.82s', offset_ms: 820, label: 'Duplicate order found on Delta ledger', phase: 'after', category: 'bug', status: 'bad', duration_ms: 80, snapshot: { kind: 'generic', summary: 'Duplicate detected', data: { orders_found: 2 } }, details: { orders_found: 2 } },
      ],
      api_logs: [
        { id: 'a1', event_id: 'e2', offset_ms: 180, method: 'POST', endpoint: '/v2/orders', status_code: 200, duration_ms: 140, size_bytes: 42, delayed_ms: 0, dropped: true, request_payload: { symbol: payload.symbol, size: sizeNum, side, client_order_id: `${runId}-1` }, response_payload: { dropped_before_bot: true }, injected_fault: fault },
        { id: 'a2', event_id: 'e4', offset_ms: 450, method: 'POST', endpoint: '/v2/orders', status_code: 200, duration_ms: 210, size_bytes: 38, injected_fault: null, delayed_ms: 0, dropped: false, request_payload: { symbol: payload.symbol, size: sizeNum, side, client_order_id: `${runId}-retry` }, response_payload: { id: 'samp-ord-2', state: 'open' } },
      ],
      console_logs: [{ id: 'c1', event_id: 'e4', offset_ms: 450, level: 'warn', message: 'TimeoutError caught; retrying order placement immediately.' }],
      errors: [{ id: 'err-1', event_id: 'e5', file: `${payload.bot_id}.py`, function: payload.bot_id, severity: 'critical', title: 'Duplicate order placed', message: 'Two orders were created for one trading signal.', line: 7, rule_id: 'R1' }],
      orders: [
        { id: 'samp-ord-1', client_order_id: `${runId}-1`, side, size: sizeNum, price, state: 'open', time: '00:00:00.18', duplicate: false },
        { id: 'samp-ord-2', client_order_id: `${runId}-retry`, side, size: sizeNum, price, state: 'open', time: '00:00:00.45', duplicate: true },
      ],
      findings: bot.findings,
      source: { filename: `${payload.bot_id}.py`, code: bot.code, risky_lines: bot.risky_lines },
      ai: {
        available: false,
        test_reason: 'Code scan flagged an unguarded retry inside the timeout handler.',
        risk_found: 'If an order reply drops, the bot immediately submits a duplicate order.',
        explanation: 'Delta accepted the first order, then the confirmation was dropped. Because the bot never looked up the first order, its retry created a second position.',
        suggested_fix: {
          policy: 'wait_recheck',
          explanation: 'Wait briefly and look up the existing order on Delta before giving up or alerting.',
          diff: [
            '--- blind_retry.py',
            '+++ wait_recheck.py',
            '@@ -4,4 +4,10 @@',
            '     except TimeoutError:',
            '-        gw.place(size, client_order_id=f"{gw.run_id}-retry")',
            '+        for _ in range(3):',
            '+            gw.sleep(1.5)',
            '+            if gw.lookup_first(cid) is not None:',
            '+                return',
            '+        gw.alert("Order state unknown; manual review required")',
          ].join('\n'),
        },
      },
    };
  }

  return {
    run_id: runId,
    block_reason: null,
    scenario_id: fault,
    scenario_name: 'Verification run',
    bot_id: payload.bot_id,
    bot_name: bot.name,
    bot_version: bot.version,
    instrument: payload.symbol,
    environment: 'Sample data',
    duration_ms: 610,
    verdict: 'PASS',
    reason: 'single_order',
    summary: 'Your bot left exactly 1 order on Delta with no duplicates.',
    orders_found: 1,
    expected_orders: 1,
    checks: [
      { id: 'size', label: 'Order size', status: 'pass', detail: `${sizeNum} whole contract(s).` },
      { id: 'symbol', label: 'Contract symbol', status: 'pass', detail: `${payload.symbol} valid.` },
      { id: 'side', label: 'Order side', status: 'pass', detail: `Side '${side}' valid.` },
      { id: 'balance', label: 'Account balance', status: 'pass', detail: 'Sample balance sufficient.' },
    ],
    events: [
      { id: 'e1', ts: '0.00s', offset_ms: 0, label: 'Pre-flight environment started', phase: 'before', category: 'normal', status: 'ok', duration_ms: 40, snapshot: { kind: 'generic', summary: 'Started', data: {} }, details: {} },
      { id: 'e2', ts: '0.18s', offset_ms: 180, label: 'First order accepted by Delta', phase: 'execution', category: 'exchange_ok', status: 'ok', duration_ms: 140, snapshot: { kind: 'generic', summary: 'Accepted', data: {} }, details: {} },
      { id: 'e3', ts: '0.48s', offset_ms: 480, label: 'Bot checked existing order state safely', phase: 'execution', category: 'normal', status: 'ok', duration_ms: 120, snapshot: { kind: 'generic', summary: 'Checked', data: {} }, details: {} },
      { id: 'e4', ts: '0.61s', offset_ms: 610, label: 'Verification confirmed 1 order and 0 duplicates', phase: 'after', category: 'verification', status: 'ok', duration_ms: 40, snapshot: { kind: 'generic', summary: 'Verified', data: {} }, details: {} },
    ],
    api_logs: [
      { id: 'a1', event_id: 'e2', offset_ms: 180, method: 'POST', endpoint: '/v2/orders', status_code: 200, duration_ms: 140, size_bytes: 38, injected_fault: null, delayed_ms: 0, dropped: false, request_payload: { symbol: payload.symbol, size: sizeNum, side, client_order_id: `${runId}-1` }, response_payload: { id: 'samp-ord-1', state: 'open' } },
    ],
    console_logs: [],
    errors: [],
    orders: [
      { id: 'samp-ord-1', client_order_id: `${runId}-1`, side, size: sizeNum, price, state: 'open', time: '00:00:00.18', duplicate: false },
    ],
    findings: bot.findings,
    source: { filename: `${payload.bot_id}.py`, code: bot.code, risky_lines: bot.risky_lines },
    ai: {
      available: false,
      test_reason: 'Verified how the bot behaves under controlled exchange failure.',
      risk_found: 'No duplicate order path triggered during this scenario.',
      explanation: 'The bot respected order state on Delta and avoided placing a second order.',
      suggested_fix: null,
    },
  };
}

export function getSampleApproveFix(payload: { run_id: string; policy: string }): BackendRunResult {
  const prev = sampleRunStore.get(payload.run_id) ?? {
    fault: 'reply_lost',
    symbol: 'BTCUSD',
    size: 1,
    side: 'buy',
  };
  return getSampleRun({
    bot_id: payload.policy,
    symbol: prev.symbol,
    size: prev.size,
    fault: prev.fault,
    side: prev.side,
  });
}
