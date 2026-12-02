'use client';
import {useRouter,useSearchParams} from 'next/navigation';
import {Select} from '@beirut-time/ui/foundation';
import {PageBody,PageFrame,PageHeader} from '@/shell/foundation/page';
import {usePageRead} from '@/lib/page-speed/read';
import {useLocale} from '@/shell/locale-context';
import {businessLabel} from '@/shell/business-name';
import {useSession} from '@/features/identity/session';
import {workspaceNamesRead} from '@/features/brand-decisions/read';
import {selectMessages} from '@/features/service-directory/select-messages';
import {BusinessTabs} from '@/features/business/components';
import {RecipientAccount,recipientCopy} from './page';

const words={en:{business:'Business',choose:'Choose a business'},ar:{business:'المتجر',choose:'اختر متجراً'}};

/** A business's payout account, under the business pages: the account its shop sales are released to. */
export default function BusinessPayoutAccount(){
 const locale=useLocale(),router=useRouter(),params=useSearchParams(),session=useSession();
 // Only the businesses the person works for; the one asked for, else their linked one, else the only one.
 const organizations=session?.principal.organization_grants
  .filter(grant=>grant.roles.some(role=>role==='dealer'||role==='brand')).map(grant=>grant.organization_id)??[];
 const asked=params.get('organization_id'),own=session?.principal.actor.organization_id;
 const organization=asked&&organizations.includes(asked)?asked:own&&organizations.includes(own)?own:organizations[0]??null;
 const names=usePageRead(organizations.length>1?workspaceNamesRead(organizations.join(',')):null);
 const t=recipientCopy(locale,true),w=words[locale];
 const label=(id:string,index:number)=>{
  const name=names.data?.items.find(item=>item.id===id)?.public_name;
  return name?businessLabel(name,locale):`${w.business} ${index+1}`;
 };
 return <PageFrame>
  <PageHeader title={t.title} lead={t.description} tabs={<BusinessTabs/>}
   tools={organizations.length>1?<Select label={w.business} messages={{...selectMessages(locale),placeholder:w.choose}}
    value={organization} options={organizations.map((id,index)=>({value:id,label:label(id,index)}))}
    onValueChange={id=>router.push(`/${locale}/business/payout-account?organization_id=${encodeURIComponent(id)}`)}/>:undefined}/>
  <PageBody>
   <RecipientAccount business organization={organization} signInPath="/business/payout-account"/>
  </PageBody>
 </PageFrame>;
}
