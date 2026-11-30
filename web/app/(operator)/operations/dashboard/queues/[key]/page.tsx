import { notFound } from 'next/navigation';
import { getLocale } from '@/shell/locale';
import OperationsBoundary from '@/features/moderation/session-boundary';
const QUEUES=['verification','moderation','inspection','disputes','quality'];
export async function generateMetadata({params}:{params:Promise<{key:string}>}) {
  const {key}=await params;
  const ar=(await getLocale())==='ar';
  return { title: { absolute: key === 'verification' ? (ar ? 'قائمة التحقق من البائعين · بيروت تايم' : 'Seller verification queue · Beirut Time') : key === 'moderation' ? (ar ? 'قائمة الثقة والسلامة · بيروت تايم' : 'Trust & safety queue · Beirut Time') : key === 'inspection' ? (ar ? 'قائمة فحص الخبراء · بيروت تايم' : 'Expert inspection queue · Beirut Time') : key === 'disputes' ? (ar ? 'قائمة النزاعات · بيروت تايم' : 'Disputes queue · Beirut Time') : key === 'quality' ? (ar ? 'قائمة مراجعة الجودة · بيروت تايم' : 'Quality review queue · Beirut Time') : (ar ? 'قائمة العمل · بيروت تايم' : 'Work queue · Beirut Time') }, robots: { index: false, follow: false } };
}
export default async function QueuePage({params}:{params:Promise<{key:string}>}) {
  const {key}=await params;
  if(!QUEUES.includes(key))notFound();
  return <OperationsBoundary screen="dashboard" queueId={key}/>;
}
