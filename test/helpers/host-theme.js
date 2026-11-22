/**
 * The host themes the panel is tested against.
 *
 * These are the installed host's own light and dark palettes, transcribed from
 * its CSS custom properties (`@openchamber/web` `--background`, `--foreground`,
 * `--primary`, ...). The host resolves each `oklch()` value to a computed colour
 * before it sends `theme.tokens`, so the hex values here are what the panel
 * actually receives over the guest protocol. Keeping them in one place lets the
 * contrast test and the frame test prove the same two themes.
 */

/** A host theme payload: the `mode` and the `tokens` object of a `ready` event. */
export const HOST_THEMES = {
  dark: {
    mode: 'dark',
    tokens: {
      background: '#110c0b',
      elevated: '#181210',
      foreground: '#d3cdbf',
      muted: '#b5ada0',
      subtle: '#302a28',
      border: '#352f2d',
      hover: '#302a28',
      selection: '#302a28',
      focus: '#e5a900',
      primary: '#e5a900',
      mutedSurface: '#3a3432',
      elevatedForeground: '#d3cdbf',
      active: '#302a28',
      selectionForeground: '#d3cdbf',
      primaryForeground: '#110c0b',
      primaryText: '#e5a900',
      successText: '#34d399',
      warningText: '#fbbf24',
      errorText: '#f87171',
      infoText: '#60a5fa',
      success: '#34d399',
      warning: '#fbbf24',
      error: '#f87171',
      info: '#60a5fa',
      font: 'sans-serif',
      fontFamily: 'sans-serif',
      fontSize: '14px',
      mono: 'monospace',
      radius: '9px',
    },
  },
  light: {
    mode: 'light',
    tokens: {
      background: '#fbf4e6',
      elevated: '#fefcf4',
      foreground: '#2a1e1a',
      muted: '#5f524c',
      subtle: '#ece3d6',
      border: '#d7ccc0',
      hover: '#ece3d6',
      selection: '#ece3d6',
      focus: '#e66200',
      primary: '#e66200',
      mutedSurface: '#e4ddd3',
      elevatedForeground: '#2a1e1a',
      active: '#ece3d6',
      selectionForeground: '#2a1e1a',
      primaryForeground: '#fefcf4',
      primaryText: '#e66200',
      successText: '#1f7a45',
      warningText: '#8a6100',
      errorText: '#b3241c',
      infoText: '#1f5fa8',
      success: '#2ea043',
      warning: '#b8860b',
      error: '#df000d',
      info: '#2563eb',
      font: 'sans-serif',
      fontFamily: 'sans-serif',
      fontSize: '14px',
      mono: 'monospace',
      radius: '9px',
    },
  },
};

/** The `theme` half of a `ready` payload for one mode. */
export function hostTheme(mode) {
  const theme = HOST_THEMES[mode];
  if (!theme) throw new Error(`unknown host theme: ${mode}`);
  return { mode: theme.mode, tokens: { ...theme.tokens } };
}
