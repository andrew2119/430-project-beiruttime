import { getLocale } from '@/shell/locale';
import VerificationDesk from "@/features/business/verification";
import BusinessBoundary from "@/features/business/boundary";
export async function generateMetadata() { return { title: { absolute: (await getLocale()) === 'ar' ? 'مراجعة التحقق · بيروت تايم' : 'Verification review · Beirut Time' }, robots: { index: false, follow: false } }; }
export default function Page() {
  return (
    <BusinessBoundary>
      <VerificationDesk />
    </BusinessBoundary>
  );
}
