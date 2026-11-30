'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { pageThemeColor } from '@/lib/brand';
import { nextTheme, themeCookieString, type Theme } from '@/lib/theme';
import { changeTheme } from '@/lib/theme-transition';

type ThemeContextValue = {
  theme: Theme;
  cycleTheme: () => void;
  applyTheme: (theme: Theme) => void;
  selectTheme: (theme: Theme) => void;
};
const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside ThemeProvider');
  return value;
}

function stampBrowserBar(theme: Theme) {
  const color = pageThemeColor(theme);
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    if (meta.hasAttribute('media')) meta.removeAttribute('media');
    if (meta.content !== color) meta.content = color;
  }
}

export function ThemeProvider({initialTheme, children}: {initialTheme: Theme; children: ReactNode}) {
  const [theme, setTheme] = useState(initialTheme);
  const committed = useRef(initialTheme), desired = useRef(initialTheme);
  const applyTheme = useCallback((next: Theme) => {
    committed.current = next;
    desired.current = next;
    document.documentElement.dataset.theme = next;
    stampBrowserBar(next);
    try {document.cookie = themeCookieString(next, window.location.protocol === 'https:');}
    catch { /* The current view can still apply the preference. */ }
    setTheme(next);
  }, []);

  useEffect(() => {
    stampBrowserBar(committed.current);
    // A streamed viewport update can arrive after a local preference change.
    const head = new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes'
        ? (record.target as Element).matches('meta[name="theme-color"]')
        : [...record.addedNodes].some(node => node instanceof Element && node.matches('meta[name="theme-color"]')))) {
        stampBrowserBar(committed.current);
      }
    });
    head.observe(document.head, {childList: true, subtree: true, attributes: true, attributeFilter: ['content', 'media']});
    return () => head.disconnect();
  }, []);

  const selectTheme = useCallback((next: Theme) => {
    desired.current = next;
    // Even a choice equal to the painted preference must supersede any snapshot in flight.
    changeTheme(next, value => flushSync(() => applyTheme(value)), next !== committed.current);
  }, [applyTheme]);
  const cycleTheme = useCallback(() => selectTheme(nextTheme(desired.current)), [selectTheme]);
  const value = useMemo(() => ({theme, cycleTheme, applyTheme, selectTheme}), [theme, cycleTheme, applyTheme, selectTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
