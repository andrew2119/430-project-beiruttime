'use client';

import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { Locale } from '@beirut-time/i18n';
import { useAfterPagePaint } from '@/lib/page-speed/loader';
import { LocaleProvider } from '../locale-context';
import { InstallPromptProvider } from '../install-prompt-provider';
import * as updates from './updates';

type Report = ComponentType;
type ReportLoader = () => Promise<Report>;
const reportExport: unknown = Reflect.get(updates, 'loadPageVitals');
const loadReport = typeof reportExport === 'function' ? reportExport as ReportLoader : undefined;

function DeferredVitals() {
  const ready = useAfterPagePaint();
  const [report, setReport] = useState<Report | 'unavailable'>();
  useEffect(() => {
    if (!ready || !loadReport) return;
    let live = true;
    void Promise.resolve().then(loadReport).then(Component => {
      if (live) setReport(() => Component);
    }).catch(() => {if (live) setReport('unavailable');});
    return () => {live = false;};
  }, [ready]);
  if (!loadReport || report === 'unavailable') return <span hidden data-bt-vitals="unavailable"/>;
  const ReportView = report;
  return ReportView ? <ReportView/> : null;
}

export function FoundationProviders({locale, children}: {locale: Locale; children: ReactNode}) {
  return <LocaleProvider locale={locale}><InstallPromptProvider>{children}</InstallPromptProvider><DeferredVitals/></LocaleProvider>;
}
