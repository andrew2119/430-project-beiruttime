import {expect,test} from 'vitest';
import {gatewayRegistrations} from '@/registry-loader';
import {pathMatches} from '@/gateway/forward';

// The receipts page answered 404 because the web server did not pass its read through.
test('the web server passes every after-order read through to Orders',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 for(const path of ['/v1/receipts','/v1/releases/reviewable',`/v1/sellers/${id}/completed-sales`,'/v1/refunds','/v1/payouts','/v1/order-handovers',`/v1/order-handovers/${id}`,'/v1/order-returns',`/v1/order-returns/${id}`]){
  const parts=path.slice(1).split('/');
  expect(gatewayRegistrations.find(entry=>entry.service==='orders'&&entry.methods.includes('GET')&&pathMatches(entry.path,parts)),path).toBeDefined();
 }
});

test('only the team member role can send the carry-out-refund command',()=>{
 const parts=['v1','refunds','00000000-0000-4000-8000-000000000001'];
 const entry=gatewayRegistrations.find(found=>found.service==='orders'&&found.methods.includes('POST')&&pathMatches(found.path,parts));
 expect(entry?.roles).toEqual(['operator']);
});

// The expert's custody records were unreachable because the web server did not pass them through.
test('the private sale custody steps each pass through for their own person',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 const roles=(path:string,method:(typeof gatewayRegistrations)[number]['methods'][number])=>gatewayRegistrations.find(found=>found.service==='orders'&&found.methods.includes(method)
  &&pathMatches(found.path,path.slice(1).split('/')))?.roles;
 expect(roles(`/v1/order-handovers/${id}/expert-receipts`,'POST')).toEqual(['operator']);
 expect(roles(`/v1/order-handovers/${id}/expert-handovers`,'POST')).toEqual(['operator']);
 expect(roles(`/v1/order-handovers/${id}/buyer-receipts`,'POST')).toEqual(['buyer']);
 expect(roles(`/v1/order-handovers/${id}`,'GET')).toContain('operator');
});
