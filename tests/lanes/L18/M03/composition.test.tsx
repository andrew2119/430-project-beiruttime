import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'current',principal:{actor:{organization_id:null}}}),useSessionState:()=>'authenticated',refreshSession:vi.fn(),signInHref:()=>'/account',authenticatedRequest:vi.fn()}));
const reads=vi.hoisted(()=>[] as unknown[]);
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:unknown)=>{if(read)reads.push(read);return {isPending:true};}}));
import { authenticatedRequest } from '@/features/identity/session';
import QuestionsRoute from '../../../../web/app/(questions)/questions/page';
import { Questions } from '../../../../web/features/listing-questions/view';
it('mounts the route and read adapter without an internal shell or extra provider',async()=>{
 const html=renderToStaticMarkup(await QuestionsRoute({searchParams:Promise.resolve({listing:'11111111-1111-4111-8111-111111111111'})}));
 expect(html).toContain('Watch questions');expect(html).toContain('Loading questions');
 const asked=reads as {key:unknown[];ask:(signal:AbortSignal)=>unknown}[];
 expect(asked.map(read=>read.key),'the watch in the address is the one read, from its first page').toContainEqual(['listing-questions.v1','11111111-1111-4111-8111-111111111111',0]);
 const {signal}=new AbortController();
 await asked.find(read=>read.key[0]==='listing-questions.v1')!.ask(signal);
 expect(authenticatedRequest,'that read asks communications for this watch and page').toHaveBeenCalledWith('/api/web/v1/communications/v1/listing-questions/11111111-1111-4111-8111-111111111111?page=0',{signal});
 reads.length=0;
 expect(renderToStaticMarkup(await QuestionsRoute({searchParams:Promise.resolve({listing:'not-a-watch'})}))).toContain('Pick a watch first');
 expect(reads,'an address naming no watch reads nothing').toEqual([]);
 expect(html).not.toContain('temporarily unavailable');
 expect(html).not.toContain('<main');
 const opened=renderToStaticMarkup(<Questions listing="listing" signedIn/>);
 expect(opened).toContain('Loading questions');
});

it('declares the public page and uses the shared mounted read',()=>{
 const declaration=JSON.parse(readFileSync('web/features/listing-questions/delivery-contract.json','utf8'));
 expect(Object.keys(declaration).sort()).toEqual(['route','file','view','kind','reason','content','read','proof'].sort());
 expect(declaration).toMatchObject({route:'/questions',file:'web/app/(questions)/questions/page.tsx',view:'web/features/listing-questions/view.tsx',kind:'reads',read:'listing-questions.v1',proof:'owed'});
 const source=readFileSync(declaration.view,'utf8');
 expect(source).toContain("from '@/lib/page-speed/read'");
 expect(source).toContain('usePageRead(');
 expect(source).toContain('<PageFrame>');
 expect(source).toContain('<PageHeader ');
});
