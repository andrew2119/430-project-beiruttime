import {expect,test,type Page} from '@playwright/test';

/** Temporary probe: where the Arabic phone fit page stops answering. */
test.use({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,
 locale:'ar-LB',timezoneId:'Asia/Beirut',contextOptions:{reducedMotion:'reduce'}});

const LIVE='https://web-production-9ed5e.up.railway.app';
const later=<T>(ms:number,work:Promise<T>)=>Promise.race([work,new Promise<'late'>(done=>setTimeout(()=>done('late'),ms))]);

async function look(page:Page,label:string,address:string){
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Debugger.enable');
 const went=await later(30000,page.goto(address,{waitUntil:'domcontentloaded'}).then(()=>'went',error=>`goto ${String(error).slice(0,200)}`));
 await new Promise(done=>setTimeout(done,6000));
 const read=await later(15000,page.evaluate(()=>`${document.querySelector('h1')?.innerText} | ${document.querySelector('main')?.innerText.length}`));
 console.log(`PROBE ${label}: ${went}; read ${read}`);
 if(read!=='late')return true;
 for(let sample=0;sample<3;sample++){
  const paused=new Promise<{callFrames:{functionName:string;url:string;location:{lineNumber:number;columnNumber?:number};scopeChain:unknown[]}[]}>(done=>cdp.once('Debugger.paused',done as never));
  void cdp.send('Debugger.pause').catch(()=>{});
  const stop=await later(15000,paused);
  if(stop==='late'){console.log(`PROBE ${label}: the script thread cannot be paused (stuck outside script)`);break;}
  for(const frame of stop.callFrames.slice(0,25)){
   const source=await later(5000,cdp.send('Debugger.getScriptSource',{scriptId:(frame.location as unknown as {scriptId:string}).scriptId}));
   const line=source==='late'?'':source.scriptSource.split('\n')[frame.location.lineNumber]??'';
   const at=frame.location.columnNumber??0;
   console.log(`PROBE ${label} #${sample}: ${frame.functionName||'?'} ${frame.url.split('/').pop()}:${frame.location.lineNumber}:${at} :: ${line.slice(Math.max(0,at-160),at+240)}`);
  }
  void cdp.send('Debugger.resume').catch(()=>{});
  await new Promise(done=>setTimeout(done,500));
 }
 return false;
}

const VARIANTS:{name:string;address:(base:string)=>string;before?:(page:Page)=>Promise<unknown>}[]=[
 {name:'local fit ar',address:base=>`${base}/ar/care/fit`},
 {name:'live fit ar',address:()=>`${LIVE}/ar/care/fit`},
 {name:'local fit ar no wrap styles',address:base=>`${base}/ar/care/fit`,before:page=>page.addInitScript(()=>{
  addEventListener('DOMContentLoaded',()=>{const sheet=document.createElement('style');sheet.textContent='*,*::before,*::after{text-wrap:wrap!important;hyphens:manual!important}';document.head.append(sheet);});})},
 {name:'local fit ar no resize observer',address:base=>`${base}/ar/care/fit`,before:page=>page.addInitScript(()=>{Object.defineProperty(window,'ResizeObserver',{value:undefined});})},
 {name:'local fit en',address:base=>`${base}/en/care/fit`},
 {name:'local reduction ar',address:base=>`${base}/ar/care/reduction`},
];

for(const variant of VARIANTS){
 test(`probe ${variant.name}`,async({page,baseURL})=>{
  test.setTimeout(150000);
  await variant.before?.(page);
  expect(typeof await look(page,variant.name,variant.address(baseURL!.replace(/\/$/,'')))).toBe('boolean');
 });
}
