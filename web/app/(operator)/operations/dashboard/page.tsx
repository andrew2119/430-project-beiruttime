import { getLocale } from '@/shell/locale';
import OperationsBoundary from '@/features/moderation/session-boundary';
export async function generateMetadata() { return { title: { absolute: (await getLocale()) === 'ar' ? 'مكتب العمليات · بيروت تايم' : 'Operations desk · Beirut Time' }, robots: { index: false, follow: false } }; }
export default function OperationsPage() { return <OperationsBoundary screen="dashboard"/>; }
