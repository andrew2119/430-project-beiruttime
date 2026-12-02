import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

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

const state = vi.hoisted(() => ({ discovery: [] as string[], titles: [] as string[] }));
const BUYER = 'buyer-1';
const order = (id: string, listing: string, buyer: string, kind = 'watch') =>
  ({ id, listing_id: listing, buyer_id: buyer, order_kind: kind, state: 'paid', total_minor: 100000, currency: 'USD', organization_id: null, quote_id: null });
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));
vi.mock('@/lib/page-speed/arrival', () => ({ AnswerArrival: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock('@/shell/foundation/page', () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { PageBody: Box, PageFrame: Box, PageHeader: () => null };
});
vi.mock('@/features/audit-references/read', () => ({ businessesRead: () => ({ key: ['businesses'], ask: async () => [] }) }));
vi.mock('@/features/buy-now/api', () => ({ watchSummary: (watch: { name: string }) => ({ name: watch.name }) }));
vi.mock('@/features/buy-now/money', () => ({ formatMinor: () => '$1,000' }));
vi.mock('./styles.css', () => ({}));
vi.mock('./links', () => ({ OrderLinks: () => null }));
vi.mock('./gate', () => ({
  ReadFailed: () => null,
  SignedIn: ({ children }: { children: (session: unknown) => ReactNode }) =>
    <>{children({ access_fingerprint: 'scope', principal: { actor: { subject_id: BUYER }, organization_grants: [] } })}</>,
}));
vi.mock('./care-job', () => ({
  isCareJob: (kind: string) => kind === 'service_job' || kind === 'customization_job',
  careJobName: () => 'Service job', CareDiagnosis: () => null, useCareJob: () => ({ data: undefined }),
}));
// A watch that has been sold is no longer served by the public discovery read: it answers 404.
vi.mock('./read', async () => {
  const { ApiError } = await vi.importActual<typeof import('../../lib/api/client')>('../../lib/api/client');
  const read = (key: unknown[], ask: (...args: never[]) => unknown) => ({ key, ask });
  return {
    ordersRead: () => read(['orders'], async () => ({ items: [
      order('o1', 'listing-1', BUYER), order('o2', 'listing-2', BUYER), order('o3', 'listing-3', BUYER, 'service_job'),
      order('o4', 'listing-4', 'someone-else')] })),
    orderWatchRead: (listing: string) => read(['watch', listing], async () => { state.discovery.push(listing); throw new ApiError(404, 'not_found', 'Not found'); }),
    ownedTitlesRead: (_scope: string, ids: string) => read(['titles', ids], async () => {
      state.titles.push(ids);
      return { items: [{ id: 'listing-1', brand: 'Seiko', model: '5 Automatic', reference: null }, { id: 'listing-2', brand: 'Omega', model: 'Seamaster', reference: null }] };
    }),
  };
});
vi.mock('@/lib/page-speed/read', async () => {
  const { useQuery } = await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return { usePageRead: (read: { key: string[]; ask: (signal: AbortSignal) => Promise<unknown> } | null) =>
    useQuery({ queryKey: read?.key ?? ['none'], queryFn: read ? ({ signal }) => read.ask(signal) : undefined, enabled: !!read, retry: false }) };
});
vi.mock('@beirut-time/ui/foundation', () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Badge: Box, Card: Box, State: Box, RowSkeleton: () => null, Select: () => null,
    ButtonLink: ({ children }: { children?: ReactNode }) => <a>{children}</a>,
  };
});
import OrdersList from './list';

let root: Root, container: TestNode, cache: QueryClient;
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); }); }
async function mount() {
  state.discovery = []; state.titles = [];
  const document = new TestDocument(); container = document.createElement('div');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} });
  document.defaultView = window;
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => root.render(<QueryClientProvider client={cache}><OrdersList /></QueryClientProvider>));
  await settle();
}
function nodes(node: TestNode): TestNode[] { return [node, ...node.childNodes.flatMap(nodes)]; }
const headings = () => nodes(container).filter(node => node.tagName === 'H2').map(node => node.textContent);
afterEach(async () => { if (root) await act(async () => root.unmount()); cache?.clear(); vi.unstubAllGlobals(); });

it("names the buyer's sold watches by their real titles without asking discovery for them, in one batched read", async () => {
  await mount();
  expect(headings().slice(0, 2)).toEqual(['Seiko 5 Automatic', 'Omega Seamaster']);
  expect(state.titles).toEqual(['listing-1,listing-2']);
  // Only the row the buyer did not buy still asks the public read; neither of the buyer's own rows nor the care job does.
  expect(state.discovery).toEqual(['listing-4']);
});
