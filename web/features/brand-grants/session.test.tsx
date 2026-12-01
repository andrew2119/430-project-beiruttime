import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

// The README's privacy contract is the oracle: when access changes, no record read under the old access stays
// on screen, and nothing is written to browser storage. A page that kept earlier pages across a session change
// would still list request-0001 for the second person.

// A minimal host keeps this mounted check independent of browser layout.
class Host {
  nodeType = 1;
  nodeName = 'DIV';
  tagName = 'DIV';
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  ownerDocument = documentHost;
  parentNode: Host | null = null;
  childNodes: Host[] = [];
  style = {};
  constructor(public textContent = '') {}
  appendChild(child: Host) { child.parentNode = this; this.childNodes.push(child); return child; }
  removeChild(child: Host) { this.childNodes = this.childNodes.filter(item => item !== child); return child; }
  insertBefore(child: Host, before: Host) { child.parentNode = this; this.childNodes.splice(this.childNodes.indexOf(before), 0, child); return child; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  removeEventListener() {}
}
const documentHost = {
  nodeType: 9, addEventListener() {}, removeEventListener() {},
  createElement: () => new Host(),
  createTextNode: (text: string) => Object.assign(new Host(text), { nodeType: 3 }),
  activeElement: null,
};

type Item = {request_id:string;quote_id:string;total_minor:number;currency:string;accepted_at:string;grant:null};
const seen = vi.hoisted(() => ({
  fingerprint: 'first-access',
  pages: {} as Record<string, {items:Item[];next_cursor:string|null}>,
  requests: [] as string[],
  buttons: [] as {children:ReactNode;onClick?:()=>void}[],
}));
const text = (node:ReactNode):string => typeof node === 'string' ? node
  : node && typeof node === 'object' && 'props' in node ? text((node as ReactElement<{children?:ReactNode}>).props.children) : '';
vi.mock('@beirut-time/ui/foundation', () => ({
  Badge: () => null, ButtonLink: () => null, RowSkeleton: () => null, State: () => null,
  Button: (props:{children:ReactNode;onClick?:()=>void}) => { seen.buttons.push(props); return null; },
  Card: ({children}:{children:ReactNode}) => children, CardHead: () => null,
  CardActions: ({children}:{children:ReactNode}) => children,
  Facts: ({items}:{items:{key:string;value:ReactNode}[]}) => { seen.requests.push(text(items.find(item => item.key === 'request')?.value)); return null; },
  formatDateTime: String, formatMoney: String, formatNumber: String,
}));
vi.mock('@/shell/foundation/page', () => ({
  PageFrame: ({children}:{children:ReactNode}) => children, PageHeader: () => null, PageBody: ({children}:{children:ReactNode}) => children,
}));
vi.mock('@/shell/foundation/operations-tabs', () => ({ OperationsTabs: () => null }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));
vi.mock('@/lib/page-speed/arrival', () => ({ AnswerArrival: ({children}:{children:ReactNode}) => children }));
vi.mock('@/features/identity/session', () => ({
  useSession: () => ({access_fingerprint: seen.fingerprint}),
  useSessionState: () => 'authenticated', refreshSession: vi.fn(), authenticatedRequest: vi.fn(),
}));
vi.mock('@/lib/page-speed/read', () => ({
  usePageRead: (read:{key:unknown[]}) => {
    const [, fingerprint, cursor] = read.key;
    const data = seen.pages[`${fingerprint}|${cursor}`];
    return {isPending: !data, isError: false, isFetching: false, error: null, data, refetch: vi.fn()};
  },
}));
import GrantsView from './view';

const item = (request:string):Item => ({request_id:request,quote_id:'quote-'+request,total_minor:125000,currency:'USD',
  accepted_at:'2026-11-30T10:00:00Z',grant:null});

afterEach(() => vi.unstubAllGlobals());

it('shows nothing read under the old access after the session changes and stores nothing in the browser', async () => {
  const stored:string[] = [];
  const storage = {setItem: (key:string) => { stored.push(key); }, getItem: () => null, removeItem() {}, clear() {}, key: () => null, length: 0};
  vi.stubGlobal('document', documentHost);
  vi.stubGlobal('window', {event: undefined, HTMLIFrameElement: class {}, localStorage: storage, sessionStorage: storage});
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  seen.pages = {
    'first-access|null': {items:[item('request-0002')], next_cursor:'older'},
    'first-access|older': {items:[item('request-0001')], next_cursor:null},
    'second-access|null': {items:[item('request-0003')], next_cursor:null},
  };
  const root = createRoot(new Host() as unknown as HTMLElement);
  const render = async () => { seen.requests = []; seen.buttons = []; await act(async () => root.render(<GrantsView/>)); };
  await render();
  expect(seen.requests).toEqual(['request-0002']);
  const older = seen.buttons.find(button => text(button.children) === 'Show older accepted quotes');
  await act(async () => older!.onClick!());
  await render();
  // The older page joins the list under the first access.
  expect(seen.requests).toEqual(['request-0002', 'request-0001']);
  seen.fingerprint = 'second-access';
  await render();
  expect(seen.requests).toEqual(['request-0003']);
  expect(stored).toEqual([]);
  await act(async () => root.unmount());
  seen.fingerprint = 'first-access';
});
