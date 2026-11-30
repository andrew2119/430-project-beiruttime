import {expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import ProxyBidSlot from './proxy-bid';
vi.mock('./session',()=>({useBuyerSession:()=>({state:'signed-out',signedIn:false,fingerprint:null,roles:[]})}));

it('renders the public watch slot without a page-read provider',()=>{
  const html=renderToStaticMarkup(<ProxyBidSlot locale="en" resourceId="00000000-0000-4000-8000-000000000001"/>);
  expect(html).toContain('Private maximum bid');
  expect(html).toContain('Loading');
});
