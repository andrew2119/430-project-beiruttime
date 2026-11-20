import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import IntakeBoundary from '@/features/maintenance/intake/index';
export default function BusinessIntakePage() { return <IntakeBoundary/>; }
export async function generateMetadata():Promise<Metadata> {return {title:{absolute:(await getLocale())==='ar'?'الاستقبال الفني · بيروت تايم':'Technical intake · Beirut Time'},robots:{index:false,follow:false}};}
