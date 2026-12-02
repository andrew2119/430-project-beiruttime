'use client';
import type { Locale } from '@/lib/i18n';
import { ShellInstall } from './foundation/install';
import { ShellUpdates } from './foundation/updates';
import { ConnectivityBanner } from './foundation/connectivity';
/** The footer install row, drawn by the shared shell's own install control. */
export function PwaInstall({locale}:{locale:Locale}) {
 return <ShellInstall locale={locale}/>;
}
/** The update notice and the offline banner, drawn by the shared shell's own parts. */
export function Pwa({locale}:{locale:Locale}) {
 return <><ConnectivityBanner locale={locale}/><ShellUpdates locale={locale}/></>;
}
