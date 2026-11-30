import type { Metadata } from 'next';
import { MessagesPage } from '@/features/messages/view';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'الرسائل · بيروت تايم':'Messages · Beirut Time'}};
}
export default async function Page({searchParams}:{searchParams:Promise<{conversation?:string|string[];order?:string|string[]}>}) {
  const {conversation,order}=await searchParams;
  const named=(value?:string|string[])=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(value)?value:undefined;
  return <MessagesPage conversation={named(conversation)} order={named(order)}/>;
}
