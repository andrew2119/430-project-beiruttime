'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import type { Session } from '@contracts/contracts-identity/accounts';
import { refreshReadsMatching } from '@/lib/page-speed/memory';
import { popupFor, type Popup } from './messages';
import { listsAbout } from './refresh';
import { shelvesFor, sourcesFor, viewerOf, type Get } from './sources';
import { memoryKey, restore, type Fresh } from './tracking';
import { LIVE_POPUP_SHOWN, type LivePopupShown } from './popup-event';
import { createWatch, keepWatching } from './watch';

/** The pause between one pass ending and the next beginning. */
const PAUSE_MS = 3000;
/** Long enough to read aloud; the timer also waits while the pointer rests on it. */
const SHOWN_MS = 12_000;

type Here = { locale: Locale; push: (href: string) => void };

/** Watches one signed-in account's records until the returned function stops it. What it has seen
 * stays in this tab's own storage, so a reload repeats nothing. */
function watchDeals(session: Session, here: () => Here) {
  const stop = new AbortController(), { signal } = stop;
  const get: Get = <T,>(path: string) => authenticatedRequest<T>(path, { signal, accessFingerprint: session.access_fingerprint });
  const viewer = viewerOf(session), memory = memoryKey(viewer.id), shown = new Set<string>();
  let saved: string | null = null;
  try { saved = sessionStorage.getItem(memory); } catch { /* No storage: this load starts afresh. */ }
  const seen = restore(saved);
  const show = ({ key, state, deal }: Fresh, popup: Popup) => {
    window.dispatchEvent(new CustomEvent<LivePopupShown>(LIVE_POPUP_SHOWN, { detail: { kind: deal.kind } }));
    return shown.add(toast(popup.title, {
      id: `live-deal:${key}:${state}`, description: popup.description, durationMs: SHOWN_MS,
      action: {
        label: popup.action,
        run: () => {
          void Promise.resolve(typeof popup.href === 'string' ? popup.href : popup.href())
            .then(href => { if (!signal.aborted) here().push(`/${here().locale}${href}`); });
        },
      },
    }));
  };
  /** One read's news is written together and shown in its own order. */
  const announce = async (fresh: Fresh[]) => {
    const written = await Promise.all(fresh.map(deal => popupFor(deal.deal, here().locale, get)));
    if (signal.aborted) return;
    written.forEach((popup, at) => show(fresh[at], popup));
    // The list each pop-up is about catches up with it, on the same pass.
    for (const { deal } of fresh) refreshReadsMatching(listsAbout(deal));
  };
  const watch = createWatch({
    sources: sourcesFor(viewer, get), shelves: shelvesFor(viewer, get), seen, signal,
    visible: () => document.visibilityState === 'visible',
    save: () => { try { sessionStorage.setItem(memory, JSON.stringify(seen)); } catch { /* Kept for this load only. */ } },
    announce,
  });
  keepWatching(watch.pass, { signal, page: document, pause: PAUSE_MS });
  // One account's news does not stay on screen for whoever signs in next.
  return () => { stop.abort(); for (const id of shown) toast.dismiss(id); };
}

/** Pops up what happens to this account's deals while the tab is open. It draws nothing itself:
 * the pop-ups are the shell's own notifications. */
export function LiveDeals({ locale }: { locale: Locale }) {
  const session = useSession(), router = useRouter();
  const latest = useRef({ session, locale, router });
  useEffect(() => { latest.current = { session, locale, router }; });
  const scope = session?.access_fingerprint ?? null;
  useEffect(() => {
    const signedIn = latest.current.session;
    if (!scope || !signedIn) return;
    return watchDeals(signedIn, () => ({ locale: latest.current.locale, push: href => latest.current.router.push(href) }));
  }, [scope]);
  return null;
}
