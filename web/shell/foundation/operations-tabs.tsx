'use client';
import type { ComponentProps } from 'react';
import { Banknote, CheckCheck, ClipboardList, Gavel, LayoutDashboard, ShieldAlert, ShieldCheck, Watch } from 'lucide-react';
import type { Locale } from '@/lib/i18n';
import { stripLocale } from '@/shell/paths';
import { SHELL_COPY } from './copy';
import { HeaderTabs } from './page';

type HeaderTabItem = ComponentProps<typeof HeaderTabs>['items'][number];

/** The one operations tab row, in the same order on every operations page. */
const OPERATIONS = [
  {href:'/operations/dashboard',icon:LayoutDashboard,label:{en:'Desk',ar:'المكتب'}},
  {href:'/operations/verification',icon:CheckCheck,label:{en:'Verification',ar:'التحقق'}},
  {href:'/operations/moderation',icon:ShieldCheck,label:{en:'Trust & safety',ar:'الثقة والسلامة'}},
  {href:'/operations/inspections',icon:Watch,label:{en:'Inspections',ar:'الفحوصات'}},
  {href:'/operations/auction-exceptions',icon:Gavel,label:{en:'Auction exceptions',ar:'استثناءات المزاد'}},
  {href:'/operations/audit',icon:ClipboardList,label:{en:'Audit',ar:'التدقيق'}},
  {href:'/operations/fraud-signals',icon:ShieldAlert,label:{en:'Fraud signals',ar:'إشارات الاحتيال'}},
  {href:'/operations/payouts',icon:Banknote,label:{en:'Payouts',ar:'الدفعات'}},
] as const;

export function operationsTabItems(locale: Locale): HeaderTabItem[] {
  return OPERATIONS.map(item=>({id:item.href,label:item.label[locale],icon:item.icon,href:`/${locale}${item.href}`}));
}

/** The operations page a path belongs to; a queue page belongs to the desk. */
export function activeOperationsTab(path: string): string {
  const current = stripLocale(path).replace(/\/$/, '');
  return OPERATIONS.find(item=>current === item.href || current.startsWith(`${item.href}/`))?.href ?? '';
}

/** Every item is a link, so choosing one needs no change handler of its own. */
export function OperationsTabs({locale,path}: {locale: Locale; path: string}) {
  return <HeaderTabs nav label={SHELL_COPY[locale].operations} items={operationsTabItems(locale)} value={activeOperationsTab(path)} onChange={()=>{}}/>;
}
