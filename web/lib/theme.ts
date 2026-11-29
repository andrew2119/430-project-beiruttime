/** The server and client share one cookie-backed, two-theme preference. */
export const THEMES = ['light', 'dark'] as const;
export type Theme = typeof THEMES[number];
export const THEME_COOKIE = 'bt-theme';
export const DEFAULT_THEME: Theme = 'light';
/** The browser bar matches the page canvas of each theme (`--bt-canvas`). */
export const THEME_PAGE_COLOR: Readonly<Record<Theme, string>> = { light: '#eef2f7', dark: '#14161a' };
export function parseTheme(value: string | undefined | null): Theme { return value === 'dark' ? 'dark' : DEFAULT_THEME; }
export function nextTheme(theme: Theme): Theme { return theme === 'light' ? 'dark' : 'light'; }
export function themeCookieString(theme: Theme, secure: boolean): string {
  return [`${THEME_COOKIE}=${theme}`, 'Path=/', 'Max-Age=31536000', 'SameSite=Lax', ...(secure ? ['Secure'] : [])].join('; ');
}
