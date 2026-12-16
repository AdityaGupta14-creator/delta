import React, { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, CheckCircle2, Loader2, XCircle } from 'lucide-react';

interface Ripple {
  id: number;
  x: number;
  y: number;
}

interface MotionButtonProps {
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  type?: 'button' | 'submit';
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  hasArrow?: boolean;
  feedback?: 'idle' | 'success' | 'error';
  className?: string;
  title?: string;
}

export const MotionButton: React.FC<MotionButtonProps> = ({
  children,
  onClick,
  type = 'button',
  variant = 'primary',
  disabled = false,
  loading = false,
  hasArrow = false,
  feedback = 'idle',
  className = '',
  title,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const isDisabled = disabled || loading;

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (isDisabled) return;
    if (!prefersReducedMotion) {
      const rect = e.currentTarget.getBoundingClientRect();
      const id = Date.now() + Math.random();
      setRipples((prev) => [
        ...prev.slice(-2),
        { id, x: e.clientX - rect.left, y: e.clientY - rect.top },
      ]);
      window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 190);
    }
    onClick?.(e);
  };

  const baseStyle: React.CSSProperties =
    variant === 'primary'
      ? {
          backgroundColor:
            feedback === 'success'
              ? 'var(--pass)'
              : feedback === 'error'
                ? 'var(--fail)'
                : 'var(--accent)',
          color: 'var(--accent-text)',
          borderColor: 'transparent',
        }
      : variant === 'danger'
        ? {
            backgroundColor: 'var(--fail-soft)',
            color: 'var(--fail-text)',
            borderColor: 'var(--fail-border)',
          }
        : {
            backgroundColor: 'var(--surface-elevated)',
            color: 'var(--text)',
            borderColor: 'var(--border-strong)',
          };

  return (
    <motion.button
      type={type}
      disabled={isDisabled}
      title={title}
      onClick={handleClick}
      style={baseStyle}
      whileHover={
        isDisabled || prefersReducedMotion
          ? undefined
          : {
              y: -1,
              boxShadow:
                variant === 'primary'
                  ? '0 4px 16px var(--accent-glow)'
                  : '0 2px 10px rgba(0, 0, 0, 0.25)',
            }
      }
      whileTap={isDisabled || prefersReducedMotion ? undefined : { scale: 0.97 }}
      transition={{ duration: 0.14, ease: 'easeOut' }}
      className={`group relative inline-flex items-center justify-center gap-2 overflow-hidden rounded-lg border px-4 py-2 text-[14px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
    >
      {/* Subtle click ripple */}
      {!prefersReducedMotion &&
        ripples.map((r) => (
          <motion.span
            key={r.id}
            initial={{ scale: 0, opacity: 0.35 }}
            animate={{ scale: 4, opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="pointer-events-none absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white"
            style={{ left: r.x, top: r.y }}
          />
        ))}

      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
      {!loading && feedback === 'success' && (
        <motion.span
          initial={prefersReducedMotion ? false : { scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.15 }}
        >
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
        </motion.span>
      )}
      {!loading && feedback === 'error' && (
        <motion.span
          initial={prefersReducedMotion ? false : { x: -3 }}
          animate={{ x: 0 }}
          transition={{ duration: 0.15 }}
        >
          <XCircle className="h-4 w-4" aria-hidden="true" />
        </motion.span>
      )}

      <span className="relative z-10">{children}</span>

      {hasArrow && !loading && (
        <ArrowRight
          className="relative z-10 h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      )}
    </motion.button>
  );
};
