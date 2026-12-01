import Link from 'next/link';
import type { ComponentProps, MouseEventHandler, ReactNode } from 'react';
import { cn } from './utils';
/**
 * A link drawn as the older button. Every prop is named, so nothing unreviewed reaches the link:
 * a raised link (`chonk`) keeps `ui-chonk`, `pg-chonk` and its tone and size, and a flat one keeps `ui-btn` with its tone and size.
 */
type ButtonLinkProps = {
  href: ComponentProps<typeof Link>['href']; children?: ReactNode; className?: string;
  variant?: 'default' | 'outline' | 'ghost' | 'destructive'; size?: 'default' | 'sm' | 'icon'; chonk?: boolean;
  prefetch?: ComponentProps<typeof Link>['prefetch']; replace?: boolean; scroll?: boolean; id?: string;
  'aria-label'?: string; 'aria-current'?: ComponentProps<'a'>['aria-current']; onClick?: MouseEventHandler<HTMLAnchorElement>;
};
export function ButtonLink({ href, children, className, variant, size = 'default', chonk = false, prefetch, replace, scroll, id, 'aria-label': label, 'aria-current': current, onClick }: ButtonLinkProps) {
  variant ??= className?.includes('button-secondary') ? 'outline' : 'default';
  const raised = chonk && size !== 'icon';
  return <Link href={href} prefetch={prefetch} replace={replace} scroll={scroll} id={id} aria-label={label} aria-current={current} onClick={onClick} className={cn(
      raised && 'ui-chonk pg-chonk',
      raised && (variant === 'destructive' ? 'pg-chonk-destructive' : variant === 'default' ? 'pg-chonk-primary' : 'pg-chonk-neutral'),
      raised && size === 'sm' && 'pg-chonk-sm',
      !raised && 'ui-btn',
      !raised && (variant === 'outline' ? 'ui-btn-outline' : variant === 'ghost' ? 'ui-btn-ghost' : variant === 'destructive' ? 'ui-btn-destructive' : 'ui-btn-default'),
      !raised && (size === 'sm' ? 'ui-btn-sm' : size === 'icon' ? 'ui-btn-icon pg-iconbtn' : 'ui-btn-md'),
      className)}>
    {raised ? <span>{children}</span> : children}
  </Link>;
}
