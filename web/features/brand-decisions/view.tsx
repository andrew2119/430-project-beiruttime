'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { ButtonLink, Segmented, Select, State, verbatim } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { businessLabel } from '@/shell/business-name';
import { useSession, signInHref } from '@/features/identity/session';
import { useAccessContext } from '@/shell/access-context';
import { selectMessages } from '@/features/service-directory/select-messages';
import { usePageRead } from '@/lib/page-speed/read';
import { workspaceNamesRead } from './read';
import { Inbox, ListChecks, Palette } from 'lucide-react';
import { Requests } from './requests';
import { RulesTab } from './rules';
import { OptionsTab } from './options';
import en from './en.json';
import ar from './ar.json';

const views=['requests','rules','options'] as const;
type View=typeof views[number];
const viewIcons={requests:Inbox,rules:ListChecks,options:Palette};
export default function BrandDecisions(){
 const locale=useLocale(),t=locale==='ar'?ar:en,session=useSession(),access=useAccessContext(),router=useRouter(),params=useSearchParams();
 // Only the brand workspaces the person belongs to, and a linked workspace only when it is one of them.
 const organizations=session?.principal.organization_grants.filter(grant=>grant.roles.includes('brand')).map(grant=>grant.organization_id)??[];
 const brand=!!session&&!!access.fingerprint&&access.roles.includes('brand')&&organizations.length>0;
 const actor=session?.principal.actor.organization_id;
 const asked=params.get('organization_id');
 const org=asked&&organizations.includes(asked)?asked:actor&&organizations.includes(actor)?actor:organizations.length===1?organizations[0]:'';
 const view=views.find(value=>value===params.get('tab'))??'requests';
 const names=usePageRead(brand?workspaceNamesRead(organizations.join(',')):null);
 const brandName=(id:string)=>names.data?.items.find(item=>item.id===id)?.public_name;
 const organizationLabel=(id:string)=>{const name=brandName(id);return name?businessLabel(name,locale):verbatim(id);};
 const address=(organization:string,next:View)=>`/${locale}/business/customizations?organization_id=${encodeURIComponent(organization)}${next==='requests'?'':`&tab=${next}`}`;
 const scope=`${access.fingerprint}:${org}`;
 return <PageFrame>
  <PageHeader title={t.title} count={brand?{requests:t.intro,rules:t.rulesIntro,options:t.optionsIntro}[view]:undefined}
   tools={brand&&organizations.length>1?<div className="bd-org"><Select id="bd-workspace" label={t.organization} value={org||null} messages={{...selectMessages(locale),placeholder:t.chooseOrganization}} options={organizations.map(id=>({value:id,label:organizationLabel(id)}))} onValueChange={id=>router.push(address(id,view))}/></div>:undefined}
   tabs={brand&&org?<Segmented label={t.views} locale={locale} value={view} options={views.map(value=>{const Icon=viewIcons[value];return {value,label:t[`${value}Tab`],icon:<Icon/>};})} onValueChange={value=>router.replace(address(org,value as View))}/>:undefined}/>
  <PageBody>
   {!session?<State title={t.brandsOnly} body={t.signInBody}><ButtonLink raised href={signInHref('/business/customizations',locale)}>{t.signIn}</ButtonLink></State>
    :!brand?<State title={t.brandsOnly} body={t.brandsOnlyBody}/>
    :!org?<State title={t.chooseOrganization} body={t.chooseOrganizationBody}/>
    :view==='rules'?<RulesTab key={scope} organization={org}/>
    :view==='options'?<OptionsTab key={scope} organization={org}/>
    :<Requests key={scope} organization={org} brand={businessLabel(brandName(org)??t.yourBrand,locale)}/>}
  </PageBody>
 </PageFrame>;
}
