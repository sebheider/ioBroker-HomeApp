/**
 * The theme HomeApp gives the web components (`WebComponentTheme` of `@iobroker/web-components`): light or dark
 * as the app shows it, the colors of its theme variables (styles/theme.css) and its font. The base class of the
 * components turns it into the CSS variables `--iob-…` of the element.
 */
import { useEffect, useState } from 'react';
import { toWebComponentTheme, type WebComponentTheme } from '@iobroker/web-components';

/** The accent colors of the app (violet as in its buttons and the HUD, the tones of styles/theme.css). */
const ACCENTS = {
  primary: '#7c5cff',
  primaryContrast: '#ffffff',
  secondary: '#22d3ee',
  secondaryContrast: '#06202a',
  error: '#f43f5e',
  warning: '#fb923c',
  info: '#38bdf8',
  success: '#34d399',
};

/**
 * Reads the theme from the page: `data-theme` of the document and the theme variables.
 *
 * @param doc the document (replaced in the tests)
 */
export function readHostTheme(doc: Document = document): WebComponentTheme {
  const root = doc.documentElement;
  const css = getComputedStyle(root);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const type = root.dataset.theme === 'light' ? 'light' : 'dark';
  return toWebComponentTheme({
    type,
    ...ACCENTS,
    background: v('--bg') || undefined,
    // the cards of the app are translucent; a component needs a solid color for its panels and dialogs
    paper: v('--bg2') || undefined,
    text: v('--fg') || undefined,
    textSecondary: v('--muted') || undefined,
    divider: v('--line') || undefined,
    fontFamily: doc.body ? getComputedStyle(doc.body).fontFamily : undefined,
    fontSize: parseFloat(css.fontSize) || 16,
    borderRadius: 12,
  });
}

/** The theme for React components; follows a switch between light and dark. */
export function useHostTheme(): WebComponentTheme {
  const [theme, setTheme] = useState(readHostTheme);
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      const next = readHostTheme();
      setTheme((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}
