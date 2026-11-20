import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(),usePathname:()=>'/en/seller/dashboard',useRouter:()=>({push:vi.fn(),refresh:vi.fn()})}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
import { PageReadProvider } from '@/lib/page-speed/provider';
import Workspace from './view';
import DashboardPage from '../../app/(seller-dashboard)/seller/dashboard/page';

describe('dashboard workspace composition',()=>{
  it('renders signed out through the real shared read and arrival boundary',()=>{
    const html=renderToStaticMarkup(createElement(PageReadProvider,null,createElement(Workspace)));
    expect(html).toContain('Access unavailable');
    expect(html).toContain('data-page-answer');
  });
  it('requires the shared provider even when signed out',()=>{
    expect(()=>renderToStaticMarkup(createElement(Workspace))).toThrow('Page reads require the shared page scope');
  });
  it('opens the dashboard within the root shared read scope',()=>{
    const html=renderToStaticMarkup(createElement(PageReadProvider,null,createElement(DashboardPage)));
    expect(html).toContain('Sales workspace');
    expect(html).toContain('Access unavailable');
    expect(html).toContain('data-page-answer');
    expect(html).not.toContain('<main');
    expect(html).not.toContain('<aside');
  });
});
