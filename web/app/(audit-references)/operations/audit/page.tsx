import { getLocale } from '@/shell/locale';
import AuditScreen from '@/features/audit-references/screen';
export default function AuditPage() { return <AuditScreen/>; }
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'سجل التدقيق · بيروت تايم':'Audit history · Beirut Time'},robots:{index:false,follow:false}};
}
