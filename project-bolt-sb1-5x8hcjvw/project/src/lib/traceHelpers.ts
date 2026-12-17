import type {
  BackendEvent,
  BackendRequestRecord,
  BackendRunResult,
  EventExchangeState,
} from './types';

export interface TimelineMarker {
  event: BackendEvent;
  index: number;
  percent: number;
  timeLabel: string;
}

export function computeTimelineMarkers(events: BackendEvent[]): TimelineMarker[] {
  if (events.length === 0) return [];
  const offsets = events.map((e) => Number(e.offset_ms ?? 0));
  const minOffset = Math.min(...offsets);
  const maxOffset = Math.max(...offsets);
  const span = maxOffset - minOffset;
  // Use index spacing if timestamps are coarse or nearly identical
  const useIndexSpacing = span < 30 || new Set(offsets).size < Math.ceil(events.length / 2);

  return events.map((ev, index) => {
    const rawPct =
      events.length === 1
        ? 50
        : useIndexSpacing
          ? (index / (events.length - 1)) * 100
          : ((ev.offset_ms - minOffset) / span) * 100;
    const clampedPct = Math.max(3, Math.min(97, rawPct));
    return {
      event: ev,
      index,
      percent: clampedPct,
      timeLabel: ev.ts || `${(ev.offset_ms / 1000).toFixed(2)}s`,
    };
  });
}

function inferStatusFromEvent(ev: BackendEvent, currentOrders: number): string {
  const lbl = ev.label.toLowerCase();
  if (ev.phase === 'before') return 'Preparing environment';
  if (ev.category === 'injected_fault') return 'Waiting after fault';
  if (ev.category === 'retry') return 'Retrying order request';
  if (ev.category === 'bug' || lbl.includes('duplicate')) return 'Duplicate order created';
  if (ev.category === 'verification') return 'Verification complete';
  if (lbl.includes('alert')) return 'Alerted trader and stopped';
  if (lbl.includes('lookup') || lbl.includes('check')) return 'Checking order status';
  if (currentOrders > 0) return 'Order active on Delta';
  return 'Running strategy';
}

function eventAddsOrder(ev: BackendEvent): number {
  const snapCount = ev.snapshot?.orders_found ?? ev.details?.orders_found;
  if (typeof snapCount === 'number' && Number.isFinite(snapCount)) {
    return snapCount;
  }
  const lbl = ev.label.toLowerCase();
  if (ev.category === 'exchange_ok' || lbl.includes('accepted') || lbl.includes('second order')) {
    return -1; // increment marker
  }
  if (ev.category === 'bug' && lbl.includes('duplicate')) {
    return -1;
  }
  return 0;
}

export function computeEventStates(
  run: BackendRunResult,
  eventIndex: number,
): {
  before: EventExchangeState;
  after: EventExchangeState;
  beforeDerived: boolean;
  afterDerived: boolean;
} {
  const ev = run.events[eventIndex];
  if (!ev) {
    return {
      before: { orders_on_exchange: 0, bot_status: 'Idle' },
      after: { orders_on_exchange: 0, bot_status: 'Idle' },
      beforeDerived: true,
      afterDerived: true,
    };
  }

  if (ev.state_before && ev.state_after) {
    return { before: ev.state_before, after: ev.state_after, beforeDerived: false, afterDerived: false };
  }

  let runningOrders = 0;
  let beforeOrders = 0;
  let beforeStatus = 'Starting up';
  let afterStatus = 'Running';

  const finalOrders = typeof run.orders_found === 'number' ? run.orders_found : run.orders.length;

  for (let i = 0; i <= eventIndex; i += 1) {
    const item = run.events[i];
    beforeOrders = runningOrders;
    if (i > 0) {
      beforeStatus = afterStatus;
    }

    if (item.state_after) {
      runningOrders = item.state_after.orders_on_exchange;
      afterStatus = item.state_after.bot_status;
      continue;
    }

    const delta = eventAddsOrder(item);
    if (delta === -1) {
      runningOrders = Math.min(Math.max(finalOrders, runningOrders + 1), runningOrders + 1);
    } else if (delta > 0) {
      runningOrders = delta;
    } else if (item.category === 'verification' && typeof run.orders_found === 'number') {
      runningOrders = run.orders_found;
    }
    afterStatus = inferStatusFromEvent(item, runningOrders);
  }

  return {
    before: ev.state_before ?? {
      orders_on_exchange: beforeOrders,
      bot_status: beforeStatus,
    },
    after: ev.state_after ?? {
      orders_on_exchange: runningOrders,
      bot_status: afterStatus,
    },
    beforeDerived: !ev.state_before,
    afterDerived: !ev.state_after,
  };
}

export interface NetworkRow extends BackendRequestRecord {
  id: string;
  dropped?: boolean;
  injected_fault?: string | null;
  derived?: boolean;
}

export function buildNetworkRows(run: BackendRunResult): NetworkRow[] {
  if (Array.isArray(run.requests) && run.requests.length > 0) {
    return run.requests.map((r, idx) => ({
      ...r,
      id: `req-${idx}`,
      derived: false,
    }));
  }

  return run.api_logs.map((log) => ({
    id: log.id,
    name: `${log.method} ${log.endpoint}`,
    method: log.method,
    path: log.endpoint,
    status: log.dropped ? 'Reply lost' : (log.status_code ?? 'Error'),
    duration_ms: log.duration_ms,
    start_ms: log.offset_ms,
    dropped: log.dropped,
    injected_fault: log.injected_fault,
    derived: true,
    note: log.dropped
      ? 'Response dropped before reaching bot'
      : log.injected_fault
        ? `Condition: ${log.injected_fault}`
        : log.delayed_ms > 0
          ? `Delayed ${log.delayed_ms}ms`
          : 'Completed',
  }));
}
