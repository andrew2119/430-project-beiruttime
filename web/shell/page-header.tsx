'use client';
/* The older page-header entry point. The header itself lives in foundation/page.tsx;
 * this adapter keeps the older call sites' names (`nav` for the tab row) and the list
 * page's layout wrapper. */
import type { ReactNode } from 'react';
import { PageHeader as Header, type PageHeaderProps as HeaderProps } from './foundation/page';
export { HeaderTabs, type HeaderAction } from './foundation/page';

export type PageHeaderProps = Omit<HeaderProps, 'tabs'> & { nav?: ReactNode };

export function PageHeader({ title, count, sub, back, family, lead, media, tag, actions, tools, views, search, nav, status, notice }: PageHeaderProps) {
  return <Header title={title} count={count} sub={sub} back={back} family={family} lead={lead} media={media} tag={tag} actions={actions}
    tools={tools} views={views} search={search} tabs={nav} status={status} notice={notice}/>;
}

/** The list pages' layout: the shared list frame, under one of the page looks in use.
 * Each look is spelled out whole so the class a page gets is always a known one. */
export type PageLayoutLook =
  'auction-feature auction-studio' | 'auction-policy-page' | 'bo-page' | 'buyer-workspace' | 'checkout-page' | 'discovery-page' | 'identity-page' | 'l07' | 'l14-desk' | 'le-page' | 'ops-page' | 'pg-home-page' | 'request-page' | 'withdrawal-page';
export function PageLayout({ children, className }: { children: ReactNode; className?: PageLayoutLook }) {
  const look = className === 'auction-feature auction-studio' ? 'pg-list-page auction-feature auction-studio'
    : className === 'auction-policy-page' ? 'pg-list-page auction-policy-page'
    : className === 'bo-page' ? 'pg-list-page bo-page'
    : className === 'buyer-workspace' ? 'pg-list-page buyer-workspace'
    : className === 'checkout-page' ? 'pg-list-page checkout-page'
    : className === 'discovery-page' ? 'pg-list-page discovery-page'
    : className === 'identity-page' ? 'pg-list-page identity-page'
    : className === 'l07' ? 'pg-list-page l07'
    : className === 'l14-desk' ? 'pg-list-page l14-desk'
    : className === 'le-page' ? 'pg-list-page le-page'
    : className === 'ops-page' ? 'pg-list-page ops-page'
    : className === 'pg-home-page' ? 'pg-list-page pg-home-page'
    : className === 'request-page' ? 'pg-list-page request-page'
    : className === 'withdrawal-page' ? 'pg-list-page withdrawal-page'
    : 'pg-list-page';
  return <div className={look}>{children}</div>;
}
