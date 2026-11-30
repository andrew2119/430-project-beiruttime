import JobChangesNotAvailable from '@/features/job-changes/not-available';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(){return {title:{absolute:(await getLocale())==='ar'?'تغييرات على مهمة · بيروت تايم':'Changes to a job · Beirut Time'}};}
export default function Page(){return <JobChangesNotAvailable/>;}
