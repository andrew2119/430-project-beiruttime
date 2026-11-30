import { getLocale } from '@/shell/locale';
import SignalsView from '@/features/fraud-signals/view';
export default function FraudSignalsPage() { return <SignalsView/>; }
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'إشارات الاحتيال · بيروت تايم':'Fraud signals · Beirut Time'},robots:{index:false,follow:false}};
}
