import React from 'react';
import { Separator } from 'react-resizable-panels';
import { GripHorizontal, GripVertical } from 'lucide-react';

interface ResizableHandleProps {
  direction?: 'horizontal' | 'vertical';
  label?: string;
}

export const ResizableHandle: React.FC<ResizableHandleProps> = ({
  direction = 'horizontal',
  label = 'Resize panels',
}) => {
  const isVerticalBar = direction === 'horizontal';
  return (
    <Separator
      aria-label={label}
      className="group select-none"
      title="Drag or use arrow keys to resize"
    >
      <div
        className="flex items-center justify-center rounded-sm transition-opacity opacity-55 group-hover:opacity-100 group-focus-visible:opacity-100"
        style={{ color: 'var(--text-secondary)' }}
      >
        {isVerticalBar ? (
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <GripHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </div>
    </Separator>
  );
};
