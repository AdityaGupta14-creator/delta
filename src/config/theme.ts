/**
 * Theme configuration for Bot Pre-Flight Test (Delta Exchange Dark Terminal Palette).
 *
 * The primary accent colour is defined as a single CSS custom property
 * (`--accent`) in `src/index.css` (default `#ff7a00`).
 */
export const THEME = {
  accentVar: '--accent',
  accent: 'var(--accent)',
  surfaces: {
    app: '#0d1015',
    panel: '#14171c',
    elevated: '#1b1f26',
    input: '#0d1015',
    border: '#252a34',
    borderStrong: '#323946',
  },
  status: {
    pass: '#0ecb81',
    fail: '#f6465d',
    cantCheck: '#f59e0b',
  },
  text: {
    primary: '#f0f2f5',
    secondary: '#8b94a5',
    muted: '#565e6d',
  },
} as const;
