import type { ExecutionEvent } from '../../types/api';

interface HorizontalTimelineProps {
  events: ExecutionEvent[];
  totalDurationMs: number;
  selectedEventId: string | null;
  onSelectEvent: (id: string) => void;
}

function getCategoryStyle(ev: ExecutionEvent) {
  switch (ev.category) {
    case 'exchange_ok':
      return {
        dot: 'bg-[#0ecb81]',
        bar: 'bg-[#0ecb81]/80',
        badge: 'border-[#0ecb81]/45 text-[#0ecb81] bg-[#0ecb81]/10',
        label: 'Exchange OK',
      };
    case 'injected_fault':
      return {
        dot: 'bg-[#f59e0b]',
        bar: 'bg-[#f59e0b]/85',
        badge: 'border-[#f59e0b]/45 text-[#f59e0b] bg-[#f59e0b]/12',
        label: 'Injected Fault',
      };
    case 'retry':
      return {
        dot: 'bg-[#ff7a00]',
        bar: 'bg-[#ff7a00]/85',
        badge: 'border-[#ff7a00]/45 text-[#ff7a00] bg-[#ff7a00]/12',
        label: 'Retry',
      };
    case 'bug':
      return {
        dot: 'bg-[#f6465d]',
        bar: 'bg-[#f6465d]/90',
        badge: 'border-[#f6465d]/50 text-[#f6465d] bg-[#f6465d]/14',
        label: 'Detected Bug',
      };
    case 'verification':
      return ev.status === 'ok'
        ? {
            dot: 'bg-[#0ecb81]',
            bar: 'bg-[#0ecb81]',
            badge: 'border-[#0ecb81]/50 text-[#0ecb81] bg-[#0ecb81]/14',
            label: 'Verification',
          }
        : ev.status === 'bad'
          ? {
              dot: 'bg-[#f6465d]',
              bar: 'bg-[#f6465d]',
              badge: 'border-[#f6465d]/50 text-[#f6465d] bg-[#f6465d]/14',
              label: 'Verification',
            }
          : {
              dot: 'bg-[#f59e0b]',
              bar: 'bg-[#f59e0b]',
              badge: 'border-[#f59e0b]/50 text-[#f59e0b] bg-[#f59e0b]/14',
              label: 'Verification',
            };
    default:
      return {
        dot: 'bg-[#8b94a5]',
        bar: 'bg-[#565e6d]',
        badge: 'border-[#2e3440] text-[#d1d5db] bg-[#1b1f26]',
        label: 'Normal',
      };
  }
}

export function HorizontalTimeline({
  events,
  totalDurationMs,
  selectedEventId,
  onSelectEvent,
}: HorizontalTimelineProps) {
  const spanMs = Math.max(totalDurationMs, events[events.length - 1]?.offset_ms ?? 1000, 500);
  const tickCount = 7;
  const ticks = Array.from({ length: tickCount }, (_, i) =>
    Math.round((spanMs / (tickCount - 1)) * i),
  );

  return (
    <section
      className="border-b border-[#252a34] bg-[#14171c] select-none"
      aria-label="Horizontal execution timeline"
    >
      <div className="relative flex items-center justify-between border-b border-[#252a34] bg-[#181c22] px-3 py-1 font-mono text-[10px] text-[#8b94a5]">
        {ticks.map((ms, idx) => (
          <div key={idx} className="flex items-center gap-1">
            <span className="h-2 w-px bg-[#323946]" aria-hidden="true" />
            <span>{(ms / 1000).toFixed(2)}s</span>
          </div>
        ))}
      </div>

      {events.length === 0 ? (
        <div className="px-3 py-2 font-mono text-[11px] text-[#565e6d]">
          Click Run Test to populate the execution timeline.
        </div>
      ) : (
        <div className="space-y-1.5 px-3 py-1.5">
          <div className="relative h-2.5 w-full overflow-hidden rounded-[2px] border border-[#252a34] bg-[#0d1015]">
            {events.map((ev) => {
              const style = getCategoryStyle(ev);
              const leftPct = Math.min(97, (ev.offset_ms / spanMs) * 100);
              const widthPct = Math.max(
                1.4,
                Math.min(100 - leftPct, (Math.max(ev.duration_ms, 20) / spanMs) * 100),
              );
              const isSelected = selectedEventId === ev.id;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onSelectEvent(ev.id)}
                  title={`${ev.ts} — ${ev.label} (${ev.duration_ms}ms)`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute inset-y-0 transition-opacity ${style.bar} ${
                    isSelected ? 'ring-1 ring-[#ff7a00] z-10' : 'opacity-85 hover:opacity-100'
                  }`}
                />
              );
            })}
          </div>

          <div className="flex items-stretch gap-1.5 overflow-x-auto pb-1">
            {events.map((ev) => {
              const style = getCategoryStyle(ev);
              const isSelected = selectedEventId === ev.id;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onSelectEvent(ev.id)}
                  className={`timeline-step-in flex min-w-[155px] max-w-[210px] shrink-0 flex-col justify-between rounded-[3px] border px-2 py-1 text-left transition-colors ${
                    isSelected
                      ? 'border-[#ff7a00] bg-[#ff7a00]/14'
                      : 'border-[#252a34] bg-[#0d1015] hover:bg-[#1b1f26]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                    <span className="flex items-center gap-1 text-[#8b94a5]">
                      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                      {ev.ts}
                    </span>
                    <span className="text-[#565e6d]">{ev.duration_ms}ms</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] font-medium text-[#f0f2f5]">
                    {ev.label}
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className={`rounded-[2px] border px-1 py-0 font-mono text-[9px] ${style.badge}`}>
                      {style.label}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
