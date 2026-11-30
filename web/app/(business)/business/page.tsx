import BusinessDirectory from "@/features/business/directory";
import BusinessBoundary from "@/features/business/boundary";
import { getLocale } from "@/shell/locale";
export async function generateMetadata(){return {title:{absolute:(await getLocale())==='ar'?'الأعمال الرسمية · بيروت تايم':'Official businesses · Beirut Time'}};}
export default function Page() {
  return (
    <BusinessBoundary publicWorkspace>
      <BusinessDirectory />
    </BusinessBoundary>
  );
}
