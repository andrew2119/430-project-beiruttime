import type { Locale } from '@/lib/i18n';

export type RouteDeclaration = Readonly<{
  route: string;
  mode: 'off' | 'static' | 'code-only' | 'safe-first-read' | 'on-open';
  query?: readonly string[];
  read?: string;
}>;
export type RouteMatch = Readonly<{
  entry: RouteDeclaration;
  params: Readonly<Record<string, string>>;
  locale: Locale;
  query: URLSearchParams;
  address: string;
}>;

const segmentName = /^\[([a-zA-Z][a-zA-Z0-9_]*)\]$/;
const literal = /^[a-z0-9_-]+$/;
const queryName = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const invalidAddress = /[\\\s#]|%(?![\da-f]{2})/i;

export function compileRouteRegistry(entries: readonly RouteDeclaration[]) {
  const shapes = new Set<string>();
  const compiled = entries.map(candidate => {
    const {route, mode, read} = candidate;
    const keys = [...new Set(candidate.query)];
    const entry = Object.freeze({...candidate, query: Object.freeze(keys)});
    if (!route.startsWith('/') || !['off', 'static', 'code-only', 'safe-first-read', 'on-open'].includes(mode)
      || (mode === 'safe-first-read' ? !read || !/^[\w.-]+$/.test(read) : read !== undefined)
      || keys.some(key => !queryName.test(key))) throw new Error(`Invalid delivery declaration: ${route}`);
    const pieces = route === '/' ? [] : route.slice(1).split('/');
    const names = new Set<string>();
    const parts = pieces.map(piece => {
      const name = segmentName.exec(piece)?.[1];
      if (name) {
        if (names.has(name)) throw new Error(`Repeated delivery parameter: ${route}`);
        names.add(name);
        return {name, text: ''};
      }
      if (!literal.test(piece)) throw new Error(`Unsupported delivery segment: ${route}`);
      return {text: piece, name: undefined};
    });
    const shape = parts.map(part => part.name ? '[]' : part.text).join('/');
    if (shapes.has(shape)) throw new Error(`Conflicting delivery declaration: ${route}`);
    shapes.add(shape);
    const rank = parts.map(part => part.name ? '1' : '0').join('');
    return {entry, parts, rank};
  }).sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);

  return (address: string): RouteMatch | null => {
    if (!address.startsWith('/') || address.startsWith('//') || address.length > 2048 || invalidAddress.test(address)) return null;
    const [pathname, ...tail] = address.split('?');
    const encoded = pathname.slice(1).replace(/\/$/, '');
    const segments = encoded ? encoded.split('/') : [];
    const prefix = segments[0];
    const locale: Locale = prefix === 'ar' ? 'ar' : 'en';
    if (prefix === 'ar' || prefix === 'en') segments.shift();
    let decoded: string[];
    try { decoded = segments.map(part => decodeURIComponent(part)); } catch { return null; }
    if (decoded.some(part => !part || part === '.' || part === '..' || /[/\\?#\u0000-\u0020\u007f]/.test(part))) return null;
    for (const {entry, parts} of compiled) {
      if (parts.length !== decoded.length || parts.some((part, at) => !part.name && part.text !== decoded[at])) continue;
      const query = new URLSearchParams(tail.join('?'));
      const seen = new Set<string>();
      for (const [key, value] of query) {
        if (!entry.query.includes(key) || seen.has(key) || value.length > 256 || /[\u0000-\u001f\u007f\ufffd]/.test(value)) return null;
        seen.add(key);
      }
      query.sort();
      const params = Object.freeze(Object.fromEntries(parts.flatMap(({name}, at) => name ? [[name, decoded[at]]] : [])));
      const path = `${prefix === 'ar' || prefix === 'en' ? `/${prefix}` : ''}${decoded.map(part => `/${encodeURIComponent(part)}`).join('')}` || '/';
      const search = query.toString();
      return {entry, params, locale, query, address: `${path}${search ? `?${search}` : ''}`};
    }
    return null;
  };
}
