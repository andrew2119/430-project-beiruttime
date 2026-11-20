import { RefreshCw } from 'lucide-react';
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const access = vi.hoisted(() => ({ roles: [] as string[] }));
vi.mock("@/shell/locale-context", () => ({ useLocale: () => "ar" }));
vi.mock("@/features/identity/session", () => ({ useSession: () => ({ principal: { roles: access.roles } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/ar/operations/dashboard", useRouter: () => ({ push: vi.fn() }) }));
import { ApiError } from "@/lib/api/client";
import { ErrorNotice, FeatureFrame, LoadState, useResource } from "./common";

describe("operations shared-kit states", () => {
  beforeEach(() => { access.roles = []; });
  it("announces loading once while reserving the coming rows", () => {
    const html = renderToStaticMarkup(<LoadState loading refresh={() => {}}/>);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('جارٍ');
  });
  it("uses a calm empty face rather than inventing queue records", () => {
    const html = renderToStaticMarkup(<LoadState loading={false} empty refresh={() => {}}/>);
    expect(html).toContain('لا توجد سجلات حالية');
    expect(html).not.toContain('ops-records');
  });
  it("keeps locale-aware sign-in links and the original authorization message", () => {
    const html = renderToStaticMarkup(<ErrorNotice error={new ApiError(401, "unauthorized", "sample-reference")}/>);
    expect(html).toContain('href="/ar/account"');
    expect(html).toContain('سجّل الدخول للمتابعة');
  });
  it("preserves support references and a real retry button for failed loads", () => {
    const html = renderToStaticMarkup(<ErrorNotice error={new ApiError(503, "unavailable", "sample-reference")} retry={() => {}}/>);
    expect(html).toContain('role="alert"');
    expect(html).toContain('sample-reference');
    expect(html).toContain('type="button"');
  });
  it("renders the page heading, current destination and named refresh action", () => {
    access.roles = ["operator"];
    const html = renderToStaticMarkup(<FeatureFrame title="dashboard" intro="dashboardIntro" actions={[{id:'refresh',label:'Refresh current queue',icon:RefreshCw,busy:true}]}><p>Current records</p></FeatureFrame>);
    expect(html).toContain('مكتب العمليات');
    expect(html).toMatch(/aria-current="page"[^>]*href="\/ar\/operations\/dashboard"/);
    expect(html).toContain('href="/ar/operations/moderation"');
    expect(html).not.toContain('href="/ar/business-intake"');
    expect(html).toContain('Refresh current queue');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Current records');
  });
  it("only advertises role-appropriate operation tabs", () => {
    access.roles = ["dealer"];
    const html = renderToStaticMarkup(<FeatureFrame title="intake" intro="intakeIntro"><p>Records</p></FeatureFrame>);
    expect(html).toContain('href="/ar/business-intake"');
    expect(html).not.toContain('href="/ar/operations/moderation"');
    expect(html).not.toContain('href="/ar/operations/dashboard"');
    expect(html).toContain('Records');
  });
});

const pageRead = vi.hoisted(()=>({
  read:vi.fn(),
  result:{data:{items:[]},error:null as unknown,loading:false,refresh:vi.fn()},
}));
vi.mock('./read',()=>({useOperationRead:(read:unknown)=>{pageRead.read(read);return pageRead.result;}}));
vi.mock('./api',()=>({operationsRequest:vi.fn().mockResolvedValue({items:[]})}));

describe('operations shared reads',()=>{
  function Probe({enabled=true}:{enabled?:boolean}) {
    const result=useResource('current-access','trust','moderation/cases?offset=50',enabled);
    return <p>{result.data?'current':'hidden'}</p>;
  }
  it('defines an exact access-scoped private question without intent warming',async()=>{
    renderToStaticMarkup(<Probe/>);
    const read=pageRead.read.mock.lastCall![0];
    expect(read.key).toEqual(['operations','current-access','trust','moderation/cases?offset=50']);
    expect(read.warm).toBe('open-only');
    expect(read.fresh).toBe(0);
    const signal=new AbortController().signal;
    await read.ask(signal);
    const {operationsRequest}=await import('./api');
    expect(operationsRequest).toHaveBeenCalledWith('current-access','trust','moderation/cases?offset=50',{signal});
  });
  it('disables reads whose prerequisites are missing',()=>{
    renderToStaticMarkup(<Probe enabled={false}/>);
    expect(pageRead.read.mock.lastCall![0]).toBeNull();
  });
});
