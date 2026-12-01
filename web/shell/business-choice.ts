'use client';
import { useSyncExternalStore } from 'react';

/*
 * The business a member of several last chose to work for, kept for this tab so the next business
 * page and the side menu stay with it. Only a choice the person made, or a link that named the
 * business, is kept; every reader still checks that the business is one of the person's own.
 */
const KEY = 'bt.business.choice';
const listeners = new Set<() => void>();
let kept: string | null = null;

function stored(): string | null {
  try { return window.sessionStorage.getItem(KEY); } catch { return null; }
}

export function chooseBusiness(organization: string) {
  if (!organization || (kept ?? stored()) === organization) return;
  kept = organization;
  try { window.sessionStorage.setItem(KEY, organization); } catch { /* The choice lasts for this page only. */ }
  listeners.forEach(run => run());
}

const subscribe = (run: () => void) => { listeners.add(run); return () => { listeners.delete(run); }; };

/** The business last chosen in this tab, or null before any choice and on the server. */
export function useChosenBusiness(): string | null {
  return useSyncExternalStore(subscribe, () => kept ?? stored(), () => null);
}
