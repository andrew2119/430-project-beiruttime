'use client';
import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';

/** Keep this private workspace mounted through a same-route language change. */
export function useWorkspaceLocaleNavigation() {
  const router = useRouter(), pathname = usePathname();
  const destination = useRef<string | null>(null);
  useEffect(() => {
    if (destination.current === pathname) {
      destination.current = null;
      router.refresh();
    }
  }, [pathname, router]);
  useEffect(() => {
    function navigate(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[hreflang]') : null;
      if (!anchor || anchor.target || anchor.download || !['en', 'ar'].includes(anchor.hreflang)) return;
      const current = new URL(window.location.href), next = new URL(anchor.href, current);
      if (next.origin !== current.origin || next.pathname.replace(/^\/(en|ar)(?=\/|$)/, '') !== current.pathname.replace(/^\/(en|ar)(?=\/|$)/, '')) return;
      event.preventDefault();
      event.stopPropagation();
      document.cookie = `bt-locale=${anchor.hreflang}; Path=/; Max-Age=31536000; SameSite=Lax`;
      destination.current = next.pathname;
      router.push(next.pathname + next.search + next.hash, {scroll: false});
    }
    document.addEventListener('click', navigate, true);
    return () => document.removeEventListener('click', navigate, true);
  }, [router]);
}
