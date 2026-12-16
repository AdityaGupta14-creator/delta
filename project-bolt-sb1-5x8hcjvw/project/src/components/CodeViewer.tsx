import React from 'react';

interface CodeViewerProps {
  code: string;
  riskyLines?: [number, number][];
  activeLine?: number | null;
  emptyMessage?: string;
}

function isInRange(lineNum: number, ranges: [number, number][]): boolean {
  return ranges.some(([start, end]) => lineNum >= start && lineNum <= end);
}

export const CodeViewer: React.FC<CodeViewerProps> = ({
  code,
  riskyLines = [],
  activeLine = null,
  emptyMessage = 'No source code loaded.',
}) => {
  const lines = code ? code.split(/\r?\n/) : [];

  if (lines.length === 0) {
    return (
      <div className="p-4 text-[14px]" style={{ color: 'var(--text-muted)' }}>
        {emptyMessage}
      </div>
    );
  }

  return (
    <div
      className="h-full overflow-auto py-2.5"
      style={{ backgroundColor: 'var(--surface-code)' }}
    >
      <pre className="font-code m-0 min-w-max text-[13px] leading-6">
        {lines.map((line, index) => {
          const lineNumber = index + 1;
          const isRisky = isInRange(lineNumber, riskyLines);
          const isFocused = activeLine === lineNumber;

          return (
            <div
              key={lineNumber}
              className="flex whitespace-pre px-3"
              style={{
                backgroundColor: isFocused
                  ? 'var(--accent-soft)'
                  : isRisky
                    ? 'var(--fail-soft)'
                    : 'transparent',
                borderLeft: isFocused
                  ? '3px solid var(--accent)'
                  : isRisky
                    ? '3px solid var(--fail)'
                    : '3px solid transparent',
              }}
            >
              <span
                className="font-mono-num mr-4 inline-block w-7 select-none text-right"
                style={{
                  color: isFocused
                    ? 'var(--accent)'
                    : isRisky
                      ? 'var(--fail-text)'
                      : 'var(--text-muted)',
                }}
              >
                {lineNumber}
              </span>
              <code style={{ color: 'var(--text)' }}>{line || ' '}</code>
            </div>
          );
        })}
      </pre>
    </div>
  );
};
