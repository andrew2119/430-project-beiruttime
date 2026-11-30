import { getLocale } from '@/shell/locale';
import OperationsBoundary from '@/features/moderation/session-boundary';
import type { ReportTarget } from '@/features/moderation/moderation-screen';
export async function generateMetadata() { return { title: { absolute: (await getLocale()) === 'ar' ? 'الثقة والسلامة · بيروت تايم' : 'Trust & safety · Beirut Time' }, robots: { index: false, follow: false } }; }
const uuid=/^[0-9a-fA-F-]{36}$/;
export default async function ModerationPage({searchParams}:{searchParams:Promise<{case?:string;target_kind?:string;target_id?:string}>}) {
  const query=await searchParams;
  const initialCase=query.case&&uuid.test(query.case)?query.case:undefined;
  const kind=query.target_kind==='listing'||query.target_kind==='user'||query.target_kind==='message'?query.target_kind:undefined;
  const target:ReportTarget|undefined=kind&&query.target_id&&uuid.test(query.target_id)?{kind,id:query.target_id}:undefined;
  return <OperationsBoundary screen="moderation" initialCase={initialCase} target={target}/>;
}
