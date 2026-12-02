import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api/client';

// Minimal document for mounted state checks, as in the other request-draft tests.
class TestNode {
  nodeType = 1;
  nodeName: string;
  tagName: string;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  ownerDocument: TestDocument;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  style = {};
  attributes: Record<string, string> = {};
  private text = '';
  constructor(name: string, document: TestDocument) { this.nodeName = this.tagName = name.toUpperCase(); this.ownerDocument = document; }
  appendChild(node: TestNode) { node.parentNode = this; this.childNodes.push(node); return node; }
  removeChild(node: TestNode) { this.childNodes.splice(this.childNodes.indexOf(node), 1); node.parentNode = null; return node; }
  insertBefore(node: TestNode, before: TestNode) { node.parentNode = this; this.childNodes.splice(this.childNodes.indexOf(before), 0, node); return node; }
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { delete this.attributes[name]; }
  addEventListener() {}
  removeEventListener() {}
  get textContent(): string { return this.text + this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value: string) { this.text = value; this.childNodes = []; }
}
class TestDocument {
  nodeType = 9;
  activeElement = null;
  defaultView = {};
  createElement(name: string) { return new TestNode(name, this); }
  createElementNS(_namespace: string, name: string) { return this.createElement(name); }
  createTextNode(text: string) { const node = new TestNode('#text', this); node.nodeType = 3; node.textContent = text; return node; }
  addEventListener() {}
  removeEventListener() {}
}

const state = vi.hoisted(() => ({ titles: 'ok' as 'ok' | 'down', asked: [] as string[], discovery: [] as string[] }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: 'buyer' }) }));
// A listing that is no longer served answers 404 to the public discovery read; this page must not ask for it.
vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/client')>('../../lib/api/client');
  return { ...actual, request: async (url: string) => { state.discovery.push(url); throw new actual.ApiError(404, 'not_found', 'Not found'); } };
});
vi.mock('@/features/identity/session', () => ({
  authenticatedRequest: async (url: string) => {
    state.asked.push(url);
    if (url.includes('/customization-watches/')) {
      return {
        request_id: 'request', watch_context: 'owned_watch', request_revision: 1, binding_revision: 1, watch_id: 'watch-1', link: null,
        watches: [{ order_id: 'order-1', watch_id: 'watch-1', listing_id: 'listing-1', released_at: '2026-03-02T10:00:00Z' }],
      };
    }
    if (state.titles === 'down') throw new ApiError(503, 'unavailable', 'down');
    return { items: [{ id: 'listing-1', brand: 'Seiko', model: '5 Automatic', reference: 'SNK-809' }] };
  },
}));
vi.mock('@beirut-time/ui/foundation', async () => {
  const { formatDate } = await vi.importActual<typeof import('@beirut-time/ui/foundation')>('@beirut-time/ui/foundation');
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    formatDate, StatusBadge: Box,
    Button: ({ children, onClick, disabled }: { children?: ReactNode; onClick?: () => void; disabled?: boolean }) => <button onClick={onClick} disabled={disabled}>{children}</button>,
    State: ({ body, children }: { body: string; children?: ReactNode }) => <div>{body}{children}</div>,
    Select: ({ options, label }: { options?: { value: string; label: string }[]; label?: string }) => <span aria-label={label} data-options={JSON.stringify(options ?? [])} />,
  };
});
import LinkWatch from './link-watch';

let root: Root, container: TestNode, cache: QueryClient;
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); }); }
async function mount() {
  state.asked = []; state.discovery = [];
  const document = new TestDocument(); container = document.createElement('div');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} });
  document.defaultView = window;
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => root.render(<QueryClientProvider client={cache}><LinkWatch requestId="request" onDenied={() => {}} /></QueryClientProvider>));
  await settle();
}
function nodes(node: TestNode): TestNode[] { return [node, ...node.childNodes.flatMap(nodes)]; }
function options(): { label: string }[] {
  const select = nodes(container).find(node => node.attributes['aria-label'] === 'Your watch');
  return JSON.parse(select!.attributes['data-options']);
}
afterEach(async () => { if (root) await act(async () => root.unmount()); cache?.clear(); vi.unstubAllGlobals(); });

it("names an owned watch by its real title when its listing is no longer served, without asking discovery for it", async () => {
  await mount();
  expect(options()[0].label).toMatch(/^Seiko 5 Automatic · Bought /);
  expect(container.textContent).toContain('Seiko 5 Automatic');
  expect(options()[0].label).not.toMatch(/^Watch ·/);
  expect(state.discovery).toEqual([]);
  const titleReads = state.asked.filter(url => url.includes('owned-watch-titles'));
  expect(titleReads).toEqual(['/api/web/v1/catalog/v1/buyer/owned-watch-titles?ids=listing-1']);
});

it('falls back to the plain word without any discovery read when the titles cannot be read', async () => {
  state.titles = 'down';
  try {
    await mount();
    expect(options()[0].label).toMatch(/^Watch · Bought /);
    expect(state.discovery).toEqual([]);
  } finally { state.titles = 'ok'; }
});
